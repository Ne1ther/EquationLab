import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {baseCompatibilityDocument} from './helpers/document-compat-corpus.mjs';
import {createDocx,inspectDocx} from '../src/document.mjs';

test('document tools RPC preflights and writes exclusive copies, preserving the input and reference identity',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'el-tools-rpc-'));
 try{
  const input=join(directory,'input.docx'),original=await baseCompatibilityDocument();await writeFile(input,original);
  const audit=await desktopRequest({action:'documentAudit',payload:{input}});assert.equal(audit.summary.equations,3);
  const targets=await desktopRequest({action:'documentReferenceTargets',payload:{input,query:'1.1'}});assert.equal(targets.length,1);
  const types=await desktopRequest({action:'documentTypographyPreflight',payload:{input,options:{indices:[1],typography:{fullSize:16}}}});
  const styled=join(directory,'styled.docx');assert.equal((await desktopRequest({action:'documentTypographyApply',payload:{input,plan:types,output:styled}})).path,styled);
  const numbers=await desktopRequest({action:'documentNumberingPreflight',payload:{input,options:{scope:'all',numberFormat:'[#C1.#E1]'}}});
  const numbered=join(directory,'numbered.docx');const result=await desktopRequest({action:'documentNumberingApply',payload:{input,plan:numbers,output:numbered}});
  assert.equal(result.requiresWordFieldUpdate,true);
  const before=await inspectDocx(original),after=await inspectDocx(await readFile(numbered));assert.deepEqual(after.objects.map(o=>o.nativeSha256),before.objects.map(o=>o.nativeSha256));
  assert.deepEqual(await readFile(input),original);
  await assert.rejects(desktopRequest({action:'documentTypographyApply',payload:{input,plan:types,output:styled}}),/exist/i);
  const selected=await desktopRequest({action:'inspect',payload:{path:input,thumbnails:false,onlyIndices:[2]}});assert.deepEqual(selected.objects.map(o=>o.index),[2]);
 }finally{await rm(directory,{recursive:true,force:true});}
});

test('document tools reject a retired, mismatched or still-partial Word snapshot before examining content',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'el-tools-binding-')),input=join(directory,'input.docx'),fetchBefore=globalThis.fetch,ticket='a'.repeat(64);
 try{
  await writeFile(input,await baseCompatibilityDocument());
  const session={ticket,path:input,native:'not-used-for-readonly-audit',session:'1',document:{path:input,identity:'doc-a',snapshot:7}};
  globalThis.fetch=async()=>({ok:true,json:async()=>session});
  const payload={input,ticket,documentIdentity:'doc-a',documentSnapshot:7};
  assert.equal((await desktopRequest({action:'documentAudit',payload})).summary.equations,3);
  await assert.rejects(desktopRequest({action:'documentAudit',payload:{...payload,documentIdentity:'doc-b'}}),/快照/);
  session.document.scope='insertion';await assert.rejects(desktopRequest({action:'documentAudit',payload}),/快照/);
 }finally{globalThis.fetch=fetchBefore;await rm(directory,{recursive:true,force:true});}
});

test('desktop copy arrangement gives an unnumbered export the shared sequence and future format',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'el-shared-arrange-'));
 try{
  const input=join(directory,'plain.docx'),output=join(directory,'numbered.docx'),original=await createDocx([{latex:'x'},{latex:'y'}],{fragment:true,numberingFamily:'mathtype'});
  await writeFile(input,original);
  await desktopRequest({action:'arrange',payload:{input,output,layout:{mode:'numbered-right',numberFormat:'(#C1.#E1)',chapter:3,section:2}}});
  const before=await inspectDocx(original),after=await inspectDocx(await readFile(output));
  assert.deepEqual(after.objects.map(o=>o.layout.numberText),['(3.1)','(3.2)']);
  assert.deepEqual(after.objects.map(o=>o.layout.numberingFamily),['mathtype','mathtype']);
  assert.deepEqual(after.objects.map(o=>o.nativeSha256),before.objects.map(o=>o.nativeSha256));
  assert.equal(after.numberFormat,'(#C1.#E1)');assert.match(await after.zip.file('docProps/custom.xml').async('string'),/>\(#C1\.#E1\)<\/vt:lpwstr>/);
  assert.doesNotMatch(await after.zip.file('word/document.xml').async('string'),/SEQ (?:EquationLab|ELChapter|ELSection)\b/);
  assert.deepEqual(await readFile(input),original);
 }finally{await rm(directory,{recursive:true,force:true});}
});

test('DOCX OMML counts reach CLI and desktop projections, and oversized files fail before ZIP parsing',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'el-count-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const input=join(dir,'source.docx');
 const {zip}=await inspectDocx(await createDocx([{latex:'x'}]));
 const xml=await zip.file('word/document.xml').async('string');
 zip.file('word/document.xml',xml.replace('<w:body>','<w:body><m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:oMath/><m:oMath/></m:oMathPara>'));
 await writeFile(input,await zip.generateAsync({type:'nodebuffer'}));
 const {execute}=await import('../src/headless-cli.mjs');
 for(const report of [
  await desktopRequest({action:'inspect',payload:{path:input,thumbnails:false}}),
  await desktopRequest({action:'documentAudit',payload:{input}}),
  await execute('inspect',{input,summary:true}),await execute('audit',{input}),
 ])assert.equal(report.ommlCount,2);
 const {truncate}=await import('node:fs/promises');
 await truncate(input,128*1024*1024+1);
 for(const action of ['inspect','documentAudit']){
  await assert.rejects(desktopRequest({action,payload:{input,path:input}}),/128 MiB/);
 }
 const {readBoundedPart}=await import('../src/document-audit.mjs');
 await assert.rejects(readBoundedPart(zip.file('word/document.xml'),'string',{remaining:4}),{code:'DOCX_PART_LIMIT'});
});
