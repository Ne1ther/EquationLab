import {editorDependencies} from './helpers/editor-dependencies.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {performance} from 'node:perf_hooks';
import {readFile,access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {createDocx,flatOpc,inspectDocx} from '../src/document.mjs';
import {inspectOle} from '../src/native.mjs';
import {nativeSessionOperation} from '../src/word-native-session.mjs';

const appSource=await readFile(new URL('../desktop/app.js',import.meta.url),'utf8');
const sourceDocx=await readFile(new URL('../docs/examples/equation-lab-30-formulas.docx',import.meta.url));
const sourceDocument=await inspectDocx(sourceDocx);
const sourceOpc=await flatOpc(sourceDocx);
const expectedFormula26=sourceDocument.objects[25];
const expectedNative26=inspectOle(expectedFormula26.ole).native;
const expectedHash26=createHash('sha256').update(expectedNative26).digest('hex');

let nextSession=97000000n;
const liveTickets=new Set();
test.afterEach(async()=>{
 for(const ticket of liveTickets){await nativeSessionOperation('native-cancel',{ticket}).catch(()=>{});await nativeSessionOperation('native-poll',{ticket}).catch(()=>{});}
 liveTickets.clear();
});

async function openDocument(index){
 const native=inspectOle(sourceDocument.objects[index].ole).native;
 const opened=await nativeSessionOperation('native-open',{session:String(nextSession++),native:native.toString('base64'),document:{ooxml:sourceOpc,index,name:'Equation Lab 30 formula test'}});
 liveTickets.add(opened.ticket);
 return {opened,native};
}

async function withLocalNativeService(fn){
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async(url,options)=>{
  const parsed=new URL(url);assert.equal(parsed.origin,'http://127.0.0.1:37952');
  const operation=parsed.pathname.replace('/api/',''),body=JSON.parse(options.body);
  try{return {ok:true,json:async()=>await nativeSessionOperation(operation,body)};}
  catch(error){return {ok:false,json:async()=>({error:error.message})};}
 };
 try{return await fn();}finally{globalThis.fetch=originalFetch;}
}

function createEditor(native){
 const calls=[],messages=[],elements=new Map();let timerId=0,clock=0,context;
 const element=id=>{if(!elements.has(id))elements.set(id,{hidden:false,disabled:false,textContent:'',querySelectorAll:()=>[]});return elements.get(id);};
 context=vm.createContext({window:{syncEquationMacros(){}},performance:{now:()=>++clock},busy:false,wordNavigating:false,wordNavigationTimer:null,wordTicket:null,wordSaveQueued:false,wordOutcomeUnknown:false,wordCommitRunning:null,timer:null,revision:0,validationRequested:false,validationPending:false,valid:true,idleWaiters:new Set(),source:null,selected:null,mode:'rebuild',editingRuler:undefined,mf:{value:'',readOnly:false},
  $:element,controls(){},message:text=>messages.push(text),requestWorkbenchSync(){},renderObjects(){},loadWordThumbnails(){},syncSidebar:async()=>{},validate:async()=>{},
  selectObject(index){context.selected=context.source.objects[index];context.mf.value=context.selected.latex;context.selected.editorBaseline=context.mf.value;},
  wordSessionChanged:()=>context.mf.value!==context.selected?.editorBaseline,
  resetEditorHistory(){},desktopTypographyLoad(){},desktopTypographyPatch(){return null;},renderModes(){},
  ensureValid:async()=>{},sourceEditMode:()=>context.mode,rulerPatch:()=>context.editingRuler===undefined?{}:{ruler:context.editingRuler},
  setTimeout:()=>++timerId,clearTimeout(){},
  native:async(action,payload)=>{calls.push({action,payload});return native(action,payload);}
 });
 const perform=appSource.split('\n').find(line=>line.startsWith('async function perform('));
 const idle=appSource.slice(appSource.indexOf('async function waitForEditorIdle('),appSource.indexOf('function resetNewFormula()'));
 const reset='function resetNewFormula(){source=null;selected=null;mf.value="";mf.readOnly=false;}';
 const open=appSource.slice(appSource.indexOf('window.nativeOpenWordSession=async'),appSource.indexOf('async function loadWordThumbnails'));
 const cancel=appSource.slice(appSource.indexOf('window.nativeCancelWordSession=async()=>{'),appSource.indexOf("$('word-session-save').onclick="));
 vm.runInContext([editorDependencies(appSource),perform,idle,reset,open,cancel].join('\n'),context);
 return {context,calls,messages};
}

function installWordBrowse(context){
 const browse=appSource.slice(appSource.indexOf('function syncSidebar(ended=false'),appSource.indexOf('window.nativeFavorite='));
 vm.runInContext(browse,context);
}

test('A failed full list retries the same owner once after the draft is clean',async()=>{
 const code=appSource.slice(appSource.indexOf('window.nativeSyncWordWorkspace=async'),appSource.indexOf('window.nativeRefreshWordWorkspace='));
 const calls=[];
 let dirty=true;
 const context=vm.createContext({window:{wordDocumentWorkspace:{
  syncCurrent:async()=>false,select:async(index,options)=>{calls.push([index,options.reload,options.fallbackToDocument]);return true;}
 }},source:{documentIdentity:'word:1',hasDocumentContext:true,documentLoadFailed:true,documentPosition:2,documentNumberingRevision:4},
 selected:{index:0},wordTicket:'owner',busy:false,wordNavigating:false,wordOutcomeUnknown:false,wordCommitRunning:null,wordSessionChanged:()=>dirty});
 vm.runInContext(code,context);
 assert.equal(await context.window.nativeSyncWordWorkspace(),false);
 assert.deepEqual(calls,[]);
 dirty=false;
 assert.equal(await context.window.nativeSyncWordWorkspace(),true);
 assert.equal(await context.window.nativeSyncWordWorkspace(),false);
 assert.deepEqual(calls,[[0,true,true]]);
});

test('nativeSyncWordWorkspace guards against re-entrancy and retries with bounded backoff',async()=>{
 const code=appSource.slice(appSource.indexOf('window.nativeSyncWordWorkspace=async'),appSource.indexOf('window.nativeRetryWordDocumentRead='));
 let now=1000,releaseSync,syncCalls=0;
 const calls=[];
 const syncGate=new Promise(resolve=>{releaseSync=resolve;});
 let blockSync=true;
 const context=vm.createContext({Date:{now:()=>now},window:{wordDocumentWorkspace:{
  syncCurrent:async()=>{syncCalls++;if(blockSync){blockSync=false;await syncGate;}return false;},
  select:async(index,options)=>{calls.push({index,reload:options.reload,fallbackToDocument:options.fallbackToDocument,at:now});return true;},
  refreshCurrent:async()=>true
 }},source:{documentIdentity:'word:1',hasDocumentContext:true,documentLoadFailed:true,documentPosition:2,documentNumberingRevision:4},
 selected:{index:0},wordTicket:'owner',busy:false,wordNavigating:false,wordOutcomeUnknown:false,wordCommitRunning:null,wordSessionChanged:()=>false});
 vm.runInContext(code,context);
 const first=context.window.nativeSyncWordWorkspace();
 const concurrent=context.window.nativeSyncWordWorkspace();
 releaseSync();
 assert.deepEqual(await Promise.all([first,concurrent]),[true,true]);
 assert.equal(syncCalls,1,'concurrent polls must share one in-flight sync');
 assert.equal(calls.length,1);
 // Still in cooldown (< 5s).
 now=5999;assert.equal(await context.window.nativeSyncWordWorkspace(),false);assert.equal(calls.length,1);
 // Second attempt at +5s.
 now=6000;assert.equal(await context.window.nativeSyncWordWorkspace(),true);assert.equal(calls.length,2);
 // Third attempt at +15s.
 now=20999;assert.equal(await context.window.nativeSyncWordWorkspace(),false);assert.equal(calls.length,2);
 now=21000;assert.equal(await context.window.nativeSyncWordWorkspace(),true);assert.equal(calls.length,3);
 // Bounded: no 4th automatic retry for the same revision.
 now=100000;assert.equal(await context.window.nativeSyncWordWorkspace(),false);assert.equal(calls.length,3);
 // Manual refresh clears the attempt tracker and requests fallback-enabled reload.
 assert.equal(await context.window.nativeRefreshWordWorkspace(),true);
 assert.equal(calls.length,4);
 assert.equal(calls[3].fallbackToDocument,true);
});

function installActualWordBrowse(context){
 const elements=new Map();
 context.$=id=>{if(!elements.has(id))elements.set(id,{hidden:false,disabled:false,value:'',textContent:'',options:[],append(){},replaceChildren(){},querySelectorAll:()=>[]});return elements.get(id);};
 context.document={createElement:()=>({})};context.window.resetEditorHistory=()=>{};context.window.desktopTypographyLoad=()=>{};
 context.loadObjectLayout=()=>{};context.renderModes=()=>{};context.changed=()=>{};
 const select=appSource.split('\n').find(line=>line.startsWith('function selectObject('));
 vm.runInContext(select,context);
 context.renderObjects=()=>{context.renderCount++;return context.syncSidebar();};
 installWordBrowse(context);
}

function installWordCommit(context){
 const bind=appSource.slice(appSource.indexOf('async function bindSelectedWordFormula()'),appSource.indexOf('window.nativeCommitWordSession=()=>{'));
 const commit=appSource.slice(appSource.indexOf('window.nativeCommitWordSession=()=>{'),appSource.indexOf('async function finishWordSave('));
 const finish=appSource.slice(appSource.indexOf('async function finishWordSave('),appSource.indexOf('async function waitForWordSave()'));
 const unavailable=appSource.split('\n').find(line=>line.startsWith('function wordSourceUnavailable()'));
 vm.runInContext([unavailable,bind,commit,finish].join('\n'),context);
}

const snapshot=(activeIndex,marker)=>({hasDocumentContext:true,activeIndex,documentName:'Equation Lab 30 formula test',objects:Array.from({length:30},(_,index)=>({index,latex:`formula-${index+1}-${marker}`}))});

test('Cancelling formula 26 and immediately reopening the same document creates a fresh ticket with identical native bytes',async t=>{
 assert.equal(sourceDocument.objects.length,30);
 assert.equal(expectedFormula26.latex,'\\left\\|\\mathbf{x}\\right\\|_{2}=\\sqrt{\\sum_{i=1}^{n}{x_{i}^{2}}}');
 assert.equal(expectedFormula26.layout.numberText,'(3.6)');assert.equal(expectedFormula26.layout.bookmarkName,'EL_DEMO_26');assert.equal(expectedFormula26.layout.referenceCount,1);
 const first=await openDocument(25),firstStage=await nativeSessionOperation('native-read',{ticket:first.opened.ticket});
 const firstRead=await withLocalNativeService(()=>desktopRequest({action:'wordSessionRead',payload:{ticket:first.opened.ticket}}));
 assert.equal(firstRead.objects.length,30);assert.equal(firstRead.activeIndex,25);assert.equal(firstRead.objects[25].latex,expectedFormula26.latex);assert.equal(firstRead.objects[25].nativeSha256,expectedHash26);
 const before=performance.now();await nativeSessionOperation('native-cancel',{ticket:first.opened.ticket});
 assert.deepEqual(await nativeSessionOperation('native-poll',{ticket:first.opened.ticket}),{state:'cancelled'});liveTickets.delete(first.opened.ticket);
 await assert.rejects(access(firstStage.document.path),error=>error.code==='ENOENT');
 const second=await openDocument(25);assert.notEqual(second.opened.ticket,first.opened.ticket);
 const secondStage=await nativeSessionOperation('native-read',{ticket:second.opened.ticket});
 const secondRead=await withLocalNativeService(()=>desktopRequest({action:'wordSessionRead',payload:{ticket:second.opened.ticket}}));
 const reopenMs=performance.now()-before;
 assert.equal(secondRead.objects.length,30);assert.equal(secondRead.activeIndex,25);assert.equal(secondRead.objects[25].latex,expectedFormula26.latex);assert.equal(secondRead.objects[25].nativeSha256,expectedHash26);
 assert.deepEqual(inspectOle((await inspectDocx(await readFile(secondStage.document.path))).objects[25].ole).native,expectedNative26);
 t.diagnostic(`formula 26 cancel→new-ticket reopen: ${reopenMs.toFixed(1)} ms; index=26/30, (3.6), native sha256=${expectedHash26}`);
});

test('A Word navigation terminal is consumed before the newest target is reopened',async t=>{
 const first=await openDocument(25),staged=await nativeSessionOperation('native-read',{ticket:first.opened.ticket});
 await nativeSessionOperation('native-navigate',{ticket:first.opened.ticket,index:16});
 assert.deepEqual(await nativeSessionOperation('native-poll',{ticket:first.opened.ticket}),{state:'navigate',index:16});liveTickets.delete(first.opened.ticket);
 await assert.rejects(access(staged.path),error=>error.code==='ENOENT');
 const latest=await openDocument(16),read=await nativeSessionOperation('native-read',{ticket:latest.opened.ticket});
 assert.notEqual(latest.opened.ticket,first.opened.ticket);
 const document=await inspectDocx(await readFile(read.document.path));
 assert.equal(document.objects.length,30);assert.equal(read.document.index,16);assert.equal(document.objects[16].latex,sourceDocument.objects[16].latex);
 assert.equal(document.objects[16].nativeSha256,sourceDocument.objects[16].nativeSha256);
 t.diagnostic(`navigation handoff selected newest index 17; ticket rotated ${first.opened.ticket.slice(0,8)}→${latest.opened.ticket.slice(0,8)}`);
});

test('Concurrent Word activations leave the editor on the newest formula rather than a stale earlier read',async()=>{
 const old='a'.repeat(64),middle='b'.repeat(64),latest='c'.repeat(64);let releaseMiddle,startedMiddleResolve;
 const middleGate=new Promise(resolve=>{releaseMiddle=resolve;}),startedMiddle=new Promise(resolve=>{startedMiddleResolve=resolve;});
 const editor=createEditor(async(action,{ticket}={})=>{
  if(action==='wordSessionRead'&&ticket===middle){startedMiddleResolve();await middleGate;return snapshot(25,'middle');}
  if(action==='wordSessionRead'&&ticket===latest)return snapshot(16,'latest');
  if(action==='wordSessionRead'&&ticket===old)return snapshot(25,'old');
  return {};
 });
 assert.equal(await editor.context.window.nativeOpenWordSession(old),true);
 const openingMiddle=editor.context.window.nativeOpenWordSession(middle);await startedMiddle;
 const openingLatest=editor.context.window.nativeOpenWordSession(latest);
 releaseMiddle();
 assert.equal(await openingMiddle,true);assert.equal(await openingLatest,true);
 assert.equal(editor.context.wordTicket,latest);assert.equal(editor.context.source.activeIndex,16);assert.equal(editor.context.selected.index,16);assert.equal(editor.context.mf.value,'formula-17-latest');
 assert.deepEqual(editor.calls.filter(call=>call.action==='wordSessionCancel').map(call=>call.payload.ticket),[old,middle]);
 assert.equal(editor.context.busy,false);assert.equal(editor.context.wordNavigating,false);
});

test('Opening a Word formula renders and syncs once, skips the debounce, and waits for validation before ready',async()=>{
 const ticket='9'.repeat(64),editor=createEditor(async action=>action==='wordSessionRead'?snapshot(25,'open'):{}),context=editor.context;
 let renders=0,syncs=0,scheduleValidation=null,releaseValidation,validationStartedResolve;
 const validationGate=new Promise(resolve=>{releaseValidation=resolve;}),validationStarted=new Promise(resolve=>{validationStartedResolve=resolve;});
 const timingMessages=[];
 context.window.webkit={messageHandlers:{native:{postMessage(body){timingMessages.push(body);throw Error('simulated logger bridge failure');}}}};
 const elements=new Map();
 context.$=id=>{if(!elements.has(id)){const value={hidden:false,textContent:'',replaceChildren(){},append(){}};elements.set(id,value);}return elements.get(id);};
 context.document={createElement:()=>({})};
 context.loadObjectLayout=()=>{};context.renderModes=()=>{};context.controls=()=>{};context.status=()=>{};
 context.syncSidebar=()=>{syncs++;return Promise.resolve();};
 context.renderObjects=()=>{renders++;return context.syncSidebar();};
 context.changed=scheduled=>{scheduleValidation=scheduled;};
 const select=appSource.split('\n').find(line=>line.startsWith('function selectObject('));
 vm.runInContext(select,context);
 context.validate=async()=>{validationStartedResolve();await validationGate;};
 let ready=false;
 const opening=context.window.nativeOpenWordSession(ticket).then(result=>{ready=true;return result;});
 await validationStarted;
 await Promise.resolve();
 assert.equal(ready,false,'an unfinished validation must keep the window delivery pending');
 assert.equal(renders,1,'the active formula should trigger the sole list render');
 assert.equal(syncs,1,'the selected state should be synchronized once');
 assert.equal(scheduleValidation,false,'open should skip the 90 ms edit debounce');
 assert.equal(context.wordTicket,ticket);
 releaseValidation();
 assert.equal(await opening,true,'the Word session becomes ready after validation resolves');
 assert.equal(timingMessages.length,1,'a successful new session emits one timing event');
 assert.equal(timingMessages[0].action,'wordOpenTiming');
 assert.deepEqual(Object.keys(timingMessages[0].payload).sort(),['prepareMs','readMs','sidebarMs','totalMs','validateMs']);
 for(const value of Object.values(timingMessages[0].payload))assert.ok(Number.isFinite(value)&&value>=0&&value<60_000);
});

test('The first preview runs while the sidebar acknowledgement is pending, but Word delivery waits for both',async()=>{
 const ticket='8'.repeat(64),editor=createEditor(async action=>action==='wordSessionRead'?snapshot(25,'open'):{}),context=editor.context;
 let releaseSidebar,previewStarted,ready=false;
 const sidebar=new Promise(resolve=>{releaseSidebar=resolve;}),preview=new Promise(resolve=>{previewStarted=resolve;});
 context.selectObject=index=>{context.selected=context.source.objects[index];context.mf.value=context.selected.latex;context.selected.editorBaseline=context.mf.value;return sidebar;};
 context.validate=async()=>{previewStarted();};
 const opening=context.window.nativeOpenWordSession(ticket).then(result=>{ready=true;return result;});
 await preview;
 await Promise.resolve();
 assert.equal(ready,false,'Word must not be marked ready before the sidebar acknowledgement');
 assert.equal(context.busy,true,'the delivery keeps the editor bound while the acknowledgement is outstanding');
 releaseSidebar();
 assert.equal(await opening,true);
 assert.equal(context.busy,false);
});

test('A generation change during the concurrent sidebar acknowledgement cannot publish a stale ready',async()=>{
 const ticket='7'.repeat(64),editor=createEditor(async action=>action==='wordSessionRead'?snapshot(25,'open'):{}),context=editor.context;
 let releaseSidebar,previewStarted;const sidebar=new Promise(resolve=>{releaseSidebar=resolve;}),preview=new Promise(resolve=>{previewStarted=resolve;});
 context.selectObject=index=>{context.selected=context.source.objects[index];context.mf.value=context.selected.latex;context.selected.editorBaseline=context.mf.value;return sidebar;};
 context.validate=async()=>{previewStarted();};
 const opening=context.window.nativeOpenWordSession(ticket);await preview;
 context.window.wordSessionGeneration=(context.window.wordSessionGeneration??0)+1;releaseSidebar();
 assert.equal(await opening,false);
 assert.equal(editor.messages.includes('已载入 Word 文档中的 30 个公式。'),false);
});

test('Repeated live same-ticket activation validates the native session without overwriting an unsaved formula-26 draft',async()=>{
 const ticket='d'.repeat(64);let reads=0,statusChecks=0;
 const editor=createEditor(async(action,payload={})=>{
  if(action==='wordSessionRead'){reads++;return snapshot(25,`read-${reads}`);}
  if(action==='wordSessionStatus'){statusChecks++;return {state:'editing'};}
  return {};
 });
 assert.equal(await editor.context.window.nativeOpenWordSession(ticket),true);assert.equal(editor.context.selected.index,25);
 const activeSource=editor.context.source,activeObject=editor.context.selected;editor.context.mf.value='unsaved formula 26 draft';const before=editor.calls.length;
 assert.equal(await editor.context.window.nativeOpenWordSession(ticket),true);
 const verification=editor.calls.slice(before).filter(call=>['wordSessionRead','wordSessionStatus'].includes(call.action));
 assert.ok(verification.length>0,'a repeated activation must verify the native session rather than trusting the in-memory ticket');
 assert.equal(editor.context.wordTicket,ticket);assert.strictEqual(editor.context.source,activeSource);assert.strictEqual(editor.context.selected,activeObject);
 assert.equal(editor.context.mf.value,'unsaved formula 26 draft',"revalidation must not reload the formula or overwrite the user's current draft");
 assert.equal(editor.context.busy,false);
 assert.ok(reads+statusChecks>=2);
});

test('Browsing the 30-formula Word list uses actual selection and one render/sync without navigating Word',async()=>{
 const ticket='e'.repeat(64),editor=createEditor(async()=>({})),context=editor.context;
 const objects=sourceDocument.objects.map((object,index)=>({...object,index}));
 context.wordTicket=ticket;context.source={hasDocumentContext:true,activeIndex:0,path:'/tmp/equations.docx',objects};context.selected=objects[0];context.mf.value=objects[0].latex;context.selected.editorBaseline=context.mf.value;context.favorites=[];
 context.renderCount=0;installActualWordBrowse(context);
 for(let index=0;index<30;index++){
  const result=await context.window.nativeSelectObject(index);
  if(index===0)assert.equal(result,undefined,'formula 1 is already the active local selection');
  else assert.equal(result,true,`formula ${index+1} should be browseable`);
  assert.equal(context.selected.index,index);assert.equal(context.mf.value,sourceDocument.objects[index].latex);
  assert.equal(context.source.activeIndex,0,'local browsing must not change Word’s active OLE binding');
 }
 assert.equal(context.renderCount,29,'actual selection renders the object list once per changed selection');
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionNavigate').length,0);
 assert.equal(editor.calls.filter(call=>call.action==='state').length,29,'the native workbench may receive sidebar state updates for the 29 actual changes');
 assert.ok(editor.calls.filter(call=>call.action==='state').every(call=>call.payload.wordSession===true&&!call.payload.wordSessionNavigating&&!call.payload.wordSessionEnded),'sidebar updates must preserve the live Word owner without a navigation handoff');
 assert.equal(sourceDocument.objects[25].layout.numberText,'(3.6)','the formula 26 fixture retains its original numbering');
 assert.deepEqual(JSON.parse(JSON.stringify(context.source.objects[25].layout)),JSON.parse(JSON.stringify(sourceDocument.objects[25].layout)),'local browsing must preserve formula 26 layout and numbering');
 const rendersBeforeDirtyGuard=context.renderCount,statesBeforeDirtyGuard=editor.calls.filter(call=>call.action==='state').length;context.mf.value+=' + unsaved';
 assert.equal(await context.window.nativeSelectObject(0),undefined,'a dirty formula must block local browsing');
 assert.equal(context.selected.index,29);assert.equal(context.renderCount,rendersBeforeDirtyGuard);assert.equal(editor.calls.filter(call=>call.action==='state').length,statesBeforeDirtyGuard);
 assert.match(editor.messages.at(-1),/修改，请先保存/);
});

test('Saving a locally browsed formula sends one target-bound save without navigation or reopening',async()=>{
 const ticket='f'.repeat(64),targetIndex=25,draft='\\left\\|\\mathbf{x}\\right\\|_{2}=26';let savedPayload;
 let editor;
 const native=async(action,payload={})=>{
  if(action==='wordSessionSave'){savedPayload=payload;return {acknowledgement:false};}
  return {};
 };
 editor=createEditor(native);const context=editor.context,objects=sourceDocument.objects.map((object,index)=>({...object,index}));context.favorites=[];
 context.wordTicket=ticket;context.source={hasDocumentContext:true,documentIdentity:'live-document-1',activeIndex:0,path:'/tmp/equations.docx',activePath:'/tmp/equations.docx#ole-1',objects};
 context.selected=objects[0];context.mf.value=objects[0].latex;context.selected.editorBaseline=context.mf.value;context.mode='rebuild';context.editingRuler=undefined;
 context.ensureValid=async()=>{};context.sourceEditMode=()=>context.mode;context.rulerPatch=()=>({});
 context.selectObject=index=>{context.selected=context.source.objects[index];context.mf.value=context.selected.latex;context.selected.editorBaseline=context.mf.value;};
 installWordBrowse(context);installWordCommit(context);
 assert.equal(await context.window.nativeSelectObject(targetIndex),true);
 context.mf.value=draft;
 assert.equal(await context.window.nativeCommitWordSession(),true,editor.messages.join(' | '));
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionNavigate'||call.action==='wordSessionRead'||call.action==='wordSessionWillSave').length,0);
 assert.equal(savedPayload.ticket,ticket);assert.equal(savedPayload.input,'/tmp/equations.docx#ole-1','the original ticket must retain its owner input');
 assert.deepEqual(JSON.parse(JSON.stringify(savedPayload.target)),{index:targetIndex,expectedNativeSha256:objects[targetIndex].nativeSha256,documentIdentity:'live-document-1'});
 assert.equal(savedPayload.latex,draft);
});

test('A changed Word number format is bound to the selected equation, including the active owner',async()=>{
 const ticket='7'.repeat(64),objects=sourceDocument.objects.map((object,index)=>({...object,index}));let submitted;
 const editor=createEditor(async(action,payload)=>{if(action==='wordSessionSave')submitted=payload;return {acknowledgement:false};}),context=editor.context;
 const elements=new Map();context.$=id=>{if(!elements.has(id))elements.set(id,{disabled:false,value:'',hidden:false,textContent:'',querySelectorAll:()=>[]});return elements.get(id);};
 context.favorites=[];context.wordTicket=ticket;context.source={wordNumberingSupported:true,hasDocumentContext:true,documentIdentity:'live-document-1',activeIndex:25,path:'/tmp/equations.docx',objects};
 context.selected=objects[25];context.selected.editorBaseline=context.selected.latex;context.mf.value=context.selected.latex;
 context.$('layout-format').value='[#C1-#E1]';installWordCommit(context);
 assert.equal(await context.window.nativeCommitWordSession(),true,editor.messages.join(' | '));
 assert.deepEqual(JSON.parse(JSON.stringify(submitted.target)),{index:25,expectedNativeSha256:objects[25].nativeSha256,documentIdentity:'live-document-1'});
 assert.deepEqual(JSON.parse(JSON.stringify(submitted.numbering)),{format:'[#C1-#E1]',side:'right'});
});

test('A legacy numbering conversion needs approval before submitting any write to Word',async()=>{
 for(const scenario of ['declined','accepted','stale','content only','shared']){
  const layout={...sourceDocument.objects[25].layout},object={...sourceDocument.objects[25],index:0,layout};
  object.editorBaseline=object.latex;
  const editor=createEditor(async action=>{
   if(action==='confirmWordNumberingMigration'){
    if(scenario==='stale')c.source.documentNumberingRevision++;
    return {confirmed:scenario!=='declined'};
   }
   return {acknowledgement:false};
  }),c=editor.context;
  c.wordTicket='7'.repeat(64);c.selected=object;
  c.source={path:'/tmp/document.docx',activeIndex:0,documentIdentity:'word:qa',documentNumberingRevision:1,
   hasDocumentContext:true,wordNumberingSupported:true,wordHasLegacyNumbering:scenario!=='shared',objects:[object]};
  c.mf.value=scenario==='content only'?'x+7':object.latex;
  const format=scenario==='content only'?layout.numberFormat:'(#C1-#E1)';
  c.$('layout-format').value=format;
  installWordCommit(c);
  const saves=scenario!=='stale'&&scenario!=='declined',prompts=scenario!=='content only'&&scenario!=='shared';
  assert.equal(await c.window.nativeCommitWordSession(),saves,scenario);
  const actions=editor.calls.map(call=>call.action);
  assert.equal(actions.filter(action=>action==='confirmWordNumberingMigration').length,Number(prompts),scenario);
  assert.equal(actions.filter(action=>action==='wordSessionSave').length,Number(saves),scenario);
  if(saves&&prompts)assert.ok(actions.indexOf('confirmWordNumberingMigration')<actions.indexOf('wordSessionSave'));
  if(!saves){assert.equal(c.mf.value,object.latex);assert.equal(c.$('layout-format').value,format);}
 }
});

test('The confirmed format edit passes the sidebar its provisional label without waiting on preview',async()=>{
 for(const previewReady of [true,false]){
  const ticket='7'.repeat(64),object={...sourceDocument.objects[25],index:0};
  const change={documentIdentity:'live-document-1',documentSnapshot:17,index:0,
   previousNativeSha256:object.nativeSha256,nativeSha256:object.nativeSha256,numberingChanged:true};
  const editor=createEditor(async action=>{
   if(action==='numberingPreview')return previewReady?{text:'(3-6)'}:new Promise(()=>{});
   if(action==='wordSessionSave')return {acknowledgement:true};
   return {};
  }),context=editor.context;
  context.wordTicket=ticket;context.source={wordNumberingSupported:true,hasDocumentContext:true,documentIdentity:change.documentIdentity,
   documentSnapshot:change.documentSnapshot,activeIndex:0,path:'/tmp/equations.docx',objects:[object]};
  context.selected=object;context.mf.value=object.latex;context.$('layout-format').value='(#C1-#E1)';
  const original=context.source;
  let observed;
  context.waitForWordSave=async()=>({change});
  context.window.wordDocumentWorkspace={rememberAfterSave:(...args)=>{observed=args;}};
  installWordCommit(context);
  assert.equal(await context.window.nativeCommitWordSession(),true,editor.messages.join(' | '));
  assert.equal(observed[0],original);
  assert.equal(observed[2],change);
  assert.equal(observed[4].format,'(#C1-#E1)');
  assert.equal(observed[4].previewText,previewReady?'(3-6)':undefined);
  assert.equal(context.wordTicket,null);
 }
});

test('Submitting a restored number format during loading uses the verified new snapshot or keeps the draft',async()=>{
 for(const variant of ['verified','read failed','new revision','new format','draft changed','cancelled']){
  const nativeSha256='f'.repeat(64),layout={numberFormat:'(#C1-#E1)',mode:'numbered-right'},object={index:0,nativeSha256,layout,latex:'x',editorNumberFormatBaseline:layout.numberFormat};
  let finishLoad;const documentReady=new Promise(resolve=>{finishLoad=resolve;});
  const editor=createEditor(async()=>({acknowledgement:false})),c=editor.context;
  Object.assign(c,{wordTicket:'7'.repeat(64),selected:object,source:{activeIndex:0,documentIdentity:'word:1:2',
   documentNumberingRevision:4,documentLoading:true,wordNumberingSupported:true,hasDocumentContext:true,
   path:'/tmp/formula.docx',objects:[object],savedNumberingLayout:layout,documentReady}});
  c.mf.value='x';c.$('layout-format').value='(#C1.#E1)';
  installWordCommit(c);
  const initial=c.source,pending=c.window.nativeCommitWordSession();
  assert.equal(c.window.nativeCommitWordSession(),pending,'repeated click shares one request');
  assert.equal(editor.calls.filter(call=>call.action==='wordSessionSave').length,0);
  if(variant==='read failed')initial.documentLoadFailed=true;
  else c.source={...initial,documentNumberingRevision:variant==='new revision'?5:4,documentLoading:false,documentSnapshot:19,savedNumberingLayout:null};
  if(variant==='new format')object.layout={...layout,numberFormat:'[#C1-#E1]'};
  if(variant==='draft changed')c.$('layout-format').value='(#E1)';
  if(variant==='cancelled')c.wordTicket=null;
  finishLoad();
  assert.equal(await pending,variant==='verified',variant);
  const saves=editor.calls.filter(call=>call.action==='wordSessionSave');
  assert.equal(saves.length,variant==='verified'?1:0,variant);
  if(saves.length)assert.equal(saves[0].payload.numbering.format,'(#C1.#E1)');
  assert.equal(c.window.wordNumberingSaveWaiting,null);
 }
});

test('Only a verified format-only Word edit can commit before the full document arrives',async()=>{
 for(const variant of ['format only','old plugin','stale','other owner','formula','ruler','style','character','counter','invalid format','revision changed during preview']){
  const nativeSha256='f'.repeat(64),layout={numberFormat:'(#C1-#E1)',mode:'numbered-right',chapter:2,section:1,equation:3};
  const object={index:0,nativeSha256,layout,latex:'x',editorBaseline:'x',editorNumberFormatBaseline:layout.numberFormat,characters:[{offset:1,char:'x'}]};
  let finishLoad;const documentReady=new Promise(resolve=>{finishLoad=resolve;});
  const editor=createEditor(async action=>{
   if(action==='numberingPreview'){
    if(variant==='invalid format')throw Error('Invalid number format');
    if(variant==='revision changed during preview')c.source.numberingRefreshNeeded=true;
    return {text:'(2.3)'};
   }
   return {acknowledgement:true};
  }),c=editor.context;
  Object.assign(c,{wordTicket:'7'.repeat(64),selected:object,source:{activeIndex:0,documentIdentity:'word:1:2',
   documentPosition:2,documentTotal:112,documentSnapshot:18,documentNumberingRevision:4,documentLoading:true,
   wordNumberingSupported:true,wordNumberingExistingSupported:variant!=='old plugin',hasDocumentContext:true,
   path:'/tmp/formula.docx',objects:[object],savedNumberingLayout:layout,documentReady}});
  c.mf.value='x';c.$('layout-format').value='(#C1.#E1)';
  c.$('layout-chapter').value='2';c.$('layout-section').value='1';
  c.$('layout-chapter').disabled=c.$('layout-section').disabled=true;
  c.window.desktopTypographyPatch=()=>variant==='style'?{fullSize:18}:null;
  c.window.desktopTypographyChanged=()=>variant==='style';
  if(variant==='stale')c.source.numberingRefreshNeeded=true;
  if(variant==='other owner')c.source.objects[0]={...object};
  if(variant==='formula')c.mf.value='y';
  if(variant==='ruler')c.editingRuler=[{position:1440,type:0}];
  if(variant==='character')c.$('character-editor').querySelectorAll=()=>[{value:'y',dataset:{offset:'1'}}];
  if(variant==='counter')c.$('layout-chapter').value='3';
  installWordCommit(c);
  vm.runInContext(appSource.slice(appSource.indexOf('function wordSessionChanged('),appSource.indexOf('window.nativePrepareToClose=')),c);
  let acknowledgements=0;
  c.waitForWordSave=async()=>{acknowledgements++;return {state:'committed'};};
  const pending=c.window.nativeCommitWordSession();
  await new Promise(resolve=>setImmediate(resolve));
  const saves=editor.calls.filter(call=>call.action==='wordSessionSave');
  if(variant==='format only'){
   assert.equal(saves.length,1,'the full capture has not completed');
   assert.deepEqual(JSON.parse(JSON.stringify(saves[0].payload)),{ticket:'7'.repeat(64),input:'/tmp/formula.docx',
    target:{index:2,expectedNativeSha256:nativeSha256,documentIdentity:'word:1:2'},
    numbering:{format:'(#C1.#E1)',side:'right',existingRevision:4},mode:'characters',replacements:{}});
   assert.equal(await pending,true);
   assert.equal(acknowledgements,1);
  }else{
   assert.equal(saves.length,0,variant);
   if(!['invalid format','revision changed during preview'].includes(variant))assert.ok(c.window.wordNumberingSaveWaiting,variant);
   c.source.documentLoadFailed=true;finishLoad();
   assert.equal(await pending,false,variant);
   assert.equal(c.$('layout-format').value,'(#C1.#E1)',variant);
  }
 }
});

test('Full capture enables Word counters and keeps the queued format as a draft',async()=>{
 const nativeSha256='f'.repeat(64),layout={numberFormat:'(#C1-#E1)',mode:'numbered-right',numberText:'(2-1)'};
 const owner={index:0,nativeSha256,layout,latex:'x',editorBaseline:'x',editorNumberFormatBaseline:layout.numberFormat};
 const ticket='7'.repeat(64),identity='word:1:2',numberingRevision=4;
 const initial={activeIndex:0,documentIdentity:identity,documentPosition:1,documentTotal:2,documentNumberingRevision:numberingRevision,
  documentLoading:true,wordNumberingSupported:true,hasDocumentContext:true,objects:[owner],savedNumberingLayout:layout};
 const full={wordTicket:ticket,activeIndex:1,documentIdentity:identity,documentNumberingRevision:numberingRevision,
  documentContext:{count:2},objects:[{index:0},{...owner,index:1,layout:{...layout}}]};
 const {context:c}=createEditor(async(action)=>action==='wordSessionDocument'?{state:'available',document:full}:{});
 Object.assign(c,{wordTicket:ticket,source:initial,selected:owner,validationRunning:null,valid:false});
 c.mf.value='x';
 c.$('layout-format').value='(#C1.#E1)';
 c.$('layout-chapter').disabled=true;
 c.loadObjectLayout=object=>{
  c.$('layout-format').value=object.layout.numberFormat;
  c.$('layout-chapter').disabled=false;
  object.editorNumberFormatBaseline=object.layout.numberFormat;
 };
 await c.loadWordDocument(ticket,initial);
 assert.equal(c.source,full);
 assert.equal(c.selected,owner);
 assert.equal(c.selected.index,1);
 assert.equal(c.$('layout-format').value,'(#C1.#E1)');
 assert.equal(c.selected.editorNumberFormatBaseline,'(#C1-#E1)');
 assert.equal(c.$('layout-chapter').disabled,false);
});

test('Chapter-only changes carry the old context and exact formula target, while a displayed default never numbers an untouched equation',async()=>{
 for(const changeContext of [false,true]){
  let submitted;const editor=createEditor(async(action,payload)=>{if(action==='wordSessionSave')submitted=payload;return {acknowledgement:false};}),c=editor.context;
  const elements=new Map();c.$=id=>{if(!elements.has(id))elements.set(id,{disabled:false,value:'',hidden:false,textContent:'',querySelectorAll:()=>[]});return elements.get(id);};
  c.favorites=[];c.wordTicket='7'.repeat(64);
  const object={...sourceDocument.objects[0],layout:{mode:'inline',chapter:3,section:1},editorNumberFormatBaseline:'(#C1.#E1)'};
  c.source={wordNumberingSupported:true,wordNumberingContextSupported:true,hasDocumentContext:true,documentIdentity:'exact:doc1',activeIndex:0,path:'/tmp/equations.docx',objects:[object]};
  c.selected=object;c.selected.editorBaseline=c.selected.latex;c.mf.value=c.selected.latex;
  c.$('layout-format').value='(#C1.#E1)';c.$('layout-chapter').value=changeContext?'4':'3';c.$('layout-section').value=changeContext?'2':'1';
  installWordCommit(c);assert.equal(await c.window.nativeCommitWordSession(),true,editor.messages.join(' | '));
  if(changeContext){
   assert.equal(submitted.target.documentIdentity,'exact:doc1');
   assert.deepEqual(JSON.parse(JSON.stringify(submitted.numbering.context)),{chapter:4,section:2,expectedChapter:3,expectedSection:1});
  }else assert.equal(submitted.numbering,undefined,'opening a document with a saved default must not implicitly number its inline equations');
 }
});

test('Save preflight locks the captured local formula until its single target-bound write completes',async()=>{
 const ticket='3'.repeat(64),targetIndex=25,nextIndex=16;let startValidation,releaseValidation;
 const validationStarted=new Promise(resolve=>{startValidation=resolve;}),validationGate=new Promise(resolve=>{releaseValidation=resolve;});
 const editor=createEditor(async()=>({})),context=editor.context,objects=sourceDocument.objects.map((object,index)=>({...object,index}));
 context.wordTicket=ticket;context.source={hasDocumentContext:true,documentIdentity:'live-document-1',activeIndex:0,path:'/tmp/equations.docx',objects};context.selected=objects[0];context.mf.value=objects[0].latex;context.selected.editorBaseline=context.mf.value;context.favorites=[];context.mode='rebuild';
 context.ensureValid=()=>{startValidation();return validationGate;};
 context.selectObject=index=>{context.selected=context.source.objects[index];context.mf.value=context.selected.latex;context.selected.editorBaseline=context.mf.value;};
 installWordBrowse(context);installWordCommit(context);
 assert.equal(await context.window.nativeSelectObject(targetIndex),true);
 const commit=context.window.nativeCommitWordSession();await validationStarted;
 assert.equal(await context.window.nativeSelectObject(nextIndex),undefined,'a save must not be retargeted during validation');
 assert.equal(context.selected.index,targetIndex);
 releaseValidation();assert.equal(await commit,true);
 const saves=editor.calls.filter(call=>call.action==='wordSessionSave');assert.equal(saves.length,1);assert.equal(saves[0].payload.target.index,targetIndex);
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionNavigate').length,0);
});

test('The local list is locked during a delayed target save and the draft remains painted until acknowledgement',async()=>{
 const ticket='4'.repeat(64),targetIndex=25,nextIndex=16,draft='formula-26 draft';let savedPayload,startSave,finishSave;
 const saveStarted=new Promise(resolve=>{startSave=resolve;}),saveGate=new Promise(resolve=>{finishSave=resolve;});let editor;
 const native=async(action,payload={})=>{
  if(action==='wordSessionSave'){savedPayload=payload;startSave();await saveGate;return {acknowledgement:false};}
  return {};
 };
 editor=createEditor(native);const context=editor.context,objects=sourceDocument.objects.map((object,index)=>({...object,index}));context.favorites=[];
 context.wordTicket=ticket;context.source={hasDocumentContext:true,documentIdentity:'live-document-1',activeIndex:0,path:'/tmp/equations.docx',activePath:'/tmp/equations.docx#ole-1',objects};context.selected=objects[0];context.mf.value=objects[0].latex;context.selected.editorBaseline=context.mf.value;context.mode='rebuild';context.editingRuler=undefined;
 context.ensureValid=async()=>{};context.sourceEditMode=()=>context.mode;context.rulerPatch=()=>({});
 context.selectObject=index=>{context.selected=context.source.objects[index];context.mf.value=context.selected.latex;context.selected.editorBaseline=context.mf.value;context.mode='rebuild';};
 installWordBrowse(context);installWordCommit(context);
 assert.equal(await context.window.nativeSelectObject(targetIndex),true);context.mf.value=draft;
 assert.equal(context.selected.index,targetIndex);assert.equal(context.source.activeIndex,0);assert.equal(context.source.hasDocumentContext,true);
 const commit=context.window.nativeCommitWordSession();
 await saveStarted;
 assert.equal(context.busy,true);assert.equal(await context.window.nativeSelectObject(nextIndex),undefined);
 assert.equal(context.selected.index,targetIndex);assert.equal(context.mf.value,draft);
 finishSave();
 assert.equal(await commit,true);
 assert.equal(savedPayload.ticket,ticket);assert.equal(savedPayload.input,'/tmp/equations.docx#ole-1');assert.equal(savedPayload.target.index,targetIndex);assert.equal(savedPayload.latex,draft);
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionNavigate'||call.action==='wordSessionRead').length,0);
});

test('Cross-formula character mode, typography and ruler drafts are submitted without reloading the editor',async()=>{
 const ticket='1'.repeat(64),targetIndex=25,character=sourceDocument.objects[targetIndex].characters.find(item=>item.editable),fontDraft={styles:{1:{font:'Cambria',style:2}}},rulerDraft=[{position:1536,type:3}];
 let savedPayload,savedUiState,validationState,editor,activeTypography=null;const inputNodes=[];
 const elements=new Map();
 const element=id=>{
  if(!elements.has(id)){
   if(id==='character-editor')elements.set(id,{hidden:true,replaceChildren(){inputNodes.length=0;},append(label){for(const child of label.children||[])if(child.tagName==='input')inputNodes.push(child);},querySelectorAll:()=>inputNodes});
   else if(id==='mode-characters'||id==='mode-rebuild'){const button={selected:false};button.classList={toggle(_name,value){button.selected=value;}};elements.set(id,button);}
   else elements.set(id,{hidden:false,disabled:false,value:'',textContent:'',querySelectorAll:()=>[],classList:{toggle(){}}});
  }
  return elements.get(id);
 };
 const native=async(action,payload={})=>{
  if(action==='wordSessionSave'){savedPayload=payload;savedUiState={mode:editor.context.mode,characterEditorHidden:element('character-editor').hidden,charactersSelected:element('mode-characters').selected,rebuildSelected:element('mode-rebuild').selected};return {acknowledgement:false};}
  return {};
 };
 editor=createEditor(native);const context=editor.context;context.$=element;context.favorites=[];
 context.document={body:element('body'),createElement(tag){return {tagName:tag,children:[],dataset:{},setAttribute(){},append(child){this.children.push(child);}};}};
 const renderModes=appSource.slice(appSource.indexOf('function renderModes()'),appSource.indexOf("$('mode-characters').onclick="));
 vm.runInContext(renderModes,context);
 const objects=sourceDocument.objects.map((object,index)=>({...object,index}));
 context.wordTicket=ticket;context.source={hasDocumentContext:true,documentIdentity:'live-document-1',activeIndex:0,path:'/tmp/equations.docx',activePath:'/tmp/equations.docx#ole-1',objects};
 context.selected=objects[0];context.mf.value=objects[0].latex;context.selected.editorBaseline=context.mf.value;context.mode='rebuild';context.editingRuler=undefined;
 context.ensureValid=async()=>context.validate();context.sourceEditMode=()=>context.mode;context.rulerPatch=()=>context.editingRuler===undefined?{}:{ruler:context.editingRuler};
 context.selectObject=index=>{context.selected=context.source.objects[index];context.mf.value=context.selected.latex;context.selected.editorBaseline=context.mf.value;context.mode='rebuild';context.editingRuler=context.selected.ruler??undefined;context.window.desktopTypographyLoad?.(context.selected.typography);context.renderModes();};
 context.window.desktopTypographyPatch=()=>activeTypography;
 context.window.desktopTypographyLoad=profile=>{activeTypography=profile??null;};
 context.window.desktopTypographyRestorePatch=patch=>{activeTypography=patch;};
 context.validate=async()=>{validationState={mode:context.mode,typography:context.window.desktopTypographyPatch(),ruler:context.rulerPatch(),latex:context.mf.value};};
 installWordBrowse(context);installWordCommit(context);
 assert.ok(character,'formula 26 should expose an editable character for this regression');
 assert.equal(await context.window.nativeSelectObject(targetIndex),true);
 context.mode='characters';context.renderModes();assert.equal(inputNodes.length>0,true);
 const editInput=inputNodes.find(input=>String(input.dataset.offset)===String(character.offset));assert.ok(editInput);
 editInput.value='z';activeTypography=fontDraft;context.editingRuler=rulerDraft;
 assert.equal(await context.window.nativeCommitWordSession(),true,editor.messages.join(' | '));
 const expectedReplacements=Object.fromEntries(sourceDocument.objects[targetIndex].characters.filter(item=>item.editable).map(item=>[String(item.offset),item.offset===character.offset?'z':item.char]));
 assert.deepEqual(JSON.parse(JSON.stringify(savedPayload.replacements)),expectedReplacements,'the changed character and the remaining original editable characters must survive rebinding');
 assert.deepEqual(savedPayload.typography,fontDraft,'the source formula font draft must be restored after loading the target formula');
 assert.deepEqual(savedPayload.ruler,rulerDraft,'the source formula ruler draft must survive the rebind');
 assert.equal(savedPayload.mode,'characters');assert.equal(savedPayload.ticket,ticket);assert.equal(savedPayload.input,'/tmp/equations.docx#ole-1');assert.equal(savedPayload.target.index,targetIndex);
 assert.deepEqual(validationState,{mode:'characters',typography:fontDraft,ruler:{ruler:rulerDraft},latex:sourceDocument.objects[targetIndex].latex},'revalidation must run against the restored font, ruler, and formula draft');
 assert.deepEqual(savedUiState,{mode:'characters',characterEditorHidden:false,charactersSelected:true,rebuildSelected:false},'the visible editor mode must match the restored character-edit mode before commit');
 assert.equal(context.wordTicket,null);assert.equal(editor.calls.filter(call=>call.action==='wordSessionNavigate'||call.action==='wordSessionRead').length,0);
});

test('Thirty-formula Word reads stay bound to their requested native object and report a repeatable performance probe',async t=>{
 const elapsed=[],expected=sourceDocument.objects.map(object=>object.nativeSha256);
 await withLocalNativeService(async()=>{
  for(let index=0;index<sourceDocument.objects.length;index++){
   const started=performance.now(),session=await openDocument(index);
   const read=await desktopRequest({action:'wordSessionRead',payload:{ticket:session.opened.ticket}});
   elapsed.push(performance.now()-started);
   assert.equal(read.objects.length,30);assert.equal(read.activeIndex,index,`activation ${index+1}`);
   assert.equal(read.objects[index].nativeSha256,expected[index],`native identity for ${index+1}`);
   await nativeSessionOperation('native-cancel',{ticket:session.opened.ticket});
   assert.deepEqual(await nativeSessionOperation('native-poll',{ticket:session.opened.ticket}),{state:'cancelled'});liveTickets.delete(session.opened.ticket);
  }
 });
 const sorted=[...elapsed].sort((a,b)=>a-b),median=sorted[Math.floor(sorted.length/2)],p95=sorted[Math.ceil(sorted.length*.95)-1];
 assert.ok(elapsed.every(Number.isFinite));assert.equal(elapsed.length,30);
 t.diagnostic(`30-object Word read probe: total=${elapsed.reduce((a,b)=>a+b,0).toFixed(1)} ms; p50=${median.toFixed(1)} ms; p95=${p95.toFixed(1)} ms; max=${Math.max(...elapsed).toFixed(1)} ms`);
});

test('A full Word snapshot cannot clear a newer observed numbering revision',async()=>{
 const workspaceCode=await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8');
 const wiring=appSource.slice(appSource.indexOf('window.wordDocumentWorkspace=window.createWordDocumentWorkspace'),appSource.indexOf('window.nativeResumeWordDocument='));
 const ticket='c'.repeat(64),identity='word:1:5',nativeSha256='d'.repeat(64);
 const owner={index:0,nativeSha256,latex:'x',editorBaseline:'x'};
 const initial={hasDocumentContext:true,documentIdentity:identity,documentName:'A.docx',documentSnapshot:7,
  documentNumberingRevision:3,documentLoading:true,documentPosition:0,documentTotal:2,objects:[owner]};
 const full={hasDocumentContext:true,wordTicket:ticket,documentIdentity:identity,documentName:'A.docx',documentSnapshot:8,
  documentNumberingRevision:3,documentContext:{count:2},activeIndex:0,objects:[{index:0,nativeSha256,latex:'x',layout:{numberText:'(1)'}},{index:1,latex:'y',layout:{numberText:'(2)'}}]};
 let notifyReadStarted,finishRead;
 const readStarted=new Promise(resolve=>{notifyReadStarted=resolve;}),readGate=new Promise(resolve=>{finishRead=resolve;});
 const {context}=createEditor(async action=>{
  if(action==='wordSessionDocument'){notifyReadStarted();return readGate;}
  if(action==='wordWorkspaceStatus')return {connected:true,revision:9,active:{identity,name:'A.docx'},
   documents:[{identity,name:'A.docx',numberingRevision:4}]};
  return {};
 });
 Object.assign(context,{wordTicket:ticket,source:initial,selected:owner,validationRunning:null,valid:false});
 context.mf.value='x';
 vm.runInContext(workspaceCode+'\n'+wiring,context);
 const loading=context.loadWordDocument(ticket,initial);
 await readStarted;
 try{
  await context.window.wordDocumentWorkspace.refreshList();
  assert.equal(initial.liveNumberingRevision,4);
  assert.equal(initial.numberingRefreshNeeded,true);
 }finally{
  finishRead({state:'available',document:full});
 }
 await loading;
 assert.equal(context.source.documentNumberingRevision,3);
 assert.equal(context.source.liveNumberingRevision,4);
 assert.equal(context.source.numberingRefreshNeeded,true);
 assert.equal(context.window.wordDocumentWorkspace.visibleSource(null).numberingRefreshNeeded,true);
});

test('A lagging saved package retains the acknowledged number through list hydration and metadata polling',async()=>{
 const workspaceCode=await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8');
 const wiring=appSource.slice(appSource.indexOf('window.wordDocumentWorkspace=window.createWordDocumentWorkspace'),appSource.indexOf('window.nativeResumeWordDocument='));
 const ticket='c'.repeat(64),identity='word:1:5',nativeSha256='d'.repeat(64),oldLayout={mode:'numbered-right',numberFormat:'(#C1.#E1)',numberText:'(2.3)',chapter:2,equation:3};
 const rows=Array.from({length:112},(_,index)=>({index,latex:'x',nativeSha256}));
 rows[2].layout=oldLayout;
 const source={hasDocumentContext:true,documentIdentity:identity,documentName:'QA.docx',documentSnapshot:7,activeIndex:2,documentNumberingRevision:3,objects:rows};
 const owner={...rows[2],index:0,editorBaseline:'x',editorNumberFormatBaseline:'(#C1-#E1)'};
 const initial={...source,documentSnapshot:8,documentNumberingRevision:4,documentLoading:true,documentPosition:2,documentTotal:112,activeIndex:0,wordNumberingSupported:true,objects:[owner]};
 const full={...source,wordTicket:ticket,documentSnapshot:9,documentNumberingRevision:4,documentContext:{count:112},objects:rows.map(row=>({...row}))};
 const {context}=createEditor(async action=>{
  if(action==='wordSessionDocument')return {state:'available',document:full};
  if(action==='wordWorkspaceStatus')return {connected:true,active:{identity,name:'QA.docx'},documents:[{identity,name:'QA.docx',numberingRevision:4}]};
  return {};
 });
 let displayedNumber;
 Object.assign(context,{wordTicket:ticket,source:initial,selected:owner,validationRunning:null,valid:false,loadObjectLayout:row=>{displayedNumber=row.layout.numberText;}});
 context.mf.value='x';
 context.$('layout-format').value='(#C1-#E1)';
 vm.runInContext(workspaceCode+'\n'+wiring,context);
 const workspace=context.window.wordDocumentWorkspace;
 workspace.rememberAfterSave(source,2,{documentIdentity:identity,documentSnapshot:7,index:2,previousNativeSha256:nativeSha256,nativeSha256,numberingChanged:true,numberingLocal:true},'x',{format:'(#C1-#E1)',side:'right',previewText:'(2-3)'});
 await workspace.prepareIncoming(initial);
 workspace.accepted(initial);
 const attempt={identity,revision:4,position:2,count:1};
 context.window.numberingRefreshAttempt=attempt;
 await context.loadWordDocument(ticket,initial);
 await workspace.refreshList();
 assert.equal(context.source,full);
 assert.equal(context.source.objects.length,112);
 assert.equal(displayedNumber,'(2-3)');
 assert.equal(workspace.visibleSource(null).objects[2].layout.numberText,'(2-3)');
 assert.equal(context.source.numberingRefreshNeeded,true);
 assert.equal(workspace.visibleSource(null).numberingRefreshNeeded,true);
 assert.equal(context.window.numberingRefreshAttempt,attempt);
});
