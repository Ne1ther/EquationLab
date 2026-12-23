import http from 'node:http';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {makeOle,inspectOle} from '../../src/native.mjs';
import {nativeSessionOperation} from '../../src/word-native-session.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const evidencePath=process.env.PROBE_SESSION_CLEANUP_EVIDENCE||path.join(root,'evidence/word-native-integration/session-cleanup-test.json');
const temp=await mkdtemp(path.join(os.tmpdir(),'equationlab-session-cleanup-'));
const formula=Array.from({length:32},(_,i)=>`x_{${i+1}}^{2}`).join('+');
const native=inspectOle(makeOle(formula)).native;
if(native.length<=239)throw Error('The generated native fixture does not initialize the full probe runtime');
const nativePath=path.join(temp,'cleanup-native.bin');await writeFile(nativePath,native);
const counts={open:0,complete:0,cancel:0,poll:0,ack:0,ackStates:[],terminalCancelRejected:0,errors:[]};
let holdNextOpen=false,completeNextOpen=false,heldOpen=null;
function reply(res,status,value){if(res.destroyed)return;const body=JSON.stringify(value);res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','content-length':Buffer.byteLength(body)});res.end(body);}
const pdfObjects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 36] /Resources << >> /Contents 4 0 R >>','<< /Length 23 >>\nstream\n0 0 0 RG 4 4 64 28 re S\nendstream'];
let pdf='%PDF-1.4\n';const offsets=[0];for(let i=0;i<pdfObjects.length;i++){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${pdfObjects[i]}\nendobj\n`;}
const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 5\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
const pdf64=Buffer.from(pdf).toString('base64');
// Exercise the real single-delivery service on an isolated loopback port.
// One case loses the response after the service consumed the ticket.
let race;
async function verificationReply(res,race,status,result){
  // Delay delivery only. The real service has already serialized this read
  // against the desktop's cancellation and the outstanding poll.
  race.verifyStatus=status;
  if(status===200&&race.cancelAfterMs){
    // Use one clock for both delays. Waiting for a probe run-loop tick
    // between timers can consume most of the 40 ms ordering margin.
    const desktop=await nativeSessionOperation('native-read',{...race.first.key,verifyOnly:true});
    if(desktop.verified!==true)throw Error('Desktop failed to verify the forwarded ticket');
    const start=performance.now();
    setTimeout(()=>{
      race.cancelElapsedMs=performance.now()-start;
      nativeSessionOperation('native-cancel',race.first.key).catch(error=>counts.errors.push({path:'cancel-first',message:error.message}));
    },race.cancelAfterMs);
  }
  if(race.verifyDelayMs)await new Promise(resolve=>setTimeout(resolve,race.verifyDelayMs));
  if(res.destroyed)return;
  race.verifySent=true;
  reply(res,status,result);
}
async function liveRequest(operation,body,res,race){
  const edit=body.ticket===race.first?.key.ticket?race.first:race.second;
  const verify=operation==='native-read';
  if(verify&&(!race.first||edit!==race.first||body.session!==edit.key.session||body.verifyOnly!==true))
    throw Error('Expected a read-only check of the forwarded ticket and session');
  const controller=new AbortController();
  res.once('close',()=>{
    if(res.writableEnded)return;
    if(verify)race.verifyAborted=true;
    controller.abort();
  });
  if(operation==='native-poll'&&edit===race.first){
    race.polls++;
    if(body.waitMs===1500)race.longPolls++;
    if(race.interrupt&&race.polls===1)setTimeout(()=>res.destroy(),50).unref();
  }
  let result;
  try{result=await nativeSessionOperation(operation,body,{signal:controller.signal});}
  catch(error){
    if(controller.signal.aborted){race.interrupted++;return;}
    if(verify&&race.held&&error.message==='Unknown or expired native session'){
      race.expiredReads++;
      return verificationReply(res,race,400,{error:error.message});
    }
    if(verify||error.message!=='Unknown or expired native session'||!race.dropped)throw error;
    res.writeHead(400);res.end('{}');return;
  }
  if(verify&&result.verified===true){
    race.verified++;
    return verificationReply(res,race,200,result);
  }
  if(operation==='native-poll'&&result.state==='complete'&&edit.drop){
    race.dropped++;
    race.before=(await nativeSessionOperation('native-status',edit.key)).state;
    res.destroy();return;
  }
  if(operation==='native-poll'&&edit===race.first&&race.delayTerminal&&result.state!=='editing'){
    // The service already consumed the ticket. Hold only the HTTP reply.
    race.held=result.state;
    await new Promise(resolve=>setTimeout(resolve,55));
    race.released=true;
  }
  if(operation==='native-poll'&&edit===race.first&&result.state!=='editing')
    race.terminalBeforeVerify=!race.verifySent;
  if(operation==='native-status')race.queries++;
  if(operation==='native-ack'){
    race.acks++;
    race.after=(await nativeSessionOperation('native-status',edit.key)).state;
    if(race.dropAck){
      if(body.ok!==true||body.ticket!==edit.key.ticket||body.session!==edit.key.session||Object.keys(body).length!==3)
        throw Error('Retry must contain only the same committed receipt');
      if(race.acks===1){res.destroy();return;}
      if(race.acks!==2)throw Error('Unexpected extra retry after acknowledgement');
    }
  }
  if(operation==='native-open'){
    const owner={key:{ticket:result.ticket,session:body.session},native:Buffer.from(body.native,'base64')};
    race.opens++;
    if(!race.first)race.first=owner;
    else {race.second=owner;race.secondMarker=owner.native[27];}
  }
  reply(res,200,result);
}
const nativeServer=http.createServer(async(req,res)=>{
  let operation='';
  try{
    let text='';for await(const chunk of req)text+=chunk;
    operation=req.url.replace(/^\/api\//,'');
    if(race)return await liveRequest(operation,JSON.parse(text),res,race);
    if(operation==='native-open')counts.open++;
    else if(operation==='native-complete')counts.complete++;
    else if(operation==='native-cancel')counts.cancel++;
    else if(operation==='native-poll')counts.poll++;
    else if(operation==='native-ack')counts.ack++;
    else throw Error('Unexpected native operation');
    const body=JSON.parse(text),result=await nativeSessionOperation(operation,body);
    if(operation==='native-ack')counts.ackStates.push((await nativeSessionOperation('native-status',{ticket:body.ticket,session:body.session})).state);
    if(operation==='native-open'&&completeNextOpen){
      completeNextOpen=false;
      counts.complete++;
      await nativeSessionOperation('native-complete',{
        ticket:result.ticket,session:body.session,native:body.native,
        pdf:Buffer.from('%PDF-1.4\n').toString('base64'),width:1,height:1
      });
    }
    if(operation==='native-open'&&holdNextOpen){holdNextOpen=false;heldOpen={res,result};return;}
    reply(res,200,result);
  }catch(error){
    if(operation==='native-cancel'&&error.message==='Native session is no longer editing')counts.terminalCancelRejected++;
    else counts.errors.push({path:req.url,message:error.message});
    reply(res,400,{error:error.message});
  }
});
const controlServer=http.createServer(async(req,res)=>{
  try{
    let text='';for await(const chunk of req)text+=chunk;
    const {command,verifyDelayMs=0,cancelAfterMs=0}=JSON.parse(text);
    if(command==='hold-next-open'){holdNextOpen=true;reply(res,200,{ok:true});}
    else if(command==='complete-next-open'){holdNextOpen=true;completeNextOpen=true;reply(res,200,{ok:true});}
    else if(command==='open-held')reply(res,200,{held:!!heldOpen});
    else if(command==='release-open'){
      if(!heldOpen)throw Error('No held native-open response');
      const held=heldOpen;heldOpen=null;reply(held.res,200,held.result);reply(res,200,{ok:true});
    }else if(command==='counts')reply(res,200,counts);
    else if(command==='start-race'||command==='interrupt-race'||command==='delay-terminal'){
      race={opens:0,polls:0,longPolls:0,verified:0,expiredReads:0,verifyDelayMs,cancelAfterMs,dropped:0,queries:0,acks:0,interrupt:command==='interrupt-race',interrupted:0,delayTerminal:command==='delay-terminal'};
      reply(res,200,{ok:true});
    }else if(command==='race-status'){
      const {first,second,...metrics}=race;reply(res,200,metrics);
    }else if(command==='cancel-elapsed'){
      if(!race.cancelElapsedMs)throw Error('Desktop cancellation did not run');
      reply(res,200,race.cancelElapsedMs);
    }else if(command==='cancel-first'||command==='cancel-second'){
      reply(res,200,await nativeSessionOperation('native-cancel',command==='cancel-first'?race.first.key:race.second.key));
    }else if(command==='save-first'||command==='drop-first'||command==='drop-ack'){
      race.dropAck=command==='drop-ack';
      const edit=race.first;edit.drop=command==='drop-first';
      const edited=Buffer.from(edit.native);edited[27]=29;
      reply(res,200,await nativeSessionOperation('native-complete',{...edit.key,native:edited.toString('base64'),pdf:pdf64,width:2540,height:1270}));
    }else throw Error('Unknown test control');
  }catch(error){reply(res,400,{error:error.message});}
});
async function randomPort(server){
  for(let attempt=0;attempt<8;attempt++){
    await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
    const port=server.address().port;
    await new Promise(resolve=>server.close(resolve));
    if(port!==37952)return port;
  }
  throw Error('Could not allocate a random port outside the managed service port');
}
const nativePort=await randomPort(nativeServer),controlPort=await randomPort(controlServer);
if(nativePort===controlPort)throw Error('Native and control endpoints must use separate ports');
await Promise.all([
  new Promise((resolve,reject)=>nativeServer.listen(nativePort,'127.0.0.1',resolve).once('error',reject)),
  new Promise((resolve,reject)=>controlServer.listen(controlPort,'127.0.0.1',resolve).once('error',reject))
]);
let output='',errorOutput='',exitCode=1;
try{
  const child=spawn(path.join(root,'native-word-probe/script/build_framework_probe.sh'),[
    '--isolated-wlm',nativePath,String(nativePort),String(controlPort)
  ],{cwd:root,env:{...process.env,PROBE_CANCEL_SLOTS_ONLY:'1'},stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',chunk=>{output+=chunk;if(output.length>2_000_000)child.kill();});
  child.stderr.on('data',chunk=>{errorOutput+=chunk;if(errorOutput.length>2_000_000)child.kill();});
  const timeout=setTimeout(()=>child.kill('SIGKILL'),60000);
  exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  clearTimeout(timeout);
}finally{
  nativeServer.closeAllConnections();controlServer.closeAllConnections();
  await Promise.all([
    new Promise(resolve=>nativeServer.close(resolve)),
    new Promise(resolve=>controlServer.close(resolve))
  ]);
  const helperPath=path.join(root,'native-word-probe',process.env.PROBE_SANITIZE==='1'?'build-asan':'build','MathTypeBridgeProbe.bundle/Contents/MacOS/MathTypeBridgeProbe');
  const helper=await readFile(helperPath).catch(()=>Buffer.alloc(0));
  const drainedLine=errorOutput.split('\n').find(line=>line.startsWith('CANCEL_SLOT_DRAINED '));
  let drained=null,markerParseError=null;
  try{if(drainedLine)drained=JSON.parse(drainedLine.slice('CANCEL_SLOT_DRAINED '.length));}catch(error){markerParseError=error.message;}
  const result={
    at:new Date().toISOString(),
    status:exitCode===0&&!counts.errors.length?'passed':'failed',
    service:'src/word-native-session.mjs nativeSessionOperation',
    ports:{native:nativePort,control:controlPort,managed37952Used:false},
    probe:{exitCode,completedOwners:drained?.completedCleanups??null,generatedNativeBytes:native.length,markerParseError},
    httpCounts:counts,
    lifecycle:exitCode===0?JSON.parse(output):null,
    helperSha256:helper.length?createHash('sha256').update(helper).digest('hex'):null,
    testOutput:errorOutput.split('\n').filter(line=>line.includes('CANCEL_SLOT_')).slice(-4)
  };
  const {mkdir}=await import('node:fs/promises');await mkdir(path.dirname(evidencePath),{recursive:true});
  await writeFile(evidencePath,JSON.stringify(result,null,2)+'\n');
  await rm(temp,{recursive:true,force:true});
  process.stdout.write(JSON.stringify(result)+'\n');
  if(exitCode!==0)process.stderr.write(errorOutput+'\n'+output+'\n');
}
process.exitCode=counts.errors.length?1:exitCode??1;
