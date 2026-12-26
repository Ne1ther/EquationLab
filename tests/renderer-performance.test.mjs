import test from 'node:test';
import assert from 'node:assert/strict';
import {DOMParser} from '@xmldom/xmldom';
import {TeX} from 'mathjax-full/js/input/tex.js';
import {characters,editCharacters,inspectOle,makeOle,wrapNative} from '../src/native.mjs';
import {patchTypography} from '../src/typography-native.mjs';
import {renderNative,nativePdf,nativeRendererStats,warmNativeRenderer} from '../src/font-renderer.mjs';

const validate=ole=>renderNative(ole,{raster:false});
const himetric=pt=>Math.round(pt*2540/72);

test('Native TeX stays private and releases per-formula filters even on conversion failure',async t=>{
 const instances=new Set(),filters=new Set(),compile=TeX.prototype.compile;
 let fail=false;
 t.mock.method(TeX.prototype,'compile',function(...args){
  instances.add(this);
  filters.add(this.postFilters.items.length);
  const node=compile.apply(this,args);
  if(fail)throw Error('interrupted conversion');
  return node;
 });
 const ole=makeOle('\\sqrt{a^2+b^2}'),before=await validate(ole);
 fail=true;
 const interrupted=makeOle('\\frac{a+b}{3}');
 await assert.rejects(validate(interrupted),/interrupted conversion/);
 fail=false;
 await validate(interrupted);
 // Exceed the LRU so the final comparison exercises MathJax again.
 await Promise.all(Array.from({length:40},(_,i)=>validate(makeOle('q_{'+i+'}'))));
 assert.deepEqual(await validate(ole),before);
 assert.equal(instances.size,1);
 assert.equal(filters.size,1);
 const [tex]=instances;
 assert.equal(tex.parseOptions.root,null);
 assert.equal(tex.mathNode,null);
});

test('One TeX conversion without XML reparsing serves validation, Word page fitting, both boxes and scaled thumbnails',async t=>{
 const ole=makeOle('\\frac{m+1}{2}'),thumbnail={maxWidth:130,maxHeight:80};
 const compile=t.mock.method(TeX.prototype,'compile');
 const parse=t.mock.method(DOMParser.prototype,'parseFromString');
 const classic=await validate(ole);
 for(const compactInline of [false,true]){
  const p=await renderNative(ole,{compactInline,...thumbnail});
  if(compactInline)assert.notEqual(p.width,classic.width);
  const pad=3;
  for(const [wordLayout,scale,extra] of [
   [{widthTwips:10000,retainedPosition:-p.depth-pad},1,pad],
   [{widthTwips:p.width*10},.5,0],
   [{widthTwips:p.width*10,retainedPosition:-p.depth-pad},.5,pad],
   [{pendingOwnerCapture:true,retainedPosition:-p.depth-pad,oldFrame:{width:p.width,height:p.height}},1,0],
   [{retainedPosition:0},1,0]
  ]){
   const result=await nativePdf(Buffer.from(ole),{forWord:true,wordLayout,compactInline,thumbnail});
   assert.equal(result.width,himetric(p.width*scale));
   assert.equal(result.height,himetric((p.height+extra)*scale));
   assert.deepEqual(result.png,p.png);
  }
  await assert.rejects(nativePdf(ole,{forWord:true,compactInline,wordLayout:{
   pendingOwnerCapture:true,oldFrame:{width:2,height:2}
  }}),/页面信息/);
 }
 assert.deepEqual(await validate(ole),classic);
 assert.equal(parse.mock.calls.filter(c=>c.arguments[1]==='image/svg+xml').length,0);
 assert.equal(compile.mock.callCount(),1);
});

test('Concurrent previews share layout and identical pixel work, with isolated caller buffers',async()=>{
 const ole=makeOle('h_7+4');
 await validate(makeOle('4+h_7')); // Populate the same font/code pairs.
 const start=nativeRendererStats();
 const previews=await Promise.all(Array.from({length:24},(_,i)=>
  renderNative(Buffer.from(ole),{compactInline:i%3===1,scale:i%3===2?2:4})));
 const end=nativeRendererStats();
 assert.equal(end.renderMisses-start.renderMisses,1);
 assert.equal(end.helperRequests-start.helperRequests,3);
 assert.notEqual(previews[0].width,previews[1].width);
 assert.equal(previews[0].png.readUInt32BE(16),2*previews[2].png.readUInt32BE(16));
 const saved=Buffer.from(previews[0].png);
 previews[0].png.fill(0);
 assert.deepEqual(previews[3].png,saved);
});

test('Render hits cannot share mutable metadata, PNG bytes or stale raster options',async()=>{
 const ole=makeOle('w+3'),p=await renderNative(ole,{scale:2});
 const png=Buffer.from(p.png),faces=structuredClone(p.faces);
 p.faces[0].font='corrupted';p.faces.length=0;p.warnings.push('corrupted');p.png.fill(0);
 const hit=await renderNative(Buffer.from(ole),{scale:2});
 assert.deepEqual(hit.faces,faces);
 assert.deepEqual(hit.warnings,[]);
 assert.deepEqual(hit.png,png);
 assert.equal(hit.png.readUInt32BE(16),Math.ceil(2*hit.width));
 assert.equal((await renderNative(ole,{scale:1})).png.readUInt32BE(16),Math.ceil(hit.width));
 assert.equal((await validate(ole)).png,undefined);
 await assert.rejects(renderNative(ole,{maxWidth:0}),/Invalid raster pixel bound/);
 await assert.rejects(renderNative(ole,{scale:9}),/Invalid raster scale/);
 const styled=patchTypography(ole,{fullSize:18,styles:{3:{font:'Arial',style:1}}});
 assert.notEqual((await validate(styled)).svg,hit.svg);
 assert.equal((await validate(ole)).svg,hit.svg);
});

test('A permissive extension thumbnail cannot authorize a strict preview or Word PDF',async()=>{
 const original=makeOle('z_0'),{header,data,parsed}=inspectOle(original),at=parsed.headerEnd;
 const body=Buffer.concat([data.subarray(0,at),Buffer.from([100,4,0,255,6,12]),data.subarray(at)]);
 const h=Buffer.from(header);h.writeUInt32LE(body.length,8);
 const ole=wrapNative(Buffer.concat([h,body]),original);
 assert.ok((await renderNative(ole,{allowUnknownExtensions:true})).png.length);
 await assert.rejects(validate(ole),{code:'native-extension'});
 await assert.rejects(nativePdf(ole,{forWord:true}),{code:'native-extension'});
});

test('Repeated path references share decoding while glyph eligibility follows each viewport',async()=>{
 const {parseVectorSvg,vectorPdfRequest,vectorRequestForViewport}=await import('../src/vector-pdf.mjs');
 const svg='<svg viewBox="0 0 1000 1000"><defs><path id="MJX-1-el0-41" d="M0 0L1 1Z"/></defs>'
  +'<g transform="scale(1,-1)"><use href="#MJX-1-el0-41"/><use href="#MJX-1-el0-41" x="8"/></g></svg>';
 const glyph={glyphId:42},textGlyphs=new Map([['el0-41',glyph]]);
 const outlines=parseVectorSvg(svg,{sharePaths:true});
 assert.equal(outlines.vector[0].commands,outlines.vector[1].commands);
 for(const size of [12,.5,1,1001,12]){
  const request=vectorRequestForViewport(outlines,size,size,{textGlyphs});
  assert.deepEqual(request,vectorPdfRequest(svg,size,size,{textGlyphs}));
  assert.equal(request.vector[0].glyph,size>=1&&size<=1000?glyph:undefined);
  assert.equal(outlines.vector[0].glyph,undefined);
 }
 assert.equal(vectorRequestForViewport(outlines,12,12,{textGlyphs,viewBox:[0,0,1000,24000]}).vector[0].glyph,undefined);
});

test('Render LRU promotes hits, evicts cold entries and skips oversized scenes',async()=>{
 const items=Array.from({length:33},(_,i)=>makeOle('r_{'+i+'}'));
 for(const ole of items.slice(0,32))await validate(ole);
 const start=nativeRendererStats();
 await validate(items[0]);
 await validate(items[32]);
 await validate(items[0]);
 await validate(items[1]);
 const end=nativeRendererStats();
 assert.equal(end.renderHits-start.renderHits,2);
 assert.equal(end.renderMisses-start.renderMisses,2);
 assert.equal(end.cachedRenders,32);
 assert.ok(end.renderBytes<=12*1024*1024);
 const huge=makeOle(Array.from({length:400},(_,i)=>'x_{'+i+'}').join('+'));
 assert.ok((await validate(huge)).width>10000);
 assert.equal(nativeRendererStats().renderBytes,end.renderBytes);
});

// Run in a fresh process with --expose-gc --test --test-name-pattern=112.
// Supply the private fixture via EQUATIONLAB_RENDER_DOCX. Leave timing out
// of normal test runs and never write the source document or its previews.
if(process.env.EQUATIONLAB_RENDER_DOCX)test('112-formula paper',async t=>{
 const {readFile}=await import('node:fs/promises');
 const {setImmediate:tick}=await import('node:timers/promises');
 const {createHash}=await import('node:crypto');
 const {queryObjects}=await import('node:v8');
 const {inspectDocx,hash}=await import('../src/document.mjs');
 async function inputs(){
  const bytes=await readFile(process.env.EQUATIONLAB_RENDER_DOCX);
  const {objects}=await inspectDocx(bytes,{wordPreviewLimits:true});
  assert.equal(objects.length,112);
  assert.equal(new Set(objects.map(o=>o.nativeSha256)).size,112);
  t.diagnostic('DOCX SHA-256 '+hash(bytes));
  return objects.map(o=>({ole:Buffer.from(o.ole),wordLayout:o.wordPreview}));
 }
 async function collect(){await tick();global.gc();await tick();global.gc();}
 const batch=await inputs();
 await collect();
 await warmNativeRenderer();
 const mode=process.env.EQUATIONLAB_RENDER_TIMING;
 if(mode){
  assert.ok(['pdf','combined'].includes(mode));
  const thumbnail={maxWidth:640,maxHeight:240},{ole,wordLayout}=batch[0];
  const ch=characters(inspectOle(ole).parsed).find(c=>/^[a-zA-Z]$/.test(c.char));
  const edits=Array.from('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN',v=>editCharacters(ole,{[ch.offset]:v}));
  await validate(ole);
  const start=performance.now();
  for(const item of batch.slice(0,8))assert.ok((await renderNative(item.ole,thumbnail)).png);
  const firstEight=performance.now()-start,save=[],total=[];
  for(const [i,edited] of edits.entries()){
   const copy=Buffer.from(edited),begin=performance.now();
   await validate(edited);
   const middle=performance.now();
   const result=await nativePdf(copy,{forWord:true,wordLayout,thumbnail:mode==='combined'?thumbnail:undefined});
   const end=performance.now();
   assert.equal(!!result.png,mode==='combined');
   if(i>=4){save.push(end-middle);total.push(end-begin);}
  }
  const median=a=>{
   a.sort((a,b)=>a-b);
   return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;
  };
  t.diagnostic(JSON.stringify({mode,firstEightMs:firstEight,saveMs:median(save),validateAndSaveMs:median(total)}));
  return;
 }
 const digest=createHash('sha256'),first=[],rounds=[];
 for(let round=0;round<=4;round++){
  if(round)for(const [i,{ole}] of batch.entries()){
   const {svg,width,height,depth,warnings,faces,fullSize,sizeSource}=await validate(ole);
   const data=JSON.stringify([svg,width,height,depth,warnings,faces,fullSize,sizeSource]);
   digest.update(data);
   if(round===1)first.push(hash(data));
   else assert.equal(hash(data),first[i],'formula '+i+' in round '+round);
  }
  await collect();
  rounds.push({heapMiB:process.memoryUsage().heapUsed/1048576,liveTeX:queryObjects(TeX)});
 }
 t.diagnostic(JSON.stringify({rounds,digest:digest.digest('hex'),stats:nativeRendererStats()}));
 assert.ok(rounds.every(r=>r.liveTeX<=2));
});
