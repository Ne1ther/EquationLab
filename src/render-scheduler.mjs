import {withBatchRender,withInteractiveRender} from './render-context.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';

// Carry cancellation through indirect renderer calls (including DOCX helpers)
// without attaching a request or a document to the worker process.
const signals=new AsyncLocalStorage();
export const currentRenderSignal=()=>signals.getStore();

// The default lane retains FIFO writes and cooperative checkpoints for
// existing callers. Only explicit, independent reads use the other lane.
export function createRenderScheduler(ready=Promise.resolve()){
 let sequence=0;
 const order=()=>sequence++,batch=createLane(ready,order),interactive=createLane(ready,order);
 const cancellable=new Map();
 return {
  enqueue(run,{lane='batch',id,signal,...options}={}){
   const queue=lane==='interactive'?interactive:batch;
   const enter=lane==='interactive'?withInteractiveRender:withBatchRender;
   const task=context=>enter(()=>signals.run(context.signal,()=>run(context)));
   if(id===undefined)return queue.enqueue(task,{...options,signal});
   if(cancellable.has(id))return Promise.reject(Error('Duplicate renderer request id'));
   const controller=new AbortController();
   cancellable.set(id,controller);
   const combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
   return queue.enqueue(task,{...options,signal:combined}).finally(()=>cancellable.delete(id));
  },
  cancel(id){
   const controller=cancellable.get(id);
   if(!controller||controller.signal.aborted)return false;
   controller.abort();
   return true;
  },
  get pending(){return batch.pending+interactive.pending;}
 };
}

function createLane(ready,order){
 let running=false,current=null,checkpointing=false;const queue=[];
 // Timing observers receive only scheduler metadata. Their failures must not
 // change execution, and they never receive request keys or document content.
 function report(job,outcome,startedAt=null){
  if(!job.onTiming)return;
  const finishedAt=performance.now(),queuedMs=(startedAt??finishedAt)-job.queuedAt,executionMs=startedAt===null?0:finishedAt-startedAt;
  try{job.onTiming({queuedMs,executionMs,elapsedMs:queuedMs+executionMs,outcome,sequence:job.order});}catch{}
 }
 async function execute(job){
  job.detach();
  const startedAt=job.onTiming?performance.now():null,previous=current;let lastYield=-Infinity;current=job;
  const checkpoint=async()=>{
   job.signal?.throwIfAborted();
   if(current!==job||checkpointing)throw Error('Invalid scheduler checkpoint');
   // Keep cheap scans cheap while still admitting incoming messages at least
   // every eight milliseconds of checkpointed work. A queued preview wins now.
   if(!queue.some(pending=>pending.checkpointPreview)&&performance.now()-lastYield<8)return;
   checkpointing=true;
   try{
    // Give incoming RPC messages a chance to enter the queue, even when the
    // preceding work was synchronous or only yielded through microtasks.
    await new Promise(resolve=>setImmediate(resolve));lastYield=performance.now();
    let selected=-1;
    for(let i=0;i<queue.length;i++)if(queue[i].checkpointPreview&&(selected<0||queue[i].priority<queue[selected].priority||queue[i].priority===queue[selected].priority&&queue[i].order<queue[selected].order))selected=i;
    if(selected>=0)await execute(queue.splice(selected,1)[0]);
    job.signal?.throwIfAborted();
   }finally{checkpointing=false;}
  };
  try{
   job.signal?.throwIfAborted();
   const result=await job.run({checkpoint,signal:job.signal});
   job.signal?.throwIfAborted();
   report(job,'fulfilled',startedAt);job.resolve(result);
  }catch(error){
   if(job.signal?.aborted){report(job,'cancelled',startedAt);job.resolve({cancelled:true});}
   else{report(job,'rejected',startedAt);job.reject(error);}
  }
  finally{current=previous;}
 }
 async function drain(){
  if(running)return;running=true;
  try{
   try{await ready;}catch(error){
    for(const job of queue.splice(0)){job.detach();report(job,'rejected');job.reject(error);}
    return;
   }
   while(queue.length){
    queue.sort((a,b)=>a.priority-b.priority||a.order-b.order);
    const next=queue.shift();
    await execute(next);
    // Let incoming writes or live previews enter the queue between low-priority
    // thumbnail jobs instead of running back-to-back thumbnails in one turn.
    if(next.priority>1&&queue.length&&queue.every(pending=>pending.priority>1))await new Promise(resolve=>setImmediate(resolve));
   }
  }
  finally{running=false;}
 }
 return {
  enqueue(run,{priority=0,key=null,onTiming=null,checkpointPreview=false,signal}={}){
   return new Promise((resolve,reject)=>{
    if(signal?.aborted){resolve({cancelled:true});return;}
    if(key)for(let i=queue.length-1;i>=0;i--)if(queue[i].key===key){
     const old=queue.splice(i,1)[0];old.detach();report(old,'superseded');old.resolve({superseded:true});
    }
    const abort=()=>{
     const index=queue.indexOf(job);
     if(index<0)return;
     queue.splice(index,1);report(job,'cancelled');resolve({cancelled:true});
    };
    const job={run,priority,key,checkpointPreview:checkpointPreview===true,order:order(),resolve,reject,
     signal,detach:()=>signal?.removeEventListener('abort',abort),
     onTiming:typeof onTiming==='function'?onTiming:null,queuedAt:onTiming?performance.now():null};
    signal?.addEventListener('abort',abort,{once:true});
    queue.push(job);void drain();
   });
  },
  get pending(){return queue.length;}
 };
}
