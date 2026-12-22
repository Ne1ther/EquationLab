import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import CFB from 'cfb';
import JSZip from 'jszip';
import {createDocx,editDocxBatch,inspectDocx} from '../src/document.mjs';
import {applyTypography,preflightTypography,readTypographyPreset} from '../src/document-typography.mjs';
import {nativeRendererStats,renderNative} from '../src/font-renderer.mjs';
import {makeNewOle} from '../src/new-formula.mjs';

test('reading a DOCX and inspecting its presets does not load MathJax',()=>{
 const source='' +
  'import {createRequire} from "node:module";' +
  'import {createDocx,inspectDocx} from "./src/document.mjs";' +
  'import {readTypographyPreset} from "./src/document-typography.mjs";' +
  'const bytes=await createDocx([]);await inspectDocx(bytes);await readTypographyPreset(bytes);' +
  'process.stdout.write(String(Object.keys(createRequire(import.meta.url).cache).filter(name=>name.includes("mathjax-full")).length));';
 const count=execFileSync(process.execPath,['--input-type=module','-e',source],{cwd:new URL('../',import.meta.url),encoding:'utf8'});
 assert.equal(count.trim(),'0');
});

function renderCount(){
 const {renderHits,renderMisses}=nativeRendererStats();
 return renderHits+renderMisses;
}

test('creation and batch editing render each OLE and box mode once, with independent parts',async()=>{
 const ole=makeNewOle('x_i'),rows=Array.from({length:8},(_,i)=>({ole:Buffer.from(ole),compactInline:i%2===0}));
 const start=renderCount();
 const bytes=await createDocx(rows,{fragment:true});
 assert.equal(renderCount()-start,2);
 const before=await inspectDocx(bytes);
 const edits=before.objects.map(({index,nativeSha256})=>({index,expectedNativeSha256:nativeSha256,latex:'y_j',compactInline:rows[index].compactInline}));
 const result=await editDocxBatch(bytes,edits);
 assert.equal(renderCount()-start,4);
 for(const input of [bytes,result.bytes]){
  const zip=await JSZip.loadAsync(input,{checkCRC32:true});
  const {objects}=await inspectDocx(input);
  assert.equal(new Set(objects.map(o=>o.path)).size,rows.length);
  assert.equal(new Set(objects.map(o=>o.imagePath)).size,rows.length);
  const previews=await Promise.all([true,false].map(compactInline=>renderNative(objects[0].ole,{compactInline})));
  assert.notDeepEqual(previews[0].png,previews[1].png);
  for(const object of objects){
   assert.deepEqual(await zip.file(object.imagePath).async('nodebuffer'),previews[object.index%2].png);
   if(input===result.bytes)assert.equal(result.results[object.index].afterNativeSha256,object.nativeSha256);
  }
 }
});

test('inspection decodes equal OLE bytes once without aliasing metadata or mutable streams',async t=>{
 const bytes=await createDocx(Array.from({length:6},()=>({latex:'x^2'})));
 const read=t.mock.method(CFB,'read');
 const {objects}=await inspectDocx(bytes);
 assert.equal(read.mock.callCount(),1);
 const [a,b]=objects;
 a.characters[0].char='!';
 a.typography.styles[0].font='corrupt';
 a.ole.fill(0);
 assert.equal(b.characters[0].char,'x');
 assert.notEqual(b.typography.styles[0].font,'corrupt');
 assert.ok(b.ole.some(Boolean));
});

test('adding document settings and replacing equations share a single valid relationships part',async()=>{
 const zip=await JSZip.loadAsync(await createDocx([{latex:'x'},{latex:'x'}]));
 const name='word/_rels/document.xml.rels',rels=await zip.file(name).async('string');
 zip.file(name,rels.replace(/<Relationship Id="rSettings"[^>]*\/>/,''));
 zip.remove('word/settings.xml');
 const input=await zip.generateAsync({type:'nodebuffer',compression:'STORE'});
 const preset={name:'Plan',typography:{fullSize:16}};
 const plan=await preflightTypography(input,{preset});
 assert.equal(plan.summary.ready,2);
 const {buffer}=await applyTypography(input,plan);
 const output=await JSZip.loadAsync(buffer,{checkCRC32:true});
 const updated=await output.file(name).async('string');
 const ids=Array.from(updated.matchAll(/\bId="([^"]+)"/g),m=>m[1]);
 assert.equal(new Set(ids).size,ids.length);
 assert.equal((await readTypographyPreset(buffer)).name,preset.name);
 const {objects}=await inspectDocx(buffer);
 for(const object of objects){
  assert.equal(object.typography.sizes[0].value,'16');
  assert.ok(output.file(object.imagePath));
 }
});
