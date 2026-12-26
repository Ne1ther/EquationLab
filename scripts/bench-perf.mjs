#!/usr/bin/env node
// Node 24. Run in a fresh process per sample. Only JSON goes to stdout.
// node scripts/bench-perf.mjs > .build/perf.json
// node scripts/bench-perf.mjs 20   # smoke test, not a performance result
import '../tests/helpers/isolate-user-fonts.mjs';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {availableParallelism} from 'node:os';
import {readFile} from 'node:fs/promises';
import JSZip from 'jszip';
import {DOMParser,XMLSerializer} from '@xmldom/xmldom';
import sharp from 'sharp';

const count=Number(process.argv[2]??300);
assert(Number.isSafeInteger(count)&&count>=20&&count<=500);
const round=x=>Math.round(x*1000)/1000;
let profile;
function timed(fn,key){
  return function(...args){
    const data=profile;
    if(!data)return fn.apply(this,args);
    const t=performance.now();
    function stop(){data[key]=(data[key]??0)+performance.now()-t;}
    let result;
    try{result=fn.apply(this,args);}catch(error){stop();throw error;}
    if(result?.then)return result.finally(stop);
    stop();
    return result;
  };
}
// Instrument only this benchmark process. Times are inclusive (IPC includes
// helper execution, ZIP generation includes deflate), not additive CPU time.
for(const [obj,name,key] of [[DOMParser.prototype,'parseFromString','xmlRead'],
  [XMLSerializer.prototype,'serializeToString','xmlWrite'],[JSZip,'loadAsync','zipOpen'],
  [JSZip.prototype,'generateAsync','zipSave']])obj[name]=timed(obj[name],key);
const probes={
  'font-renderer':{nativeSvg:'mathJaxAndVector',sendHelper:'helper',nativePdf:'pdf'},
  'new-formula':{makeNewOle:'ole'},'typography-native':{editFormulaOle:'ole'},
  document:{readDocxPart:'partRead',packedBinary:'deflate'},
  'document-audit':{readBoundedPart:'streamRead'}
};
globalThis.perfProbe=timed;
registerHooks({load(url,context,next){
  const result=next(url,context);
  const hooks=probes[/\/src\/([\w-]+)\.mjs$/.exec(url)?.[1]];
  if(hooks)for(const [name,key] of Object.entries(hooks))
    result.source+='\n'+name+'=globalThis.perfProbe('+name+',"'+key+'");';
  return result;
}});
const {createDocx,inspectDocx,editDocxBatch,hash,fixSnapshotDates}=await import('../src/document.mjs');
const {makeNewOle}=await import('../src/new-formula.mjs');
const {nativePdf,renderNative,nativeRendererStats}=await import('../src/font-renderer.mjs');
const {fontMetricsBinary}=await import('../src/native-text-fonts.mjs');
const {convertOmml}=await import('../src/omml-convert.mjs');
const {migrateTex}=await import('../src/tex-docx-migrate.mjs');
const {preflightTypography}=await import('../src/document-typography.mjs');

function formula(i){
  const n=i+1;
  return [
    String.raw`\frac{\alpha_{${n}}+\beta^2}{\sqrt{x^2+y^2}}`,
    String.raw`\int_0^1{x^{${n}}\,\mathrm{d}x}=\frac{1}{${n+1}}`,
    String.raw`A_{${n}}=\left[\begin{matrix}a&b\\c&d\end{matrix}\right]`,
    String.raw`\begin{aligned}x&=${n}+\delta\\y&=x^2+\gamma\end{aligned}`,
    String.raw`S_{${n}}=\sum_{j=1}^{${n}}{x_j^2+y_j^2}`,
    String.raw`\text{结果为 }\mathbf{x}_{${n}}+\lambda\mathrm{p}`,
    String.raw`\hat{x}_{${n}}=\vec{a}+\overline{bc}`,
    String.raw`f_{${n}}(t)=\sin t+\cos^2 t`,
    String.raw`a_{${n}}^2+b_{${n}}^2\leq\pi^2`,
    String.raw`\lim_{x\to 0}\frac{\sin(${n}x)}{x}=${n}`
  ][i%10];
}
const rows=Array.from({length:count},(_,i)=>({latex:formula(i)}));
const tex=rows.map(({latex})=>'Sample $'+latex+'$.').join('\n\n');
const stages=[];
const report={rssScope:'Node high-water mark including workers, excluding child helpers',count,node:process.version,arch:process.arch,cores:availableParallelism(),
  helper:hash(await readFile(await fontMetricsBinary())),tex:hash(tex),stages};
async function measure(name,n,run){
  const before=nativeRendererStats();
  profile={};
  const t=performance.now();
  const result=await run();
  const ms=performance.now()-t;
  const times=profile;
  profile=null;
  const stats=nativeRendererStats(),delta=k=>stats[k]-before[k];
  const hits=delta('renderHits'),misses=delta('renderMisses');
  // Worker threads do not inherit the probe loader. Include their timers.
  if(stats.worker)for(const [key,counter] of [['mathJaxAndVector','mathJaxMs'],['helper','helperMs']]){
    const extra=(stats.worker[counter]??0)-(before.worker[counter]??0);
    if(extra)times[key]=(times[key]??0)+extra;
  }
  const bytes=Buffer.isBuffer(result)?result:result?.bytes??result?.buffer;
  const stage={name,n,ms:round(ms),perItem:round(ms/n),peakMiB:round(process.resourceUsage().maxRSS/1024),
    bytes:bytes?.length,ipc:delta('helperRequests'),hits,misses,hitRate:hits+misses?round(hits/(hits+misses)):null,
    inclusiveMs:Object.fromEntries(Object.entries(times).map(([k,v])=>[k,round(v)])),stats};
  stages.push(stage);
  console.error(name,stage.ms,'ms',stage.ipc,'IPC');
  if(Buffer.isBuffer(bytes)){
    const zip=await JSZip.loadAsync(bytes);
    const parts=[];
    for(const name of Object.keys(zip.files).sort()){
      if(!zip.files[name].dir)parts.push([name,hash(await zip.file(name).async('nodebuffer'))]);
    }
    stage.partsSha256=hash(JSON.stringify(parts));
  }
  return result;
}

const preview=Array.from({length:20},(_,i)=>makeNewOle(formula(1000+i)));
const paint=async items=>{for(const ole of items)await renderNative(ole);};
const pdf=async items=>{
  let size=0;
  for(const ole of items){
    const bytes=Buffer.from((await nativePdf(ole)).pdf,'base64');
    assert.equal(bytes.toString('ascii',0,5),'%PDF-');
    size+=bytes.length;
  }
  return size;
};
await measure('previewCold',1,()=>paint(preview.slice(0,1)));
await measure('previewHot',20,()=>paint(Array(20).fill(preview[0])));
await measure('previewSeries',20,()=>paint(preview));
await measure('previewRevisit',60,async()=>{for(let i=0;i<3;i++)await paint(preview);});
const pdfInput=makeNewOle(formula(2001));
report.pdfColdBytes=await measure('pdfCold',1,()=>pdf([pdfInput]));
report.pdfHotBytes=await measure('pdfHot',20,()=>pdf(Array(20).fill(pdfInput)));
report.pdfSeriesBytes=await measure('pdfSeries',20,()=>pdf(preview));
const created=await measure('create',count,()=>createDocx(rows,{fragment:true}));
const zip=await JSZip.loadAsync(created);
// Freeze both timestamps and the deflater used for the input XML. A faster
// writer may encode identical parts differently on the two revisions.
const main='word/document.xml';
zip.file(main,await zip.file(main).async('nodebuffer'));
fixSnapshotDates(zip);
const save=()=>zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
const input=await save();
report.input=hash(input);
const {objects}=await measure('inspect',count,()=>inspectDocx(input));
assert.equal(objects.length,count);
const edits=objects.map(({index,nativeSha256})=>({index,expectedNativeSha256:nativeSha256,latex:formula(index+500)}));
async function edit(name,bytes,list){
  const result=await measure(name,list.length,()=>editDocxBatch(bytes,list));
  assert.deepEqual(result.results.map(r=>r.index),list.map(e=>e.index));
  assert(result.results.every(r=>r.status==='updated'));
}
await edit('editAll',input,edits);
const local=Array.from({length:20},(_,i)=>edits[Math.floor(i*count/20)]);
await edit('edit20',input,local);
await edit('editFresh20',input,local.map(e=>({...e,latex:formula(1500+e.index)})));
const plan=await measure('typography',count,()=>preflightTypography(input,{typography:{fullSize:14}}));
assert.equal(plan.summary.ready,count);
let source=input;
for(const direction of ['native-to-omml','omml-to-native']){
  const result=await measure(direction,count,()=>convertOmml(source,{direction}));
  assert.equal(result.report.summary.converted,count,JSON.stringify(result.report.targets.find(t=>t.status==='skipped')));
  source=result.buffer;
}
// Test both the exact same content in another format and unseen formulas.
const {summary}=await measure('tex',count,()=>migrateTex(tex));
assert.equal(summary.inlineEquations+summary.displayEquations,count);

// Three deterministic noise images like already compressed, stored media.
// Stay below the per-part limit even if a future reader inspects the images.
let seed=37;
for(let i=0;i<3;i++){
  const pixels=Buffer.alloc(2048*1024*3);
  for(let j=0;j<pixels.length;j++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    pixels[j]=seed>>>24;
  }
  const png=await sharp(pixels,{raw:{width:2048,height:1024,channels:3}}).png().toBuffer();
  zip.file('word/media/noise'+i+'.png',png,{compression:'STORE'});
}
fixSnapshotDates(zip);
const media=await save();
report.media=hash(media);
report.mediaBytes=media.length;
await edit('media20',media,local.map(e=>({...e,latex:formula(2500+e.index)})));
const fresh=rows.map((_,i)=>'Sample $'+formula(3000+i)+'$.').join('\n\n');
const migrated=await measure('texFresh',count,()=>migrateTex(fresh));
assert.equal(migrated.summary.inlineEquations+migrated.summary.displayEquations,count);
report.peakMiB=round(process.resourceUsage().maxRSS/1024);
report.totalMs=round(stages.reduce((sum,row)=>sum+row.ms,0));
console.log(JSON.stringify(report,null,2));
