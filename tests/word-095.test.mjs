import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import JSZip from 'jszip';
import {NS,arrangeDocx,createDocx,editDocx,flatOpc,hash,inspectDocx,isInlineEquationObject,replaceDocxEquation} from '../src/document.mjs';
import {auditDocx,parseDocxXml} from '../src/document-audit.mjs';
import {applyNumbering,preflightNumbering} from '../src/document-numbering-plan.mjs';
import {applyTypography,preflightTypography} from '../src/document-typography.mjs';
import {inspectOle,editCharacters,makeOle,patchRuler,wrapNative,characters} from '../src/native.mjs';
import {combineWordSnapshotParts} from '../src/word-snapshot-parts.mjs';
import {nativeSessionOperation as op} from '../src/word-native-session.mjs';
import {storedWordGeometry} from '../src/word-preview.mjs';

const main='word/document.xml',styles='word/styles.xml',rels='word/_rels/document.xml.rels';
const save=zip=>zip.generateAsync({type:'nodebuffer'});
const plain=()=>createDocx([{latex:'x'}],{fragment:true});
const mutate=async(zip,key,change)=>zip.file(key,change(await zip.file(key).async('string')));
const inspectWidths=async bytes=>(await inspectDocx(bytes,{wordPreviewLimits:true})).objects[0].wordPreview;
const inParagraph=(xml,properties,prose='')=>xml.replace(/<w:pPr>.*?<\/w:pPr>/s,'<w:pPr>'+properties+'</w:pPr>'+prose);

async function normalDocument(attrs,table=false){
 const zip=await JSZip.loadAsync(await plain());
 await mutate(zip,styles,s=>s.replace('</w:styles>','<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="正文"/><w:pPr><w:ind '+attrs+'/></w:pPr></w:style></w:styles>'));
 await mutate(zip,main,s=>{
  s=inParagraph(s,'<w:pStyle w:val="Normal"/>','<w:r><w:t>在式中</w:t></w:r>');
  return table?s.replace(/<w:p>.*?<\/w:p>/s,p=>'<w:tbl><w:tr><w:tc><w:tcPr><w:tcW w:w="1310" w:type="dxa"/></w:tcPr>'+p+'</w:tc></w:tr></w:tbl>'):s;
 });
 return save(zip);
}

test('Chinese Normal resolves a simultaneous character/twip indent and permits a wider replacement',async()=>{
 const bytes=await normalDocument('w:firstLineChars="200" w:firstLine="480"');
 const before=await inspectWidths(bytes);
 assert.equal(before.widthTwips,9026-480);
 const after=await inspectWidths(await replaceDocxEquation(bytes,0,'x+y+z+2'));
 assert.ok(after.oldFrame.width>before.oldFrame.width);
 for(const [attrs,expected] of [
  ['w:hangingChars="200" w:hanging="480"',9026],
  ['w:firstLineChars="200"',before.oldFrame.width*20],
  ['w:firstLineChars="200" w:firstLine="bad"',before.oldFrame.width*20],
  ['w:firstLineChars="200" w:firstLine="480" w:startChars="100"',before.oldFrame.width*20],
 ])assert.equal((await inspectWidths(await normalDocument(attrs))).widthTwips,expected);
});

test('Chinese Normal in a narrow table still deducts both margins and exactly one first-line indent',async()=>{
 const bytes=await normalDocument('w:firstLineChars="200" w:firstLine="480"',true);
 assert.equal((await inspectWidths(bytes)).widthTwips,1310-230-480);
 assert.equal((await inspectWidths(await replaceDocxEquation(bytes,0,'x+y+z+2'))).oldFrame.width,30);
});

test('list paragraphs require ordinary prose, automatic bookmark pairs are transparent',async()=>{
 const zip=await JSZip.loadAsync(await plain());
 const original=await zip.file(main).async('string'),list='<w:numPr><w:numId w:val="1"/></w:numPr>';
 for(const [name,text,alignment,expected] of [
  ['_GoBack','变量','left',true],['_Toc123','变量','both',true],['OLE_LINK2','变量','left',true],
  ['UserBookmark','变量','left',false],['_GoBack','','left',false],['_GoBack','变量','center',false]
 ]){
  const xml=inParagraph(original,list+'<w:jc w:val="'+alignment+'"/>','<w:bookmarkStart w:id="42" w:name="'+name+'"/><w:r><w:t>'+text+'</w:t></w:r>');
  zip.file(main,xml.replace('</w:p>','<w:bookmarkEnd w:id="42"/></w:p>'));
  assert.equal(isInlineEquationObject((await inspectDocx(await save(zip))).objects[0]),expected,name);
 }
});

test('VML dimensions normalize decimal points, customary and metric lengths, picas and screen pixels',()=>{
 for(const [length,points] of [['.75pt',.75],['1IN',72],['2.54cm',72],['25.4mm',72],['6pc',72],['96px',72]]){
  const shape=parseDocxXml('<shape style="width:'+length+';height:1pt"/>').documentElement;
  assert.ok(Math.abs(storedWordGeometry(null,shape).oldFrame.width-points)<1e-8);
 }
});

test('different Range style subsets preserve the first defaults, one styles link and inherited inline classification',async()=>{
 const zip=await JSZip.loadAsync(await plain());
 const xml=await zip.file(main).async('string'),base=await zip.file(styles).async('string');
 const pieces=[];
 for(const id of ['First','Second']){
  zip.file(main,inParagraph(xml,'<w:pStyle w:val="'+id+'"/>','<w:r><w:t>定义</w:t></w:r>'));
  zip.file(styles,base.replace('w:val="24"','w:val="'+(id==='First'?24:36)+'"').replace('</w:styles>','<w:style w:type="paragraph" w:styleId="'+id+'"><w:pPr><w:jc w:val="both"/></w:pPr></w:style></w:styles>'));
  pieces.push(await flatOpc(await save(zip)));
 }
 const result=await inspectDocx(await combineWordSnapshotParts(pieces));
 assert.deepEqual(result.objects.map(isInlineEquationObject),[true,true]);
 const merged=parseDocxXml(await result.zip.file(styles).async('string'));
 assert.equal(merged.getElementsByTagNameNS(NS.w,'docDefaults').length,1);
 assert.equal(merged.getElementsByTagNameNS(NS.w,'sz')[0].getAttributeNS(NS.w,'val'),'24');
 assert.deepEqual(Array.from(merged.getElementsByTagNameNS(NS.w,'style'),s=>s.getAttributeNS(NS.w,'styleId')),['EquationLab','First','Second']);
 const links=Array.from(parseDocxXml(await result.zip.file(rels).async('string')).getElementsByTagNameNS(NS.rels,'Relationship'));
 assert.deepEqual(links.filter(n=>n.getAttribute('Type')===NS.r+'/styles').map(n=>n.getAttribute('Id')),['rStyles']);
});

test('one local styles dependency retains its physical part and a single bound main relationship',async()=>{
 const bytes=await plain(),first=await flatOpc(bytes);
 const zip=await JSZip.loadAsync(bytes);
 await mutate(zip,main,s=>s.replace('<w:p>','<w:p r:id="rStyles">'));
 const result=await inspectDocx(await combineWordSnapshotParts([first,await flatOpc(await save(zip))]));
 const links=Array.from(parseDocxXml(await result.zip.file(rels).async('string')).getElementsByTagNameNS(NS.rels,'Relationship'));
 assert.deepEqual(links.filter(n=>n.getAttribute('Type')===NS.r+'/styles').map(n=>[n.getAttribute('Id'),n.getAttribute('Target')]),[['rStyles','../ranges/1/word/styles.xml']]);
 assert.equal(result.doc.getElementsByTagNameNS(NS.w,'p')[1].getAttributeNS(NS.r,'id'),'rStyles');
});

const format='(#C1.#S1.#E1)';
async function numbered(numberingFamily='equationlab'){
 const bytes=await createDocx([{latex:'x',layout:{mode:'numbered-right',numberFormat:format,bookmarkName:'EL_K',resetEquation:true,equation:4}}],
  {fragment:true,numberingFamily,references:[{target:0}]});
 const zip=await JSZip.loadAsync(bytes);
 await mutate(zip,main,s=>s.replace('<w:p>','<w:p w:rsidR="A1234567">')
  .replace(/<w:fldSimple w:instr="SEQ (?:EquationLab|MTEqn) \\r 0 \\h".*?<\/w:fldSimple>/s,'')
  .replaceAll('w:dirty="true"','w:dirty="false"'));
 await mutate(zip,rels,s=>s.replace('</Relationships>','<Relationship Id="rHead" Type="'+NS.r+'/header" Target="header1.xml"/></Relationships>'));
 zip.file('word/header1.xml','<w:hdr xmlns:w="'+NS.w+'"><w:p><w:fldSimple w:instr="PAGEREF el_k" w:dirty="false"/><w:fldSimple w:instr="REF EL_K" w:dirty="false" w:fldLock="1"/></w:p></w:hdr>');
 return save(zip);
}
async function checkReferences(buffer){
 const numberingScans=new Map(),after=await inspectDocx(buffer,{numberingScans});
 const fields=[...numberingScans.values()].flatMap(s=>s.fields).filter(f=>['REF','PAGEREF'].includes(f.instruction.type));
 assert.deepEqual(fields.map(f=>f.node.getAttributeNS(NS.w,'dirty')),['true','true','false']);
 return after.objects[0];
}

for(const family of ['equationlab','mathtype'])test(family+' counter-only changes respect rsid, missing equation resets, and cross-part locks',async()=>{
 const bytes=await numbered(family);
 const plan=await preflightNumbering(bytes,{scope:'all',numberFormat:format},{reuseDocument:true});
 assert.equal(plan.summary.unchanged,1);
 const {buffer,targets,report}=await applyNumbering(bytes,plan,{chapter:2,section:3});
 assert.equal(targets[0].afterNumber,'(2.3.4)');
 assert.deepEqual(report.references,{markedForUpdate:2,locked:1});
 assert.equal((await checkReferences(buffer)).layout.numberText,'(2.3.4)');
 assert.match(await (await JSZip.loadAsync(buffer)).file(main).async('string'),/w:rsidR="A1234567"/);
 const moved=await arrangeDocx(bytes,{layout:{mode:'numbered-left',numberFormat:'[#E1]'},onReferences:r=>assert.deepEqual(r,report.references)});
 assert.equal((await checkReferences(moved)).layout.numberText,'[4]');
});

test('numbering reuses a reviewed DOM once, binds its source and protects locked chapter resets',async t=>{
 const bytes=await numbered(),options={scope:'all',numberFormat:'[#E1]'};
 const calls=t.mock.method(JSZip,'loadAsync');
 const plan=await preflightNumbering(bytes,options,{reuseDocument:true});
 assert.equal(calls.mock.callCount(),1);
 await applyNumbering(bytes,plan);
 assert.equal(calls.mock.callCount(),2,'preflight and readback only');
 await applyNumbering(bytes,plan);
 assert.equal(calls.mock.callCount(),4,'the mutable DOM cannot be claimed twice');
 const zip=await JSZip.loadAsync(bytes);
 await mutate(zip,main,s=>s.replace('<w:fldSimple ','<w:fldSimple w:fldLock="true" '));
 const locked=await save(zip);
 await assert.rejects(applyNumbering(locked,await preflightNumbering(locked,options),{chapter:3}),{code:'NUMBERING_CONTEXT'});
 await assert.rejects(applyNumbering(locked,await preflightNumbering(bytes,options,{reuseDocument:true})),/changed since/);
});

test('split complex SEQ reset codes are edited without changing the marker paragraph or the equation reset',async()=>{
 const zip=await JSZip.loadAsync(await numbered());
 await mutate(zip,main,s=>s.replace(/<w:fldSimple w:instr="SEQ ELChapter \\r 1 \\h".*?<\/w:fldSimple>/s,
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> SEQ   ELCha</w:instrText></w:r>'+
  '<w:r><w:instrText>pter \\r 1 \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>'+
  '<w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'));
 const bytes=await save(zip),plan=await preflightNumbering(bytes,{scope:'all',numberFormat:'[#C1.#E1]'});
 const {buffer,report}=await applyNumbering(bytes,plan,{chapter:7});
 assert.deepEqual(report.references,{markedForUpdate:2,locked:1});
 assert.equal((await checkReferences(buffer)).layout.numberText,'[7.4]');
 assert.match(await (await JSZip.loadAsync(buffer)).file(main).async('string'),/SEQ\s+ELChapter \\r 7 \\h/);
});

test('oversized style and OLE declarations stop inspection before expansion, even on optional styles',async()=>{
 const bytes=await plain();
 for(const [part,limit] of [[styles,64],['word/embeddings/oleObject1.bin',16]]){
  const copy=Buffer.from(bytes),offset=copy.lastIndexOf(Buffer.from(part));
  assert.equal(copy.readUInt32LE(offset-46),0x02014b50);
  copy.writeUInt32LE(limit*1024*1024+1,offset-46+24);
  await assert.rejects(inspectDocx(copy),{code:'DOCX_PART_LIMIT'});
 }
});

test('read-only inspection and audit count OMML roots by namespace across stories, independently of OLE',async()=>{
 const zip=await JSZip.loadAsync(await numbered());
 const math='<m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:oMath/><m:oMath/></m:oMathPara><w:oMath/>';
 await mutate(zip,main,s=>s.replace('<w:body>','<w:body>'+math));
 await mutate(zip,'word/header1.xml',s=>s.replace('</w:hdr>',math+'</w:hdr>'));
 const bytes=await save(zip),result=await inspectDocx(bytes);
 assert.equal(result.objects.length,1);
 assert.equal(result.ommlCount,4);
 assert.equal((await auditDocx(bytes)).ommlCount,4);
 assert.equal((await auditDocx(bytes,{mainStoryOnly:true})).ommlCount,2);
});

let counter=623561;
async function session(t,ole,options={}){
 const session=String(counter++),native=inspectOle(ole).native.toString('base64');
 const {ticket}=await op('native-open',{native,session,...options});
 t.after(async()=>{
  await op('native-cancel',{ticket}).catch(()=>{});
  await op('native-poll',{ticket}).catch(()=>{});
 });
 return {ticket,session};
}

test('rebind rejects a substituted opening snapshot, keeps a failed attempt private, and retries on the same ticket',async t=>{
 const ole=makeOle('x'),ownerAnchor={identity:'word:33',snapshot:33,index:0};
 const request=await session(t,ole,{ownerAnchor});
 const body={...request,anchor:ownerAnchor,document:{...ownerAnchor,snapshot:34,ooxml:await flatOpc(await createDocx([{ole}])),name:'copy.docx'}};
 const opened=await op('native-read',request),directory=dirname(opened.path);
 await op('native-rebind-request',{...request,start:true});
 await assert.rejects(op('native-rebind',{...body,anchor:{...ownerAnchor,snapshot:32}}),/original equation anchor/);
 await op('native-rebind-request',{...request,start:true});
 const write=fs.writeFile;
 const mock=t.mock.method(fs,'writeFile',async(path,...args)=>{
  if(String(path).endsWith('.snapshot'))throw Error('forced projection failure');
  return write(path,...args);
 });
 syncBuiltinESMExports();
 try{await assert.rejects(op('native-rebind',body),/forced projection failure/);}
 finally{mock.mock.restore();syncBuiltinESMExports();}
 assert.deepEqual(await fs.readdir(directory),['equation.docx']);
 await fs.writeFile(join(directory,'document-rebound.docx.snapshot'),'sentinel');
 await op('native-rebind-request',{...request,start:true});
 assert.equal((await op('native-rebind',body)).documentContext.state,'available');
 const result=await op('native-read',request);
 assert.equal(hash(await fs.readFile(result.document.path)),result.document.sourceSha256);
 assert.equal(await fs.readFile(join(directory,'document-rebound.docx.snapshot'),'utf8'),'sentinel');
});

for(const mode of ['timeout','restart'])test('a '+mode+' revokes a rebind already writing its snapshot',async t=>{
 const ole=makeOle('q'),ownerAnchor={identity:'word:44',snapshot:44,index:0};
 const request=await session(t,ole,{ownerAnchor}),directory=dirname((await op('native-read',request)).path);
 const body={...request,anchor:ownerAnchor,document:{...ownerAnchor,snapshot:45,ooxml:await flatOpc(await createDocx([{ole}])),name:'copy.docx'}};
 await op('native-rebind-request',{...request,start:true});
 const write=fs.writeFile,started=Promise.withResolvers(),resume=Promise.withResolvers();
 const mock=t.mock.method(fs,'writeFile',async(path,...args)=>{
  if(String(path).endsWith('.snapshot')){started.resolve();await resume.promise;}
  return write(path,...args);
 });
 syncBuiltinESMExports();
 const pending=op('native-rebind',body);
 try{
  await Promise.race([started.promise,pending]);
  if(mode==='timeout'){
   const now=Date.now();
   const clock=t.mock.method(Date,'now',()=>now+12_001);
   try{assert.deepEqual(await op('native-rebind-request',request),{state:'failed',reason:'timeout'});}
   finally{clock.mock.restore();}
  }else assert.deepEqual(await op('native-rebind-request',{...request,start:true}),{state:'pending'});
 }finally{resume.resolve();mock.mock.restore();syncBuiltinESMExports();}
 await assert.rejects(pending,/no longer current/);
 assert.deepEqual(await fs.readdir(directory),['equation.docx']);
 assert.equal((await op('native-read',request)).documentContext.state,'missing');
 if(mode==='timeout')await assert.rejects(op('native-rebind',body),/no longer current/);
 await op('native-rebind-request',{...request,start:true});
 assert.equal((await op('native-rebind',body)).documentContext.state,'available');
});

function nudgedLetter(ole=makeOle('x')){
 const {parsed,data,header}=inspectOle(ole);
 const char=parsed.records.find(n=>n.type===1).children.find(n=>n.type===2);
 const start=char.start+1;
 const adjusted=Buffer.concat([data.subarray(0,start),Buffer.from([char.options|8,129,130]),data.subarray(start+1)]);
 header.writeUInt32LE(adjusted.length,8);
 return wrapNative(Buffer.concat([header,adjusted]),ole);
}

function alignedFence(){
 const ole=makeOle('\\left(x\\right)'),{parsed,data,header}=inspectOle(ole);
 const fence=parsed.records.find(n=>n.type===1).children.find(n=>n.type===3);
 data[fence.start+4]=1;
 return wrapNative(Buffer.concat([header,data]),ole);
}

function localRuler(){
 const ole=makeOle('\\frac{x}{y}'),{parsed,data,header}=inspectOle(ole);
 const fraction=parsed.records.find(n=>n.type===1).children.find(n=>n.type===3);
 const line=fraction.children.find(n=>n.type===1);
 data[line.start+1]|=2;
 const adjusted=Buffer.concat([data.subarray(0,line.start+2),Buffer.from([7,1,0,64,0]),data.subarray(line.start+2)]);
 header.writeUInt32LE(adjusted.length,8);
 return wrapNative(Buffer.concat([header,adjusted]),ole);
}

const tabs=[{position:32,type:0},{position:64,type:2}];
for(const [name,make,ruler,changed] of [
 ['nudge',nudgedLetter,[],tabs],
 ['fence alignment',alignedFence,[],tabs],
 ['local ruler',localRuler,[],tabs],
 ['existing root ruler',()=>nudgedLetter(patchRuler(makeOle('x'),tabs)),[{type:2,position:64},tabs[0]],[]]
])test('character-only RPC preserves '+name+' with an equivalent ruler',async t=>{
 const dir=await fs.mkdtemp(join(tmpdir(),'equation-ruler-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const result=await op(new URL(url).pathname.slice('/api/'.length),JSON.parse(options.body));
  return {ok:true,json:async()=>result};
 });
 const ole=make(),host=await session(t,ole);
 const request=(action,payload)=>desktopRequest({action,payload});
 const {activePath:input,objects:[object]}=await request('wordSessionRead',{ticket:host.ticket});
 assert.equal(object.charactersOnly,true);
 const offset=object.characters.find(c=>c.char==='x').offset;
 const replacements={[offset]:'z'},mode='characters',index=0;
 const edit={input,index,mode,replacements,ruler},source={path:input,index,mode,replacements};
 const expected=inspectOle(editCharacters(ole,replacements)).native;
 const verify=async path=>{
  const {objects:[actual]}=await inspectDocx(await fs.readFile(path));
  assert.deepEqual(inspectOle(actual.ole).native,expected);
 };
 const output=join(dir,'edited.docx');
 await assert.rejects(request('editPreview',{...edit,ruler:changed}),{code:'native-layout'});
 await assert.rejects(request('edit',{...edit,ruler:changed,output}),{code:'native-layout'});
 await assert.rejects(request('wordSessionSave',{...edit,ticket:host.ticket,ruler:changed}),{code:'native-layout'});
 const preview=await request('editPreview',edit);
 assert.equal(preview.nativeSha256,hash(expected));
 assert.equal((await request('preview',{source,ruler})).nativeSha256,hash(expected));
 const saved=await request('edit',{...edit,output});
 assert.equal(saved.latex,object.latex.replace('x','z'));
 await verify(saved.path);
 const copy=await request('export',{source,equations:[{ruler}],output:join(dir,'exported.docx')});
 await verify(copy.path);
 await request('wordSessionSave',{...edit,ticket:host.ticket});
 assert.deepEqual(Buffer.from((await op('native-poll',host)).native,'base64'),expected);
});

test('Word copies retain a native nudge on character and size edits, while rebuilding stays locked',async()=>{
 const ole=nudgedLetter(),input=await createDocx([{ole}],{fragment:true});
 const [{offset}]=characters(inspectOle(ole).parsed),edits={[offset]:'y'};
 const replaced=await inspectDocx(await editDocx(input,0,edits));
 assert.deepEqual(inspectOle(replaced.objects[0].ole).native,inspectOle(editCharacters(ole,edits)).native);
 await assert.rejects(replaceDocxEquation(input,0,'x+z'),{code:'native-layout'});
 const plan=await preflightTypography(input,{typography:{fullSize:16}});
 assert.equal(plan.summary.ready,1);
 const formatted=await inspectDocx((await applyTypography(input,plan)).buffer);
 assert.equal(formatted.objects[0].previewLatex,'x');
 assert.equal(formatted.objects[0].previewIssue.code,'native-layout');
});

test('Word completion verifies the exact native edit for a nudged owner and a different sidebar target',async t=>{
 const ole=nudgedLetter(),original=inspectOle(ole),[{offset}]=characters(original.parsed);
 const changed=inspectOle(editCharacters(ole,{[offset]:'y'})).native;
 const normal=makeOle('a'),document={identity:'word:57',name:'paper.docx',index:0,snapshot:57,ooxml:await flatOpc(await createDocx([{ole:normal},{ole}]))};
 for(const sidebar of [false,true]){
  const host=await session(t,sidebar?normal:ole,sidebar?{document}:{});
  await op('native-read',host);
  const target=sidebar?{index:1,documentIdentity:document.identity,expectedNativeSha256:hash(original.native)}:undefined;
  const save=native=>op('native-complete',{...host,target,native:native.toString('base64'),pdf:Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64'),width:500,height:500});
  await assert.rejects(save(inspectOle(normal).native),{code:'native-layout'});
  const shifted=Buffer.from(changed);shifted[28+offset-2]++;
  await assert.rejects(save(shifted));
  assert.equal((await save(changed)).state,'complete');
 }
});
