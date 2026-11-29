import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {crc32,deflateRawSync} from 'node:zlib';
import {createDocx,flatOpc,fromFlatOpc,inspectDocx} from '../src/document.mjs';
import {inspectOle} from '../src/native.mjs';
import {nativeSessionOperation} from '../src/word-native-session.mjs';

function pngWithTextBytes(png, totalBytes) {
 const payload=Buffer.alloc(totalBytes-png.length-12, 'x');
 payload.write('fixture\0');
 const chunk=Buffer.alloc(payload.length+12);
 chunk.writeUInt32BE(payload.length,0);
 chunk.write('tEXt',4);
 payload.copy(chunk,8);
 chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4);
 return Buffer.concat([png.subarray(0,-12),chunk,png.subarray(-12)]);
}

test('legacy Word applies decoded picture limits to equivalent Flat OPC XML spellings', async t=>{
 const {zip,objects:[object]}=await inspectDocx(await createDocx([{latex:'z_{10}'}]));
 const png=await zip.file(object.imagePath).async('nodebuffer');
 zip.remove(object.imagePath);
 const perImage=256*1024,withinLimit=pngWithTextBytes(png,perImage),oversized=pngWithTextBytes(png,380_520);
 const part=index=>`word/media/budget-${index}.png`;
 for(let index=0;index<9;index++)zip.file(part(index),withinLimit);
 zip.file('word/media/oversized.png',oversized);
 const original=await flatOpc(await zip.generateAsync({type:'nodebuffer'}));
 const singleQuotes=xml=>xml.replace(/\b(pkg:name|pkg:contentType|xmlns:pkg)="([^"]*)"/g,"$1='$2'");
 const alias=xml=>xml.replaceAll('pkg:','x:').replace('xmlns:pkg','xmlns:x');
 const variants=[
  ['double-quotes',original],
  ['single-quotes',singleQuotes(original)],
  ['aliased namespace',alias(original)],
  ['compressed aliased single-quotes',alias(singleQuotes(original)),'deflate-base64']
 ];
 for(const [index,[name,xml,encoding]] of variants.entries())await t.test(name,async()=>{
  const session=String(8800+index),native=inspectOle(object.ole).native.toString('base64');
  const ooxml=encoding?deflateRawSync(xml).toString('base64'):xml;
  const fixture={index:0,name:'picture budgets',ooxml,...encoding?{encoding}:{}};
  const {ticket}=await nativeSessionOperation('native-open',{session,native,document:fixture});
  try{
   const {document}=await nativeSessionOperation('native-read',{ticket,session});
   const staged=(await inspectDocx(await readFile(document.path))).zip;
   for(let retained=0;retained<8;retained++)assert.deepEqual(await staged.file(part(retained)).async('nodebuffer'),withinLimit);
   assert.equal(staged.file(part(8)),null,'ninth picture exceeds the 2 MiB aggregate');
   assert.equal(staged.file('word/media/oversized.png'),null,'380,520-byte picture exceeds the per-image limit');
  }finally{
   await nativeSessionOperation('native-cancel',{ticket,session});
   await nativeSessionOperation('native-poll',{ticket,session});
  }
 });
 const roundTrip=(await inspectDocx(await fromFlatOpc(original))).zip;
 assert.deepEqual(await roundTrip.file(part(8)).async('nodebuffer'),withinLimit);
 assert.deepEqual(await roundTrip.file('word/media/oversized.png').async('nodebuffer'),oversized);
});
