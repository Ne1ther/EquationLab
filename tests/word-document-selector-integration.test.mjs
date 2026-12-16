import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {createWordDocumentRequests} from '../src/word-document-requests.mjs';
const code=await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8');
test('Foreground recheck cancels only unclaimed auto-follow requests on the real Word queue',async()=>{
 for(const scenario of ['queued','dock','claimed-during-check','claimed-at-cancel','picker']){
  const service=createWordDocumentRequests(),hostId='a'.repeat(64);
  const documents=['A','B'].map(name=>({identity:'word:'+name,name:name+'.docx',readOnly:false}));
  const publish=({identity,name})=>service.handle('native-document-workspace',{hostId,active:{identity,name},documents,retiredIdentities:[]});
  await service.take({hostId,waitMs:0});publish(documents[0]);
  const context=vm.createContext({window:{}});vm.runInContext(code,context);
  let requestId,claimOnRead=false;
  const cancelled=[];
  const workspace=context.window.createWordDocumentWorkspace({
   state:()=>({source:null,wordTicket:null,draftChanged:false}),changed(){},message(){},now:Date.now,pause:()=>new Promise(()=>{}),
   native:async(action,payload)=>{
    if(action==='wordWorkspaceStatus'){
     if(claimOnRead){claimOnRead=false;await service.take({hostId,waitMs:0});}
     return service.handle('native-document-workspace-status',{});
    }
    if(action==='wordDocumentOpen'){const r=service.request(payload);requestId=r.requestId;return r;}
    if(action==='wordDocumentStatus')return service.status(payload);
    if(action==='wordDocumentCancel'){
     cancelled.push({...payload});
     if(scenario==='claimed-at-cancel')await service.take({hostId,waitMs:0});
     return service.cancel(payload);
    }
    throw Error(action);
   }
  });
  assert.equal(await (scenario==='picker'?workspace.chooseDocument('word:A'):scenario==='dock'?workspace.resume():workspace.syncCurrent()),true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(service.status({requestId}).state,'queued');
  publish(documents[1]);
  claimOnRead=scenario==='claimed-during-check';
  const withdrawn=scenario==='queued'||scenario==='dock';
  assert.equal(await workspace.recheckAutoFollow(),withdrawn,scenario);
  assert.deepEqual(cancelled,withdrawn||scenario==='claimed-at-cancel'?[{requestId,onlyQueued:true}]:[],scenario);
  assert.equal(workspace.pending,!withdrawn);
  assert.equal(service.status({requestId}).state,withdrawn?'cancelled':scenario==='picker'?'queued':'delivered');
  if(withdrawn){
   assert.equal((await service.take({hostId,waitMs:0})).state,'empty');
   await assert.rejects(workspace.prepareIncoming({},requestId),/已经结束/);
   assert.equal(await workspace.syncCurrent(),true);
   assert.equal((await service.take({hostId,waitMs:0})).documentIdentity,'word:B');
  }else{
   if(scenario==='picker')assert.equal((await service.take({hostId,waitMs:0})).documentIdentity,'word:A');
   else publish(documents[0]); // Returning to A cannot revive a superseded claim.
   assert.equal(service.finish({hostId,requestId,state:'opened'}).state,'opened');
   const incoming={hasDocumentContext:true,documentIdentity:'word:A',documentSnapshot:2,objects:[],activeIndex:0};
   assert.equal(await workspace.prepareIncoming(incoming,requestId),scenario==='picker'?false:null,scenario);
   assert.equal(workspace.pending,false);
   assert.equal(service.status({requestId}).state,'opened','rejecting a late ticket must not cancel the claimed request');
   if(scenario!=='picker'){
    const obsoleteId=requestId;
    assert.equal(await workspace.syncCurrent(),true);
    const replacement=await service.take({hostId,waitMs:0});
    assert.notEqual(replacement.requestId,obsoleteId);
    assert.equal(replacement.documentIdentity,'word:A');
    assert.equal(await workspace.prepareIncoming(incoming,replacement.requestId),false);
   }
  }
 }
});

test('Claimed automatic requests detect unobserved A → B → A but tolerate background catalog changes',async()=>{
 for(const dock of [false,true])for(const switched of [true,false]){
  const service=createWordDocumentRequests(),hostId='b'.repeat(64);
  const a={identity:'word:A',name:'A.docx'},b={identity:'word:B',name:'B.docx'};
  const publish=(active,items=[a,b])=>service.handle('native-document-workspace',{
   hostId,active,documents:items.map(doc=>({...doc,readOnly:false}))
  });
  await service.take({hostId,waitMs:0});publish(a);
  const context=vm.createContext({window:{}});vm.runInContext(code,context);
  const workspace=context.window.createWordDocumentWorkspace({
   state:()=>({source:null,wordTicket:null,draftChanged:false}),changed(){},message(){},now:Date.now,pause:()=>new Promise(()=>{}),
   native:async(action,payload)=>{
    if(action==='wordWorkspaceStatus')return service.handle('native-document-workspace-status',{});
    if(action==='wordDocumentOpen')return service.request(payload);
    if(action==='wordDocumentStatus')return service.status(payload);
    throw Error(action);
   }
  });
  assert.equal(await (dock?workspace.resume():workspace.syncCurrent()),true);
  await new Promise(resolve=>setImmediate(resolve));
  const {requestId,documentIdentity}=await service.take({hostId,waitMs:0});
  assert.equal(documentIdentity,a.identity);
  // No frontend recheck between these publications.
  if(switched)publish(b);else publish(a,[a]);
  assert.equal(publish(a).revision,3);
  service.finish({hostId,requestId,state:'opened'});
  const incoming={hasDocumentContext:true,documentIdentity,documentSnapshot:2,objects:[],activeIndex:0};
  assert.equal(await workspace.prepareIncoming(incoming,requestId),switched?null:false,dock?'Dock':'follow');
  if(!switched)workspace.accepted(incoming);
  assert.equal(workspace.pending,false);
  assert.equal(service.status({requestId}).state,'opened');
  if(switched){
   assert.equal(await workspace.syncCurrent(),true);
   const replacement=await service.take({hostId,waitMs:0});
   assert.equal(replacement.documentIdentity,a.identity);
   assert.notEqual(replacement.requestId,requestId);
  }
 }
});

test('The editor accepts an empty selected document using the real service receipt fields',async()=>{
 const service=createWordDocumentRequests(),hostId='a'.repeat(64),documents=[{identity:'word:A',name:'A.docx',readOnly:false},{identity:'word:B',name:'Empty.docx',readOnly:false}];
 await service.take({hostId,waitMs:0});service.handle('native-document-workspace',{hostId,active:{identity:'word:A',name:'A.docx'},documents,retiredIdentities:[]});
 const context=vm.createContext({window:{}});vm.runInContext(code,context);let resume,emptyCalls=0;const messages=[];
 const state={source:null,wordTicket:null,busy:false,outcomeUnknown:false,draftChanged:false};
 const workspace=context.window.createWordDocumentWorkspace({state:()=>state,changed(){},empty(){emptyCalls++;},message:text=>messages.push(text),now:Date.now,pause:()=>new Promise(resolve=>{resume=resolve;}),detach:async()=>true,native:async(action,body={})=>{
  if(action==='wordWorkspaceStatus')return service.handle('native-document-workspace-status',{});
  if(action==='wordDocumentOpen')return service.request(body);
  if(action==='wordDocumentStatus')return service.status(body);
  if(action==='wordDocumentCancel')return service.cancel(body);
  throw Error('Unexpected action '+action);
 }});
 assert.equal(await workspace.chooseDocument('word:B'),true);await new Promise(resolve=>setImmediate(resolve));
 const claim=await service.take({hostId,waitMs:0});assert.equal(claim.documentIdentity,'word:B');
 service.handle('native-document-workspace',{hostId,active:{identity:'word:B',name:'Empty.docx'},documents,retiredIdentities:[]});
 service.finish({hostId,requestId:claim.requestId,state:'empty'});assert.equal(service.status({requestId:claim.requestId}).documentIdentity,'word:B');
 assert.equal(typeof resume,'function');resume();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(workspace.pending,false);assert.equal(workspace.documentIdentity,'word:B');assert.equal(workspace.documentName,'Empty.docx');assert.equal(emptyCalls,1);assert.equal(messages.some(text=>text.includes('文档已变化')),false);
});

test('Cancel A → file copy B → choose A starts a new identity-bound Word capture',async()=>{
 const service=createWordDocumentRequests(),hostId='d'.repeat(64);
 const documents=[{identity:'word:A',name:'A.docx',readOnly:false}];
 await service.take({hostId,waitMs:0});
 service.handle('native-document-workspace',{hostId,active:{identity:'word:A',name:'A.docx'},documents,retiredIdentities:[]});
 const context=vm.createContext({window:{}});vm.runInContext(code,context);
 const live={documentIdentity:'word:A',documentName:'A.docx',hasDocumentContext:true,documentSnapshot:6,activeIndex:0,objects:[{index:0,nativeSha256:'c'.repeat(64)}]};
 const state={source:live,wordTicket:'a'.repeat(64),draftChanged:false};
 let captures=0;
 const workspace=context.window.createWordDocumentWorkspace({
  state:()=>state,changed(){},message(){},now:Date.now,pause:()=>new Promise(()=>{}),
  native:async(action,body={})=>{
   if(action==='wordWorkspaceStatus')return service.handle('native-document-workspace-status',{});
   if(action==='wordDocumentOpen'){captures++;return service.request(body);}
   if(action==='wordDocumentStatus')return service.status(body);
   if(action==='confirmWordSessionSwitch')return {discard:false};
   throw Error(action);
  }
 });
 workspace.accepted(live);
 assert.equal(workspace.sourceKind,'liveWord');
 workspace.rememberAfterCancel(live);
 state.wordTicket=null;state.source={fileCopyGeneration:1,path:'/B.docx',objects:[]};
 assert.equal(await workspace.syncCurrent(),false);
 assert.equal(workspace.sourceKind,'fileCopy');
 assert.equal(workspace.documentIdentity,null);assert.equal(workspace.documentName,null);
 assert.equal(workspace.visibleSource(state.source),state.source);
 state.draftChanged=true;
 assert.equal(await workspace.chooseDocument('word:A'),false);assert.equal(captures,0);
 state.draftChanged=false;
 assert.equal(await workspace.chooseDocument('word:A'),true);assert.equal(captures,1);
 const claim=await service.take({hostId,waitMs:0});
 assert.equal(claim.documentIdentity,'word:A');
 const fresh={...live,documentSnapshot:7,wordTicket:'b'.repeat(64)};
 assert.notEqual(await workspace.prepareIncoming(fresh,claim.requestId,fresh.wordTicket),null);
 state.source=fresh;state.wordTicket=fresh.wordTicket;workspace.accepted(fresh);
 assert.equal(workspace.sourceKind,'liveWord');assert.equal(workspace.documentIdentity,'word:A');
 assert.equal(workspace.visibleSource(state.source).documentSnapshot,7);
 assert.equal(workspace.pending,false);
});
