// Run with node --import ./tests/helpers/isolate-user-fonts.mjs tests/helpers/backend-benchmark.mjs
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createDocx} from '../../src/document.mjs';
import {nativeRendererStats} from '../../src/font-renderer.mjs';
import {desktopRequest} from '../../src/desktop-rpc.mjs';
import {preflightTypography,applyTypography} from '../../src/document-typography.mjs';
import {preflightNumbering,applyNumbering} from '../../src/document-numbering-plan.mjs';

// Add --serialized to measure a plan crossing a JSON/RPC boundary.
const serialized=process.argv.includes('--serialized');
const root=await mkdtemp(join(import.meta.dirname,'bench-'));
const input=join(root,'bench.docx');
const equations=Array.from({length:300},(_,i)=>({latex:'x_{'+i+'}+y='+i,
 layout:{mode:'numbered-right',bookmarkId:i+1,bookmarkName:'ZEqnNum'+(100000+i)}}));
async function latency(){
 const worker=spawn(process.execPath,['src/desktop-rpc.mjs','--stdio-worker'],{stdio:['pipe','pipe','inherit']});
 const lines=createInterface({input:worker.stdout});
 const send=(id,action,payload)=>worker.stdin.write(JSON.stringify({id,action,payload})+'\n');
 const validate=id=>send(id,'validate',{latex:'x+y'});
 validate('warm');
 let start,busy=0;
 try{
  for await(const line of lines){
   const result=JSON.parse(line);
   if(result.id==='warm'){
    assert.ok(result.ok);
    start=performance.now();
    for(let i=0;i<32;i++)send(String(i),'documentNumberingPreflight',{input,options:{scope:'all',numberFormat:'[#E1]'}});
    validate('probe');
   }else if(result.id==='probe'){
    assert.ok(result.ok);
    return {interaction:performance.now()-start,busy};
   }else if(!result.ok){assert.equal(result.code,'BUSY');busy++;}
  }
  throw Error('Missing validation reply');
 }finally{worker.kill();}
}
try{
 const bytes=await createDocx(equations,{fragment:true,numberingFamily:'mathtype',references:equations.map((_,target)=>({target}))});
 await writeFile(input,bytes);
 const scan=()=>desktopRequest({action:'inspect',payload:{path:input}});
 if(serialized){
  for(let round=1;round<=3;round++){
   await preflightTypography(bytes,{indices:[],typography:{fullSize:14}});
   const start=nativeRendererStats().helperRequests;
   const t0=performance.now(),profile=await preflightTypography(bytes,{typography:{fullSize:14}}),t1=performance.now();
   assert.equal(profile.summary.ready,300);
   const result=await applyTypography(bytes,JSON.parse(JSON.stringify(profile))),t2=performance.now();
   assert.ok(result.buffer.length);
   console.log({round,serializedFormat:t2-t0,apply:t2-t1,calls:nativeRendererStats().helperRequests-start,bytes:result.buffer.length});
  }
 }else{
  const first=await scan();
  assert.equal(first.objects.filter(o=>o.image).length,300);
  for(let round=1;round<=3;round++){
   const t0=performance.now(),second=await scan(),t1=performance.now();
   assert.deepEqual(second.objects.map(o=>o.image),first.objects.map(o=>o.image));
   const t2=performance.now(),plan=await preflightNumbering(bytes,{scope:'all',numberFormat:'[#E1]'},{reuseDocument:true});
   assert.equal(plan.summary.ready,300);
   const numbers=await applyNumbering(bytes,plan),t3=performance.now();
   assert.ok(numbers.buffer.length);
   await preflightTypography(bytes,{indices:[],typography:{fullSize:14}});
   const t4=performance.now(),profile=await preflightTypography(bytes,{typography:{fullSize:14}},{reuseDocument:true}),t5=performance.now();
   assert.equal(profile.summary.ready,300);
   const formatted=await applyTypography(bytes,profile),t6=performance.now();
   assert.ok(formatted.buffer.length);
   console.log({round,thumbnail:t1-t0,numbering:t3-t2,format:t6-t4,apply:t6-t5,...await latency()});
  }
 }
}finally{await rm(root,{recursive:true,force:true});}
