import {randomBytes,createHash} from 'node:crypto';
import {mkdtemp,chmod,writeFile,rm,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import JSZip from 'jszip';
import {inflateRaw} from 'node:zlib';
import {isDeepStrictEqual,promisify} from 'node:util';
import {Worker} from 'node:worker_threads';
import {parseNative,wrapNative,inspectOle,nativeLatex,nativePreservingLatex,characters,editCharacters} from './native.mjs';
import {readDocxFile} from './bounded-input.mjs';
import {makeNewOle} from './new-formula.mjs';
import {fromFlatOpc,inspectDocx,MAX_FLAT_OPC_BYTES,fixSnapshotDates,hash} from './document.mjs';
import {previewNumberFormat} from './layout.mjs';
import {fileIdentity} from './document-snapshot-cache.mjs';
import {checkedWordSnapshotZip,inspectWordSnapshot} from './word-snapshot.mjs';
import {checkedWordNumbering,checkExistingWordNumberingTarget} from './word-numbering.mjs';
import {wordCatalogProof} from './word-document-requests.mjs';
import {MAX_CATALOGUE_PAGE_BASE64} from './word-catalogue-limits.mjs';
import {wordSessionPlaceholder} from './preview-images.mjs';
import {performance} from 'node:perf_hooks';

const MAX_BLOB=16*1024*1024,MAX_ENCODED=4*Math.ceil(MAX_BLOB/3);
const MAX_SESSIONS=64,MAX_RECEIPTS=256,TTL=20*60*1000,MAX_UINT64=18446744073709551615n;
const UNCLAIMED_OPEN_GRACE=120_000;
const sessions=new Map();
// Small acknowledgement receipts contain no formula, PDF or private file path.
const receipts=new Map();
const documentSnapshots=new Map();let snapshotBytes=0;
const inflateContext=promisify(inflateRaw),MAX_COMPRESSED_CONTEXT=34_000_000;
const MAX_LEGACY_CATALOGUE_BYTES=1_500_000,MAX_CATALOGUE_PARTS=256,MAX_CATALOGUE_ROWS=256;
// Opt-in, content-free timings. Never emit document names, paths, tickets,
// identities or formula data, and never let diagnostics affect a session.
function timing(event){
 if(process.env.EQUATIONLAB_HOST_TRACE!=='1')return;
 try{process.stderr.write(JSON.stringify({event:'word-native-timing',...event})+'\n');}catch{}
}
// One catalogue parser and at most two full inspections. A worker belongs
// exclusively to a job until its reply (or until exit on cancellation).
const catalogueWorkers=new Set(),snapshotWorkers=new Set();
function idleWorker(slot){
 slot.worker.unref();
 slot.timer=setTimeout(()=>{
  slot.closing=true;
  void slot.worker.terminate();
 },30_000);
 slot.timer.unref();
}
function workerSlot(pool){
 for(const slot of pool)if(!slot.closing&&!slot.job)return slot;
 if(pool.size>=(pool===catalogueWorkers?1:2))return null;
 const worker=new Worker(new URL('./word-snapshot-worker.mjs',import.meta.url),{execArgv:[]});
 const slot={worker,job:null,closing:false};
 pool.add(slot);
 worker.on('message',result=>{
  if(slot.closing)return;
  slot.job.finish(result.error?Error(result.error):null,result);
 });
 worker.on('error',error=>{slot.closing=true;slot.job?.finish(error);});
 worker.on('exit',()=>{
  clearTimeout(slot.timer);pool.delete(slot);slot.closing=true;
  slot.job?.finish(Error('Word document loading worker exited'));
 });
 idleWorker(slot);
 return slot;
}
function snapshotWorker(data,signal){
 if(signal?.aborted)throw Error('Word document loading request is no longer current');
 const slot=workerSlot(data.cataloguePart!==undefined?catalogueWorkers:snapshotWorkers);
 if(!slot)throw busyError('Word document loading is busy');
 clearTimeout(slot.timer);slot.worker.ref();
 return new Promise((resolve,reject)=>{
  const abort=()=>{
   slot.closing=true;
   void slot.worker.terminate();
   finish(Error('Word document loading request is no longer current'));
  };
  function finish(error,result){
   signal?.removeEventListener('abort',abort);
   slot.job=null;
   if(!slot.closing)idleWorker(slot);
   if(error)reject(error);
   else resolve(result);
  }
  slot.job={finish};
  signal?.addEventListener('abort',abort,{once:true});
  try{slot.worker.postMessage(data);}catch(error){finish(error);}
 });
}
function wipeSnapshot(snapshot){
 snapshot?.bytes?.fill(0);
 snapshot?.projection?.fill(0);
}
async function buildSnapshot(value,signal){
 if(value.encoding==='parts-deflate-base64')return snapshotWorker({parts:value.ooxml},signal);
 let xml=value.ooxml;
 if(value.encoding==='deflate-base64'){
  const packed=Buffer.from(xml,'base64');
  if(!packed.length||packed.length>MAX_COMPRESSED_CONTEXT||packed.toString('base64')!==xml)throw Error('Invalid compressed Word document context');
  let expanded;
  try{expanded=await inflateContext(packed,{maxOutputLength:MAX_FLAT_OPC_BYTES});xml=new TextDecoder('utf-8',{fatal:true}).decode(expanded);}
  catch{throw Error('Invalid or oversized compressed Word document context');}
  finally{packed.fill(0);expanded?.fill(0);}
 }
 const conversionStart=performance.now(),saved=value.encoding==='docx-base64';
 if(!saved&&(sessions.size||opening.size>1))return snapshotWorker({xml},signal);
 // Overlap worker startup with bounded ZIP validation for large documents.
 if(saved&&xml.length>512*1024&&sessions.size)workerSlot(snapshotWorkers);
 const bytes=saved?await checkedWordSnapshotZip(xml):await fromFlatOpc(xml,{wordSnapshot:true});
 const inspectStart=performance.now();
 try{
  // A host repack can change the compressed input without changing a single
  // checked part. Reuse the normalized snapshot only after full ZIP validation.
  if(saved&&documentSnapshots.size){
   const contentHash=hash(bytes);
   for(const prior of documentSnapshots.values())if(prior.sourceSha256===contentHash){
    return {...prior,bytes,projection:Buffer.from(prior.projection),conversionMs:inspectStart-conversionStart,inspectMs:0};
   }
  }
  // With no live ticket there is no save to interrupt. Avoid creating a
  // second JS runtime for that first open. Never run a competing cold index
  // on the service event loop while another editor can submit.
  const result=sessions.size||opening.size>1
   ?await snapshotWorker({bytes},signal):await inspectWordSnapshot(bytes);
  return {...result,bytes,conversionMs:inspectStart-conversionStart,inspectMs:performance.now()-inspectStart};
 }catch(error){bytes.fill(0);throw error;}
}
const pendingSnapshots=new Map();
async function snapshot(value,signal){
 const started=performance.now();
 const key=createHash('sha256').update(value.encoding??'xml').update('\0').update(value.ooxml).digest('hex');
 let cached=documentSnapshots.get(key);
 const cacheHit=!!cached;
 if(cached){
  // Reopening the active document should not evict it ahead of colder stages.
  documentSnapshots.delete(key);documentSnapshots.set(key,cached);
 }else{
  // A cancellable enrichment must never terminate another session's parse.
  let pending=!signal&&pendingSnapshots.get(key);
  if(!pending){
   pending=buildSnapshot(value,signal);
   if(!signal){
    pendingSnapshots.set(key,pending);
    pending.finally(()=>pendingSnapshots.delete(key)).catch(()=>{});
   }
  }
  cached=await pending;
  if(signal?.aborted){wipeSnapshot(cached);throw Error('Word document loading request is no longer current');}
  const size=cached.bytes.length+cached.projection.length;
  if(!documentSnapshots.has(key)&&size<=32*1024*1024){
   documentSnapshots.set(key,{...cached,size});snapshotBytes+=size;
   while(documentSnapshots.size>4||snapshotBytes>32*1024*1024){
    const oldest=documentSnapshots.keys().next().value,item=documentSnapshots.get(oldest);
    documentSnapshots.delete(oldest);snapshotBytes-=item.size;wipeSnapshot(item);
   }
  }
 }
 timing({phase:'snapshot',cacheHit,encoding:value.encoding??'xml',conversionMs:cacheHit?0:cached.conversionMs,inspectMs:cacheHit?0:cached.inspectMs,totalMs:performance.now()-started,objects:cached.count,bytes:cached.bytes.length});
 // Each stage owns the two byte arrays it wipes. Index rows are immutable.
 return {...cached,bytes:Buffer.from(cached.bytes),projection:Buffer.from(cached.projection)};
}
const queues=new Map();
let queued=0;
const operations=new Set(['native-open','native-insert-open','native-insert-verify','native-poll','native-read','native-complete','native-cancel','native-ack','native-status','native-navigate','native-enrich','native-enrich-request','native-catalogue-part','native-rebind','native-rebind-request']);
const ACK_CONFIRMATION_TIMEOUT=60_000;
const INSERTION_TARGET_CHECK_TIMEOUT=5_000;
const MAX_POLL_WAITERS=8;
function busyError(message){return Object.assign(Error(message),{code:'NATIVE_BUSY'});}

// Only opens share the capacity reservation queue (null). Every other
// operation, including expiry, is ordered with the reads/writes of its own
// ticket. A blocked write or recursive cleanup cannot hold up another editor.
function serial(ticket,task){
 if(queued>=32)return Promise.reject(busyError('Native session service is busy'));
 queued++;
 const result=(queues.get(ticket)??Promise.resolve()).then(task);
 const tail=result.catch(()=>{});
 queues.set(ticket,tail);
 return result.finally(()=>{
  if(queues.get(ticket)===tail)queues.delete(ticket);
  queued--;
 });
}
function uint64(value){
 if(typeof value!=='string'||!/^(?:0|[1-9]\d{0,19})$/.test(value)||BigInt(value)>MAX_UINT64)throw Error('Invalid native session identifier');
 return value;
}
function request(operation,body){
 if(!operations.has(operation))throw Error('Unknown native session operation');
 if(!body||typeof body!=='object'||Array.isArray(body))throw Error('Invalid native session request');
 body={...body};
 for(const key of ['document','target','layout','numbering','anchor','ownerAnchor'])if(body[key]&&typeof body[key]==='object'&&!Array.isArray(body[key]))body[key]={...body[key]};
 if(body.document?.insertionAfter&&typeof body.document.insertionAfter==='object')body.document.insertionAfter={...body.document.insertionAfter};
 if(body.numbering?.context&&typeof body.numbering.context==='object')body.numbering.context={...body.numbering.context};
 const allowed=operation==='native-open'?['session','native','acknowledgement','host','numberingSupport','numberingContextSupport','numberingExistingSupport','document','ownerAnchor']:operation==='native-insert-open'?['session','acknowledgement','host','numberingContextSupport','insertionTargetCheckSupport','document','layout']:operation==='native-complete'?['ticket','session','native','pdf','width','height','target','docx','numbering','renderedDocumentScope','renderedDocumentSnapshot']:operation==='native-enrich'?['ticket','session','document','initialSnapshot','failed']:operation==='native-rebind'?['ticket','session','document','anchor','failed','reason','numberingSupport','numberingContextSupport','numberingExistingSupport']:operation==='native-rebind-request'?['ticket','session','start']:operation==='native-catalogue-part'?['ticket','session','initialSnapshot','snapshot','ordinal','ooxml','encoding']:operation==='native-enrich-request'?['ticket','session','catalogueCount']:operation==='native-status'?['ticket','session','waitForAck']:operation==='native-ack'?['ticket','session','ok','uncertain','numberingLocal','reason']:operation==='native-read'?['ticket','session','verifyOnly']:operation==='native-navigate'?['ticket','index']:operation==='native-poll'?['ticket','session','insertionReplay','insertionTargetCheck','waitMs','documentClaimed']:['ticket','session'];
 if(Object.keys(body).some(key=>!allowed.includes(key)))throw Error('Invalid native session request fields');
 if(body.renderedDocumentScope==='none'&&Object.hasOwn(body,'renderedDocumentSnapshot')&&body.renderedDocumentSnapshot!==null)throw Error('Invalid Word rendered document snapshot');
 if(Object.hasOwn(body,'verifyOnly')&&body.verifyOnly!==true)throw Error('Invalid native session verification');
 if(Object.hasOwn(body,'start')&&body.start!==true)throw Error('Invalid Word document rebind request');
 if(Object.hasOwn(body,'waitForAck')&&body.waitForAck!==true)throw Error('Invalid native receipt wait');
 if(Object.hasOwn(body,'documentClaimed')&&body.documentClaimed!==true)throw Error('Invalid Word document claim');
 if(Object.hasOwn(body,'waitMs')&&(!Number.isSafeInteger(body.waitMs)||body.waitMs<0||body.waitMs>5000))throw Error('Invalid native poll waitMs');
 if(body.host!==undefined&&!['word','powerpoint'].includes(body.host))throw Error('Invalid native session host');
 if(Object.hasOwn(body,'insertionReplay')&&(body.insertionReplay!==true||body.session===undefined))throw Error('Invalid Word insertion delivery request');
 if(Object.hasOwn(body,'insertionTargetCheck')){
  const check=body.insertionTargetCheck;
  if(!check||Object.keys(check).length!==2||!Object.hasOwn(check,'nonce')||!Object.hasOwn(check,'valid')||
     typeof check.nonce!=='string'||!/^[a-f0-9]{64}$/.test(check.nonce)||typeof check.valid!=='boolean'||body.session===undefined)throw Error('Invalid Word insertion target check');
  body.insertionTargetCheck={nonce:check.nonce,valid:check.valid};
 }
 if(operation==='native-open'||operation==='native-insert-open')uint64(body.session);
 else{
  if(typeof body.ticket!=='string'||!/^[a-f0-9]{64}$/.test(body.ticket))throw Error('Invalid native session ticket');
  if(body.session!==undefined)uint64(body.session);
 }
 return body;
}
function markReceiptDelivered(receipt,now){
 receipt.state='delivered';
 receipt.deliveredAt=now;
 // A host may disappear without polling status or acknowledging the fragment.
 receipt.expires=now+ACK_CONFIRMATION_TIMEOUT+TTL;
}
function finalizeReceipt(receipt,state,now){
 if(receipt.state===state)return;
 receipt.state=state;
 receipt.finishWait?.();
 receipt.expires=now+TTL;
 if(state==='committed'||state==='failed')receipt.protectedUntil=now+ACK_CONFIRMATION_TIMEOUT;
}
function hasReceiptCapacity(now){
 // Reserve a slot for each open acknowledged edit before it completes.
 const reserved=[...opening.values()].filter(slot=>slot.acknowledgement).length+
  [...sessions.values()].filter(entry=>entry.acknowledgement&&entry.state==='editing').length;
 if(receipts.size+reserved<MAX_RECEIPTS)return true;
 // Keep pending results and protect final results during the App's status
 // window and the native host's retries, even under receipt pressure.
 for(const [ticket,receipt] of receipts){
  if(receipt.protectedUntil!==undefined&&receipt.protectedUntil<=now)receipts.delete(ticket);
  if(receipts.size+reserved<MAX_RECEIPTS)return true;
 }
 return false;
}
function blob(value){
 if(typeof value!=='string'||!value.length||value.length>MAX_ENCODED||value.length%4||!/^[A-Za-z0-9+/]*={0,2}$/.test(value))throw Error('Invalid or oversized base64 payload');
 const bytes=Buffer.from(value,'base64');
 if(!bytes.length||bytes.length>MAX_BLOB||bytes.toString('base64')!==value){bytes.fill(0);throw Error('Invalid or oversized base64 payload');}
 return bytes;
}
function nativeBlob(value){
 const bytes=blob(value);let parsed;
 try{parsed=parseNative(bytes);return bytes;}catch{bytes.fill(0);throw Error('Invalid Equation Native payload');}
 finally{if(parsed){parsed.header.fill(0);parsed.data.fill(0);}}
}
function pdfBlob(value){
 const bytes=blob(value);
 if(!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(bytes.subarray(0,10).toString('ascii'))){bytes.fill(0);throw Error('Invalid PDF header');}
 return bytes;
}
function extent(value){
 if(!Number.isInteger(value)||value<=0||value>2147483647)throw Error('Invalid HIMETRIC extent');
 return value;
}
async function removeStage(entry){
 if(!entry.directory)return;
 try{await rm(entry.directory,{recursive:true,force:true});}catch{throw Error('Native session staging cleanup failed');}
 entry.directory=null;entry.path=null;
}
function revokeRebind(entry,reason=null){
 clearTimeout(entry.rebindTimer);
 entry.rebindDeadline=null;
 entry.rebindGeneration=(entry.rebindGeneration??0)+1;
 entry.rebind?.abort();
 entry.rebind=null;
 entry.rebindRequested=false;
 entry.rebindState=reason?'failed':null;
 entry.rebindReason=reason;
}
function checkRebindDeadline(entry){
 if(entry.rebindDeadline&&Date.now()>=entry.rebindDeadline)revokeRebind(entry,'timeout');
}
function stopEnrichment(entry){
 entry.enrichment?.abort();
 entry.enrichment=null;
 revokeRebind(entry);
 stopCataloguePreview(entry);
}
function stopCataloguePreview(entry){
 entry.cataloguePreview?.controller?.abort();
 entry.cataloguePreview=null;
}
function wipe(entry){
 stopEnrichment(entry);
 finishInsertionTargetCheck(entry,false);
 wipeSnapshot(entry.document);entry.document=null;
 entry.native?.fill(0);entry.result?.native?.fill(0);entry.result?.pdf?.fill(0);entry.result?.docx?.fill(0);
 entry.native=null;entry.result=null;
}
async function discard(entry){
 wakePolls(entry);
 // Keep the entry until filesystem cleanup succeeds, so a subsequent request
 // can retry instead of abandoning an untracked private staging directory.
 if(entry.directory)await removeStage(entry);
 clearTimeout(entry.timer);wipe(entry);sessions.delete(entry.ticket);
}
async function expireEntry(entry){
 const receipt=receipts.get(entry.ticket);
 if(receipt?.state==='queued')finalizeReceipt(receipt,'failed',Date.now());
 // Expiration wipes owned payloads even if filesystem deletion must be retried.
 wipe(entry);entry.state='expired';await discard(entry);
}
async function expire(ticket){
 const now=Date.now();
 for(const [ticket,receipt] of receipts){
  if(receipt.expires!==null&&receipt.expires<=now){
   receipt.finishWait?.();
   receipts.delete(ticket);
  }else if(receipt.state==='delivered'&&receipt.deliveredAt+ACK_CONFIRMATION_TIMEOUT<=now){
   receipt.state='unconfirmed';
   receipt.finishWait?.();
  }
 }
 for(const entry of sessions.values()){
  if(entry.expires>now)continue;
  if(entry.ticket===ticket){
   try{await expireEntry(entry);}catch{/* The per-entry timer retries. */}
  }else if(!queues.has(entry.ticket)){
   // Reclaim unstaged slots synchronously. A staged directory is always
   // removed by its ticket queue, including when the clock jumps forward.
   if(!entry.directory)void expireEntry(entry);
   else void serial(entry.ticket,()=>expireEntry(entry)).catch(()=>{});
  }
 }
}
function arm(entry){
 const delay=Math.max(1,entry.expires-Date.now());
 entry.timer=setTimeout(()=>{serial(entry.ticket,async()=>{
  if(sessions.get(entry.ticket)!==entry)return;
  if(entry.expires<=Date.now())await expireEntry(entry);else arm(entry);
 }).catch(()=>{
  // No payload, ticket or path is logged. Retry failed private-file cleanup;
  // ordinary requests also retry expiration cleanup before accessing sessions.
  if(sessions.get(entry.ticket)===entry){entry.timer=setTimeout(()=>arm(entry),1000);entry.timer.unref();}
 });},delay);
 entry.timer.unref();
}
function current(body){
 const entry=sessions.get(body.ticket);
 if(!entry||entry.expires<=Date.now()||body.session!==undefined&&body.session!==entry.session)throw Error('Unknown or expired native session');
 // A poll, read or other ticket operation proves the open reply arrived.
 entry.unclaimedUntil=null;
 entry.openIdentity=null;
 return entry;
}
// The entry object is the ticket generation. Recheck after file I/O,
// immediately before publishing a path, replacement snapshot or result.
function checkPublication(body,entry){
 if(current(body)!==entry)throw Error('Unknown or expired native session');
 editing(entry);
}
function editing(entry){if(entry.state!=='editing')throw Error('Native session is no longer editing');}
function waitForPoll(entry,waitMs,signal){
 if(entry.pollWaiters?.size>=MAX_POLL_WAITERS)throw Error('Native session service is busy');
 const waiters=entry.pollWaiters??=new Set();
 return new Promise(resolve=>{
  const timer=setTimeout(finish,Math.min(waitMs,Math.max(1,entry.expires-Date.now())));
  function finish(){
   clearTimeout(timer);
   signal?.removeEventListener('abort',finish);
   waiters.delete(finish);
   resolve();
  }
  waiters.add(finish);
  signal?.addEventListener('abort',finish,{once:true});
 });
}
function wakePolls(entry){
 if(entry.pollWaiters)for(const finish of entry.pollWaiters)finish();
}
function finishInsertionTargetCheck(entry,valid){
 const check=entry.insertionTargetCheck;
 if(!check)return;
 entry.insertionTargetCheck=null;clearTimeout(check.timer);
 check.resolve({verified:valid&&performance.now()<check.deadline});
}
function startInsertionTargetCheck(entry){
 editing(entry);
 if(!entry.insertionTargetCheckSupport)throw Error('Word insertion target verification is unavailable');
 if(entry.insertionTargetCheck)throw Error('Word insertion target verification is already pending');
 const nonce=randomBytes(32).toString('hex'),deadline=performance.now()+INSERTION_TARGET_CHECK_TIMEOUT;
 return new Promise(resolve=>{
  const timer=setTimeout(()=>finishInsertionTargetCheck(entry,false),INSERTION_TARGET_CHECK_TIMEOUT);
  timer.unref?.();
  entry.insertionTargetCheck={nonce,deadline,timer,resolve};
  wakePolls(entry);
 });
}
async function sessionSource(native){
 // This private edit source is never exported to Word. A placeholder lets the
 // normal save path replace the preview without rendering once just to stage it.
 const zip=new JSZip(),r='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
 zip.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
 zip.file('_rels/.rels',`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rDocument" Type="${r}/officeDocument" Target="word/document.xml"/></Relationships>`);
 zip.file('word/document.xml',`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${r}" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:v="urn:schemas-microsoft-com:vml"><w:body><w:p><w:r><w:object><v:shape style="width:1pt;height:1pt"><v:imagedata r:id="rPreview"/></v:shape><o:OLEObject ProgID="Equation.DSMT4" r:id="rNative"/></w:object></w:r></w:p></w:body></w:document>`);
 zip.file('word/_rels/document.xml.rels',`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rNative" Type="${r}/oleObject" Target="embeddings/equation.bin"/><Relationship Id="rPreview" Type="${r}/image" Target="media/placeholder.png"/></Relationships>`);
 zip.file('word/embeddings/equation.bin',wrapNative(native));
 zip.file('word/media/placeholder.png',Buffer.from(wordSessionPlaceholder,'base64'));
 fixSnapshotDates(zip);
 // Tiny, private, single-equation sources are read again immediately. Save
 // the compression/decompression round trip while bounding extra disk use.
 return zip.generateAsync({type:'nodebuffer',compression:native.length<=64*1024?'STORE':'DEFLATE'});
}
async function stageDocument(document,path){
 const options={mode:0o600,flag:'wx'};
 // Finish both writes before publishing or cleaning up a failed attempt.
 const writes=await Promise.allSettled([
  writeFile(path,document.bytes,options),
  writeFile(path+'.snapshot',document.projection,options)
 ]);
 for(const write of writes)if(write.status==='rejected')throw write.reason;
 document.fileId=await fileIdentity(path,true);
 document.path=path;
 wipeSnapshot(document);
 document.bytes=null;
 document.projection=null;
}
async function verifyStage(document){
 if(document?.path&&await fileIdentity(document.path,true)!==document.fileId)throw Error('Word save target equation changed');
}

// Publish the path pair by swapping the in-memory document only after both
// files are ready. Keep the writes outside the ticket queue: a cancellation,
// restart or timeout can invalidate this attempt while I/O is still pending.
async function stageUpgrade(body,entry,document,check,publish){
 const directory=await serial(body.ticket,async()=>{
  checkPublication(body,entry);check();
  await stage(entry);
  checkPublication(body,entry);check();
  return entry.directory;
 });
 const attempt=await mkdtemp(join(directory,'capture-'));
 let published=false;
 try{
  await stageDocument(document,join(attempt,'document.docx'));
  await verifyStage(document);
  return await serial(body.ticket,()=>{
   checkPublication(body,entry);check();
   if(entry.directory!==directory)throw Error('Word document loading request is no longer current');
   const result=publish();
   published=true;
   return result;
  });
 }finally{
  if(!published)await rm(attempt,{recursive:true,force:true});
 }
}
async function stage(entry){
 const started=performance.now();
 if(entry.path){
  const [directory,file]=await Promise.all([lstat(entry.directory),lstat(entry.path)]).catch(()=>{throw Error('Native session staging file is unavailable');});
  if(!directory.isDirectory()||directory.isSymbolicLink()||(directory.mode&0o777)!==0o700||!file.isFile()||file.isSymbolicLink()||(file.mode&0o777)!==0o600)throw Error('Native session staging file is unsafe');
  timing({phase:'stage',reused:true,totalMs:performance.now()-started});return entry.path;
 }
 const document=await sessionSource(entry.native);
 try{
  entry.directory=await mkdtemp(join(tmpdir(),'equationlab-word-native-'));
  await chmod(entry.directory,0o700);
  entry.path=join(entry.directory,'equation.docx');
  await writeFile(entry.path,document,{mode:0o600,flag:'wx'});
  entry.fileId=await fileIdentity(entry.path);
  if(entry.document)await stageDocument(entry.document,join(entry.directory,'document.docx'));
  entry.stageGeneration++;
  timing({phase:'stage',reused:false,totalMs:performance.now()-started});return entry.path;
 }catch{await removeStage(entry);throw Error('Native session staging failed');}
 finally{document.fill(0);}
}

function powerPointDocumentMetadata(value){
 if(value===undefined)return null;
 const allowed=new Set(['name','identity','requestId','slideId','slideIndex','shapeId','slideWidthPt100','slideHeightPt100','activationMatch']);
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.has(k)))throw Error('PowerPoint sessions do not accept Word document or numbering options');
 const out={};
 if(value.name!==undefined){
  if(typeof value.name!=='string'||value.name.length>256)throw Error('PowerPoint sessions do not accept Word document or numbering options');
  const name=value.name.replace(/[\x00-\x1f\x7f]/g,'').trim();
  if(name)out.name=name;
 }
 if(value.identity!==undefined){
  if(typeof value.identity!=='string'||value.identity.length<3||value.identity.length>1024||!value.identity.startsWith('ppt:')||/[\x00-\x1f\x7f]/.test(value.identity))throw Error('Invalid PowerPoint document identity');
  out.identity=value.identity;
 }
 if(value.requestId!==undefined){
  if(typeof value.requestId!=='string'||!/^[0-9a-f]{64}$/.test(value.requestId))throw Error('Invalid PowerPoint activation request id');
  out.requestId=value.requestId;
 }
 if(value.slideId!==undefined){
  if(!Number.isSafeInteger(value.slideId)||value.slideId<1||value.slideId>2147483647)throw Error('Invalid PowerPoint slide id');
  out.slideId=value.slideId;
 }
 if(value.slideIndex!==undefined){
  if(!Number.isSafeInteger(value.slideIndex)||value.slideIndex<1||value.slideIndex>100000)throw Error('Invalid PowerPoint slide index');
  out.slideIndex=value.slideIndex;
 }
 if(value.shapeId!==undefined){
  if(!Number.isSafeInteger(value.shapeId)||value.shapeId<1||value.shapeId>2147483647)throw Error('Invalid PowerPoint shape id');
  out.shapeId=value.shapeId;
 }
 if(value.slideWidthPt100!==undefined){
  if(!Number.isSafeInteger(value.slideWidthPt100)||value.slideWidthPt100<100||value.slideWidthPt100>10000000)throw Error('Invalid PowerPoint slide width');
  out.slideWidthPt100=value.slideWidthPt100;
 }
 if(value.slideHeightPt100!==undefined){
  if(!Number.isSafeInteger(value.slideHeightPt100)||value.slideHeightPt100<100||value.slideHeightPt100>10000000)throw Error('Invalid PowerPoint slide height');
  out.slideHeightPt100=value.slideHeightPt100;
 }
 if(value.activationMatch!==undefined){
  if(!['verified','fuzzy','sha-mismatch','unverified'].includes(value.activationMatch))throw Error('Invalid PowerPoint activation verification state');
  out.activationMatch=value.activationMatch;
 }
 return Object.keys(out).length?out:null;
}

async function documentContext(value,native,insertion=false,signal){
 if(value===undefined)return null;
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['ooxml','encoding','index','name','identity','snapshot','count','scope','insertionAfter','numberingRevision'].includes(k))||value.scope!==undefined&&!['selection','insertion'].includes(value.scope)||value.encoding!==undefined&&!['deflate-base64','docx-base64','parts-deflate-base64'].includes(value.encoding)||typeof value.ooxml!=='string'||value.ooxml.length>(value.encoding?4*Math.ceil(MAX_COMPRESSED_CONTEXT/3):30_000_000)||!Number.isInteger(value.index)||value.index<(insertion?-1:0)||value.index>10000||typeof value.name!=='string'||value.name.length>512||value.count!==undefined&&(!Number.isSafeInteger(value.count)||value.count<0||value.count>10000))throw Error('Invalid Word document context');
 if(value.identity!==undefined&&(typeof value.identity!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value.identity)))throw Error('Invalid Word document identity');
 if(value.snapshot!==undefined&&!(Number.isSafeInteger(value.snapshot)&&value.snapshot>0)&&!(typeof value.snapshot==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value.snapshot)))throw Error('Invalid Word document snapshot');
 if(value.numberingRevision!==undefined&&(!value.identity||!value.snapshot||!Number.isSafeInteger(value.numberingRevision)||value.numberingRevision<0||value.numberingRevision>2147483646))throw Error('Invalid Word document numbering revision');
 const partial=value.scope!==undefined,insertionPartial=value.scope==='insertion';
 if(partial&&(!value.identity||!value.snapshot||!Number.isSafeInteger(value.count)||insertionPartial!==insertion||(!insertionPartial&&(!value.count||value.index>=value.count))||insertionPartial&&value.index!==-1))throw Error('Invalid partial Word document context');
 const nativeDigest=insertion?null:createHash('sha256').update(native).digest('hex');
 const cached=await snapshot(value,signal);
 try{
 const selected=insertion&&value.index===-1?null:cached.objects[partial?0:value.index];
 if(value.insertionAfter!==undefined){
  const target=value.insertionAfter,object=cached.objects[insertionPartial?0:target?.index];
  if(!insertion||!target||Object.keys(target).length!==2||!Number.isInteger(target.index)||target.index<0||target.index>=(value.count??cached.count)||!/^[a-f0-9]{64}$/.test(target.nativeSha256||'')||!object?.mainDocument||object.error||object.nativeSha256!==target.nativeSha256)throw Error('Word insertion anchor no longer matches the selected equation');
 }
 // Word binds cursor insertions to a retained, collapsed Range. ELINS1's
 // WordOpenXML may include neighbouring equations, which are never targets.
 // For ELFILE1, even the main XML part can contain more (e.g. text boxes)
 // or fewer OLE records than the live body's supported InlineShapes.
 const cursor=insertion&&value.index===-1&&value.insertionAfter===undefined;
 const fragmentCount=cursor?0:1;
 const countMismatch=partial?cached.count!==fragmentCount||cached.objects.length!==fragmentCount:value.count!==undefined&&value.count!==cached.count;
 if(countMismatch){
  const cursorCapture=cursor&&(partial?value.encoding===undefined||value.encoding==='deflate-base64':value.encoding==='docx-base64');
  if(!cursorCapture)throw Error('Saved Word snapshot equation count does not match the live document');
  timing({phase:'insertion-cursor-context',partial,liveCount:value.count,mainCount:cached.count,objects:cached.objects.length});
 }
 if(insertion){if(value.index!==-1)throw Error('Invalid insertion document index');}
 else if(!selected||selected.mainDocument!==true||selected.error||selected.nativeSha256!==nativeDigest)throw Error('Word document context does not match the activated equation');
 const savedSha256=!insertion&&!partial&&value.identity&&value.snapshot&&cached.count>20&&value.encoding==='docx-base64'
  ?cached.sourceSha256:null;
 return {bytes:cached.bytes,projection:cached.projection,sourceSha256:cached.sourceSha256,projectionSha256:cached.projectionSha256,objects:cached.objects,index:partial&&!insertion?0:value.index,position:value.index,partial,scope:value.scope??null,loadState:partial?'pending':'available',name:value.name,count:partial?value.count:cached.count,identity:value.identity??null,snapshot:value.snapshot??null,insertionAfter:value.insertionAfter?{...value.insertionAfter}:null,path:null,numberingRevision:value.numberingRevision,mainStoryOnly:value.encoding==='parts-deflate-base64',savedSha256};
 }catch(error){wipeSnapshot(cached);throw error;}
}

function insertionLayout(value){
 const allowed=new Set(['mode','numberFormat','chapter','section','equation','contextEstablished']);
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.has(k))||typeof value.mode!=='string')throw Error('Invalid insertion layout');
 const modes={'inline':'inline','display':'display','right-numbered':'numbered-right','left-numbered':'numbered-left','numbered-right':'numbered-right','numbered-left':'numbered-left'};
 const mode=modes[value.mode];if(!mode)throw Error('Invalid insertion layout mode');
 const numberFormat=value.numberFormat??'(#E1)',chapter=value.chapter??1,section=value.section??1,equation=value.equation??1;
 if(typeof numberFormat!=='string'||numberFormat.length>128)throw Error('Invalid insertion number format');
 for(const [name,n] of Object.entries({chapter,section,equation}))if(!Number.isSafeInteger(n)||n<1||n>32767)throw Error(`Invalid insertion ${name}`);
 // Use the same number-format grammar as DOCX generation.
 previewNumberFormat(numberFormat,{chapter,section,equation});
 if(value.contextEstablished!==undefined&&typeof value.contextEstablished!=='boolean')throw Error('Invalid insertion counter context');
 return {mode,numberFormat,chapter,section,equation,...value.contextEstablished!==undefined?{contextEstablished:value.contextEstablished}:{}};
}

// This status is deliberately limited to protocol state and counters. It has no
// document title, path, formula bytes or ticket and can be retained in QA logs.
function contextStatus(document){
 return document?{state:document.partial?'loading':'available',reason:document.partial?(document.scope==='insertion'?'insertion-captured':'selection-captured'):document.identity?'captured':'legacy-capture',identity:document.identity,snapshot:document.snapshot,count:document.count,index:document.position}:{state:'missing',reason:'not-captured',identity:null,snapshot:null,count:0,index:null};
}
function checkRenderedDocument(entry,{renderedDocumentScope:scope,renderedDocumentSnapshot:snapshot}){
 if(scope===undefined&&snapshot===undefined)return; // Legacy clients and operations without a Word render.
 const document=entry.document;
 if(scope==='none'&&!document&&!entry.insertion)return;
 const selectionUpgraded=scope==='selection'&&!document?.partial&&entry.selectionSnapshot!=null&&snapshot===entry.selectionSnapshot;
 if(document?.path&&(scope==='none'||selectionUpgraded)){
  // The HTTP service forwards only the message. Reserve this exact code for
  // renders rejected before queueing after a rebind or selection upgrade.
  throw Object.assign(Error('SNAPSHOT_UPGRADED'),{code:'SNAPSHOT_UPGRADED',statusCode:409,submissionState:'rejected'});
 }
 if(entry.insertion||!document?.path||scope!==(document.scope??'full')||snapshot!==(document.snapshot??document.path)){
  throw Error('Word rendered document snapshot does not match the editing session');
 }
}
function saveTarget(value,document,numbering){
 if(value===undefined)return null;
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['index','expectedNativeSha256','documentIdentity'].includes(k))||!Number.isInteger(value.index)||value.index<0||typeof value.expectedNativeSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.expectedNativeSha256)||typeof value.documentIdentity!=='string')throw Error('Invalid Word save target');
 if(!document?.identity||document.partial&&numbering?.existingRevision===undefined||value.documentIdentity!==document.identity)throw Error('Word save target document does not match the editing session');
 checkExistingWordNumberingTarget(numbering,document,value);
 const selected=document.objects[document.partial?document.index:value.index];
 if(value.index>=document.count||!selected||selected.mainDocument!==true||selected.error||selected.nativeSha256!==value.expectedNativeSha256)throw Error('Word save target equation does not match the document snapshot');
 return {index:value.index,expectedNativeSha256:value.expectedNativeSha256,documentIdentity:document.identity};
}
function saveNumbering(value,target,entry){
 return checkedWordNumbering(value,{supported:!entry.insertion&&entry.numberingSupport,contextSupported:entry.numberingContextSupport,existingSupported:entry.numberingExistingSupport&&entry.acknowledgement,target});
}

function checkEditableNative(native){
 const {data,header,parsed}=parseNative(native);
 try{nativeLatex(parsed);}finally{data.fill(0);header.fill(0);}
}

function checkNativeReplacement(original,native){
 try{checkEditableNative(original);}
 catch(error){
  if(error.code!=='native-layout'||original.length!==native.length)throw error;
  // The protocol carries raw Native bytes, not a trusted operation name.
  // Replay just the character substitutions and require a byte-for-byte
  // match, including offsets, font positions and all other records.
  const source=parseNative(original);
  try{
   nativePreservingLatex(source.parsed);
   const replacements={};
   for(const {offset,code} of characters(source.parsed)){
    const value=native.readUInt16LE(28+offset);
    if(value!==code)replacements[offset]=String.fromCharCode(value);
   }
   const replay=editCharacters(wrapNative(original),replacements);
   if(!inspectOle(replay).native.equals(native))throw error;
  }finally{source.header.fill(0);source.data.fill(0);}
  return;
 }
 if(!original.equals(native))checkEditableNative(native);
}

async function checkEditableCompletion(entry,target,native){
 const document=entry.document;
 await verifyStage(document);
 // saveTarget already bound the requested index, main story and Native SHA.
 // The immutable index records nativeLatex's editability verdict from the
 // same OLE. A protected original cannot be replaced even by a valid Native.
 if(target&&target.expectedNativeSha256!==createHash('sha256').update(entry.native).digest('hex')){
  const original=document.objects[target.index];
  if(!original.previewError)return checkEditableNative(native);
  // For a different protected sidebar row, recover its exact stream from
  // the bound private snapshot. Never trust caller-supplied source bytes.
  const bytes=document.bytes??await readDocxFile(document.path,{noFollow:true});
  try{
   if(hash(bytes)!==document.sourceSha256)throw Error('Word save target equation changed');
   const ole=await (await JSZip.loadAsync(bytes)).file(original.path).async('nodebuffer');
   const source=inspectOle(ole).native;
   if(hash(source)!==target.expectedNativeSha256)throw Error('Word save target equation changed');
   checkNativeReplacement(source,native);
  }finally{if(!document.bytes)bytes.fill(0);}
 }else{
  checkNativeReplacement(entry.native,native);
 }
}

async function previewCataloguePart(body){
 const compressed=body.encoding==='deflate-base64';
 if(body.session===undefined||!Number.isSafeInteger(body.snapshot)||body.snapshot<=0||body.snapshot>0x7fffffff||
    !Number.isSafeInteger(body.ordinal)||body.ordinal<0||body.ordinal>=MAX_CATALOGUE_PARTS||
    !compressed&&body.encoding!==undefined||typeof body.ooxml!=='string'||!body.ooxml.length||
    body.ooxml.length>(compressed?MAX_CATALOGUE_PAGE_BASE64:MAX_LEGACY_CATALOGUE_BYTES)||
    !compressed&&Buffer.byteLength(body.ooxml)>MAX_LEGACY_CATALOGUE_BYTES)throw Error('Invalid Word catalogue part');
 const job=await serial(body.ticket,async()=>{
  await expire(body.ticket);
  const entry=current(body),old=entry.document;
  if(entry.state!=='editing'||!entry.catalogueRequested||old?.scope!=='selection'||old.loadState!=='pending'||
     old.snapshot!==body.initialSnapshot||old.snapshot===body.snapshot)throw Error('Word catalogue preview no longer matches its session');
  const preview=entry.cataloguePreview??={snapshot:body.snapshot,ordinal:0,rows:[],controller:null};
  if(preview.snapshot!==body.snapshot||preview.ordinal!==body.ordinal||preview.controller||preview.failed)throw Error('Word catalogue preview part is out of order');
  if(preview.rows.length>=MAX_CATALOGUE_ROWS)return null;
  const controller=new AbortController();
  entry.documentClaimed=true;
  preview.controller=controller;
  return {entry,old,preview,controller};
 });
 if(!job)return {ok:true,more:false};
 const {entry,old,preview,controller}=job;
 try{
  const {rows}=await snapshotWorker({cataloguePart:body.ooxml,compressed},controller.signal);
  return await serial(body.ticket,async()=>{
   if(entry.document!==old||entry.cataloguePreview!==preview||entry.state!=='editing')throw Error('Word catalogue preview no longer matches its session');
   const start=preview.rows.length;
   const owner=rows[old.position-start];
   if(start+rows.length>old.count||owner&&owner.nativeSha256!==old.objects[0]?.nativeSha256)throw Error('Word catalogue preview does not match the captured equation');
   preview.rows.push(...rows.slice(0,MAX_CATALOGUE_ROWS-start));
   preview.ordinal++;
   timing({phase:'catalogue-preview',objects:preview.rows.length});
   return {ok:true,more:preview.rows.length<Math.min(old.count,MAX_CATALOGUE_ROWS)};
  });
 }catch(error){
  if(controller.signal.aborted)return {ok:true,more:false,state:'superseded'};
  // A missing page breaks positional alignment for subsequent pages. Keep
  // already decoded rows visible and let the complete snapshot replace them.
  preview.failed=true;
  throw error;
 }finally{preview.controller=null;}
}

async function enrichDocument(body){
 // Reserve the existing session before conversion, then release the queue so
 // save, cancellation and other Word sessions can proceed while we build it.
 const job=await serial(body.ticket,async()=>{
  await expire(body.ticket);
  const entry=current(body),old=entry.document;
  editing(entry);
  if(!old?.partial||body.session!==entry.session||body.initialSnapshot!==old.snapshot)throw Error('Word document loading request is no longer current');
  if(body.failed===true&&body.document===undefined){
   stopEnrichment(entry);old.loadState='failed';entry.documentRequested=false;entry.documentClaimed=false;return null;
  }
  if(old.loadState!=='pending'||entry.enrichment)throw Error('Word document loading request is no longer current');
  if(body.failed!==undefined||!body.document||body.document.scope!==undefined||body.document.identity!==old.identity||body.document.index!==old.position||body.document.snapshot===old.snapshot)throw Error('Word document loading target does not match the editing session');
  if(entry.insertion){
   const after=body.document.insertionAfter,previous=old.insertionAfter;
   if(!!after!==!!previous||previous&&(after.index!==previous.index||after.nativeSha256!==previous.nativeSha256))throw Error('Word insertion loading anchor does not match the editing session');
  }
  const controller=new AbortController();
  entry.documentClaimed=true;
  entry.enrichment=controller;
  // Start validation before leaving the reserved slot so the original Native
  // hash is taken before a queued cancellation can wipe the formula bytes.
  const full=documentContext(body.document,entry.native,entry.insertion,controller.signal);
  void full.catch(()=>{});
  return {entry,old,controller,full};
 });
 if(!job)return {ok:true};
 const {entry,old,controller}=job;
 let full;
 try{
  full=await job.full;
  // Unlike a cursor-only open, an upgrade must prove the same live count
  // and supply exactly that many main-document rows.
  if(full.count!==old.count||body.document.count!==undefined&&body.document.count!==old.count)throw Error('Word document changed while loading the formula list');
  return await stageUpgrade(body,entry,full,()=>{
   if(entry.document!==old||entry.enrichment!==controller)throw Error('Word document loading request is no longer current');
  },()=>{
   stopCataloguePreview(entry);
   if(old.scope==='selection')entry.selectionSnapshot=old.snapshot;
   wipeSnapshot(old);entry.document=full;entry.stageGeneration++;entry.documentRequested=false;entry.documentClaimed=false;
   return {ok:true};
  });
 }finally{
  wipeSnapshot(full);
  if(entry.enrichment===controller)entry.enrichment=null;
 }
}

/** In-memory, local native editing sessions. No networking occurs here; opt-in
 * diagnostics emit content-free stage timings only.
 * path is native-open/native-insert-open/poll/read/complete/cancel, optionally prefixed /api/.
 * Native, PDF and insertion DOCX payloads use canonical standard base64, at most 16 MiB each.
 * PDF validation checks its header, not the full document structure.
 * Optional session on ticket operations must match the original uint64 string.
 * A final legacy poll consumes state once. Replay-capable insertion hosts
 * receive the same fragment until acknowledgement or the delivery deadline.
 * Existing-formula edits stage/replace only Equation Native; insertion sessions
 * return one checked DOCX fragment for the native Word core to insert at its live range.
 */
function parseOwnerAnchor(value,label='owner anchor'){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error(`Invalid ${label}`);
 if(Object.keys(value).some(key=>!['identity','snapshot','index'].includes(key)))throw Error(`Unexpected field in ${label}`);
 const {identity,snapshot,index}=value;
 if(typeof identity!=='string'||!identity.length||identity.length>1024||/[\u0000-\u001f\u007f]/.test(identity))throw Error(`Invalid ${label} identity`);
 if(!Number.isSafeInteger(snapshot)||snapshot<=0||snapshot>0x7fffffff)throw Error(`Invalid ${label} snapshot`);
 if(!Number.isSafeInteger(index)||index<0||index>100000)throw Error(`Invalid ${label} index`);
 return {identity,snapshot,index};
}

async function rebindDocument(body){
 const job=await serial(body.ticket,async()=>{
  await expire(body.ticket);
  const entry=current(body);
  editing(entry);
  if(entry.host==='powerpoint'||entry.insertion||body.session!==entry.session)throw Error('Word document rebind is only valid for an active Word equation edit');
  if(entry.document)throw Error('Word session already has document context');
  checkRebindDeadline(entry);
  if(entry.rebindReason==='timeout')throw Error('Word document rebind request is no longer current');
  if(body.failed===true&&body.document===undefined){
   const reason=typeof body.reason==='string'&&/^[a-z0-9][a-z0-9_-]{0,63}$/.test(body.reason)?body.reason:'capture-failed';
   revokeRebind(entry,reason);
   return null;
  }
  if(entry.rebind)throw Error('Word document rebind is already in progress');
  if(body.failed!==undefined||!body.document||body.document.scope!==undefined||!body.document.identity||body.document.snapshot===undefined)throw Error('Word document rebind requires a verified document identity and snapshot');
  if(!entry.ownerAnchor){
   entry.rebindRequested=false;entry.rebindState='failed';entry.rebindReason='missing-anchor';
   throw Error('Word document rebind requires an original equation anchor');
  }
  let anchor;
  try{anchor=parseOwnerAnchor(body.anchor,'rebind anchor');}
  catch(error){revokeRebind(entry,'mismatch');throw error;}
  if(!isDeepStrictEqual(anchor,entry.ownerAnchor)||
     body.document.identity!==entry.ownerAnchor.identity||body.document.index!==entry.ownerAnchor.index||
     String(body.document.snapshot)===String(anchor.snapshot)){
   revokeRebind(entry,'mismatch');
   throw Error('Word document rebind does not match the original equation anchor');
  }
  if(body.numberingSupport!==undefined&&body.numberingSupport!==true)throw Error('Invalid native numbering capability');
  if(body.numberingContextSupport!==undefined&&(body.numberingContextSupport!==true||!body.numberingSupport))throw Error('Invalid native numbering context capability');
  if(body.numberingExistingSupport!==undefined&&(body.numberingExistingSupport!==true||!body.numberingSupport))throw Error('Invalid native existing numbering capability');
  const controller=new AbortController();
  entry.rebind=controller;
  // Cryptographically verify the captured document's active equation against
  // the session's opening Native bytes before attaching document context.
  const bound=documentContext(body.document,entry.native,false,controller.signal);
  void bound.catch(()=>{});
  return {entry,controller,bound,anchor,generation:entry.rebindGeneration,savedPackage:body.document.encoding==='docx-base64',numberingSupport:body.numberingSupport===true,numberingContextSupport:body.numberingContextSupport===true,numberingExistingSupport:body.numberingExistingSupport===true};
 });
 if(!job)return {ok:true};
 const {entry,controller}=job;
 let bound;
 try{
  bound=await job.bound;
  return await stageUpgrade(body,entry,bound,()=>{
   checkRebindDeadline(entry);
   if(entry.document!==null||entry.rebind!==controller||controller.signal.aborted||
      entry.rebindGeneration!==job.generation||!isDeepStrictEqual(entry.ownerAnchor,job.anchor)||
      bound.identity!==job.anchor.identity||bound.index!==job.anchor.index||String(bound.snapshot)===String(job.anchor.snapshot))
    throw Error('Word document rebind request is no longer current');
  },()=>{
   entry.document=bound;entry.stageGeneration++;
   if(job.numberingSupport)entry.numberingSupport=true;
   if(job.numberingContextSupport&&entry.numberingSupport)entry.numberingContextSupport=true;
   if(job.numberingExistingSupport&&entry.numberingSupport)entry.numberingExistingSupport=true;
   revokeRebind(entry);
   return {ok:true,documentContext:contextStatus(bound)};
  });
 }catch(error){
  if(entry.rebind===controller&&!job.savedPackage)revokeRebind(entry,'mismatch');
  throw error;
 }finally{
  wipeSnapshot(bound);
  if(entry.rebind===controller)entry.rebind=null;
 }
}

// Reserve identifiers and limits in the mutation queue, then release it before
// inflating and indexing. In particular a pending save can still be delivered.
const opening=new Map();
async function reserveSessionCapacity(acknowledgement,now){
 const receiptsFull=acknowledgement&&!hasReceiptCapacity(now);
 if(!receiptsFull&&sessions.size+opening.size<MAX_SESSIONS)return;
 // A lost open response leaves no host able to cancel its ticket. Only
 // reclaim untouched Word opens, after the entire reconnect/launch window.
 for(const entry of sessions.values()){
  if(!queues.has(entry.ticket)&&!entry.directory&&entry.state==='editing'&&entry.unclaimedUntil&&entry.unclaimedUntil<=now&&
     (!receiptsFull||entry.acknowledgement)){
   await discard(entry);
   return;
  }
 }
 throw busyError(receiptsFull?'Too many unconfirmed native receipts':'Too many native editing sessions');
}
async function openSession(operation,body,receivedAt){
 const insertion=operation==='native-insert-open',host=body.host??'word',powerpoint=host==='powerpoint';
 if(insertion&&body.acknowledgement!==true)throw Error('Insertion sessions require native acknowledgement');
 if(!insertion&&body.acknowledgement!==undefined&&body.acknowledgement!==true)throw Error('Invalid native acknowledgement capability');
 if(powerpoint&&(body.layout!==undefined||body.ownerAnchor!==undefined||body.numberingSupport!==undefined||body.numberingContextSupport!==undefined||body.numberingExistingSupport!==undefined||body.insertionTargetCheckSupport!==undefined))throw Error('PowerPoint sessions do not accept Word document or numbering options');
 const powerPointDocument=powerpoint?powerPointDocumentMetadata(body.document):null;
 if(body.ownerAnchor!==undefined&&(insertion||body.document!==undefined))throw Error('Word owner anchor is only valid when opening without document context');
 const ownerAnchor=body.ownerAnchor!==undefined?parseOwnerAnchor(body.ownerAnchor,'owner anchor'):null;
 if(!insertion&&body.numberingSupport!==undefined&&body.numberingSupport!==true)throw Error('Invalid native numbering capability');
 if(body.numberingContextSupport!==undefined&&(body.numberingContextSupport!==true||!insertion&&!body.numberingSupport))throw Error('Invalid native numbering context capability');
 if(body.insertionTargetCheckSupport!==undefined&&body.insertionTargetCheckSupport!==true)throw Error('Invalid Word insertion target verification capability');
 if(body.numberingExistingSupport!==undefined&&(body.numberingExistingSupport!==true||!body.numberingSupport))throw Error('Invalid native existing numbering capability');
 // Word retries an ambiguous POST using the same random session. Bind it to
 // every field, independent of JSON key order, without retaining the XML.
 const openIdentity=insertion&&!powerpoint&&typeof body.document?.ooxml==='string'
  ?{...body,document:{...body.document,ooxml:hash(body.document.ooxml)}}:null;
 const {ready}=await serial(null,async()=>{
  timing({phase:'open-queue',operation,queueMs:performance.now()-receivedAt});
  await expire(body.ticket);
  const existing=opening.get(body.session)??[...sessions.values()].find(entry=>entry.session===body.session);
  if(existing){
   if(openIdentity&&isDeepStrictEqual(openIdentity,existing.openIdentity)&&
      (existing.ready||existing.state==='editing'&&existing.unclaimedUntil>Date.now()))return {ready:existing.ready??existing};
   throw Error('Native session already exists');
  }
  if(openIdentity&&[...receipts.values()].some(receipt=>receipt.session===body.session))throw Error('Native session already exists');
  await reserveSessionCapacity(body.acknowledgement,Date.now());
  const slot={acknowledgement:body.acknowledgement===true,openIdentity};
  opening.set(body.session,slot);
  // Return a wrapper so the serial mutation queue never waits for parsing.
  slot.ready=prepareSession(body,{host,insertion,powerPointDocument,ownerAnchor,openIdentity});
  return slot;
 });
 const {ticket,document}=await ready;
 return {ticket,editorUrl:'equationlab://word-edit/'+ticket,documentContext:contextStatus(document),...powerpoint?{host:'powerpoint'}:{},...insertion&&!powerpoint?{insertionReplay:true}:{}};
}
async function prepareSession(body,{host,insertion,powerPointDocument,ownerAnchor,openIdentity}){
 const powerpoint=host==='powerpoint';
 let native,document=null,layout=null;
 try{
  if(insertion&&powerpoint){
   const seed=makeNewOle('x');try{native=inspectOle(seed).native;}finally{seed.fill(0);}
  }else if(insertion){
   if(!body.document)throw Error('Insertion sessions require a Word document snapshot');
   if(body.document.identity===undefined||body.document.snapshot===undefined)throw Error('Insertion sessions require a Word document identity and snapshot');
   layout=insertionLayout(body.layout);
   const seed=makeNewOle('x');try{native=inspectOle(seed).native;}finally{seed.fill(0);}
   document=await documentContext(body.document,native,true);
   if(!document)throw Error('Insertion sessions require a Word document snapshot');
  }else if(powerpoint){
   native=nativeBlob(body.native);
  }else{
   native=nativeBlob(body.native);
   document=await documentContext(body.document,native);
  }
  // Publication is synchronous. The reservation covers both the session
  // and its receipt until this new entry is visible.
  let ticket;
  do{ticket=randomBytes(32).toString('hex');}while(sessions.has(ticket));
  const entry={ticket,session:body.session,host,document,ownerAnchor,presentationName:powerPointDocument?.name??null,presentationDocument:powerPointDocument,layout,insertion,numberingSupport:body.numberingSupport===true,numberingContextSupport:body.numberingContextSupport===true,numberingExistingSupport:body.numberingExistingSupport===true,insertionTargetCheckSupport:body.insertionTargetCheckSupport===true,acknowledgement:body.acknowledgement===true,native,result:null,state:'editing',expires:Date.now()+TTL,directory:null,path:null,stageGeneration:0,timer:null};
  if(!powerpoint)entry.unclaimedUntil=Date.now()+UNCLAIMED_OPEN_GRACE;
  entry.openIdentity=openIdentity;
  sessions.set(ticket,entry);arm(entry);
  return entry;
 }catch(error){native?.fill(0);wipeSnapshot(document);throw error;}
 finally{opening.delete(body.session);}
}

export async function nativeSessionOperation(path,body,{signal}={}){
 const operation=typeof path==='string'?path.replace(/^\/api\//,''):path;body=request(operation,body);
 if(operation==='native-enrich')return enrichDocument(body);
 if(operation==='native-rebind')return rebindDocument(body);
 if(operation==='native-catalogue-part')return previewCataloguePart(body);
 if(operation==='native-status'&&body.waitForAck){
  // Register and check atomically, then release the queue so poll/ack can run.
  // Concurrent read-only observers on the same ticket share one bounded <= 1s wait.
  const {pending}=await serial(body.ticket,async()=>{
   await expire(body.ticket);
   const receipt=receipts.get(body.ticket);
   if(!receipt||body.session!==undefined&&receipt.session!==body.session)throw Error('Unknown or expired native receipt');
   if(!['queued','delivered'].includes(receipt.state))return {};
   if(!receipt.waitPromise){
    receipt.waitPromise=new Promise(resolve=>{
     const timer=setTimeout(finish,1000);
     timer.unref?.();
     function finish(){clearTimeout(timer);delete receipt.finishWait;delete receipt.waitPromise;resolve();}
     receipt.finishWait=finish;
    });
   }
   return {pending:receipt.waitPromise};
  });
  await pending;
  delete body.waitForAck;
  return nativeSessionOperation(operation,body);
 }
 if(operation==='native-insert-verify'){
  // The host must be able to poll while the caller awaits the answer.
  const {result}=await serial(body.ticket,async()=>{await expire(body.ticket);return {result:startInsertionTargetCheck(current(body))};});
  return result;
 }
 if(operation==='native-poll'){
  signal?.throwIfAborted();
  const reply=await serial(body.ticket,async()=>{
   await expire(body.ticket);
   signal?.throwIfAborted();
   const entry=current(body);
   if(body.insertionReplay&&(!entry.insertion||entry.host==='powerpoint'))throw Error('Only Word insertions can replay delivery');
   if(entry.state==='editing'){
    const check=body.session===entry.session?entry.insertionTargetCheck:null;
    const finishCheck=check&&(check.nonce===body.insertionTargetCheck?.nonce||performance.now()>=check.deadline);
    const verifyInsertionTarget=finishCheck?null:check?.nonce;
    checkRebindDeadline(entry);
    const rebindDocument=entry.rebindRequested===true&&!entry.document&&entry.host!=='powerpoint'&&!entry.insertion;
    // A new host explicitly acknowledges capture on its next poll. Version
    // 0.0.46 sends no claim, so allow one prompt retry for a lost reply, then
    // repeat on each wait timeout until a catalogue page or enrichment arrives.
    if(body.documentClaimed&&entry.documentRequested&&entry.loadOffers)entry.documentClaimed=true;
    const loadDocument=entry.documentRequested&&!entry.documentClaimed;
    const offerNow=loadDocument&&!(entry.loadOffers>=2);
    // Admit the waiter before changing the session, then pin replay before
    // yielding the queue so a legacy poll cannot consume the fragment first.
    const pending=body.waitMs>0&&!body.insertionTargetCheck&&!verifyInsertionTarget&&!rebindDocument&&!offerNow
     ?waitForPoll(entry,body.waitMs,signal):null;
    if(finishCheck)finishInsertionTargetCheck(entry,body.insertionTargetCheck?.valid===true);
    if(body.insertionReplay)entry.insertionReplay=true;
    if(pending)return {pending};
    if(loadDocument)entry.loadOffers=(entry.loadOffers??0)+1;
    return {state:'editing',...verifyInsertionTarget?{verifyInsertionTarget}:{},...rebindDocument?{rebindDocument:true}:{},...loadDocument?{loadDocument:true,...entry.catalogueRequested?{cataloguePreview:true,catalogueEncoding:'deflate-base64'}:{}}:{}};
   }
   const receipt=receipts.get(body.ticket);
   if(entry.state==='complete'&&(entry.insertionReplay||body.insertionReplay)){
    if(!body.insertionReplay)throw Error('Word insertion requires replay-capable polling');
    if(receipt.state==='queued'){
     entry.insertionReplay=true;
     markReceiptDelivered(receipt,Date.now());
     // Retain only the data needed to safely retry a lost response. A Word
     // process that disappears cannot keep it past the receipt deadline.
     wipeSnapshot(entry.document);entry.document=null;
     entry.result.native.fill(0);entry.result.native=null;
     entry.result.pdf.fill(0);entry.result.pdf=null;
     entry.expires=receipt.deliveredAt+ACK_CONFIRMATION_TIMEOUT;
     clearTimeout(entry.timer);arm(entry);
    }
    const {docx,insertionMode,insertionNumberFormat}=entry.result;
    return {state:'complete',docx:docx.toString('base64'),insertionMode,insertionNumberFormat};
   }
   const result=entry.state==='complete'?{state:'complete',native:entry.result.native.toString('base64'),pdf:entry.result.pdf.toString('base64'),width:entry.result.width,height:entry.result.height,...entry.insertion&&entry.result.docx?{docx:entry.result.docx.toString('base64'),insertionMode:entry.result.insertionMode,insertionNumberFormat:entry.result.insertionNumberFormat}:{},...entry.result.target?{target:entry.result.target}:{},...entry.result.numbering?{numbering:entry.result.numbering}:{}}:entry.state==='navigate'?{state:'navigate',index:entry.navigateIndex}:{state:'cancelled'};
   await discard(entry);
   if(receipt?.state==='queued')markReceiptDelivered(receipt,Date.now());
   return result;
  });
  if(!reply.pending)return reply;
  // Never hold the mutation queue while waiting. Recheck ownership and
  // consume any terminal result exactly once, even if several polls woke.
  await reply.pending;
  // Give a disconnected HTTP caller a turn to signal abort before a woken
  // poll can consume a one-shot delivery, without blocking another ticket.
  if(signal)await new Promise(resolve=>setImmediate(resolve));
  body.waitMs=0;
  return nativeSessionOperation(operation,body,{signal});
 }
 const receivedAt=performance.now();
 if(operation==='native-open'||operation==='native-insert-open')return openSession(operation,body,receivedAt);
 return serial(body.ticket,async()=>{
  await expire(body.ticket);
  if(operation==='native-status'||operation==='native-ack'){
   const receipt=receipts.get(body.ticket);
   if(!receipt||body.session!==undefined&&body.session!==receipt.session)throw Error('Unknown or expired native receipt');
   if(operation==='native-ack'){
    const hasUncertain=Object.hasOwn(body,'uncertain');
    const hasReason=Object.hasOwn(body,'reason');
    if(body.session!==receipt.session||typeof body.ok!=='boolean'||hasUncertain&&(body.uncertain!==true||body.ok!==false))throw Error('Invalid native acknowledgement');
    if(hasReason&&(body.ok!==false||hasUncertain||typeof body.reason!=='string'||!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(body.reason)))throw Error('Invalid native acknowledgement');
    if(Object.hasOwn(body,'numberingLocal')&&(body.numberingLocal!==true||!body.ok||!receipt.localNumberingAllowed))throw Error('Invalid native numbering acknowledgement');
    if(hasUncertain){
     if(!['delivered','unconfirmed','committed','failed'].includes(receipt.state))throw Error('Invalid native acknowledgement');
     if(receipt.state==='delivered')finalizeReceipt(receipt,'unconfirmed',Date.now());
    }else{
     if(!['delivered','unconfirmed','committed','failed'].includes(receipt.state))throw Error('Invalid native acknowledgement');
     const next=body.ok?'committed':'failed';
     if(['committed','failed'].includes(receipt.state)&&receipt.state!==next)throw Error('Conflicting native acknowledgement');
     if(body.numberingLocal===true&&receipt.state!==next)receipt.change.numberingLocal=true;
     if(next==='failed'&&hasReason&&!receipt.reason)receipt.reason=body.reason;
     finalizeReceipt(receipt,next,Date.now());
    }
    const replay=sessions.get(body.ticket);
    if(replay?.insertionReplay)await discard(replay);
   }
   return {state:receipt.state,
    ...receipt.state==='committed'&&receipt.savedNativeSha256?{savedNativeSha256:receipt.savedNativeSha256}:{},
    ...operation==='native-status'&&receipt.state==='committed'&&receipt.change?{change:receipt.change}:{},
    ...operation==='native-status'&&receipt.state==='failed'&&receipt.reason?{reason:receipt.reason}:{}};
  }
  const entry=current(body);
  if(operation==='native-cancel'&&entry.insertion&&entry.state==='complete')throw Error('Cannot cancel a completed Word insertion before host acknowledgement');
  editing(entry);
  if(operation==='native-rebind-request'){
   if(entry.host==='powerpoint'||entry.insertion)throw Error('Word document rebind is only valid for an active Word equation edit');
   if(entry.document)return {state:'available',documentContext:contextStatus(entry.document)};
   if(!entry.ownerAnchor){
    entry.rebindRequested=false;entry.rebindState='failed';entry.rebindReason='missing-anchor';
    return {state:'failed',reason:'missing-anchor'};
   }
   if(body.start===true||!entry.rebindState){
    revokeRebind(entry);
    entry.rebindRequested=true;entry.rebindState='pending';entry.rebindDeadline=Date.now()+12_000;
    entry.rebindTimer=setTimeout(()=>revokeRebind(entry,'timeout'),12_000);
    entry.rebindTimer.unref();
    wakePolls(entry);
   }else checkRebindDeadline(entry);
   return {state:entry.rebindState,...entry.rebindReason?{reason:entry.rebindReason}:{}};
  }
  if(operation==='native-enrich-request'){
   if(body.catalogueCount!==undefined&&(!Number.isSafeInteger(body.catalogueCount)||body.catalogueCount<0||body.catalogueCount>MAX_CATALOGUE_ROWS))throw Error('Invalid Word catalogue row count');
   const firstRequest=!entry.documentRequested&&entry.document?.partial&&entry.document.loadState==='pending';
   if(firstRequest)entry.documentRequested=true;
   let catalogue;
   if(body.catalogueCount!==undefined){
    if(entry.documentRequested&&entry.document.scope==='selection'){
     entry.catalogueRequested=true;
     const {rows}=entry.cataloguePreview??{};
     if(rows&&rows.length>body.catalogueCount)catalogue={start:body.catalogueCount,rows:rows.slice(body.catalogueCount)};
    }
   }
   if(firstRequest)wakePolls(entry);
   return {state:entry.document?.loadState??'missing',...catalogue?{catalogue}:{}};
  }
  if(operation==='native-read'){
   if(body.verifyOnly){
    // An already open ticket can be checked without staging a new DOCX or
    // publishing paths, Native bytes, proofs or a new directory to the UI.
    if(entry.path){
     await Promise.all([stage(entry),verifyStage(entry),verifyStage(entry.document)]);
    }
    checkPublication(body,entry);
    return {ticket:entry.ticket,verified:true,stageGeneration:entry.stageGeneration,documentContext:contextStatus(entry.document)};
   }
   const path=await stage(entry);
   checkPublication(body,entry);
   const snapshot=entry.document;
   const catalogProof=snapshot?.scope==='selection'&&snapshot.count>1&&Number.isSafeInteger(snapshot.snapshot)&&snapshot.snapshot<=0x7fffffff
    ?wordCatalogProof(snapshot.identity,snapshot.snapshot,snapshot.count,entry.expires):null;
   return {native:entry.native.toString('base64'),session:entry.session,ticket:entry.ticket,path,stageGeneration:entry.stageGeneration,documentContext:contextStatus(snapshot),...entry.host==='powerpoint'?{host:'powerpoint'}:{},...catalogProof?{catalogProof,cataloguePreviewAvailable:true}:{},...snapshot?{document:{path:snapshot.path,sourceSha256:snapshot.sourceSha256,projectionSha256:snapshot.projectionSha256,index:snapshot.index,name:snapshot.name,identity:snapshot.identity,snapshot:snapshot.snapshot,...snapshot.savedSha256?{savedSha256:snapshot.savedSha256}:{},...snapshot.numberingRevision!==undefined?{numberingRevision:snapshot.numberingRevision}:{},...snapshot.mainStoryOnly?{mainStoryOnly:true}:{},...snapshot.partial?{scope:snapshot.scope,position:snapshot.position,count:snapshot.count}:{}}}:entry.presentationDocument?{document:{...entry.presentationDocument}}:{},...entry.insertion?{insertion:true,...entry.layout?{layout:{...entry.layout}}:{}}:{},...entry.numberingSupport?{numberingSupport:true}:{},...entry.numberingContextSupport?{numberingContextSupport:true}:{},...entry.numberingExistingSupport?{numberingExistingSupport:true}:{},...entry.insertionTargetCheckSupport?{insertionTargetCheckSupport:true}:{},...entry.acknowledgement?{acknowledgement:true}:{}};
  }
  if(operation==='native-navigate'){
   if(entry.insertion||!entry.document||entry.document.partial||!Number.isInteger(body.index)||body.index<0||body.index>=entry.document.count||body.index===entry.document.index)throw Error('Invalid Word navigation target');
   await removeStage(entry);checkPublication(body,entry);
   entry.navigateIndex=body.index;wipe(entry);entry.state='navigate';
   wakePolls(entry);
   return {ok:true};
  }
  if(operation==='native-cancel'){
   finishInsertionTargetCheck(entry,false);
   await removeStage(entry);checkPublication(body,entry);
   stopEnrichment(entry);wipeSnapshot(entry.document);entry.document=null;entry.native.fill(0);entry.native=null;entry.state='cancelled';
   wakePolls(entry);
   return {ok:true,state:'cancelled'};
  }
  // Enrichment and rebind install the document on this same serial queue. Check
  // before touching the staged files, session state or acknowledgement.
  checkRenderedDocument(entry,body);
  let native,pdf,docx,insertionMode,insertionNumberFormat=null;
  try{
   const width=extent(body.width),height=extent(body.height);
   const powerpointInsertion=entry.insertion&&entry.host==='powerpoint';
   if(entry.insertion){
    if(body.target!==undefined)throw Error('Insertion completion cannot target an existing equation');
    if(!powerpointInsertion&&body.docx===undefined)throw Error('Insertion completion requires a DOCX fragment');
    if(powerpointInsertion&&body.docx!==undefined)throw Error('PowerPoint insertion completion does not accept a DOCX fragment');
   }else if(body.docx!==undefined)throw Error('DOCX fragments are only valid for insertion sessions');
   const numbering=saveNumbering(body.numbering,body.target,entry);
   const target=entry.insertion?null:saveTarget(body.target,entry.document,numbering);
   const existingNumberOnly=numbering?.existingRevision!==undefined;
   native=nativeBlob(body.native);
   if(existingNumberOnly&&!native.equals(entry.native))throw Error('Existing Word numbering cannot change the native equation');
   if(powerpointInsertion)checkEditableNative(native);
   else if(!entry.insertion&&!existingNumberOnly)await checkEditableCompletion(entry,target,native);
   pdf=pdfBlob(body.pdf);
   if(entry.insertion&&!powerpointInsertion){
    docx=blob(body.docx);
    const fragment=await inspectDocx(docx),equations=fragment.objects;
    try{
     if(equations.length!==1||equations[0].mainDocument!==true||equations[0].parseError)throw Error('Insertion DOCX must contain exactly one valid equation');
     insertionMode=equations[0].layout.mode;
     if(!['inline','display','numbered-left','numbered-right'].includes(insertionMode))throw Error('Insertion DOCX has an invalid layout');
     if(insertionMode.startsWith('numbered-')){
      insertionNumberFormat=equations[0].layout.numberFormat;
      previewNumberFormat(insertionNumberFormat,{chapter:1,section:1,equation:1});
     }
     const equationNative=inspectOle(equations[0].ole).native;
     try{if(!equationNative.equals(native))throw Error('Insertion DOCX equation does not match submitted native data');}finally{equationNative.fill(0);}
    }finally{for(const equation of equations)equation.ole.fill(0);}
   }
   await removeStage(entry);
   checkPublication(body,entry);
   const document=entry.document;
   // PowerPoint has no Word snapshot. Retain the submitted hash independently
   // of the transient edit payload so a lost completion reply is recoverable.
   const savedNativeSha256=entry.host==='powerpoint'?hash(native):null;
   const change=savedNativeSha256?{afterNativeSha256:savedNativeSha256,nativeSha256:savedNativeSha256}
    :!entry.insertion&&document?.identity&&document.snapshot!=null?{
    documentIdentity:document.identity,documentSnapshot:document.snapshot,index:target?.index??document.position,
    previousNativeSha256:target?.expectedNativeSha256??createHash('sha256').update(entry.native).digest('hex'),
    nativeSha256:createHash('sha256').update(native).digest('hex'),numberingChanged:!!numbering,
    ...document.partial&&!existingNumberOnly?{displayOnly:true}:{},
    ...entry.selectionSnapshot!=null&&!target?{selectionSnapshot:entry.selectionSnapshot}:{}
   }:null;
   stopEnrichment(entry);wipeSnapshot(entry.document);entry.document=null;entry.native.fill(0);entry.native=null;entry.result={native,pdf,width,height,target,numbering,docx,insertionMode,insertionNumberFormat};entry.state='complete';
   finishInsertionTargetCheck(entry,false);
   // Keep an unresolved acknowledgement until Word reports a terminal result.
   if(entry.acknowledgement)receipts.set(entry.ticket,{session:entry.session,state:'queued',deliveredAt:null,expires:null,change,savedNativeSha256,localNumberingAllowed:!!change&&!!numbering&&!numbering.context});
   wakePolls(entry);
   native=null;pdf=null;docx=null;return {ok:true,checked:true,state:'complete',...entry.presentationDocument?{savedNativeSha256}:{}};
  }finally{native?.fill(0);pdf?.fill(0);docx?.fill(0);}
 });
}
