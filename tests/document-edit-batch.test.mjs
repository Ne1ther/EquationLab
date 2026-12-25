import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import JSZip from 'jszip';
import {arrangeDocx,createDocx,editDocx,editDocxBatch,hash,inspectDocx,replaceDocxEquation} from '../src/document.mjs';
import {auditDocx} from '../src/document-audit.mjs';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {applyTypography,preflightTypography} from '../src/document-typography.mjs';
import {inspectOle,wrapNative} from '../src/native.mjs';

const source=await createDocx([
  {latex:'x^3',layout:{mode:'numbered-right',chapter:2,numberFormat:'(#C1-#E1)'}},
  {latex:'y+2',layout:{mode:'numbered-left',chapter:2,numberFormat:'(#C1-#E1)'}},
  {latex:'z^5'}
],{fragment:true,references:[{target:0},{target:1}]});
const {objects}=await inspectDocx(source);
const digit=objects[0].characters.find(item=>item.char==='3');
const edit=(index,patch)=>({index,expectedNativeSha256:objects[index].nativeSha256,...patch});

test('batch and file RPCs keep inline geometry and apply per-row overrides only to inline edits',async t=>{
 const root=await mkdtemp(join(tmpdir(),'el-inline-batch-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const original=await createDocx(['inline','inline','display','numbered-left','numbered-right','inline'].map((mode,i)=>({
  latex:'x_i',layout:{mode},compactInline:i!==1
 })),{fragment:true,numberingFamily:'mathtype'});
 const input=join(root,'input.docx'),output=join(root,'out.docx');
 await writeFile(input,original);
 const before=(await inspectDocx(original)).objects;
 const edits=before.slice(0,-1).map(o=>({index:o.index,expectedNativeSha256:o.nativeSha256,latex:'x_j'}));
 async function heights(bytes){
  const rows=(await inspectDocx(bytes,{wordPreviewLimits:true})).objects;
  assert.deepEqual(rows.at(-1).ole,before.at(-1).ole);
  assert.equal(rows.at(-1).nativeSha256,before.at(-1).nativeSha256);
  return rows.slice(0,-1).map(o=>o.wordPreview.oldFrame.height);
 }
 assert.deepEqual(await heights((await editDocxBatch(original,edits)).bytes),[11,18,18,18,18]);
 const payload={input,output,sourceSha256:hash(original),compactInline:true};
 const {results}=await desktopRequest({action:'saveBatch',payload:{...payload,edits:edits.map(e=>e.index===0?{...e,compactInline:false}:e)}});
 assert.equal(results.length,edits.length);
 assert.deepEqual(await heights(await readFile(output)),[18,11,18,18,18]);
 for(const action of ['save','edit']){
  await desktopRequest({action,payload:{...payload,index:1,mode:'rebuild',latex:'x_j'}});
  assert.equal((await heights(await readFile(output)))[1],11);
 }
 await assert.rejects(desktopRequest({action:'saveBatch',payload:{...payload,edits,compactInline:1}}),/compactInline/);
 await assert.rejects(editDocxBatch(original,[{...edits[1],compactInline:null}]),/compactInline/);
 assert.deepEqual(await readFile(input),original);
});

test('A document batch replaces separate formula regions and preserves the existing numbers, references and untouched Native',async()=>{
  const {bytes,results}=await editDocxBatch(source,[
    edit(1,{latex:'y+4',ruler:[{type:0,position:128}]}),
    edit(0,{replacements:{[digit.offset]:'4'}})
  ]);
  const target=(await inspectDocx(bytes)).objects;
  assert.deepEqual(target.map(row=>row.latex),['x^{4}','y+4','z^{5}']);
  assert.deepEqual(target[1].ruler,[{type:0,position:128}]);
  assert.deepEqual(target.map(row=>row.layout),objects.map(row=>row.layout));
  assert.equal(target[2].nativeSha256,objects[2].nativeSha256);
  assert.equal(new Set(target.map(row=>row.path)).size,3);
  for(const row of results)assert.equal(row.afterNativeSha256,target[row.index].nativeSha256);
  const references=async bytes=>(await auditDocx(bytes)).references.map(row=>[row.bookmark,row.state,row.cachedText]);
  assert.deepEqual(await references(bytes),await references(source));
});

test('Stale, duplicate and ambiguous edits are rejected; a verified no-op preserves the exact package',async()=>{
  await assert.rejects(editDocxBatch(source,[edit(0,{latex:'a'}),{...edit(1,{latex:'b'}),expectedNativeSha256:'0'.repeat(64)}]),/expected Native hash/);
  await assert.rejects(editDocxBatch(source,[edit(0,{latex:'a'}),edit(0,{latex:'b'})]),/distinct/);
  await assert.rejects(editDocxBatch(source,[edit(0,{latex:'a',replacements:{[digit.offset]:'4'}})]),/either/);
  assert.deepEqual((await editDocxBatch(source,[edit(0,{latex:objects[0].latex})])).bytes,source);
});

test('Editing a subset still validates compressed data of the other embedded equations',async()=>{
  const damaged=Buffer.from(source);
  const name=Buffer.from(objects[2].path);
  const central=damaged.lastIndexOf(name)-46;
  assert.equal(damaged.readUInt32LE(central),0x02014b50);
  // Overstate the uncompressed length in this ZIP central-directory entry.
  const size=central+24;
  damaged.writeUInt32LE(damaged.readUInt32LE(size)+1,size);
  await assert.rejects(editDocxBatch(damaged,[edit(0,{latex:'a'})]));
});

test('The public batch CLI produces only a new copy and never publishes a failed batch',async()=>{
  const root=await mkdtemp(join(tmpdir(),'equationlab-edit-batch-'));
  try{
    const cli=fileURLToPath(new URL('../src/cli.mjs',import.meta.url)),run=promisify(execFile);
    const input=join(root,'original.docx'),manifest=join(root,'edits.json'),output=join(root,'out.docx');
    await writeFile(input,source);
    await writeFile(manifest,JSON.stringify([edit(0,{latex:'a'}),edit(1,{latex:'\\notExistingTemplate{b}'})]));
    const apply=target=>run(process.execPath,[cli,'edit-batch',input,manifest,target]);
    await assert.rejects(apply(output));
    await assert.rejects(access(output),error=>error.code==='ENOENT');
    const edits=[edit(0,{latex:'a'})];
    await writeFile(manifest,JSON.stringify({sourceSha256:'0'.repeat(64),edits}));
    await assert.rejects(apply(output),/Source document changed since inspection/);
    await assert.rejects(access(output),error=>error.code==='ENOENT');
    await writeFile(manifest,JSON.stringify({sourceSha256:hash(source),edits}));
    await apply(output);
    const written=await readFile(output);
    await assert.rejects(apply(output),/EEXIST/);
    await assert.rejects(apply(input),/EEXIST/);
    assert.deepEqual(await readFile(output),written);
    assert.deepEqual(await readFile(input),source);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('Explicit SIZE keeps its local record on global size edits, invalid attached rulers stay protected',async t=>{
  const scratch=await mkdtemp(join(tmpdir(),'equationlab-protected-batch-'));
  t.after(()=>rm(scratch,{recursive:true,force:true}));
  const cli=fileURLToPath(new URL('../src/cli.mjs',import.meta.url)),run=promisify(execFile);
  const {zip,objects:rows}=await inspectDocx(source);
  for(const [index,record] of [[1,9],[2,7]]){
    const row=rows[index],{header,data,parsed}=inspectOle(row.ole);
    const line=parsed.records.find(node=>node.type===1);
    if(record===7)data[line.start+1]|=2;
    const position=record===7?line.start+2:line.children[0].start;
    const added=Buffer.from(record===7?[7,1,5,0,1]:[9,101,64,2]);
    const modified=Buffer.concat([data.subarray(0,position),added,data.subarray(position)]);
    header.writeUInt32LE(modified.length,8);
    zip.file(row.path,wrapNative(Buffer.concat([header,modified]),row.ole));
  }
  const bytes=await zip.generateAsync({type:'nodebuffer'}),input=join(scratch,'protected.docx');
  const inspected=(await inspectDocx(bytes)).objects;
  await writeFile(input,bytes);
  for(const [index,record,patch] of [[1,9,{latex:'w'}],[2,7,{ruler:[{position:640,type:0}]}]]){
    const manifest=join(scratch,`edit-${index}.json`),output=join(scratch,`output-${index}.docx`);
    assert.equal(inspected[index].previewIssue.recordType,record);
    await writeFile(manifest,JSON.stringify([edit(0,{latex:'w'}),{index,expectedNativeSha256:inspected[index].nativeSha256,...patch}]));
    await assert.rejects(run(process.execPath,[cli,'edit-batch',input,manifest,output]));
    await assert.rejects(access(output),error=>error.code==='ENOENT');
  }
  assert.deepEqual(await readFile(input),bytes);
  const plan=await preflightTypography(bytes,{typography:{fullSize:18}});
  assert.deepEqual(plan.targets.map(row=>row.status),['ready','ready','skipped']);
  assert.equal(plan.targets[1].preservedLocalFormatting.localSizes,1);
  assert.match(plan.targets[2].reasonMessages.zh,/记录 7/);
  const changed=(await inspectDocx((await applyTypography(bytes,plan)).buffer)).objects;
  assert.notEqual(changed[0].nativeSha256,inspected[0].nativeSha256);
  assert.notEqual(changed[1].nativeSha256,inspected[1].nativeSha256);
  const suffix=ole=>{const {data,parsed}=inspectOle(ole);return data.subarray(parsed.records.find(n=>n.type===18).end);};
  assert.deepEqual(suffix(changed[1].ole),suffix(inspected[1].ole));
  assert.equal(changed[2].nativeSha256,inspected[2].nativeSha256);
});

test('P1-4: signed and protected DOCX packages block all copy writers while keeping read-only inspect working',async()=>{
  const base=await createDocx([{latex:'x+1'}]);
  const inspectedBase=await inspectDocx(base);
  const sha=inspectedBase.objects[0].nativeSha256;
  const charOffset=inspectedBase.objects[0].characters.find(c=>c.char==='1').offset;

  for(const sigPath of ['_xmlsignatures/sig1.xml','_XMLSignatures/sig2.xml']){
    const signedZip=await JSZip.loadAsync(base);
    signedZip.file(sigPath,'<Signature/>');
    const signedBytes=await signedZip.generateAsync({type:'nodebuffer'});
    assert.equal((await inspectDocx(signedBytes)).objects.length,1,'read-only inspect remains available on signed docs');
    await assert.rejects(editDocx(signedBytes,0,{[charOffset]:'2'}),/Signed documents/);
    await assert.rejects(replaceDocxEquation(signedBytes,0,'x+2'),/Signed documents/);
    await assert.rejects(editDocxBatch(signedBytes,[{index:0,expectedNativeSha256:sha,latex:'x+2'}]),/Signed documents/);
    await assert.rejects(arrangeDocx(signedBytes,{indices:[0],layout:{mode:'display'}}),/Signed documents/);
  }

  for(const enforcement of ['1','true','on','TRUE']){
    const protZip=await JSZip.loadAsync(base);
    const settingsXml=await protZip.file('word/settings.xml').async('string');
    protZip.file('word/settings.xml',settingsXml.replace('</w:settings>',`<w:documentProtection w:edit="readOnly" w:enforcement="${enforcement}"/></w:settings>`));
    const protBytes=await protZip.generateAsync({type:'nodebuffer'});
    assert.equal((await inspectDocx(protBytes)).objects.length,1,'read-only inspect remains available on protected docs');
    await assert.rejects(editDocx(protBytes,0,{[charOffset]:'2'}),/Protected documents/);
    await assert.rejects(replaceDocxEquation(protBytes,0,'x+2'),/Protected documents/);
    await assert.rejects(editDocxBatch(protBytes,[{index:0,expectedNativeSha256:sha,latex:'x+2'}]),/Protected documents/);
    await assert.rejects(arrangeDocx(protBytes,{indices:[0],layout:{mode:'display'}}),/Protected documents/);
  }

  // Fix #8: Package root _rels/.rels digital-signature/origin relationship pointing outside _xmlsignatures/ also blocks all copy writers.
  {
    const sigOriginZip=await JSZip.loadAsync(base);
    const rootRels=await sigOriginZip.file('_rels/.rels').async('string');
    sigOriginZip.file('_rels/.rels',rootRels.replace('</Relationships>','<Relationship Id="rIdSigOrigin" Type="http://schemas.openxmlformats.org/package/2006/relationships/digital-signature/origin" Target="signatures/origin.sigs"/></Relationships>'));
    sigOriginZip.file('signatures/origin.sigs','');
    const sigOriginBytes=await sigOriginZip.generateAsync({type:'nodebuffer'});
    assert.equal((await inspectDocx(sigOriginBytes)).objects.length,1,'read-only inspect still works with non-_xmlsignatures origin');
    await assert.rejects(editDocx(sigOriginBytes,0,{[charOffset]:'2'}),/Signed documents/);
    await assert.rejects(replaceDocxEquation(sigOriginBytes,0,'x+2'),/Signed documents/);
    await assert.rejects(editDocxBatch(sigOriginBytes,[{index:0,expectedNativeSha256:sha,latex:'x+2'}]),/Signed documents/);
    await assert.rejects(arrangeDocx(sigOriginBytes,{indices:[0],layout:{mode:'display'}}),/Signed documents/);
  }
});
