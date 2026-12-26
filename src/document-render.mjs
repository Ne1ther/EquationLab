import {availableParallelism,totalmem} from 'node:os';
import {Worker,isMainThread} from 'node:worker_threads';
import {existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {currentRenderSignal} from './render-scheduler.mjs';
import {ByteCache} from './preview-images.mjs';
import {userFontManager} from './native-text-fonts.mjs';

// A pool is leased to one document at a time. Concurrent documents keep
// their normal renderer, never queue behind an unrelated long conversion.
// The portable distribution uses its own WebAssembly renderer.
const limit=isMainThread&&process.platform==='darwin'&&!existsSync(new URL('./portable-renderer.mjs',import.meta.url))
 ?Math.min(4,availableParallelism()-1,Math.floor(totalmem()/(4*1024**3))):0;
const workers=new Set();
// Batch callers consume only the image, warnings and unscaled geometry.
// Keep these across closely spaced preflight/export requests, without
// retaining a MathJax tree or the much heavier vector commands per row.
const images=new ByteCache(500,8*1024*1024);
const counters={renderHits:0};
const fontError=()=>Error('Fonts changed during document rendering; retry the request');
let leased=false,fonts;
export function batchRendererStats(){
 return {workers:workers.size,imageBytes:images.bytes,...counters};
}

function stop(error){
 images.clear();
 for(const slot of workers)retire(slot,error);
}
function retire(slot,error){
 if(!workers.delete(slot))return;
 clearTimeout(slot.timer);
 slot.job?.reject(error);
 slot.worker.terminate().catch(()=>{});
}
function start(){
 // Do not inherit CLI evaluation flags, test preloads or debugging hooks.
 const worker=new Worker(new URL('./document-render-worker.mjs',import.meta.url),{execArgv:[],resourceLimits:{maxYoungGenerationSizeMb:8}});
 const slot={worker};
 workers.add(slot);
 worker.once('error',error=>retire(slot,error));
 worker.once('exit',()=>retire(slot,Error('Document renderer exited unexpectedly')));
 worker.on('message',({error,preview,delta})=>{
  if(!workers.has(slot))return;
  for(const [key,value] of Object.entries(delta))counters[key]=(counters[key]??0)+value;
  const job=slot.job;
  slot.job=null;
  worker.unref();
  slot.timer=setTimeout(()=>{retire(slot);if(!workers.size)images.clear();},5000).unref();
  if(error)job.reject(Object.assign(Error(error.message),error));
  else{
   if(preview.png)preview.png=Buffer.from(preview.png.buffer,preview.png.byteOffset,preview.png.length);
   job.resolve(preview);
  }
 });
 return slot;
}

function dispatch(ole,options){
 let slot=Array.from(workers).find(s=>!s.job);
 if(!slot){
  if(workers.size>=limit)throw Error('Document renderer capacity exceeded');
  slot=start();
 }
 clearTimeout(slot.timer);
 slot.worker.ref();
 return new Promise((resolve,reject)=>{
  slot.job={resolve,reject};
  // Never transfer the document's backing store or a shared Buffer slab.
  try{
   const bytes=Uint8Array.from(ole);
   slot.worker.postMessage({bytes,options},[bytes.buffer]);
  }catch(error){retire(slot,error);}
 });
}

// Prepare a bounded window concurrently. Consume it in input order, including
// the first failure, so no worker can assign IDs, edit a DOM or publish a ZIP.
export async function* renderRows(items,prepare,{signal=currentRenderSignal(),parallel=true}={}){
 signal?.throwIfAborted();
 const usePool=parallel&&items.length>=120&&!leased&&limit>=2;
 if(!usePool&&!images.size){
  for(const [i,item] of items.entries()){
   signal?.throwIfAborted();
   const row=await prepare(item,i);
   signal?.throwIfAborted();
   yield row;
  }
  return;
 }
 if(usePool)leased=true;
 const pending=new Map();
 const cancel=()=>stop(signal.reason);
 try{
  if(!fonts){
   fonts=await userFontManager();
   fonts?.onFontGenerationChange(()=>stop(fontError()));
  }
  const generation=fonts?.syncFontGeneration();
  function check(){
   signal?.throwIfAborted();
   if(fonts?.syncFontGeneration()!==generation)throw fontError();
  }
  function render(ole,{compactInline=false,raster=true,cacheRaster=true}={}){
   check();
   const key=Number(compactInline)+':'+Number(raster)+':'+createHash('sha256').update(ole).digest('hex');
   const hit=raster&&cacheRaster&&images.get(key);
   if(hit){
    counters.renderHits++;
    return {...hit,png:Buffer.from(hit.png),warnings:[...hit.warnings]};
   }
   // A small follow-up may use a previous image, but never starts a worker.
   if(!usePool)return import('./font-renderer.mjs').then(({renderNative})=>
    renderNative(ole,{compactInline,raster,cacheRaster,signal}));
   let job=pending.get(key);
   if(!job){
    job=dispatch(ole,{compactInline,raster}).then(preview=>{
     check();
     if(raster&&cacheRaster&&preview.png.length<=256*1024&&!preview.warnings.length){
      const copy=Buffer.allocUnsafeSlow(preview.png.length);
      preview.png.copy(copy);
      images.set(key,{...preview,png:copy,warnings:[]},copy.length+512);
     }
     return preview;
    });
    if(pending.size<limit*2)pending.set(key,job);
   }
   return job;
  }
  if(usePool)signal?.addEventListener('abort',cancel,{once:true});
  const width=usePool?limit:1;
  for(let i=0;i<items.length;i+=width){
   check();
   const rows=await Promise.allSettled(items.slice(i,i+width).map(async(item,j)=>prepare(item,i+j,render)));
   pending.clear();
   for(const row of rows){
    check();
    if(row.status==='rejected')throw row.reason;
    yield row.value;
   }
  }
  check();
 }finally{
  signal?.removeEventListener('abort',cancel);
  if(usePool)leased=false;
 }
}
