import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {dirname} from 'node:path';
import {setImmediate as tick} from 'node:timers/promises';
import {flatOpc} from '../src/document.mjs';
import {inspectOle,makeOle} from '../src/native.mjs';
import {nativeSessionOperation as op} from '../src/word-native-session.mjs';
import {createPptWorkspace} from '../src/ppt-workspace.mjs';

const initial=inspectOle(makeOle('x')).native.toString('base64');
const changed=inspectOle(makeOle('y+1')).native;
const result={native:changed.toString('base64'),pdf:Buffer.from('%PDF-1.7\n%%EOF\n').toString('base64'),width:1200,height:700};
let sequence=9900800;
async function open(t,extra={}){
 const session=String(sequence++);
 const {ticket}=await op('native-open',{session,native:initial,...extra});
 t.after(async()=>{
  await op('native-cancel',{ticket}).catch(()=>{});
  await op('native-poll',{ticket}).catch(()=>{});
 });
 return {ticket,session};
}

test('PowerPoint can recover the exact saved hash after the completion and acknowledgement replies are lost',async t=>{
 const binding=await open(t,{host:'powerpoint',acknowledgement:true,document:{identity:'ppt:/deck.pptx',slideId:258,shapeId:5}});
 const sha=createHash('sha256').update(changed).digest('hex');
 assert.equal((await op('native-complete',{...binding,...result})).savedNativeSha256,sha);
 assert.equal((await op('native-poll',binding)).state,'complete');
 assert.deepEqual(await op('native-status',binding),{state:'delivered'});
 const pending=op('native-status',{...binding,waitForAck:true});
 await op('native-ack',{...binding,ok:true});
 const receipt=await pending;
 assert.equal(receipt.change.afterNativeSha256,sha);
 assert.equal(receipt.savedNativeSha256,sha);
 assert.equal((await op('native-ack',{...binding,ok:true})).savedNativeSha256,sha);
 assert.deepEqual(await op('native-status',binding),receipt);
});

for(const failure of [false,true])test('PowerPoint refresh invalidates suspended thumbnail '+(failure?'errors':'results')+' without wiping the input during render',async()=>{
 const identity='ppt:/tmp/deck.pptx',hostId='a'.repeat(64);
 const resumed=Promise.withResolvers(),started=Promise.withResolvers();
 const sha='a'.repeat(64);
 let calls=0,old;
 const ws=createPptWorkspace({
  inspect:async bytes=>{
   const ole=Buffer.from(bytes);
   old??=ole;
   return {slideCount:1,objects:[{oleBytes:ole,nativeSha256:sha},{oleBytes:Buffer.from('second')}]};
  },
  render:async ole=>{
   calls++;
   if(calls===1){
    started.resolve(ole);
    await resumed.promise;
    if(failure)throw Error('delayed renderer failed');
   }
   return {png:Buffer.from('89504e470d0a1a0a','hex')};
  }
 });
 ws.update({hostId,active:null,presentations:[{identity,name:'deck.pptx',slideCount:1}]});
 async function refresh(){
  const open=ws.openDocument({identity});
  const {requestId}=await ws.poll({hostId,waitMs:0});
  await ws.result({hostId,requestId,ok:true,pptxBase64:Buffer.from('contents').toString('base64')});
  return open;
 }
 const before=await refresh();
 const pending=ws.thumbnails({identity,snapshotRevision:before.snapshotRevision,indices:[0,1]});
 const bytes=await started.promise;
 await refresh();
 assert.ok(old.every(b=>b===0));
 assert.equal(Buffer.from(bytes).toString(),'contents');
 resumed.resolve();
 assert.deepEqual(await pending,{ok:true,stale:true,images:[]});
 assert.ok(bytes.every(b=>b===0));
 assert.equal(calls,1);
 await ws.thumbnails({identity,indices:[0]});
 assert.equal(calls,2,'old thumbnail did not populate cache');
});

for(const operation of ['writeFile','rm'])test('Word '+operation+' is ordered on its own ticket and never blocks a separate delivery',{timeout:5000},async t=>{
 const a=await open(t),b=await open(t);
 const before=operation==='rm'?await op('native-read',a):null;
 const started=Promise.withResolvers(),resume=Promise.withResolvers();
 const original=fs[operation];
 const mock=t.mock.method(fs,operation,async(...args)=>{
  if(String(args[0]).includes('equationlab-word-native-')){
   started.resolve();
   await resume.promise;
  }
  return original(...args);
 });
 syncBuiltinESMExports();
 try{
  const work=before?op('native-cancel',a):op('native-read',a);
  await started.promise;
  const cancel=before?null:op('native-cancel',a);
  await op('native-complete',{...b,...result});
  assert.equal((await op('native-poll',b)).state,'complete');
  resume.resolve();
  const completed=await work;
  if(cancel)await cancel;
  await assert.rejects(fs.access(dirname((before??completed).path)),{code:'ENOENT'});
  assert.deepEqual(await op('native-poll',a),{state:'cancelled'});
 }finally{
  resume.resolve();
  mock.mock.restore();
  syncBuiltinESMExports();
 }
});

for(const legacy of [false,true])test('Word progressive capture returns to long polling with '+(legacy?'the 0.0.46 host':'an explicit claim'),async t=>{
 const seed=await open(t);
 const path=(await op('native-read',seed)).path;
 const ooxml=await flatOpc(await fs.readFile(path));
 const common={ooxml,index:0,name:'capture',identity:'word:001',count:1};
 const b=await open(t,{document:{...common,snapshot:1,scope:'selection'}});
 const verify=()=>op('native-read',{...b,verifyOnly:true});
 assert.equal((await verify()).stageGeneration,0);
 const read=await op('native-read',b);
 const verified=await verify();
 assert.equal(verified.stageGeneration,read.stageGeneration);
 for(const key of ['native','path','document','catalogProof'])assert.ok(!(key in verified));
 await op('native-enrich-request',{ticket:b.ticket});
 const poll={...b,waitMs:3000};
 assert.equal((await op('native-poll',poll)).loadDocument,true);
 if(legacy)assert.equal((await op('native-poll',poll)).loadDocument,true);
 else poll.documentClaimed=true;
 const waiting=op('native-poll',poll);
 await tick();
 await op('native-enrich-request',{ticket:b.ticket,catalogueCount:0});
 assert.equal(await Promise.race([waiting,tick('waiting')]),'waiting');
 await op('native-enrich',{...b,initialSnapshot:1,document:{...common,snapshot:2}});
 const full=await verify();
 assert.ok(full.stageGeneration>verified.stageGeneration);
 assert.equal(full.documentContext.snapshot,2);
 await op('native-cancel',b);
 assert.deepEqual(await waiting,{state:'cancelled'});
});
