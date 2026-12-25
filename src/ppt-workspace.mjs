import {createRequire} from 'node:module';
import {lstat} from 'node:fs/promises';
import {readBoundedFile} from './bounded-input.mjs';
import {syncFontGeneration} from './user-fonts.mjs';
import {isAbsolute} from 'node:path';
import {ByteCache,previewDataUrl} from './preview-images.mjs';

const require=createRequire(import.meta.url);
const idPattern=/^[0-9a-f]{64}$/;
const DEFAULT_HEARTBEAT_MS=45_000;
const DEFAULT_COMMAND_TTL_MS=25_000;
const DEFAULT_MAX_CACHE_ENTRIES=4;
const MAX_THUMBNAIL_CACHE=512;
const MAX_THUMBNAIL_BYTES=16_000_000;
const MAX_LOCAL_FILE_BYTES=64*1024*1024;
const MAX_SNAPSHOT_BASE64_CHARS=Math.ceil(MAX_LOCAL_FILE_BYTES/3)*4;
const ALLOWED_LOCAL_PPT_EXT=/\.(?:pptx|pptm|ppsx|potx)$/i;
const THUMBNAIL_SIZE={maxWidth:640,maxHeight:240};

function decodedBase64ByteLength(value){
 if(typeof value!=='string'||!value.length)return 0;
 const len=value.length;
 let hasWs=len>MAX_SNAPSHOT_BASE64_CHARS;
 if(!hasWs){
  for(let i=0;i<len;i++){
   const c=value.charCodeAt(i);
   if(c===0x20||c===0x09||c===0x0a||c===0x0d){hasWs=true;break;}
  }
 }
 if(!hasWs){
  const pad=value.endsWith('==')?2:value.endsWith('=')?1:0;
  return Math.floor(len*3/4)-pad;
 }
 let nonWs=0,pad=0;
 for(let i=0;i<len;i++){
  const c=value.charCodeAt(i);
  if(c===0x20||c===0x09||c===0x0a||c===0x0d)continue;
  nonWs++;
  if(c===0x3d)pad++;
  else pad=0;
 }
 return Math.floor(nonWs*3/4)-Math.min(pad,2);
}

function protocolError(message,status=400){
 const error=new Error(message);
 error.statusCode=status;
 return error;
}
const staleActivation=()=>protocolError('PowerPoint presentation changed. Refresh the equation list.',409);

function isRecord(value){
 return value!==null&&typeof value==='object'&&!Array.isArray(value);
}

function requireHostId(value){
 if(typeof value!=='string'||!idPattern.test(value))throw protocolError('Invalid host id');
 return value;
}

function requireRequestId(value){
 if(typeof value!=='string'||!idPattern.test(value))throw protocolError('Invalid request id');
 return value;
}

function validIdentity(value,label='presentation identity'){
 if(typeof value!=='string'||value.length<3||value.length>1024||!value.startsWith('ppt:')||/[\u0000-\u001f\u007f]/.test(value)){
  throw protocolError(`Invalid ${label}`);
 }
 return value;
}

function validName(value,label='presentation name'){
 if(typeof value!=='string'||!value.length||Array.from(value).length>512||Buffer.byteLength(value,'utf8')>2048||/[\u0000-\u001f\u007f-\u009f]/.test(value)){
  throw protocolError(`Invalid ${label}`);
 }
 return value;
}

function copyWorkspaceUpdate(body){
 if(!isRecord(body)||!Object.hasOwn(body,'hostId')||!Object.hasOwn(body,'active')||!Object.hasOwn(body,'presentations')){
  throw protocolError('Expected {hostId,active,presentations}');
 }
 const hostId=requireHostId(body.hostId);
 let active=null;
 if(body.active!==null){
  if(!isRecord(body.active)||!Object.hasOwn(body.active,'identity')||!Object.hasOwn(body.active,'name')){
   throw protocolError('Invalid active presentation metadata');
  }
  active={
   identity:validIdentity(body.active.identity,'active presentation identity'),
   name:validName(body.active.name,'active presentation name'),
  };
 }
 if(!Array.isArray(body.presentations)||body.presentations.length>128){
  throw protocolError('Invalid workspace presentations');
 }
 const seen=new Set();
 const presentations=body.presentations.map(item=>{
  if(!isRecord(item)||!Object.hasOwn(item,'identity')||!Object.hasOwn(item,'name'))throw protocolError('Invalid presentation entry');
  const identity=validIdentity(item.identity);
  if(seen.has(identity))throw protocolError('Duplicate presentation identity');
  seen.add(identity);
  const name=validName(item.name);
  const readOnly=item.readOnly===true;
  const slideCount=Number.isSafeInteger(item.slideCount)&&item.slideCount>=0&&item.slideCount<=100000?item.slideCount:0;
  return {identity,name,readOnly,slideCount};
 });
 if(active&&!presentations.some(p=>p.identity===active.identity)){
  active=null;
 }
 return {hostId,active,presentations};
}

function serializeObjects(objects,thumbnailCache){
 return objects.map(o=>({
  index:o.index,
  slideIndex:o.slideIndex,
  slideId:o.slideId??null,
  slideOrdinal:o.slideOrdinal,
  slideEquationCount:o.slideEquationCount,
  shapeId:o.shapeId,
  shapeName:o.shapeName,
  part:o.part,
  progId:o.progId,
  nativeSha256:o.nativeSha256,
  latex:o.latex,
  publicLatex:o.publicLatex,
  readOnly:o.readOnly,
  error:o.error??null,
  ...(o.formulaIssue?{formulaIssue:o.formulaIssue,formulaMessages:o.formulaMessages}:{}),
  numberText:o.numberText,
  application:o.application,
  image:(o.nativeSha256&&thumbnailCache.get(o.nativeSha256))??null,
 }));
}

async function defaultReadLocalFile(localPath){
 if(typeof localPath!=='string'||!localPath.length||!isAbsolute(localPath)||localPath.includes('\0')){
  throw protocolError('Invalid local PowerPoint file path',400);
 }
 if(!ALLOWED_LOCAL_PPT_EXT.test(localPath)){
  throw protocolError('Unsupported local PowerPoint file extension',400);
 }
 const st=await lstat(localPath);
 if(st.isSymbolicLink()||!st.isFile()){
  throw protocolError('Local PowerPoint path must be a regular file',400);
 }
 if(st.size>MAX_LOCAL_FILE_BYTES){
  throw protocolError('Local PowerPoint file exceeds size limit',413);
 }
 return readBoundedFile(localPath,MAX_LOCAL_FILE_BYTES,'Local PowerPoint file exceeds size limit',{noFollow:true});
}

export function createPptWorkspace({
 now=Date.now,
 makeId=()=>require('node:crypto').randomBytes(32).toString('hex'),
 heartbeatMs=DEFAULT_HEARTBEAT_MS,
 commandTtlMs=DEFAULT_COMMAND_TTL_MS,
 maxCacheEntries=DEFAULT_MAX_CACHE_ENTRIES,
 inspect=async(...args)=>(await import('./ppt-document.mjs')).inspectPptx(...args),
 render=async(...args)=>(await import('./font-renderer.mjs')).renderNative(...args),
 readLocalFile=defaultReadLocalFile,
}={}){
 let hostId=null;
 let hostLastSeenAt=null;
 let activePresentation=null;
 let presentations=[];
 let revision=0;
 let hostGeneration=0,commandGeneration=0,openCounter=0;
 let snapshotCounter=0;
 let waiter=null;
 let activeCommand=null;

 const deckCache=new Map(); // identity -> { identity, name, readOnly, slideCount, snapshotRevision, objects, capturedAt }
 const thumbnailCache=new ByteCache(MAX_THUMBNAIL_CACHE,MAX_THUMBNAIL_BYTES);
 let fontRevision=0,fontGeneration;
 function refreshFonts(){
  const generation=syncFontGeneration();
  if(fontGeneration!==generation){clearThumbnails();fontGeneration=generation;}
  return fontRevision;
 }
 function clearThumbnails(){
  fontRevision++;
  thumbnailCache.clear();
 }

 function cacheThumbnail(sha,dataUrl){
  if(!sha||!dataUrl)return dataUrl;
  thumbnailCache.set(sha,dataUrl,2*dataUrl.length);
  return dataUrl;
 }

 function wipeDeckEntry(entry){
  if(!entry)return;
  for(const obj of entry.objects??[]){
   if(obj.oleBytes instanceof Uint8Array)obj.oleBytes.fill(0);
  }
 }

 function clearDeckCache(){
  for(const entry of deckCache.values())wipeDeckEntry(entry);
  deckCache.clear();
 }

 function putDeckCache(identity,entry){
  const previous=deckCache.get(identity);
  if(previous)wipeDeckEntry(previous);
  deckCache.delete(identity);
  deckCache.set(identity,entry);
  while(deckCache.size>maxCacheEntries){
   const oldestKey=deckCache.keys().next().value;
   wipeDeckEntry(deckCache.get(oldestKey));
   deckCache.delete(oldestKey);
  }
 }

 function pruneClosedDecks(openList){
  const openIds=new Set(openList.map(p=>p.identity));
  if(activeCommand&&!openIds.has(activeCommand.identity)){
   settleCommand(activeCommand,activeCommand.kind==='activate-equation'?staleActivation():protocolError('PowerPoint presentation closed',409));
  }
  for(const [identity,entry] of deckCache){
   if(!openIds.has(identity)){
    wipeDeckEntry(entry);
    deckCache.delete(identity);
   }
  }
 }

 function settleCommand(command,error,value){
  if(!command||command.settled)return;
  command.settled=true;
  clearTimeout(command.timer);
  if(activeCommand===command)activeCommand=null;
  if(error)command.reject(error);
  else command.resolve(value);
 }

 function switchHost(nextHostId){
  if(hostId===nextHostId)return;
  hostGeneration++;
  commandGeneration++;
  if(waiter){
   const prior=waiter;
   waiter=null;
   clearTimeout(prior.timer);
   prior.resolve({state:'empty',reason:'host-restarted'});
  }
  if(activeCommand){
   settleCommand(activeCommand,protocolError('PowerPoint host restarted',409));
  }
  hostId=nextHostId;
  activePresentation=null;
  presentations=[];
  clearDeckCache();
  revision++;
 }

 function expireIfStale(){
  if(hostId&&hostLastSeenAt!==null&&now()-hostLastSeenAt>=heartbeatMs){
   commandGeneration++;
   hostId=null;
   hostLastSeenAt=null;
   if(activePresentation!==null||presentations.length>0){
    activePresentation=null;
    presentations=[];
    revision++;
   }
   clearDeckCache();
   if(activeCommand){
    settleCommand(activeCommand,protocolError('PowerPoint workspace disconnected',409));
   }
  }
 }

 function isConnected(){
  expireIfStale();
  return !!hostId&&hostLastSeenAt!==null&&now()-hostLastSeenAt<heartbeatMs;
 }

 function status(){
  const connected=isConnected();
  return {
   connected,
   hostGeneration,
   active:connected&&activePresentation?{...activePresentation}:null,
   presentations:connected?presentations.map(p=>({...p})):[],
   revision,
  };
 }

 function commandEnvelope(command){
  if(command.kind==='capture-presentation'){
   return {
    state:'command',
    requestId:command.requestId,
    kind:command.kind,
    identity:command.identity,
   };
  }
  return {
   state:'command',
   requestId:command.requestId,
   kind:command.kind,
   identity:command.identity,
   slideId:command.slideId??0,
   slideIndex:command.slideIndex,
   shapeId:command.shapeId,
   shapeName:command.shapeName,
   nativeSha256:command.nativeSha256,
   expectedNativeSha256:command.expectedNativeSha256??command.nativeSha256,
  };
 }

 function deliverIfWaiting(){
  if(!waiter||!activeCommand||activeCommand.state!=='queued')return false;
  const currentWaiter=waiter;
  waiter=null;
  clearTimeout(currentWaiter.timer);
  activeCommand.state='delivered';
  activeCommand.claimedBy=currentWaiter.hostId;
  currentWaiter.resolve(commandEnvelope(activeCommand));
  return true;
 }

 function update(body){
  const parsed=copyWorkspaceUpdate(body);
  expireIfStale();
  if(hostId!==parsed.hostId)switchHost(parsed.hostId);
  hostLastSeenAt=now();
  // Keep a generation only while the presentation remains continuously open.
  // The host can close and reopen a path between two desktop status polls.
  const previous=new Map(presentations.map(p=>[p.identity,p.openGeneration]));
  for(const p of parsed.presentations)p.openGeneration=previous.get(p.identity)??++openCounter;
  const changed=JSON.stringify(activePresentation)!==JSON.stringify(parsed.active)||
   JSON.stringify(presentations)!==JSON.stringify(parsed.presentations);
  if(changed){
   activePresentation=parsed.active;
   presentations=parsed.presentations;
   revision++;
   pruneClosedDecks(presentations);
  }
  return status();
 }

 function poll(body){
  if(!isRecord(body))throw protocolError('JSON object required');
  const nextHost=requireHostId(body.hostId);
  const waitMs=body.waitMs===undefined?20_000:body.waitMs;
  if(!Number.isSafeInteger(waitMs)||waitMs<0||waitMs>20_000){
   throw protocolError('waitMs must be an integer from 0 through 20000');
  }
  expireIfStale();
  if(hostId!==nextHost)switchHost(nextHost);
  hostLastSeenAt=now();
  if(waiter)throw protocolError('A PowerPoint workspace long poll is already active',429);

  if(activeCommand&&activeCommand.state==='queued'){
   activeCommand.state='delivered';
   activeCommand.claimedBy=nextHost;
   return Promise.resolve(commandEnvelope(activeCommand));
  }
  if(waitMs===0)return Promise.resolve({state:'empty'});
  return new Promise(resolve=>{
   const entry={hostId:nextHost,resolve,timer:null};
   waiter=entry;
   entry.timer=setTimeout(()=>{
    if(waiter===entry)waiter=null;
    resolve({state:'empty'});
   },waitMs);
   entry.timer.unref?.();
   deliverIfWaiting();
  });
 }

 function enqueueCommand(spec,ttl=commandTtlMs){
  if(!isConnected())throw protocolError('PowerPoint workspace is not connected',409);
  commandGeneration++;
  if(activeCommand&&!activeCommand.settled){
   settleCommand(activeCommand,protocolError('Superseded by a newer PowerPoint command',409));
  }
  const requestId=makeId();
  if(!idPattern.test(requestId))throw protocolError('Could not allocate request id',503);
  return new Promise((resolve,reject)=>{
   const command={
    ...spec,
    requestId,
    state:'queued',
    claimedBy:null,
    settled:false,
    resolve,
    reject,
    timer:null,
   };
   command.timer=setTimeout(()=>{
    settleCommand(command,protocolError('Timed out waiting for PowerPoint response',504));
   },ttl);
   command.timer.unref?.();
   activeCommand=command;
   deliverIfWaiting();
  });
 }

 function sameOpening(identity,openGeneration){
  return isConnected()&&presentations.some(p=>p.identity===identity&&p.openGeneration===openGeneration);
 }

 function storeDeckSnapshot(identity,openGeneration,parsed,{source='live-capture'}={}){
  refreshFonts();
  const meta=presentations.find(p=>p.identity===identity);
  if(meta?.openGeneration!==openGeneration){
   wipeDeckEntry(parsed);
   throw protocolError('PowerPoint presentation is no longer current',409);
  }
  const snapshotRevision=++snapshotCounter;
  const captureFallback=source!=='live-capture';
  const entry={
   identity,
   openGeneration,
   name:meta.name,
   readOnly:meta.readOnly,
   slideCount:parsed.slideCount,
   snapshotRevision,
   snapshotSource:source,
   captureFallback,
   objects:parsed.objects,
   capturedAt:now(),
  };
  putDeckCache(identity,entry);
  return {
   ok:true,
   identity:entry.identity,
   name:entry.name,
   readOnly:entry.readOnly,
   slideCount:entry.slideCount,
   snapshotRevision:entry.snapshotRevision,
   snapshotSource:entry.snapshotSource,
   captureFallback:entry.captureFallback,
   hostGeneration,
   openGeneration,
   objects:serializeObjects(entry.objects,thumbnailCache),
  };
 }

 async function result(body){
  if(!isRecord(body))throw protocolError('JSON object required');
  const nextHost=requireHostId(body.hostId);
  const requestId=requireRequestId(body.requestId);
  if(hostId!==nextHost)throw protocolError('Result sender is not the active PowerPoint host',409);
  hostLastSeenAt=now();
  const command=activeCommand;
  if(!command||command.requestId!==requestId||command.settled){
   return {ok:true,ignored:true};
  }
  if(command.claimedBy!==nextHost||command.state!=='delivered'){
   throw protocolError('Command is not claimed by this host',409);
  }
  const ok=body.ok===true;
  const errText=typeof body.error==='string'&&body.error.trim()?body.error.trim().slice(0,240):null;

  if(command.kind==='capture-presentation'){
   if(!ok){
    settleCommand(command,protocolError(errText||'PowerPoint failed to capture presentation snapshot',502));
    return {ok:true};
   }
   if(typeof body.pptxBase64!=='string'||!body.pptxBase64.length){
    settleCommand(command,protocolError('Missing PowerPoint snapshot bytes',400));
    return {ok:true};
   }
   const decodedBytes=decodedBase64ByteLength(body.pptxBase64);
   if(decodedBytes<=0||decodedBytes>MAX_LOCAL_FILE_BYTES){
    settleCommand(command,protocolError('PowerPoint snapshot exceeds size limit',413));
    return {ok:true};
   }
   let zipBytes;
   try{
    zipBytes=Buffer.from(body.pptxBase64,'base64');
    if(zipBytes.byteLength===0||zipBytes.byteLength>MAX_LOCAL_FILE_BYTES){
     throw protocolError('PowerPoint snapshot exceeds size limit',413);
    }
    const parsed=await inspect(zipBytes);
    // Inspection yields. The command can expire, be superseded, or lose its
    // host before it returns. Never replace the newer thumbnail snapshot.
    if(!sameOpening(command.identity,command.openGeneration)||activeCommand!==command||command.settled||hostId!==nextHost){
     wipeDeckEntry(parsed);
     settleCommand(command,protocolError('PowerPoint capture is no longer current',409));
     return {ok:true,ignored:true};
    }
    settleCommand(command,null,storeDeckSnapshot(command.identity,command.openGeneration,parsed));
   }catch(error){
    settleCommand(command,protocolError(error.message||'Failed to inspect PowerPoint snapshot',error.statusCode||500));
   }finally{
    zipBytes?.fill(0);
   }
   return {ok:true};
  }

  if(command.kind==='activate-equation'){
   if(!sameOpening(command.identity,command.openGeneration)){
    settleCommand(command,staleActivation());
   }else if(!ok){
    settleCommand(command,protocolError(errText||'PowerPoint could not activate equation',502));
   }else{
    settleCommand(command,null,{ok:true,requestId:command.requestId});
   }
   return {ok:true};
  }

  settleCommand(command,protocolError('Unknown PowerPoint command kind',400));
  return {ok:true};
 }

 async function openDocument(body){
  if(!isRecord(body))throw protocolError('JSON object required');
  const identity=validIdentity(body.identity);
  if(!isConnected())throw protocolError('PowerPoint workspace is not connected',409);
  const meta=presentations.find(p=>p.identity===identity);
  if(!meta)throw protocolError('Requested PowerPoint presentation is not open',409);
  const {openGeneration}=meta;
  if(body.openGeneration!==undefined&&body.openGeneration!==openGeneration){
   throw protocolError('PowerPoint presentation was reopened',409);
  }
  const request=enqueueCommand({kind:'capture-presentation',identity,openGeneration},commandTtlMs);
  const generation=commandGeneration;
  const current=()=>generation===commandGeneration&&sameOpening(identity,openGeneration);
  try{
   const snapshot=await request;
   if(!current())throw protocolError('PowerPoint capture is no longer current',409);
   return snapshot;
  }catch(captureError){
   if(!current()||captureError?.statusCode===409||!identity.startsWith('ppt:/')||identity.startsWith('ppt:unsaved:')){
    throw captureError;
   }
   const localPath=identity.slice(4);
   if(!isAbsolute(localPath)||localPath.includes('\0')||!ALLOWED_LOCAL_PPT_EXT.test(localPath)){
    throw captureError;
   }
   let zipBytes;
   try{
    zipBytes=await readLocalFile(localPath);
    if(!current())throw captureError;
    if(!(zipBytes instanceof Uint8Array)||zipBytes.byteLength===0||zipBytes.byteLength>MAX_LOCAL_FILE_BYTES){
     throw protocolError('Invalid local PowerPoint file bytes',413);
    }
    const parsed=await inspect(zipBytes);
    if(!current()){
     wipeDeckEntry(parsed);
     throw captureError;
    }
    return storeDeckSnapshot(identity,openGeneration,parsed,{source:'disk-fallback'});
   }catch{
    throw captureError;
   }finally{
    if(zipBytes instanceof Uint8Array)zipBytes.fill(0);
   }
  }
 }

 async function thumbnails(body){
  let revision;
  const stale={ok:true,stale:true,images:[]};
  try{revision=refreshFonts();}catch{return stale;}
  if(!isRecord(body))throw protocolError('JSON object required');
  const identity=validIdentity(body.identity);
  if(!Array.isArray(body.indices)||body.indices.length===0||body.indices.length>16||
     body.indices.some(i=>!Number.isInteger(i)||i<0)){
   throw protocolError('Invalid PowerPoint thumbnail batch');
  }
  const deck=deckCache.get(identity);
  if(!deck)return {ok:true,unavailable:true,images:[]};
  if(body.snapshotRevision!==undefined&&body.snapshotRevision!==deck.snapshotRevision){
   return {ok:true,stale:true,images:[]};
  }
  const current=()=>{
   try{return deckCache.get(identity)===deck&&revision===refreshFonts();}
   catch{return false;}
  };
  const images=[];
  const seen=new Set();
  for(const index of body.indices){
   if(seen.has(index))continue;
   seen.add(index);
   const obj=deck.objects[index];
   if(!obj?.oleBytes||obj.readOnly&&!['native-layout','native-extension'].includes(obj.formulaIssue?.code)){
    images.push({index,image:null});
    continue;
   }
   let image=obj.nativeSha256?thumbnailCache.get(obj.nativeSha256):null;
   let retryable;
   if(!image){
    if(!current())return stale;
    // Refresh/eviction wipes the deck immediately. Own the bytes until
    // this render settles and never publish a superseded thumbnail.
    const ole=Buffer.from(obj.oleBytes);
    try{
     const rendered=await render(ole,{...THUMBNAIL_SIZE,allowUnknownExtensions:true});
     if(!current())return stale;
     if(rendered?.png)image=cacheThumbnail(obj.nativeSha256,previewDataUrl(rendered.png));
     else retryable=true;
    }catch(error){
     if(!current())return stale;
     retryable=!/^native-/.test(error?.code);
    }
    finally{ole.fill(0);}
   }
   images.push({index,image:image??null,...retryable!==undefined?{retryable}:{}});
  }
  return current()?{ok:true,images}:stale;
 }

 async function activateEquation(body){
  if(!isRecord(body))throw protocolError('JSON object required');
  const identity=validIdentity(body.identity);
  const slideIndex=body.slideIndex;
  if(!Number.isSafeInteger(slideIndex)||slideIndex<1||slideIndex>100000){
   throw protocolError('Invalid slide index');
  }
  const slideId=body.slideId===undefined||body.slideId===null?0:body.slideId;
  if(!Number.isSafeInteger(slideId)||slideId<0||slideId>2147483647){
   throw protocolError('Invalid slide id');
  }
  const shapeId=body.shapeId===undefined||body.shapeId===null?0:body.shapeId;
  if(!Number.isSafeInteger(shapeId)||shapeId<0){
   throw protocolError('Invalid shape id');
  }
  const shapeName=typeof body.shapeName==='string'?body.shapeName.slice(0,256):'';
  const expectedNativeSha256=typeof body.expectedNativeSha256==='string'&&idPattern.test(body.expectedNativeSha256)
   ?body.expectedNativeSha256
   :(typeof body.nativeSha256==='string'&&idPattern.test(body.nativeSha256)?body.nativeSha256:'');
  if(!isConnected())throw protocolError('PowerPoint workspace is not connected',409);
  // Check before enqueueCommand can supersede another host command. A path
  // and identical shape IDs do not identify a continuously open presentation.
  const {openGeneration}=body;
  if(!sameOpening(identity,openGeneration))throw staleActivation();
  return enqueueCommand({
   kind:'activate-equation',
   identity,
   openGeneration,
   slideId,
   slideIndex,
   shapeId,
   shapeName,
   nativeSha256:expectedNativeSha256,
   expectedNativeSha256,
  },Math.min(commandTtlMs,20_000));
 }

 function handle(path,body){
  switch(path){
   case 'ppt-workspace-update': return update(body);
   case 'ppt-workspace-status': return status(body);
   case 'ppt-workspace-poll': return poll(body);
   case 'ppt-workspace-result': return result(body);
   case 'ppt-document-open': return openDocument(body);
   case 'ppt-document-thumbnails': return thumbnails(body);
   case 'ppt-equation-activate': return activateEquation(body);
   default: throw protocolError('Unknown PowerPoint workspace operation',404);
  }
 }

 return {
  handle,
  update,
  status,
  poll,
  result,
  openDocument,
  thumbnails,
  clearThumbnails,
  activateEquation,
  cacheSize:()=>deckCache.size,
 };
}

export const pptWorkspace=createPptWorkspace();
