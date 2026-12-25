import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {inspectPptx,formatSlideBadge} from '../src/ppt-document.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {inspectOle} from '../src/native.mjs';
import {createHash} from 'node:crypto';

const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

async function buildPptx({slides,order}){
 const zip=new JSZip();
 const sldOrder=order??slides.map((_,i)=>i+1);
 const presSlideIds=sldOrder.map((slideNum,idx)=>`<p:sldId id="${256+idx}" r:id="rIdSlide${slideNum}"/>`).join('');
 const presRels=slides.map((_,i)=>`<Relationship Id="rIdSlide${i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i+1}.xml"/>`).join('');
 zip.file('ppt/presentation.xml',`<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${presSlideIds}</p:sldIdLst></p:presentation>`);
 zip.file('ppt/_rels/presentation.xml.rels',`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`);

 let embedCounter=1;
 for(let i=0;i<slides.length;i++){
  const slideNum=i+1;
  const shapes=slides[i];
  const rels=[];
  const xmlShapes=[];
  for(const s of shapes){
   const rId=`rIdOle${embedCounter}`;
   const embName=`oleObject${embedCounter}.bin`;
   embedCounter++;
   zip.file(`ppt/embeddings/${embName}`,s.bytes);
   rels.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="../embeddings/${embName}"/>`);
   const oleTag=`<p:oleObj progId="${s.progId??'Equation.DSMT4'}" r:id="${rId}"/>`;
   const body=s.alternateContent
    ?`<mc:AlternateContent><mc:Choice Requires="v">${oleTag}</mc:Choice><mc:Fallback>${oleTag}<p:pic/></mc:Fallback></mc:AlternateContent>`
    :oleTag;
   xmlShapes.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${s.shapeId}" name="${s.shapeName}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData>${body}</a:graphicData></a:graphic></p:graphicFrame>`);
  }
  zip.file(`ppt/slides/slide${slideNum}.xml`,`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><p:cSld><p:spTree>${xmlShapes.join('')}</p:spTree></p:cSld></p:sld>`);
  zip.file(`ppt/slides/_rels/slide${slideNum}.xml.rels`,`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`);
 }
 return zip.generateAsync({type:'nodebuffer'});
}

test('inspectPptx enumerates slides in presentation order, avoids mc:Fallback duplicates, and filters non-MathType OLEs',async()=>{
 const ole1=makeNewOle('E=mc^{2}');
 const ole2=makeNewOle('\\frac{a+b}{c}');
 const ole3=makeNewOle('f^{\\prime}(x)');
 const bytes=await buildPptx({
  // Presentation order is slide2 first, then slide1!
  order:[2,1],
  slides:[
   // slide1.xml (will be slideIndex 2) has two equations + one Excel OLE
   [
    {shapeId:10,shapeName:'Object 10',bytes:ole2,alternateContent:true},
    {shapeId:11,shapeName:'Excel Sheet',progId:'Excel.Sheet.12',bytes:Buffer.from('not-a-mathtype-ole')},
    {shapeId:12,shapeName:'Object 12',bytes:ole3,progId:''}, // empty progId but valid MathType OLE bin
   ],
   // slide2.xml (will be slideIndex 1) has one equation
   [
    {shapeId:5,shapeName:'Equation 5',bytes:ole1,alternateContent:true},
   ],
  ],
 });

 const result=await inspectPptx(bytes);
 assert.equal(result.slideCount,2);
 assert.equal(result.objects.length,3);

 // Slide 1 (slide2.xml)
 assert.equal(result.objects[0].index,0);
 assert.equal(result.objects[0].slideIndex,1);
 assert.equal(result.objects[0].slideOrdinal,1);
 assert.equal(result.objects[0].slideEquationCount,1);
 assert.equal(result.objects[0].shapeId,5);
 assert.equal(result.objects[0].shapeName,'Equation 5');
 assert.equal(result.objects[0].latex,'E=mc^{2}');
 assert.equal(result.objects[0].publicLatex,'E=mc^{2}');
 assert.equal(result.objects[0].nativeSha256,sha256(inspectOle(ole1).native));
 assert.equal(result.objects[0].readOnly,false);
 assert.equal(result.objects[0].numberText,'幻灯片 1');
 assert.ok(Buffer.isBuffer(result.objects[0].oleBytes));

 // Slide 2 (slide1.xml) - 2 equations, Excel filtered out
 assert.equal(result.objects[1].index,1);
 assert.equal(result.objects[1].slideIndex,2);
 assert.equal(result.objects[1].slideOrdinal,1);
 assert.equal(result.objects[1].slideEquationCount,2);
 assert.equal(result.objects[1].shapeId,10);
 assert.equal(result.objects[1].numberText,'幻灯片 2 · #1');
 assert.equal(result.objects[1].latex,'\\frac{a+b}{c}');

 assert.equal(result.objects[2].index,2);
 assert.equal(result.objects[2].slideIndex,2);
 assert.equal(result.objects[2].slideOrdinal,2);
 assert.equal(result.objects[2].slideEquationCount,2);
 assert.equal(result.objects[2].shapeId,12);
 assert.equal(result.objects[2].numberText,'幻灯片 2 · #2');
 assert.equal(result.objects[2].publicLatex,result.objects[2].latex.replaceAll('\\elprime','\\prime'));
 assert.equal(formatSlideBadge(2,2,2,{english:true}),'Slide 2 · #2');
});

test('inspectPptx marks corrupt Equation.DSMT4 as readOnly and rejects malformed archives',async()=>{
 const bytes=await buildPptx({
  slides:[[{shapeId:7,shapeName:'Broken Eq',progId:'Equation.DSMT4',bytes:Buffer.from('corrupt-bytes')}]],
 });
 const result=await inspectPptx(bytes);
 assert.equal(result.objects.length,1);
 assert.equal(result.objects[0].readOnly,true);
 assert.ok(result.objects[0].error);
 assert.equal(result.objects[0].nativeSha256,null);
 assert.equal(result.objects[0].oleBytes,null,'corrupt error rows must not retain raw OLE bytes');

 await assert.rejects(()=>inspectPptx(Buffer.alloc(0)),/Invalid PowerPoint file/);
 await assert.rejects(()=>inspectPptx(Buffer.from('not-a-zip')),/Can't find end of central directory|Corrupted zip/);
});

test('P1-6: inspectPptx counts failed equation rows toward MAX_EQUATIONS and enforces XML DTD and expansion budgets',async()=>{
 // 1. >1000 corrupt declared Equation.DSMT4 objects must hit unified equation limit (not bypass it).
 {
  const zip=new JSZip();
  zip.file('ppt/presentation.xml','<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rIdSlide1"/></p:sldIdLst></p:presentation>');
  zip.file('ppt/_rels/presentation.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdSlide1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>');
  zip.file('ppt/embeddings/bad.bin',Buffer.from('bad-ole'));
  zip.file('ppt/slides/_rels/slide1.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdBad" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="../embeddings/bad.bin"/></Relationships>');
  const frame='<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="1" name="Bad"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData><p:oleObj progId="Equation.DSMT4" r:id="rIdBad"/></a:graphicData></a:graphic></p:graphicFrame>';
  zip.file('ppt/slides/slide1.xml',`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree>${frame.repeat(1001)}</p:spTree></p:cSld></p:sld>`);
  const bytes=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
  await assert.rejects(()=>inspectPptx(bytes),/equation limit/);
 }

 // 2. XML DOCTYPE declarations are rejected.
 {
  const zip=new JSZip();
  zip.file('ppt/presentation.xml','<!DOCTYPE foo [<!ENTITY bar "baz">]><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>');
  zip.file('ppt/_rels/presentation.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>');
  const bytes=await zip.generateAsync({type:'nodebuffer'});
  await assert.rejects(()=>inspectPptx(bytes),/document type declarations/);
 }

 // 3. Cumulative OLE expansion budget (>64 MB across multiple compressed entries) is rejected mid-stream.
 {
  const zip=new JSZip();
  const rels=[];
  const frames=[];
  const tenMb=Buffer.alloc(10*1024*1024,0x41);
  for(let i=1;i<=7;i++){
   zip.file(`ppt/embeddings/oleObject${i}.bin`,tenMb);
   rels.push(`<Relationship Id="rIdOle${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="../embeddings/oleObject${i}.bin"/>`);
   frames.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${i}" name="Obj ${i}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData><p:oleObj progId="Equation.DSMT4" r:id="rIdOle${i}"/></a:graphicData></a:graphic></p:graphicFrame>`);
  }
  zip.file('ppt/presentation.xml','<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rIdSlide1"/></p:sldIdLst></p:presentation>');
  zip.file('ppt/_rels/presentation.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdSlide1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>');
  zip.file('ppt/slides/slide1.xml',`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree>${frames.join('')}</p:spTree></p:cSld></p:sld>`);
  zip.file('ppt/slides/_rels/slide1.xml.rels',`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`);
  const bytes=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
  await assert.rejects(()=>inspectPptx(bytes),/size budget/);
 }
});

test('P0-4: inspectPptx extracts stable SlideID (p:sldId@id) that stays invariant when slides are reordered',async()=>{
 const ole1=makeNewOle('x+1'),ole2=makeNewOle('y+2');
 const makeDeck=async order=>{
  const zip=new JSZip();
  zip.file('ppt/presentation.xml',`<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${order.map(([id,rId])=>`<p:sldId id="${id}" r:id="${rId}"/>`).join('')}</p:sldIdLst></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>');
  zip.file('ppt/slides/slide1.xml','<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="11" name="Eq 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData><p:oleObj progId="Equation.DSMT4" r:id="rIdOle1"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>');
  zip.file('ppt/slides/_rels/slide1.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdOle1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="../embeddings/ole1.bin"/></Relationships>');
  zip.file('ppt/slides/slide2.xml','<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="22" name="Eq 2"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData><p:oleObj progId="Equation.DSMT4" r:id="rIdOle2"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>');
  zip.file('ppt/slides/_rels/slide2.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdOle2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="../embeddings/ole2.bin"/></Relationships>');
  zip.file('ppt/embeddings/ole1.bin',ole1);
  zip.file('ppt/embeddings/ole2.bin',ole2);
  return zip.generateAsync({type:'nodebuffer'});
 };
 const before=await inspectPptx(await makeDeck([[256,'rId1'],[312,'rId2']]));
 const after=await inspectPptx(await makeDeck([[312,'rId2'],[256,'rId1']]));
 assert.deepEqual(before.objects.map(o=>({slideIndex:o.slideIndex,slideId:o.slideId,shapeId:o.shapeId,latex:o.latex})),[
  {slideIndex:1,slideId:256,shapeId:11,latex:'x+1'},
  {slideIndex:2,slideId:312,shapeId:22,latex:'y+2'},
 ]);
 assert.deepEqual(after.objects.map(o=>({slideIndex:o.slideIndex,slideId:o.slideId,shapeId:o.shapeId,latex:o.latex})),[
  {slideIndex:1,slideId:312,shapeId:22,latex:'y+2'},
  {slideIndex:2,slideId:256,shapeId:11,latex:'x+1'},
 ]);
});

test('Fix #10: inspectPptx rejects >4096 entries in EOCD and ZIP64 EOCD before JSZip builds its file table',async()=>{
 // 1. Standard 22-byte EOCD declaring 4097 entries (no actual ZIP entries needed to trigger pre-JSZip guard).
 {
  const eocd=Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50,0);
  eocd.writeUInt16LE(4097,8);
  eocd.writeUInt16LE(4097,10);
  await assert.rejects(()=>inspectPptx(eocd),/too many entries/);
 }
 // 2. ZIP64 EOCD + Locator + EOCD declaring 5000 entries.
 {
  const z64=Buffer.alloc(56+20+22);
  // ZIP64 EOCD at offset 0
  z64.writeUInt32LE(0x06064b50,0);
  z64.writeBigUInt64LE(44n,4);
  z64.writeBigUInt64LE(5000n,24);
  z64.writeBigUInt64LE(5000n,32);
  // ZIP64 EOCD Locator at offset 56
  z64.writeUInt32LE(0x07064b50,56);
  z64.writeBigUInt64LE(0n,64);
  // Standard EOCD at offset 76
  z64.writeUInt32LE(0x06054b50,76);
  z64.writeUInt16LE(0xffff,84);
  z64.writeUInt16LE(0xffff,86);
  await assert.rejects(()=>inspectPptx(z64),/too many entries/);
 }
});

test('Fix #11: STORE-compressed PPTX keeps caller buffer untouched and cached oleBytes immune to ZIP zeroing',async()=>{
 const ole=makeNewOle('a+b');
 const zip=new JSZip();
 zip.file('ppt/presentation.xml','<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>');
 zip.file('ppt/_rels/presentation.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>');
 zip.file('ppt/slides/slide1.xml','<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="7" name="Eq 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData><p:oleObj progId="Equation.DSMT4" r:id="rIdOle1"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>');
 zip.file('ppt/slides/_rels/slide1.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdOle1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="../embeddings/ole1.bin"/></Relationships>');
 zip.file('ppt/embeddings/ole1.bin',ole);
 const storedZip=await zip.generateAsync({type:'nodebuffer',compression:'STORE'});
 const pristineCopy=Buffer.from(storedZip);

 const parsed=await inspectPptx(storedZip);
 assert.deepEqual(storedZip,pristineCopy,'inspectPptx must never mutate caller input buffer (including STORE XML parts)');
 assert.equal(parsed.objects.length,1);
 assert.equal(parsed.objects[0].oleBytes.subarray(0,8).toString('hex'),'d0cf11e0a1b11ae1');

 // Zeroing the ZIP buffer afterwards (as ppt-workspace does) must NOT zero cached STORE oleBytes.
 storedZip.fill(0);
 assert.equal(parsed.objects[0].oleBytes.subarray(0,8).toString('hex'),'d0cf11e0a1b11ae1');
 assert.deepEqual(parsed.objects[0].oleBytes,ole);
});

test('PowerPoint resolves mixed-case package paths and rejects excess parents, including OLE targets',async()=>{
 const clean=makeNewOle('x'),{header,data,parsed}=inspectOle(clean);
 const root=parsed.records.find(n=>n.type===1);
 const modified=Buffer.concat([data.subarray(0,root.start),Buffer.from([199,1,0]),data.subarray(root.start)]);
 header.writeUInt32LE(modified.length,8);
 const {wrapNative}=await import('../src/native.mjs');
 const ole=wrapNative(Buffer.concat([header,modified]),clean);
 const zip=await JSZip.loadAsync(await buildPptx({slides:[[{bytes:ole,shapeId:5,shapeName:'offset'}]]}));
 const path='ppt/slides/_rels/slide1.xml.rels',rels=await zip.file(path).async('string');
 zip.file(path,rels.replace('../embeddings/','../EMBEDDINGS/./'));
 zip.file('PPT/Presentation.xml',await zip.file('ppt/presentation.xml').async('string'));
 zip.remove('ppt/presentation.xml');
 const inspect=async()=>inspectPptx(await zip.generateAsync({type:'nodebuffer'}));
 const {objects:[item]}=await inspect();
 assert.equal(item.part,'ppt/embeddings/oleObject1.bin');
 assert.equal(item.formulaIssue.code,'native-extension');
 assert.equal(item.readOnly,true);
 zip.file(path,rels.replace('../embeddings/','../../../ppt/embeddings/'));
 await assert.rejects(inspect(),/package path/);
});
