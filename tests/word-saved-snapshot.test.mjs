import test from 'node:test';import assert from 'node:assert/strict';import {readFile,writeFile,stat,access} from 'node:fs/promises';import JSZip from 'jszip';
import {checkedWordSnapshotZip} from '../src/word-snapshot.mjs';import {inspectDocx,createDocx,flatOpc,hash,compactInlineForEdit} from '../src/document.mjs';import {inspectOle} from '../src/native.mjs';import {nativeSessionOperation} from '../src/word-native-session.mjs';
import {desktopRequest,documentSnapshotCacheStats} from '../src/desktop-rpc.mjs';
import {nativePdf} from '../src/font-renderer.mjs';
const source=await readFile(new URL('../docs/examples/equation-lab-30-formulas.docx',import.meta.url)),original=await inspectDocx(source),zip=await JSZip.loadAsync(source),compact=new JSZip();
for(const [name,entry]of Object.entries(zip.files))if(/\.(xml|rels|bin)$/i.test(name))compact.file(name,await entry.async('nodebuffer'),{createFolders:false});
const bytes=await compact.generateAsync({type:'nodebuffer',compression:'DEFLATE'}),encoded=bytes.toString('base64');
let session=98001000n;const body=index=>({session:String(session++),native:inspectOle(original.objects[index].ole).native.toString('base64'),document:{ooxml:encoded,encoding:'docx-base64',index,count:30,name:'Saved thesis.docx',identity:'qa:1',snapshot:1}});
test('Compact saved Word snapshots preserve all native objects and exact owner/index binding',async()=>{
 const data=await checkedWordSnapshotZip(encoded),doc=await inspectDocx(data);assert.deepEqual(doc.objects.map(o=>o.nativeSha256),original.objects.map(o=>o.nativeSha256));assert.ok(data.length<source.length);
 const opened=await nativeSessionOperation('native-open',body(25));try{const read=await nativeSessionOperation('native-read',{ticket:opened.ticket});assert.equal(read.document.index,25);const staged=await inspectDocx(await readFile(read.document.path));assert.equal(staged.objects[25].nativeSha256,original.objects[25].nativeSha256);}finally{await nativeSessionOperation('native-cancel',{ticket:opened.ticket});await nativeSessionOperation('native-poll',{ticket:opened.ticket});}
});
test('A saved Word directory supplies searchable numbers and its active equation before full editor details',async()=>{
 const fetch=globalThis.fetch;
 globalThis.fetch=async(url,options)=>({ok:true,json:()=>nativeSessionOperation(new URL(url).pathname,JSON.parse(options.body))});
 let ticket;
 try{
  ({ticket}=await nativeSessionOperation('native-open',body(25)));
  const initial=await desktopRequest({action:'wordSessionRead',payload:{ticket}});
  assert.equal(initial.savedCatalogue,true);
  assert.equal(initial.documentLoading,true);
  assert.equal(initial.activeIndex,25);
  assert.ok(initial.objects[25].typography);
  assert.equal(initial.objects[0].editorDetailsLoaded,false);
  const directory=await inspectDocx(bytes,{wordDirectoryActiveIndex:25});
  assert.deepEqual(initial.objects.map(o=>o.layout),directory.objects.map(o=>o.layout));
  assert.deepEqual(initial.objects.map(row=>[row.nativeSha256,row.layout.numberText]),original.objects.map(row=>[row.nativeSha256,row.layout.numberText]));
  const full=await desktopRequest({action:'wordSessionDocument',payload:{ticket}});
  assert.equal(full.state,'available');
  assert.equal(full.document.documentLoading,undefined);
  assert.equal(full.document.documentSnapshot,initial.documentSnapshot);
  await nativeSessionOperation('native-cancel',{ticket});
  await nativeSessionOperation('native-poll',{ticket});
  ({ticket}=await nativeSessionOperation('native-open',body(18)));
  const warm=await desktopRequest({action:'wordSessionRead',payload:{ticket}});
  assert.equal(warm.savedCatalogue,undefined);
  assert.equal(warm.activeIndex,18);
 }finally{
  globalThis.fetch=fetch;
  if(ticket){await nativeSessionOperation('native-cancel',{ticket}).catch(()=>{});await nativeSessionOperation('native-poll',{ticket}).catch(()=>{});}
 }
});
test('A changed live count or wrong selected native value cannot use a saved document snapshot',async()=>{
 const count=body(0);count.document.count=29;await assert.rejects(nativeSessionOperation('native-open',count),/equation count/);
 const selected=body(0);selected.native=inspectOle(original.objects[1].ole).native.toString('base64');await assert.rejects(nativeSessionOperation('native-open',selected),/activated equation/);
});
test('Saved snapshots reject noncanonical base64, invalid CRCs and lying inflate sizes',async()=>{
 await assert.rejects(checkedWordSnapshotZip(encoded+'!'),/Invalid saved Word snapshot/);
 const badCrc=Buffer.from(bytes),central=badCrc.indexOf(Buffer.from('504b0102','hex'));badCrc[central+16]^=1;await assert.rejects(checkedWordSnapshotZip(badCrc.toString('base64')),/checksum mismatch/);
 const bomb=Buffer.from(bytes);bomb.writeUInt32LE(1,central+24);bomb.writeUInt32LE(1,bomb.readUInt32LE(central+42)+22);await assert.rejects(checkedWordSnapshotZip(bomb.toString('base64')),/oversized saved Word snapshot part/);
});
test('Saved snapshots reject path traversal and unrelated media entries',async()=>{
 for(const name of ['../outside.xml','word/media/image.png']){const bad=new JSZip();bad.file(name,'x',{createFolders:false});const b=await bad.generateAsync({type:'nodebuffer'});await assert.rejects(checkedWordSnapshotZip(b.toString('base64')),/Invalid saved Word snapshot part/);}
});

test('private STORE packages are independent of ZIP dates and host compression',async()=>{
 const stored=await checkedWordSnapshotZip(encoded);
 const other=await JSZip.loadAsync(bytes);
 for(const part of Object.values(other.files))part.date=new Date(Date.UTC(2025,10,20));
 const rebuilt=await checkedWordSnapshotZip(await other.generateAsync({type:'base64',compression:'STORE'}));
 assert.deepEqual(rebuilt,stored);
 const checked=await JSZip.loadAsync(stored);
 for(const part of Object.values(checked.files))assert.equal(part.date.toISOString(),'1980-01-01T00:00:00.000Z');
});

function localService(t){
 t.mock.method(globalThis,'fetch',async(url,options)=>({ok:true,json:()=>nativeSessionOperation(new URL(url).pathname,JSON.parse(options.body))}));
 return (action,payload)=>desktopRequest({action,payload});
}
async function close(ticket){
 await nativeSessionOperation('native-cancel',{ticket}).catch(()=>{});
 await nativeSessionOperation('native-poll',{ticket}).catch(()=>{});
}

test('Saved cursor insertion keeps header and footnote equations outside the body count',async t=>{
 const call=localService(t),archive=await JSZip.loadAsync(bytes);
 const namespaces='xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
 const equation='<w:p><w:r><w:object><o:OLEObject ProgID="Equation.DSMT4" r:id="rEquation"/></w:object></w:r></w:p>';
 const main=await archive.file('word/document.xml').async('string');
 archive.file('word/document.xml',main.replace(/<w:sectPr[^>]*>/,'<w:p><w:r><w:footnoteReference w:id="1"/></w:r></w:p>$&<w:headerReference w:type="default" r:id="rHeader"/>'),{createFolders:false});
 let relationships=await archive.file('word/_rels/document.xml.rels').async('string');
 let types=await archive.file('[Content_Types].xml').async('string');
 for(const [part,kind,id,xml] of [['header1','header','rHeader',`<w:hdr ${namespaces}>${equation}</w:hdr>`],['footnotes','footnotes','rFootnotes',`<w:footnotes ${namespaces}><w:footnote w:id="1">${equation}</w:footnote></w:footnotes>`]]){
  relationships=relationships.replace('</Relationships>',`<Relationship Id="${id}" Target="${part}.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}"/></Relationships>`);
  types=types.replace('</Types>',`<Override PartName="/word/${part}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml"/></Types>`);
  archive.file(`word/${part}.xml`,xml,{createFolders:false});
  archive.file(`word/_rels/${part}.xml.rels`,`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rEquation" Target="embeddings/${part}.bin" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject"/></Relationships>`,{createFolders:false});
  archive.file(`word/embeddings/${part}.bin`,original.objects[0].ole,{createFolders:false});
 }
 archive.file('word/_rels/document.xml.rels',relationships,{createFolders:false});
 archive.file('[Content_Types].xml',types,{createFolders:false});
 const input=body(0),document={...input.document,index:-1,ooxml:await archive.generateAsync({type:'base64',compression:'DEFLATE'})};
 const {ticket}=await nativeSessionOperation('native-insert-open',{session:input.session,acknowledgement:true,document,layout:{mode:'inline'}});
 t.after(()=>close(ticket));
 const read=await call('wordSessionRead',{ticket});
 assert.equal(read.documentContext.count,30);assert.equal(read.objects.length,30);
 assert.equal(read.documentToolObjects.length,32);assert.equal(read.activeIndex,null);
});

test('Saved cursor insertion tolerates InlineShapes drift without loosening edit or anchor checks',async t=>{
 const call=localService(t),archive=await JSZip.loadAsync(bytes);
 const main=await archive.file('word/document.xml').async('string');
 // The text box is in the main XML part but outside Word's body InlineShapes.
 const box=`<w:p><w:r><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:object><o:OLEObject ProgID="Equation.DSMT4" r:id="${original.objects[0].element.getAttribute('r:id')}"/></w:object></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`;
 archive.file('word/document.xml',main.replace('<w:sectPr',box+'<w:sectPr'),{createFolders:false});
 const input=body(0);
 input.document.ooxml=await archive.generateAsync({type:'base64',compression:'DEFLATE'});
 const open=(patch,id=String(session++))=>nativeSessionOperation('native-insert-open',{session:id,acknowledgement:true,document:{...input.document,index:-1,...patch},layout:{mode:'inline'}});
 const insertionAfter={index:0,nativeSha256:original.objects[0].nativeSha256};
 await assert.rejects(nativeSessionOperation('native-open',input),/equation count/);
 await assert.rejects(open({insertionAfter}),/equation count/);
 await assert.rejects(open({insertionAfter:{...insertionAfter,nativeSha256:original.objects[1].nativeSha256}}),/anchor/);
 await assert.rejects(open({insertionAfter:null}),/anchor/);
 await assert.rejects(open({ooxml:input.document.ooxml+'!'}),/Invalid saved Word snapshot/);
 const id=String(session++),{ticket}=await open({},id);
 t.after(()=>close(ticket));
 const read=await call('wordSessionRead',{ticket});
 assert.equal(read.insertion,true);assert.equal(read.activeIndex,null);
 assert.equal(read.documentContext.count,31);assert.equal(read.objects.length,31);
 const latex='a+b',preview=await call('validate',{latex,previewOnly:true});
 await call('wordSessionInsert',{ticket,input:read.activePath,layout:read.insertionLayout,latex});
 const result=await nativeSessionOperation('native-poll',{ticket});
 assert.equal(result.state,'complete');assert.equal(hash(Buffer.from(result.native,'base64')),preview.nativeSha256);
 assert.equal((await inspectDocx(Buffer.from(result.docx,'base64'))).objects.length,1);
 assert.equal((await nativeSessionOperation('native-ack',{ticket,session:id,ok:true})).state,'committed');
 const other=await open({count:32});
 t.after(()=>close(other.ticket));
 assert.equal(other.documentContext.count,31);
});

test('A cursor snapshot upgrade still requires the original live count and a complete directory',async t=>{
 const input=body(0),document={...input.document,index:-1};
 const cursor={...document,scope:'insertion',encoding:undefined,ooxml:await flatOpc(await createDocx([]))};
 const {ticket}=await nativeSessionOperation('native-insert-open',{session:input.session,acknowledgement:true,document:cursor,layout:{mode:'inline'}});
 t.after(()=>close(ticket));
 const enrich=count=>nativeSessionOperation('native-enrich',{ticket,session:input.session,initialSnapshot:cursor.snapshot,document:{...document,snapshot:2,count}});
 await assert.rejects(enrich(29),/changed while loading/);
 assert.deepEqual(await enrich(30),{ok:true});
});

test('directory limits references to the main story while the full snapshot keeps header and damaged rows',async t=>{
 const call=localService(t),input=body(0),archive=await JSZip.loadAsync(bytes);
 const bookmark=original.objects[0].layout.bookmarkName;
 assert.ok(bookmark);
 archive.file(original.objects[2].path,'broken OLE',{createFolders:false});
 archive.file('word/header7.xml',`<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:p><w:fldSimple w:instr=" REF ${bookmark} "/><w:r><w:object><o:OLEObject ProgID="Equation.DSMT4" r:id="rEquation"/></w:object></w:r></w:p></w:hdr>`,{createFolders:false});
 archive.file('word/_rels/header7.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rEquation" Target="embeddings/header.bin" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject"/></Relationships>',{createFolders:false});
 archive.file('word/embeddings/header.bin',original.objects[0].ole,{createFolders:false});
 input.document.ooxml=await archive.generateAsync({type:'base64',compression:'DEFLATE'});
 const {ticket}=await nativeSessionOperation('native-open',input);
 t.after(()=>close(ticket));
 const first=await call('wordSessionRead',{ticket});
 const {document:full}=await call('wordSessionDocument',{ticket});
 assert.equal(first.objects.length,30);
 assert.equal(full.objects.length,30);
 assert.equal(full.documentToolObjects.length,31);
 assert.equal(full.documentToolObjects[30].nativeSha256,original.objects[0].nativeSha256);
 assert.equal(full.objects[0].layout.referenceCount,first.objects[0].layout.referenceCount+1);
 assert.ok(first.objects[2].error);
 assert.equal(full.objects[2].error,first.objects[2].error);
 assert.equal(full.objects[2].nativeSha256,null);
 const target={index:30,expectedNativeSha256:first.objects[0].nativeSha256,documentIdentity:first.documentIdentity};
 await assert.rejects(call('wordSessionSave',{ticket,input:first.activePath,mode:'characters',replacements:{},target}),/保存目标已变化/);
 await assert.rejects(nativeSessionOperation('native-complete',{ticket,target,native:input.native,pdf:Buffer.from('%PDF-1.4\n').toString('base64'),width:1,height:1}),/does not match/);
});

test('a cold saved directory, idle verification and early target save use one full inspection with the exact retained box',async t=>{
 const call=localService(t);
 const document=await createDocx(Array.from({length:21},(_,i)=>({latex:i===1?'y_i':'x_i',layout:{mode:i===1?'inline':'display'},compactInline:i===1})),{fragment:true});
 const {zip,objects}=await inspectDocx(document,{wordPreviewLimits:true});
 const pack=new JSZip();
 for(const [name,part] of Object.entries(zip.files)){
  if(!part.dir&&/\.(xml|rels|bin)$/i.test(name))pack.file(name,await part.async('nodebuffer'),{createFolders:false});
 }
 const request=body(0);
 request.native=inspectOle(objects[0].ole).native.toString('base64');
 request.document={...request.document,count:21,ooxml:await pack.generateAsync({type:'base64',compression:'DEFLATE'})};
 const object=objects[1];
 assert.equal(await compactInlineForEdit(object),true);
 assert.notEqual(object.wordPreview.retainedPosition,undefined);
 const expected=await nativePdf(object.ole,{forWord:true,wordLayout:object.wordPreview,compactInline:true});
 const stagedSize=(await checkedWordSnapshotZip(request.document.ooxml)).length;
 const originalLoad=JSZip.loadAsync;
 let opens=0;
 t.mock.method(JSZip,'loadAsync',function(data,...args){
  if(data.length===stagedSize)opens++;
  return originalLoad.call(this,data,...args);
 });
 const {ticket}=await nativeSessionOperation('native-open',request);
 t.after(()=>close(ticket));
 const first=await call('wordSessionRead',{ticket});
 assert.equal(first.savedCatalogue,true);
 assert.equal(first.objects.length,21);
 assert.equal(opens,1);
 const before=documentSnapshotCacheStats();
 assert.deepEqual(await call('wordSessionRead',{ticket,verifyOnly:true}),{verified:true,wordTicket:ticket});
 assert.deepEqual(documentSnapshotCacheStats(),before);
 await assert.rejects(call('wordSessionRead',{ticket,verifyOnly:true,documentSnapshot:999}),/快照/);
 const target={index:1,expectedNativeSha256:object.nativeSha256,documentIdentity:first.documentIdentity};
 await call('wordSessionSave',{ticket,input:first.activePath,mode:'characters',replacements:{},target});
 const result=await nativeSessionOperation('native-poll',{ticket});
 assert.equal(opens,1);
 assert.deepEqual(result.target,target);
 assert.equal(result.width,expected.width);
 assert.equal(result.height,expected.height);
 assert.equal(hash(Buffer.from(result.native,'base64')),object.nativeSha256);
 await assert.rejects(call('wordSessionRead',{ticket,verifyOnly:true}),/expired/);
});

test('first cross-row editor preview reuses the verified directory without reopening its ZIP',async t=>{
 const call=localService(t),input=body(25),archive=await JSZip.loadAsync(bytes);
 archive.file('word/change.xml','<change reason="preview"/>',{createFolders:false});
 input.document.ooxml=await archive.generateAsync({type:'base64',compression:'DEFLATE'});
 const {ticket}=await nativeSessionOperation('native-open',input);
 t.after(()=>close(ticket));
 const first=await call('wordSessionRead',{ticket});
 assert.equal(first.savedCatalogue,true);
 const {document}=await call('wordSessionDocument',{ticket});
 const {path,documentIdentity,documentSnapshot}=document,index=1,object=document.objects[index];
 await call('wordSessionObject',{ticket,index,documentIdentity,documentSnapshot,nativeSha256:object.nativeSha256});
 const before=documentSnapshotCacheStats(),load=t.mock.method(JSZip,'loadAsync');
 const preview=()=>call('editPreview',{previewOnly:true,input:path,index,mode:'characters',replacements:{}});
 assert.equal((await preview()).nativeSha256,object.nativeSha256);
 assert.equal(load.mock.callCount(),0);
 assert.equal(documentSnapshotCacheStats().misses,before.misses);
 await writeFile(path,'changed');
 await assert.rejects(preview(),/已变化/);
});

test('staging verifies the projection separately and rejects a changed DOCX even on direct completion',async t=>{
 const call=localService(t),input=body(0),archive=await JSZip.loadAsync(bytes);
 archive.file('word/change.xml','<change/>',{createFolders:false});
 input.document.ooxml=await archive.generateAsync({type:'base64',compression:'DEFLATE'});
 const {ticket}=await nativeSessionOperation('native-open',input);
 const {document}=await nativeSessionOperation('native-read',{ticket});
 const projection=document.path+'.snapshot';
 try{
  assert.equal((await stat(projection)).mode&0o777,0o600);
  await writeFile(projection,'altered');
  await assert.rejects(call('wordSessionRead',{ticket}),/projection changed/);
  await writeFile(document.path,'changed');
  await assert.rejects(call('wordSessionRead',{ticket,verifyOnly:true}),/changed/);
  const target={index:1,expectedNativeSha256:original.objects[1].nativeSha256,documentIdentity:document.identity};
  await assert.rejects(nativeSessionOperation('native-complete',{ticket,target,native:input.native,pdf:Buffer.from('%PDF-1.4\n').toString('base64'),width:1,height:1}),/equation changed/);
  assert.equal((await nativeSessionOperation('native-poll',{ticket})).state,'editing');
 }finally{await close(ticket);}
 await assert.rejects(access(projection),{code:'ENOENT'});
});
