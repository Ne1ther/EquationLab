import {editorDependencies} from './helpers/editor-dependencies.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {performance} from 'node:perf_hooks';
import {readFile} from 'node:fs/promises';

const appSource=await readFile(new URL('../desktop/app.js',import.meta.url),'utf8');
const workspaceSource=await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8');
const draftIntegrationSource=await readFile(new URL('../desktop/draft-integration.js',import.meta.url),'utf8');
const cssSource=await readFile(new URL('../desktop/native.css',import.meta.url),'utf8');

const slice=(from,to)=>{
 const start=appSource.indexOf(from);
 const end=appSource.indexOf(to,start);
 assert.ok(start>=0,`Missing start marker: ${from}`);
 assert.ok(end>start,`Missing end marker: ${to}`);
 return appSource.slice(start,end);
};

function createSaveRetentionHarness(){
 const calls=[],messages=[],elements=new Map(),storedPreviewCalls=[];
 const defaults={'layout-mode':'inline','layout-format':'(#E1)','layout-chapter':'1','layout-section':'1'};
 const element=id=>{
  if(!elements.has(id)){
   elements.set(id,{
    id,hidden:false,disabled:false,readOnly:false,value:defaults[id]??'',textContent:'',
    classList:{toggle(){}},addEventListener(){},querySelectorAll:()=>[],replaceChildren(){},append(){},
    setAttribute(name,value){this[name]=value;},
   });
  }
  return elements.get(id);
 };
 let nativeBehavior=async()=>({});
 const context=vm.createContext({
  window:{
   workbenchEnglish:false,
   createDraftRecovery:()=>({initialize:async()=>{},schedule(){},clear:async()=>{},available:{}}),
   desktopTypographyReady:Promise.resolve(),
   desktopTypographyNew(){},
   desktopTypographyLoad(){},
   desktopTypographyChanged:()=>false,
   desktopTypographyPatch:()=>null,
   desktopTypographySnapshot:()=>null,
   resetEditorHistory(){},
   syncEquationMacros(){},
   clearSavedDrafts:async()=>{},
   desktopStoredPreview:url=>{storedPreviewCalls.push(url);},
  },
  crypto,performance,Date,setTimeout,clearTimeout,
  busy:false,wordNavigating:false,wordNavigationTimer:null,wordTicket:null,wordSaveQueued:false,
  wordOutcomeUnknown:false,wordCommitRunning:null,timer:null,revision:0,validationRequested:false,
  validationPending:false,valid:true,mode:'rebuild',idleWaiters:new Set(),source:null,selected:null,
  editingRuler:undefined,favorites:[],mf:{value:'',readOnly:false},
  $:element,
  document:{createElement:()=>({hidden:false,onload:null,onerror:null})},
  message:(text,error=false)=>messages.push({text,error}),
  requestWorkbenchSync(){},
  loadWordThumbnails(){},
  loadObjectLayout(obj){
   const layout=obj?.layout||{};
   element('layout-mode').value=layout.mode||'inline';
   element('layout-format').value=layout.numberFormat||'(#E1)';
   element('layout-chapter').value=String(layout.chapter??1);
   element('layout-section').value=String(layout.section??1);
  },
  wordLayout:()=>({
   mode:element('layout-mode').value,
   numberFormat:element('layout-format').value,
   chapter:Number(element('layout-chapter').value),
   section:Number(element('layout-section').value),
  }),
  renderModes(){
   const readOnly=context.mode==='characters'||!!context.selected?.error;
   context.mf.readOnly=readOnly;element('latex').readOnly=readOnly;
  },
  renderObjects(){return context.syncSidebar();},
  controls(){context.window.syncWordEditorControls?.();},
  changed(){context.controls();},
  validate:async()=>{context.valid=true;context.validationPending=false;},
  ensureValid:async()=>context.validate(),
  sourceEditMode:()=>context.mode,
  rulerPatch:()=>context.editingRuler===undefined?{}:{ruler:context.editingRuler},
  native:async(action,payload)=>{calls.push({action,payload});return nativeBehavior(action,payload);},
 });

 const workspaceBootstrap=appSource.slice(
  appSource.indexOf('window.wordDocumentWorkspace='),
  appSource.indexOf('\nfunction message(')
 );
 const code=[
  editorDependencies(appSource),
  workspaceSource,
  workspaceBootstrap,
  appSource.split('\n').find(l=>l.startsWith('function wordSourceUnavailable(')),
  appSource.split('\n').find(l=>l.startsWith('function syncSidebar(')),
  appSource.split('\n').find(l=>l.startsWith('function selectObject(')),
  slice('window.syncWordEditorControls=()=>{','async function ensureValid()'),
  appSource.split('\n').find(l=>l.startsWith('async function perform(')),
  slice('async function waitForEditorIdle(','window.nativeInsertWord='),
  slice('window.nativeSelectObject=async index=>','window.nativeFavorite='),
  slice('window.nativeOpenWordSession=async','async function loadWordDocument'),
  slice('async function bindSelectedWordFormula()',"$('word-session-save').onclick"),
  draftIntegrationSource,
 ].join('\n');

 vm.runInContext(code,context);
 return {context,calls,messages,element,storedPreviewCalls,setBehavior(fn){nativeBehavior=fn;}};
}

test('Word save retains edited row selection and canvas formula while releasing wordTicket and allowing same-row re-edit',async()=>{
 const h=createSaveRetentionHarness(),c=h.context;
 const ticket='a'.repeat(64),requestId='b'.repeat(64);
 const sha0='1'.repeat(64),sha1='2'.repeat(64),sha2='3'.repeat(64),sha2Updated='9'.repeat(64);
 const doc={
  hasDocumentContext:true,documentIdentity:'word:doc-1',documentSnapshot:10,documentName:'Thesis.docx',
  documentNumberingRevision:4,activeIndex:2,path:'/tmp/thesis.docx',activePath:'/tmp/thesis.docx#ole-3',
  objects:[
   {index:0,latex:'a+b',progId:'Equation.DSMT4',nativeSha256:sha0,layout:{mode:'numbered-right',numberFormat:'(#C1.#E1)',numberText:'(2.1)',chapter:2,section:1,equation:1}},
   {index:1,latex:'c+d',progId:'Equation.DSMT4',nativeSha256:sha1,layout:{mode:'numbered-right',numberFormat:'(#C1.#E1)',numberText:'(2.2)',chapter:2,section:1,equation:2}},
   {index:2,latex:'x^2+y^2',progId:'Equation.DSMT4',nativeSha256:sha2,layout:{mode:'numbered-right',numberFormat:'(#C1.#E1)',numberText:'(2.3)',chapter:2,section:1,equation:3}},
  ],
 };
 h.setBehavior(async(action,payload)=>{
  if(action==='wordSessionRead')return structuredClone(doc);
  if(action==='wordSessionSave')return {acknowledgement:true};
  if(action==='wordSessionStatus')return {
   state:'committed',
   change:{documentIdentity:doc.documentIdentity,documentSnapshot:doc.documentSnapshot,index:2,previousNativeSha256:sha2,nativeSha256:sha2Updated,numberingChanged:false},
  };
  if(action==='wordDocumentOpen')return {requestId,state:'queued'};
  if(action==='wordDocumentStatus')return {state:'queued'};
  return {};
 });

 assert.equal(await c.window.nativeOpenWordSession(ticket),true,JSON.stringify(h.messages));
 assert.equal(c.selected.index,2);
 c.mf.value='x^2+y^2=z^2';
 assert.equal(await c.window.nativeCommitWordSession(),true,JSON.stringify(h.messages));

 // 1. Live ticket is cleanly released (no fake live lock), while selection and canvas content are preserved.
 assert.equal(c.wordTicket,null);
 assert.equal(c.source,null);
 assert.equal(c.selected,null);
 assert.equal(c.mf.value,'x^2+y^2=z^2');
 assert.equal(c.window.wordDocumentWorkspace.retainedSelectedIndex,2);
 assert.equal(c.window.wordDocumentWorkspace.visibleSource(null).retainedSelectedIndex,2);
 assert.equal(c.window.hasRecoverableDraft(),false,'post-save formula stays clean until user edits again');

 // 2. Clicking the exact same row (index 2) reopens it live in Word without being blocked or prompting.
 assert.equal(await c.window.nativeSelectObject(2),true);
 const openCall=h.calls.find(call=>call.action==='wordDocumentOpen');
 assert.ok(openCall,'same-row click must request a fresh Word session');
 assert.equal(openCall.payload.target.index,2);
 assert.equal(openCall.payload.target.nativeSha256,sha2Updated);
 assert.equal(h.calls.some(call=>call.action==='confirmWordSessionSwitch'),false);
 await c.window.wordDocumentWorkspace.cancelPending();

 // 3. Clicking New clears retained selection and blanks the canvas.
 assert.equal(c.window.nativeNew(),true);
 assert.equal(c.window.wordDocumentWorkspace.retainedSelectedIndex,null);
 assert.equal(c.mf.value,'');
});

test('PowerPoint save retains edited deck row and allows clicking the same row to reactivate live editing',async()=>{
 const h=createSaveRetentionHarness(),c=h.context;
 const ticket='c'.repeat(64),reqId='d'.repeat(64);
 const sha0='4'.repeat(64),sha1='5'.repeat(64),sha1Updated='6'.repeat(64);
 h.setBehavior(async(action,payload)=>{
  if(action==='pptWorkspaceStatus')return {
   connected:true,
   active:{identity:'ppt:deck-1',name:'Slides.pptx'},
   presentations:[{identity:'ppt:deck-1',name:'Slides.pptx',readOnly:false,slideCount:5}],
  };
  if(action==='pptDocumentOpen')return {
   identity:'ppt:deck-1',name:'Slides.pptx',readOnly:false,slideCount:5,snapshotRevision:1,
   objects:[
    {index:0,slideId:101,slideIndex:1,shapeId:11,shapeName:'Eq 1',latex:'a',nativeSha256:sha0},
    {index:1,slideId:102,slideIndex:2,shapeId:12,shapeName:'Eq 2',latex:'b',nativeSha256:sha1},
   ],
  };
  if(action==='pptEquationActivate')return {requestId:reqId};
  if(action==='wordSessionRead')return {
   host:'powerpoint',documentIdentity:'ppt:deck-1',documentName:'Slides.pptx',
   activationMatch:'verified',requestId:reqId,slideId:102,shapeId:12,
   activeIndex:0,activePath:'/tmp/ppt.bin',
   objects:[{index:0,latex:'b',nativeSha256:sha1,progId:'Equation.DSMT4'}],
  };
  if(action==='wordSessionSave')return {acknowledgement:false,nativeSha256:sha1Updated};
  return {};
 });

 assert.equal(await c.window.pptWorkspace.openPresentation('ppt:deck-1'),true);
 assert.equal(await c.window.nativeSelectObject(1),true);
 assert.equal(await c.window.nativeOpenWordSession(ticket),true,JSON.stringify(h.messages));
 assert.equal(c.source.pptDeckIndex,1);
 c.mf.value='b+1';
 assert.equal(await c.window.nativeCommitWordSession(),true,JSON.stringify(h.messages));

 assert.equal(c.wordTicket,null);
 assert.equal(c.source,c.window.pptWorkspace.cachedDeck);
 assert.equal(c.window.pptWorkspace.retainedSelectedIndex,1);
 assert.equal(c.mf.value,'b+1');
 assert.equal(c.window.hasRecoverableDraft(),false);

 // Clicking the same row (1) reactivates it with the updated SHA without blocking.
 const beforeActivateCount=h.calls.filter(call=>call.action==='pptEquationActivate').length;
 assert.equal(await c.window.nativeSelectObject(1),true);
 const activates=h.calls.filter(call=>call.action==='pptEquationActivate');
 assert.equal(activates.length,beforeActivateCount+1);
 assert.equal(activates.at(-1).payload.expectedNativeSha256,sha1Updated);
});

test('Switching between normal equations avoids blanking stored preview, and switching chrome avoids bar jump/dim flash',()=>{
 const h=createSaveRetentionHarness(),c=h.context;
 c.source={
  path:'/tmp/doc.docx',
  objects:[
   {index:0,latex:'x',progId:'Equation.DSMT4',layout:{}},
   {index:1,latex:'y',progId:'Equation.DSMT4',layout:{}},
   {index:2,latex:'bad',progId:'Equation.DSMT4',error:'Unsupported',layout:{}},
  ],
 };
 c.selectObject(0,{scheduleValidation:false});
 h.storedPreviewCalls.length=0;

 // Normal -> normal does not flash-clear preview to null.
 c.selectObject(1,{scheduleValidation:false});
 assert.deepEqual(h.storedPreviewCalls,[]);

 // Error -> normal clears protected fallback preview.
 c.selected=c.source.objects[2];
 c.selectObject(0,{scheduleValidation:false});
 assert.deepEqual(h.storedPreviewCalls,[null]);

 // Session chrome stays steady during switching transition instead of hiding/jumping.
 c.wordTicket='e'.repeat(64);
 c.window.syncWordEditorControls();
 assert.equal(h.element('source-panel').hidden,false);
 assert.equal(h.element('word-session-actions').hidden,false);

 c.wordTicket=null;
 c.selected=null;
 const originalWorkspace=c.window.wordDocumentWorkspace;
 c.window.wordDocumentWorkspace={...originalWorkspace,switching:true,pending:true,wordDocumentUnavailable:false};
 c.window.syncWordEditorControls();
 assert.equal(h.element('source-panel').hidden,false,'keep session bar visible during transition');
 assert.equal(h.element('word-session-actions').hidden,false,'avoid action-bar blink during switch');
 assert.equal(h.element('word-session-cancel').disabled,true);

 c.window.wordDocumentWorkspace={...originalWorkspace,switching:false,pending:false,wordDocumentUnavailable:false};
 c.window.syncWordEditorControls();
 assert.equal(h.element('source-panel').hidden,true);
 assert.equal(h.element('word-session-actions').hidden,true);

 // CSS keeps inert editor card steady (opacity: 1) instead of greying out/flashing.
 assert.match(cssSource,/\.native-layout \.editor-card\[inert\]\{[^}]*opacity:1/);
});
