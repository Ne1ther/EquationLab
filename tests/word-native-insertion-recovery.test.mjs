import test from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {Worker} from 'node:worker_threads';
import {localServer} from '../src/server.mjs';
import {createDocx,flatOpc} from '../src/document.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {inspectOle} from '../src/native.mjs';
import {nativeSessionOperation as operation} from '../src/word-native-session.mjs';

const ole=makeNewOle('x^2');
const native=inspectOle(ole).native.toString('base64');
const docx=(await createDocx([{ole}],{fragment:true})).toString('base64');
const pdf=Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64');
const ooxml=await flatOpc(await createDocx([]));
let sequence=0;

function insertionRequest(){
 const session=String(++sequence);
 return {session,acknowledgement:true,document:{ooxml,index:-1,identity:'recovery:1',snapshot:sequence,name:'Retry.docx'},layout:{mode:'inline',numberFormat:'(#E1)',chapter:1,section:1,equation:1}};
}
async function openInsertion(call=operation){
 const body=insertionRequest();
 const result=await call('native-insert-open',body);
 assert.equal(result.insertionReplay,true);
 return {ticket:result.ticket,session:body.session};
}

async function complete(binding,call=operation){
 await call('native-complete',{...binding,native,pdf,docx,width:1200,height:600});
}

test('a lost insert-open response can be retried only for the identical, unclaimed Word request',async()=>{
 const body=insertionRequest(),retry={...body,document:Object.fromEntries(Object.entries(body.document).reverse())};
 const open=value=>operation('native-insert-open',value);
 const [original,duplicate]=await Promise.all([open(body),open(retry)]);
 const binding={ticket:original.ticket,session:body.session};
 try{
  assert.deepEqual(duplicate,original);
  assert.deepEqual(await open(retry),original);
  for(const patch of [
   {document:{...body.document,snapshot:42}},{document:{...body.document,ooxml:ooxml+' '}},
   {document:{...body.document,insertionAfter:{index:0,nativeSha256:'0'.repeat(64)}}},
   {layout:{...body.layout,mode:'display'}},{insertionTargetCheckSupport:true}
  ])await assert.rejects(open({...body,...patch}),/already exists/);
  assert.equal((await operation('native-poll',binding)).state,'editing');
  await assert.rejects(open(body),/already exists/);
  await complete(binding);
  await assert.rejects(open(body),/already exists/);
  assert.equal((await operation('native-poll',{...binding,insertionReplay:true})).docx,docx);
  assert.deepEqual(await operation('native-ack',{...binding,ok:true}),{state:'committed'});
  await assert.rejects(open(body),/already exists/);
 }finally{
  await operation('native-cancel',binding).catch(()=>{});
  await operation('native-poll',binding).catch(()=>{});
 }
});

test('loopback HTTP reconnect recovers a lost ticket even at capacity and distinguishes 503 from 400',async t=>{
 const server=localServer(),live=[];
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const {port}=server.address();
 // Exercise the production handler without competing for the installed service port.
 t.mock.method(server,'address',()=>({port:37952}));
 t.after(async()=>{
  await new Promise(resolve=>server.close(resolve));
  for(const binding of live){
   await operation('native-cancel',binding);
   await operation('native-poll',binding);
  }
 });
 const post=body=>new Promise((resolve,reject)=>{
  const req=request({host:'127.0.0.1',port,path:'/api/native-insert-open',method:'POST',
   headers:{Host:'127.0.0.1:37952','Content-Type':'application/json'}},res=>{
   let data='';
   res.setEncoding('utf8').on('data',chunk=>{data+=chunk;});
   res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(data)}));
  });
  req.on('error',reject);
  req.end(JSON.stringify(body));
 });
 assert.equal((await post({...insertionRequest(),acknowledgement:false})).status,400);
 for(let i=0;i<63;i++)live.push(await openInsertion());
 const body=insertionRequest();
 server.prependOnceListener('request',(_,response)=>{
  response.end=data=>{
   live.push({ticket:JSON.parse(data).ticket,session:body.session});
   response.destroy();
  };
 });
 await assert.rejects(post(body),{code:'ECONNRESET'});
 assert.equal(live.length,64);
 assert.equal((await post(insertionRequest())).status,503);
 const retry=await post(body);
 assert.equal(retry.status,200);
 assert.equal(retry.data.ticket,live.at(-1).ticket);
 assert.equal((await post({...body,layout:{mode:'display'}})).status,400);
});

test('when both snapshot workers are occupied, retrying the same insertion succeeds once a slot opens',{timeout:10000},async t=>{
 const {nativeSessionOperation:call}=await import('../src/word-native-session.mjs?worker-pressure');
 const active=await openInsertion(call);
 const held=[],started=Promise.withResolvers(),post=Worker.prototype.postMessage;
 t.mock.method(Worker.prototype,'postMessage',function(data,...args){
  if(!data.xml||held.length===2)return post.call(this,data,...args);
  held.push(()=>post.call(this,data,...args));
  if(held.length===2)started.resolve();
 });
 const requests=[' ','  ','   '].map(space=>{
  const body=insertionRequest();
  body.document.ooxml+=space;
  return body;
 });
 const open=body=>call('native-insert-open',body);
 const pending=Promise.all(requests.slice(0,2).map(open));
 await started.promise;
 try{
  await assert.rejects(open(requests[2]),{code:'NATIVE_BUSY'});
  assert.equal((await call('native-poll',active)).state,'editing');
 }finally{for(const resume of held)resume();}
 const opened=await pending;
 opened.push(await open(requests[2]));
 assert.equal(new Set(opened.map(result=>result.ticket)).size,3);
 for(const {ticket} of [active,...opened]){
  await call('native-cancel',{ticket});
  await call('native-poll',{ticket});
 }
});

test('rapid abandoned opens yield to a new insertion without stealing a read, polled or completed ticket',async t=>{
 const {nativeSessionOperation:call}=await import('../src/word-native-session.mjs?open-pressure');
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 const read=await openInsertion(call),polled=await openInsertion(call),queued=await openInsertion(call);
 t.after(async()=>{
  await call('native-cancel',read).catch(()=>{});
  await call('native-poll',read).catch(()=>{});
 });
 const source=await call('native-read',read);
 await call('native-poll',polled);
 await complete(queued,call);
 const abandoned=[];
 for(let i=3;i<64;i++)abandoned.push(await openInsertion(call));
 await assert.rejects(openInsertion(call),/Too many native editing sessions/);
 t.mock.timers.tick(120_000);
 const replacement=await openInsertion(call);
 await assert.rejects(call('native-poll',abandoned[0]),/expired/);
 assert.equal((await call('native-read',read)).path,source.path);
 assert.equal((await call('native-poll',polled)).state,'editing');
 assert.equal((await call('native-poll',replacement)).state,'editing');
 assert.deepEqual(await call('native-status',queued),{state:'queued'});
 const delivery={...queued,insertionReplay:true};
 assert.equal((await call('native-poll',delivery)).docx,docx);
 await openInsertion(call);
 assert.equal((await call('native-poll',delivery)).docx,docx);
 assert.deepEqual(await call('native-ack',{...queued,ok:true}),{state:'committed'});
});

test('a lost Word insertion response can be replayed once or more until the host reports its one mutation',async()=>{
 for(const outcome of [true,false,'uncertain']){
  const binding=await openInsertion();
  await complete(binding);
  const request={...binding,insertionReplay:true};
  await assert.rejects(operation('native-poll',{ticket:binding.ticket,insertionReplay:true}),/Invalid Word insertion delivery request/);
  await assert.rejects(operation('native-poll',{...request,session:'1000'}),/Unknown or expired/);
  const lostResponse=await operation('native-poll',request);
  assert.equal(lostResponse.state,'complete');
  assert.equal(lostResponse.docx,docx);
  assert.equal(lostResponse.native,undefined);
  assert.equal(lostResponse.pdf,undefined);
  assert.deepEqual(await operation('native-status',binding),{state:'delivered'});
  await assert.rejects(operation('native-poll',binding),/replay-capable polling/);
  assert.deepEqual(await operation('native-poll',request),lostResponse);
  const acknowledgement={...binding,...outcome==='uncertain'?{ok:false,uncertain:true}:{ok:outcome}};
  const expected={state:outcome==='uncertain'?'unconfirmed':outcome?'committed':'failed'};
  assert.deepEqual(await operation('native-ack',acknowledgement),expected);
  assert.deepEqual(await operation('native-ack',acknowledgement),expected);
  await assert.rejects(operation('native-poll',request),/Unknown or expired/);
 }
});

test('an abandoned replay expires at the original delivery deadline',async()=>{
 const binding=await openInsertion();
 await complete(binding);
 const request={...binding,insertionReplay:true};
 const realNow=Date.now;
 let now=Date.now();
 Date.now=()=>now;
 try{
  await operation('native-poll',request);
  now+=59_999;
  assert.equal((await operation('native-poll',request)).state,'complete');
  now++;
  await assert.rejects(operation('native-poll',request),/Unknown or expired/);
  assert.deepEqual(await operation('native-status',binding),{state:'unconfirmed'});
 }finally{Date.now=realNow;}
 assert.deepEqual(await operation('native-ack',{...binding,ok:false}),{state:'failed'});
});

const confirmationWindow=60_000,receiptLifetime=20*60_000,receiptCapacity=256;

async function delivery(call,replay=true){
 const binding=await openInsertion(call);
 await complete(binding,call);
 await call('native-poll',replay?{...binding,insertionReplay:true}:binding);
 return binding;
}

test('older terminal receipts make room at capacity while unresolved results remain available',async t=>{
 const {nativeSessionOperation:call}=await import('../src/word-native-session.mjs?old-terminals');
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 const pending=await delivery(call);
 let first,last;
 for(let index=0;index<receiptCapacity+2;index++){
  const binding=await delivery(call);
  await call('native-ack',{...binding,ok:index%2===0});
  first??=binding;
  last=binding;
  t.mock.timers.tick(1000);
 }
 await assert.rejects(call('native-status',first),/Unknown or expired/);
 assert.deepEqual(await call('native-status',last),{state:'failed'});
 assert.deepEqual(await call('native-status',pending),{state:'unconfirmed'});
 assert.deepEqual(await call('native-ack',{...pending,ok:true}),{state:'committed'});
});

test('deliveries without a status query or acknowledgement release receipt capacity on schedule',async t=>{
 const {nativeSessionOperation:call}=await import('../src/word-native-session.mjs?abandoned-deliveries');
 const started=Date.now();
 t.mock.timers.enable({apis:['Date'],now:started});
 let first;
 for(let i=0;i<receiptCapacity;i++){
  const binding=await delivery(call,i%2===0);
  first??=binding;
  // Expire replay payloads in batches. No status queries or acknowledgements
  // should be needed to give their receipts an expiration time.
  if(i%32===31)t.mock.timers.tick(confirmationWindow);
 }
 t.mock.timers.setTime(started+confirmationWindow+receiptLifetime-1);
 await assert.rejects(openInsertion(call),/Too many unconfirmed native receipts/);
 t.mock.timers.tick(1);
 const next=await openInsertion(call);
 await assert.rejects(call('native-status',first),/Unknown or expired/);
 assert.deepEqual(await call('native-cancel',next),{ok:true,state:'cancelled'});
});

test('receipt pressure protects the freshly committed result and reserves active sessions',async t=>{
 const {nativeSessionOperation:call}=await import('../src/word-native-session.mjs?protected-terminals');
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 for(let i=0;i<receiptCapacity-1;i++){
  const binding=await delivery(call);
  await call('native-ack',{...binding,ok:false,uncertain:true});
 }
 const abandoned=await openInsertion(call);
 t.mock.timers.tick(120_000-1);
 await assert.rejects(openInsertion(call),/Too many unconfirmed native receipts/);
 t.mock.timers.tick(1);
 const final=await openInsertion(call);
 await assert.rejects(call('native-poll',abandoned),/expired/);
 await assert.rejects(openInsertion(call),/Too many unconfirmed native receipts/);
 await complete(final,call);
 await call('native-poll',{...final,insertionReplay:true});
 const ack={...final,ok:true};
 await call('native-ack',ack);
 t.mock.timers.tick(confirmationWindow-1);
 await assert.rejects(openInsertion(call),/Too many unconfirmed native receipts/);
 assert.deepEqual(await call('native-status',final),{state:'committed'});
 assert.deepEqual(await call('native-ack',ack),{state:'committed'});
 t.mock.timers.tick(1);
 const next=await openInsertion(call);
 await assert.rejects(call('native-status',final),/Unknown or expired/);
 assert.deepEqual(await call('native-cancel',next),{ok:true,state:'cancelled'});
});
