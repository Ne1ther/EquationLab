import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {performance} from 'node:perf_hooks';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const appSource=await readFile(new URL('../desktop/app.js',import.meta.url),'utf8');
const workspaceSource=await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8');
const sidebarSource=await readFile(new URL('../desktop/sidebar-state.js',import.meta.url),'utf8');
const preferencesSource=await readFile(new URL('../desktop/preferences.js',import.meta.url),'utf8');
const previewSwap=preferencesSource.slice(preferencesSource.indexOf('function decodedPreviewSwap('),preferencesSource.indexOf('\n let base='));
const slice=(from,to)=>appSource.slice(appSource.indexOf(from),appSource.indexOf(to));
const ticket='a'.repeat(64);
const freshTicket='b'.repeat(64);
const documentIdentity='word-document-identity-1';
const documentSnapshot='word-document-snapshot-N';
const insertionLayout={mode:'inline',numberFormat:'(#E1)',chapter:1,section:1,equation:1};
const documentObjects=[
 {index:0,latex:'x+1',progId:'Equation.DSMT4',application:'MathType',nativeSha256:'1'.repeat(64)},
 {index:1,latex:'\\frac{a}{b}',progId:'Equation.DSMT4',application:'MathType',nativeSha256:'2'.repeat(64)},
 {index:2,latex:'\\sqrt{x}',progId:'Equation.DSMT4',application:'MathType',nativeSha256:'3'.repeat(64)}
];
const activePath='/private/var/folders/seed/WordInsertionSeed.docx#insertion-seed';
const insertionDocument={insertion:true,insertionLayout:{...insertionLayout},objects:documentObjects.map(object=>({...object})),activeIndex:null,activePath,path:'/private/var/folders/seed/WordInsertionSeed.docx',hasDocumentContext:true,documentIdentity,documentSnapshot};

function documentSnapshotFor(activeIndex,{snapshot=documentSnapshot,extraObject=false}={}){
 const objects=documentObjects.map(object=>({...object}));
 if(extraObject)objects.push({index:objects.length,latex:'\\frac{m}{n}+1',progId:'Equation.DSMT4',application:'MathType',nativeSha256:'4'.repeat(64)});
 return {hasDocumentContext:true,documentName:'Word integration fixture',documentIdentity,documentSnapshot:snapshot,activeIndex,activePath:'/private/var/folders/seed/CurrentWord.docx#ole-'+(activeIndex+1),path:'/private/var/folders/seed/CurrentWord.docx',objects};
}

function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}

function workspaceBootstrap(){
 const start=appSource.indexOf('window.wordDocumentWorkspace=');
 const end=appSource.indexOf('\nfunction message(',start);
 assert.ok(start>=0&&end>start,'the production Word workspace bootstrap should be present');
 return appSource.slice(start,end)+'\n'+slice('function wordSessionChanged(','let latestWordQuitPreparation=');
}
const drafts=await readFile(new URL('../desktop/draft-integration.js',import.meta.url),'utf8');
const draftController=await readFile(new URL('../desktop/draft-recovery.js',import.meta.url),'utf8');

function createEditor({recoverDrafts=false}={}){
 const calls=[],messages=[],layoutLoads=[],changedCalls=[],modeRenders=[],historyResets=[];let clock=0;
 const renderedLists=[],elements=new Map(),timers=new Map();let context,typographyPatch=null,typographyBaseline=null,defaultTypography=null,validationFailure=null,timerId=0,discardDraftOnSwitch=false;
 let behavior=async(action)=>action==='wordSessionInsert'?{acknowledgement:false}:{};
 const defaults={'layout-mode':'inline','layout-format':'(#E1)','layout-chapter':'1','layout-section':'1'};
 const element=id=>{
  if(!elements.has(id))elements.set(id,{hidden:false,disabled:false,readOnly:false,value:defaults[id]??'',textContent:'',classList:{toggle(){}},addEventListener(){},querySelectorAll:()=>[],replaceChildren(){},append(){}});
  return elements.get(id);
 };
 context=vm.createContext({
  window:{createDraftRecovery:()=>({initialize:async()=>{},schedule(){},clear:async()=>{},available:{}})},crypto,performance,busy:false,wordNavigating:false,wordNavigationTimer:null,wordTicket:null,wordSaveQueued:false,wordOutcomeUnknown:false,wordCommitRunning:null,timer:null,revision:0,validationRequested:false,validationPending:false,valid:true,idleWaiters:new Set(),source:null,selected:null,mode:'rebuild',editingRuler:undefined,favorites:[],mf:{value:'',readOnly:false},
  Date:{now:()=>clock},$:element,controls(){},message:(text,isError=false)=>messages.push({text,isError}),requestWorkbenchSync(){},loadWordThumbnails(){},
  renderObjects(){const document=context.window.wordDocumentWorkspace?.visibleSource(context.source)??context.source;const objects=document?.objects||[];renderedLists.push(objects.map(object=>object.index));return context.syncSidebar?.()??Promise.resolve();},
  loadObjectLayout(object){
   const layout=object?.layout||{};layoutLoads.push(structuredClone(layout));
   for(const [id,key] of [['layout-mode','mode'],['layout-format','numberFormat'],['layout-chapter','chapter'],['layout-section','section']])element(id).value=String(layout[key]??(key==='mode'?'inline':key==='numberFormat'?'(#E1)':'1'));
  },
  changed(scheduleValidation=true){changedCalls.push(scheduleValidation);context.revision++;context.valid=false;context.validationPending=true;element('latex').value=context.mf.value;},
  renderModes(){
   const readOnly=context.mode==='characters'||!!context.selected?.error;context.mf.readOnly=readOnly;element('latex').readOnly=readOnly;
   modeRenders.push({mode:context.mode,selected:context.selected?.index??null,readOnly});
  },
  validate:async()=>{if(validationFailure){const error=validationFailure;validationFailure=null;throw error;}context.valid=true;context.validationPending=false;},
  ensureValid:async()=>context.validate(),
  selectObject(index){context.selected=context.source.objects[index];context.mode='rebuild';context.mf.value=context.selected.latex;context.selected.editorBaseline=context.mf.value;return context.renderObjects();},
  sourceEditMode:()=>context.mode,rulerPatch:()=>context.editingRuler===undefined?{}:{ruler:context.editingRuler},
  wordLayout:()=>({mode:element('layout-mode').value,numberFormat:element('layout-format').value,chapter:Number(element('layout-chapter').value),section:Number(element('layout-section').value)}),
  setTimeout(callback,delay=0){const id=++timerId;timers.set(id,{callback,at:clock+delay});if(delay<5000)queueMicrotask(()=>{const timer=timers.get(id);if(timer){timers.delete(id);clock=Math.max(clock,timer.at);timer.callback();}});return id;},clearTimeout(id){timers.delete(id);},
  resetNewFormula(){
   if(context.wordTicket)return false;
   context.source=null;context.selected=null;context.mode='rebuild';context.editingRuler=undefined;context.mf.value='';context.mf.readOnly=false;element('latex').value='';element('latex').readOnly=false;
   context.loadObjectLayout({});context.window.resetEditorHistory?.();context.window.desktopTypographyNew?.();context.changed();context.renderObjects();return true;
  },
  resetEditorHistory(){historyResets.push('reset');},desktopTypographyNew(){typographyPatch=null;},
  desktopTypographyPatch:()=>typographyPatch,desktopTypographyRestorePatch:patch=>{typographyPatch=patch;},
  native:async(action,payload)=>{calls.push({action,payload});return behavior(action,payload);}
 });
 context.window.resetEditorHistory=()=>historyResets.push('reset');
 context.window.desktopTypographyNew=(preset=defaultTypography)=>{typographyPatch=preset;typographyBaseline=preset;};
 context.window.desktopTypographyChanged=()=>JSON.stringify(typographyPatch)!==JSON.stringify(typographyBaseline);
 context.window.desktopTypographyPatch=()=>typographyPatch;
 context.window.desktopTypographyRestorePatch=patch=>{typographyPatch=patch;};
 const perform=appSource.split('\n').find(line=>line.startsWith('async function perform('));
 const idle=slice('async function waitForEditorIdle(','function resetNewFormula()');
 const open=slice('window.nativeOpenWordSession=async','async function loadWordThumbnails');
 const sidebarSync=appSource.split('\n').find(line=>line.startsWith('function syncSidebar(ended=false'));
 const select=slice('window.nativeSelectObject=async index=>','window.nativeFavorite=');
 const commit=appSource.slice(appSource.indexOf('async function bindSelectedWordFormula()'),appSource.indexOf("$('word-session-save').onclick"));
 // The source slice above intentionally executes the real open, selection, commit,
 // acknowledgement, cancellation, and sidebar-state functions in the VM.
 const native=async(action,payload={})=>{
  calls.push({action,payload});
  if(action==='confirmWordSessionSwitch')return {discard:discardDraftOnSwitch};
  if(action==='wordSessionRead'){
   const result=await behavior(action,payload);
   if(payload.verifyOnly)return result;
   if(result?.hasDocumentContext||result?.insertion)return result;
   return {...insertionDocument,objects:insertionDocument.objects.map(object=>({...object}))};
  }
  return behavior(action,payload);
 };
 context.native=native;
 context.wordSessionChanged=()=>context.source?.insertion?!!context.mf.value.trim():context.mf.value!==context.selected?.editorBaseline;
 context.window.createWordDocumentWorkspace=undefined;
 vm.runInContext(workspaceSource,context);
 vm.runInContext(workspaceBootstrap(),context);
 if(recoverDrafts)vm.runInContext(draftController,context);
 vm.runInContext([perform,idle,sidebarSync,select,open,commit,drafts].join('\n'),context);
 return {
  context,calls,messages,layoutLoads,changedCalls,modeRenders,historyResets,renderedLists,elements,now:()=>clock,
  async advance(ms){const target=clock+ms;clock=target;for(const [id,timer] of [...timers])if(timer.at<=target){timers.delete(id);timer.callback();}await Promise.resolve();await Promise.resolve();},
  discardDraftOnSwitch(value=true){discardDraftOnSwitch=value;},
  setNativeBehavior(fn){behavior=fn;},
  failNextValidation(error=new Error('validation failed')){validationFailure=error;},
  setDefaultTypography(preset){defaultTypography=preset;context.window.desktopTypographyNew();},
  setTypographyPatch(patch){typographyPatch=patch;},
  element
 };
}

test('Clicking the current Word catalogue position does not reopen the owner during loading',async()=>{
 for(const saved of [true,false]){
  const e=createEditor(),c=e.context,requests=[];
  const owner={...documentObjects[0],index:saved?455:0};
  c.wordTicket=ticket;c.selected=owner;c.mf.value=owner.latex;
  c.source={...documentSnapshotFor(owner.index),documentLoading:true,documentPosition:455,documentTotal:1050,
   ...saved?{savedCatalogue:true}:{catalogProof:'proof'}};
  c.source.objects[owner.index]=owner;
  c.window.wordDocumentWorkspace.select=index=>requests.push(index);
  c.window.cancelWordBackgroundThumbnail=()=>requests.push('cancel');
  await c.window.nativeSelectObject(455);
  assert.deepEqual(requests,[]);assert.equal(c.wordTicket,ticket);assert.equal(c.selected,owner);
  await c.window.nativeSelectObject(0);
  assert.deepEqual(requests,['cancel',0],'local owner index zero is distinct from document position zero');
 }
});

test('PowerPoint saved canvas exports a standalone DOCX and never restores an unverified thumbnail',async t=>{
 const {desktopRequest}=await import('../src/desktop-rpc.mjs');
 const {inspectDocx}=await import('../src/document.mjs');
 const dir=await mkdtemp(join(tmpdir(),'equationlab-ppt-retained-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const output=join(dir,'saved.docx'),identity='ppt:/fixture/deck.pptx',name='deck.pptx';
 const before='a'.repeat(64),after='c'.repeat(64),image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
 for(const recovery of ['direct','saved hash','change','receipt','missing']){
  const e=createEditor(),c=e.context,ppt=c.window.pptWorkspace;
  c.document={createElement:()=>({})};
  const mode=e.element('layout-mode');
  mode.options=[];mode.append=option=>mode.options.push(option);
  vm.runInContext([
   slice('function loadObjectLayout(','window.nativeApplyNumberingFormat='),
   slice('window.nativeExport=()',"$('export').onclick=")
  ].join('\n'),c);
  const row={index:0,slideId:256,slideIndex:1,shapeId:5,latex:'x',image,nativeSha256:before};
  e.setNativeBehavior(async(action,payload)=>{
   if(action==='pptWorkspaceStatus')return {connected:true,presentations:[{identity,name,slideCount:1}]};
   if(action==='pptDocumentOpen')return {identity,name,slideCount:1,objects:[row]};
   if(action==='pptEquationActivate')return {requestId:freshTicket};
   if(action==='wordSessionSave'){
    if(recovery==='direct')return {nativeSha256:after};
    throw Error('Transport lost after submission');
   }
   if(action==='wordSessionStatus'){
    const change={afterNativeSha256:after,nativeSha256:before};
    const status=recovery==='saved hash'?{savedNativeSha256:after,change:{nativeSha256:before}}:
     recovery==='receipt'?{receipt:{change}}:recovery==='change'?{change}:{};
    return {state:'committed',...status,thumbnail:{nativeSha256:before,image}};
   }
   if(action==='export')return desktopRequest({action,payload:{...structuredClone(payload),output}});
   return {};
  });
  assert.equal(await ppt.openPresentation(identity),true);
  assert.equal(await ppt.activateRow(0),true);
  c.wordTicket=ticket;c.selected={...row,editorBaseline:'x',layout:{mode:'unknown'}};
  c.source={host:'powerpoint',documentIdentity:identity,requestId:freshTicket,activationMatch:'verified',
   slideId:256,shapeId:5,activeIndex:0,objects:[c.selected]};
  ppt.attachLiveSession(c.source);
  assert.equal(c.source.pptDeckIndex,0);
  c.loadObjectLayout(c.selected);c.mf.value='x+7';
  assert.equal(c.wordLayout().mode,'unknown');assert.equal(c.wordLayout().chapter,0);
  assert.equal(await c.window.nativeCommitWordSession(),true,JSON.stringify(e.messages));
  assert.equal(e.calls.filter(call=>call.action==='wordSessionSave').length,1);
  assert.equal(c.wordTicket,null);assert.equal(c.selected,null);assert.equal(c.mf.value,'x+7');
  const saved=ppt.cachedDeck.objects[0];
  assert.equal(saved.latex,'x+7');assert.equal(saved.image,null,recovery);
  assert.equal(saved.nativeSha256,recovery==='missing'?null:after,recovery);
  assert.equal(saved.needsRefresh,recovery==='missing');assert.equal(ppt.cachedDeck.stale,recovery==='missing');
  if(recovery==='missing'){
   assert.equal(await ppt.activateRow(0),false);
   assert.equal(e.calls.filter(call=>call.action==='pptEquationActivate').length,1);
   e.setNativeBehavior(async action=>action==='pptDocumentOpen'?{identity,name,slideCount:1,captureFallback:true,objects:[row]}:{});
   assert.equal(await ppt.refreshCurrentPresentation(),false);
   assert.equal(ppt.cachedDeck.objects[0],saved,'a stale on-disk copy cannot verify the new row');
  }
  assert.deepEqual(structuredClone(c.wordLayout()),{mode:'inline',numberFormat:'(#E1)',chapter:1,section:1});
  assert.equal(c.window.hasRecoverableDraft(),false);
  for(const id of ['layout-mode','layout-format','layout-chapter','layout-section'])assert.equal(e.element(id).disabled,false);
  if(recovery==='receipt'){
   assert.equal(await c.window.nativeExport(),true,JSON.stringify(e.messages));
   assert.equal(e.calls.find(call=>call.action==='export').payload.source,undefined);
   const {objects}=await inspectDocx(await readFile(output));
   assert.equal(objects.length,1);assert.equal(objects[0].latex,'x+7');assert.equal(objects[0].layout.mode,'inline');
  }
 }
});

test('Settings-only insertion drafts require confirmation before sidebar switching',async()=>{
 for(const change of [e=>e.setTypographyPatch({size:14}),e=>{e.context.editingRuler=[{position:24,align:'left'}];},e=>{e.element('layout-format').value='(#C1.#E1)';}]){
  const editor=createEditor(),c=editor.context;
  assert.equal(await c.window.nativeOpenWordSession(ticket),true);
  change(editor);
  assert.equal(c.mf.value,'');
  assert.equal(await c.window.nativeSelectObject(0),false);
  assert.equal(editor.calls.filter(call=>call.action==='confirmWordSessionSwitch').length,1);
  assert.equal(editor.calls.filter(call=>call.action==='wordSessionCancel').length,0);
  assert.equal(c.wordTicket,ticket);
 }
});

test('Inherited typography keeps cold-open, confirmed-save and repeated Ribbon insertion clean',async()=>{
 const editor=createEditor(),c=editor.context,defaults={size:14},wordPreset={size:17};
 const typographyReady=deferred(),readStarted=deferred(),receipt=deferred();
 c.window.desktopTypographyReady=typographyReady.promise;
 editor.setNativeBehavior(async(action,payload)=>{
  if(action==='wordSessionRead'){
   readStarted.resolve();
   return {...insertionDocument,documentIdentity:payload.ticket,insertionLayout:{...insertionLayout,mode:'display'},documentTypographyPreset:{typography:wordPreset}};
  }
  if(action==='wordSessionInsert')return {acknowledgement:true};
  if(action==='wordSessionStatus')return receipt.promise;
  return {};
 });
 const opened=c.window.nativeOpenWordSession(ticket);
 await readStarted.promise;
 editor.setDefaultTypography(defaults);typographyReady.resolve();
 assert.equal(await opened,true);
 assert.equal(c.mf.value,'');assert.equal(c.wordSessionChanged(),false);
 assert.deepEqual(c.window.desktopTypographyPatch(),wordPreset);
 c.mf.value='N^*';c.changed();
 const saved=c.window.nativeCommitWordSession();
 const next=c.window.nativeOpenWordSession(freshTicket);
 receipt.resolve({state:'committed'});
 assert.equal(await saved,true);
 assert.equal(await next,true);
 assert.equal(c.mf.value,'');assert.equal(c.wordSessionChanged(),false);
 assert.equal(editor.calls.some(call=>call.action==='confirmWordSessionSwitch'),false);
 assert.deepEqual(editor.calls.find(call=>call.action==='wordSessionInsert').payload.typography,wordPreset);
 editor.setTypographyPatch({size:19});
 assert.equal(c.wordSessionChanged(),true);
 assert.equal(await c.window.nativeOpenWordSession('d'.repeat(64)),false);
 assert.equal(c.wordTicket,freshTicket);
 assert.equal(editor.calls.filter(call=>call.action==='confirmWordSessionSwitch').length,1);
});

test('Accepted tickets start enrichment during initial validation and apply only after delivery',async()=>{
 for(const switching of [false,true]){
  const editor=createEditor(),c=editor.context,preview=deferred(),next=switching?freshTicket:ticket;
  if(switching)assert.equal(await c.window.nativeOpenWordSession(ticket),true);
  const partial={...insertionDocument,wordTicket:next,documentLoading:true,documentTotal:3,objects:[]};
  const full={...insertionDocument,wordTicket:next,documentContext:{count:3},objects:documentObjects.map(row=>({...row,mainDocument:true}))};
  const calls=[];
  c.validationRunning=null;c.formulaKey=()=>c.mf.value;
  c.validate=async()=>{await preview.promise;c.validationPending=false;};
  editor.setNativeBehavior(async(action,payload)=>{
   if(action==='wordSessionRead')return partial;
   if(action==='wordSessionDocument'){calls.push([payload.ticket,editor.now()]);return {state:'available',document:full};}
   return {};
  });
  const opened=c.window.nativeOpenWordSession(next);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[[next,0]]);
  assert.equal(typeof partial.documentReady?.then,'function');
  assert.equal(c.source,partial,'a fast reply cannot replace the validating editor');
  preview.resolve();
  assert.equal(await opened,true);
  await partial.documentReady;
  assert.equal(c.source,full);assert.equal(editor.now(),0);
 }
});

test('Polling backs off from 25 ms, resets on catalogue progress and stops on readiness',async()=>{
 const editor=createEditor(),c=editor.context;
 const partial={...insertionDocument,wordTicket:ticket,documentLoading:true,cataloguePreviewAvailable:true,documentTotal:3,objects:[]};
 const full={...insertionDocument,wordTicket:ticket,documentContext:{count:3},objects:documentObjects.map(row=>({...row,mainDocument:true}))};
 const times=[],counts=[];
 Object.assign(c,{source:partial,wordTicket:ticket,validationRunning:null,formulaKey:()=>c.mf.value});
 editor.setNativeBehavior(async(action,payload)=>{
  assert.equal(action,'wordSessionDocument');
  times.push(editor.now());counts.push(payload.catalogueCount);
  if(times.length===5)return {state:'pending',catalogue:{start:0,rows:[{latex:'x',nativeSha256:null,numberText:null}]}};
  return times.length===6?{state:'available',document:full}:{state:'pending'};
 });
 await c.loadWordDocument(ticket,partial);
 assert.equal(c.source,full);
 assert.deepEqual(times,[0,25,75,175,375,400]);
 assert.deepEqual(counts,[0,0,0,0,0,1]);
 assert.equal(editor.now(),400);
});

test('Repeated ticket requires positive verification or a matching session binding and retains the draft',async()=>{
 for(const [reply,accepted] of [
  [{ok:true},true],[{verified:true,wordTicket:ticket},true],[{ticket},true],[documentSnapshotFor(2),true],
  [{},false],[null,false],[{verified:true},false],[{verified:false},false],[{ok:1},false],[{ok:false,wordTicket:ticket},false],
  [{ok:true,ticket:freshTicket},false],[{verified:true,wordTicket:freshTicket},false],
  [{hasDocumentContext:true,objects:[],activeIndex:0},false],[{...documentSnapshotFor(1),documentIdentity:'word:other'},false],
 ]){
  const editor=createEditor(),c=editor.context,original=documentSnapshotFor(1);
  editor.setNativeBehavior(async(action,payload)=>action==='wordSessionRead'?(payload.verifyOnly?reply:original):{});
  assert.equal(await c.window.nativeOpenWordSession(ticket),true);
  c.mf.value='unsaved';const before=editor.calls.length;
  assert.equal(await c.window.nativeOpenWordSession(ticket),accepted,JSON.stringify(reply));
  assert.deepEqual(JSON.parse(JSON.stringify(editor.calls.slice(before))),[{action:'wordSessionRead',payload:{ticket,verifyOnly:true}}]);
  assert.equal(c.source,original);assert.equal(c.selected,original.objects[1]);assert.equal(c.mf.value,'unsaved');
 }
});

test('A claimed automatic ticket rechecks the foreground at delivery while a picker may open a background document',{timeout:3000},async()=>{
 for(const scenario of ['follow','dock','picker','disconnected','failed-check','claim-race']){
  const editor=createEditor(),c=editor.context,w=c.window,requestId='c'.repeat(64);
  const documents=['word:A','word:B'].map(identity=>({identity,name:'Same.docx',readOnly:false}));
  const incoming={...documentSnapshotFor(0),documentIdentity:'word:A',wordTicket:ticket};
  const cancelStarted=deferred(),cancelResponse=deferred(),poll=deferred();
  let front=0,delivering=false;
  editor.setNativeBehavior(async(action,payload)=>{
   if(action==='wordWorkspaceStatus'){
    if(delivering&&scenario==='failed-check')throw Error('offline');
    return {connected:!(delivering&&scenario==='disconnected'),revision:front+1,active:documents[front],documents,retiredIdentities:[]};
   }
   if(action==='wordDocumentOpen')return {requestId,state:'queued'};
   if(action==='wordDocumentStatus'){
    if(scenario!=='claim-race')return {requestId,state:'opened'};
    return front===0?poll.promise:{requestId,state:'queued'};
   }
   if(action==='wordDocumentCancel'){cancelStarted.resolve(payload);return cancelResponse.promise;}
   if(action==='wordSessionRead')return incoming;
   return {};
  });
  if(scenario==='picker')front=1;
  const opened=scenario==='picker'?w.nativeChooseWordDocument('word:A'):scenario==='dock'?w.nativeResumeWordDocument(true):w.nativeSyncWordWorkspace();
  assert.equal(await opened,true,scenario);
  assert.equal(editor.calls.find(call=>call.action==='wordDocumentOpen').payload.documentIdentity,'word:A');
  if(scenario!=='disconnected'&&scenario!=='failed-check')front=1;
  if(scenario==='claim-race'){
   const checking=w.nativeRecheckWordAutoFollow();
   assert.deepEqual({...await cancelStarted.promise},{requestId,onlyQueued:true});
   assert.equal(w.wordDocumentWorkspace.pending,true,'keep tracking until the conditional cancel completes');
   cancelResponse.resolve({ok:true,cancelled:false,state:'delivered'});
   assert.equal(await checking,false);
   assert.equal(w.wordDocumentWorkspace.pending,true);
   front=0;
  }
  delivering=true;
  assert.equal(await w.nativeOpenWordSession(ticket,requestId),scenario==='picker',scenario);
  assert.equal(w.wordDocumentWorkspace.pending,false);
  assert.equal(c.wordTicket,scenario==='picker'?ticket:null);
  assert.equal(c.source,scenario==='picker'?incoming:null);
  assert.equal(c.mf.value,scenario==='picker'?incoming.objects[0].latex:'');
  assert.deepEqual(editor.calls.filter(call=>call.action==='wordSessionCancel').map(call=>call.payload.ticket),scenario==='picker'?[]:[ticket]);
  assert.equal(editor.calls.some(call=>call.action==='wordDocumentCancel'&&!call.payload.onlyQueued),false);
  assert.equal(editor.calls.some(call=>call.action==='confirmWordSessionSwitch'),false);
  poll.resolve({state:'opened'});
 }
});

test('A confirmed content edit hands off 150 rows with one upsert and no second state RPC',async()=>{
 const editor=createEditor(),c=editor.context,index=93;
 const original={...documentSnapshotFor(index),documentNumberingRevision:3,
  objects:Array.from({length:150},(_,index)=>({index,latex:'old-'+index,nativeSha256:index.toString(16).padStart(64,'0'),image:'img-'+index}))};
 const hash='f'.repeat(64),image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
 const change={documentIdentity,documentSnapshot,index,previousNativeSha256:original.objects[index].nativeSha256,nativeSha256:hash,numberingChanged:false};
 editor.setNativeBehavior(async action=>{
  if(action==='wordSessionRead')return original;
  if(action==='wordSessionSave')return {acknowledgement:true};
  if(action==='wordSessionStatus')return {state:'committed',change,thumbnail:{nativeSha256:hash,image}};
  return {};
 });
 assert.equal(await c.window.nativeOpenWordSession(ticket),true);
 vm.runInContext(sidebarSource,c);
 const visited=[],workspace=c.window.wordDocumentWorkspace;
 const publisher=c.window.sidebarPublisher=c.window.createSidebarPublisher((doc,id)=>{visited.push(id);return workspace.revealBinding(doc,id);});
 const first=publisher.snapshot(original).delta;
 visited.length=0;
 const before=editor.calls.length;
 c.mf.value='x+7';
 assert.equal(await c.window.nativeCommitWordSession(),true,editor.messages.at(-1)?.text);
 const cached=workspace.visibleSource(c.source),delta=publisher.snapshot(cached).delta;
 assert.deepEqual(visited,[index]);assert.equal(delta.reset,undefined);
 assert.equal(delta.generation,first.generation);assert.equal(delta.baseRevision,first.revision);
 assert.equal(delta.upserts.length,1);assert.equal(delta.upserts[0].id,index);
 assert.equal(delta.upserts[0].image,image);assert.equal(delta.upserts[0].latex,'x+7');
 assert.equal(cached.objects[0].image,'img-0');assert.equal(publisher.snapshot(cached).delta,null);
 assert.equal(editor.calls.slice(before).filter(call=>call.action==='state').length,1);
 assert.equal(editor.calls.some(call=>call.action==='wordDocumentOpen'),false);
});

test('Progressive Word typography enrichment becomes the baseline of a blank insertion',async()=>{
 const editor=createEditor(),c=editor.context;
 const preset={size:17},initial={...insertionDocument,wordTicket:ticket,objects:[],documentLoading:true,documentTotal:3,documentPosition:-1};
 const full={...insertionDocument,wordTicket:ticket,documentSnapshot:'fresh',documentContext:{count:3},objects:documentObjects.map(o=>({...o,mainDocument:true})),documentTypographyPreset:{typography:preset}};
 editor.setDefaultTypography({size:14});
 editor.setNativeBehavior(async action=>action==='wordSessionDocument'?{state:'available',document:full}:{});
 c.source=initial;c.wordTicket=ticket;c.validationRunning=null;c.validationPending=false;c.formulaKey=()=>c.mf.value;
 await c.loadWordDocument(ticket,initial);
 assert.equal(c.source,full);
 assert.deepEqual(c.window.desktopTypographyPatch(),preset);
 assert.equal(c.wordSessionChanged(),false);
});

test('partial insertion enrichment changes only document metadata and preserves the typed draft and its settings',async()=>{
 const editor=createEditor(),c=editor.context;
 const initial={...insertionDocument,wordTicket:ticket,objects:[],documentLoading:true,documentTotal:3,documentPosition:-1};
 const full={...insertionDocument,wordTicket:ticket,documentSnapshot:'fresh',documentContext:{count:3},objects:documentObjects.map(o=>({...o,mainDocument:true}))};
 c.source=initial;c.wordTicket=ticket;c.selected=null;c.mf.value='draft_x^2';c.editingRuler=[{position:320,type:0}];c.validationRunning=null;c.validationPending=false;c.formulaKey=()=>c.mf.value;
 editor.setTypographyPatch({fullSize:15});editor.element('layout-format').value='(#C1.#E1)';
 editor.setNativeBehavior(async action=>action==='wordSessionDocument'?{state:'available',document:full}:{});
 await c.loadWordDocument(ticket,initial);
 assert.equal(c.source,full);assert.equal(c.selected,null);assert.equal(c.mf.value,'draft_x^2');assert.equal(c.editingRuler[0].position,320);
 assert.equal(c.window.desktopTypographyPatch().fullSize,15);assert.equal(editor.element('layout-format').value,'(#C1.#E1)');assert.equal(editor.historyResets.length,0);
});

test('App draft enters a document-bound insertion with text, typography and ruler retained',async()=>{
 const editor=createEditor(),c=editor.context,requestId='9'.repeat(64);
 const prior={...insertionDocument,insertion:false};c.window.wordDocumentWorkspace.accepted(prior);
 c.mf.value='q^2+7';c.editingRuler=[{position:32,type:0}];editor.setTypographyPatch({size:15});
 editor.setNativeBehavior(async(action)=>{
  if(action==='wordWorkspaceStatus')return {connected:true,insertionRequestSupport:true,revision:1,active:{identity:prior.documentIdentity,name:'target.docx'},documents:[{identity:prior.documentIdentity,name:'target.docx',readOnly:false}]};
  if(action==='wordDocumentOpen')return {requestId};
  if(action==='wordDocumentStatus')return {state:'opened'};
  if(action==='wordSessionRead')return {...insertionDocument,insertionLayout:{...insertionDocument.insertionLayout,mode:'numbered-right'}};
  return {};
 });
 assert.equal(await c.window.wordDocumentWorkspace.insert('numbered-right'),true);
 assert.equal(c.mf.value,'q^2+7','requesting an anchor does not clear the existing draft');
 assert.equal(await c.window.nativeOpenWordSession(ticket,requestId),true);
 assert.equal(c.mf.value,'q^2+7');assert.deepEqual(JSON.parse(JSON.stringify(c.editingRuler)),[{position:32,type:0}]);
 assert.equal(c.window.desktopTypographyPatch().size,15);assert.equal(editor.element('layout-mode').value,'numbered-right');
 assert.equal(editor.calls.some(call=>call.action==='confirmWordSessionSwitch'),false);
});

const appInsertRequest='9'.repeat(64);
function appInsertion(editor,layout,{contextSupported=false,targetCheckSupported=true,answer=()=>({confirmed:false}),partial=false,wordFormat=()=>layout.numberFormat,override=()=>undefined}={}){
 const c=editor.context;
 c.window.wordDocumentWorkspace.accepted({...insertionDocument,insertion:false});
 editor.setNativeBehavior(async(action,payload)=>{
  const result=override(action,payload);if(result!==undefined)return result;
  if(action==='wordWorkspaceStatus')return {connected:true,insertionRequestSupport:true,revision:1,active:{identity:documentIdentity,name:'target.docx'},documents:[{identity:documentIdentity,name:'target.docx',readOnly:false,numberFormat:wordFormat()}]};
  if(action==='wordDocumentOpen')return {requestId:appInsertRequest};
  if(action==='wordDocumentStatus')return {requestId:appInsertRequest,documentIdentity,state:'opened'};
  if(action==='wordSessionRead')return {...insertionDocument,wordTicket:payload.ticket,insertionLayout:layout,wordNumberingContextSupported:contextSupported,wordInsertionTargetCheckSupported:targetCheckSupported,documentNumberFormat:layout.numberFormat,...partial?{documentLoading:true,documentTotal:3,documentPosition:-1}:{}};
  if(action==='wordSessionVerifyInsertion')return {verified:true};
  if(action==='draftStatus')return {available:false};
  if(action==='confirmWordInsertionLayout')return answer();
  if(action==='wordSessionInsert')return {acknowledgement:false};
  return {};
 });
 return c.window.wordDocumentWorkspace;
}
const readLayout=editor=>JSON.parse(JSON.stringify(editor.context.wordLayout()));
const layoutPrompts=editor=>editor.calls.filter(call=>call.action==='confirmWordInsertionLayout');

test('App insertion inherits the target numbering when the standalone layout is at its baseline',async()=>{
 for(const loaded of [false,true]){
  const editor=createEditor(),c=editor.context;
  const layout={mode:'inline',numberFormat:'[#E1]',chapter:8,section:3,equation:9};
  const workspace=appInsertion(editor,layout);
  c.mf.value='x^2';
  if(loaded){
   const prior={mode:'numbered-left',numberFormat:'(#C1.#E1)',chapter:4,section:6};
   c.selected={index:0,layout:prior,editorBaseline:'x^2'};
   c.source={path:'file-copy.docx',objects:[c.selected]};
   c.loadObjectLayout(c.selected);
  }
  assert.equal(await workspace.insert(layout.mode),true);
  assert.equal(await c.window.nativeOpenWordSession(ticket,appInsertRequest),true);
  assert.equal(c.mf.value,'x^2');
  assert.deepEqual(readLayout(editor),{mode:'inline',numberFormat:'[#E1]',chapter:8,section:3});
  assert.equal(editor.calls.some(call=>call.action.startsWith('confirmWord')),false);
  assert.equal(await c.window.nativeCommitWordSession(),true);
  assert.deepEqual({...editor.calls.find(call=>call.action==='wordSessionInsert').payload.layout},layout);
 }
});

test('Context-capable numbered App insertion preserves edited format, chapter and section',async()=>{
 const editor=createEditor(),c=editor.context;
 editor.element('layout-mode').options=[{value:'numbered-left',textContent:'左侧编号'}];
 vm.runInContext(slice('function loadObjectLayout(', 'function wordLayout()'),c);
 const layout={mode:'numbered-left',numberFormat:'[#E1]',chapter:8,section:3,equation:9,contextEstablished:true};
 const workspace=appInsertion(editor,layout,{contextSupported:true,partial:true});
 c.mf.value='x^2';
 editor.element('layout-format').value='(#C1.#S1.#E1)';
 editor.element('layout-chapter').value='5';
 editor.element('layout-section').value='6';
 assert.equal(await workspace.insert(layout.mode),true);
 assert.equal(await c.window.nativeOpenWordSession(ticket,appInsertRequest),true);
 assert.equal(layoutPrompts(editor).length,0);
 assert.equal(editor.element('layout-chapter').disabled,false);
 assert.equal(editor.element('layout-section').disabled,false);
 assert.deepEqual(readLayout(editor),{mode:'numbered-left',numberFormat:'(#C1.#S1.#E1)',chapter:5,section:6});
 assert.deepEqual(c.source.insertionLayout,layout);
 assert.equal(await c.window.nativeCommitWordSession(),true);
 assert.deepEqual({...editor.calls.find(call=>call.action==='wordSessionInsert').payload.layout},{...layout,numberFormat:'(#C1.#S1.#E1)',chapter:5,section:6});
});

test('Numbered App insertion without context support confirms only changed counters and retains the custom format',async()=>{
 const editor=createEditor(),c=editor.context;
 const layout={mode:'numbered-right',numberFormat:'[#E1]',chapter:8,section:3,equation:9};
 const workspace=appInsertion(editor,layout,{answer:()=>({confirmed:true})});
 c.mf.value='x^2';
 editor.element('layout-format').value='(#C1.#E1)';
 editor.element('layout-chapter').value='4';
 editor.element('layout-section').value='3'; // The edited section already matches the Word layout.
 assert.equal(await workspace.insert(layout.mode),true);
 assert.equal(await c.window.nativeOpenWordSession(ticket,appInsertRequest),true);
 assert.deepEqual([...layoutPrompts(editor)[0].payload.fields],['chapter']);
 assert.equal(editor.calls.some(call=>call.action==='confirmWordSessionSwitch'),false);
 assert.deepEqual(readLayout(editor),{mode:'numbered-right',numberFormat:'(#C1.#E1)',chapter:8,section:3});
 assert.equal(await c.window.nativeCommitWordSession(),true);
 assert.deepEqual({...editor.calls.find(call=>call.action==='wordSessionInsert').payload.layout},{...layout,numberFormat:'(#C1.#E1)'});
});

test('Unnumbered App insertion names every replacement, and cancel preserves all draft edits',async()=>{
 const editor=createEditor(),c=editor.context;
 let confirmed=false;
 const layout={mode:'display',numberFormat:'[#E1]',chapter:8,section:3,equation:9};
 const workspace=appInsertion(editor,layout,{contextSupported:true,answer:()=>({confirmed})});
 const typography={size:15},ruler=[{position:32,type:0}],latex='q^2+7';
 c.mf.value=latex;c.editingRuler=ruler;editor.setTypographyPatch(typography);
 editor.element('layout-mode').value='numbered-left';
 editor.element('layout-format').value='(#C1.#S1.#E1)';
 editor.element('layout-chapter').value='5';
 editor.element('layout-section').value='6';
 const original=readLayout(editor);
 assert.equal(await workspace.insert(layout.mode),true);
 assert.equal(await c.window.nativeOpenWordSession(ticket,appInsertRequest),false);
 assert.deepEqual([...layoutPrompts(editor)[0].payload.fields],['numberFormat','chapter','section']);
 assert.equal(c.wordTicket,null);assert.equal(workspace.pending,false);
 assert.equal(c.mf.value,latex);assert.equal(c.editingRuler,ruler);
 assert.equal(c.window.desktopTypographyPatch(),typography);assert.deepEqual(readLayout(editor),original);
 assert.equal(editor.calls.filter(call=>call.action==='wordDocumentCancel').length,1);
 assert.deepEqual({...editor.calls.find(call=>call.action==='wordSessionCancel').payload},{ticket});
 assert.equal(editor.calls.some(call=>['wordSessionInsert','confirmWordSessionSwitch'].includes(call.action)),false);
 assert.equal(editor.historyResets.length,0);
 confirmed=true;
 assert.equal(await workspace.insert(layout.mode),true);
 assert.equal(await c.window.nativeOpenWordSession(freshTicket,appInsertRequest),true);
 assert.equal(layoutPrompts(editor).length,2);
 assert.equal(c.mf.value,latex);assert.equal(c.editingRuler,ruler);
 assert.equal(c.window.desktopTypographyPatch(),typography);
 assert.equal(await c.window.nativeCommitWordSession(),true);
 assert.deepEqual({...editor.calls.find(call=>call.action==='wordSessionInsert').payload.layout},layout);
});

test('Settings-only Word insertion uses the draft as it stands when the captured target arrives',async()=>{
 const editor=createEditor(),c=editor.context;
 const layout={mode:'numbered-right',numberFormat:'[#E1]',chapter:8,section:3,equation:9};
 const workspace=appInsertion(editor,layout);
 assert.equal(await workspace.insert(layout.mode),true);
 editor.element('layout-format').value='(#EI)';
 assert.equal(c.mf.value,'');
 assert.equal(await c.window.nativeOpenWordSession(ticket,appInsertRequest),true);
 assert.equal(editor.element('layout-format').value,'(#EI)');
 assert.equal(c.wordSessionChanged(),true);
 assert.equal(editor.calls.some(call=>call.action.startsWith('confirmWord')),false);
});

test('Confirmation of a stale standalone draft cannot replace newer edits',async()=>{
 const editor=createEditor(),c=editor.context,started=deferred(),answer=deferred();
 c.window.workbenchEnglish=true;
 const layout={mode:'display',numberFormat:'[#E1]',chapter:8,section:3,equation:9};
 const workspace=appInsertion(editor,layout,{answer:()=>{started.resolve();return answer.promise;}});
 editor.element('layout-format').value='(#EI)';
 assert.equal(await workspace.insert(layout.mode),true);
 const opened=c.window.nativeOpenWordSession(ticket,appInsertRequest);
 await started.promise;
 c.mf.value='new draft';editor.element('layout-chapter').value='4';
 answer.resolve({confirmed:true});
 assert.equal(await opened,false);
 assert.equal(c.wordTicket,null);assert.equal(workspace.pending,false);
 assert.equal(c.mf.value,'new draft');assert.equal(editor.element('layout-chapter').value,'4');
 assert.equal(editor.element('layout-format').value,'(#EI)');
 assert.equal(editor.calls.some(call=>call.action==='wordSessionInsert'),false);
 assert.ok(editor.messages.some(message=>message.text.includes('Your draft changed')));
});

test('Confirmed replacement rechecks the fresh Word target, request and insertion ticket',async()=>{
 for(const invalid of ['closed','retired','read only','new snapshot','revoked ticket','revoked request','temporary failure','host rejects despite unchanged metadata']){
  const editor=createEditor(),c=editor.context,started=deferred(),answer=deferred();
  c.window.workbenchEnglish=true;
  const layout={mode:'display',numberFormat:'[#E1]',chapter:8,section:3,equation:9};
  let changed=false;
  const workspace=appInsertion(editor,layout,{answer:()=>{started.resolve();return answer.promise;},override:(action,payload)=>{
   if(!changed)return;
   if(action==='wordWorkspaceStatus'){
    if(invalid==='host rejects despite unchanged metadata')return;
    if(invalid==='temporary failure')throw Error('temporary lookup failure');
    const documents=invalid==='closed'?[]:[{identity:documentIdentity,name:'target.docx',readOnly:invalid==='read only'}];
    return {connected:true,documents,retiredIdentities:invalid==='retired'?[documentIdentity]:[]};
   }
   if(action==='wordSessionRead'){
    if(invalid==='revoked ticket')throw Error('Unknown or expired native session');
    if(invalid==='new snapshot')return {...insertionDocument,wordTicket:payload.ticket,documentSnapshot:'replacement',insertionLayout:layout,wordNumberingContextSupported:false,wordInsertionTargetCheckSupported:true};
   }
   if(action==='wordDocumentStatus'&&invalid==='revoked request')return {requestId:appInsertRequest,documentIdentity,state:'cancelled'};
   if(action==='wordSessionVerifyInsertion'&&invalid==='host rejects despite unchanged metadata')return {verified:false};
  }});
  c.mf.value='x^2';editor.element('layout-format').value='(#EI)';editor.element('layout-chapter').value='4';
  const original=readLayout(editor);
  assert.equal(await workspace.insert(layout.mode),true);
  const opened=c.window.nativeOpenWordSession(ticket,appInsertRequest);
  await started.promise;
  changed=true;answer.resolve({confirmed:true});
  assert.equal(await opened,false,invalid);
  assert.equal(c.wordTicket,null);assert.equal(workspace.pending,false);
  assert.equal(c.mf.value,'x^2');assert.deepEqual(readLayout(editor),original);
  assert.equal(editor.calls.filter(call=>call.action==='wordSessionRead').length,2);
  const probe=editor.calls.find(call=>call.action==='wordSessionVerifyInsertion');
  if(invalid==='host rejects despite unchanged metadata')assert.deepEqual({...probe.payload},{ticket});
  else assert.equal(probe,undefined);
  assert.equal(editor.calls.some(call=>call.action==='wordSessionCancel'&&call.payload.ticket===ticket),true);
  assert.equal(editor.calls.some(call=>call.action==='wordSessionInsert'),false);
  assert.ok(editor.messages.some(message=>/Your draft was kept|草稿仍保留/.test(message.text)),invalid);
 }
});

test('A valid insertion can continue while the native request opening receipt is in flight',async()=>{
 const editor=createEditor(),c=editor.context;
 const layout={mode:'display',numberFormat:'[#E1]',chapter:8,section:3,equation:9};
 const workspace=appInsertion(editor,layout,{answer:()=>({confirmed:true}),override:action=>
  action==='wordDocumentStatus'?{requestId:appInsertRequest,documentIdentity,state:'delivered'}:undefined});
 c.mf.value='x^2';editor.element('layout-format').value='(#EI)';
 assert.equal(await workspace.insert(layout.mode),true);
 assert.equal(await c.window.nativeOpenWordSession(ticket,appInsertRequest),true);
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionRead').length,2);
 assert.deepEqual({...editor.calls.find(call=>call.action==='wordSessionVerifyInsertion').payload},{ticket});
 assert.equal(c.mf.value,'x^2');assert.equal(editor.element('layout-format').value,layout.numberFormat);
});

test('Legacy helper permits supported edits and retains a draft that would require replacement',async()=>{
 for(const chapterEdited of [false,true]){
  const editor=createEditor(),c=editor.context;
  c.window.workbenchEnglish=true;
  const layout={mode:'numbered-right',numberFormat:'[#E1]',chapter:8,section:3,equation:9};
  const workspace=appInsertion(editor,layout,{targetCheckSupported:false});
  c.mf.value='x^2';
  editor.element('layout-format').value='(#EI)';
  if(chapterEdited)editor.element('layout-chapter').value='4';
  assert.equal(await workspace.insert(layout.mode),true);
  assert.equal(await c.window.nativeOpenWordSession(ticket,appInsertRequest),!chapterEdited);
  assert.equal(layoutPrompts(editor).length,0);
  assert.equal(editor.calls.some(call=>call.action==='wordSessionVerifyInsertion'),false);
  assert.equal(c.mf.value,'x^2');
  assert.equal(editor.element('layout-format').value,'(#EI)');
  if(chapterEdited){
   assert.equal(editor.element('layout-chapter').value,'4');
   assert.equal(c.wordTicket,null);
   assert.ok(editor.messages.some(message=>message.text.includes('Update the Word add-in')));
  }else assert.equal(c.wordTicket,ticket);
 }
});

test('A marked format-only draft is dirty and recoverable when it initially matches the Word default',async()=>{
 const editor=createEditor({recoverDrafts:true}),c=editor.context;
 const layout={mode:'numbered-right',numberFormat:'[#E1]',chapter:8,section:3,equation:9};
 let format='[#E1]';
 const workspace=appInsertion(editor,layout,{wordFormat:()=>format});
 editor.element('layout-format').value=format;
 assert.equal(await workspace.insert(layout.mode),true);
 assert.equal(await c.window.nativeOpenWordSession(ticket,appInsertRequest),true);
 assert.equal(c.mf.value,'');
 assert.equal(c.wordSessionChanged(),true);
 assert.equal(c.window.hasRecoverableDraft(),true);
 format='(#E1)';
 await c.window.nativeRefreshWordDocumentList();
 assert.equal(c.source.documentNumberFormat,format);
 assert.equal(editor.element('layout-format').value,'[#E1]');
 assert.equal(await c.window.nativeFlushDraft(),true);
 const backup=editor.calls.findLast(call=>call.action==='draftSave').payload.draft;
 assert.equal(backup.latex,'');
 assert.deepEqual({...backup.layout},{mode:'numbered-right',numberFormat:'[#E1]',chapter:8,section:3});
 assert.equal(editor.calls.some(call=>call.action==='draftClear'),false);
 editor.failNextValidation(new Error('Cannot insert an empty formula'));
 assert.equal(await c.window.nativePrepareToClose(),false);
 assert.ok(editor.calls.some(call=>call.action==='confirmWordSessionSwitch'&&call.payload.closing));
 assert.equal(editor.calls.some(call=>['wordSessionCancel','wordSessionInsert'].includes(call.action)),false);
 assert.equal(c.wordTicket,ticket);
 assert.equal(editor.element('layout-format').value,'[#E1]');
});

test('A blank App insertion inherits the Word preset without transferring standalone defaults as a draft',async()=>{
 const editor=createEditor(),c=editor.context,requestId='9'.repeat(64),wordPreset={size:17};
 editor.setDefaultTypography({size:14});
 c.window.wordDocumentWorkspace.accepted({...insertionDocument,insertion:false});
 editor.setNativeBehavior(async action=>{
  if(action==='wordWorkspaceStatus')return {connected:true,insertionRequestSupport:true,revision:1,active:{identity:documentIdentity,name:'target.docx'},documents:[{identity:documentIdentity,name:'target.docx',readOnly:false}]};
  if(action==='wordDocumentOpen')return {requestId};
  if(action==='wordDocumentStatus')return {state:'opened'};
  if(action==='wordSessionRead')return {...insertionDocument,documentTypographyPreset:{typography:wordPreset}};
  return {};
 });
 assert.equal(await c.window.wordDocumentWorkspace.insert('inline'),true);
 assert.equal(await c.window.nativeOpenWordSession(ticket,requestId),true);
 assert.equal(c.mf.value,'');
 assert.equal(c.wordSessionChanged(),false);
 assert.deepEqual(c.window.desktopTypographyPatch(),wordPreset);
});

test('a numbered Word insertion submits the format selected in the inspector',async()=>{
 const editor=createEditor(),{context:c}=editor;
 editor.element('layout-mode').options=[{value:'numbered-right',textContent:'右侧编号'}];
 vm.runInContext(slice('function loadObjectLayout(', 'function wordLayout()'),c);
 const layout={mode:'numbered-right',numberFormat:'(#E1)',chapter:3,section:1,equation:11};
 let submitted;
 editor.setNativeBehavior(async(action,payload)=>{
  if(action==='wordSessionRead')return {...insertionDocument,insertionLayout:layout};
  if(action==='wordSessionInsert'){submitted=payload;return {acknowledgement:false};}
  return {};
 });
 assert.equal(await c.window.nativeOpenWordSession(ticket),true);
 assert.equal(editor.element('layout-format').disabled,false);
 assert.equal(editor.element('layout-mode').disabled,false);
 assert.equal(editor.element('layout-chapter').disabled,true);
 assert.equal(editor.element('layout-section').disabled,true);
 editor.element('layout-format').value='(#C1.#E1)';
 c.mf.value='x+1';c.changed();
 assert.equal(await c.window.nativeCommitWordSession(),true);
 assert.equal(submitted.layout.numberFormat,'(#C1.#E1)');
 assert.equal(submitted.layout.chapter,3);
 assert.equal(submitted.layout.equation,11);
});

test('Word default changes refresh a clean insertion by identity and preserve a custom format draft',async()=>{
 for(const custom of [false,true]){
  const editor=createEditor(),c=editor.context;let format='(#E1)';
  editor.setNativeBehavior(async(action)=>{
   if(action==='wordSessionRead')return {...insertionDocument,documentNumberFormat:'(#E1)'};
   if(action==='wordWorkspaceStatus')return {connected:true,revision:1,active:{identity:documentIdentity,name:'A.docx'},documents:[{identity:documentIdentity,name:'A.docx',readOnly:false,numberFormat:format},{identity:'different:doc',name:'B.docx',readOnly:false,numberFormat:'[#E1]'}],retiredIdentities:[]};
   return {};
  });
  assert.equal(await c.window.nativeOpenWordSession(ticket),true);
  editor.element('layout-format').value=custom?'(#EI)':'(#E1)';format='(#C1.#E1)';
  await c.window.nativeRefreshWordDocumentList();
  assert.equal(c.source.documentNumberFormat,format);
  assert.equal(editor.element('layout-format').value,custom?'(#EI)':format);
  assert.equal(c.source.documentIdentity,documentIdentity);assert.equal(c.wordTicket,ticket);
 }
});

test('changing an existing (1) to a chapter format creates missing counters; an ordinary content edit does not',async()=>{
 for(const chapterFormat of [false,true]){
  const editor=createEditor(),c=editor.context;
  editor.element('layout-mode').options=[{value:'numbered-right',textContent:'右侧编号'}];
  vm.runInContext(slice('function loadObjectLayout(', 'function wordLayout()'),c);
  const document=structuredClone(documentSnapshotFor(0));
  document.wordNumberingSupported=true;document.wordNumberingContextSupported=true;
  document.objects[0].layout={mode:'numbered-right',numberFormat:'(#E1)',chapter:null,section:null,equation:1};
  let submitted;
  editor.setNativeBehavior(async(action,payload)=>{
   if(action==='wordSessionRead')return document;
   if(action==='wordSessionSave'){submitted=payload;return {acknowledgement:false};}
   return {};
  });
  assert.equal(await c.window.nativeOpenWordSession(ticket),true);
  c.loadObjectLayout(c.selected);
  assert.equal(editor.element('layout-chapter').value,'1');assert.equal(editor.element('layout-section').value,'1');
  assert.equal(c.wordSessionChanged(),false,'displayed defaults alone must not dirty a clean equation');
  if(chapterFormat)editor.element('layout-format').value='(#C1.#E1)';else c.mf.value='x+2';
  assert.equal(await c.window.nativeCommitWordSession(),true,editor.messages.map(m=>m.text).join(' | '));
  if(chapterFormat)assert.deepEqual(JSON.parse(JSON.stringify(submitted.numbering.context)),{chapter:1,section:1,expectedChapter:0,expectedSection:0});
  else assert.equal(submitted.numbering,undefined,'ordinary content edits must not create chapter markers');
 }
});

test('Opening an equation whose layout is unknown shows the document default without requesting a Word numbering write',async()=>{
 for(const addNumber of [false,true]){
  const editor=createEditor(),c=editor.context;
  editor.element('layout-mode').options=[{value:'unknown',textContent:'未读取文档信息'}];
  vm.runInContext(slice('function loadObjectLayout(',"$('arrange').onclick"),c);
  const document=documentSnapshotFor(0);
  document.wordNumberingSupported=true;
  document.wordNumberingContextSupported=true;
  document.documentNumberFormat='(#C1.#E1)';
  document.objects[0].layout={mode:'unknown',numberText:null,chapter:null,section:null};
  let submitted;
  editor.setNativeBehavior(async(action,payload)=>{
   if(action==='wordSessionRead')return document;
   if(action==='wordSessionSave'){submitted=payload;return {acknowledgement:false};}
   return {};
  });
  assert.equal(await c.window.nativeOpenWordSession(ticket),true);
  c.loadObjectLayout(c.selected);
  assert.equal(editor.element('layout-mode').value,'unknown');
  assert.equal(editor.element('layout-format').value,'(#C1.#E1)');
  assert.equal(c.wordSessionChanged(),false);
  if(addNumber){
   c.window.nativeApplyNumberingFormat();
   assert.equal(c.wordSessionChanged(),true);
  }else c.mf.value='x+2';
  assert.equal(await c.window.nativeCommitWordSession(),true,editor.messages.map(m=>m.text).join(' | '));
  if(addNumber)assert.deepEqual(JSON.parse(JSON.stringify(submitted.numbering)),{
   format:'(#C1.#E1)',side:'right',context:{chapter:1,section:1,expectedChapter:0,expectedSection:0}
  });
  else assert.equal(submitted.numbering,undefined);
 }
});

test('Word renumbering reloads the same clean equation and preserves a dirty draft without detaching',async()=>{
 for(const dirty of [false,true]){
  const editor=createEditor(),c=editor.context;
  const document={...documentSnapshotFor(1),documentNumberingRevision:0};
  editor.setNativeBehavior(async(action)=>{
   if(action==='wordSessionRead')return document;
   if(action==='wordWorkspaceStatus')return {connected:true,revision:2,active:{identity:documentIdentity,name:'A.docx'},documents:[{identity:documentIdentity,name:'A.docx',readOnly:false,numberingRevision:1}],retiredIdentities:[]};
   if(action==='wordDocumentOpen')return {requestId:'c'.repeat(64),state:'queued'};
   if(action==='wordDocumentStatus')return {state:'delivered'};
   return {};
  });
  assert.equal(await c.window.nativeOpenWordSession(ticket),true);
  if(dirty)c.mf.value='draft+1';
  await c.window.nativeSyncWordWorkspace();
  const opens=editor.calls.filter(call=>call.action==='wordDocumentOpen');
  if(dirty){assert.equal(opens.length,0);assert.equal(c.wordTicket,ticket);assert.equal(c.mf.value,'draft+1');assert.equal(c.source.numberingRefreshNeeded,true);}
  else{assert.equal(opens.length,1);assert.deepEqual(JSON.parse(JSON.stringify(opens[0].payload.target)),{identity:documentIdentity,snapshot:documentSnapshot,index:1,nativeSha256:documentObjects[1].nativeSha256});assert.equal(c.mf.value,documentObjects[1].latex);}
 }
});

test('A combined formula and numbering save publishes the new thumbnail at confirmation and reads numbers without the edit ticket',async()=>{
 const editor=createEditor(),c=editor.context;
 const original={...documentSnapshotFor(1),wordNumberingSupported:true,documentNumberingRevision:3};
 original.objects.forEach((row,index)=>Object.assign(row,{image:'old-image-'+index,
  layout:{mode:'numbered-right',numberFormat:'(#E1)',numberText:`(${index+1})`,equation:index+1}}));
 const newHash='5'.repeat(64),newImage='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX4kAAAAASUVORK5CYII=',requestId='c'.repeat(64);
 const updated={...original,documentSnapshot:documentSnapshot+'-next',documentNumberingRevision:4,
  objects:original.objects.map((row,index)=>({...row,...index===1?{nativeSha256:newHash,latex:'x+7'}:{},image:null,
   layout:{...row.layout,numberFormat:'[#E1]',numberText:`[${index+1}]`}}))};
 const pending=deferred();let published=3,duringClose=null;
 editor.setNativeBehavior(async(action,payload)=>{
  if(action==='wordSessionRead')return payload.ticket===freshTicket?updated:original;
  if(action==='wordSessionSave'){
   assert.equal(payload.latex,'x+7');assert.equal(payload.numbering.format,'[#E1]');
   return {acknowledgement:true};
  }
  if(action==='wordSessionStatus')return {state:'committed',
   change:{documentIdentity,documentSnapshot,index:1,previousNativeSha256:original.objects[1].nativeSha256,nativeSha256:newHash,numberingChanged:true},
   thumbnail:{nativeSha256:newHash,image:newImage}};
  if(action==='state'&&payload.wordSessionEnded)duringClose=c.window.wordDocumentWorkspace.visibleSource(c.source);
  if(action==='wordWorkspaceStatus')return {connected:true,revision:published,active:{identity:documentIdentity,name:original.documentName},
   documents:[{identity:documentIdentity,name:original.documentName,readOnly:false,numberingRevision:published}],retiredIdentities:[]};
  if(action==='wordDocumentOpen')return {requestId};
  if(action==='wordDocumentStatus')return pending.promise;
  return {};
 });
 assert.equal(await c.window.nativeOpenWordSession(ticket),true);
 c.loadObjectLayout(c.selected);editor.element('layout-format').value='[#E1]';c.mf.value='x+7';
 assert.equal(await c.window.nativeCommitWordSession(),true,editor.messages.map(message=>message.text).join(' | '));
 assert.equal(c.wordTicket,null);
 assert.equal(duringClose.objects[1].nativeSha256,newHash);
 assert.equal(duringClose.objects[1].image,newImage);
 assert.equal(duringClose.objects[0].image,'old-image-0');
 assert.equal(duringClose.numberingRefreshNeeded,true);
 assert.equal(await c.window.nativeSyncWordWorkspace(),false,'wait for the post-save revision to be published');
 assert.equal(await c.window.nativeResumeWordDocument(true),true,'Dock can display the cached rows while waiting');
 assert.equal(editor.calls.filter(call=>call.action==='wordDocumentOpen').length,0);
 published=4;
 assert.equal(await c.window.nativeResumeWordDocument(true),true);
 assert.deepEqual(JSON.parse(JSON.stringify(editor.calls.find(call=>call.action==='wordDocumentOpen').payload)),{documentIdentity});
 assert.equal(await c.window.nativeOpenWordSession(freshTicket,requestId),true);
 const visible=c.window.wordDocumentWorkspace.visibleSource(c.source);
 assert.equal(visible.objects[1].layout.numberText,'[2]');
 assert.equal(visible.objects[0].layout.numberText,'[1]');
 assert.equal(visible.objects[1].image,newImage);
 assert.equal(visible.objects[0].image,'old-image-0');
 assert.deepEqual(editor.calls.filter(call=>call.action==='wordSessionRead').map(call=>call.payload.ticket),[ticket,freshTicket]);
 pending.resolve({state:'opened'});
});

test('A ticketless numbering readback leaves a new standalone draft and its cached rows intact',async()=>{
 for(const [timing,viaDock] of [['before delivery',false],['during native read',false],['before delivery',true],['during native read',true]]){
  const editor=createEditor(),c=editor.context,workspace=c.window.wordDocumentWorkspace;
  const initial={...documentSnapshotFor(1),documentNumberingRevision:3};
  const next={...documentSnapshotFor(1,{snapshot:documentSnapshot+'-next'}),documentNumberingRevision:4};
  const requestId='c'.repeat(64),status=deferred(),reading=deferred(),release=deferred();
  workspace.accepted(initial);
  editor.setNativeBehavior(async(action,payload)=>{
   if(action==='wordWorkspaceStatus')return {connected:true,revision:4,active:{identity:documentIdentity,name:initial.documentName},
    documents:[{identity:documentIdentity,name:initial.documentName,readOnly:false,numberingRevision:4}],retiredIdentities:[]};
   if(action==='wordDocumentOpen')return {requestId};
   if(action==='wordDocumentStatus')return status.promise;
   if(action==='wordSessionRead'){assert.equal(payload.ticket,freshTicket);reading.resolve();await release.promise;return next;}
   return {};
  });
  assert.equal(await (viaDock?c.window.nativeResumeWordDocument(true):c.window.nativeSyncWordWorkspace()),true,timing);
  const cached=workspace.visibleSource(null);
  if(timing==='before delivery')c.mf.value='standalone draft';
  else{
   const launch=c.window.nativeOpenWordSession(freshTicket,requestId);
   await reading.promise;c.mf.value='standalone draft';release.resolve();
   assert.equal(await launch,false,timing);
  }
  if(timing==='before delivery')assert.equal(await c.window.nativeOpenWordSession(freshTicket,requestId),false,timing);
  assert.equal(c.mf.value,'standalone draft',timing);
  assert.equal(c.wordTicket,null,timing);
  assert.strictEqual(workspace.visibleSource(null).objects,cached.objects,timing);
  assert.equal(workspace.visibleSource(null).documentSnapshot,initial.documentSnapshot,timing);
  assert.equal(workspace.pending,false,timing);
  assert.equal(editor.calls.filter(call=>call.action==='confirmWordSessionSwitch'||call.action==='draftClear').length,0,timing);
  assert.deepEqual(editor.calls.filter(call=>call.action==='wordSessionCancel').map(call=>call.payload.ticket),[freshTicket],timing);
  assert.deepEqual(editor.calls.filter(call=>call.action==='wordDocumentCancel').map(call=>call.payload.requestId),[requestId],timing);
  status.resolve({state:'opened'});
 }
});

test('End-to-end auto-refresh recovers after an earlier equation insertion expires the old ordinal, while explicit stale row clicks do not silently open another equation',async()=>{
 for(const mode of ['auto','explicit']){
  const editor=createEditor(),c=editor.context;
  const initialDoc={...documentSnapshotFor(1),documentNumberingRevision:1};
  const refreshedDoc={...documentSnapshotFor(2,{snapshot:'word-document-snapshot-N-plus-1',extraObject:true}),documentNumberingRevision:2};
  let seq=0,firstId=null,fallbackId=null;
  const fallbackStatus=deferred();
  let workspaceStatus={connected:true,revision:1,active:{identity:documentIdentity,name:'Word integration fixture'},documents:[{identity:documentIdentity,name:'Word integration fixture',readOnly:false,numberingRevision:1}],retiredIdentities:[]};
  editor.setNativeBehavior(async(action,payload)=>{
   if(action==='wordSessionRead')return payload.ticket===ticket?initialDoc:refreshedDoc;
   if(action==='wordWorkspaceStatus')return workspaceStatus;
   if(action==='wordDocumentOpen'){
    const id=(++seq).toString(16).padStart(64,'0');
    if(payload.documentIdentity)fallbackId=id;else firstId=id;
    return {requestId:id,state:'queued'};
   }
   if(action==='wordDocumentStatus'){
    if(payload.requestId===firstId)return {requestId:firstId,state:'failed',identity:documentIdentity,index:mode==='auto'?1:2};
    return fallbackStatus.promise;
   }
   return {};
  });
  assert.equal(await c.window.nativeOpenWordSession(ticket),true);
  workspaceStatus={...workspaceStatus,revision:2,documents:[{identity:documentIdentity,name:'Word integration fixture',readOnly:false,numberingRevision:2}]};
  if(mode==='auto'){
   await c.window.nativeSyncWordWorkspace();
   await new Promise(resolve=>setImmediate(resolve));
   const opens=editor.calls.filter(call=>call.action==='wordDocumentOpen');
   assert.equal(opens.length,2,'auto-refresh falls back to the verified same document');
   assert.deepEqual(JSON.parse(JSON.stringify(opens[1].payload)),{documentIdentity});
   assert.equal(await c.window.nativeOpenWordSession(freshTicket,fallbackId),true);
   fallbackStatus.resolve({requestId:fallbackId,state:'opened'});
   assert.equal(c.wordTicket,freshTicket);
   assert.equal(c.source.numberingRefreshNeeded,undefined);
   assert.equal(c.source.objects.length,4);
  }else{
   await c.window.nativeRefreshWordDocumentList();
   assert.equal(c.source.numberingRefreshNeeded,true);
   await c.window.nativeSelectObject(2);
   await new Promise(resolve=>setImmediate(resolve));
   const opens=editor.calls.filter(call=>call.action==='wordDocumentOpen');
   assert.equal(opens.length,1,'explicit row click must not fall back to opening a different equation');
   assert.equal(opens[0].payload.target.index,2);
   assert.equal(c.window.wordDocumentWorkspace.pending,false);
   // Editing after a clean detach turns the retained formula into a protected standalone draft.
   c.mf.value='user typed after detach';
   assert.equal(await c.window.nativeOpenWordSession(freshTicket),false);
   assert.equal(c.mf.value,'user typed after detach');
  }
 }
});

test('Opening a Word insertion session keeps the editor blank and retains the full document sidebar',async()=>{
 const editor=createEditor(),{context:c}=editor;
 assert.equal(await c.window.nativeOpenWordSession(ticket),true,editor.messages.map(item=>item.text).join(' | '));
 assert.equal(c.mf.value,'');assert.equal(c.selected,null);assert.strictEqual(c.source.insertion,true);
 assert.equal(c.source.activeIndex,null);assert.equal(c.source.activePath,activePath);assert.equal(c.source.hasDocumentContext,true);
 assert.deepEqual(c.source.insertionLayout,insertionLayout);
 assert.deepEqual(c.source.objects.map(object=>object.index),[0,1,2]);
 assert.deepEqual(editor.renderedLists.at(-1),[0,1,2],'rendering the insertion session must keep all existing formulas in the sidebar');
 assert.deepEqual(editor.layoutLoads[0],insertionLayout,'the insertion layout must initialize the layout controls');
 assert.deepEqual(editor.changedCalls,[false],'opening must update the editor without scheduling the edit debounce');
 assert.equal(editor.historyResets.length,1);assert.equal(editor.modeRenders.length,1);
 const state=editor.calls.filter(call=>call.action==='state').at(-1).payload;
 assert.equal(state.wordSessionIsInsertion,true);assert.equal(c.selected,null);assert.equal(Object.hasOwn(state,'objects'),false,'formula rows are published only through workbenchState');
 assert.deepEqual(editor.calls.filter(call=>['wordSessionInsert','wordSessionSave','wordSessionCancel'].includes(call.action)),[],'opening an insertion session must not write to Word');
});

test('Declining an existing sidebar formula during insertion preserves the draft and insertion session',async()=>{
 const editor=createEditor(),{context:c}=editor,draft='\\alpha+\\beta';
 await c.window.nativeOpenWordSession(ticket);c.mf.value=draft;editor.discardDraftOnSwitch(false);
 const source=c.source;
 assert.equal(await c.window.nativeSelectObject(1),false,'the user can decline discarding the insertion draft');
 assert.equal(c.mf.value,draft);assert.equal(c.selected,null);assert.strictEqual(c.source,source);assert.equal(c.wordTicket,ticket);
 assert.deepEqual(c.source.objects.map(object=>object.index),[0,1,2]);
 assert.equal(editor.calls.filter(call=>call.action==='wordDocumentOpen').length,0,'declining must not start a target open request');
 assert.deepEqual(editor.calls.filter(call=>['wordSessionInsert','wordSessionSave','wordSessionCancel'].includes(call.action)),[],'declining must not write or end the current insertion');
 assert.ok(editor.calls.some(call=>call.action==='confirmWordSessionSwitch'&&call.payload.browsing));
});

test('Approved selection of an existing row opens a fresh target-bound Word update session',async()=>{
 const editor=createEditor(),{context:c}=editor,draft='\\alpha+\\beta',requestId='c'.repeat(64),status=deferred(),statusStarted=deferred();
 editor.discardDraftOnSwitch(true);
 editor.setNativeBehavior(async(action,payload={})=>{
  if(action==='wordDocumentOpen')return {requestId};
  if(action==='wordDocumentStatus'){statusStarted.resolve(payload.requestId);return status.promise;}
  if(action==='wordSessionRead'&&payload.ticket===freshTicket)return documentSnapshotFor(1);
  return {};
 });
 await c.window.nativeOpenWordSession(ticket);c.mf.value=draft;
 assert.equal(await c.window.nativeSelectObject(1),true,'an approved row selection should request the actual Word formula');
 await statusStarted.promise;
 const openCall=editor.calls.find(call=>call.action==='wordDocumentOpen');
 assert.deepEqual(JSON.parse(JSON.stringify(openCall.payload.target)),{identity:documentIdentity,snapshot:documentSnapshot,index:1,nativeSha256:documentObjects[1].nativeSha256},'the request is bound to the selected document identity, snapshot, row and native bytes');
 assert.equal(Object.hasOwn(openCall.payload,'path'),false,'cached sidebar metadata must not supply an old file path');
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionCancel'&&call.payload.ticket===ticket).length,1,'the old insertion ticket ends before the target open');
 assert.ok(editor.calls.some(call=>call.action==='state'&&call.payload.wordSessionSwitching===true),'the insertion ticket ends in switch mode so the window stays available');
 assert.equal(c.wordTicket,null);assert.equal(c.source,null);assert.equal(c.mf.value,draft,'detaching preserves the draft until the new binding is accepted');
 assert.equal(await c.window.nativeOpenWordSession(freshTicket,requestId),true,editor.messages.map(item=>item.text).join(' | '));
 status.resolve({state:'pending'});
 assert.equal(c.wordTicket,freshTicket);assert.notEqual(c.wordTicket,ticket);assert.equal(c.source.insertion,undefined);assert.equal(c.source.activeIndex,1);assert.equal(c.selected.index,1);
 assert.equal(c.mf.value,documentObjects[1].latex,'the approved draft is discarded once the fresh Word formula is accepted');
 assert.match(c.$('title').textContent,/编辑 Word/);assert.match(c.$('subtitle').textContent,/更新公式/);
 const latestState=editor.calls.filter(call=>call.action==='state').at(-1).payload;
 assert.equal(latestState.wordSessionIsInsertion,false);assert.equal(c.selected.index,1);
 assert.deepEqual(editor.calls.filter(call=>call.action==='wordSessionInsert'||call.action==='wordSessionSave'),[],'switching alone must not insert the old draft or save the target formula');
});

test('A blank insertion can switch to an existing sidebar formula without a discard prompt',async()=>{
 const editor=createEditor(),{context:c}=editor,requestId='d'.repeat(64),status=deferred(),statusStarted=deferred();
 editor.setNativeBehavior(async(action,payload={})=>{
  if(action==='wordDocumentOpen')return {requestId};
  if(action==='wordDocumentStatus'){statusStarted.resolve(payload.requestId);return status.promise;}
  if(action==='wordSessionRead'&&payload.ticket===freshTicket)return documentSnapshotFor(1);
  return {};
 });
 await c.window.nativeOpenWordSession(ticket);
 assert.equal(await c.window.nativeSelectObject(1),true);
 await statusStarted.promise;
 assert.equal(editor.calls.filter(call=>call.action==='confirmWordSessionSwitch').length,0,'an empty insertion has no draft to discard');
 assert.deepEqual(JSON.parse(JSON.stringify(editor.calls.find(call=>call.action==='wordDocumentOpen').payload.target)),{identity:documentIdentity,snapshot:documentSnapshot,index:1,nativeSha256:documentObjects[1].nativeSha256});
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionCancel'&&call.payload.ticket===ticket).length,1);
 assert.equal(await c.window.nativeOpenWordSession(freshTicket,requestId),true);
 status.resolve({state:'pending'});
 assert.equal(c.wordTicket,freshTicket);assert.equal(c.source.insertion,undefined);assert.equal(c.selected.index,1);assert.equal(c.mf.value,documentObjects[1].latex);
});

test('A late cancelled document-open response cancels its request without clearing a newer binding',async()=>{
 const editor=createEditor(),{context:c}=editor,requestId='e'.repeat(64),started=deferred(),releaseOpen=deferred();
 editor.setNativeBehavior(async(action,payload={})=>{
  if(action==='wordDocumentOpen'){started.resolve();await releaseOpen.promise;return {requestId};}
  if(action==='wordSessionRead'&&payload.ticket===freshTicket)return documentSnapshotFor(2);
  return {};
 });
 await c.window.nativeOpenWordSession(ticket);
 const selecting=c.window.nativeSelectObject(1);await started.promise;
 assert.equal(c.window.wordDocumentWorkspace.pending,true,'the unresolved target open is tracked by the production workspace');
 assert.equal(await c.window.nativeOpenWordSession(freshTicket),true,'a newer Word activation can bind while the old request is unresolved');
 const binding=c.source,selection=c.selected,formula=c.mf.value;
 assert.equal(c.wordTicket,freshTicket);assert.equal(selection.index,2);
 releaseOpen.resolve();
 assert.equal(await selecting,false,'the late response cannot revive the cancelled selection request');
 assert.deepEqual(editor.calls.filter(call=>call.action==='wordDocumentCancel').map(call=>call.payload.requestId),[requestId]);
 assert.equal(c.wordTicket,freshTicket);assert.strictEqual(c.source,binding);assert.strictEqual(c.selected,selection);assert.equal(c.mf.value,formula);
});

test('Canceling a drafted insertion closes the session without inserting or saving',async()=>{
 const editor=createEditor(),{context:c}=editor;
 await c.window.nativeOpenWordSession(ticket);c.mf.value='x^2+1';
 assert.equal(await c.window.nativeCancelWordSession(),true);
 assert.equal(c.wordTicket,null);assert.equal(c.source,null);assert.equal(c.selected,null);assert.equal(c.mf.value,'');
 const actions=editor.calls.map(call=>call.action);
 assert.equal(actions.filter(action=>action==='wordSessionCancel').length,1);
 assert.equal(actions.filter(action=>action==='wordSessionInsert'||action==='wordSessionSave').length,0);
});

test('A Word insertion draft from an expired quit is never submitted by a late backup',async()=>{
 const editor=createEditor(),c=editor.context,backupStarted=deferred(),backup=deferred();
 await c.window.nativeOpenWordSession(ticket);c.mf.value='a+b';c.changed();
 c.window.nativeFlushDraft=()=>{backupStarted.resolve();return backup.promise;};
 const quit=c.window.nativePrepareToClose(1,6000);
 await backupStarted.promise;
 await editor.advance(6000);
 c.window.nativeInvalidateQuitPreparation(1);
 backup.resolve(true);
 assert.equal(await quit,false);
 assert.equal(editor.calls.some(({action})=>['wordSessionInsert','wordSessionSave','confirmWordSessionSwitch'].includes(action)),false);
 assert.equal(c.wordTicket,ticket);assert.equal(c.mf.value,'a+b');assert.equal(c.busy,false);
});

test('Insertion submits the formula and layout, waits for Word acknowledgement, then clears the session',async()=>{
 const editor=createEditor(),{context:c}=editor,insertStarted=deferred(),releaseInsert=deferred(),statusStarted=deferred(),releaseStatus=deferred();
 const draft='\\frac{m}{n}+1';let insertedPayload,statusCalls=0;
 editor.setNativeBehavior(async(action,payload)=>{
  if(action==='wordSessionInsert'){insertedPayload=payload;insertStarted.resolve();await releaseInsert.promise;return {acknowledgement:true};}
  if(action==='wordSessionStatus'){statusCalls++;statusStarted.resolve();await releaseStatus.promise;return {state:'committed'};}
  return {};
 });
 await c.window.nativeOpenWordSession(ticket);c.mf.value=draft;c.changed();
 vm.runInContext(sidebarSource,c);
 const workspace=c.window.wordDocumentWorkspace;
 const publisher=c.window.sidebarPublisher=c.window.createSidebarPublisher(workspace.revealBinding);
 for(const row of c.source.objects)row.image='data:image/png;base64,iVBORw0KGgo'+'x'.repeat(8192)+row.index;
 const initial=publisher.snapshot(c.source);
 assert.ok(initial.objects.every(row=>row.revealToken===null));
 const commit=c.window.nativeCommitWordSession();await insertStarted.promise;
 assert.equal(c.busy,true);assert.equal(c.wordTicket,ticket);assert.equal(c.mf.value,draft);
 assert.equal(await c.window.nativeCancelWordSession(),false,'cancellation must remain blocked until Word resolves an in-flight insertion');
 releaseInsert.resolve();await statusStarted.promise;
 assert.equal(c.wordTicket,ticket);assert.equal(c.mf.value,draft);assert.equal(c.wordSaveQueued,true,'an acknowledgement means the native Word operation is still pending');
 releaseStatus.resolve();assert.equal(await commit,true);
 assert.deepEqual(JSON.parse(JSON.stringify(insertedPayload)),{ticket,input:activePath,latex:draft,layout:insertionLayout,compactInline:true,typography:null});
 assert.equal(statusCalls,1);assert.equal(c.wordTicket,null);assert.equal(c.source,null);assert.equal(c.selected,null);assert.equal(c.mf.value,'');
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionSave').length,0);
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionInsert').length,1);

 const retained=c.window.wordDocumentWorkspace.visibleSource(c.source);
 assert.equal(retained.documentSnapshot,documentSnapshot,'a successful insert leaves the last read-only Word snapshot visible');
 const {delta,objects}=publisher.snapshot(retained);
 assert.equal(delta.generation,initial.delta.generation);
 assert.equal(delta.reset,undefined);
 assert.equal(delta.upserts.length,3);
 assert.equal(delta.numberFreshness,'stale');
 assert.ok(delta.upserts.every(row=>row.retainThumbnail===true&&!Object.hasOwn(row,'image')&&
  row.revealToken===workspace.revealBinding(retained,row.id)));
 assert.ok(Buffer.byteLength(JSON.stringify(delta))<1600);
 assert.ok(objects.every(row=>row.image===retained.objects[row.id].image));
 publisher.reset();
 assert.ok(publisher.snapshot(retained).delta.reset.every(row=>row.image&&!row.retainThumbnail));
 assert.equal(retained.objects.length,3,'the cached list stays at version N until Word sends a fresh document read');
 assert.equal(Object.hasOwn(retained,'path'),false);assert.equal(Object.hasOwn(retained,'activePath'),false);
 const refreshRequestId='c'.repeat(64),refreshStatus=deferred(),refreshStatusStarted=deferred(),updated=documentSnapshotFor(3,{snapshot:'word-document-snapshot-N-plus-1',extraObject:true});
 let published=false;
 editor.setNativeBehavior(async(action,payload={})=>{
  if(action==='wordWorkspaceStatus'&&published)return {connected:true,revision:1,active:{identity:documentIdentity,name:updated.documentName}};
  if(action==='wordDocumentOpen')return {requestId:refreshRequestId};
  if(action==='wordDocumentStatus'){refreshStatusStarted.resolve(payload.requestId);return refreshStatus.promise;}
  if(action==='wordSessionRead'&&payload.ticket===freshTicket)return updated;
  return {};
 });
 assert.equal(await c.window.nativeResumeWordDocument(true),true,'Dock activation should request a fresh Word document ticket');
 await refreshStatusStarted.promise;
 const refreshOpen=editor.calls.filter(call=>call.action==='wordDocumentOpen').at(-1);
 assert.deepEqual(JSON.parse(JSON.stringify(refreshOpen.payload)),{},'a Dock refresh reopens the document without reusing an old OLE path or ticket');
 assert.equal(c.wordTicket,null);assert.strictEqual(c.window.wordDocumentWorkspace.visibleSource(c.source),retained);
 assert.equal(c.window.wordDocumentWorkspace.visibleSource(c.source).documentSnapshot,documentSnapshot);
 published=true;
 assert.equal(await c.window.nativeOpenWordSession(freshTicket,refreshRequestId),true);
 refreshStatus.resolve({state:'pending'});
 assert.notEqual(c.wordTicket,ticket);assert.equal(c.wordTicket,freshTicket);
 assert.equal(c.source.documentSnapshot,'word-document-snapshot-N-plus-1');assert.equal(c.source.objects.length,4);assert.equal(c.selected.index,3);
 const reads=editor.calls.filter(call=>call.action==='wordSessionRead');
 assert.deepEqual(reads.map(call=>call.payload.ticket),[ticket,freshTicket],'the Dock refresh must consume the fresh ticket, never the insertion ticket');
 assert.deepEqual(editor.calls.filter(call=>call.action==='wordSessionInsert').map(call=>call.payload.ticket),[ticket]);
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionCancel'&&call.payload.ticket===ticket).length,0,'a completed insert is not cancelled through its spent ticket');
});

test('An accepted insertion stays locked and keeps its draft while Word acknowledgement takes longer than 20 seconds',async()=>{
 const editor=createEditor(),{context:c}=editor,draft='\\sum_{i=1}^{n} i',started=deferred();let cancelResult,close;
 editor.setNativeBehavior(async action=>{
  if(action==='wordSessionInsert')return {acknowledgement:true};
  if(action==='wordSessionStatus'){
   if(editor.now()<21000)return {state:'delivered'};
   cancelResult=await c.window.nativeCancelWordSession();close=c.window.nativePrepareToClose();started.resolve();return {state:'committed'};
  }
  return {};
 });
 await c.window.nativeOpenWordSession(ticket);c.mf.value=draft;c.changed();
 const commit=c.window.nativeCommitWordSession();await started.promise;
 assert.ok(editor.now()>20000,'the simulated Word delay must cross the former timeout');
 assert.equal(cancelResult,false,'cancel stays blocked after the host accepted the insertion');
 assert.equal(c.wordTicket,ticket);assert.equal(c.mf.value,draft);assert.equal(c.wordSaveQueued,true);
 assert.ok(editor.messages.some(item=>item.text.includes('仍在等待 Word 确认')),'the user receives a continuing waiting status');
 assert.equal(await commit,true);assert.equal(await close,true);
 assert.equal(c.wordTicket,null);assert.equal(c.source,null);assert.equal(c.mf.value,'');
});

test('A status RPC that never responds times out after 60 seconds and close detaches without a duplicate insertion',async()=>{
 const editor=createEditor(),{context:c}=editor,draft='\\frac{a}{b}+c',statusStarted=deferred(),never=deferred();
 editor.setNativeBehavior(async action=>{
  if(action==='wordSessionInsert')return {acknowledgement:true};
  if(action==='wordSessionStatus'){statusStarted.resolve();return never.promise;}
  return {};
 });
 await c.window.nativeOpenWordSession(ticket);c.mf.value=draft;c.changed();
 const commit=c.window.nativeCommitWordSession();await statusStarted.promise;
 const close=c.window.nativePrepareToClose();await editor.advance(60_001);
 assert.equal(await commit,false);assert.equal(await close,true);
 assert.equal(editor.now()>60_000,true,'the simulated acknowledgement wait passed its bound');
 assert.equal(c.wordTicket,null);assert.equal(c.mf.value,draft,'closing keeps the draft in the retained editor');
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionInsert').length,1,'the uncertain insertion was submitted once');
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionCancel'&&call.payload.ticket===ticket).length,0,'close must not cancel a delivered insertion');
 assert.ok(editor.messages.some(item=>item.text.includes('无法确认')),'the user is told to check Word');
});

test('Unconfirmed insertion stays locked until explicit detach; safe Cancel preserves its draft and permits a later session',async()=>{
 const editor=createEditor(),{context:c}=editor,draft='x^2+1',statusStarted=deferred(),never=deferred(),nextTicket='b'.repeat(64);
 editor.setNativeBehavior(async action=>{
  if(action==='wordSessionInsert')return {acknowledgement:true};
  if(action==='wordSessionStatus'){statusStarted.resolve();return never.promise;}
  return {};
 });
 await c.window.nativeOpenWordSession(ticket);c.mf.value=draft;c.changed();
 const commit=c.window.nativeCommitWordSession();await statusStarted.promise;await editor.advance(60_001);
 assert.equal(await commit,false);assert.equal(c.wordOutcomeUnknown,true);assert.equal(c.wordTicket,ticket);
 assert.equal(c.mf.value,draft);assert.equal(c.source.insertion,true);assert.equal(c.wordSaveQueued,false);
 assert.equal(await c.window.nativeOpenWordSession(ticket),false,'the same delivered ticket cannot be reopened while its outcome is unknown');
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionCancel'&&call.payload.ticket===ticket).length,0,'reopening the delivered ticket must not send a cancel');
 assert.equal(await c.window.nativeCommitWordSession(),false,'the same insertion cannot be submitted again');
 assert.equal(await c.window.nativeCancelWordSession(),true,'explicit detach is available after the bounded wait');
 assert.equal(c.mf.value,draft);assert.equal(c.wordTicket,null);assert.equal(c.source,null);
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionCancel'&&call.payload.ticket===ticket).length,0,'safe detach does not send a cancel for the delivered ticket');
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionInsert').length,1);
 editor.discardDraftOnSwitch();assert.equal(await c.window.nativeOpenWordSession(nextTicket),true,'a later Word session can start after the explicit ending');
 assert.equal(c.wordTicket,nextTicket);assert.equal(editor.calls.filter(call=>call.action==='wordSessionInsert').length,1);
});

test('Save confirmation uses immediate ACKs or short legacy polling without resubmission',async()=>{
 for(const waitForAck of [true,false]){
  const editor=createEditor(),c=editor.context,times=[];
  await c.window.nativeOpenWordSession(ticket);c.mf.value='x+2';
  editor.setNativeBehavior(async(action,payload)=>{
   if(action==='wordSessionInsert')return {acknowledgement:true};
   if(action==='wordSessionStatus'){
    times.push(editor.now());
    assert.equal(!!payload.waitForAck,waitForAck||times.length===1);
    return times.length===4?{state:'committed'}:{state:'delivered',waitForAck};
   }
   return {};
  });
  assert.equal(await c.window.nativeCommitWordSession(),true);
  assert.deepEqual(times,waitForAck?[0,0,0,0]:[0,25,75,175]);
  assert.equal(editor.calls.filter(call=>call.action==='wordSessionInsert').length,1);
 }
});

test('A request rejected before acceptance keeps the insertion draft retryable',async()=>{
 const editor=createEditor(),{context:c}=editor,draft='\\alpha+\\beta';let attempts=0;
 editor.setNativeBehavior(async action=>{
  if(action==='wordSessionInsert'){if(++attempts===1)throw Object.assign(Error('request rejected before acceptance'),{submissionState:'not-submitted'});return {acknowledgement:true};}
  if(action==='wordSessionStatus')return {state:'committed'};
  return {};
 });
 await c.window.nativeOpenWordSession(ticket);c.mf.value=draft;c.changed();
 assert.equal(await c.window.nativeCommitWordSession(),false);
 assert.equal(c.wordTicket,ticket);assert.equal(c.mf.value,draft);assert.equal(c.wordSaveQueued,false);assert.equal(c.window.wordSaveInFlight,false);
 assert.ok(editor.messages.some(item=>item.text==='request rejected before acceptance'));
 assert.equal(await c.window.nativeCommitWordSession(),true);
 assert.equal(attempts,2);assert.equal(c.wordTicket,null);assert.equal(c.mf.value,'');
 assert.deepEqual(editor.calls.filter(call=>call.action==='wordSessionInsert').map(call=>call.payload.ticket),[ticket,ticket]);
});

for(const submissionState of ['unknown',undefined])test(`Lost insertion reply (${submissionState??'worker exit'}) reconciles the original receipt without submitting again`,async()=>{
 const editor=createEditor(),c=editor.context;await c.window.nativeOpenWordSession(ticket);c.mf.value='x+lost_reply';
 let submissions=0,statuses=0;
 editor.setNativeBehavior(async action=>{
  if(action==='wordSessionInsert'){submissions++;throw Object.assign(Error('reply was lost'),{submissionState});}
  if(action==='wordSessionStatus'){statuses++;return {state:statuses===1?'delivered':'committed'};}
  return {};
 });
 assert.equal(await c.window.nativeCommitWordSession(),true);assert.equal(submissions,1);assert.equal(statuses,2);assert.equal(c.wordTicket,null);assert.equal(c.mf.value,'');
});

test('Lost submission and unavailable receipt keep the draft locked until explicit recovery',async()=>{
 const editor=createEditor(),c=editor.context,started=deferred();await c.window.nativeOpenWordSession(ticket);c.mf.value='keep_unknown';let submissions=0;
 editor.setNativeBehavior(async action=>{
  if(action==='wordSessionInsert'){submissions++;throw Object.assign(Error('connection lost'),{submissionState:'unknown'});}
  if(action==='wordSessionStatus'){started.resolve();return new Promise(()=>{});}
  return {};
 });
 const saving=c.window.nativeCommitWordSession();await started.promise;await editor.advance(60_001);
 assert.equal(await saving,false);assert.equal(c.wordOutcomeUnknown,true);assert.equal(c.mf.value,'keep_unknown');assert.equal(c.wordTicket,ticket);
 assert.equal(await c.window.nativeCommitWordSession(),false);assert.equal(submissions,1);
 assert.equal(await c.window.nativeCancelWordSession(),true);assert.equal(c.mf.value,'keep_unknown');
 assert.equal(editor.calls.some(call=>call.action==='wordSessionCancel'),false);
});

test('a confirmed Word save stays successful when local recovery cleanup fails',async()=>{
 const editor=createEditor(),c=editor.context;await c.window.nativeOpenWordSession(ticket);c.mf.value='confirmed';
 c.window.clearSavedDrafts=async()=>{throw Error('local cleanup unavailable');};
 editor.setNativeBehavior(async action=>action==='wordSessionInsert'?{acknowledgement:true}:action==='wordSessionStatus'?{state:'committed'}:{});
 assert.equal(await c.window.nativeCommitWordSession(),true);assert.equal(c.wordTicket,null);assert.equal(c.mf.value,'');
 assert.ok(editor.messages.some(item=>item.text.includes('已保存回 Word；本地草稿清理')));
});

test('Failed validation keeps the insertion draft and still permits cancellation',async()=>{
 const editor=createEditor(),{context:c}=editor,draft='\\int_0^1 x\\,dx';
 await c.window.nativeOpenWordSession(ticket);c.mf.value=draft;c.changed();editor.failNextValidation(new Error('validation rejected formula'));
 assert.equal(await c.window.nativeCommitWordSession(),false);
 assert.equal(c.wordTicket,ticket);assert.equal(c.mf.value,draft);assert.equal(c.selected,null);
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionInsert'||call.action==='wordSessionSave').length,0);
 assert.ok(editor.messages.some(item=>item.text==='validation rejected formula'));
 assert.equal(await c.window.nativeCancelWordSession(),true);assert.equal(c.wordTicket,null);assert.equal(c.mf.value,'');
});

test('A failed Word insertion acknowledgement retains the draft and still permits cancellation',async()=>{
 const editor=createEditor(),{context:c}=editor,draft='\\sqrt{x}+3';
 editor.setNativeBehavior(async action=>action==='wordSessionInsert'?{acknowledgement:true}:action==='wordSessionStatus'?{state:'failed'}:{});
 await c.window.nativeOpenWordSession(ticket);c.mf.value=draft;c.changed();
 assert.equal(await c.window.nativeCommitWordSession(),false);
 assert.equal(c.wordTicket,ticket);assert.equal(c.source.insertion,true);assert.equal(c.selected,null);assert.equal(c.mf.value,draft);
 assert.equal(c.wordSaveQueued,false);assert.equal(c.window.wordSaveInFlight,false);assert.equal(c.busy,false);
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionInsert').length,1);
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionSave').length,0);
 assert.ok(editor.messages.some(item=>item.text.includes('Word 未能完成保存')));
 assert.equal(await c.window.nativeCancelWordSession(),true);assert.equal(c.wordTicket,null);assert.equal(c.mf.value,'');
});

test('a newly delivered Word ticket survives stale workspace metadata before its own publication',async()=>{
 const editor=createEditor(),c=editor.context,owner={...documentSnapshotFor(0),documentIdentity:'word:new',documentName:'new.docx'};
 let status={connected:true,revision:2,active:null,retiredIdentities:['word:new']};
 editor.setNativeBehavior(async(action)=>{
  if(action==='wordSessionRead')return owner;
  if(action==='wordWorkspaceStatus')return status;
  return {};
 });
 assert.equal(await c.window.nativeOpenWordSession(ticket),true);const draft=c.mf.value;
 assert.equal(await c.window.nativeSyncWordWorkspace(),false);
 assert.equal(c.wordTicket,ticket);assert.strictEqual(c.source,owner);assert.equal(c.mf.value,draft);
 assert.equal(editor.calls.some(call=>call.action==='wordSessionCancel'),false);
 status={connected:true,revision:3,active:{identity:'word:new',name:'new.docx'},retiredIdentities:[]};
 assert.equal(await c.window.nativeSyncWordWorkspace(),false);assert.equal(c.wordTicket,ticket);
});

function automaticDeliveryEditor({legacy=false}={}){
 const editor=createEditor(),c=editor.context,documents=['A','B'].map(name=>({identity:'word:'+name,name:name+'.docx',readOnly:false}));
 let front=0,revision=1,activeRevision=1,sequence=0;
 let target;
 editor.setNativeBehavior(async(action,payload)=>{
  if(action==='wordWorkspaceStatus')return {connected:true,revision,...legacy?{}:{activeRevision},active:documents[front],documents,retiredIdentities:[]};
  if(action==='wordDocumentOpen'){
   const requestId=String(++sequence).padStart(64,'0');
   target=payload.documentIdentity;
   return {requestId,state:'queued'};
  }
  if(action==='wordDocumentStatus')return {requestId:payload.requestId,state:'opened'};
  if(action==='wordSessionRead')return {...documentSnapshotFor(target==='word:A'?0:1),documentIdentity:target};
  if(action==='editPreview')return {svg:payload.latex};
  return {};
 });
 return {...editor,open:ticket=>c.window.nativeOpenWordSession(ticket,String(sequence).padStart(64,'0')),
  publish(index){revision++;if(front!==index)activeRevision++;front=index;}};
}

for(const entry of ['follow','Dock'])for(const change of ['B','A → B → A','legacy A → B → A']){
 test(entry+' rejects a ticket superseded during first validation by '+change,{timeout:3000},async()=>{
  const e=automaticDeliveryEditor({legacy:change.startsWith('legacy')}),c=e.context,w=c.window.wordDocumentWorkspace;
  const started=deferred(),release=deferred(),validate=c.validate;
  c.validate=async()=>{started.resolve();await release.promise;};
  assert.equal(await (entry==='Dock'?c.window.nativeResumeWordDocument(true):c.window.nativeSyncWordWorkspace()),true);
  const opening=e.open(ticket);
  await started.promise;
  const during={ticket:c.wordTicket,source:c.source,latex:c.mf.value,pending:w.pending};
  e.publish(1);
  if(change==='B')await c.window.nativeRecheckWordAutoFollow();
  else e.publish(0); // No activation notification or poll during the round trip.
  release.resolve();
  assert.equal(await opening,false);
  assert.deepEqual(during,{ticket:null,source:null,latex:'',pending:true});
  assert.equal(w.pending,false);assert.equal(c.wordTicket,null);assert.equal(c.source,null);
  assert.equal(c.mf.value,'');assert.equal(w.visibleSource(null),null);
  assert.equal(e.calls.some(call=>call.action==='state'&&call.payload.wordTicket===ticket),false);
  assert.equal(e.calls.some(call=>call.action==='wordDocumentCancel'),false);
  assert.deepEqual(e.calls.filter(call=>call.action==='wordSessionCancel').map(call=>call.payload.ticket),[ticket]);
  c.validate=validate;
  assert.equal(await c.window.nativeSyncWordWorkspace(),true);
  assert.equal(await e.open(freshTicket),true);
  assert.equal(c.wordTicket,freshTicket);assert.equal(c.source.documentIdentity,change==='B'?'word:B':'word:A');
  assert.equal(w.pending,false);
 });
}

test('WebKit stages Word foreground previews and ink backdrops without changing the visible DOM',{
 skip:process.platform!=='darwin',timeout:45000
},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'equationlab-word-follow-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const input=join(dir,'preview.html'),output=join(dir,'result'),binary=join(dir,'webkit');
 await writeFile(input,`<!doctype html><figure hidden><img></figure><script>
 ${previewSwap}
 const image=document.querySelector('img'),paper=image.parentElement,result={};
 const swap=decodedPreviewSwap(image,value=>{paper.hidden=!value;});
 const svg=(color,width)=>'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="35"><rect width="25" height="30" fill="'+color+'"/></svg>');
 const read=()=>[paper.hidden,image.style.getPropertyValue('--word-preview-natural-width'),paper.dataset.inkMode,paper.style.getPropertyValue('--word-preview-paper')];
 globalThis.ready=(async()=>{
  await swap(svg('#fff',80));await image.decode();
  result.before=read();
  let mutations=0;
  const observer=new MutationObserver(changes=>{mutations+=changes.length;});
  observer.observe(paper,{subtree:true,attributes:true});
  await swap.prepare('data:image/png;base64,AAAA');
  const commit=await swap.prepare(svg('#000',120));
  result.edits=mutations+observer.takeRecords().length;observer.disconnect();
  result.staged=read();
  result.published=commit();result.after=read();
  await image.decode();result.width=image.naturalWidth;
 })();
 globalThis.readout=()=>result;
 </script>`);
 const run=promisify(execFile);
 await run('/usr/bin/swiftc',[fileURLToPath(new URL('fixtures/radical-webkit.swift',import.meta.url)),'-o',binary],{timeout:30000});
 await run(binary,[input,output,'--readout-only'],{timeout:10000});
 const result=JSON.parse(await readFile(output+'.json','utf8'));
 assert.deepEqual(result.before,[false,'80px','light','#25272a']);
 assert.equal(result.edits,0);assert.deepEqual(result.staged,result.before);
 assert.equal(result.published,true);assert.deepEqual(result.after,[false,'120px','dark','#fff']);
 assert.equal(result.width,120);
});

test('Automatic delivery waits for preview decoding and ignores a late A status after an observed switch',{timeout:3000},async()=>{
 for(const timing of ['decode','last check','disconnected','success']){
  const e=automaticDeliveryEditor(),c=e.context,w=c.window.wordDocumentWorkspace;
  const decoding=deferred(),decoded=deferred(),checking=deferred(),checked=deferred();
  Object.assign(c,{validationRunning:null,formulaKey:()=>c.mf.value,status(){}});
  vm.runInContext(slice('async function validate(','function changed('),c);
  const swapFactory=vm.runInContext('('+previewSwap+')',c);
  const paper=e.element('desktop-font-preview'),image=e.element('desktop-font-preview-image'),events=[];
  Object.assign(paper,{dataset:{inkMode:'light',darkInk:'false'},style:{setProperty:(_,v)=>events.push(v)}});
  Object.assign(image,{src:'prior-preview',parentElement:paper,style:{setProperty:(_,v)=>events.push(v)},removeAttribute(){this.src='';}});
  const swap=swapFactory(image,visible=>{paper.hidden=!visible;events.push(visible);},()=>({
   naturalWidth:123,naturalHeight:45,decode(){decoding.resolve(this.src);return decoded.promise;}
  }));
  c.window.desktopPrepareFontPreview=swap.prepare;
  const unchanged=()=>{
   assert.equal(image.src,'prior-preview');assert.equal(paper.hidden,false);
   assert.equal(paper.dataset.inkMode,'light');assert.deepEqual(events,[]);
  };
  if(timing==='decode'){
   c.validationPending=true;
   c.timer=c.setTimeout(()=>assert.fail('old debounce ran during first-frame decoding'),5000);
  }
  assert.equal(await w.syncCurrent(),true);
  const opening=e.open(ticket);
  assert.equal(await decoding.promise,documentObjects[0].latex);
  unchanged();
  assert.equal(c.wordTicket,null);assert.equal(c.source,null);assert.equal(w.pending,true);
  if(timing==='decode'){await e.advance(5000);e.publish(1);e.publish(0);}
  if(timing==='disconnected'){
   const original=c.native;
   c.native=async(action,payload)=>{
    if(action==='wordWorkspaceStatus')throw Error('host disconnected');
    return original(action,payload);
   };
  }
  if(timing==='last check'){
   const original=c.native;
   c.native=async(action,payload)=>{
    const result=await original(action,payload);
    if(action==='wordWorkspaceStatus'){checking.resolve();await checked.promise;}
    return result;
   };
  }
  decoded.resolve();
  if(timing==='last check'){
   await checking.promise;
   unchanged();
   e.publish(1);
   await c.window.nativeRecheckWordAutoFollow();
   checked.resolve();
  }
  assert.equal(await opening,timing==='success',timing);
  assert.equal(c.wordTicket,timing==='success'?ticket:null);
  assert.equal(w.pending,false);
  assert.equal(e.calls.filter(call=>call.action==='editPreview').length,1);
  assert.equal(c.validationPending,false);
  if(timing==='success'){
   assert.equal(c.valid,true);assert.equal(image.src,documentObjects[0].latex);
   assert.equal(paper.dataset.inkMode,'dark');assert.deepEqual(events,['123px','#fff',true]);
  }else unchanged();
 }
});

test('A validation exception releases only the incoming automatic ticket and allows the next follow',async()=>{
 const e=automaticDeliveryEditor(),c=e.context,w=c.window.wordDocumentWorkspace;
 assert.equal(await w.syncCurrent(),true);
 e.failNextValidation();
 assert.equal(await e.open(ticket),false);
 assert.equal(w.pending,false);assert.equal(c.wordTicket,null);assert.equal(c.source,null);
 assert.deepEqual(e.calls.filter(call=>call.action==='wordSessionCancel').map(call=>call.payload.ticket),[ticket]);
 e.publish(1);
 assert.equal(await w.syncCurrent(),true);
 assert.equal(await e.open(freshTicket),true);
 assert.equal(c.source.documentIdentity,'word:B');
});

test('First validation allows background updates and an explicit picker choice despite foreground switches',async()=>{
 for(const manual of [false,true]){
  const e=automaticDeliveryEditor(),c=e.context,w=c.window.wordDocumentWorkspace,started=deferred(),release=deferred();
  c.validate=async()=>{started.resolve();await release.promise;};
  assert.equal(await (manual?w.chooseDocument('word:B'):w.syncCurrent()),true);
  const opening=e.open(ticket);await started.promise;
  if(manual)e.publish(1);
  e.publish(0);
  await c.window.nativeRecheckWordAutoFollow();release.resolve();
  assert.equal(await opening,true);
  assert.equal(c.source.documentIdentity,manual?'word:B':'word:A');
  assert.equal(c.wordTicket,ticket);assert.equal(w.pending,false);
  assert.equal(e.calls.some(call=>call.action==='wordSessionCancel'),false);
 }
});

test('Clean A to B document following keeps old content until a new Word ticket is validated',async()=>{
 const editor=createEditor(),c=editor.context,requestId='f'.repeat(64),a={...documentSnapshotFor(0),documentIdentity:'word:A',documentName:'A.docx'},b={...documentSnapshotFor(0),documentIdentity:'word:B',documentName:'B.docx'},pending=deferred();
 let published=a;
 editor.setNativeBehavior(async(action,payload={})=>{
  if(action==='wordSessionRead')return payload.ticket===freshTicket?b:a;
  if(action==='wordWorkspaceStatus')return {connected:true,revision:2,active:{identity:published.documentIdentity,name:published.documentName}};
  if(action==='wordDocumentOpen')return {requestId};
  if(action==='wordDocumentStatus')return pending.promise;
  return {};
 });
 assert.equal(await c.window.nativeOpenWordSession(ticket),true);const baseline=c.mf.value;
 await c.window.nativeSyncWordWorkspace();published=b;
 assert.equal(await c.window.nativeSyncWordWorkspace(),true);
 assert.equal(c.wordTicket,null);assert.equal(c.mf.value,baseline,'the real detach must retain formula contents while the fresh request is pending');
 assert.equal(editor.calls.filter(call=>call.action==='confirmWordSessionSwitch').length,0);
 assert.equal(await c.window.nativeOpenWordSession(freshTicket,requestId),true);
 assert.equal(c.wordTicket,freshTicket);assert.equal(c.source.documentIdentity,'word:B');assert.equal(c.mf.value,b.objects[0].latex);
 assert.equal(editor.calls.some(call=>['wordSessionSave','wordSessionInsert'].includes(call.action)),false);
 pending.resolve({state:'opened'});
});

test('Manual refresh recaptures the same clean Word document while automatic sync remains a no-op',async()=>{
 const editor=createEditor(),c=editor.context,requestId='9'.repeat(64),statusStarted=deferred(),pending=deferred(),original=documentSnapshotFor(0),updated=documentSnapshotFor(1,{snapshot:'word-document-snapshot-N-plus-1'});
 editor.setNativeBehavior(async(action,payload={})=>{
  if(action==='wordSessionRead')return payload.ticket===freshTicket?updated:original;
  if(action==='wordWorkspaceStatus')return {connected:true,revision:21,active:{identity:documentIdentity,name:'Word integration fixture'}};
  if(action==='wordDocumentOpen')return {requestId};
  if(action==='wordDocumentStatus'){statusStarted.resolve(payload.requestId);return pending.promise;}
  return {};
 });
 assert.equal(await c.window.nativeOpenWordSession(ticket),true);
 assert.equal(await c.window.nativeSyncWordWorkspace(),false,'the automatic same-identity poll must not reopen Word');
 assert.equal(editor.calls.filter(call=>call.action==='wordDocumentOpen').length,0);
 assert.equal(await c.window.nativeRefreshWordWorkspace(),true,'the explicit refresh requests a fresh capture');
 await statusStarted.promise;
 assert.equal(c.wordTicket,null);assert.equal(c.source,null);
 assert.deepEqual(JSON.parse(JSON.stringify(editor.calls.filter(call=>call.action==='wordDocumentOpen').at(-1).payload)),{documentIdentity});
 assert.equal(editor.calls.filter(call=>call.action==='confirmWordSessionSwitch').length,0,'a clean manual refresh needs no confirmation');
 assert.equal(await c.window.nativeOpenWordSession(freshTicket,requestId),true);
 assert.equal(c.wordTicket,freshTicket);assert.equal(c.source.documentSnapshot,updated.documentSnapshot);
 assert.equal(c.source.activeIndex,1);assert.equal(c.mf.value,updated.objects[1].latex);
 assert.equal(editor.calls.filter(call=>call.action==='wordSessionCancel'&&call.payload.ticket===ticket).length,1);
 pending.resolve({state:'opened'});
});

test('P1-5: commitWordSession blocks structure-dependent writes when local draft backup fails while preserving user input',async()=>{
 const editor=createEditor({recoverDrafts:true}),c=editor.context;
 const doc=structuredClone(documentSnapshotFor(0));
 editor.setNativeBehavior(async(action,payload)=>{
  if(action==='wordSessionRead')return doc;
  if(action==='draftStatus')return {available:false};
  if(action==='draftSave')throw Error('disk full');
  if(action==='wordSessionSave')return {acknowledgement:false};
  return {};
 });
 await c.window.draftRecovery.initialize();
 assert.equal(await c.window.nativeOpenWordSession(ticket),true);
 c.mode='characters';
 c.mf.value='x+1';
 c.wordSessionChanged=()=>true;
 const committed=await c.window.nativeCommitWordSession();
 assert.equal(committed,false,'structure-dependent commit must abort when backup fails');
 assert.equal(editor.calls.some(call=>call.action==='wordSessionSave'),false,'must not write back to Word when backup fails');
 assert.equal(c.wordTicket,ticket,'session stays open');
 assert.equal(c.mf.value,'x+1','user input is preserved');
 assert.ok(editor.messages.some(m=>m.isError&&/备份失败/.test(m.text)));
});
