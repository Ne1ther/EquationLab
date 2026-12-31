import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import {setTimeout as delay} from 'node:timers/promises';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {wordSaveCacheStats,saveKey} from '../src/word-save-cache.mjs';
import {nativeSessionOperation as op} from '../src/word-native-session.mjs';
import {createRenderScheduler} from '../src/render-scheduler.mjs';
import {inBatchRender} from '../src/render-context.mjs';
import {nativeRendererStats} from '../src/font-renderer.mjs';
import {invalidateFontGeneration} from '../src/user-fonts.mjs';
import {createDocx,flatOpc,inspectDocx,hash} from '../src/document.mjs';
import {inspectOle,makeOle,wrapNative} from '../src/native.mjs';

// Real desktop RPC, renderer, staged DOCX, frozen service and receipt logic.
// Only the host's poll and ACK are simulated. Never contact a live Word host.
let sequence=731992;
const sessions=new Set(),wire=[];
const rpc=(action,payload,execution)=>desktopRequest({action,payload},execution);
const previousFetch=globalThis.fetch;
test.before(()=>{
 globalThis.fetch=async (url,options)=>{
  const body=JSON.parse(options.body),name=new URL(url).pathname.slice(5);
  if(name==='native-complete')wire.push(body);
  try{return {ok:true,json:async()=>await op(name,body)};}
  catch(error){return {ok:false,json:async()=>({error:error.message})};}
 };
});
test.afterEach(async()=>{
 for(const ticket of sessions){
  await op('native-cancel',{ticket}).catch(()=>{});
  await op('native-poll',{ticket}).catch(()=>{});
 }
 wire.length=0;sessions.clear();
});
test.after(()=>{globalThis.fetch=previousFetch;});
const layout={mode:'inline',chapter:1,section:1,equation:1,numberFormat:'(#E1)'};
async function open({ole=makeOle('x^2+1'),identity='word-save:1',extra='z',partial=false,insert=false,retainRun=false,numberingRevision}={}){
 const session=String(++sequence),index=insert?-1:1;
 let bytes=await createDocx(insert?[]:partial?[{ole}]:[{latex:extra},{ole:retainRun?makeOle('x^2+1'):ole}],{fragment:true});
 if(retainRun){
  // In-place updates keep Word's original run position and section.
  const zip=await JSZip.loadAsync(bytes);zip.file('word/embeddings/oleObject2.bin',ole);
  bytes=await zip.generateAsync({type:'nodebuffer'});
 }
 const native=inspectOle(ole).native.toString('base64');
 const document={ooxml:await flatOpc(bytes),index,identity,snapshot:sequence,name:'Undo.docx',...numberingRevision!==undefined?{numberingRevision}:{},...partial?{scope:'selection',count:2}:{}};
 const {ticket}=await op(insert?'native-insert-open':'native-open',{session,acknowledgement:true,document,...insert?{layout}:{native}});
 sessions.add(ticket);
 const read=await rpc('wordSessionRead',{ticket});
 assert.equal(read.acknowledgement,true);
 return {ticket,session,identity,index,native,read,binding:{ticket,input:read.activePath}};
}
function target(source,expectedNativeSha256=hash(Buffer.from(source.native,'base64'))){
 return {documentIdentity:source.identity,index:source.index,expectedNativeSha256};
}
async function confirm({ticket,session},ok=true,recoverSaveResult=false){
 const result=await op('native-poll',{ticket,session});
 assert.equal(result.state,'complete');
 await op('native-ack',{ticket,session,ok});
 const status=await rpc('wordSessionStatus',{ticket,recoverSaveResult});
 assert.equal(status.state,ok?'committed':'failed');
 sessions.delete(ticket);return {result,status};
}
const change={mode:'rebuild',latex:'\\frac{1}{2} x^3+z',typography:{fullSize:15},replacements:{},compactInline:true,ruler:[{type:3,position:2048}],captureUndo:true};
async function warmed(){
 const deadline=Date.now()+10000;
 while(wordSaveCacheStats().pending&&Date.now()<deadline)await delay(15);
 assert.equal(wordSaveCacheStats().pending,false,'speculative renderer did not settle');
}
async function preview(source,edit=change){
 const {read}=source;
 const result=await rpc('editPreview',{input:read.path,index:read.activeIndex,previewOnly:true,...edit});
 await warmed();return result;
}

test('Word save reuses a validated OLE, PDF and PNG, then restores exact Native bytes only after acknowledgement',async()=>{
 const source=await open(),validated=await preview(source);
 const before=nativeRendererStats(),stats=wordSaveCacheStats();
 const saved=await rpc('wordSessionSave',{...source.binding,...change});
 assert.equal(saved.saveCacheHit,true);
 assert.equal(wordSaveCacheStats().compiledHits,stats.compiledHits+1);
 assert.equal(wordSaveCacheStats().renderHits,stats.renderHits+1);
 assert.equal(nativeRendererStats().helperRequests,before.helperRequests);
 assert.equal(saved.savedNativeSha256,validated.nativeSha256);
 assert.equal(saved.beforeNativeBase64,source.native);
 assert.equal(saved.beforeNativeSha256,target(source).expectedNativeSha256);
 assert.deepEqual(saved.savedObject.ruler,change.ruler);
 assert.ok(saved.savedObject.characters.length);
 assert.ok(saved.savedObject.typography);
 assert.match(saved.thumbnail.image,/^data:image\/png;base64,/);
 assert.ok(saved.undoId);
 const reopened=await open({ole:wrapNative(Buffer.from(saved.savedNativeBase64,'base64'))});
 const undo={...reopened.binding,undoId:saved.undoId,target:target(reopened)};
 await assert.rejects(rpc('wordSessionSave',undo),/无法撤销/);
 assert.equal(wire.length,1,'delivery is not an acknowledgement');
 const receipt=await confirm(source);
 assert.equal(receipt.status.change.nativeSha256,validated.nativeSha256);
 assert.equal(receipt.status.saveResult,undefined,'normal ACKs never send a second full copy');
 assert.equal(receipt.result.native,saved.savedNativeBase64);
 await assert.rejects(rpc('wordSessionSave',{...undo,latex:'malicious'}),/无法撤销/);
 await assert.rejects(rpc('wordSessionSave',{...undo,target:target(reopened,'0'.repeat(64))}),/无法撤销/);
 const draws=nativeRendererStats().helperRequests;
 const restored=await rpc('wordSessionSave',undo);
 assert.equal(nativeRendererStats().helperRequests,draws);
 assert.equal(restored.savedNativeBase64,source.native);
 const {result}=await confirm(reopened);
 assert.deepEqual(result.target,undo.target);
 assert.equal(result.native,source.native);
 assert.match(Buffer.from(result.pdf,'base64').toString('ascii',0,5),/^%PDF-/);
 assert.equal(restored.undoId,undefined);
});

test('Word refuses a changed live source or document before delivering undo, even if the caller supplies the expected digest',async()=>{
 const source=await open();
 const saved=await rpc('wordSessionSave',{...source.binding,...change});
 await confirm(source);
 const opened=await open({ole:makeOle('w+15')});
 const undo={...opened.binding,undoId:saved.undoId,target:target(opened,saved.savedNativeSha256)};
 await assert.rejects(rpc('wordSessionSave',undo),/保存目标已变化/);
 const other=await open({ole:wrapNative(Buffer.from(saved.savedNativeBase64,'base64')),identity:'other:1'});
 await assert.rejects(rpc('wordSessionSave',{...undo,...other.binding,target:target(other)}),/无法撤销/);
 assert.equal(wire.length,1);
 const renumbered=await open({ole:wrapNative(Buffer.from(saved.savedNativeBase64,'base64')),numberingRevision:1});
 await assert.rejects(rpc('wordSessionSave',{...undo,...renumbered.binding}),/编号已变化/);
 const partial=await open({ole:wrapNative(Buffer.from(saved.savedNativeBase64,'base64')),partial:true});
 await assert.rejects(rpc('wordSessionSave',{...undo,...partial.binding}),/快照尚未载入完整/);
 assert.equal(wire.length,1,'selection-only captures cannot authorize a target rollback');
});

for(const retainRun of [true,false])test('Typing after stage removal reuses confirmed Native, with retained run = '+retainRun,async()=>{
 const source=await open(),saved=await rpc('wordSessionSave',{...source.binding,...change});
 await confirm(source);
 const next={...change,latex:'y^8+1'};
 const payload={...next,savedNativeBase64:saved.savedNativeBase64,documentIdentity:source.identity,index:source.index,sourceSha256:saved.savedNativeSha256};
 await assert.rejects(rpc('editPreview',{...payload,sourceSha256:'0'.repeat(64)}),/预览来源已变化/);
 const checked=await rpc('editPreview',payload);
 await warmed();
 const reopened=await open({ole:wrapNative(Buffer.from(saved.savedNativeBase64,'base64')),retainRun});
 const result=await rpc('wordSessionSave',{...reopened.binding,...next,target:target(reopened)});
 assert.equal(result.savedNativeSha256,checked.nativeSha256);
 assert.equal(result.saveCacheHit,retainRun,'a new baseline requires a fresh PDF');
 await confirm(reopened);
});

test('Font replacement and source document changes retire warmed results, even if the equation itself is unchanged',async()=>{
 const first=await open(),patch={...change,latex:'y^9+42'};
 await preview(first,patch);
 invalidateFontGeneration();
 assert.equal(wordSaveCacheStats().entries,0);
 assert.equal((await rpc('wordSessionSave',{...first.binding,...patch})).saveCacheHit,false);
 await confirm(first);
 const second=await open();
 await preview(second,patch);
 const replaced=await open({extra:'different+1'});
 assert.equal((await rpc('wordSessionSave',{...replaced.binding,...patch})).saveCacheHit,false);
 await confirm(replaced);
});

test('Every compilation input participates in cache identity, including clears, action and character offsets',()=>{
 const key=(edit=change,hash='source',index=1,native='owner',action='edit')=>saveKey(edit,hash,index,native,action);
 for(const patch of [{latex:'y'},{replacements:{31:'z'}},{mode:'characters'},{typography:{fullSize:14}},{ruler:[]},{ruler:undefined},{compactInline:false}])
  assert.notEqual(key({...change,...patch}),key());
 assert.notEqual(key(change,'other'),key());
 assert.notEqual(key(change,'source',0),key());
 assert.notEqual(key(change,'source',1,'different'),key());
 assert.notEqual(key(change,'source',1,'owner','insert'),key());
 assert.equal(key({...change,ruler:[{position:2048,type:3}]}),key());
});

test('Speculative saves are cancelled on input and bounded by four entries and twelve MiB',async()=>{
 const source=await open(),before=wordSaveCacheStats();
 for(let i=0;i<7;i++)await rpc('editPreview',{...change,latex:'x+'+i,input:source.read.path,index:source.index,previewOnly:true});
 assert.ok(wordSaveCacheStats().cancelled>before.cancelled);
 await rpc('validate',{latex:'x'});
 assert.equal(wordSaveCacheStats().pending,false);
 assert.ok(wordSaveCacheStats().entries<=4);
 assert.ok(wordSaveCacheStats().bytes<=12*1024*1024);
});

test('Only Word previews prewarm in the cancellable batch lane; copied documents and slides stay idle',async()=>{
 const source=await open();
 const {input,index}={input:source.read.path,index:source.index};
 const controller=new AbortController(),scheduler=createRenderScheduler();
 const lanes=[];
 const execution={signal:controller.signal,scheduler:{enqueue(job,options){
  return scheduler.enqueue(context=>{
   lanes.push({batch:inBatchRender(),priority:options.priority,signal:context.signal});
   return job(context);
  },options);
 }}};
 const {captureUndo,...copied}=change;
 await rpc('editPreview',{...copied,input,index},execution);
 assert.equal(wordSaveCacheStats().pending,false);
 await rpc('validate',{latex:'x+1',input},execution);
 assert.equal(wordSaveCacheStats().pending,false);
 await rpc('editPreview',{...change,input,index},execution);
 controller.abort();
 await warmed();
 assert.equal(lanes.length,0);
 await rpc('preview',{...change,source:{path:input,index,mode:'rebuild',replacements:{}}},{scheduler:execution.scheduler});
 await warmed();
 assert.equal(lanes.length,1);
 assert.equal(lanes[0].batch,true);assert.equal(lanes[0].priority,5);
 assert.ok(lanes[0].signal instanceof AbortSignal);
 const saved=await rpc('wordSessionSave',{...source.binding,...change});
 assert.equal(saved.saveCacheHit,true);
 await confirm(source);
});

for(const action of ['validate','preview'])test(action+' prewarms the exact Word insertion fragment without extending native-complete',async()=>{
 const source=await open({insert:true});
 const data={input:source.read.activePath,latex:'a_{10}+b^2',layout:source.read.insertionLayout,compactInline:true};
 const validated=await rpc(action,{...data,wordInsertion:true});
 await warmed();
 const draws=nativeRendererStats().helperRequests;
 const saved=await rpc('wordSessionInsert',{...source.binding,...data});
 assert.equal(saved.saveCacheHit,true);
 assert.equal(nativeRendererStats().helperRequests,draws);
 assert.equal(saved.undoId,undefined);
 const {result}=await confirm(source);
 assert.equal(hash(Buffer.from(result.native,'base64')),validated.nativeSha256);
 const doc=await inspectDocx(Buffer.from(result.docx,'base64'));
 assert.equal(doc.objects[0].nativeSha256,validated.nativeSha256);
 assert.deepEqual(Object.keys(wire[0]).sort(),['docx','height','native','pdf','session','ticket','width']);
});

test('A lost native-complete reply is recoverable only through the same committed receipt, never by retrying the write',async()=>{
 const source=await open(),delegate=globalThis.fetch;
 globalThis.fetch=async (url,options)=>{
  const response=await delegate(url,options);
  if(String(url).endsWith('native-complete')){
   await response.json();
   throw Error('simulated reply loss');
  }
  return response;
 };
 try{
  await assert.rejects(rpc('wordSessionSave',{...source.binding,...change}),{submissionState:'unknown'});
 }finally{globalThis.fetch=delegate;}
 const queued=await rpc('wordSessionStatus',{ticket:source.ticket});
 assert.deepEqual(queued,{state:'queued'});
 const {result,status}=await confirm(source,true,true);
 assert.equal(wire.length,1);
 assert.equal(status.saveResult.savedNativeBase64,result.native);
 assert.equal(status.saveResult.beforeNativeBase64,source.native);
 assert.equal(status.saveResult.savedNativeSha256,status.change.nativeSha256);
 assert.ok(status.saveResult.undoId);
 const failed=await open();
 await rpc('wordSessionSave',{...failed.binding,...change});
 assert.equal((await confirm(failed,false,true)).status.saveResult,undefined);
});

test('Validated Word update benchmark measures submission with and without idle precompilation',async t=>{
 const pairs=process.env.EQUATIONLAB_BENCH_WORD_SAVE==='1'?20:2;
 const samples=[[],[]],requests=[0,0],confirmations=[[],[]];
 for(let i=0;i<pairs;i++){
  // Alternate order. A different neighbouring equation isolates the exact
  // document digest without changing the target formula, layout or output.
  for(const hot of i%2?[1,0]:[0,1]){
   const source=await open({extra:'y_{'+i+'}+'+hot,identity:'bench:'+i+':'+hot});
   const edit={...change,latex:'\\frac{\\sum_{k=1}^{n} k^2}{\\sqrt{1+x^2}}+a_{'+i+'}'};
   await preview(source,{...edit,captureUndo:!!hot});
   const payload={...source.binding,...edit,target:target(source)};
   const draws=nativeRendererStats().helperRequests,start=performance.now();
   const saved=await rpc('wordSessionSave',payload);
   samples[hot].push(performance.now()-start);
   requests[hot]+=nativeRendererStats().helperRequests-draws;
   assert.equal(saved.saveCacheHit,!!hot);
   assert.ok(saved.undoId);
   await confirm(source);
   confirmations[hot].push(performance.now()-start);
  }
 }
 assert.equal(requests[1],0);assert.ok(requests[0]>0);
 const summarize=values=>{
  const ordered=values.toSorted((a,b)=>a-b);
  return [0.5,0.95].map(q=>ordered[Math.ceil(q*ordered.length)-1].toFixed(2)).join('/');
 };
 for(const [index,label] of ['miss','hit'].entries())
  t.diagnostic('offline Word '+label+', n='+pairs+'; p50/p95 ms submission='+summarize(samples[index])+
   ', through simulated ACK='+summarize(confirmations[index])+', CoreText calls='+requests[index]);
});
