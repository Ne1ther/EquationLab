import {editorDependencies} from './helpers/editor-dependencies.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {performance} from 'node:perf_hooks';
import {access,mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createDocx,flatOpc,inspectDocx} from '../src/document.mjs';
import {inspectOle,makeOle} from '../src/native.mjs';
import {nativeSessionOperation} from '../src/word-native-session.mjs';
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
  editorDependencies(app),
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

test('Word single-owner delivery automatically rebinds once, keeps duplicate occurrences anchored and degrades silently',async()=>{
 for(const variant of ['verified','missing-anchor','mismatch','wrong-ticket','wrong-index','missing-context','retired','disconnected','dirty','edited-during-read']){
  const h=createHarness(),c=h.context,ticket='b'.repeat(64),digest='a'.repeat(64),timers=[];
  const row=index=>({index,mainDocument:true,nativeSha256:digest,latex:'x'});
  const single={wordTicket:ticket,hasDocumentContext:false,activeIndex:0,documentContext:{state:'missing'},objects:[row(0)]};
  const full={wordTicket:variant==='wrong-ticket'?'f'.repeat(64):ticket,hasDocumentContext:true,documentIdentity:'word:A',documentSnapshot:21,
   documentContext:{identity:'word:A',snapshot:21,index:1},activeIndex:variant==='wrong-index'?0:1,objects:[row(0),row(1)]};
  if(variant==='missing-context')delete full.documentContext;
  let calls=0;
  c.validationRunning=false;c.formulaKey=()=>'';c.setTimeout=fn=>{timers.push(fn);};
  const original=c.native;
  c.native=async(action,payload)=>{
   if(action==='wordSessionRead')return single;
   if(action==='wordWorkspaceStatus')return {connected:variant!=='disconnected',retiredIdentities:variant==='retired'?['word:A']:[],
    documents:['word:A','word:B'].map(identity=>({identity,name:'Same.docx',readOnly:false}))};
   if(action==='wordSessionRebind'){
    calls++;assert.equal(payload.start,true);assert.equal(payload.ticket,ticket);
    if(variant==='edited-during-read')c.mf.value='changed';
    return ['missing-anchor','mismatch'].includes(variant)?{state:'failed',reason:variant}:{state:'available',document:full};
   }
   return original(action,payload);
  };
  assert.equal(await c.window.nativeOpenWordSession(ticket),true);
  if(variant==='dirty')c.mf.value='changed';
  for(const fn of timers.splice(0))fn();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,variant==='dirty'?0:1,variant);
  assert.equal(c.wordTicket,ticket);
  if(variant==='verified'){
   assert.equal(c.source,full);assert.equal(c.selected.index,1);assert.equal(c.selected,single.objects[0]);
  }else{
   assert.equal(c.source,single,variant);
   assert.equal(!!single.documentRebinding,false);
   assert.equal(!!single.documentRebindFailed,false);
   assert.equal(h.messages.some(m=>m.error),false);
   if(variant==='dirty'||variant==='edited-during-read')assert.equal(c.mf.value,'changed');
   if(variant==='missing-anchor'){
    assert.equal(await c.window.nativeRebindWordDocument(),false);
    assert.equal(calls,2);assert.equal(single.documentRebindFailed,true);
   }
  }
 }
});

function favoriteWorkbench(latex,items=[]){
 const key='equationlab.favorites',frames=[];
 const {context:c,store,$}=createHarness({storage:{[key]:JSON.stringify(items)}});
 Object.assign(c,{
  groups:{},workbenchZoom:0,validationRunning:null,
  exportAvailable:()=>true,matrixContext:()=>null,canMoveEditorHistory:()=>false,
 });
 c.mf=createElement('formula',{value:latex});
 c.window.webkit={messageHandlers:{native:{postMessage:({payload})=>frames.push(payload)}}};
 c.window.wordDocumentWorkspace.visibleSource=source=>source;
 c.window.isEditorTypingActive=()=>true;
 vm.runInContext([
  slice('const editorCompositions=', 'const EDITOR_TYPING_COOLDOWN_MS='),
  slice('function beginEditorComposition(', 'function clipboardHTMLText('),
  slice('function message(', 'function status('),
  slice('const favoriteStorageKey=', 'function syncSidebar('),
  slice('const workbenchLastFields=', 'function requestWorkbenchSync('),
  slice('function workbenchFields(', "document.body.classList.add('workbench-canvas');"),
 ].join('\n'),c);
 const publish=()=>{
  const start=frames.length;
  c.publishWorkbenchState();
  return frames[start]??{};
 };
 return {c,$,button:$('add-favorite'),action:c.window.workbenchAction,publish,saved:()=>JSON.parse(store.get(key))};
}

test('Favorite star, native toggle and legacy click share trimmed keys, localized feedback and persisted state',async()=>{
 const {c,button,action,publish,saved}=favoriteWorkbench(' \tx+y\n',[{latex:'z',title:'Keep'}]);
 assert.equal(publish().currentEquationFavorited,false);
 assert.equal(button.disabled,false);
 assert.equal(button.getAttribute('aria-label'),'收藏当前公式');
 assert.equal(button.onclick(),true);
 const added=publish();
 assert.equal(added.message,'已收藏当前公式');
 assert.equal(added.currentEquationFavorited,true);
 assert.equal(added.favorites[0].latex,'x+y');
 assert.equal(Object.hasOwn(added,'objects'),false);
 assert.equal(button.getAttribute('aria-pressed'),'true');
 assert.equal(button.title,'取消收藏当前公式');
 assert.match(button.textContent,/★/);
 assert.deepEqual(saved(),[{latex:'x+y'},{latex:'z',title:'Keep'}]);
 const reopened=favoriteWorkbench('\u3000x+y\u00a0',saved());
 assert.equal(reopened.publish().currentEquationFavorited,true);
 assert.equal(await reopened.action('toggleFavorite',{expectedLatex:'x+y',expectedFavorited:true}),true);
 assert.equal(reopened.publish().message,'已取消收藏当前公式');
 assert.deepEqual(reopened.saved(),[{latex:'z',title:'Keep'}]);

 c.mf.value='\uFEFFx+y\u3000';
 await action('language',{value:'en'});
 assert.deepEqual(Object.keys(publish()),['latex']);
 assert.equal(button.getAttribute('aria-label'),'Remove from favorites');
 assert.equal(await action('click',{id:'add-favorite',expectedLatex:'x+y',expectedFavorited:true}),true);
 const removed=publish();
 assert.equal(removed.currentEquationFavorited,false);
 assert.equal(removed.message,'Removed current equation from favorites');
 assert.equal(button.getAttribute('aria-pressed'),'false');
 assert.equal(button.title,'Save current equation');
 assert.match(button.textContent,/☆/);
 assert.deepEqual(saved(),[{latex:'z',title:'Keep'}]);
 assert.equal(await action('toggleFavorite',{expectedLatex:'x+y',expectedFavorited:false}),true);
 const restored=publish();
 assert.equal(restored.message,'Saved current equation to favorites');
 assert.equal(restored.currentEquationFavorited,true);
 assert.deepEqual(saved(),[{latex:'x+y'},{latex:'z',title:'Keep'}]);
 assert.equal(await action('removeFavorite',{latex:' x+y '}),true);
 const viaMenu=publish();
 assert.equal(viaMenu.currentEquationFavorited,false);
 assert.equal(viaMenu.message,'Removed current equation from favorites');
 assert.equal(button.getAttribute('aria-pressed'),'false');
});

test('A delayed character preview and image decode cannot remove the previously displayed favorite',async()=>{
 const {c,$,button,action,publish,saved}=favoriteWorkbench('x',['x']);
 const input=createElement('replacement',{dataset:{offset:'4'},value:'x'});
 $('character-editor').querySelectorAll=()=>[input];
 c.selected={index:0,latex:'x',editorBaseline:'x',characters:[{offset:4,char:'x'}]};
 c.source={path:'original.docx',objects:[c.selected]};
 c.mode='characters';
 vm.runInContext([
  slice('function formulaKey(', 'function editorDraftKey('),
  slice('function sourceEditMode(', 'function wordSourceUnavailable('),
  slice('function status(', '// A typography-only'),
  slice('async function validate(){','function changed('),
  slice('async function previewCharacterEdit()', 'function switchEditMode('),
 ].join('\n'),c);
 c.validatedFormulaKey=c.formulaKey();
 assert.equal(publish().canToggleFavorite,true);
 const expected={expectedLatex:'x',expectedFavorited:true};
 let finishPreview,finishDecode;
 c.native=(action,payload)=>{
  assert.equal(action,'editPreview');
  assert.equal(payload.mode,'characters');
  assert.equal(payload.replacements[4],'y');
  return new Promise(resolve=>{finishPreview=resolve;});
 };
 c.window.desktopFontPreview=()=>new Promise(resolve=>{finishDecode=resolve;});
 input.value='y';
 const pending=c.previewCharacterEdit();
 assert.equal(c.mf.value,'x');
 assert.equal(button.onclick(),false,'reject even before the next workbench frame');
 assert.equal(await action('toggleFavorite',expected),false);
 assert.equal(publish().canToggleFavorite,false);
 assert.equal(button.disabled,true);
 finishPreview({latex:'y',svg:'new-preview'});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(c.mf.value,'x');
 assert.equal(await action('click',{id:'add-favorite',...expected}),false);
 assert.deepEqual(saved(),[{latex:'x'}]);
 finishDecode(true);
 await pending;
 const next=publish();
 assert.equal(next.latex,'y');
 assert.equal(next.canToggleFavorite,true);
 assert.equal(next.currentEquationFavorited,false);
 assert.equal(await action('toggleFavorite',expected),false);
 assert.equal(await action('toggleFavorite',{expectedLatex:'y',expectedFavorited:false}),true);
 assert.deepEqual(saved(),[{latex:'y'},{latex:'x'}]);
 input.value='z'; // Dirty input before a new preview starts.
 assert.equal(publish().canToggleFavorite,false);
 assert.equal(button.onclick(),false);
 assert.deepEqual(saved(),[{latex:'y'},{latex:'x'}]);
});

test('Native star actions reject stale LaTeX, stale membership and missing or mistyped expectations',async()=>{
 const {c,button,action,publish,saved}=favoriteWorkbench(' x ',['x','y']);
 const initial=publish(),expected={expectedLatex:initial.latex.trim(),expectedFavorited:initial.currentEquationFavorited};
 let writes=0;
 const write=c.localStorage.setItem;
 c.localStorage.setItem=(...args)=>{writes++;write(...args);};
 c.mf.value='y'; // Same membership, different formula inside one 16 ms sync window.
 assert.equal(button.onclick(),false);
 assert.equal(await action('toggleFavorite',expected),false);
 assert.equal(await action('click',{id:'add-favorite',...expected}),false);
 c.mf.value=' x ';
 for(const invalid of [{},{expectedLatex:'x'},{expectedFavorited:true},
  {...expected,expectedLatex:' x '},{...expected,expectedFavorited:1},{...expected,expectedFavorited:false}]){
  assert.equal(await action('toggleFavorite',invalid),false);
 }
 assert.equal(writes,0);
 assert.equal(await action('toggleFavorite',expected),true);
 assert.equal(await action('toggleFavorite',expected),false,'a repeated click must not re-add the removed favorite');
 assert.equal(await action('click',{id:'add-favorite',...expected}),false);
 assert.equal(writes,1);
 assert.deepEqual(saved(),[{latex:'y'}]);
});

test('IME composition, pending commit and workspace locks block star, removal and rename together',async()=>{
 const {c,$,button,action,publish,saved}=favoriteWorkbench('x',['x']);
 const expected={expectedLatex:'x',expectedFavorited:true};
 assert.equal(publish().canToggleFavorite,true);
 const blocked=async()=>{
  assert.equal(button.onclick(),false);
  assert.equal(await action('toggleFavorite',expected),false);
  assert.equal(await action('removeFavorite',{latex:'x'}),false);
  assert.equal(await action('renameFavorite',{latex:'x',title:'changed'}),false);
  assert.deepEqual(saved(),[{latex:'x'}]);
 };
 for(const target of [c.mf,$('latex')]){
  target.value='x';
  target.dispatchEvent({type:'compositionstart'});
  await blocked();
  assert.equal(publish().canToggleFavorite,false);
  assert.equal(button.disabled,true);
  target.dispatchEvent({type:'compositionend'});
  await blocked();
  target.dispatchEvent({type:'input',isComposing:false});
  assert.equal(publish().canToggleFavorite,true,'ordinary rebuild validation does not block the star');
 }
 c.window.pptWorkspace={pending:false};
 for(const [object,key] of [[c,'busy'],[c,'wordNavigating'],[c,'wordOutcomeUnknown'],
  [c.window.wordDocumentWorkspace,'pending'],[c.window.pptWorkspace,'pending']]){
  object[key]=true;
  await blocked();
  assert.equal(publish().canToggleFavorite,false,key);
  object[key]=false;
  assert.equal(publish().canToggleFavorite,true,key);
 }
});

test('Empty, error and busy states reject star actions and failed writes leave membership intact',async()=>{
 const {c,$,button,action,publish,saved}=favoriteWorkbench('x',['x']);
 const expected={expectedLatex:'x',expectedFavorited:true};
 assert.equal(publish().currentEquationFavorited,true);
 const blocked=async()=>{
  publish();
  assert.equal(button.disabled,true);
  assert.equal(button.onclick(),false);
  assert.equal(await action('toggleFavorite',expected),false);
  assert.equal(await action('click',{id:'add-favorite',...expected}),false);
  assert.deepEqual(saved(),[{latex:'x'}]);
 };
 c.mf.value=' \t\u3000';await blocked();
 c.mf.value='x';c.busy=true;await blocked();
 c.busy=false;$('native-status').classList.add('error');await blocked();
 $('native-status').classList.toggle('error',false);
 c.selected={index:0,latex:'x',error:'read-only'};c.source={objects:[c.selected]};$('latex').value='x';
 await blocked();
 assert.equal(button.getAttribute('aria-pressed'),'false');
 c.selected=null;c.source=null;publish();
 c.localStorage.setItem=()=>{throw Error('quota');};
 assert.equal(await action('toggleFavorite',expected),false);
 const failure=publish();
 assert.equal(failure.messageError,true);
 assert.equal(failure.message,'未能保存收藏夹。');
 assert.equal(button.getAttribute('aria-pressed'),'true');
 assert.deepEqual(saved(),[{latex:'x'}]);
 c.mf.value='y';publish();
 assert.equal(button.onclick(),false);
 assert.equal(button.getAttribute('aria-pressed'),'false');
 assert.deepEqual(saved(),[{latex:'x'}]);
});

test('Typing with 150 document rows and 50 favorites reads no cards and sends only membership transitions',()=>{
 const {c,button,publish}=favoriteWorkbench('a',Array.from({length:50},(_,i)=>'x_'+i));
 c.source={objects:Array.from({length:150},(_,index)=>({index,latex:'x_'+index}))};
 c.reads=0;
 vm.runInContext('favorites=new Proxy(favorites,{get(list,key){if(key!=="length")reads++;return list[key];}})',c);
 assert.equal(publish().favorites.length,50);
 assert.ok(c.reads>0);
 c.reads=0;
 let updates=0;
 const set=button.setAttribute.bind(button);
 button.setAttribute=(key,value)=>{if(key==='aria-pressed')updates++;set(key,value);};
 for(let i=0;i<25;i++){
  c.mf.value='a_'+i;
  assert.deepEqual(Object.keys(publish()),['latex']);
 }
 assert.equal(updates,0);
 c.mf.value='  x_49 ';
 assert.equal(publish().currentEquationFavorited,true);
 c.mf.value='x_0';
 assert.deepEqual(Object.keys(publish()),['latex']);
 c.mf.value='x_0+1';
 assert.equal(publish().currentEquationFavorited,false);
 assert.equal(updates,2);
 assert.equal(c.reads,0);
});

test('Favorites migrate legacy strings, preserve other names, and support rename, delete and 50 items',async()=>{
 const key='equationlab.favorites';
 const {context:c,store,$}=createHarness({storage:{[key]:JSON.stringify(['x','y','x'])}});
 vm.runInContext(slice('const favoriteStorageKey=', 'function syncSidebar(')+
  slice('window.workbenchAction=async', " if(action==='click'){")+'};',c);
 const saved=()=>JSON.parse(store.get(key));
 assert.deepEqual(saved(),[{latex:'x'},{latex:'y'}]);
 assert.equal(await c.window.workbenchAction('renameFavorite',{latex:'y',title:'  My equation  '}),true);
 c.mf.value='z';c.window.syncFavoriteButton();$('add-favorite').onclick();
 assert.deepEqual(saved(),[{latex:'z'},{latex:'x'},{latex:'y',title:'My equation'}]);
 $('add-favorite').onclick();
 assert.equal(await c.window.workbenchAction('removeFavorite',{latex:'x'}),true);
 assert.equal(await c.window.workbenchAction('removeFavorite',{latex:'x'}),false);
 assert.deepEqual(saved(),[{latex:'y',title:'My equation'}]);
 await c.window.workbenchAction('renameFavorite',{latex:'y',title:'  '});
 assert.deepEqual(saved(),[{latex:'y'}]);
 for(let i=0;i<52;i++){c.mf.value='x_'+i;c.window.syncFavoriteButton();$('add-favorite').onclick();}
 assert.equal(saved().length,50);assert.deepEqual(saved()[49],{latex:'x_2'});
 c.localStorage.setItem=()=>{throw Error('quota');};
 assert.equal(await c.window.workbenchAction('removeFavorite',{latex:'x_2'}),false);
 assert.equal(vm.runInContext('favorites.length',c),50);
});

test('Actual editor actions cancel Word A, load copy B, then Update only the fresh ticket for A',async()=>{
 const h=createHarness(),c=h.context,oldTicket='a'.repeat(64),newTicket='b'.repeat(64),requestId='c'.repeat(64);
 const row=()=>({index:0,latex:'x',nativeSha256:'d'.repeat(64),progId:'Equation.DSMT4'});
 const owner={name:'A.docx',identity:'word:A',readOnly:false},original=c.native;
 c.native=async(action,payload)=>{
  if(action==='wordWorkspaceStatus')return {revision:2,connected:true,active:owner,documents:[owner],retiredIdentities:[]};
  if(action==='open')return {path:'/files/B.docx',objects:[row()]};
  if(action==='wordDocumentOpen'){h.calls.push({action,payload});return {requestId};}
  if(action==='wordDocumentStatus')return {state:'delivered',requestId};
  if(action==='wordSessionRead')return {
   wordTicket:payload.ticket,hasDocumentContext:true,documentIdentity:owner.identity,documentName:owner.name,
   documentSnapshot:payload.ticket===oldTicket?1:2,activePath:payload.ticket===oldTicket?'/old-owner':'/new-owner',
   activeIndex:0,objects:[row()]
  };
  return original(action,payload);
 };
 vm.runInContext(await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8'),c);
 vm.runInContext(slice('window.wordDocumentWorkspace=window.createWordDocumentWorkspace','window.nativeResumeWordDocument=')+
  slice('let fileCopyGeneration=0','function renderObjects('),c);
 assert.equal(await c.window.nativeOpenWordSession(oldTicket),true);
 assert.equal(await c.window.nativeCancelWordSession(),true);
 assert.equal(await c.window.nativeOpen(),true);
 assert.equal(c.window.wordDocumentWorkspace.sourceKind,'fileCopy');
 assert.equal(c.window.wordDocumentWorkspace.documentIdentity,null);
 assert.equal(await c.window.nativeChooseWordDocument('word:A'),true);
 assert.deepEqual(h.calls.filter(r=>r.action==='wordDocumentOpen').map(r=>r.payload.documentIdentity),['word:A']);
 assert.equal(await c.window.nativeOpenWordSession(newTicket,requestId),true);
 assert.equal(h.$('word-session-save').textContent,'更新公式');
 c.mf.value='x+1';
 assert.equal(await c.window.nativeCommitWordSession(),true,JSON.stringify(h.messages));
 const saves=h.calls.filter(r=>r.action==='wordSessionSave');
 assert.equal(saves.length,1);assert.equal(saves[0].payload.ticket,newTicket);assert.equal(saves[0].payload.input,'/new-owner');
});

for(const destination of ['word','powerpoint']){
 for(const first of ['cancel','preview','delete-before-read']){
  test(`Switching to ${destination} preserves character input delivered during cancel (${first})`,async t=>{
   const {context:c,$,calls}=createHarness();
   const card=createElement('editor-card'),editor=$('character-editor');
   c.document.querySelector=selector=>selector==='.editor-card'?card:null;
   c.document.createElement=tag=>createElement(tag,{append(child){this.children.push(child);}});
   editor.replaceChildren=()=>{editor.children=[];};
   editor.append=label=>editor.children.push(...label.children);
   editor.querySelectorAll=()=>editor.children;
   const target={identity:'word:B',name:'B.docx',readOnly:false};
   const deck={identity:'ppt:/tmp/B.pptx',name:'B.pptx',slideCount:1};
   const dir=await mkdtemp(join(tmpdir(),'el-detach-')),output=join(dir,'export.docx');
   const previous=process.env.EQUATIONLAB_DATA_DIR;
   process.env.EQUATIONLAB_DATA_DIR=dir;
   t.after(async()=>{
    if(previous===undefined)delete process.env.EQUATIONLAB_DATA_DIR;else process.env.EQUATIONLAB_DATA_DIR=previous;
    await rm(dir,{recursive:true,force:true});
   });
   const {desktopRequest}=await import('../src/desktop-rpc.mjs?detach-'+destination+'-'+first);
   t.mock.method(globalThis,'fetch',async(url,options)=>{
    const operation=new URL(url).pathname.slice('/api/'.length);
    const result=await nativeSessionOperation(operation,JSON.parse(options.body));
    return {ok:true,json:async()=>result};
   });
   const ole=makeOle('x'),native=inspectOle(ole).native.toString('base64');
   const {ticket}=await nativeSessionOperation('native-open',{session:'984112',native,...destination==='powerpoint'
    ?{host:'powerpoint'}:{document:{ooxml:await flatOpc(await createDocx([{latex:'a'},{ole}])),index:1,name:'A.docx'}}});
   t.after(async()=>{
    await nativeSessionOperation('native-cancel',{ticket}).catch(()=>{});
    await nativeSessionOperation('native-poll',{ticket}).catch(()=>{});
   });
   const initial=Promise.withResolvers(),cancelStarted=Promise.withResolvers(),cancel=Promise.withResolvers();
   const readPreview=Promise.withResolvers(),previewRead=Promise.withResolvers(),reply=Promise.withResolvers();
   const original=c.native,errors=[],ended=Promise.withResolvers();
   c.native=async(action,payload)=>{
    if(action==='state'&&payload.endedWordTicket===ticket)ended.resolve();
    if(action==='wordWorkspaceStatus')return {connected:true,documents:[target],active:target};
    if(action==='pptWorkspaceStatus')return {connected:true,presentations:[deck]};
    if(!['wordSessionCancel','editPreview','export','draftSave','draftRestore','draftStatus','draftClear'].includes(action))return original(action,payload);
    calls.push({action,payload});
    if(action==='wordSessionCancel'){cancelStarted.resolve();await cancel.promise;}
    const char=action==='editPreview'&&Object.values(payload.replacements)[0];
    if(char==='x')await initial.promise;
    if(char==='z'&&first==='delete-before-read')await readPreview.promise;
    try{
     const result=await desktopRequest({action,payload:{...payload,...action==='export'?{output}:{}}});
     if(char==='z'){previewRead.resolve();await reply.promise;}
     return result;
    }catch(error){errors.push(error.message);throw error;}
   };
   vm.runInContext(await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8'),c);
   vm.runInContext(slice('window.wordDocumentWorkspace=window.createWordDocumentWorkspace','window.nativeResumeWordDocument=')+
    slice('let validationRunning=', 'window.syncWordEditorControls=')+
    slice('async function ensureValid()','function changed(')+
    slice('function sourceEditMode()', 'function wordSourceUnavailable()')+
    slice('function renderModes()', "$('save-edit').onclick="),c);
   c.crypto=crypto;
   for(const script of ['draft-recovery','draft-integration']){
    vm.runInContext(await readFile(new URL('../desktop/'+script+'.js',import.meta.url),'utf8'),c);
   }
   const owner=await desktopRequest({action:'wordSessionRead',payload:{ticket}});
   const row=owner.objects[owner.activeIndex];row.editorBaseline=row.latex;
   c.wordTicket=ticket;c.source=owner;c.selected=row;c.mf.value=row.latex;c.mode='characters';
   c.loadObjectLayout(row);c.renderModes();
   if(destination==='powerpoint')assert.equal(c.wordLayout().mode,'unknown');
   const input=editor.children[0];
   input.dataset.offset=String(input.dataset.offset);
   assert.equal(c.wordSessionChanged(),false);
   const initialPreview=input.oninput();
   const switching=destination==='word'?c.window.nativeChooseWordDocument(target.identity):c.window.nativeChoosePowerPointPresentation(deck.identity);
   const lockedAtStart=card.inert&&editor.inert&&(input.disabled||input.readOnly);
   await new Promise(resolve=>setImmediate(resolve));
   assert.equal(calls.some(call=>call.action==='wordSessionCancel'),false,'finish the in-flight preview before cancel');
   initial.resolve();await initialPreview;
   await Promise.race([cancelStarted.promise,switching]);
   assert.equal(calls.filter(call=>call.action==='wordSessionCancel').length,1,errors.join());
   assert.ok(lockedAtStart&&card.inert&&editor.inert&&(input.disabled||input.readOnly));
   // Simulate an already queued WebKit input event, even on an inert subtree.
   input.value='z';const validating=input.oninput();
   assert.equal(calls.findLast(call=>call.action==='editPreview').payload.replacements[input.dataset.offset],'z');
   if(first==='preview'){reply.resolve();await validating;}
   if(first==='cancel')await previewRead.promise;
   cancel.resolve();
   // Wait for the real native deletion and the desktop cancellation reply.
   await Promise.race([ended.promise,switching]);
   assert.equal(c.wordTicket,null);
   for(const path of new Set([owner.path,owner.activePath]))await assert.rejects(access(path),{code:'ENOENT'});
   readPreview.resolve();reply.resolve();await validating;
   assert.equal(await switching,false);
   assert.deepEqual(errors,[]);
   assert.equal(c.source.recoveredDraft,true);assert.notEqual(c.source.path,owner.path);
   assert.equal(c.source.wordTicket,undefined);assert.equal(c.source.documentIdentity,undefined);
   assert.equal(c.selected,c.source.objects[0]);assert.equal(c.selected.nativeSha256,row.nativeSha256);
   assert.equal(c.mode,'characters');assert.equal(editor.children[0],input);assert.equal(input.value,'z');
   assert.equal(c.mf.value,'z');assert.equal($('latex').value,'z');
   assert.equal(editor.inert,false);assert.equal(input.disabled||input.readOnly,false);
   assert.equal(calls.some(({action})=>['wordDocumentOpen','pptDocumentOpen'].includes(action)),false);
   const saved=calls.findLast(call=>call.action==='draftSave').payload;
   assert.equal(saved.source.path,c.source.path);assert.equal(saved.draft.latex,'z');
   assert.equal(saved.draft.mode,'characters');assert.equal(saved.draft.replacements[input.dataset.offset],'z');
   assert.equal(await c.window.nativeExport(),true,errors.join());
   assert.equal((await inspectDocx(await readFile(output))).objects[0].latex,'z');
   assert.equal($('layout-mode').disabled,false);
   input.value='q';await input.oninput();
   assert.equal(c.valid,true);assert.equal(c.mf.value,'q');
   assert.equal(calls.findLast(call=>call.action==='editPreview').payload.input,c.source.path);
   assert.equal(await c.window.nativeExport(),true,errors.join());
   assert.equal((await inspectDocx(await readFile(output))).objects[0].latex,'q');
   assert.deepEqual(errors,[]);
   await c.window.draftRecovery.clear();
  });
 }
}

test('Saving a name-only PowerPoint edit in B never reopens the same-named cached A',async()=>{
 const {context:c,messages}=createHarness();
 const original=c.native,opened=[];
 const a={identity:'ppt:/a/report.pptx',name:'report.pptx'};
 const b={identity:'ppt:/b/report.pptx',name:a.name};
 c.native=async(action,payload)=>{
  if(action==='pptWorkspaceStatus')return {connected:true,active:b,presentations:[a,b]};
  if(action==='pptDocumentOpen'){opened.push(payload.identity);return {...a,objects:[{index:0,latex:'A'}]};}
  if(action==='wordSessionRead')return {
   host:'powerpoint',documentName:b.name,activeIndex:0,objects:[{index:0,latex:'B',progId:'Equation.DSMT4'}],
   activePath:'/tmp/B.bin',wordTicket:payload.ticket
  };
  return original(action,payload);
 };
 vm.runInContext(await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8'),c);
 vm.runInContext(slice('window.wordDocumentWorkspace=window.createWordDocumentWorkspace','window.nativeResumeWordDocument='),c);
 assert.equal(await c.window.nativeChoosePowerPointPresentation(a.identity),true);
 assert.equal(await c.window.nativeOpenWordSession('b'.repeat(64)),true,JSON.stringify(messages));
 assert.equal(c.mf.value,'B');
 c.mf.value='B+1';
 assert.equal(await c.window.nativeCommitWordSession(),true,JSON.stringify(messages));
 await new Promise(resolve=>setTimeout(resolve,10));
 assert.deepEqual(opened,[a.identity]);
 assert.equal(c.window.pptWorkspace.activeDeckIdentity,null);
 assert.equal(c.source,null);assert.equal(c.window.pptWorkspace.cachedDeck.objects[0].latex,'A');
});

test('Favorite migration, add and rename trim LaTeX keys and cap titles at 128 Unicode code points',async()=>{
 const key='equationlab.favorites',long='🌙'.repeat(129),expected='🌙'.repeat(128);
 for(const old of [
  ['  x ',{latex:'x',title:'  '+long+'  '},'x\n','\t y '],
  [{latex:'\tx '},{latex:'x',title:long},{latex:' x',title:'ignored'},{latex:' y '},{latex:'  '}],
 ]){
  const {context:c,store,$}=createHarness({storage:{[key]:JSON.stringify(old)}});
  vm.runInContext(slice('const favoriteStorageKey=', 'function syncSidebar(')+
   slice('window.workbenchAction=async', " if(action==='click'){")+'};',c);
  const saved=()=>JSON.parse(store.get(key));
  assert.deepEqual(saved(),[{latex:'x',title:expected},{latex:'y'}]);
  c.mf.value=' \t y\n';c.window.syncFavoriteButton();$('add-favorite').onclick();
  assert.deepEqual(saved(),[{latex:'x',title:expected}]);
  $('add-favorite').onclick();
  assert.deepEqual(saved(),[{latex:'y'},{latex:'x',title:expected}]);
  const rename=title=>c.window.workbenchAction('renameFavorite',{latex:' x ',title});
  assert.equal(await rename('  '+'甲'.repeat(127)+'🧪tail '),true);
  assert.equal(saved()[1].title,'甲'.repeat(127)+'🧪');
  await rename('x'.repeat(127)+' tail');
  assert.equal(saved()[1].title,'x'.repeat(127));
  await rename('  \n');assert.deepEqual(saved()[1],{latex:'x'});
  c.mf.value=' x + y ';c.window.syncFavoriteButton();$('add-favorite').onclick();
  assert.equal(saved()[0].latex,'x + y','internal spacing is meaningful');
  assert.equal(await c.window.workbenchAction('removeFavorite',{latex:' x + y\t'}),true);
  assert.equal(saved().length,2);
  c.mf.value='\u3000x\u00a0';c.window.syncFavoriteButton();$('add-favorite').onclick();
  assert.deepEqual(saved(),[{latex:'y'}]);
 }
});
