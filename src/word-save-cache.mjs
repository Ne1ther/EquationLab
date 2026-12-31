// This cache belongs to the desktop worker. Neither preview input nor a cache
// hit authorizes a write. Only a fresh native-read can supply the destination.
import {ByteCache} from './preview-images.mjs';
import {digest,estimateSnapshotBytes} from './document-snapshot-cache.mjs';
import {syncFontGeneration,onFontGenerationChange} from './user-fonts.mjs';
import {checkFontGeneration} from './render-transaction.mjs';
import {createRenderScheduler} from './render-scheduler.mjs';

const hot=new ByteCache(4,12*1024*1024);
const undo=new ByteCache(20,24*1024*1024);
const pending=new ByteCache(4,12*1024*1024);
const localScheduler=createRenderScheduler();
const stats={compiledHits:0,renderHits:0,prewarmed:0,cancelled:0,rollbacks:0};
let warming,lastSaved;
export function wordSaveCacheStats(){
 return {...stats,entries:hot.size,bytes:hot.bytes,history:undo.size,pending:!!warming};
}

// JSONSerialization on macOS does not preserve dictionary key ordering. Keep
// null and absent settings distinct (in particular, an empty ruler clears it).
const signature=value=>digest(JSON.stringify(value,(_,item)=>
 item&&typeof item==='object'&&!Array.isArray(item)
 ?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item));

export function saveKey(payload,sourceSha256,index,nativeSha256,action='edit'){
 const {latex,typography,ruler,mode,replacements}=payload;
 const compactInline=action==='insert'?payload.compactInline===true:payload.compactInline;
 return signature({generation:syncFontGeneration(),action,sourceSha256,index,nativeSha256,
  latex,typography,ruler,compactInline,mode,replacements});
}

// A full Word snapshot does not use the size of the old frame as a limit.
// Its scale, page, baseline and inline setting still matter. Selection-only
// captures additionally impose the exact old-frame no-growth rule.
export function placementKey(layout,compactInline){
 const {oldFrame,...limits}=layout??{};
 return signature({limits,compactInline,...limits.pendingOwnerCapture?{oldFrame}:{}});
}
export function insertionKey(layout,initializeContext){
 return signature({layout,initializeContext:layout.mode.startsWith('numbered-')&&initializeContext!==false});
}
export function interruptPrewarm(){
 if(!warming)return;
 stats.cancelled++;
 warming.abort();warming=null;
}
onFontGenerationChange(()=>{interruptPrewarm();hot.clear();lastSaved=null;});

// Typing cancels speculative work. A single idle timer submits to the batch
// helper, never the interactive pipe, and never creates a polling loop.
export function prewarmSave(execution,job){
 execution.signal?.throwIfAborted();
 checkFontGeneration();
 interruptPrewarm();
 const controller=new AbortController();
 const signal=execution.signal?AbortSignal.any([controller.signal,execution.signal]):controller.signal;
 const scheduler=execution.scheduler??localScheduler;
 const run=async()=>{
  try{
   await new Promise((resolve,reject)=>{
    const timer=setTimeout(resolve,120);
    timer.unref();
    signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason);},{once:true});
   });
   await scheduler.enqueue(async()=>{
    checkFontGeneration();
    signal.throwIfAborted();
    const {key,entry}=await job(signal);
    signal.throwIfAborted();
    checkFontGeneration();
    if(hot.set(key,entry,estimateSnapshotBytes(entry)))stats.prewarmed++;
   },{priority:5,signal});
  }catch{/* Speculative rendering must never change validation or submission. */}
  finally{if(warming===controller)warming=null;}
 };
 warming=controller;
 void run();
}

export function rememberCompiled(key,ole){
 checkFontGeneration();
 if(ole.length>hot.maxBytes)return false;
 // Do not retain a view of a larger CFB backing buffer.
 const copy=Buffer.allocUnsafeSlow(ole.length);ole.copy(copy);
 return hot.set(key,{ole:copy},copy.length+128);
}
export function cachedSave(key){
 const entry=hot.get(key);
 if(entry)stats.compiledHits++;
 return entry;
}
export function noteRenderHit(){stats.renderHits++;}

export function savedBinding(identity,index,nativeSha256){
 if(lastSaved&&lastSaved.index===index&&lastSaved.nativeSha256===nativeSha256&&
    identity===lastSaved.identity)return lastSaved;
}
export function savedKey(payload,{identity,index,nativeSha256}){
 return saveKey(payload,nativeSha256,index,nativeSha256,'saved:'+identity);
}

// The browser receives an opaque handle. It cannot supply a replacement PDF,
// extent or native stream. The handle only becomes usable on a matching Word
// acknowledgement, never on native-complete or delivery alone.
const undoId=ticket=>digest('undo:'+ticket);
export function stageUndo(ticket,record,result){
 const id=undoId(ticket);
 const value={record,result};
 if(!pending.set(id,value,estimateSnapshotBytes(value)+768))return;
 if(record.beforePreview)result.undoId=id;
}
export function observeReceipt(ticket,{state,change}){
 if(!pending.size)return;
 const id=undoId(ticket),entry=pending.peek(id);
 if(!entry)return;
 if(state==='failed'){pending.delete(id);return;}
 if(state!=='committed')return;
 const {record,result}=entry;
 if(!record)return result; // A repeated status read may recover a lost reply.
 if(change?.documentIdentity!==record.identity||change.index!==record.index||
    change.previousNativeSha256!==record.beforeNativeSha256||
    change.nativeSha256!==record.afterNativeSha256||change.numberingChanged!==false){
  pending.delete(id);return;
 }
 if(record.restoreId){undo.delete(record.restoreId);stats.rollbacks++;}
 try{if(record.generation===syncFontGeneration())lastSaved=record.binding;}catch{/* Do not hide an ACK during a font refresh. */}
 delete record.binding;
 if(result.undoId)undo.set(id,record,estimateSnapshotBytes(record));
 delete entry.record;
 return result;
}
export function verifiedUndo(id,target){
 const record=typeof id==='string'&&undo.peek(id);
 if(!record||record.identity!==target?.documentIdentity||
    record.index!==target.index||record.afterNativeSha256!==target.expectedNativeSha256||
    !record.beforePreview||digest(Buffer.from(record.beforeNativeBase64,'base64'))!==record.beforeNativeSha256)
  throw Error('无法撤销上次更新。文档、目标公式或写回记录已变化，请重新打开 Word 核对。');
 return record;
}
