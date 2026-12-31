import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

const [workspaceCode,liveCode]=await Promise.all(['word-document-workspace','word-live-update'].map(
 name=>readFile(new URL('../desktop/'+name+'.js',import.meta.url),'utf8')));
const hash=n=>n.toString(16).padStart(64,'0');
const identity='word:21:2',requestId=hash(81),ticket=hash(92);
const target={index:0,snapshot:3,identity,nativeSha256:hash(5)};
function document(){
 return {wordTicket:ticket,documentIdentity:identity,documentSnapshot:3,hasDocumentContext:true,
  activeIndex:0,path:'/private/owner',acknowledgement:true,documentNumberingRevision:1,
  objects:[{index:0,nativeSha256:hash(5),editorBaseline:'x',latex:'x',editorNumberFormatBaseline:'',
   editorCounterBaseline:{chapter:'',section:''},mainDocument:true}]};
}
function setup(){
 const context=vm.createContext({window:{},setTimeout,clearTimeout,queueMicrotask});
 vm.runInContext(workspaceCode,context);
 const calls=[],doc=document();
 let reply={...document(),documentSnapshot:4},state='opened';
 const api={state:()=>({source:doc,draftChanged:true}),changed(){},message(){},now:()=>0,pause:()=>new Promise(()=>{}),
  native:async(action,payload)=>{
   calls.push({action,payload});
   if(action==='wordDocumentOpen')return {requestId,state:'queued'};
   if(action==='wordDocumentStatus')return {requestId,state};
   if(action==='wordSessionRead')return reply;
   return {};
  }};
 const ws=context.window.createWordDocumentWorkspace(api);
 ws.accepted(doc);
 return {ws,context,calls,reply,doc,fail(){state='failed';}};
}
test('Background delivery rejects missing ACK support, wrong identity, stale Native, insert and PowerPoint without binding',async()=>{
 for(const variant of ['acknowledgement','identity','hash','insertion','powerpoint','ticket','index']){
  const {ws,calls,reply}=setup();
  if(variant==='acknowledgement')delete reply.acknowledgement;
  if(variant==='identity')reply.documentIdentity='other:doc';
  if(variant==='hash')reply.objects[0].nativeSha256=hash(7);
  if(variant==='insertion')reply.insertion=true;
  if(variant==='powerpoint')reply.host='powerpoint';
  if(variant==='ticket')reply.wordTicket=hash(93);
  if(variant==='index')reply.activeIndex=8;
  const opened=ws.reopenForUpdate(target);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(await ws.receiveUpdateTicket(ticket,requestId),false,variant);
  assert.equal(await opened,null,variant);
  assert.equal(ws.pending,false);
  assert.ok(!calls.some(c=>c.action==='state'));
  assert.ok(calls.some(c=>c.action==='wordSessionCancel'&&c.payload.ticket===ticket));
 }
});
test('An unrelated request cannot replace the pending open or resurrect a cancelled one',async()=>{
 const {ws,calls,reply}=setup();
 assert.equal(await ws.reopenForUpdate({...target,nativeSha256:hash(7)}),null);
 assert.equal(calls.length,0);
 const opened=ws.reopenForUpdate(target);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(await ws.receiveUpdateTicket(hash(80),hash(82)),false);
 assert.equal(ws.resumingEdit,true);
 assert.equal(await ws.receiveUpdateTicket(ticket,requestId),true);
 assert.equal(await opened,reply);
 assert.deepEqual(calls.filter(c=>c.action==='state').map(c=>[c.payload.keepEditing,c.payload.wordTicket]),[[true,ticket]]);
 const next=ws.reopenForUpdate(target);
 await new Promise(resolve=>setImmediate(resolve));
 await ws.cancelPending();
 assert.equal(await next,null);
 assert.equal(await ws.receiveUpdateTicket(hash(90),requestId),false);
 assert.equal(calls.filter(c=>c.action==='state').length,1);
});
test('Host rejection resolves the pending continuation without issuing another request',async()=>{
 const {ws,calls,fail}=setup();fail();
 assert.equal(await ws.reopenForUpdate(target),null);
 assert.equal(ws.pending,false);
 assert.equal(calls.filter(c=>c.action==='wordDocumentOpen').length,1);
});
function editor(){
 const {context:c,ws,doc}=setup();
 Object.assign(c,{source:doc,selected:doc.objects[0],wordTicket:ticket,mf:{value:'y'},mode:'rebuild',
  busy:false,wordOutcomeUnknown:false,wordNavigating:false,wordSaveQueued:false,wordCommitRunning:null,valid:true,
  wordSourceUnavailable:()=>false,wordSessionChanged:()=>c.mf.value!==c.selected.editorBaseline,
  ensureValid:async()=>{},changedWordCounterContext:()=>null,controls(){},message(){},editorDraftKey:()=>c.mf.value,
  sourceEditMode:()=>c.mode,rulerPatch:()=>({}),syncSidebar:async()=>{},$:()=>({value:'',querySelectorAll:()=>[]})});
 Object.assign(c.window,{wordDocumentWorkspace:ws,editorIsComposing:()=>false,nativeFlushDraft:async()=>({ok:true})});
 vm.runInContext(liveCode,c);
 return c;
}
test('Draft failure before submission stops the live save and retains the editable ticket',async()=>{
 const c=editor();let sent=0;
 c.window.nativeFlushDraft=async()=>({ok:false,status:'failed'});
 c.native=async()=>{sent++;};
 assert.equal(await c.window.nativeUpdateWordKeepingEditor(),false);
 assert.equal(sent,0);assert.equal(c.wordTicket,ticket);
 assert.equal(c.window.wordLive.state().wordSyncState,'paused');
 assert.equal(c.mf.value,'y');
});
test('A lost submission reply can only be recovered by the original confirmed receipt',async()=>{
 const c=editor();let sends=0,reads=0;
 c.native=async action=>{assert.equal(action,'wordSessionSave');sends++;throw Error('connection interrupted');};
 c.waitForWordSave=async recover=>{
  assert.equal(recover,true);assert.equal(c.wordTicket,ticket);reads++;
  return {state:'committed',change:{documentIdentity:identity,documentSnapshot:3,index:0,numberingChanged:false,
   nativeSha256:hash(7),previousNativeSha256:hash(5)},saveResult:{savedNativeBase64:'eQ==',savedNativeSha256:hash(7),
   beforeNativeBase64:'eA==',beforeNativeSha256:hash(5),undoId:hash(10)}};
 };
 c.formulaKey=()=>c.mf.value;
 assert.equal(await c.window.nativeUpdateWordKeepingEditor(),true);
 assert.equal(sends,1);assert.equal(reads,1);
 assert.equal(c.wordTicket,null);assert.equal(c.selected.nativeSha256,hash(7));
 assert.equal(c.window.wordLive.state().canUndoWordUpdate,true);
 c.source.documentNumberingRevision++;
 c.window.wordDocumentWorkspace.visibleSource(c.source).documentNumberingRevision++;
 assert.equal(c.window.wordLive.state().canUndoWordUpdate,false);
});
