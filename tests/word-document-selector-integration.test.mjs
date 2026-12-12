import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {createWordDocumentRequests} from '../src/word-document-requests.mjs';
const code=await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8');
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
