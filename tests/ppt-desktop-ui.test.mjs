import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {performance} from 'node:perf_hooks';
import {readFile} from 'node:fs/promises';
import {DOMParser} from '@xmldom/xmldom';

const html=await readFile(new URL('../desktop/index.html',import.meta.url),'utf8');
const css=await readFile(new URL('../desktop/native.css',import.meta.url),'utf8');
const app=await readFile(new URL('../desktop/app.js',import.meta.url),'utf8');
const localization=await readFile(new URL('../desktop/localization.js',import.meta.url),'utf8');
const preferences=await readFile(new URL('../desktop/preferences.js',import.meta.url),'utf8');

const slice=(from,to)=>{
 const start=app.indexOf(from);
 const end=app.indexOf(to,start);
 assert.ok(start>=0,`Missing start marker: ${from}`);
 assert.ok(end>start,`Missing end marker: ${to}`);
 return app.slice(start,end);
};

function createElement(id,extra={}){
 const classSet=new Set();
 const attrs=new Map();
 const listeners=new Map();
 const styleMap=new Map();
 const children=new Map();
 const el={
  id,
  hidden:false,
  disabled:false,
  readOnly:false,
  value:'',
  textContent:'',
  title:'',
  dataset:{},
  options:[],
  children:[],
  classList:{
   toggle(name,force){const on=force===undefined?!classSet.has(name):!!force;if(on)classSet.add(name);else classSet.delete(name);return on;},
   contains(name){return classSet.has(name);},
   add(name){classSet.add(name);},
  },
  style:{
   setProperty(name,value){styleMap.set(name,value);},
   getPropertyValue(name){return styleMap.get(name)??'';},
  },
  setAttribute(name,value){attrs.set(name,String(value));if(name==='title')this.title=String(value);},
  getAttribute(name){return attrs.get(name)??null;},
  addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push(fn);},
  dispatchEvent(event){for(const fn of listeners.get(event.type)??[])fn(event);},
  click(){this.dispatchEvent({type:'click',stopPropagation(){}});},
  querySelector(selector){
   if(selector==='.preview-backdrop-label')return children.get(selector)??null;
   return null;
  },
  querySelectorAll(){return [];},
  replaceChildren(){},
  append(){},
  ...extra,
 };
 if(id==='preview-backdrop-toggle'){
  children.set('.preview-backdrop-label',{textContent:'浅底'});
 }
 return el;
}

function createHarness({storage}={}){
 const calls=[],messages=[];
 let typographyChanged=false,typographyPatch=undefined;
 let thumbnailCalls=0,refreshListCalls=0,documentLoadCalls=0,confirmDiscard=true;
 const elements=new Map();
 const store=new Map(Object.entries(storage??{}));
 const localStorageMock=storage==='throw'?{
  getItem(){throw Error('Storage unavailable');},
  setItem(){throw Error('Storage unavailable');},
 }:{
  getItem(key){return store.has(key)?store.get(key):null;},
  setItem(key,value){store.set(key,String(value));},
 };
 const $=id=>{
  if(!elements.has(id))elements.set(id,createElement(id));
  return elements.get(id);
 };
 for(const [id,val] of [['layout-mode','inline'],['layout-format','(#E1)'],['layout-chapter','1'],['layout-section','1']]){
  $(id).value=val;
 }
 $('word-preview-title').setAttribute('data-interface','wordPreview');
 $('word-preview-title').textContent='Word 排版预览';
 $('desktop-font-preview');
 $('preview-backdrop-toggle');

 const documentMock={
  documentElement:{lang:'zh-Hans',style:{setProperty(){}}},
  body:{classList:{contains(){return false;},toggle(){}}},
  createElement:tag=>createElement(tag),
  querySelector(selector){
   if(selector==='[data-interface="wordPreview"]')return $('word-preview-title');
   return null;
  },
  querySelectorAll(){return [];},
  getElementById:id=>$(id),
 };

 const context=vm.createContext({
  window:{
   workbenchEnglish:false,
   desktopTypographyReady:Promise.resolve(),
   desktopTypographyNew(){},
   desktopTypographyLoad(){},
   desktopTypographyChanged:()=>typographyChanged,
   desktopTypographyPatch:()=>typographyPatch,
   resetEditorHistory(){},
   syncEquationMacros(){},
   clearSavedDrafts:async()=>{},
   wordDocumentWorkspace:{
    pending:false,
    wordDocumentUnavailable:false,
    prepareIncoming:async()=>false,
    takeInsertionDraft:()=>null,
    accepted(){},
    remember(){},
    rememberAfterSave(){},
    rememberAfterCancel(){},
    clearUnavailable(){},
    cancelPending:async()=>{},
    syncCurrent:async()=>{refreshListCalls++;return false;},
    refreshCurrent:async()=>{refreshListCalls++;return false;},
    refreshList:async()=>{refreshListCalls++;return true;},
   },
  },
  document:documentMock,
  localStorage:localStorageMock,
  MathfieldElement:{locale:'zh-cn'},
  performance,
  busy:false,wordNavigating:false,wordNavigationTimer:null,wordTicket:null,wordSaveQueued:false,
  wordOutcomeUnknown:false,wordCommitRunning:null,timer:null,revision:0,validationRequested:false,
  validationPending:false,valid:true,mode:'rebuild',idleWaiters:new Set(),source:null,selected:null,
  editingRuler:undefined,
  mf:{value:'',readOnly:false},
  $,
  setTimeout,clearTimeout,
  requestWorkbenchSync(){},
  editorViewport:{refresh(){}},
  editorStructure:{refresh(){}},
  message:(text,error=false)=>messages.push({text,error}),
  status(){},
  ensureValid:async()=>{},
  validate:async()=>{},
  changed(){context.controls();},
  controls(){
   context.window.syncWordEditorControls?.();
  },
  renderModes(){},
  renderObjects(){return context.syncSidebar();},
  loadWordDocument:async()=>{documentLoadCalls++;},
  loadWordThumbnails:async()=>{thumbnailCalls++;},
  rulerPatch:()=>context.editingRuler===undefined?{}:{ruler:context.editingRuler},
  sourceEditMode:()=>'rebuild',
  native:async(action,payload)=>{
   calls.push({action,payload});
   if(action==='confirmWordSessionSwitch')return {discard:confirmDiscard};
   if(action==='wordSessionSave'||action==='wordSessionInsert')return {acknowledgement:false};
   if(action==='wordSessionStatus')return {state:'committed'};
   if(action==='wordSessionCancel')return {state:'cancelled'};
   return {};
  },
 });

 const code=[
  app.split('\n').find(l=>l.startsWith('function wordSourceUnavailable(')),
  app.split('\n').find(l=>l.startsWith('function syncSidebar(')),
  app.split('\n').find(l=>l.startsWith('function resetNewFormula(')),
  app.split('\n').find(l=>l.startsWith('function selectObject(')),
  slice('window.nativeSyncWordWorkspace=async()=>{','function sourceEditMode()'),
  slice('window.syncWordEditorControls=()=>{','async function ensureValid()'),
  slice('async function perform(','function resetNewFormula()'),
  slice('function loadObjectLayout(','function wordLayout()'),
  app.split('\n').find(l=>l.startsWith('function wordLayout()')),
  slice('window.nativeOpenWordSession=async','async function loadWordDocument'),
  slice('async function bindSelectedWordFormula()','$(\'word-session-save\').onclick'),
  slice('function syncPreviewBackdrop(',"$('word-preview-zoom')"),
  localization,
 ].join('\n');

 vm.runInContext(code,context);

 return {
  context,calls,messages,$,store,
  setTypography:(changed,patch)=>{typographyChanged=changed;typographyPatch=patch;},
  getStats:()=>({thumbnailCalls,refreshListCalls,documentLoadCalls}),
  setConfirmDiscard:val=>{confirmDiscard=val;},
 };
}

test('Preview backdrop toggle sits left of zoom in valid panel markup and dark backdrop CSS uses charcoal paper with smart dark-ink filter',()=>{
 const previews=html.match(/<div class="workbench-previews">(.*?)<\/div><\/section>/s)[1];
 const doc=new DOMParser().parseFromString('<panels>'+previews+'</panels>','application/xml');
 const header=doc.getElementById('word-preview').getElementsByTagName('div')[0];
 assert.equal(header.getAttribute('class'),'preview-panel-header');
 const children=[...header.childNodes].filter(n=>n.nodeType===1);
 assert.deepEqual(children.map(n=>n.getAttribute('id')),['word-preview-title','preview-backdrop-toggle','word-preview-zoom']);
 assert.match(css,/\.native-layout #desktop-font-preview\[data-backdrop="dark"\]\{--word-preview-paper:#1b1e24;color-scheme:dark;/);
 assert.match(css,/\.native-layout #desktop-font-preview\[data-backdrop="dark"\]\[data-dark-ink="true"\] img\{filter:invert\(0\.92\) hue-rotate\(180deg\)\}/);
 assert.match(css,/\.native-layout #desktop-font-preview\[data-backdrop="dark"\]\[data-dark-ink="false"\] img,\.native-layout #desktop-font-preview\[data-backdrop="light"\] img\{filter:none\}/);
 assert.match(css,/\.native-layout #desktop-font-preview\[data-backdrop="dark"\]\[data-ink-mode="mixed"\]\{--word-preview-paper:#7c828d;background:#7c828d\}/);
 assert.match(css,/\.native-layout #desktop-font-preview\[data-backdrop="dark"\]\[data-ink-mode="mixed"\] img\{filter:none\}/);
});

test('PowerPoint live insertion session shows PowerPoint copy, passes nativeHost, omits layout, and skips Word workspace calls',async()=>{
 const h=createHarness();
 const ticket='a'.repeat(64);
 const originalNative=h.context.native;
 h.context.native=async(action,payload)=>{
  if(action==='wordSessionRead'){
   h.calls.push({action,payload});
   return {host:'powerpoint',insertion:true,objects:[],hasDocumentContext:false,activePath:'/tmp/ppt-eq.bin',wordTicket:ticket};
  }
  return originalNative(action,payload);
 };

 assert.equal(await h.context.window.nativeOpenWordSession(ticket),true,JSON.stringify(h.messages));
 const stateCall=h.calls.find(c=>c.action==='state');
 assert.equal(stateCall.payload.nativeHost,'powerpoint');
 assert.equal(stateCall.payload.wordSession,true);
 assert.equal(stateCall.payload.wordSessionIsInsertion,true);

 assert.equal(h.$('title').textContent,'新建 PowerPoint 公式');
 assert.equal(h.$('subtitle').textContent,'输入或粘贴公式，完成后插入当前幻灯片；取消不会修改演示文稿。');
 assert.equal(h.$('word-session-save').textContent,'完成并插入');
 assert.equal(h.$('word-preview-title').textContent,'PowerPoint 排版预览');
 assert.equal(h.messages.at(-1).text,'输入或粘贴公式，完成后插入当前幻灯片。');
 assert.ok(!h.messages.some(m=>m.text.includes('未能读取文档列表，请回到 Word 重新打开')));

 assert.deepEqual(h.getStats(),{thumbnailCalls:0,refreshListCalls:0,documentLoadCalls:0});
 assert.equal(await h.context.window.nativeSyncWordWorkspace(),false);
 assert.equal(await h.context.window.nativeRefreshWordWorkspace(),false);
 assert.equal(await h.context.window.nativeRefreshWordDocumentList(),true);
 assert.equal(h.getStats().refreshListCalls,1);

 // Word layout controls must stay disabled during PowerPoint insertions and not dirty the draft.
 assert.equal(h.$('layout-mode').disabled,true);
 assert.equal(h.$('layout-format').disabled,true);
 h.$('layout-mode').value='numbered-right';
 h.$('layout-format').value='(#C1.#E1)';
 assert.equal(h.context.wordSessionChanged(),false);

 h.context.mf.value='x^{2}+y^{2}';
 h.setTypography(true,{sizes:{0:{value:'18',unit:'pt'}}});
 h.context.editingRuler=[{position:240,type:0}];
 assert.equal(h.context.wordSessionChanged(),true);

 // Bilingual live switch during PowerPoint insertion.
 h.context.window.setWorkbenchLanguage('en');
 assert.equal(h.$('title').textContent,'New PowerPoint Equation');
 assert.equal(h.$('word-session-save').textContent,'Finish and Insert');
 assert.equal(h.$('word-preview-title').textContent,'PowerPoint preview');

 assert.equal(await h.context.window.nativeCommitWordSession(),true);
 const insertCall=h.calls.find(c=>c.action==='wordSessionInsert');
 assert.ok(insertCall);
 assert.equal(Object.hasOwn(insertCall.payload,'layout'),false);
 assert.equal(insertCall.payload.ticket,ticket);
 assert.equal(insertCall.payload.input,'/tmp/ppt-eq.bin');
 assert.equal(insertCall.payload.latex,'x^{2}+y^{2}');
 assert.deepEqual(JSON.parse(JSON.stringify(insertCall.payload.typography)),{sizes:{0:{value:'18',unit:'pt'}}});
 assert.deepEqual(JSON.parse(JSON.stringify(insertCall.payload.ruler)),[{position:240,type:0}]);

 // Exiting session sends ended state with powerpoint host, then resets to word and Word preview title.
 const stateCalls=h.calls.filter(c=>c.action==='state').map(c=>c.payload);
 assert.equal(stateCalls.at(-2).wordSessionEnded,true);
 assert.equal(stateCalls.at(-2).nativeHost,'powerpoint');
 assert.equal(stateCalls.at(-1).wordSession,false);
 assert.equal(stateCalls.at(-1).nativeHost,'word');
 assert.equal(h.$('word-preview-title').textContent,'Word preview');
 assert.equal(h.messages.at(-1).text,'Saved to PowerPoint equation.');
});

test('PowerPoint live edit session uses PowerPoint copy across Chinese/English, save polling, failure, and cancel',async()=>{
 const h=createHarness();
 const ticket='b'.repeat(64);
 const originalNative=h.context.native;
 h.context.native=async(action,payload)=>{
  if(action==='wordSessionRead'){
   h.calls.push({action,payload});
   return {host:'powerpoint',objects:[{index:0,latex:'a+b',progId:'Equation.DSMT4'}],activeIndex:0,hasDocumentContext:false,activePath:'/tmp/ppt-edit.bin',wordTicket:ticket};
  }
  return originalNative(action,payload);
 };

 assert.equal(await h.context.window.nativeOpenWordSession(ticket),true,JSON.stringify(h.messages));
 assert.equal(h.$('title').textContent,'编辑 PowerPoint 中的原生公式');
 assert.equal(h.$('subtitle').textContent,'编辑后点击更新公式；也可以取消并保留 PowerPoint 原公式。');
 assert.equal(h.$('word-session-save').textContent,'更新公式');
 assert.equal(h.$('word-preview-title').textContent,'PowerPoint 排版预览');
 assert.equal(h.messages.at(-1).text,'已载入当前 PowerPoint 公式。');
 assert.ok(!h.messages.some(m=>m.text.includes('未能读取文档列表，请回到 Word 重新打开')));
 await new Promise(resolve=>setTimeout(resolve,60));
 assert.equal(h.getStats().thumbnailCalls,1,'PowerPoint edit sessions render the sidebar formula thumbnail');

 h.context.window.setWorkbenchLanguage('en');
 assert.equal(h.$('title').textContent,'Edit PowerPoint Equation');
 assert.equal(h.$('word-session-save').textContent,'Update Equation');
 assert.equal(h.$('word-preview-title').textContent,'PowerPoint preview');
 h.context.window.setWorkbenchLanguage('zh-Hans');
 assert.equal(h.$('word-preview-title').textContent,'PowerPoint 排版预览');

 // Failure status shows PowerPoint error message rather than Word.
 h.context.mf.value='a+b+c';
 h.context.native=async(action,payload)=>{
  h.calls.push({action,payload});
  if(action==='wordSessionSave')return {acknowledgement:true};
  if(action==='wordSessionStatus')return {state:'failed'};
  return {};
 };
 assert.equal(await h.context.window.nativeCommitWordSession(),false);
 assert.ok(h.messages.some(m=>m.text==='正在保存回 PowerPoint…'));
 assert.ok(h.messages.some(m=>m.error&&m.text.includes('PowerPoint 未能完成保存')&&!m.text.includes('Word')));

 // Cancel resets nativeHost to word and preview title back to Word 排版预览.
 assert.equal(await h.context.window.nativeCancelWordSession(),true);
 assert.equal(h.calls.filter(c=>c.action==='state').at(-1).payload.nativeHost,'word');
 assert.equal(h.$('word-preview-title').textContent,'Word 排版预览');
});

test('Preview backdrop toggle switches --word-preview-paper, tooltip, persistence, and bilingual labels without resetting on image swap',async()=>{
 const h=createHarness();
 const paper=h.$('desktop-font-preview');
 const toggle=h.$('preview-backdrop-toggle');
 const label=toggle.querySelector('.preview-backdrop-label');

 const swapFactory=vm.runInNewContext('('+preferences.slice(preferences.indexOf('function decodedPreviewSwap('),preferences.indexOf('\n let base='))+')');
 const image={style:{setProperty(){}},removeAttribute(){},parentElement:paper};
 const swap=swapFactory(image,()=>{},()=>({decoding:'async',naturalWidth:80,naturalHeight:24,async decode(){}}));

 // Initially unset: swapPreview keeps auto paper color (#fff) and defaults darkInk=true when pixel sampling is unavailable.
 await swap('data:image/svg+xml,<svg/>');
 assert.equal(paper.style.getPropertyValue('--word-preview-paper'),'#fff');
 assert.equal(paper.dataset.darkInk,'true');

 // Toggle to dark backdrop (#1b1e24) and persist preference.
 toggle.click();
 assert.equal(paper.dataset.backdrop,'dark');
 assert.equal(paper.style.getPropertyValue('--word-preview-paper'),'#1b1e24');
 assert.equal(h.store.get('equationlab.preview-backdrop'),'dark');
 assert.equal(toggle.getAttribute('aria-pressed'),'true');
 assert.equal(label.textContent,'深底');
 assert.equal(toggle.title,'切换预览底色（仅用于预览对照，深底自动适配深色字显示；导出与写回仍保持公式原色和透明背景）');

 // Subsequent preview swap must preserve user-selected dark backdrop.
 await swap('data:image/svg+xml,<svg id="2"/>');
 assert.equal(paper.style.getPropertyValue('--word-preview-paper'),'#1b1e24');

 // Switch to English and verify tooltip & label update.
 h.context.window.setWorkbenchLanguage('en');
 assert.equal(label.textContent,'Dark');
 assert.equal(toggle.title,'Toggle preview backdrop (preview only; dark ink auto-adapts on dark backdrop; exported equation keeps original colors and transparent background)');
 assert.equal(toggle.getAttribute('aria-label'),'Toggle preview backdrop (preview only; dark ink auto-adapts on dark backdrop; exported equation keeps original colors and transparent background)');

 // Toggle back to light backdrop (#ffffff).
 toggle.click();
 assert.equal(paper.dataset.backdrop,'light');
 assert.equal(paper.style.getPropertyValue('--word-preview-paper'),'#ffffff');
 assert.equal(h.store.get('equationlab.preview-backdrop'),'light');
 assert.equal(toggle.getAttribute('aria-pressed'),'false');
 assert.equal(label.textContent,'Light');

 // Restoring from persisted dark preference applies dark backdrop on startup, and broken storage does not throw.
 const restored=createHarness({storage:{'equationlab.preview-backdrop':'dark'}});
 assert.equal(restored.$('desktop-font-preview').dataset.backdrop,'dark');
 assert.equal(restored.$('desktop-font-preview').style.getPropertyValue('--word-preview-paper'),'#1b1e24');
 assert.equal(restored.$('preview-backdrop-toggle').getAttribute('aria-pressed'),'true');
 assert.equal(restored.$('preview-backdrop-toggle').querySelector('.preview-backdrop-label').textContent,'深底');

 const throwingStorage=createHarness({storage:'throw'});
 assert.doesNotThrow(()=>throwingStorage.$('preview-backdrop-toggle').click());
 assert.equal(throwingStorage.$('desktop-font-preview').dataset.backdrop,'dark');
});

test('decodedPreviewSwap classifies dark vs light ink via offscreen canvas luminance sampling',async()=>{
 let sampledPixels=new Uint8ClampedArray();
 let lastCanvasSize={width:0,height:0};
 const documentMock={
  createElement(tag){
   assert.equal(tag,'canvas');
   const canvas={
    width:0,height:0,
    getContext(kind){
     assert.equal(kind,'2d');
     return {
      drawImage(){lastCanvasSize={width:canvas.width,height:canvas.height};},
      getImageData(){return {data:sampledPixels};},
     };
    },
   };
   return canvas;
  },
 };
 const swapFactory=vm.runInNewContext(
  '('+preferences.slice(preferences.indexOf('function decodedPreviewSwap('),preferences.indexOf('\n let base='))+')',
  {document:documentMock}
 );
 const paper=createElement('desktop-font-preview');
 const image={style:{setProperty(){}},removeAttribute(){},parentElement:paper};
 const swap=swapFactory(image,()=>{},()=>({decoding:'async',naturalWidth:400,naturalHeight:100,async decode(){}}));

 // Black ink on transparent background -> darkInk="true", canvas scaled to <= 96px.
 sampledPixels=new Uint8ClampedArray([
  0,0,0,0,         // transparent background
  255,255,255,16,  // faint alpha <= 32 ignored for luminance
  0,0,0,255,       // solid black ink
  20,20,20,220,    // dark ink
 ]);
 await swap('data:image/png;base64,black');
 assert.equal(paper.dataset.darkInk,'true');
 assert.ok(lastCanvasSize.width<=96&&lastCanvasSize.height<=96);

 // Dark colored ink (deep red) -> darkInk="true" (invert + hue-rotate keeps red hue on dark backdrop).
 sampledPixels=new Uint8ClampedArray([
  0,0,0,0,
  180,20,20,255,
 ]);
 await swap('data:image/png;base64,red');
 assert.equal(paper.dataset.darkInk,'true');

 // White / bright ink prepared for dark slides -> darkInk="false" (never inverted).
 sampledPixels=new Uint8ClampedArray([
  0,0,0,0,
  255,255,255,255,
  245,245,245,220,
 ]);
 await swap('data:image/png;base64,white');
 assert.equal(paper.dataset.darkInk,'false');

 // Bright yellow ink -> darkInk="false".
 sampledPixels=new Uint8ClampedArray([
  0,0,0,0,
  255,235,60,255,
 ]);
 await swap('data:image/png;base64,yellow');
 assert.equal(paper.dataset.darkInk,'false');

 // Clearing preview removes darkInk and inkMode attributes.
 await swap(null);
 assert.equal(paper.dataset.darkInk,undefined);
 assert.equal(paper.dataset.inkMode,undefined);

 // P2-2: Mixed bicolor ink (both dark and light strokes on transparent background) -> inkMode="mixed", darkInk="false", neutral gray paper.
 sampledPixels=new Uint8ClampedArray([
  0,0,0,0,
  10,10,10,255,
  20,20,20,255,
  245,245,245,255,
  255,255,255,255,
 ]);
 await swap('data:image/png;base64,bicolor');
 assert.equal(paper.dataset.inkMode,'mixed');
 assert.equal(paper.dataset.darkInk,'false');
 assert.equal(paper.style.getPropertyValue('--word-preview-paper'),'#777');

 // P2-2: Opaque dark-background bitmap (no transparent pixels) -> never mis-inverted on dark backdrop.
 sampledPixels=new Uint8ClampedArray([
  20,20,20,255,
  25,25,25,255,
  240,240,240,255,
  20,20,20,255,
 ]);
 await swap('data:image/png;base64,opaque-dark');
 assert.equal(paper.dataset.darkInk,'false');
 assert.equal(paper.dataset.inkMode,'light');
});
