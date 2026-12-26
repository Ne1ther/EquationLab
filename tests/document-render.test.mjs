import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {availableParallelism,totalmem} from 'node:os';
import JSZip from 'jszip';
import {createDocx,editDocxBatch,hash,inspectDocx,readDocxPart} from '../src/document.mjs';
import {preflightTypography} from '../src/document-typography.mjs';
import {renderRows,batchRendererStats} from '../src/document-render.mjs';
import {renderNative,nativeRendererStats,nativePdf,reloadNativeFontRenderer} from '../src/font-renderer.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {createRenderScheduler} from '../src/render-scheduler.mjs';
import {convertOmml} from '../src/omml-convert.mjs';
import {migrateTex} from '../src/tex-docx-migrate.mjs';

const parallel={skip:process.platform!=='darwin'||availableParallelism()<3||totalmem()<8*1024**3};
const rows=Array.from({length:120},(_,i)=>({
 latex:i%2?'x_{'+i+'}^2':'\\frac{\\alpha+'+i+'}{\\sqrt{a+b}}',
 compactInline:i%3===0
}));
const requests=()=>nativeRendererStats().helperRequests;
const renderAll=async (prepare,options)=>{
 const collected=[];
 for await(const row of renderRows(rows,prepare,options))collected.push(row);
 return collected;
};

test('small documents start no workers and exact paint hits own their pixels and PDF metadata',async()=>{
 await createDocx(rows.slice(0,20));
 assert.equal(batchRendererStats().workers,0);
 const ole=makeNewOle('w_{333}+x');
 const {png}=await renderNative(ole,{scale:2});
 const saved=Buffer.from(png),pdf=await nativePdf(ole),before=requests();
 const savedPDF=pdf.pdf;
 pdf.pdf='wrong';png.fill(0);
 assert.deepEqual((await renderNative(ole,{scale:2})).png,saved);
 assert.equal((await nativePdf(ole)).pdf,savedPDF);
 assert.equal(requests(),before);
 await assert.rejects(renderNative(ole,{scale:0}),/scale/);
 await nativePdf(ole,{forWord:true});
 await renderNative(ole,{scale:3});
 await renderNative(ole,{scale:3,compactInline:true});
 assert.equal(requests(),before+3);
 assert.ok(nativeRendererStats().paintBytes<=2*1024*1024);
 await reloadNativeFontRenderer();
 assert.equal(nativeRendererStats().paintBytes,0);
 await renderNative(ole,{scale:2});
 assert.ok(requests()>before+3);
});

test('batch entries preserve native streams, both preview boxes, edit order and hash binding',parallel,async()=>{
 const input=await createDocx(rows,{fragment:true});
 const stats=batchRendererStats();
 assert.ok(stats.workers>=2&&stats.workers<=4);
 assert.ok(stats.imageBytes>0&&stats.imageBytes<=8*1024*1024);
 const {objects,zip}=await inspectDocx(input,{wordPreviewLimits:true});
 const edits=[];
 for(const [index,o] of objects.entries()){
  const {latex,compactInline}=rows[index];
  assert.deepEqual(o.ole,makeNewOle(latex));
  const p=await renderNative(o.ole,{compactInline});
  assert.deepEqual(await zip.file(o.imagePath).async('nodebuffer'),p.png);
  assert.equal(o.wordPreview.oldFrame.width,p.width);
  edits.unshift({index,expectedNativeSha256:o.nativeSha256,latex:'y_{'+index+'}'});
 }
 const before=requests();
 await createDocx(rows,{fragment:true});
 assert.equal(requests(),before);
 await assert.rejects(editDocxBatch(input,[...edits.slice(0,-1),{...edits.at(-1),expectedNativeSha256:'0'.repeat(64)}]),/expected Native hash/);
 assert.equal(requests(),before);
 const {bytes,results}=await editDocxBatch(input,edits);
 const after=await inspectDocx(bytes);
 assert.deepEqual(results.map(r=>r.index),edits.map(e=>e.index));
 for(const r of results){
  assert.equal(r.status,'updated');
  assert.equal(r.afterNativeSha256,after.objects[r.index].nativeSha256);
  assert.equal(r.beforeNativeSha256,objects[r.index].nativeSha256);
 }
 const plan=await preflightTypography(input,{typography:{fullSize:15}});
 assert.equal(plan.summary.ready,rows.length);
 assert.deepEqual(plan.targets.map(t=>t.index),objects.map(o=>o.index));
});

test('conversion and migration commit rows and report unsupported equations in source order',parallel,async()=>{
 const {buffer}=await migrateTex(rows.map(r=>'$'+r.latex+'$').join('\n\n'));
 const word=await convertOmml(buffer,{direction:'native-to-omml'});
 const zip=await JSZip.loadAsync(word.buffer),path='word/document.xml';
 const main=await zip.file(path).async('string');
 zip.file(path,main.replace('<w:body>','<w:body><w:p><m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:unknown/></m:oMath></w:p>'));
 const input=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
 const result=await convertOmml(input,{direction:'omml-to-native'});
 assert.equal(result.report.summary.converted,rows.length);
 assert.equal(result.report.summary.skipped,1);
 assert.equal(result.report.targets[0].status,'skipped');
 const {objects}=await inspectDocx(result.buffer);
 for(const [i,o] of objects.entries()){
  assert.equal(result.report.targets[i+1].index,i+1);
  assert.equal(o.nativeSha256,result.report.targets[i+1].nativeSha256);
  assert.deepEqual(o.ole,makeNewOle(rows[i].latex));
 }
});

test('worker failure order, mid-flight cancellation, generation changes and idle release',parallel,async t=>{
 await reloadNativeFontRenderer();
 assert.equal(batchRendererStats().workers,0);
 assert.equal(batchRendererStats().imageBytes,0);
 const bad=Buffer.from('not an OLE file');
 let original;
 try{await renderNative(bad);}catch(error){original=error;}
 assert.ok(original);
 await assert.rejects(renderAll(async(_,i,render)=>{
  if(i===0)return render(bad);
  throw Error('later failure');
 }),{message:original.message});
 const scheduler=createRenderScheduler();
 const task=scheduler.enqueue(()=>renderAll((row,i,render)=>{
  const pending=render(makeNewOle(row.latex));
  if(i===1)scheduler.cancel('batch');
  return pending;
 }),{id:'batch'});
 assert.deepEqual(await task,{cancelled:true});
 assert.equal(batchRendererStats().workers,0);
 await assert.rejects(renderAll(async(row,i,render)=>{
  const pending=render(makeNewOle(row.latex));
  if(i===1)void reloadNativeFontRenderer();
  return pending;
 }),/Fonts changed/);
 assert.equal(batchRendererStats().workers,0);
 const idle=[],timeout=globalThis.setTimeout;
 t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
  if(ms===5000)idle.push(fn);
  return timeout(fn,ms,...args);
 });
 await createDocx(rows);
 assert.ok(batchRendererStats().workers>0);
 for(const expire of idle)expire();
 await tick();
 assert.equal(batchRendererStats().workers,0);
 assert.equal(batchRendererStats().imageBytes,0);
});

test('aborted document requests never create a copy',async()=>{
 const signal=AbortSignal.abort();
 await assert.rejects(createDocx(rows,{signal}),{name:'AbortError'});
 const input=await createDocx(rows.slice(0,1));
 await assert.rejects(editDocxBatch(input,[],{signal}),{name:'AbortError'});
 await assert.rejects(preflightTypography(input,{typography:{fullSize:16}},{signal}),{name:'AbortError'});
 await assert.rejects(convertOmml(input,{direction:'native-to-omml',signal}),{name:'AbortError'});
 await assert.rejects(migrateTex('$x$',{signal}),{name:'AbortError'});
});

test('stored and deflated media retain encoded bytes and CRC, bounded reads still reject oversize parts',async()=>{
 const zip=await JSZip.loadAsync(await createDocx([{latex:'z'}]));
 const blob=Buffer.alloc(3*1024*1024,13);
 const names=['word/media/a.png','word/media/b.jpg'];
 zip.file(names[0],blob,{compression:'STORE'});
 zip.file(names[1],blob,{compression:'DEFLATE',compressionOptions:{level:1}});
 const input=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
 const before=await inspectDocx(input);
 const {bytes}=await editDocxBatch(input,[{index:0,expectedNativeSha256:before.objects[0].nativeSha256,latex:'q'}]);
 const after=await JSZip.loadAsync(bytes,{checkCRC32:true});
 for(const name of names){
  const initial=before.zip.file(name)._data,current=after.file(name)._data;
  assert.equal(initial.compression.magic,current.compression.magic);
  assert.equal(hash(initial.compressedContent),hash(current.compressedContent));
  assert.equal(initial.crc32,current.crc32);
  assert.deepEqual(await after.file(name).async('nodebuffer'),blob);
 }
 const file=before.zip.file('word/document.xml');
 await assert.rejects(async()=>readDocxPart(file,'string',{remaining:1}),{code:'DOCX_PART_LIMIT'});
 file._data.uncompressedSize=10;
 await assert.rejects(async()=>readDocxPart(file,'string'));
});
