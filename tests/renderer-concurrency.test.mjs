import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {setImmediate as tick} from 'node:timers/promises';
import test from 'node:test';
import {makeNewOle} from '../src/new-formula.mjs';
import {exportNativeGraphic,nativeRendererStats,renderNative} from '../src/font-renderer.mjs';
import {createRenderScheduler} from '../src/render-scheduler.mjs';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {inBatchRender} from '../src/render-context.mjs';

test('a failed binary lookup is retryable, cold glyph deltas coalesce, and the export helper starts lazily',async t=>{
 assert.equal(nativeRendererStats().helperStarts,0);
 const missing=t.mock.method(fs,'access',async()=>{throw Error('missing helper');});
 syncBuiltinESMExports();
 const inputs=['xyz','xzy','yxz','yzx','zxy','zyx'].map(latex=>makeNewOle(latex));
 const validate=ole=>renderNative(ole,{raster:false});
 try{await assert.rejects(validate(inputs[0]),/尚未构建/);}
 finally{missing.mock.restore();syncBuiltinESMExports();}
 const timers=[],timeout=globalThis.setTimeout;
 // Record only renderer idle callbacks, leaving all IPC deadlines intact.
 const idle=t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
  if(ms===30_000)timers.push(fn);
  return timeout(fn,ms,...args);
 });
 const before=nativeRendererStats();
 await Promise.all(inputs.map(validate));
 const checked=nativeRendererStats();
 assert.equal(checked.helperRequests-before.helperRequests,1);
 assert.equal(checked.helperStarts,1);
 assert.equal(checked.batchActive,false);
 assert.deepEqual(await desktopRequest({action:'warmRenderer'}),{ok:true,warmed:true});
 assert.equal(nativeRendererStats().batchActive,false);
 await Promise.all(inputs.map(ole=>exportNativeGraphic(ole,{format:'png',dpi:72})));
 assert.equal(nativeRendererStats().helperStarts,2);
 assert.ok(nativeRendererStats().interactiveActive&&nativeRendererStats().batchActive);
 idle.mock.restore();
 for(const callback of timers)callback();
 assert.ok(!nativeRendererStats().interactiveActive&&!nativeRendererStats().batchActive);
 await renderNative(inputs[1]);
 assert.equal(nativeRendererStats().helperStarts,3);
 assert.equal(nativeRendererStats().batchActive,false);
});

test('a held batch never blocks the editor and cancelling a queued or running job leaves its neighbors intact',{timeout:3000},async()=>{
 const scheduler=createRenderScheduler(),order=[];
 let release;
 const batch=scheduler.enqueue(async()=>{
  assert.ok(inBatchRender());
  order.push('batch');
  await new Promise(resolve=>release=resolve);
 });
 await tick();
 const write=scheduler.enqueue(()=>order.push('write'));
 const running=scheduler.enqueue(async({signal})=>{
  assert.ok(!inBatchRender());
  order.push('editor');
  await once(signal,'abort');
  signal.throwIfAborted();
 },{id:'editor',lane:'interactive'});
 await tick();
 const warm=scheduler.enqueue(()=>order.push('warm'),{priority:4,id:'warm',lane:'interactive'});
 const next=scheduler.enqueue(()=>order.push('next'),{lane:'interactive'});
 assert.equal(scheduler.cancel('warm'),true);
 assert.equal(scheduler.cancel('editor'),true);
 assert.equal(scheduler.cancel('unknown'),false);
 assert.deepEqual(await warm,{cancelled:true});
 assert.deepEqual(await running,{cancelled:true});
 await next;
 assert.deepEqual(order,['batch','editor','next']);
 release();await Promise.all([batch,write]);
 assert.deepEqual(order,['batch','editor','next','write']);
 assert.equal(scheduler.pending,0);
});

test('stdio warmup can be cancelled by request id without cancelling a following validation',{timeout:10000},async t=>{
 const child=spawn(process.execPath,['src/desktop-rpc.mjs','--stdio-worker'],{cwd:new URL('..',import.meta.url)});
 t.after(()=>{if(child.exitCode===null)child.kill();});
 let stdout='',stderr='';
 child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
 const exit=once(child,'close');
 child.stdin.end([
  {id:'warm',action:'warmRenderer'},
  {id:'cancel',action:'cancelRender',payload:{requestId:'warm'}},
  {id:'next',action:'validate',payload:{latex:'x+1'}}
 ].map(r=>JSON.stringify(r)+'\n').join(''));
 assert.equal((await exit)[0],0,stderr);
 const replies=new Map(stdout.trim().split('\n').map(line=>{const r=JSON.parse(line);return [r.id,r];}));
 assert.equal(replies.get('cancel').data.cancelled,true);
 assert.equal(replies.get('warm').cancelled,true);
 assert.equal(replies.get('next').ok,true);
});

test('the production worker answers validation while a document export is suspended',{timeout:10000},async t=>{
 const dir=await fs.mkdtemp(new URL('./helpers/suspended-',import.meta.url));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const hook=`
  import fs from 'node:fs/promises';
  import {syncBuiltinESMExports} from 'node:module';
  const original=fs.writeFile;
  fs.writeFile=async function(path,...args){
   if(!path.startsWith(${JSON.stringify(dir)}+'/'))return original.call(this,path,...args);
   const released=new Promise(resolve=>process.once('message',resolve));
   process.send('held');
   await released;
   return original.call(this,path,...args);
  };
  syncBuiltinESMExports();
 `;
 const child=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(hook),'src/desktop-rpc.mjs','--stdio-worker'],
  {cwd:new URL('..',import.meta.url),stdio:['pipe','pipe','pipe','ipc']});
 t.after(()=>{if(child.exitCode===null)child.kill();});
 const exited=once(child,'close'),held=once(child,'message');
 const {createInterface}=await import('node:readline');
 const responses=createInterface({input:child.stdout})[Symbol.asyncIterator]();
 child.stdin.write(JSON.stringify({id:'export',action:'export',payload:{output:dir+'/hold-export.docx',equations:[{latex:'x'}]}})+'\n');
 await held;
 child.stdin.write(JSON.stringify({id:'validate',action:'validate',payload:{latex:'z+2'}})+'\n');
 const first=JSON.parse((await responses.next()).value);
 assert.equal(first.id,'validate');assert.ok(first.ok,first.error);
 child.send('continue');child.stdin.end();
 const last=JSON.parse((await responses.next()).value);
 assert.equal(last.id,'export');assert.ok(last.ok,last.error);
 assert.equal((await exited)[0],0);
});
