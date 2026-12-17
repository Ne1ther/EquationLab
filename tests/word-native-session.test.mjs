import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,lstat,access} from 'node:fs/promises';
import {dirname,basename} from 'node:path';
import {Worker} from 'node:worker_threads';
import {nativeSessionOperation as operation} from '../src/word-native-session.mjs';
import {makeOle,inspectOle} from '../src/native.mjs';
import {createDocx,flatOpc,inspectDocx} from '../src/document.mjs';

const initial=inspectOle(makeOle('x^3')).native,changed=inspectOle(makeOle('x^4')).native;
const pdf=Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n').toString('base64');
const tickets=new Set();let next=1000n;
const realSetTimeout=globalThis.setTimeout;
async function open(native=initial,session=String(next++)){
 const result=await operation('native-open',{native:native.toString('base64'),session});tickets.add(result.ticket);return {...result,session};
}
async function close(ticket){
 try{await operation('native-cancel',{ticket});}catch{}
 try{await operation('native-poll',{ticket});}catch{}
 tickets.delete(ticket);
}
test.afterEach(async()=>{for(const ticket of tickets)await close(ticket);});
const resultBody=ticket=>({ticket,native:changed.toString('base64'),pdf,width:1500,height:700});
async function gone(path){await assert.rejects(access(path),error=>error.code==='ENOENT');}

async function assertWaiting(poll){
 const tick=Symbol();
 assert.equal(await Promise.race([poll,new Promise(resolve=>setImmediate(resolve,tick))]),tick,'poll returned before the event');
}
async function within80ms(action){
 const start=performance.now(),result=await action(),elapsed=performance.now()-start;
 assert.ok(elapsed<80,`expected immediate poll delivery, took ${elapsed.toFixed(2)} ms`);
 return result;
}
async function pollOn(host,send){
 const poll=operation('native-poll',{...host,waitMs:2000});
 await assertWaiting(poll);
 const [result]=await within80ms(()=>Promise.all([poll,send()]));
 return result;
}

test('native-poll wakes on completion with the full one-shot result in under 80 ms',async()=>{
 const {ticket,session}=await open();
 const result=await pollOn({ticket,session},()=>operation('native-complete',resultBody(ticket)));
 assert.deepEqual(result,{state:'complete',native:changed.toString('base64'),pdf,width:1500,height:700});
 await assert.rejects(operation('native-poll',{ticket,waitMs:2000}),/Unknown or expired/);
});

test('concurrent native-poll requests wake together but only one consumes the completed session',async()=>{
 const {ticket}=await open();
 const polls=[2000,5000].map(waitMs=>operation('native-poll',{ticket,waitMs}));
 await assertWaiting(Promise.race(polls));
 const [results]=await within80ms(()=>Promise.all([Promise.allSettled(polls),operation('native-complete',resultBody(ticket))]));
 assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
 assert.equal(results.find(result=>result.status==='fulfilled').value.state,'complete');
 assert.match(results.find(result=>result.status==='rejected').reason.message,/Unknown or expired native session/);
});

test('aborting native-poll releases all waiter slots without waiting for a host event',async()=>{
 const {ticket,session}=await open(),controller=new AbortController();
 const poll=()=>operation('native-poll',{ticket,session,waitMs:1500},{signal:controller.signal});
 const waiting=Array.from({length:8},poll);
 await assert.rejects(poll(),/busy/);
 controller.abort();
 await within80ms(()=>Promise.all(waiting.map(p=>assert.rejects(p,{name:'AbortError'}))));
 assert.deepEqual(await pollOn({ticket,session},()=>operation('native-cancel',{ticket})),{state:'cancelled'});
});

test('aborting a woken or pre-aborted native-poll leaves the result and receipt queued',async()=>{
 const session=String(next++),native=initial.toString('base64');
 const {ticket}=await operation('native-open',{session,native,acknowledgement:true});
 tickets.add(ticket);
 const blocker=await open(),controller=new AbortController(),binding={ticket,session};
 const poll=()=>operation('native-poll',{...binding,waitMs:1500},{signal:controller.signal});
 const waiting=poll();
 await assertWaiting(waiting);
 const complete=operation('native-complete',resultBody(ticket));
 // The woken poll must re-enter serial() behind this asynchronous staging job.
 const reading=operation('native-read',{ticket:blocker.ticket});
 await complete;
 controller.abort();
 await Promise.all([reading,assert.rejects(waiting,{name:'AbortError'})]);
 await assert.rejects(poll(),{name:'AbortError'});
 assert.deepEqual(await operation('native-status',binding),{state:'queued'});
 assert.deepEqual(await operation('native-poll',binding),{state:'complete',native:changed.toString('base64'),pdf,width:1500,height:700});
 assert.deepEqual(await operation('native-status',binding),{state:'delivered'});
 await operation('native-ack',{...binding,ok:true});
});

test('native-poll wakes on cancellation and leaves the queue free for another session',async()=>{
 const {ticket}=await open();
 const poll=operation('native-poll',{ticket,waitMs:2000});
 await assertWaiting(poll);
 const other=await open();
 assert.equal((await operation('native-read',{ticket:other.ticket})).session,other.session);
 await operation('native-complete',resultBody(other.ticket));
 assert.equal((await operation('native-poll',{ticket:other.ticket,waitMs:2000})).state,'complete');
 await assertWaiting(poll);
 const [result]=await within80ms(()=>Promise.all([poll,operation('native-cancel',{ticket})]));
 assert.deepEqual(result,{state:'cancelled'});
});

test('native-poll wakes on navigation with the requested index',async()=>{
 const session=String(next++),ooxml=await flatOpc(await createDocx([{ole:makeOle('x^3')},{ole:makeOle('y+5')}]));
 const {ticket}=await operation('native-open',{session,native:initial.toString('base64'),document:{ooxml,index:0,name:'navigate'}});
 tickets.add(ticket);
 const result=await pollOn({ticket,session},()=>operation('native-navigate',{ticket,index:1}));
 assert.deepEqual(result,{state:'navigate',index:1});
});

test('native-poll wakes on enrichment and immediately repeats pending catalogue signals',async()=>{
 const session=String(next++),ooxml=await flatOpc(await createDocx([{ole:makeOle('x^3')}]));
 const document={ooxml,index:0,name:'partial',identity:'word:partial',snapshot:1,count:2,scope:'selection'};
 const {ticket}=await operation('native-open',{session,native:initial.toString('base64'),document});
 tickets.add(ticket);
 const result=await pollOn({ticket,session},()=>operation('native-enrich-request',{ticket,catalogueCount:0}));
 assert.deepEqual(result,{state:'editing',loadDocument:true,cataloguePreview:true,catalogueEncoding:'deflate-base64'});
 assert.deepEqual(await within80ms(()=>operation('native-poll',{ticket,session,waitMs:2000})),result);
});

test('native-poll bounds concurrent waiters and wakes all of them on rebind',async()=>{
 const session=String(next++),ownerAnchor={identity:'word:77',snapshot:200,index:0};
 const {ticket}=await operation('native-open',{session,native:initial.toString('base64'),ownerAnchor});
 tickets.add(ticket);
 const poll=()=>operation('native-poll',{ticket,session,waitMs:2000});
 const waiting=Array.from({length:8},poll);
 await assert.rejects(poll(),/busy/);
 await assertWaiting(Promise.race(waiting));
 const expected={state:'editing',rebindDocument:true};
 const [results]=await within80ms(()=>Promise.all([Promise.all(waiting),operation('native-rebind-request',{ticket,start:true})]));
 for(const result of results)assert.deepEqual(result,expected);
 assert.deepEqual(await within80ms(poll),expected);
});

test('native-poll wakes for insertion verification and accepts the answer without waiting again',async()=>{
 const session=String(next++),document={ooxml:await flatOpc(await createDocx([])),index:-1,name:'insert',identity:'word:insert',snapshot:1};
 const {ticket}=await operation('native-insert-open',{session,acknowledgement:true,insertionTargetCheckSupport:true,layout:{mode:'inline'},document});
 tickets.add(ticket);
 const host={ticket,session,insertionReplay:true};
 let verification;
 const challenge=await pollOn(host,()=>{verification=operation('native-insert-verify',{ticket});});
 const nonce=challenge.verifyInsertionTarget;
 assert.match(nonce,/^[a-f0-9]{64}$/);
 assert.deepEqual(await within80ms(()=>operation('native-poll',{...host,waitMs:2000})),challenge);
 const answer=await within80ms(()=>operation('native-poll',{...host,waitMs:2000,insertionTargetCheck:{nonce,valid:true}}));
 assert.deepEqual(answer,{state:'editing'});
 assert.deepEqual(await verification,{verified:true});
});

async function replayInsertion(){
 const session=String(next++),document={ooxml:await flatOpc(await createDocx([])),index:-1,name:'insert',identity:'word:insert',snapshot:1};
 const {ticket}=await operation('native-insert-open',{session,acknowledgement:true,layout:{mode:'inline'},document});
 tickets.add(ticket);
 const binding={ticket,session},host={...binding,insertionReplay:true};
 const docx=(await createDocx([{ole:makeOle('x^4')}],{fragment:true})).toString('base64');
 return {binding,host,docx,complete:()=>operation('native-complete',{...resultBody(ticket),docx})};
}

test('a rejected ninth replay poll leaves all eight legacy insertion waiters in one-shot mode',async()=>{
 const {binding,host,docx,complete}=await replayInsertion();
 const waiting=Array.from({length:8},()=>operation('native-poll',{...binding,waitMs:1500}));
 await assert.rejects(operation('native-poll',{...host,waitMs:1500}),/busy/);
 const [results]=await Promise.all([Promise.allSettled(waiting),complete()]);
 const delivered=results.filter(r=>r.status==='fulfilled');
 const receipt=await operation('native-status',binding);
 assert.deepEqual({count:delivered.length,receipt:receipt.state},{count:1,receipt:'delivered'});
 assert.deepEqual(delivered[0].value,{state:'complete',native:changed.toString('base64'),pdf,width:1500,height:700,docx,insertionMode:'inline',insertionNumberFormat:null});
 for(const result of results)if(result.status==='rejected')assert.match(result.reason.message,/Unknown or expired native session/);
 assert.deepEqual(await operation('native-ack',{...binding,ok:true}),{state:'committed'});
});

test('a legacy poll queued immediately after completion cannot steal any of eight waiting Word insertion replays',async()=>{
 const {binding,host,docx,complete}=await replayInsertion();
 const waiting=Array.from({length:8},()=>operation('native-poll',{...host,waitMs:1500}));
 await assertWaiting(Promise.race(waiting));
 const [deliveries]=await Promise.all([Promise.all(waiting),complete(),assert.rejects(operation('native-poll',binding),/replay-capable polling/)]);
 const expected={state:'complete',docx,insertionMode:'inline',insertionNumberFormat:null};
 for(const delivery of deliveries)assert.deepEqual(delivery,expected);
 assert.deepEqual(await operation('native-poll',host),expected);
 assert.deepEqual(await operation('native-status',binding),{state:'delivered'});
 assert.deepEqual(await operation('native-ack',{...binding,ok:true}),{state:'committed'});
 await assert.rejects(operation('native-poll',host),/Unknown or expired/);
});

test('a disconnected replay host keeps its insertion queued for a replay-capable retry',async()=>{
 const {binding,host,docx,complete}=await replayInsertion(),controller=new AbortController();
 const waiting=operation('native-poll',{...host,waitMs:1500},{signal:controller.signal});
 await assertWaiting(waiting);
 controller.abort();
 await assert.rejects(waiting,{name:'AbortError'});
 await complete();
 await assert.rejects(operation('native-poll',{ticket:binding.ticket}),/replay-capable polling/);
 assert.deepEqual(await operation('native-status',binding),{state:'queued'});
 assert.equal((await operation('native-poll',host)).docx,docx);
 assert.deepEqual(await operation('native-ack',{...binding,ok:true}),{state:'committed'});
});

test('native-poll validates waitMs and keeps zero and omitted waits immediate',async()=>{
 const {ticket,session}=await open();
 for(const waitMs of [undefined,null,false,true,'1',{},[],NaN,Infinity,-1,1.5,5001,Number.MAX_SAFE_INTEGER+1]){
  await assert.rejects(operation('native-poll',{ticket,waitMs}),/waitMs/);
 }
 await assert.rejects(operation('native-read',{ticket,waitMs:0}),/request fields/);
 await assert.rejects(operation('native-poll',{ticket,session:String(next++),waitMs:2000}),/Unknown or expired/);
 await assert.rejects(operation('native-poll',{ticket,session,insertionReplay:true,waitMs:2000}),/Only Word insertions/);
 for(const body of [{ticket},{ticket,waitMs:0}])assert.deepEqual(await within80ms(()=>operation('/api/native-poll',body)),{state:'editing'});
});

test('native-poll observes each deadline independently and expires with its session',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 const {ticket}=await open();
 const long=operation('native-poll',{ticket,waitMs:5000}),short=operation('native-poll',{ticket,waitMs:25});
 await assertWaiting(short);
 t.mock.timers.tick(24);
 await assertWaiting(short);
 t.mock.timers.tick(1);
 assert.deepEqual(await short,{state:'editing'});
 await assertWaiting(long);
 t.mock.timers.tick(4975);
 assert.deepEqual(await long,{state:'editing'});
 t.mock.timers.tick(20*60*1000-5000-1);
 const expiring=operation('native-poll',{ticket,waitMs:2000});
 await assertWaiting(expiring);
 t.mock.timers.tick(1);
 await assert.rejects(expiring,/Unknown or expired native session/);
});

test('a reserved cold open shares one worker and cannot queue ahead of a save or expose another owner',{timeout:10000},async t=>{
 const active=await open();
 const xml=await flatOpc(await createDocx([{ole:makeOle('x^3')},{ole:makeOle('x^4')}]));
 const body={session:String(next++),native:initial.toString('base64'),document:{ooxml:xml,index:0,count:2,name:'shared',identity:'shared:A',snapshot:1}};
 const post=Worker.prototype.postMessage,started=Promise.withResolvers();
 let jobs=0;
 t.mock.method(Worker.prototype,'postMessage',function(data,...args){
  if(data.xml!==xml)return post.call(this,data,...args);
  jobs++;
  started.resolve(()=>post.call(this,data,...args));
 });
 const first=operation('native-open',body);
 const resume=await started.promise;
 const second=operation('native-open',{...body,session:String(next++),native:changed.toString('base64'),document:{...body.document,index:1,identity:'shared:B'}});
 try{
  await assert.rejects(operation('native-open',body),/already exists/);
  const complete=await operation('native-complete',resultBody(active.ticket));
  assert.equal(complete.state,'complete');
  assert.equal((await operation('native-poll',{ticket:active.ticket})).state,'complete');
  assert.equal(jobs,1);
 }finally{resume();}
 const entries=await Promise.all([first,second]);
 for(const {ticket} of entries)tickets.add(ticket);
 assert.deepEqual(entries.map(entry=>entry.documentContext.index),[0,1]);
 assert.deepEqual(entries.map(entry=>entry.documentContext.identity),['shared:A','shared:B']);
 const a=await operation('native-read',{ticket:entries[0].ticket});
 await close(entries[0].ticket);
 const b=await operation('native-read',{ticket:entries[1].ticket});
 assert.notEqual(a.document.path,b.document.path);
 assert.equal(a.document.sourceSha256,b.document.sourceSha256);
 assert.equal(b.native,changed.toString('base64'));
});

test('Native open/read stages a private DOCX with the exact original Equation Native and stable ticket',async()=>{
 const session=await open();assert.match(session.ticket,/^[a-f0-9]{64}$/);assert.equal(session.editorUrl,'equationlab://word-edit/'+session.ticket);
 assert.deepEqual(await operation('/api/native-poll',{ticket:session.ticket}),{state:'editing'});
 const read=await operation('native-read',{ticket:session.ticket,session:session.session});assert.equal(read.ticket,session.ticket);assert.equal(read.session,session.session);assert.equal(read.native,initial.toString('base64'));
 assert.equal(basename(read.path),'equation.docx');assert.match(basename(dirname(read.path)),/^equationlab-word-native-/);assert.ok(!read.path.includes(session.ticket));
 assert.equal((await lstat(dirname(read.path))).mode&0o777,0o700);assert.equal((await lstat(read.path)).mode&0o777,0o600);
 const doc=await inspectDocx(await readFile(read.path));assert.equal(doc.objects.length,1);assert.deepEqual(inspectOle(doc.objects[0].ole).native,initial);
 assert.equal((await operation('native-read',{ticket:session.ticket})).path,read.path,'repeated reads reuse one private staging document');
});

test('Complete cleans staging and produces one consumable final poll with checked native/PDF/extents',async()=>{
 const session=await open(),read=await operation('native-read',{ticket:session.ticket}),body=resultBody(session.ticket);
 assert.deepEqual(await operation('native-complete',body),{ok:true,checked:true,state:'complete'});await gone(read.path);await gone(dirname(read.path));
 await assert.rejects(operation('native-complete',body),/no longer editing/);await assert.rejects(operation('native-cancel',{ticket:session.ticket}),/no longer editing/);await assert.rejects(operation('native-read',{ticket:session.ticket}),/no longer editing/);
 const final=await operation('native-poll',{ticket:session.ticket});assert.deepEqual(final,{state:'complete',native:changed.toString('base64'),pdf,width:1500,height:700});
 await assert.rejects(operation('native-poll',{ticket:session.ticket}),/Unknown or expired/);tickets.delete(session.ticket);
 const reused=await open(initial,session.session);assert.notEqual(reused.ticket,session.ticket);
});

test('Cancel removes the staged file, keeps the input untouched and reports cancellation once',async()=>{
 const source=Buffer.from(initial),saved=Buffer.from(source),session=await open(source),read=await operation('native-read',{ticket:session.ticket});
 assert.deepEqual(await operation('native-cancel',{ticket:session.ticket}),{ok:true,state:'cancelled'});assert.deepEqual(source,saved);await gone(read.path);await gone(dirname(read.path));
 await assert.rejects(operation('native-complete',resultBody(session.ticket)),/no longer editing/);
 assert.deepEqual(await operation('native-poll',{ticket:session.ticket}),{state:'cancelled'});await assert.rejects(operation('native-read',{ticket:session.ticket}),/Unknown or expired/);tickets.delete(session.ticket);
});

test('Independent sessions cannot use a ticket with another uint64 identity or affect each other',async()=>{
 const a=await open(initial),b=await open(changed);
 for(const command of ['native-read','native-poll','native-cancel'])await assert.rejects(operation(command,{ticket:a.ticket,session:b.session}),/Unknown or expired/);
 await assert.rejects(operation('native-complete',{...resultBody(a.ticket),session:b.session}),/Unknown or expired/);
 const [ra,rb]=await Promise.all([operation('native-read',{ticket:a.ticket}),operation('native-read',{ticket:b.ticket})]);assert.notEqual(ra.path,rb.path);assert.equal(ra.native,initial.toString('base64'));assert.equal(rb.native,changed.toString('base64'));
 await operation('native-complete',{...resultBody(a.ticket),session:a.session});assert.deepEqual(await operation('native-poll',{ticket:b.ticket}),{state:'editing'});assert.equal((await operation('native-read',{ticket:b.ticket})).native,changed.toString('base64'));
});

test('Uint64 identifiers and tickets are strict, duplicate identities and unknown request fields reject',async()=>{
 for(const session of [undefined,null,1,-1,'','-1','+1','01',' 1','1.0','1e3','18446744073709551616','999999999999999999999'])await assert.rejects(operation('native-open',{session,native:initial.toString('base64')}),/identifier/);
 const session=await open(initial,'18446744073709551615');await assert.rejects(operation('native-open',{session:session.session,native:initial.toString('base64')}),/already exists/);
 await open(initial,'0');
 for(const ticket of [undefined,null,10,'','a'.repeat(63),'A'.repeat(64),'0'.repeat(65),'../../private',' '+session.ticket])await assert.rejects(operation('native-poll',{ticket}),/ticket/);
 await assert.rejects(operation('native-poll',{ticket:'0'.repeat(64)}),/Unknown or expired/);
 await assert.rejects(operation('native-poll',{ticket:session.ticket,session:'01'}),/identifier/);
 await assert.rejects(operation('native-read',{ticket:session.ticket,path:'/tmp/untrusted.docx'}),/request fields/);
 await assert.rejects(operation('native-open',[]),/request/);await assert.rejects(operation('other',{}),/Unknown native/);
});

test('Payload validation is atomic: malformed base64/native/PDF and invalid HIMETRIC do not finish a session',async()=>{
 const session=await open(),valid=initial.toString('base64'),badHeader=Buffer.from(initial);badHeader.writeUInt32LE(initial.length,8);
 for(const native of [null,initial,'',valid+'\n',valid.replace(/.$/,'!'),'data:application/octet-stream;base64,'+valid,'Zh==',badHeader.toString('base64'),makeOle('x').toString('base64')])await assert.rejects(operation('native-open',{session:String(next++),native}));
 for(const extent of [undefined,null,0,-1,1.5,'1500',NaN,Infinity,2147483648])await assert.rejects(operation('native-complete',{...resultBody(session.ticket),width:extent}),/HIMETRIC/);
 for(const candidate of ['',Buffer.from('%PDF-1.4').toString('base64'),Buffer.from('%PDF-9.9\n').toString('base64'),Buffer.from('not PDF').toString('base64'),pdf+'\n'])await assert.rejects(operation('native-complete',{...resultBody(session.ticket),pdf:candidate}));
 await assert.rejects(operation('native-complete',{...resultBody(session.ticket),native:badHeader.toString('base64')}),/Equation Native/);
 assert.deepEqual(await operation('native-poll',{ticket:session.ticket}),{state:'editing'});assert.equal((await operation('native-read',{ticket:session.ticket})).native,valid);
 await operation('native-complete',resultBody(session.ticket));assert.equal((await operation('native-poll',{ticket:session.ticket})).state,'complete');tickets.delete(session.ticket);
});

test('Concurrent read/cancel and complete/complete are serialized without orphan staging or duplicate commits',async()=>{
 const a=await open();
 const [read,cancel]=await Promise.all([operation('native-read',{ticket:a.ticket}),operation('native-cancel',{ticket:a.ticket})]);assert.equal(cancel.state,'cancelled');await gone(read.path);await gone(dirname(read.path));
 const b=await open(),results=await Promise.allSettled([operation('native-complete',resultBody(b.ticket)),operation('native-complete',resultBody(b.ticket))]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);assert.equal((await operation('native-poll',{ticket:b.ticket})).state,'complete');tickets.delete(b.ticket);
 const body={session:String(next++),native:initial.toString('base64')},pending=operation('native-open',body);body.session='invalid';body.native='invalid';
 const snapshot=await pending;tickets.add(snapshot.ticket);assert.equal((await operation('native-read',{ticket:snapshot.ticket})).native,initial.toString('base64'),'caller mutation cannot change a queued, validated request');
});

test('64 outstanding sessions are isolated and consuming a terminal state frees a slot',async()=>{
 const opened=[];for(let i=0;i<64;i++)opened.push(await open());
 assert.equal(new Set(opened.map(o=>o.ticket)).size,64);
 await assert.rejects(open(),/Too many/);await operation('native-cancel',{ticket:opened[0].ticket});await assert.rejects(open(),/Too many/,'an unconsumed terminal result still occupies its bounded slot');
 assert.equal((await operation('native-poll',{ticket:opened[0].ticket})).state,'cancelled');tickets.delete(opened[0].ticket);await open();
});

test('Twenty-minute expiration removes private staging without a later service request',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 const session=await open(),read=await operation('native-read',{ticket:session.ticket});
 t.mock.timers.tick(20*60*1000-1);assert.deepEqual(await operation('native-poll',{ticket:session.ticket}),{state:'editing'});
 t.mock.timers.tick(1);
 let deleted=false;for(let i=0;i<30;i++){
  try{await access(read.path);}catch(error){if(error.code==='ENOENT'){deleted=true;break;}throw error;}
  await new Promise(resolve=>realSetTimeout(resolve,10));
 }
 assert.equal(deleted,true,'the expiry timer must delete staging even while the UI is idle');await gone(dirname(read.path));
 await assert.rejects(operation('native-poll',{ticket:session.ticket}),/Unknown or expired/);tickets.delete(session.ticket);
 t.mock.timers.reset();
 const replacement=await open(initial,session.session);assert.notEqual(replacement.ticket,session.ticket);
});

test('An accepted result that Word never receives expires as a definitive failed acknowledgement',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 const sessionId=String(next++),opened=await operation('native-open',{session:sessionId,native:initial.toString('base64'),acknowledgement:true});tickets.add(opened.ticket);
 await operation('native-complete',{...resultBody(opened.ticket),session:sessionId});
 assert.deepEqual(await operation('native-status',{ticket:opened.ticket}),{state:'queued'});
 t.mock.timers.tick(20*60*1000);
 assert.deepEqual(await operation('native-status',{ticket:opened.ticket}),{state:'failed'},'an undelivered payload cannot remain pending after its session expires');
 tickets.delete(opened.ticket);t.mock.timers.reset();
});

function nativeOfSize(size){
 const parsed=inspectOle(makeOle('x')),chunks=[parsed.header,parsed.data.subarray(0,-1)];let remaining=size-parsed.native.length;
 while(remaining){
  let total=Math.min(65539,remaining);if(remaining-total===1)total--;if(total===257||total===258)total-=2;
  if(total<2)throw Error('Fixture dimension cannot be represented');
  if(total<=256)chunks.push(Buffer.from([100,total-2]),Buffer.alloc(total-2));
  else{const head=Buffer.alloc(4);head[0]=100;head[1]=255;head.writeUInt16LE(total-4,2);chunks.push(head,Buffer.alloc(total-4));}
  remaining-=total;
 }
 chunks.push(Buffer.from([0]));const native=Buffer.concat(chunks);native.writeUInt32LE(native.length-28,8);return native;
}
test('The 16 MiB limit applies to decoded native and PDF blobs, including legal boundary payloads',async()=>{
 const maximum=16*1024*1024,native=nativeOfSize(maximum);assert.equal(native.length,maximum);
 const session=await open(native);await assert.rejects(operation('native-open',{session:String(next++),native:Buffer.concat([native,Buffer.from([0])]).toString('base64')}),/oversized/);
 await close(session.ticket);
 const small=await open(),largePdf=Buffer.alloc(maximum);largePdf.write('%PDF-1.7\n');
 await assert.rejects(operation('native-complete',{...resultBody(small.ticket),pdf:Buffer.concat([largePdf,Buffer.from([0])]).toString('base64')}),/oversized/);
 await operation('native-complete',{...resultBody(small.ticket),pdf:largePdf.toString('base64')});const final=await operation('native-poll',{ticket:small.ticket});assert.equal(Buffer.from(final.pdf,'base64').length,maximum);tickets.delete(small.ticket);
});
test('Host save receipts bind uint64 identity, distinguish delivery from persistence, and expose no formula',async()=>{
 const native=inspectOle(makeOle('x')).native,session='99000001';
 const opened=await operation('native-open',{session,native:native.toString('base64'),acknowledgement:true});tickets.add(opened.ticket);
 assert.equal((await operation('native-read',{ticket:opened.ticket})).acknowledgement,true);
 await operation('native-complete',{...resultBody(opened.ticket),session});
 assert.deepEqual(await operation('native-status',{ticket:opened.ticket}),{state:'queued'});
 const confirmation=operation('native-status',{ticket:opened.ticket,waitForAck:true});
 await assert.rejects(operation('native-ack',{ticket:opened.ticket,session,ok:true}),/Invalid native acknowledgement/);
 await operation('native-poll',{ticket:opened.ticket});tickets.delete(opened.ticket);
 assert.deepEqual(await operation('native-status',{ticket:opened.ticket}),{state:'delivered'});
 await assert.rejects(operation('native-ack',{ticket:opened.ticket,session:'99000002',ok:true}),/Unknown or expired/);
 assert.deepEqual(await operation('native-ack',{ticket:opened.ticket,session,ok:true}),{state:'committed'});
 assert.deepEqual(await confirmation,{state:'committed'});
 assert.deepEqual(await operation('native-ack',{ticket:opened.ticket,session,ok:true}),{state:'committed'},'repeating the same acknowledgement returns its terminal state');
 assert.deepEqual(await operation('native-status',{ticket:opened.ticket}),{state:'committed'});
 await assert.rejects(operation('native-ack',{ticket:opened.ticket,session,ok:false}),/Conflicting/);
});

test('A failed host acknowledgement is also idempotent and rejects a conflicting retry',async()=>{
 const session='99000002',opened=await operation('native-open',{session,native:initial.toString('base64'),acknowledgement:true});tickets.add(opened.ticket);
 await operation('native-complete',{...resultBody(opened.ticket),session});await operation('native-poll',{ticket:opened.ticket});tickets.delete(opened.ticket);
 assert.deepEqual(await operation('native-ack',{ticket:opened.ticket,session,ok:false}),{state:'failed'});
 assert.deepEqual(await operation('native-ack',{ticket:opened.ticket,session,ok:false}),{state:'failed'});
 await assert.rejects(operation('native-ack',{ticket:opened.ticket,session,ok:true}),/Conflicting native acknowledgement/);
});

test('P2-1: concurrent read-only waitForAck observers share one bounded wait Promise without throwing',async()=>{
 const session='99000003',opened=await operation('native-open',{session,native:initial.toString('base64'),acknowledgement:true});tickets.add(opened.ticket);
 await operation('native-complete',{...resultBody(opened.ticket),session});
 await operation('native-poll',{ticket:opened.ticket});tickets.delete(opened.ticket);
 const wait1=operation('native-status',{ticket:opened.ticket,waitForAck:true});
 const wait2=operation('native-status',{ticket:opened.ticket,waitForAck:true});
 // Let both observers register on the shared wait Promise before acknowledging.
 await new Promise(resolve=>setTimeout(resolve,25));
 await operation('native-ack',{ticket:opened.ticket,session,ok:true});
 const [r1,r2]=await Promise.all([wait1,wait2]);
 assert.deepEqual(r1,{state:'committed'});
 assert.deepEqual(r2,{state:'committed'});
});

test('an explicit no-document render accepts a null snapshot and rejects mixed bindings',async()=>{
 const {ticket}=await open(),body={...resultBody(ticket),renderedDocumentScope:'none'};
 await assert.rejects(operation('native-complete',{...body,renderedDocumentSnapshot:80}),/rendered document/i);
 await assert.rejects(operation('native-complete',{...resultBody(ticket),renderedDocumentSnapshot:null}),/rendered document/i);
 assert.equal((await operation('native-complete',{...body,renderedDocumentSnapshot:null})).state,'complete');
});

test('P0-2: single-equation Word session safely rebinds document context after SHA verification and rejects mismatch',async()=>{
 const {createDocx,flatOpc}=await import('../src/document.mjs');
 const eq1=makeOle('x^{2}+1'),eq2=makeOle('y^{2}+2');
 const eq1Native=inspectOle(eq1).native;
 const docx=await createDocx([{ole:eq1},{ole:eq2}]);
 const opc=await flatOpc(docx);
 const session=String(next++);
 // 1. Open without document context AND without ownerAnchor -> rebind is refused cleanly (cannot blind-bind foreign copy).
 {
  const unanchoredSession=String(next++);
  const unanchored=await operation('native-open',{session:unanchoredSession,native:eq1Native.toString('base64'),acknowledgement:true});
  tickets.add(unanchored.ticket);
  assert.deepEqual(await operation('native-rebind-request',{ticket:unanchored.ticket,start:true}),{state:'failed',reason:'missing-anchor'});
  await assert.rejects(
   operation('native-rebind',{
    ticket:unanchored.ticket,session:unanchoredSession,
    anchor:{identity:'word:99',snapshot:100,index:0},
    document:{ooxml:opc,index:0,name:'foreign-copy.docx',identity:'word:99',snapshot:101},
   }),
   /original equation anchor/,
  );
  assert.equal((await operation('native-read',{ticket:unanchored.ticket})).documentContext.state,'missing');
  await close(unanchored.ticket);
 }

 // 2. Open without document context WITH ownerAnchor (simulating anchored double-click capture timeout fallback).
 const opened=await operation('native-open',{
  session,native:eq1Native.toString('base64'),acknowledgement:true,
  ownerAnchor:{identity:'word:77',snapshot:200,index:0},
 });
 tickets.add(opened.ticket);
 assert.equal(opened.documentContext.state,'missing');
 const initialRead=await operation('native-read',{ticket:opened.ticket});
 assert.equal(initialRead.document,undefined);

 // 3. UI requests rebind -> native-poll advertises rebindDocument:true.
 assert.deepEqual(await operation('native-rebind-request',{ticket:opened.ticket,start:true}),{state:'pending'});
 const poll1=await operation('native-poll',{ticket:opened.ticket,session});
 assert.equal(poll1.state,'editing');
 assert.equal(poll1.rebindDocument,true);

 // 4. Foreign document B containing an identical-byte copy of eq1 is strictly rejected despite identical Native SHA.
 await assert.rejects(
  operation('native-rebind',{
   ticket:opened.ticket,session,
   anchor:{identity:'word:88',snapshot:200,index:0},
   document:{ooxml:opc,index:0,name:'other.docx',identity:'word:88',snapshot:201},
  }),
  /does not match the original equation anchor/,
 );
 assert.deepEqual(await operation('native-rebind-request',{ticket:opened.ticket}),{state:'failed',reason:'mismatch'});
 assert.equal((await operation('native-read',{ticket:opened.ticket})).documentContext.state,'missing');

 // 5. Wrong equation index (index mismatch against ownerAnchor) is rejected cleanly while preserving the live single-equation session.
 assert.deepEqual(await operation('native-rebind-request',{ticket:opened.ticket,start:true}),{state:'pending'});
 await assert.rejects(
  operation('native-rebind',{
   ticket:opened.ticket,session,
   anchor:{identity:'word:77',snapshot:200,index:0},
   document:{ooxml:opc,index:1,name:'paper.docx',identity:'word:77',snapshot:201},
  }),
  /does not match the original equation anchor/,
 );
 assert.deepEqual(await operation('native-rebind-request',{ticket:opened.ticket}),{state:'failed',reason:'mismatch'});
 assert.equal((await operation('native-read',{ticket:opened.ticket})).documentContext.state,'missing');

 // 6. Retry rebind with matching ownerAnchor + fresh snapshot + matching equation SHA -> upgrades session context and enables numbering support.
 assert.deepEqual(await operation('native-rebind-request',{ticket:opened.ticket,start:true}),{state:'pending'});
 const rebound=await operation('native-rebind',{
  ticket:opened.ticket,session,
  anchor:{identity:'word:77',snapshot:200,index:0},
  numberingSupport:true,numberingContextSupport:true,numberingExistingSupport:true,
  document:{ooxml:opc,index:0,name:'paper.docx',identity:'word:77',snapshot:202},
 });
 assert.equal(rebound.ok,true);
 assert.equal(rebound.documentContext.state,'available');
 assert.equal(rebound.documentContext.identity,'word:77');
 assert.equal(rebound.documentContext.count,2);

 const ready=await operation('native-rebind-request',{ticket:opened.ticket});
 assert.equal(ready.state,'available');
 const afterRead=await operation('native-read',{ticket:opened.ticket});
 assert.equal(afterRead.document.identity,'word:77');
 assert.equal(afterRead.document.index,0);
 assert.equal(afterRead.numberingSupport,true);
 assert.equal(afterRead.numberingContextSupport,true);
 assert.equal(afterRead.numberingExistingSupport,true);
 const stale={...resultBody(opened.ticket),session,renderedDocumentScope:'none'};
 await assert.rejects(operation('native-complete',{...stale,renderedDocumentSnapshot:202}),/rendered document/i);
 await assert.rejects(operation('native-complete',stale),{code:'SNAPSHOT_UPGRADED',statusCode:409,submissionState:'rejected'});
 await assert.rejects(operation('native-status',{ticket:opened.ticket}),/Unknown or expired native receipt/);
 await access(initialRead.path);
 await access(afterRead.document.path);
 assert.deepEqual(await operation('native-read',{ticket:opened.ticket}),afterRead);
 const poll2=await operation('native-poll',{ticket:opened.ticket,session});
 assert.equal(poll2.rebindDocument,undefined);
 await close(opened.ticket);
});
