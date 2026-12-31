import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable,Writable} from 'node:stream';
import {setImmediate as tick} from 'node:timers/promises';
import JSZip from 'jszip';
import {createDocumentSnapshotCache} from '../src/document-snapshot-cache.mjs';
import {createDocx,flatOpc,inspectDocx} from '../src/document.mjs';
import {inspectOle} from '../src/native.mjs';
import {readDocxInput} from '../src/document-audit.mjs';
import {nativeSessionOperation} from '../src/word-native-session.mjs';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {execute} from '../src/headless-cli.mjs';
import {startMcpServer} from '../src/mcp-server.mjs';

async function workspace(t){
 const dir=await fs.mkdtemp(join(tmpdir(),'equationlab-throughput-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 return dir;
}
function deferred(){
 let resolve;
 const promise=new Promise(done=>resolve=done);
 return {promise,resolve};
}

test('eight uncached thumbnails use one full native read and eight lightweight checks, including at delivery',async t=>{
 const bytes=await createDocx(Array.from({length:8},(_,i)=>({latex:'u_{'+i+'}+5'})));
 const {objects}=await inspectDocx(bytes);
 const document={index:0,count:8,identity:'test:thumbnail',snapshot:29,name:'Thumbnails',ooxml:await flatOpc(bytes)};
 const {ticket}=await nativeSessionOperation('native-open',{session:'900301',document,native:inspectOle(objects[0].ole).native.toString('base64')});
 t.after(async()=>{
  await nativeSessionOperation('native-cancel',{ticket});
  await nativeSessionOperation('native-poll',{ticket});
 });
 let full=0,verified=0,stale=false;
 t.mock.method(globalThis,'fetch',async(url,{body})=>{
  assert.equal(new URL(url).pathname,'/api/native-read');
  const request=JSON.parse(body),reply=await nativeSessionOperation('native-read',request);
  if(request.verifyOnly){
   verified++;
   for(const key of ['path','native','document'])assert.ok(!(key in reply));
   if(stale)reply.stageGeneration++;
  }else full++;
  return {ok:true,json:async()=>reply};
 });
 const request={action:'wordSessionThumbnails',payload:{ticket,indices:objects.map(o=>o.index),
  documentIdentity:document.identity,documentSnapshot:document.snapshot}};
 const {images}=await desktopRequest(request);
 assert.equal(images.length,8);
 for(const row of images)assert.match(row.image,/^data:image\/png;base64,/);
 assert.deepEqual({full,verified},{full:1,verified:8});
 stale=true;
 await assert.rejects(desktopRequest(request),/no longer current/);
 assert.equal(verified,9,'even an entirely cached batch checks its generation at delivery');
});

test('overlapping and queued file thumbnail batches draw identical native bytes only once',{timeout:5000},async t=>{
 const {nativeRendererStats}=await import('../src/font-renderer.mjs');
 const path=join(await workspace(t),'doc.docx');
 await fs.writeFile(path,await createDocx([{latex:'x_{942}+3'}]));
 const {sourceSha256}=await desktopRequest({action:'inspect',payload:{path,thumbnails:false}});
 const allQueued=deferred(),painted=deferred();
 let count=0;
 const scheduleThumbnail=async task=>{
  const position=++count;
  if(position===3)allQueued.resolve();
  await allQueued.promise;
  if(position===3)await painted.promise;
  try{return await task();}finally{painted.resolve();}
 };
 const renders=()=>{const {renderHits,renderMisses}=nativeRendererStats();return renderHits+renderMisses;};
 const before=renders();
 const results=await Promise.all(Array.from({length:3},()=>desktopRequest({
  action:'fileCopyThumbnails',payload:{path,sourceSha256,indices:[0,0]}
 },{scheduleThumbnail})));
 assert.equal(renders()-before,1);
 assert.equal(results[0].images.length,1);
 assert.match(results[0].images[0].image,/^data:image\/png;base64,/);
 assert.deepEqual(results[0],results[1]);assert.deepEqual(results[0],results[2]);
});

test('stored previews coalesce across verified paths, isolate buffers, and retry failed extractions',{timeout:5000},async t=>{
 const dir=await workspace(t),a=join(dir,'a'),b=join(dir,'b');
 await Promise.all([fs.writeFile(a,'same'),fs.writeFile(b,'same')]);
 let count=0;
 const gate=deferred(),started=deferred();
 const cache=createDocumentSnapshotCache({
  inspect:async()=>({objects:[]}),
  extractPreviews:async(bytes,paths)=>{
   count++;
   if(paths[0]==='fail'&&count===2)throw Error('failed extraction');
   started.resolve();
   await gate.promise;
   return {paths,bytes};
  }
 });
 const {contentHash}=await cache.get(a);
 await cache.get(b);
 const get=(path,paths=['a','b'])=>cache.getStoredPreviews(path,contentHash,paths);
 const batch=Array.from({length:8},(_,i)=>get(i%2?a:b));
 await started.promise;
 assert.equal(cache.stats().pendingPreviews,1);
 await tick();gate.resolve();
 const results=await Promise.all(batch);
 assert.equal(count,1);
 results[0].bytes.fill(0);results[0].paths.reverse();
 for(const other of results.slice(1)){
  assert.equal(other.bytes.toString(),'same');assert.deepEqual(other.paths,['a','b']);
 }
 assert.equal(cache.stats().pendingPreviews,0);
 await assert.rejects(get(a,['fail']),/failed extraction/);
 assert.equal(cache.stats().pendingPreviews,0);
 assert.equal((await get(b,['fail'])).bytes.toString(),'same');
 assert.equal(count,3);
});

test('DOCX and PPTX reject directories and oversized sparse files before reading bytes',async t=>{
 const dir=await workspace(t),docx=join(dir,'large.docx'),pptx=join(dir,'large.pptx');
 for(const file of [docx,pptx]){
  await fs.writeFile(file,'');
  await fs.truncate(file,128*1024*1024+1);
 }
 let reads=0;
 const original=fs.readFile;
 const mock=t.mock.method(fs,'readFile',async(path,...rest)=>{
  if([dir,docx,pptx].includes(path)){reads++;throw Error('unexpected read');}
  return original(path,...rest);
 });
 syncBuiltinESMExports();
 try{
  await assert.rejects(readDocxInput(dir),/regular file/);
  await assert.rejects(execute('inspect-pptx',{input:dir}),/regular file/);
  await assert.rejects(execute('inspect',{input:pptx}),/PowerPoint file exceeds/);
  await assert.rejects(readDocxInput(docx),/128 MiB/);
  assert.equal(reads,0);
 }finally{mock.mock.restore();syncBuiltinESMExports();}
});

const rpc=(id,method,params)=>({jsonrpc:'2.0',id,method,params});
const initialize=rpc(0,'initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'test'},capabilities:{}});
const inspect=(id,input,limit=1)=>rpc(id,'tools/call',{name:'equationlab_inspect_document',arguments:{input,limit}});
function serve(messages,onReply){
 const input=Readable.from([messages.map(item=>JSON.stringify(item)+'\n').join('')]);
 const output=new Writable({write(bytes,_,done){onReply(JSON.parse(bytes));done();}});
 return startMcpServer({input,output});
}

test('MCP pings bypass a blocked ZIP read and file inspections are bounded',{timeout:5000},async t=>{
 const dir=await workspace(t),input=join(dir,'sample.docx');
 await fs.writeFile(input,await createDocx([{latex:'x'}]));
 const load=JSZip.loadAsync,gate=deferred(),three=deferred(),ping=deferred(),replies=[];
 let active=0,peak=0;
 t.mock.method(JSZip,'loadAsync',async function(...args){
  peak=Math.max(++active,peak);
  if(active===3)three.resolve();
  try{await gate.promise;return await load.apply(this,args);}
  finally{active--;}
 });
 const calls=Array.from({length:8},(_,i)=>inspect(i+1,input));
 const running=serve([initialize,...calls,rpc('fast','ping')],reply=>{
  replies.push(reply);
  if(reply.id==='fast')ping.resolve();
 });
 try{
  await Promise.all([three.promise,ping.promise]);
  assert.deepEqual(replies.map(r=>r.id),[0,'fast']);
 }finally{gate.resolve();}
 await running;
 assert.equal(peak,3);
 assert.equal(replies.length,10);
 assert.ok(replies.slice(2).every(r=>r.result.structuredContent.returnedCount===1));
});

test('CLI, API and MCP all reject zero --limit and accept one',async t=>{
 const dir=await workspace(t),input=join(dir,'limit.docx');
 await fs.writeFile(input,await createDocx([{latex:'x'},{latex:'y'}]));
 const cli=limit=>spawnSync(process.execPath,['bin/equationlab','inspect',input,'--limit',String(limit)],{encoding:'utf8',cwd:new URL('..',import.meta.url)});
 assert.equal(cli(0).status,2);
 assert.equal(JSON.parse(cli(1).stdout).returnedCount,1);
 await assert.rejects(execute('inspect',{input,limit:0}),/Invalid --limit/);
 const replies=[];
 await serve([initialize,inspect(1,input,0),inspect(2,input,1)],reply=>replies.push(reply));
 assert.equal(replies[1].error.code,-32602);
 assert.equal(replies[2].result.structuredContent.returnedCount,1);
});
