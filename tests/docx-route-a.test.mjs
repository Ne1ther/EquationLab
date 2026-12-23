import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import JSZip from 'jszip';
import {createDocx,editDocxBatch,hash,inspectDocx,NS,replaceDocxEquation} from '../src/document.mjs';
import {preflightTypography,applyTypography} from '../src/document-typography.mjs';
import {updateWordObjectPreview} from '../src/word-preview.mjs';
import {execute} from '../src/headless-cli.mjs';
import {appendXml,mutateDocument} from './helpers/document-compat-corpus.mjs';

const base=await createDocx([{latex:'x_i'},{latex:'y',layout:{mode:'display'}}],{fragment:true});
const {objects:[first,second]}=await inspectDocx(base,{wordPreviewLimits:true});
const edit=(row,patch)=>({index:row.index,expectedNativeSha256:row.nativeSha256,...patch});
const larger={indices:[0],typography:{fullSize:18}};
const relationXml=zip=>zip.file(first.relPart).async('string');

async function files(t){
 const dir=await mkdtemp(join(tmpdir(),'equationlab-docx-write-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const input=join(dir,'source.docx'),out=join(dir,'copy.docx');
 await writeFile(input,base);
 return {input,out};
}

test('edit and format protect shared runs, tracked revisions and content controls identically',async()=>{
 for(const kind of ['text','ins','del','moveFrom','moveTo','sdt','rPrChange']){
  const bytes=await mutateDocument(base,doc=>{
   const container=doc.getElementsByTagNameNS(NS.w,'object')[0],run=container.parentNode;
   if(kind==='text'){
    const text=doc.createElementNS(NS.w,'w:t');
    text.textContent='Keep this baseline';run.appendChild(text);
    const position=run.getElementsByTagNameNS(NS.w,'position')[0];
    const before=position.getAttributeNS(NS.w,'val');
    updateWordObjectPreview(container.getElementsByTagNameNS(NS.v,'shape')[0],container,{width:18,height:24,depth:10});
    assert.equal(position.getAttributeNS(NS.w,'val'),before);
   }else{
    const wrapper=doc.createElementNS(NS.w,'w:'+kind);
    if(kind==='rPrChange')run.getElementsByTagNameNS(NS.w,'rPr')[0].appendChild(wrapper);
    else {run.parentNode.replaceChild(wrapper,run);wrapper.appendChild(run);}
   }
  });
  const reason=kind==='text'?/shares a text run/:/Tracked or content-controlled/;
  const plan=await preflightTypography(bytes,larger);
  assert.equal(plan.targets[0].status,'skipped',kind);
  assert.match(plan.targets[0].reason,reason);
  assert.deepEqual((await applyTypography(bytes,plan)).buffer,bytes);
  await assert.rejects(editDocxBatch(bytes,[edit(first,{latex:'x+y'})]),reason);
  await assert.rejects(replaceDocxEquation(bytes,0,'a'),reason);
 }
});

test('compactInline alone updates PNG, box and baseline while preserving the exact OLE and relationship',async()=>{
 const result=await editDocxBatch(base,[edit(first,{}),edit(second,{})],{compactInline:true});
 assert.deepEqual(result.results.map(r=>r.status),['updated','unchanged']);
 const {objects:[compact,display],zip}=await inspectDocx(result.bytes,{wordPreviewLimits:true});
 assert.equal(compact.nativeSha256,first.nativeSha256);
 assert.deepEqual(compact.ole,first.ole);
 assert.equal(compact.path,first.path);
 assert.equal(compact.element.getAttributeNS(NS.r,'id'),first.element.getAttributeNS(NS.r,'id'));
 assert.ok(compact.wordPreview.oldFrame.height<first.wordPreview.oldFrame.height);
 assert.notEqual(compact.wordPreview.retainedPosition,first.wordPreview.retainedPosition);
 assert.equal(zip.file(first.imagePath),null);
 assert.equal(display.imagePath,second.imagePath);
 const replay=await editDocxBatch(result.bytes,[edit(first,{latex:first.latex,compactInline:true})]);
 assert.equal(replay.results[0].status,'unchanged');
 assert.deepEqual(replay.bytes,result.bytes);
 const restored=await editDocxBatch(result.bytes,[edit(first,{compactInline:false})],{compactInline:true});
 assert.equal(restored.results[0].status,'updated');
 const full=(await inspectDocx(restored.bytes,{wordPreviewLimits:true})).objects[0];
 assert.deepEqual(full.wordPreview,first.wordPreview);
 assert.deepEqual(full.ole,first.ole);
 const single=await replaceDocxEquation(base,0,first.latex,{compactInline:true});
 assert.deepEqual((await inspectDocx(single,{wordPreviewLimits:true})).objects[0].wordPreview,compact.wordPreview);
});

test('an otherwise identical box still repairs stale padding, original extents and a half-point baseline mismatch',async()=>{
 for(const kind of ['padding','extent','baseline']){
  const input=await mutateDocument(base,async(doc,zip)=>{
   if(kind==='padding')zip.file(first.imagePath,await zip.file(second.imagePath).async('nodebuffer'));
   else if(kind==='extent')doc.getElementsByTagNameNS(NS.w,'object')[0].setAttributeNS(NS.w,'w:dxaOrig','9');
   else doc.getElementsByTagNameNS(NS.w,'position')[0].setAttributeNS(NS.w,'w:val',String(2*first.wordPreview.retainedPosition+1));
  });
  const repaired=await editDocxBatch(input,[edit(first,{latex:first.latex})],{compactInline:false});
  assert.equal(repaired.results[0].status,'updated',kind);
  const {objects:[row],zip}=await inspectDocx(repaired.bytes,{wordPreviewLimits:true});
  assert.equal(row.element.parentNode.getAttributeNS(NS.w,'dxaOrig'),first.element.parentNode.getAttributeNS(NS.w,'dxaOrig'));
  assert.deepEqual(row.wordPreview,first.wordPreview);
  assert.deepEqual(await zip.file(row.imagePath).async('nodebuffer'),await (await JSZip.loadAsync(base)).file(first.imagePath).async('nodebuffer'));
 }
});

test('DOCX output readback rejects changed and untouched OLE corruption and a swapped image before publication',async t=>{
 const {input,out}=await files(t),generate=JSZip.prototype.generateAsync;
 let corrupt;
 t.mock.method(JSZip.prototype,'generateAsync',function(options){
  this.file(corrupt,second.ole);
  return generate.call(this,options);
 });
 for(corrupt of ['word/embeddings/nativeBridge1.bin','word/media/nativeBridge1.png',first.path]){
  const row=corrupt===first.path?second:first;
  await assert.rejects(execute('edit',{input,out,edits:[edit(row,{latex:'a+b'})]}),/verification/);
  await assert.rejects(access(out),{code:'ENOENT'});
 }
 assert.deepEqual(await readFile(input),base);
 // A malformed unused custom property causes nativeIndexOnly to use the
 // full inspector, which does not populate cached preview geometry.
 t.mock.restoreAll();
 const numbered=await createDocx([{latex:'x',layout:{mode:'numbered-right'}}],{fragment:true});
 const alt=await mutateDocument(numbered,(_,zip)=>zip.file('docProps/custom.xml','<bad'));
 const saved=await inspectDocx(await replaceDocxEquation(alt,0,'y'));
 assert.equal(saved.objects[0].latex,'y');
});

test('headless format opens the source and output once each, and a dry run opens only the source',async t=>{
 const {input,out}=await files(t);
 const load=t.mock.method(JSZip,'loadAsync');
 const result=await execute('format',{input,out,size:18});
 assert.equal(result.summary.ready,2);
 assert.equal(load.mock.callCount(),2);
 assert.equal(hash(load.mock.calls[0].arguments[0]),hash(base));
 assert.equal(hash(load.mock.calls[1].arguments[0]),hash(await readFile(out)));
 await execute('format',{input,size:18,dryRun:true});
 assert.equal(load.mock.callCount(),3);
});

test('the in-memory typography transaction checks source and plan hashes and only consumes its ZIP once',async t=>{
 const fresh=()=>preflightTypography(base,larger,{reuseDocument:true});
 const tampered=await fresh();
 tampered.targets[0].preview.depth++;
 await assert.rejects(applyTypography(base,tampered),/modified/);
 const unrelated=await preflightTypography(base,{typography:{fullSize:16}});
 const substituted=Object.assign(await fresh(),unrelated);
 await assert.rejects(applyTypography(base,substituted),/no longer matches/);
 await assert.rejects(applyTypography(Buffer.from('changed'),await fresh()),/changed since/);
 const load=t.mock.method(JSZip,'loadAsync'),plan=await fresh();
 const a=await applyTypography(base,plan);
 assert.equal(load.mock.callCount(),2);
 const b=await applyTypography(base,plan);
 assert.equal(load.mock.callCount(),4);
 assert.deepEqual(b.report.targets,a.report.targets);
});

test('successive edits and format remove only obsolete private OLE, PNG, overrides and relationships',async()=>{
 let bytes=await mutateDocument(base,(_,zip)=>{zip.file('word/media/unrelated.png','keep');});
 for(const latex of ['p+1','p+2',null,'p+3']){
  const {objects:[before]}=await inspectDocx(bytes);
  const oldIds=[before.image,before.element].map(node=>node.getAttributeNS(NS.r,'id'));
  bytes=latex?(await editDocxBatch(bytes,[edit(before,{latex})])).bytes:
   (await applyTypography(bytes,await preflightTypography(bytes,larger))).buffer;
  const {zip,objects:[after,untouched]}=await inspectDocx(bytes);
  const types=await zip.file('[Content_Types].xml').async('string'),rels=await relationXml(zip);
  assert.equal(await zip.file('word/media/unrelated.png').async('string'),'keep');
  assert.deepEqual(untouched.ole,second.ole);
  assert.deepEqual(Object.keys(zip.files).filter(path=>path.endsWith('.bin')).sort(),[after.path,second.path].sort());
  for(const path of [before.path,before.imagePath]){
   assert.equal(zip.file(path),null);
   assert.ok(!types.includes('/'+path));
  }
  for(const id of oldIds)assert.ok(!rels.includes('Id="'+id+'"'));
  assert.equal((rels.match(/<Relationship /g)??[]).length,6);
 }
});

test('a second occurrence and references in either compatibility branch protect both old links and binaries',async()=>{
 for(const mode of ['shared','compatibility']){
  const source=await mutateDocument(base,doc=>{
   if(mode==='shared'){
    doc.getElementsByTagNameNS(NS.o,'OLEObject')[1].setAttributeNS(NS.r,'r:id','rOle1');
    doc.getElementsByTagNameNS(NS.v,'imagedata')[1].setAttributeNS(NS.r,'r:id','rImg1');
   }else appendXml(doc,'<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="o"><w:drawing r:embed="rImg1"/></mc:Choice><mc:Fallback><w:pict o:relid="rOle1"/></mc:Fallback></mc:AlternateContent>');
  });
  const bytes=(await editDocxBatch(source,[edit(first,{latex:'x+1'})])).bytes;
  const {zip,objects}=await inspectDocx(bytes);
  assert.deepEqual(await zip.file(first.path).async('nodebuffer'),first.ole);
  assert.ok(zip.file(first.imagePath));
  const rels=await relationXml(zip);
  for(const id of ['rImg1','rOle1'])assert.ok(rels.includes('Id="'+id+'"'));
  if(mode==='shared')assert.deepEqual(objects[1].ole,first.ole);
 }
});

test('cross-part targets, mixed case, and uncertain relationship graphs protect existing parts',async()=>{
 for(const encoded of [false,true]){
  const source=await mutateDocument(base,(_,zip)=>{
   zip.file('word/custom/data.xml','<data/>');
   zip.file('word/custom/_rels/data.xml.rels','<Relationships xmlns="'+NS.rels+'">'+
    '<Relationship Id="x" Type="'+NS.r+'/image" Target="../MEDIA/image1.png"/>'+
    '<Relationship Id="y" Type="'+NS.r+'/oleObject" Target="/Word/embeddings/'+(encoded?'%6F':'o')+'leObject1.bin"/></Relationships>');
  });
  const {zip}=await inspectDocx((await editDocxBatch(source,[edit(first,{latex:'x+1'})])).bytes);
  assert.ok(zip.file(first.imagePath));
  assert.deepEqual(await zip.file(first.path).async('nodebuffer'),first.ole);
  if(encoded)assert.match(await relationXml(zip),/Id="rOle1"/);
 }
});
