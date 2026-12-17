import {createRequire} from 'node:module';
import {previewNumberFormat} from './layout.mjs';

const terminalStates=new Set(['opened','revealed','empty','no-document','failed','cancelled','superseded','expired']);
const outcomes=new Set(['opened','revealed','empty','no-document','failed','cancelled']);
const idPattern=/^[0-9a-f]{64}$/;
const retiredHostLimit=64;
const retiredHostLifetimeMs=10*60_000;
const workspaceHeartbeatMs=45_000;
const require=createRequire(import.meta.url);
let catalogKey;

export function wordCatalogProof(identity,snapshot,count,expires){
 const {createHmac,randomBytes}=require('node:crypto');
 catalogKey??=randomBytes(32);
 const digest=createHmac('sha256',catalogKey).update(JSON.stringify([identity,snapshot,count,expires])).digest('hex');
 return expires+'.'+digest;
}

function protocolError(message,status=400){
 const error=new Error(message);error.statusCode=status;return error;
}

function isRecord(value){return value!==null&&typeof value==='object'&&!Array.isArray(value);}

function validDocumentIdentity(value,label='document identity'){
 if(typeof value!=='string'||value.length<3||value.length>256||!value.includes(':'))throw protocolError(`Invalid ${label}`);
 return value;
}
function copyWorkspace(body){
 if(!isRecord(body)||!Object.hasOwn(body,'hostId')||!Object.hasOwn(body,'active')||Object.keys(body).some(key=>!['hostId','active','documents','retiredIdentities','insertionRequestSupport','revealRequestSupport'].includes(key)))throw protocolError('Expected {hostId,active[,documents,retiredIdentities]}');
 if(body.insertionRequestSupport!==undefined&&typeof body.insertionRequestSupport!=='boolean')throw protocolError('Invalid insertion request capability');
 if(body.revealRequestSupport!==undefined&&typeof body.revealRequestSupport!=='boolean')throw protocolError('Invalid reveal request capability');
 const hostId=requireHostId(body.hostId);
 let activeValue=null;
 if(body.active!==null){
  const active=body.active;
  if(!isRecord(active)||Object.keys(active).length!==2||!Object.hasOwn(active,'identity')||!Object.hasOwn(active,'name'))throw protocolError('Invalid active document metadata');
  validDocumentIdentity(active.identity,'active document identity');
  if(typeof active.name!=='string'||Array.from(active.name).length>512||Buffer.byteLength(active.name,'utf8')>2048||/[\u0000-\u001f\u007f-\u009f]/.test(active.name))throw protocolError('Invalid active document name');
  activeValue={identity:active.identity,name:active.name};
 }
 let documents=null;
 if(Object.hasOwn(body,'documents')){
  if(!Array.isArray(body.documents)||body.documents.length>128)throw protocolError('Invalid workspace documents');
  const seen=new Set();documents=body.documents.map(document=>{
   if(!isRecord(document)||Object.keys(document).some(key=>!['identity','name','readOnly','numberFormat','numberingRevision'].includes(key))||!Object.hasOwn(document,'identity')||!Object.hasOwn(document,'name')||!Object.hasOwn(document,'readOnly'))throw protocolError('Invalid workspace document metadata');
   validDocumentIdentity(document.identity);
   if(seen.has(document.identity))throw protocolError('Duplicate workspace document identity');seen.add(document.identity);
   if(typeof document.name!=='string'||Array.from(document.name).length>512||Buffer.byteLength(document.name,'utf8')>2048||/[\u0000-\u001f\u007f-\u009f]/.test(document.name))throw protocolError('Invalid workspace document name');
   if(typeof document.readOnly!=='boolean')throw protocolError('Invalid workspace document readOnly flag');
   if(document.numberFormat!==undefined){try{previewNumberFormat(document.numberFormat);}catch{throw protocolError('Invalid workspace number format');}}
   if(document.numberingRevision!==undefined&&(!Number.isSafeInteger(document.numberingRevision)||document.numberingRevision<0||document.numberingRevision>2147483646))throw protocolError('Invalid numbering revision');
   return {identity:document.identity,name:document.name,readOnly:document.readOnly,...document.numberFormat!==undefined?{numberFormat:document.numberFormat}:{},...document.numberingRevision!==undefined?{numberingRevision:document.numberingRevision}:{}};
  });
  if(activeValue&&!documents.some(document=>document.identity===activeValue.identity&&document.name===activeValue.name))throw protocolError('Active document must match workspace metadata');
 }
 let retiredIdentities=null;
 if(Object.hasOwn(body,'retiredIdentities')){
  if(!Array.isArray(body.retiredIdentities)||body.retiredIdentities.length>128)throw protocolError('Invalid retired document identities');
  const unique=new Set();
  for(const identity of body.retiredIdentities){validDocumentIdentity(identity);if(unique.has(identity))throw protocolError('Duplicate retired document identity');unique.add(identity);}
  retiredIdentities=[...unique];
 }
 return {hostId,active:activeValue,documents,retiredIdentities,insertionRequestSupport:body.insertionRequestSupport===true,revealRequestSupport:body.revealRequestSupport===true};
}

function requireHostId(value){if(typeof value!=='string'||!idPattern.test(value))throw protocolError('Invalid host id');return value;}

function copyRequest(body,now){
 if(!isRecord(body))throw protocolError('JSON object required');
 if(Object.hasOwn(body,'reveal')){
  const {reveal,...destination}=body;
  if(reveal!==true||Object.keys(destination).length!==1||!['target','catalogTarget'].includes(Object.keys(destination)[0]))throw protocolError('Reveal requires an exact Word position');
  return {...copyRequest(destination,now),reveal};
 }
 if(Object.hasOwn(body,'insertionMode')){
  const {insertionMode,...destination}=body;
  if(!['inline','display','numbered-left','numbered-right'].includes(insertionMode))throw protocolError('Invalid insertion mode');
  if(Object.hasOwn(destination,'catalogTarget')||Object.hasOwn(destination,'reveal'))throw protocolError('A Word directory row or reveal cannot authorize insertion');
  const request=copyRequest(destination,now);
  if(!request.target&&!request.documentIdentity)throw protocolError('Insertion requires an explicit Word destination');
  return {...request,insertionMode};
 }
 const keys=Object.keys(body);
 if(keys.length===0)return {target:null,documentIdentity:null};
 if(keys.length===1&&keys[0]==='documentIdentity')return {target:null,documentIdentity:validDocumentIdentity(body.documentIdentity,'document identity')};
 if(keys.length===1&&keys[0]==='catalogTarget'){
  const item=body.catalogTarget;
  if(!isRecord(item)||Object.keys(item).length!==5)throw protocolError('Invalid Word directory target');
  const {identity,snapshot,index,count,proof}=item;
  validDocumentIdentity(identity,'target identity');
  if(!Number.isSafeInteger(snapshot)||snapshot<1||snapshot>0x7fffffff||!Number.isSafeInteger(count)||count<1||count>10000||!Number.isSafeInteger(index)||index<0||index>=count)throw protocolError('Invalid Word directory target');
  if(typeof proof!=='string'||!/^\d{13}\.[0-9a-f]{64}$/.test(proof))throw protocolError('Invalid Word directory proof');
  const [expires,tag]=proof.split('.');
  if(Number(expires)<=now||!require('node:crypto').timingSafeEqual(Buffer.from(proof),Buffer.from(wordCatalogProof(identity,snapshot,count,Number(expires)))))throw protocolError('Word directory has expired or changed',409);
  // The existing Word wire accepts a hex binding for browsing. VBA resolves
  // the retained Doc+Range and reopens the owner; the tag is not an OLE hash
  // and can never authorize insertion or be reused as a save target.
  return {target:Object.freeze({identity,snapshot,index,nativeSha256:tag}),documentIdentity:null,catalogBrowse:true};
 }
 if(keys.length!==1||keys[0]!=='target'||!isRecord(body.target))throw protocolError('Expected {}, {documentIdentity}, or {target}');
 const target=body.target;
 if(Object.keys(target).length!==4||!Object.hasOwn(target,'identity')||!Object.hasOwn(target,'snapshot')||!Object.hasOwn(target,'index')||!Object.hasOwn(target,'nativeSha256'))throw protocolError('Invalid document target');
 validDocumentIdentity(target.identity,'target identity');
 if(!Number.isSafeInteger(target.snapshot)||target.snapshot<1||target.snapshot>0x7fffffff)throw protocolError('Invalid target snapshot');
 if(!Number.isSafeInteger(target.index)||target.index<0||target.index>10000)throw protocolError('Invalid target index');
 if(typeof target.nativeSha256!=='string'||!/^[0-9a-f]{64}$/.test(target.nativeSha256))throw protocolError('Invalid target native SHA-256');
 return {target:Object.freeze({identity:target.identity,snapshot:target.snapshot,index:target.index,nativeSha256:target.nativeSha256}),documentIdentity:null};
}

export function createWordDocumentRequests({now=Date.now,makeId=()=>require('node:crypto').randomBytes(32).toString('hex'),ttlMs=60_000,recordLimit=128,maxWaiters=1}={}){
 if(!Number.isSafeInteger(ttlMs)||ttlMs<1000)throw new TypeError('ttlMs must be at least 1000');
 if(!Number.isSafeInteger(recordLimit)||recordLimit<4)throw new TypeError('recordLimit must be at least 4');
 if(maxWaiters!==1)throw new TypeError('the native document protocol supports exactly one long-poll waiter');
 const records=new Map();
 const retiredHosts=new Map();
 let activeId=null,hostId=null,waiter=null,hostLastSeenAt=null,workspaceRevision=0,activeRevision=0,activeWorkspace=null,workspaceDocuments=[],retiredIdentities=[],insertionRequestSupport=false,revealRequestSupport=false;

 function touchHost(id){hostId=id;hostLastSeenAt=now();}
 function setWorkspace(value,documents=null,retired=[]){
  const nextRetired=[...new Set(retired)].filter(identity=>identity!==value?.identity).sort();
  const nextDocuments=documents===null?workspaceDocuments.map(document=>({...document})):documents.map(document=>({...document}));
  const same=JSON.stringify(activeWorkspace)===JSON.stringify(value)&&JSON.stringify(workspaceDocuments)===JSON.stringify(nextDocuments)&&JSON.stringify(retiredIdentities)===JSON.stringify(nextRetired);
  if(same)return false;
  // Remember even a round trip between two reads of the same foreground.
  if(activeWorkspace?.identity!==value?.identity)activeRevision++;
  activeWorkspace=value?{identity:value.identity,name:value.name}:null;workspaceDocuments=nextDocuments;retiredIdentities=nextRetired;workspaceRevision++;return true;
 }
 function expireWorkspace(){
  if(hostId&&hostLastSeenAt!==null&&now()-hostLastSeenAt>=workspaceHeartbeatMs)setWorkspace(null,[]);
 }
 function workspaceStatus(){
  expireWorkspace();
  const connected=!!hostId&&hostLastSeenAt!==null&&now()-hostLastSeenAt<workspaceHeartbeatMs;
  return {connected,revision:workspaceRevision,activeRevision,active:connected&&activeWorkspace?{...activeWorkspace}:null,documents:connected?workspaceDocuments.map(document=>({...document})):[],retiredIdentities:connected?[...retiredIdentities]:[],...connected&&insertionRequestSupport?{insertionRequestSupport:true}:{},...connected&&revealRequestSupport?{revealRequestSupport:true}:{}};
 }
 function publishWorkspace(body){
  const update=copyWorkspace(body);trimRetiredHosts();expireWorkspace();
  if(!hostId||hostId!==update.hostId||retiredHosts.has(update.hostId))throw protocolError('Workspace publisher is not the current native host',409);
  touchHost(update.hostId);
  if(insertionRequestSupport!==update.insertionRequestSupport){insertionRequestSupport=update.insertionRequestSupport;workspaceRevision++;}
  if(revealRequestSupport!==update.revealRequestSupport){revealRequestSupport=update.revealRequestSupport;workspaceRevision++;}
  const retirements=update.retiredIdentities??retiredIdentities;
  setWorkspace(update.active,update.documents,retirements);
  return workspaceStatus();
 }
 function readWorkspaceStatus(body){
  if(!isRecord(body)||Object.keys(body).length!==0)throw protocolError('Expected {}');
  return workspaceStatus();
 }

 function terminal(record,state,reason){
  if(!record||terminalStates.has(record.state))return record?.state??state;
  record.state=state;record.reason=reason||undefined;record.finishedAt=now();
  if(activeId===record.requestId)activeId=null;
  return state;
 }
 function trimTerminalHistory(){
  const cutoff=now()-Math.max(ttlMs*2,120_000);
  for(const [id,record] of records){
   if(terminalStates.has(record.state)&&record.finishedAt<cutoff)records.delete(id);
  }
 }
 function reserveRequestSlot(){
  if(records.size<recordLimit)return;
  let oldest;
  for(const record of records.values()){
   if(terminalStates.has(record.state)&&(!oldest||record.finishedAt<oldest.finishedAt))oldest=record;
  }
  if(!oldest)throw protocolError('Too many retained document requests',429);
  records.delete(oldest.requestId);
 }
 function deliver(){
  if(!waiter||!activeId)return false;
  const record=records.get(activeId);
  if(!record||record.state!=='queued')return false;
  const current=waiter;waiter=null;clearTimeout(current.timer);
  record.state='delivered';record.claimedBy=current.hostId;record.deliveredAt=now();
  current.resolve(deliveredEnvelope(record));
  return true;
 }
 function deliveredEnvelope({requestId,target,documentIdentity,insertionMode,reveal}){
  return {state:'delivered',requestId,...target?{target}:{},...documentIdentity?{documentIdentity}:{},...insertionMode?{insertionMode}:{},...reveal?{reveal:true}:{}};
 }
 function expire(){
  const time=now();
  for(const record of records.values()){
   if((record.state==='queued'||record.state==='delivered')&&record.expiresAt<=time)terminal(record,'expired','request-ttl');
  }
  trimTerminalHistory();
 }
 function requireId(value,label){if(typeof value!=='string'||!idPattern.test(value))throw protocolError(`Invalid ${label}`);return value;}
 function trimRetiredHosts(){
  const cutoff=now()-retiredHostLifetimeMs;
  for(const [id,retiredAt] of retiredHosts)if(retiredAt<=cutoff)retiredHosts.delete(id);
 }

 function request(body){
  expire();const requestData=copyRequest(body,now());
  if(requestData.documentIdentity||requestData.insertionMode||requestData.catalogBrowse||requestData.reveal){
   const workspace=workspaceStatus();
   const identity=requestData.documentIdentity||requestData.target.identity,document=workspaceDocuments.find(document=>document.identity===identity);
   if(!workspace.connected||retiredIdentities.includes(identity)||!document)throw protocolError('Requested Word document is not open in the current host',409);
   if(requestData.insertionMode&&!insertionRequestSupport)throw protocolError('Update the Word add-in to insert from the App',409);
   if(requestData.reveal&&!revealRequestSupport)throw protocolError('Update the Word add-in to reveal equations',409);
   if((requestData.insertionMode||requestData.catalogBrowse&&!requestData.reveal)&&document.readOnly)throw protocolError('Requested Word document is read only',409);
  }
  const {target,documentIdentity,insertionMode,reveal}=requestData;
  const previous=activeId&&records.get(activeId);
  if(reveal&&previous&&!previous.reveal)throw protocolError('Another Word document request is active',409);
  let requestId;
  for(let attempt=0;attempt<4;attempt++){requestId=makeId();if(idPattern.test(requestId)&&!records.has(requestId))break;requestId=null;}
  if(!requestId)throw protocolError('Could not allocate request id',503);
  reserveRequestSlot();
  if(previous)terminal(previous,'superseded','new-request');
  const record={requestId,state:'queued',target,documentIdentity,insertionMode,reveal,createdAt:now(),expiresAt:now()+(reveal?Math.min(ttlMs,8000):ttlMs)};
  records.set(requestId,record);activeId=requestId;deliver();
  return {requestId,state:'queued'};
 }

 function status(body){
  expire();if(!isRecord(body))throw protocolError('JSON object required');
  const requestId=requireId(body.requestId,'request id');const record=records.get(requestId);
  if(!record)return {requestId,state:'expired',reason:'unknown-or-pruned'};
  return {requestId,state:record.state,...record.reason?{reason:record.reason}:{},...record.target?{identity:record.target.identity,index:record.target.index}:{},...record.documentIdentity?{documentIdentity:record.documentIdentity}:{}};
 }

 function take(body){
  expire();if(!isRecord(body))throw protocolError('JSON object required');
  const nextHost=requireId(body.hostId,'host id');
  const waitMs=body.waitMs;
  if(!Number.isSafeInteger(waitMs)||waitMs<0||waitMs>20_000)throw protocolError('waitMs must be an integer from 0 through 20000');
  trimRetiredHosts();
  expireWorkspace();
  if(retiredHosts.has(nextHost))throw protocolError('This native host instance has been retired',409);
  if(hostId!==nextHost){
   if(hostId&&retiredHosts.size>=retiredHostLimit)throw protocolError('Too many recent native host restarts',429);
   if(hostId)retiredHosts.set(hostId,now());
   if(waiter){const prior=waiter;waiter=null;clearTimeout(prior.timer);prior.resolve({state:'empty',reason:'host-restarted'});}
   const claimed=activeId&&records.get(activeId);
   if(claimed?.state==='delivered'&&claimed.claimedBy!==nextHost)terminal(claimed,'failed','host-restarted');
   if(claimed?.state==='queued'&&claimed.reveal)terminal(claimed,'failed','host-restarted');
   touchHost(nextHost);insertionRequestSupport=false;revealRequestSupport=false;setWorkspace(null,[]);
  }else{
   touchHost(nextHost);
  }
  if(waiter)throw protocolError('A native document long poll is already active',429);
  const current=activeId&&records.get(activeId);
  if(current?.state==='queued'){
   current.state='delivered';current.claimedBy=nextHost;current.deliveredAt=now();
   return Promise.resolve(deliveredEnvelope(current));
  }
  if(waitMs===0)return Promise.resolve({state:'empty'});
  return new Promise(resolve=>{
   const entry={hostId:nextHost,resolve,timer:null};waiter=entry;
   entry.timer=setTimeout(()=>{if(waiter===entry)waiter=null;resolve({state:'empty'});},waitMs);
   entry.timer.unref?.();
   deliver();
  });
 }

 function finish(body){
  expire();if(!isRecord(body))throw protocolError('JSON object required');
  const nextHost=requireId(body.hostId,'host id'),requestId=requireId(body.requestId,'request id');
  if(typeof body.state!=='string'||!outcomes.has(body.state))throw protocolError('Invalid terminal outcome');
  const record=records.get(requestId);if(!record)return {requestId,state:'expired',reason:'unknown-or-pruned'};
  if(terminalStates.has(record.state))return {requestId,state:record.state,...record.reason?{reason:record.reason}:{},...record.documentIdentity?{documentIdentity:record.documentIdentity}:{}};
  if(hostId!==nextHost||record.claimedBy!==nextHost||record.state!=='delivered')throw protocolError('Request is not claimed by this host',409);
  if(body.state==='revealed'&&!record.reveal||record.reveal&&body.state==='opened')throw protocolError('Outcome does not match the Word request',409);
  terminal(record,body.state,typeof body.reason==='string'?body.reason.slice(0,160):undefined);
  return {requestId,state:record.state,...record.documentIdentity?{documentIdentity:record.documentIdentity}:{}};
 }

 function cancel(body){
  expire();if(!isRecord(body))throw protocolError('JSON object required');
  const requestId=requireId(body.requestId,'request id');const record=records.get(requestId);
  if(body.onlyQueued!==undefined&&typeof body.onlyQueued!=='boolean')throw protocolError('Invalid onlyQueued flag');
  if(body.onlyQueued===true){
   // A host can claim the request after the client's last status read.
   if(record?.state!=='queued')return {ok:true,cancelled:false,state:record?.state??'expired'};
   terminal(record,'cancelled','client-cancelled');
   return {ok:true,cancelled:true,state:record.state};
  }
  if(record&&!['cancelled','superseded','expired'].includes(record.state)){
   record.state='cancelled';record.reason='client-cancelled';record.finishedAt=now();
   if(activeId===record.requestId)activeId=null;
  }
  return {requestId,state:record?.state??'cancelled'};
 }

 function handle(path,body){
  switch(path){
   case 'native-document-request': return request(body);
   case 'native-document-status': return status(body);
   case 'native-document-take': return take(body);
   case 'native-document-finish': return finish(body);
   case 'native-document-cancel': return cancel(body);
   case 'native-document-workspace': return publishWorkspace(body);
   case 'native-document-workspace-status': return readWorkspaceStatus(body);
   default: throw protocolError('Unknown document request operation',404);
  }
 }

 return {handle,request,status,take,finish,cancel};
}

export const wordDocumentRequests=createWordDocumentRequests();
