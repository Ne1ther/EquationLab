import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ByteCache} from '../src/preview-images.mjs';
import {localLegacyOptions} from './helpers/local-legacy-evidence.mjs';

// New processes keep the Node module cache and startup memory independent.
function run(code){
 return JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code],{
  cwd:new URL('..',import.meta.url),encoding:'utf8'
 }));
}

test('Listening, polling both workspaces and starting desktop RPC leave the heavy modules unloaded',()=>{
 const unloaded=run(String.raw`
  import {registerHooks} from 'node:module';
  const loaded=new Set();
  registerHooks({load(url,context,next){
   if(/\/(?:jszip|mathjax-full)\/|\/(?:font-renderer|document|ppt-document|document-typography|document-audit|document-numbering-plan|eqp)\.mjs$/.test(url))loaded.add(url);
   return next(url,context);
  }});
  const {startAppServices}=await import('./src/app-services.mjs');
  const services=await startAppServices({nativePort:0});
  try{
   const {operation}=await import('./src/server.mjs');
   await operation('native-document-workspace-status',{});
   await operation('ppt-workspace-status',{});
   await import('./src/desktop-rpc.mjs');
   console.log(JSON.stringify([...loaded]));
  }finally{await services.close();}
 `);
 assert.deepEqual(unloaded,[]);
});

test('Preview budgets evict by byte cost, charge keys and promote only reads',()=>{
 const cache=new ByteCache(10,1000);
 cache.set('a','one',200);
 cache.set('b','two',200);
 const before=cache.bytes;
 assert.equal(cache.get('a'),'one');
 assert.equal(cache.peek('b'),'two');
 cache.set('c','three',200);
 assert.equal(cache.bytes,before);
 assert.equal(cache.has('b'),false);
 assert.equal(cache.set('a','large',2000),false);
 assert.equal(cache.set('x'.repeat(501),'big key',1),false);
 assert.equal(cache.has('c'),true);
 assert.equal(cache.size,1);
 assert.throws(()=>cache.set('c','invalid',-1));
 cache.delete('c');
 assert.equal(cache.bytes,0);
});

test('Native rendering uses the negotiated vector protocol and releases the prior formula',()=>{
 const result=run(`
  import {makeNewOle} from './src/new-formula.mjs';
  import {nativeRendererStats,renderNative,nativePdf} from './src/font-renderer.mjs';
  import {SVG} from 'mathjax-full/js/output/svg.js';
  const instances=new Set(),typeset=SVG.prototype.typeset;
  SVG.prototype.typeset=function(...args){instances.add(this);return typeset.apply(this,args);};
  const original=makeNewOle('x_0+x_0');
  const first=await renderNative(original);
  await nativePdf(original);
  for(let i=1;i<=32;i++)await renderNative(makeNewOle('x_'+i),{raster:false});
  const last=await renderNative(original);
  const [jax]=instances;
  console.log(JSON.stringify({instances:instances.size,retained:!!(jax.math||jax.nodeMap||jax.container||jax.fontCache.cache.size),
   same:first.svg===last.svg&&last.png.equals(first.png),...nativeRendererStats()}));
 `);
 assert.equal(result.instances,1);
 assert.equal(result.retained,false);
 assert.equal(result.same,true);
 assert.equal(result.packedRequests,3);
 assert.ok(result.faceBytes>0&&result.faceBytes<=256*1024);
 assert.ok(result.glyphBytes>0&&result.glyphBytes<=4*1024*1024);
 assert.ok(result.renderBytes>0&&result.renderBytes<=4*1024*1024);
});

test('Cached layouts retain all 80 round-two MTEF streams and picture geometries',localLegacyOptions,async()=>{
 const {makeNewOle}=await import('../src/new-formula.mjs');
 const {inspectOle}=await import('../src/native.mjs');
 const {renderNative}=await import('../src/font-renderer.mjs');
 const {hash}=await import('../src/document.mjs');
 const read=async file=>JSON.parse(await readFile(new URL('../.local/mt78-parity/'+file,import.meta.url)));
 const source=await read('mac-corpus.json');
 // The original corpus contains the authored patches. Its saved previews
 // predate the 7.8 corrections, so compare against the workspace rerun.
 const reference=await read('round2/mac-corpus-r2.json');
 assert.equal(reference.engine,'workspace-aligned');
 const expected=new Map(reference.equations.map(row=>[row.id,row]));
 assert.equal(expected.size,80);
 for(const {id,latex,typographyPatch} of source){
  const row=expected.get(id);
  assert.ok(row,id);
  expected.delete(id);
  const ole=makeNewOle(latex,typographyPatch);
  const {native,data}=inspectOle(ole);
  assert.equal(hash(native),row.nativeSha256,id);
  assert.equal(data.toString('base64'),row.mtefBase64,id);
  await renderNative(ole,{raster:false,compactInline:true});
  const {width,height,depth,warnings}=await renderNative(ole,{raster:false});
  assert.deepEqual([width,height,height-depth,depth,warnings],
   [row.widthPt,row.heightPt,row.baselinePt,row.depthPt,row.warnings],id);
 }
 assert.equal(expected.size,0);
});

// EQUATIONLAB_ENGINE_TIMING=1 node --test tests/engine-performance.test.mjs
// Keep the original distinct inputs, operation order and memory sampling
// point. Leave timing thresholds out of CI and never force garbage collection.
if(process.env.EQUATIONLAB_ENGINE_TIMING==='1')test('Track 1 cold imports and 80 equations',t=>{
 for(const name of ['app-services','desktop-rpc']){
  const data=run(`
   import {performance} from 'node:perf_hooks';
   const start=performance.now();
   await import('./src/${name}.mjs');
   const m=process.memoryUsage();
   console.log(JSON.stringify({importMs:performance.now()-start,rssMB:m.rss/1048576,heapUsedMB:m.heapUsed/1048576}));
  `);
  t.diagnostic(name+' '+JSON.stringify(data));
 }
 async function benchmark(){
  const t0 = performance.now();
  const {makeNewOle} = await import("./src/new-formula.mjs");
  const {renderNative, nativePdf, exportNativeGraphic} = await import("./src/font-renderer.mjs");
  const {createDocx, inspectDocx, editDocxBatch} = await import("./src/document.mjs");
  const {preflightTypography, applyTypography} = await import("./src/document-typography.mjs");
  const tImport = performance.now() - t0;

  const sample = "\\int_0^\\infty \\frac{e^{-x^2}}{\\sqrt{x^2+1}}\\,dx = \\frac{\\sqrt{\\pi}}{2}";
  const tMake0 = performance.now();
  const ole = makeNewOle(sample);
  const tMakeCold = performance.now() - tMake0;

  const tRenderCold0 = performance.now();
  await renderNative(ole);
  const tRenderCold = performance.now() - tRenderCold0;

  // Warm uncached (distinct formulas)
  const distinctOles = Array.from({length: 20}, (_, i) => makeNewOle(`\\sum_{k=1}^{${i+10}} \\frac{x_k^{${(i%4)+2}} + \\alpha_${i}}{\\sqrt{k^2 + ${i+1}}}`));
  const tSvg0 = performance.now();
  for (const o of distinctOles) await renderNative(o, {raster: false});
  const tSvg20 = performance.now() - tSvg0;

  const distinctOles2 = Array.from({length: 20}, (_, i) => makeNewOle(`\\int_0^{${i+5}} \\frac{\\sin(${i+1}t)}{t^2+${i+2}}\\,dt`));
  const tPng0 = performance.now();
  for (const o of distinctOles2) await renderNative(o, {raster: true});
  const tPng20 = performance.now() - tPng0;

  const tPdf0 = performance.now();
  for (const o of distinctOles2.slice(0, 10)) await nativePdf(o);
  const tPdf10 = performance.now() - tPdf0;

  // Large 80-equation docx create + inspect + typography preflight
  const formulas = Array.from({length: 80}, (_, i) => ({
    latex: i % 3 === 0 ? `x_{${i}}^2 + y_{${i}}` : i % 3 === 1 ? `\\frac{a_${i}+b_${i}}{c_${i}+1}` : `\\sum_{k=1}^{${i+2}} \\alpha_k`,
    layout: {mode: i % 4 === 0 ? "display" : "inline"}
  }));
  const tCreate0 = performance.now();
  const docx = await createDocx(formulas);
  const tCreate80 = performance.now() - tCreate0;

  const tInspect0 = performance.now();
  const inspected = await inspectDocx(docx);
  const tInspect80 = performance.now() - tInspect0;

  const tPre0 = performance.now();
  const plan = await preflightTypography(docx, {compactInline: true, typography: {fullSize: 11}});
  const tPre80 = performance.now() - tPre0;

  const mem = process.memoryUsage();
  if(inspected.objects.length!==80||plan.summary.ready!==80)throw Error("Incomplete benchmark");
  console.log(JSON.stringify({
    importMs: +tImport.toFixed(1),
    makeOleColdMs: +tMakeCold.toFixed(1),
    renderColdMs: +tRenderCold.toFixed(1),
    renderSvg20DistinctMs: +tSvg20.toFixed(1),
    renderSvgAvgMs: +(tSvg20/20).toFixed(2),
    renderPng20DistinctMs: +tPng20.toFixed(1),
    renderPngAvgMs: +(tPng20/20).toFixed(2),
    nativePdf10DistinctMs: +tPdf10.toFixed(1),
    nativePdfAvgMs: +(tPdf10/10).toFixed(2),
    createDocx80Ms: +tCreate80.toFixed(1),
    inspectDocx80Ms: +tInspect80.toFixed(1),
    preflightTypography80Ms: +tPre80.toFixed(1),
    nodeRssMB: +(mem.rss/1048576).toFixed(1),
    nodeHeapUsedMB: +(mem.heapUsed/1048576).toFixed(1),
  }, null, 2));
 }
 t.diagnostic(JSON.stringify(run("import {performance} from 'node:perf_hooks';("+benchmark.toString()+")()")));
});
