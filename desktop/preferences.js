/* Native preferences are independent of MathLive's editing font. */
(()=>{
 function decodedPreviewSwap(image,visibility,makeImage=()=>new Image()){
  let generation=0,displayed='',outgoing=null;
  // Cache only small decoded, immutable previews. Never reuse validation
  // results, document handles or permissions when navigating back to a row.
  const recent=new Map();
  function stopFade(){
   outgoing?.remove();
   outgoing=null;
  }
  function fadePrevious(url){
   stopFade();
   if(!displayed||displayed===url||!image.isConnected||!image.cloneNode||
      image.ownerDocument?.hidden||globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches||
      globalThis.isEditorTypingActive?.())return;
   const old=image.cloneNode(false);
   old.removeAttribute('id');old.alt='';old.setAttribute('aria-hidden','true');
   old.className='preview-outgoing';
   const done=()=>{if(outgoing===old)stopFade();};
   old.addEventListener('animationend',done,{once:true});
   old.addEventListener('animationcancel',done,{once:true});
   outgoing=old;
   image.before(old);
  }
  function analyzePreviewInk(next){
   try{
    const canvas=document.createElement('canvas');
    const maxSide=96;
    const width=Math.max(1,next.naturalWidth||1),height=Math.max(1,next.naturalHeight||1);
    const scale=Math.min(1,maxSide/Math.max(width,height));
    canvas.width=Math.max(1,Math.round(width*scale));
    canvas.height=Math.max(1,Math.round(height*scale));
    const context=canvas.getContext('2d',{willReadFrequently:true});
    if(!context)return {paper:'#fff',darkInk:true,inkMode:'dark'};
    context.drawImage(next,0,0,canvas.width,canvas.height);
    const pixels=context.getImageData(0,0,canvas.width,canvas.height).data;
    let covered=0,light=0,dark=0,transparent=false;
    let luminanceSum=0,inkWeight=0;
    for(let i=0;i<pixels.length;i+=4){
     const alpha=pixels[i+3];
     if(alpha<249)transparent=true;
     if(alpha<8)continue;
     const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
     const value=(2126*r+7152*g+722*b)/10000;
     covered+=alpha;
     if(value>=170)light+=alpha;
     if(value<=80)dark+=alpha;
     if(alpha>32){
      luminanceSum+=((0.2126*r+0.7152*g+0.0722*b)/255)*alpha;
      inkWeight+=alpha;
     }
    }
    const supportsInkSwap=transparent||next.naturalWidth*next.naturalHeight<=16;
    const hasLight=covered>0&&light*20>covered;
    const hasDark=covered>0&&dark*20>covered;
    // Opaque pictures already carry their own backdrop; never invert them.
    // Mixed bicolor ink (both dark and light strokes) keeps original colors on
    // a soft neutral gray backdrop instead of mis-inverting either side.
    if(!supportsInkSwap){
     return {paper:'#fff',darkInk:false,inkMode:'light'};
    }
    if(hasLight&&hasDark){
     return {paper:'#777',darkInk:false,inkMode:'mixed'};
    }
    const darkInk=inkWeight>0?(luminanceSum/inkWeight)<0.45:true;
    if(!darkInk){
     return {paper:hasLight?'#25272a':'#fff',darkInk:false,inkMode:'light'};
    }
    return {paper:'#fff',darkInk:true,inkMode:'dark'};
   }catch{/* The image is still valid when pixel sampling is unavailable. */}
   return {paper:'#fff',darkInk:true,inkMode:'dark'};
  }
  function clear(){
   stopFade();
   recent.clear();
   displayed='';
   image.removeAttribute('src');
   if(image.parentElement?.dataset){delete image.parentElement.dataset.darkInk;delete image.parentElement.dataset.inkMode;}
   visibility(false);return false;
  }
  // A tentative Word capture does not own the visible preview yet. Decode
  // and sample offscreen, even on failure leaving the old image untouched.
  async function prepare(url,stillCurrent=()=>true){
   if(!url)return clear;
   const cached=recent.get(url);
   const next=cached?.image??makeImage();
   if(!cached){
    next.decoding='async';next.src=url;
    try{await next.decode();if(next.naturalWidth===0||next.naturalHeight===0)throw Error('Invalid image dimensions');}
    catch{return clear;}
   }
   if(!stillCurrent())return null;
   const ink=cached?.ink??analyzePreviewInk(next);
   const {paper,darkInk,inkMode}=ink;
   return ()=>{
    if(url.length<=256*1024&&next.naturalWidth*next.naturalHeight<=256*1024){
     recent.delete(url);recent.set(url,{image:next,ink});
     if(recent.size>6)recent.delete(recent.keys().next().value);
    }
    fadePrevious(url);
    image.style.setProperty('--word-preview-natural-width',next.naturalWidth+'px');
    if(image.parentElement?.dataset){
     image.parentElement.dataset.darkInk=darkInk?'true':'false';
     image.parentElement.dataset.inkMode=inkMode;
    }
    if(!image.parentElement?.dataset?.backdrop)image.parentElement?.style.setProperty('--word-preview-paper',paper);
    if(displayed!==url)image.src=url;
    displayed=url;visibility(true);return true;
   };
  }
  async function swap(url,stillCurrent=()=>true){
   if(!stillCurrent())return false;
   const current=++generation;
   if(!url)return clear();
   if(url===displayed){visibility(true);return true;}
   const active=()=>current===generation&&stillCurrent();
   const commit=await prepare(url,active);
   return !!commit&&active()&&commit();
  }
  swap.prepare=async url=>{
   const commit=await prepare(url);
   // Only the accepted foreground owner invalidates earlier image decodes.
   return ()=>{generation++;return commit();};
  };
  return swap;
 }
 let base=null,defaults=null,descriptors=null,factory=null,original=null;
 let importedText;
 try{defaults=JSON.parse(localStorage.getItem('equationlab.native-defaults')||'null');}catch{}
 const styleLabels=['文本','函数','变量','小写希腊','大写希腊','符号','向量矩阵','数字','用户 1','用户 2','MT Extra','东亚文本'];
 const sizeLabels=['完整','上下标','次级上下标','符号','次级符号'];
 let cachedPatch,cachedFactoryMatch,dirty,historyState;
 let userPresets={style:[],layout:[]},activeCustomPreset=null;
 function presetsChanged(){
  historyState=undefined;
  window.markWorkbenchDirty?.('presets');
  requestWorkbenchSync();
 }
 function clearActivePreset(kind){
  if(!activeCustomPreset||kind&&activeCustomPreset.kind!==kind)return;
  activeCustomPreset=null;
  presetsChanged();
 }
 window.desktopUserPresetsSnapshot=()=>({
  userPresets:{style:userPresets.style.map(({name})=>({name})),layout:userPresets.layout.map(({name})=>({name}))},
  activeCustomPreset
 });
 function invalidateTypography(){historyState=undefined;cachedPatch=undefined;cachedFactoryMatch=undefined;dirty=undefined;}
 const typographyChanged=event=>{
  clearActivePreset(event.currentTarget.parentElement.dataset.kind==='spaces'?'layout':'style');
  invalidateTypography();window.markWorkbenchDirty?.('typography');changed();
 };
 function dimensionRows(container,values,labels,kind,preset){
  container.replaceChildren();
  labels.forEach((descriptor,index)=>{
   const sourceValue=values[index],row=document.createElement('label');row.className='preference-dimension';row.dataset.kind=kind;row.dataset.id=index;
   const title=document.createElement('span');title.textContent=descriptor.label;
   const input=document.createElement('input');input.type='text';input.inputMode='decimal';input.setAttribute('aria-label',descriptor.label+'数值');
   const select=document.createElement('select');select.setAttribute('aria-label',descriptor.label+'单位');
   if(!sourceValue||sourceValue.unsupported){input.disabled=true;select.disabled=true;input.value=sourceValue?'未识别，保留原值':'未定义';}
   else{
    let value=sourceValue.value,unit=sourceValue.unit;
    if(kind==='sizes'&&!descriptor.units.includes(unit)){value=String(Number(value)*({in:72,cm:72/2.54,pc:12}[unit]||1));unit='pt';}
    for(const u of descriptor.units){const option=document.createElement('option');option.value=u;option.textContent=u;select.append(option);}
    row.dataset.originalValue=value;row.dataset.originalUnit=unit;
    input.value=preset?.[index]?.value??value;select.value=preset?.[index]?.unit??unit;
    input.oninput=typographyChanged;select.onchange=typographyChanged;
   }
   row.append(title,input,select);container.append(row);
  });
 }
 function render(profile,preset=null){
  clearActivePreset();
  invalidateTypography();
  if(!profile)return;base=profile;window.markWorkbenchDirty?.('typography');$('desktop-fonts').replaceChildren();
  $('desktop-factory-fonts').disabled=!factory||!!selected?.error;
  profile.styles.forEach(style=>{
   const row=document.createElement('label');row.className='preference-font';row.dataset.id=style.id;
   const title=document.createElement('span');title.textContent=styleLabels[style.id-1]||style.label;
   const input=document.createElement('input');input.value=preset?.styles?.[style.id]?.font??style.font;input.placeholder='未定义';input.setAttribute('list','desktop-font-families');input.setAttribute('aria-label',title.textContent+'字体');input.onchange=typographyChanged;
   const select=document.createElement('select');select.setAttribute('aria-label',title.textContent+'样式');
   for(const [value,text]of [[0,'正体'],[1,'粗体'],[2,'斜体'],[3,'粗斜体']]){const option=document.createElement('option');option.value=value;option.textContent=text;select.append(option);}
   select.value=preset?.styles?.[style.id]?.style??style.style;select.onchange=typographyChanged;row.append(title,input,select);$('desktop-fonts').append(row);
  });
  dimensionRows($('desktop-sizes'),profile.sizes,sizeLabels.map((label,id)=>({label,units:id===0?['pt']:['pt','%']})),'sizes',preset?.sizes);
  if(descriptors){dimensionRows($('desktop-extra-sizes'),profile.extraSizes,descriptors.extraSizes,'extraSizes',preset?.extraSizes);dimensionRows($('desktop-spaces'),profile.spaces,descriptors.spaces,'spaces',preset?.spaces);}
 }
 function snapshot(){
  const styles={},sizes={},spaces={},extraSizes={};
  for(const row of $('desktop-fonts').children){const font=row.querySelector('input').value.trim(),before=base.styles[Number(row.dataset.id)-1];if(font||before.font)styles[row.dataset.id]={font,style:Number(row.querySelector('select').value)};}
  for(const row of document.querySelectorAll('.preference-dimension')){if(row.querySelector('input').disabled)continue;({sizes,spaces,extraSizes})[row.dataset.kind][row.dataset.id]={unit:row.querySelector('select').value,value:row.querySelector('input').value};}
  return {styles,sizes,spaces,extraSizes};
 }
 function profilePatch(profile,maxStyleID=12){
  const supported=values=>Object.fromEntries(values.flatMap((v,i)=>v.unsupported?[]:[[i,v]]));
  return {
   styles:Object.fromEntries(profile.styles.filter(s=>s.id<=maxStyleID&&s.font).map(s=>[s.id,{font:s.font,style:s.style}])),
   sizes:{...profile.sizes.slice(0,5)},spaces:supported(profile.spaces),extraSizes:supported(profile.extraSizes)
  };
 }
 function factoryFullPatch(){return profilePatch(factory,11);}
 // Native dimensions are decimal strings. Compare without rounding long inputs to a double.
 function decimalValue(value){
  const parts=/^(-?)(\d*)(?:\.(\d*))?$/.exec(value);
  if(!parts||!parts[2]&&!parts[3])return null;
  const whole=parts[2].replace(/^0+/,'')||'0',fraction=(parts[3]||'').replace(/0+$/,'');
  return (whole==='0'&&!fraction?'':parts[1])+whole+(fraction?'.'+fraction:'');
 }
 function matchesMathTypeFactory(){
  if(!base||!factory)return false;
  if(cachedFactoryMatch!==undefined)return cachedFactoryMatch;
  const current=snapshot(),expected=factoryFullPatch();
  const stylesMatch=Object.entries(expected.styles).every(([id,{font,style}])=>
   current.styles[id]?.font===font&&current.styles[id].style===style);
  return cachedFactoryMatch=stylesMatch&&['sizes','spaces','extraSizes'].every(group=>
   Object.entries(expected[group]).every(([id,{unit,value}])=>{
    if(base[group][id]?.unsupported)return true;
    const actual=current[group][id];
    return actual?.unit===unit&&decimalValue(actual.value)===decimalValue(value);
   }));
 }
 window.desktopTypographyMatchesFactory=matchesMathTypeFactory;
 function load(profile,preset=null){
  importedText=null;
  window.markWorkbenchDirty?.('typography');
  if(!profile){clearActivePreset();invalidateTypography();base=null;original=null;$('desktop-factory-fonts').disabled=true;return;}
  render(profile,preset);original=base?snapshot():null;dirty=false;
  // Imported native values can have a spelling or unit the controls cannot
  // reproduce. A freshly loaded profile has no edits until a field changes.
  if(!preset)cachedPatch=null;
 }
 window.desktopTypographyLoad=profile=>load(profile);
 window.desktopTypographySnapshot=()=>base?snapshot():null;
 // Typing does not touch the inspector. Share one immutable snapshot between
 // keystrokes and only traverse the controls after a preference change.
 window.desktopTypographyHistory=()=>base?(historyState??={values:snapshot(),activeCustomPreset}):null;
 window.restoreTypographyHistory=state=>{
  if(!base||!state||state===historyState)return;
  render(base,state.values);
  const key=state.activeCustomPreset;
  activeCustomPreset=key&&findPreset(key)?key:null;
  presetsChanged();
  historyState={values:state.values,activeCustomPreset};
 };
 window.applySceneSizePreset=steps=>{
  if(!base||!Array.isArray(steps)||selected?.error||mf.readOnly)return false;
  const current=snapshot();
  for(const {action,id,value} of steps){
   const match=/^sizes-([0-4])$/.exec(id),row=match&&current.sizes[match[1]];
   if(!row)return false;
   if(action==='field'&&Number.isFinite(Number(value))&&Number(value)>0)row.value=String(value);
   else if(action==='unit'&&(value==='pt'||value==='%'&&match[1]!=='0'))row.unit=value;
   else return false;
  }
  const layout=activeCustomPreset?.kind==='layout'?activeCustomPreset:null;
  render(base,current);
  if(layout){activeCustomPreset=layout;presetsChanged();}
  changed(true,{typing:false});return true;
 };
 // Export compares with the native profile. Dirty state compares with what
 // the editor actually loaded, including any inherited app or Word preset.
 window.desktopTypographyChanged=()=>!!base&&(dirty??=JSON.stringify(snapshot())!==JSON.stringify(original));
 window.desktopTypographyRestorePatch=patch=>{if(base)render(base,patch);};
 window.desktopImportPreferences=async()=>{
  const result=await native('preferencesImport');if(!result)return;
  importedText=result.originalText;
  render(base||factory,profilePatch(result.profile));changed();message('已加载 MathType 偏好；可另存保留未识别字段。');
 };
 window.desktopExportPreferences=async()=>{
  const result=await native('preferencesExport',{typography:snapshot(),originalText:importedText});if(result)message('已保存 MathType 偏好：'+result.path);
 };
 window.desktopTypographyPatch=()=>{
  if(!base)return null;
  if(cachedPatch!==undefined)return cachedPatch;
  const patch={styles:{},sizes:{},spaces:{},extraSizes:{}};
  for(const row of $('desktop-fonts').children){const id=Number(row.dataset.id),original=base.styles[id-1],font=row.querySelector('input').value.trim(),style=Number(row.querySelector('select').value);if(font!==original.font||style!==original.style)patch.styles[id]={font,style};}
  for(const row of document.querySelectorAll('.preference-dimension')){const input=row.querySelector('input');if(input.disabled)continue;const value=input.value,unit=row.querySelector('select').value;if(value!==row.dataset.originalValue||unit!==row.dataset.originalUnit)patch[row.dataset.kind][row.dataset.id]={unit,value};}
  for(const key of Object.keys(patch))if(!Object.keys(patch[key]).length)delete patch[key];
  cachedPatch=Object.keys(patch).length?patch:null;
  return cachedPatch;
 };
 const swapPreview=decodedPreviewSwap($('desktop-font-preview-image'),visible=>{
  $('desktop-font-preview').hidden=!visible;
  const empty=$('word-preview-placeholder');
  if(empty){
   empty.hidden=visible;
   const english=!!window.workbenchEnglish;
   empty.textContent=selected?.error||mf.value.trim()
    ? (english?'Preview unavailable for this equation.':'这条公式暂无可用预览。')
    : (english?'Enter an equation to preview its font and size.':'输入公式后，查看实际字体与字号。');
  }
  requestWorkbenchSync();
 });
 const previewUrl=svg=>svg?'data:image/svg+xml;base64,'+btoa(unescape(encodeURIComponent(svg))):null;
 window.desktopFontPreview=(svg,stillCurrent)=>swapPreview(previewUrl(svg),stillCurrent);
 window.desktopPrepareFontPreview=svg=>swapPreview.prepare(previewUrl(svg));
 window.desktopStoredPreview=(url,stillCurrent)=>swapPreview(url,stillCurrent);
 window.desktopTypographyNew=(preset=defaults)=>{if(factory)load(factory,preset);};
 window.desktopTypographyDetach=()=>{if(base&&factory)load(factory,snapshot());};
 $('desktop-reset-fonts').onclick=()=>{render(base,original);changed(true,{typing:false});};
 $('desktop-factory-fonts').onclick=()=>perform(async()=>{
  if(!factory)throw Error(presetText('原厂偏好尚未载入。','Factory settings are not ready.'));
  if(selected||base){
   if(selected?.error||!base)throw Error(presetText('请先选择可编辑的公式。','Select an editable equation first.'));
   const patch=factoryFullPatch();
   // Keep any edits to East Asian text, outside the 11 factory styles.
   patch.styles[12]=snapshot().styles[12];
   render(base,patch);
  }else render(factory);
  changed(true,{typing:false});
  message(selected
   ?presetText('已为此公式套用 MathType 原版 Times+Symbol 12，可恢复此公式原始设置。','Applied MathType Times+Symbol 12. You can restore this equation’s original settings.')
   :presetText('已为当前新公式套用 MathType 原版 Times+Symbol 12，已保存的默认设置未改动。','Applied MathType Times+Symbol 12 to this equation. Your saved defaults are unchanged.'));
 });
 $('desktop-default-fonts').onclick=()=>perform(async()=>{
  if(!valid)throw Error('请先完成原生设置检查');
  const preset=snapshot();await native('validate',{latex:'x',typography:preset});
  localStorage.setItem('equationlab.native-defaults',JSON.stringify(preset));defaults=preset;message('已保存新公式的默认字体、字号与已知间距。');
 });
 window.desktopTypographyReady=native('typography-default').then(result=>{factory=result.profile;descriptors=result;if(selected)load(selected.typography);else load(factory,defaults);window.initializeTypographyHistory?.();changed();}).catch(error=>message(error.message,true));

 // Keep the full patches outside the workbench snapshots. Listing only reads
 // local data; the native engine verifies installed fonts when a preset is used.
 const presetText=(zh,en)=>window.workbenchEnglish?en:zh;
 const findPreset=({kind,name})=>userPresets[kind].find(item=>item.name===name);
 function acceptPresets(result){
  if(!Array.isArray(result?.style)||!Array.isArray(result?.layout))throw Error(presetText('无法读取预设列表。','Could not read the preset list.'));
  const previous=activeCustomPreset&&findPreset(activeCustomPreset);
  userPresets=result;
  if(previous&&JSON.stringify(previous.typography)!==JSON.stringify(findPreset(activeCustomPreset)?.typography))activeCustomPreset=null;
  presetsChanged();
 }
 const presetsReady=window.desktopTypographyReady.then(()=>factory&&updatePresets('userPresetsList',{})).catch(error=>message(error.message,true));
 async function updatePresets(action,payload){
  const result=await native(action,payload);
  if(!result)return false;
  acceptPresets(result);
  return true;
 }
 function presetPatch(key){
  const preset=findPreset(key);
  if(!preset)throw Error(presetText('找不到该预设。','Preset not found.'));
  return preset.typography;
 }
 async function loadPreset(typography,key){
  const profile=base,owner=selected,current=snapshot();
  // Overlay each field independently. Imported presets may omit entire rows
  // or specify only the style bits of a font.
  for(const [group,rows] of Object.entries(typography)){
   for(const [id,patch] of Object.entries(rows)){
    if(group!=='styles'&&!current[group][id])throw Error(presetText('此公式不支持预设中的某些设置。','This equation does not support all the preset settings.'));
    current[group][id]={...current[group][id],...patch};
   }
  }
  await native('validate',{latex:'x',typography});
  if(base!==profile||selected!==owner)throw Error(presetText('公式已切换，请重新载入预设。','The equation changed. Load the preset again.'));
  render(profile,current);
  activeCustomPreset=key;presetsChanged();
  changed(true,{typing:false});
 }
 async function performPreset(action,{kind,name,overwrite,mode}){
  await presetsReady;
  if(action==='userPresetsImport')return updatePresets(action,{mode});
  if(action==='userPresetsExport')return updatePresets(action,{});
  if(!['style','layout'].includes(kind)||typeof name!=='string')throw Error(presetText('预设名称或类型无效。','Invalid preset name or type.'));
  const key={kind,name:name.trim().normalize('NFC')};
  if(action==='userPresetsDelete')return updatePresets(action,{kind,name});
  if(action==='userPresetsPlan'){
   if(!source||source.host==='powerpoint')throw Error(presetText('请先打开 Word 文档。','Open a Word document first.'));
   return window.desktopUserPresetPlan(presetPatch(key),key);
  }
  if(!base||selected?.error)throw Error(presetText('请先选择可编辑的公式。','Select an editable equation first.'));
  if(action==='userPresetsSave'){
   const profile=base,owner=selected,{styles,sizes,extraSizes,spaces}=snapshot();
   const typography=kind==='style'?{styles,sizes,extraSizes}:{spaces};
   if(!await updatePresets(action,{kind,name,overwrite:overwrite===true,typography}))return false;
   if(base!==profile||selected!==owner)return true;
  }else if(action==='userPresetsLoad'){
   await loadPreset(presetPatch(key),key);return true;
  }else throw Error(presetText('未知预设操作。','Unknown preset action.'));
  activeCustomPreset=key;
  presetsChanged();
  return true;
 }
 window.desktopUserPresetAction=async(action,payload)=>{
  const blocked={ok:false,error:presetText('请等待当前操作完成。','Wait for the current operation to finish.')};
  if(busy||wordNavigating||window.wordDocumentWorkspace?.pending||window.pptWorkspace?.pending)return blocked;
  if(action==='userPresetsClear'){
   clearActivePreset(payload.kind);
   return {ok:true};
  }
  let reply=blocked;
  await perform(async()=>{
   try{
    reply=await performPreset(action,payload)?{ok:true}:{cancelled:true};
    message('');
   }catch(error){
    reply={ok:false,error:error.message};
    message(error.message,true);
   }
  });
  return reply;
 };
})();
