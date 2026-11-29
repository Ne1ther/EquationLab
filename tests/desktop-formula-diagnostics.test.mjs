import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import JSZip from 'jszip';
import {createDocx,inspectDocx} from '../src/document.mjs';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {formulaIssue,formulaRPCError} from '../src/formula-diagnostics.mjs';
import {inspectOle,wrapNative} from '../src/native.mjs';

test('An unknown MTEF extension is copyable through the inspection RPC but edit requests preserve the source',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'equationlab-readonly-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const baseline=await createDocx([{latex:'z_0'}]),{objects:[original]}=await inspectDocx(baseline);
 const {native,parsed}=inspectOle(original.ole);
 const offset=28+parsed.records.find(record=>record.type===1).children[0].start;
 const extended=Buffer.concat([native.subarray(0,offset),Buffer.from([199,3,0,102,255]),native.subarray(offset)]);
 extended.writeUInt32LE(extended.length-28,8);
 const unknownOle=wrapNative(extended,original.ole),zip=await JSZip.loadAsync(baseline);
 zip.file(original.path,unknownOle);
 const path=join(directory,'private.docx'),output=join(directory,'changed.docx'),bytes=await zip.generateAsync({type:'nodebuffer'});
 await writeFile(path,bytes);

 const read=await desktopRequest({action:'inspect',payload:{path,thumbnails:false}});
 const [item]=read.objects;
 assert.equal(item.latex,'z_{0}');
 assert.deepEqual(item.formulaIssue,{code:'native-extension',recordType:199});
 assert.match(item.formulaMessages.zh,/未知的 MathType 扩展记录（199）。.*只读.*可复制/);
 assert.match(item.formulaMessages.en,/extension record \(199\).*Editing is disabled.*copy LaTeX/);
 assert.ok(item.image?.startsWith('data:image/png;base64,'),'the document original stays visible in read-only mode');

 const common={input:path,index:0,sourceSha256:read.sourceSha256,mode:'rebuild',latex:'r_1'};
 for(const action of ['editPreview','edit']){
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('../src/desktop-rpc.mjs',import.meta.url))],{
   encoding:'utf8',input:JSON.stringify({action,payload:{...common,output}}),timeout:15000,
  });
  assert.equal(result.status,1,result.stderr);
  const reply=JSON.parse(result.stdout);
  assert.equal(reply.ok,false);
  assert.deepEqual(reply.formulaIssue,item.formulaIssue);
  assert.deepEqual(reply.formulaMessages,item.formulaMessages);
  assert.doesNotMatch(JSON.stringify(reply),/private\.docx|Preview of record/);
 }
 assert.deepEqual(await readFile(path),bytes);
 await assert.rejects(readFile(output),{code:'ENOENT'});
});

test('Only bounded technical identifiers are exposed in localized native diagnostics',()=>{
 const error=Object.assign(Error('Unsupported layout at /private/notes.docx'),{
  code:'native-layout',recordType:1,templateSelector:'untrusted text',templateVariation:Infinity,
  formulaMessages:{zh:'/private/notes.docx',en:'untrusted message'},
 });
 assert.deepEqual(formulaIssue(error),{code:'native-layout',recordType:1});
 const result=formulaRPCError(error);
 assert.match(result.formulaMessages.en,/layout settings \(record 1\).*preserved/);
 assert.match(result.formulaMessages.zh,/不能完整保留.*排版设置（记录 1）/);
 assert.doesNotMatch(JSON.stringify(result),/\/private\/|untrusted|Unsupported layout at/);
});

test('One-shot and stdio previews and typography checks never publish font-helper paths or output',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'equationlab-diagnostic-fault-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const path=join(directory,'fault.docx');
 await writeFile(path,await createDocx([{latex:'z_0'}]));
 const corruptPath=join(directory,'missing-private.docx');
 const marker='/Users/Private Person/font-cache-file',details='FAKE_CHILD_OUTPUT';
 const child=join(directory,'fake-font-helper.mjs'),inject=join(directory,'inject.mjs');
 await writeFile(child,`import {createInterface} from 'node:readline';
 for await (const line of createInterface({input:process.stdin})) {
  process.stderr.write(${JSON.stringify(details+' stderr '+marker+'\n')});
  process.stdout.write(JSON.stringify({error:${JSON.stringify(details+' stdout '+marker)}})+'\\n');
 }`);
 await writeFile(inject,`import childProcess from 'node:child_process';
 import {syncBuiltinESMExports} from 'node:module';
 const spawn=childProcess.spawn;
 childProcess.spawn=(path,args,options)=>path.endsWith('/EquationFontMetrics')
  ? spawn(process.execPath,[${JSON.stringify(child)}],options):spawn(path,args,options);
 syncBuiltinESMExports();`);
 const rpc=fileURLToPath(new URL('../src/desktop-rpc.mjs',import.meta.url));
 const requests=[
  {action:'preview',payload:{latex:'z_0'}},
  {action:'preview',payload:{latex:'z_0',favoriteThumbnail:true}},
  {action:'validate',payload:{latex:'z_0'}},
  {action:'exportGraphic',payload:{latex:'z_0',format:'png',output:join(directory,'preview.png')}},
  {action:'editPreview',payload:{input:corruptPath,index:0,mode:'rebuild',latex:'z_0'}},
  {action:'documentTypographyPreflight',payload:{input:corruptPath,options:{typography:{fullSize:16}}}},
  {action:'documentTypographyPreflight',payload:{input:path,options:{typography:{fullSize:16}}}},
 ];
 function run(processArgs,input){
  const result=spawnSync(process.execPath,['--import',inject,rpc,...processArgs],{encoding:'utf8',input,timeout:15000});
  assert.equal(result.error,undefined);
  assert.doesNotMatch(result.stdout+result.stderr,/Private Person|font-cache-file|FAKE_CHILD_OUTPUT|missing-private\.docx/);
  return result;
 }
 const once=requests.map(request=>{
  const result=run([],JSON.stringify(request));
  const reply=JSON.parse(result.stdout);assert.equal(result.status,reply.ok?0:1);return reply;
 });
 const stream=run(['--stdio-worker'],requests.map((request,index)=>JSON.stringify({id:String(index),...request})).join('\n')+'\n');
 assert.equal(stream.status,0,stream.stderr);
 const worker=stream.stdout.trim().split('\n').map(line=>JSON.parse(line)).sort((a,b)=>Number(a.id)-Number(b.id));
 function verify(replies){
  for(const reply of replies.slice(0,4)){
   assert.equal(reply.ok,false);assert.equal(reply.formulaIssue.code,'native-preview');
   assert.equal(reply.previewFailure,true);assert.match(reply.formulaMessages.zh,/无法生成公式预览/);
   assert.match(reply.formulaMessages.en,/preview could not be generated/);
  }
  assert.equal(replies[4].formulaIssue.code,'native-edit-check');
  assert.equal(replies[5].formulaIssue.code,'document-typography-preflight');
  assert.match(replies[5].formulaMessages.zh,/无法完成样式预检/);
  assert.match(replies[5].formulaMessages.en,/Could not complete the typography check/);
  const [target]=replies[6].data.targets;
  assert.equal(target.status,'skipped');assert.equal(target.reason,target.reasonMessages.en);
  assert.match(target.reasonMessages.zh,/无法生成公式预览/);assert.match(target.reasonMessages.en,/preview could not be generated/);
 }
 verify(once);verify(worker);
 await assert.rejects(readFile(join(directory,'preview.png')),{code:'ENOENT'});
});
