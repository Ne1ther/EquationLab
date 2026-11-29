import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {crc32,deflateRawSync} from 'node:zlib';
import sharp from 'sharp';
import {createDocx,flatOpc,inspectDocx,NS} from '../src/document.mjs';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {storedPreviewDataUrl} from '../src/font-renderer.mjs';
import {inspectOle,wrapNative} from '../src/native.mjs';
import {previewDataUrl,wordSessionPlaceholder} from '../src/preview-images.mjs';
import {nativeSessionOperation} from '../src/word-native-session.mjs';

const legacyPlaceholder=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const placeholder=Buffer.from(wordSessionPlaceholder,'base64');
const solid=(width,height,background)=>sharp({create:{width,height,channels:4,background}}).png().toBuffer();
const glyph=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"><path stroke="#000" fill="none" d="M1 8L15 1M3 1L13 8"/></svg>');

test('Stored rasters reject sentinels, malformed encoding, invalid geometry and blank backgrounds',async()=>{
 const valid=await sharp(glyph).png().toBuffer();
 const corrupt=Buffer.from(valid);corrupt[corrupt.length-1]^=1;
 const dimensions=width=>{
  const image=Buffer.from(valid);
  image.writeUInt32BE(width,16);
  image.writeUInt32BE(crc32(image.subarray(12,29)),29);
  return image;
 };
 const samples=[
  legacyPlaceholder,placeholder,valid.subarray(0,valid.length-12),corrupt,dimensions(0),dimensions(4_000_000),
  await solid(8,2,'transparent')
 ];
 for(const sample of samples)assert.equal(await storedPreviewDataUrl(sample,'png'),null);
 for(const [type,bytes] of [
  ['png',valid],['jpeg',await sharp(glyph).flatten({background:'white'}).jpeg().toBuffer()],['gif',await sharp(glyph).gif().toBuffer()]
 ]){
  assert.equal(await storedPreviewDataUrl(bytes,type),previewDataUrl(bytes,type));
  assert.equal(await storedPreviewDataUrl(bytes.subarray(0,bytes.length-8),type),null);
 }
 assert.equal(await storedPreviewDataUrl(valid,'gif'),null);
});

test('Tightly cropped real point and bar images keep their exact pixels and encoding',async()=>{
 for(const [width,height,color] of [[1,1,'black'],[4,1,'black'],[1,1,'white'],[4,1,'white']]){
  const image=await solid(width,height,color);
  assert.equal(await storedPreviewDataUrl(image,'png'),previewDataUrl(image));
 }
});

test('A compact preview keeps a real single-pixel mark in an otherwise transparent 30 MP image',async()=>{
 const widthIn=6000,heightIn=5000,left=4372,top=3241;
 const clear={create:{width:widthIn,height:heightIn,channels:4,background:'transparent'}};
 const dot=await solid(1,1,'black');
 const original=await sharp(clear).composite([{input:dot,left,top}]).png().toBuffer();
 const transparent=await sharp(clear).png().toBuffer();
 const url=await storedPreviewDataUrl(original,'png');
 assert.match(url,/^data:image\/png;base64,/);
 const compact=Buffer.from(url.split(',')[1],'base64');
 const {data,info:{width,height}}=await sharp(compact).ensureAlpha().raw().toBuffer({resolveWithObject:true});
 assert.ok(width<=640&&height<=240);
 assert.ok(Math.abs(width/height-widthIn/heightIn)<0.02);
 const alphaOffset=(Math.floor(top*height/heightIn)*width+Math.floor(left*width/widthIn))*4+3;
 assert.equal(data[alphaOffset],255,'the original point remains visible and in its expected position');
 assert.equal(await storedPreviewDataUrl(transparent,'png'),null);
});

function noisyRaster(width,height){
 return sharp(randomBytes(width*height*3),{raw:{width,height,channels:3}}).png().toBuffer();
}

test('Four rows sharing a ten-MiB original get bounded proportional previews',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'eq-preview-large-shared-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const widthIn=2050,heightIn=1750,original=await noisyRaster(widthIn,heightIn);
 assert.ok(original.length>10*1024*1024&&original.length<16*1024*1024);
 assert.ok(4*Math.ceil(original.length/3)*4>48_000_000,'four unscaled data URLs would exceed Swift IPC');
 const {zip,objects}=await inspectDocx(await createDocx(['a','b','c','d'].map(latex=>({latex}))));
 const first=objects[0];
 zip.file(first.relPart,(await zip.file(first.relPart).async('string')).replace(/Target="media\/image\d+\.png"/g,'Target="media/image1.png"'));
 zip.file(first.imagePath,original);
 for(const row of objects)zip.file(row.path,Buffer.from('unreadable Native'));
 const path=join(dir,'large-shared.docx'),bytes=await zip.generateAsync({type:'nodebuffer'});
 await writeFile(path,bytes);
 const inspected=await desktopRequest({action:'inspect',payload:{path,thumbnails:false}});
 assert.ok(Buffer.byteLength(JSON.stringify(inspected))<8_100_000);
 const url=inspected.objects[0].image;
 assert.match(url,/^data:image\/png;base64,/);
 assert.ok(inspected.objects.every(row=>row.image===url));
 const compact=Buffer.from(url.split(',')[1],'base64');
 const {width,height}=await sharp(compact).metadata();
 assert.ok(width<=640&&height<=240);
 assert.ok(Math.abs(width/height-widthIn/heightIn)<0.03);
 assert.ok(compact.length<original.length);
 assert.deepEqual(await readFile(path),bytes);
});

test('Repeated original images stay within the response budget and deferred protected rows still load',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'eq-preview-budget-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'shared-preview.docx');
 const {zip,objects}=await inspectDocx(await createDocx(Array.from({length:10},(_,i)=>({latex:`z_{${8500+i}}`}))));
 const original=await noisyRaster(650,440),url=previewDataUrl(original);
 assert.ok(original.length<1_000_000&&10*url.length>8_000_000);
 const first=objects[0];
 const relationships=(await zip.file(first.relPart).async('string')).replace(/Target="media\/image\d+\.png"/g,'Target="media/image1.png"');
 zip.file(first.relPart,relationships);
 zip.file(first.imagePath,original);
 for(const object of objects)zip.file(object.path,Buffer.from('unreadable Native'));
 const bytes=await zip.generateAsync({type:'nodebuffer'});
 await writeFile(file,bytes);
 const inspected=await desktopRequest({action:'inspect',payload:{path:file,thumbnails:false}});
 const present=inspected.objects.filter(row=>row.image),deferred=inspected.objects.filter(row=>row.imageDeferred);
 assert.ok(present.length&&deferred.length);
 assert.equal(present.length+deferred.length,objects.length);
 assert.ok(present.every(row=>row.image===url));
 assert.ok(present.reduce((size,row)=>size+row.image.length,0)<=8_000_000);
 assert.ok(Buffer.byteLength(JSON.stringify(inspected))<8_100_000);
 const row=deferred[0];
 assert.equal(row.nativeSha256,null);
 const targeted=await desktopRequest({action:'fileCopyThumbnails',payload:{path:file,sourceSha256:inspected.sourceSha256,indices:[row.index]}});
 assert.ok(targeted.images[0].image===url);
 const idle=await desktopRequest({action:'wordDocumentThumbnail',payload:{sourceSha256:inspected.sourceSha256,index:row.index,nativeSha256:null,requestId:1}});
 assert.ok(idle.image===url);
 assert.deepEqual(await readFile(file),bytes);
});

test('An unavailable renderer retains only the real Word picture and leaves the package untouched',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'eq-preview-fallback-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const path=join(dir,'original.docx');
 const {zip,objects}=await inspectDocx(await createDocx([{latex:'z_{8101}'},{latex:'z_{8102}'},{latex:'z_{8103}'},{latex:'z_{8104}'}]));
 const [real,synthetic,unsupported]=objects;
 const original=await zip.file(real.imagePath).async('nodebuffer');
 zip.file(synthetic.imagePath,legacyPlaceholder);
 const relationships=await zip.file(unsupported.relPart).async('string');
 zip.file(unsupported.relPart,relationships.replace('media/image3.png','media/image3.wmf').replace('media/image4.png','media/image4.emf'));
 zip.file('word/media/image3.wmf',Buffer.from('legacy metafile'));
 zip.file('word/media/image4.emf',Buffer.from('legacy metafile'));
 const bytes=await zip.generateAsync({type:'nodebuffer'});
 await writeFile(path,bytes);
 const result=await desktopRequest({action:'inspect',payload:{path}},{renderThumbnail:async()=>{throw Error('renderer unavailable');}});
 assert.deepEqual(result.objects.map(o=>o.image),[previewDataUrl(original),null,null,null]);
 assert.ok(result.objects.every(o=>o.error===null));
 assert.deepEqual(await readFile(path),bytes);
 const loaded=await desktopRequest({action:'fileCopyThumbnails',payload:{path,sourceSha256:result.sourceSha256,indices:[2,3]}});
 assert.ok(loaded.images.every(({image})=>image?.startsWith('data:image/png;base64,')),'old metafiles can still use actual generated native previews');
});

test('A protected unknown extension prefers the real original in both direct and idle thumbnails',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'eq-preview-protected-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const {zip,objects:[object]}=await inspectDocx(await createDocx([{latex:'z_{8201}'}]));
 const original=await sharp(glyph).png().toBuffer();
 const {parsed,header,data}=inspectOle(object.ole);
 const {start}=parsed.records.find(record=>record.type===1);
 const extended=Buffer.concat([data.subarray(0,start),Buffer.from([199,2,31,33]),data.subarray(start)]);
 header.writeUInt32LE(extended.length,8);
 zip.file(object.path,wrapNative(Buffer.concat([header,extended])));
 const withPreview=join(dir,'with-preview.docx'),withoutPreview=join(dir,'without-preview.docx');
 zip.file(object.imagePath,original);
 await writeFile(withPreview,await zip.generateAsync({type:'nodebuffer'}));
 zip.file(object.imagePath,legacyPlaceholder);
 await writeFile(withoutPreview,await zip.generateAsync({type:'nodebuffer'}));
 const approximate=await desktopRequest({action:'inspect',payload:{path:withoutPreview}});
 const approximateImage=approximate.objects[0].image;
 assert.match(approximateImage,/^data:image\/png;base64,/);
 const {width,height}=await sharp(Buffer.from(approximateImage.split(',')[1],'base64')).metadata();
 assert.ok(width>1&&height>1);
 const direct=await desktopRequest({action:'inspect',payload:{path:withPreview}});
 assert.equal(direct.objects[0].formulaIssue.recordType,199);
 assert.equal(direct.objects[0].image,previewDataUrl(original),'real picture wins even when the approximate thumbnail is cached');
 const idle=(document,requestId)=>desktopRequest({action:'wordDocumentThumbnail',payload:{
  sourceSha256:document.sourceSha256,index:0,nativeSha256:document.objects[0].nativeSha256,requestId
 }});
 assert.deepEqual(await idle(direct,1),{image:previewDataUrl(original)});
 assert.deepEqual(await idle(approximate,2),{image:approximateImage});
});

test('A layout that can only be preserved natively still has a read-only thumbnail',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'eq-preview-native-layout-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const {zip,objects:[object]}=await inspectDocx(await createDocx([{latex:'z_{8301}'}]));
 const {parsed,header,data}=inspectOle(object.ole);
 const {start}=parsed.records.find(record=>record.type===1).children.find(record=>record.type===2);
 const explicitSize=Buffer.from([9,101,0x40,0x02]);
 const extended=Buffer.concat([data.subarray(0,start),explicitSize,data.subarray(start)]);
 header.writeUInt32LE(extended.length,8);
 zip.file(object.path,wrapNative(Buffer.concat([header,extended])));
 zip.file(object.imagePath,legacyPlaceholder);
 const path=join(dir,'native-layout.docx');
 await writeFile(path,await zip.generateAsync({type:'nodebuffer'}));
 const inspected=await desktopRequest({action:'inspect',payload:{path}});
 const row=inspected.objects[0];
 assert.equal(row.formulaIssue?.code,'native-layout');
 assert.match(row.image,/^data:image\/png;base64,/);
 assert.notEqual(row.image,previewDataUrl(legacyPlaceholder));
});

test('Malformed or external image relationships never substitute a package picture',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'eq-preview-relationship-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const {zip,objects:[object]}=await inspectDocx(await createDocx([{latex:'w_{8104}'}]));
 zip.file(object.path,Buffer.from('unreadable Native'));
 const relationships=await zip.file(object.relPart).async('string');
 const imageTarget='Target="media/image1.png"';
 for(const [index,target] of [
  [0,`TargetMode="External" ${imageTarget}`],
  [1,'Target="https://["'],
  [2,'Target="media/missing.png"'],
  [3,imageTarget]
 ]){
  const relation=relationships.replace(imageTarget,target)
   .replace(`Type="${NS.r}/image"`,`Type="${NS.r}/${index===3?'hyperlink':'image'}"`);
  zip.file(object.relPart,relation);
  const path=join(dir,`bad-relationship-${index}.docx`);
  await writeFile(path,await zip.generateAsync({type:'nodebuffer'}));
  const result=await desktopRequest({action:'inspect',payload:{path,thumbnails:false}});
  assert.equal(result.objects[0].image,null);
  assert.ok(result.objects[0].error);
 }
});

test('Legacy Word snapshot transport retains a genuine bounded raster and drops placeholders',async()=>{
 const {zip,objects}=await inspectDocx(await createDocx([{latex:'z_{8401}'},{latex:'z_{8402}'},{latex:'z_{8403}'}]));
 const [selected,real,synthetic]=objects;
 const original=await zip.file(real.imagePath).async('nodebuffer');
 zip.file(real.path,Buffer.from('unreadable Native'));
 zip.file(synthetic.path,Buffer.from('unreadable Native'));
 zip.file(synthetic.imagePath,legacyPlaceholder);
 zip.file('word/media/oversized.png',Buffer.alloc(400*1024));
 const xml=await flatOpc(await zip.generateAsync({type:'nodebuffer'}));
 for(const [index,encoding,ooxml] of [[0,undefined,xml],[1,'deflate-base64',deflateRawSync(xml).toString('base64')]]){
  const session=String(8400+index),native=inspectOle(selected.ole).native.toString('base64');
  const {ticket}=await nativeSessionOperation('native-open',{session,native,document:{encoding,ooxml,index:0,name:'Preview test'}});
  try{
   const read=await nativeSessionOperation('native-read',{ticket,session});
   const stage=await inspectDocx(await readFile(read.path)),document=await inspectDocx(await readFile(read.document.path));
   assert.deepEqual(await stage.zip.file(stage.objects[0].imagePath).async('nodebuffer'),placeholder);
   assert.equal(document.zip.file('word/media/oversized.png'),null);
   const display=await desktopRequest({action:'inspect',payload:{path:read.document.path,thumbnails:false}});
   assert.deepEqual(display.objects.map(o=>o.image),[null,previewDataUrl(original),null]);
  }finally{
   await nativeSessionOperation('native-cancel',{ticket,session});
   await nativeSessionOperation('native-poll',{ticket,session});
  }
 }
});
