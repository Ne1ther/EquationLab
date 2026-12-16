import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {localServer} from '../src/server.mjs';
import {APP_VERSION} from '../src/version.mjs';
import {makeOle,inspectOle} from '../src/native.mjs';
import {createDocx,flatOpc} from '../src/document.mjs';

test('Local native Word service restricts hosts and origins and serves only its API',async()=>{
 const server=localServer({port:0});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${server.address().port}`;
 try{
  const health=await fetch(base+'/api/health').then(r=>r.json());assert.equal(health.app,'Equation Lab');assert.equal(health.version,APP_VERSION);assert.equal('tls' in health,false);
  const request={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({latex:'x^{2}'})};
  assert.equal((await fetch(base+'/api/validate',{...request,headers:{...request.headers,Origin:'https://unrelated.invalid'}})).status,403);
  const rebindingStatus=await new Promise((resolve,reject)=>{const req=http.request(base+'/api/health',{headers:{Host:'unrelated.invalid'}},res=>{res.resume();resolve(res.statusCode);});req.on('error',reject);req.end();});assert.equal(rebindingStatus,403);
  assert.equal((await fetch(base+'/api/validate',request)).status,404);
  assert.equal((await fetch(base+'/api/event',request)).status,404);
  for(const path of ['/','/taskpane.html','/taskpane.js','/commands.html','/vendor/mathlive.min.js','/icons/inline-32.png','/icons/../../src/native.mjs'])assert.equal((await fetch(base+path)).status,404,path);
  const nativeRequest={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket:'0'.repeat(64)})};
  const response=await fetch(base+'/api/native-open',nativeRequest);assert.equal(response.status,400);assert.match((await response.json()).error,/37952/);
  const documentRequest={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({})};
  const scoped=await fetch(base+'/api/native-document-request',documentRequest);assert.equal(scoped.status,400);assert.match((await scoped.json()).error,/37952/);
  assert.equal((await fetch(base+'/api/native-document-request',{...documentRequest,headers:{...documentRequest.headers,Origin:'https://unrelated.invalid'}})).status,403);
 }finally{await new Promise(resolve=>server.close(resolve));}
});

test('a disconnected HTTP native-poll cannot consume a one-shot delivery',async t=>{
 const server=localServer({port:0});
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>{server.close();server.closeAllConnections();});
 // Keep the real HTTP handler and sockets isolated from a running Word host.
 const address=server.address();
 t.mock.method(server,'address',()=>({...address,port:37952}));
 const headers={Host:'127.0.0.1:37952','Content-Type':'application/json',Connection:'close'};
 function send(path,body){
  const req=http.request({host:address.address,port:address.port,path:'/api/'+path,method:'POST',headers,agent:false});
  req.setTimeout(4000,()=>req.destroy(Error('HTTP response timed out')));
  req.end(JSON.stringify(body));
  return req;
 }
 async function response(req,status=200){
  const [res]=await once(req,'response');
  let data='';for await(const chunk of res)data+=chunk;
  assert.equal(res.statusCode,status,data);
  return JSON.parse(data);
 }
 const post=(path,body,status)=>response(send(path,body),status);
 async function poll(binding){
  const read=new Promise(resolve=>server.once('request',(req,res)=>req.once('close',()=>resolve(res))));
  const req=send('native-poll',{...binding,waitMs:1500}),result=response(req);
  const res=await read;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(res.writableEnded,false,'reading a complete POST body must leave its response pending');
  return {req,res,result};
 }
 async function disconnect(binding){
  const a=await poll(binding);
  await delay(45);
  const closed=once(a.res,'close');
  a.req.socket.destroy();
  await Promise.all([closed,assert.rejects(a.result,{code:'ECONNRESET'})]);
  return a.res;
 }
 const ole=makeOle('x^3'),native=inspectOle(ole).native.toString('base64');
 const payload={native:inspectOle(makeOle('x^4')).native.toString('base64'),pdf:Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64'),width:1500,height:700};
 let next=100;
 async function open(document){
  const session=String(next++);
  const {ticket}=await post('native-open',{session,native,acknowledgement:true,document});
  return {ticket,session};
 }
 for(const [path,fields,expected] of [
  ['native-complete',payload,{state:'complete',...payload}],
  ['native-cancel',{},{state:'cancelled'}],
  ['native-navigate',{index:1},{state:'navigate',index:1}]
 ])await t.test(path,async()=>{
  const document=path==='native-navigate'?{ooxml:await flatOpc(await createDocx([{ole},{ole:makeOle('y+5')}])),index:0,name:'navigate'}:undefined;
  const binding=await open(document);
  const abandoned=await disconnect(binding);
  const b=await poll(binding);
  const [delivery]=await Promise.all([b.result,post(path,{ticket:binding.ticket,...fields})]);
  assert.equal(abandoned.writableEnded,false,'the server must not write to the disconnected response');
  assert.deepEqual(delivery,expected);
  assert.match((await post('native-poll',binding,400)).error,/Unknown or expired native session/);
  if(path==='native-complete'){
   assert.deepEqual(await post('native-status',binding),{state:'delivered'});
   assert.deepEqual(await post('native-ack',{...binding,ok:true}),{state:'committed'});
  }else assert.match((await post('native-status',binding,400)).error,/Unknown or expired native receipt/);
 });
 await t.test('completion stays queued until a live client reconnects',async()=>{
  const binding=await open();
  await disconnect(binding);
  await post('native-complete',{...binding,...payload});
  assert.deepEqual(await post('native-status',binding),{state:'queued'});
  assert.deepEqual(await post('native-poll',binding),{state:'complete',...payload});
  assert.deepEqual(await post('native-status',binding),{state:'delivered'});
  await post('native-ack',{...binding,ok:true});
 });
});
