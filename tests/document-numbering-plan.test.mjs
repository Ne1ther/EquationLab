import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,symlink,link} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import JSZip from 'jszip';
import {arrangeDocx,createDocx,inspectDocx,hash,NS} from '../src/document.mjs';
import {auditDocx,parseDocxXml} from '../src/document-audit.mjs';
import {preflightNumbering,applyNumbering} from '../src/document-numbering-plan.mjs';

async function fixture(){
 return createDocx(['x','y','z'].map(latex=>({latex,layout:{mode:'numbered-right',numberFormat:'(#C1.#E1)',chapter:3}})),{references:[{target:0,prefix:'See '}]});
}
async function mutate(input,change){const zip=await JSZip.loadAsync(input);zip.file('word/document.xml',change(await zip.file('word/document.xml').async('string')));return zip.generateAsync({type:'nodebuffer'});}
const numbers=async bytes=>(await inspectDocx(bytes)).objects.map(o=>o.layout.numberText);

test('cooperative numbering yields without changing its plan or apply result',async()=>{
 const input=await fixture(),options={scope:'all',numberFormat:'[#E1]'};
 const ordinary=await preflightNumbering(input,options);let checkpoints=0;
 const cooperative=await preflightNumbering(input,options,{checkpoint:async()=>{checkpoints++;}});
 assert.ok(checkpoints>=3);assert.deepEqual(cooperative,ordinary);
 const result=await applyNumbering(input,cooperative);assert.equal(result.report.planSha256,ordinary.planSha256);
 await assert.rejects(preflightNumbering(input,{...options,checkpoint:true}),/Unknown/);
 await assert.rejects(preflightNumbering(input,options,{checkpoint:async()=>{throw Error('checkpoint failed');}}),/checkpoint failed/);
});

test('current/selected/all scopes preserve original native objects, paragraph layout and reference anchors',async()=>{
 const input=await fixture(),original=await inspectDocx(input);
 const plan=await preflightNumbering(input,{scope:'selected',indices:[2,0],numberFormat:'[#C1-#E1]'});
 assert.deepEqual(plan.options.indices,[0,2]);assert.equal(plan.summary.ready,2);assert.equal(plan.documentDefaultChanged,false);
 const {buffer,report}=await applyNumbering(input,JSON.parse(JSON.stringify(plan))),result=await inspectDocx(buffer);
 assert.deepEqual(await numbers(buffer),['[3-1]','(3.2)','[3-3]']);assert.equal(result.numberFormat,'(#C1.#E1)');
 assert.deepEqual(result.objects.map(o=>[o.nativeSha256,o.layout.bookmarkName]),original.objects.map(o=>[o.nativeSha256,o.layout.bookmarkName]));
 for(let i=0;i<original.objects.length;i++)assert.deepEqual(result.objects[i].ole,original.objects[i].ole);
 const before=await original.zip.file('word/document.xml').async('string'),after=await result.zip.file('word/document.xml').async('string');
 assert.deepEqual(after.match(/<w:pPr>[\s\S]*?<\/w:pPr>/g),before.match(/<w:pPr>[\s\S]*?<\/w:pPr>/g));
 assert.ok(after.includes('REF '+original.objects[0].layout.bookmarkName));assert.equal(report.references.markedForUpdate,1);assert.equal(report.requiresWordFieldUpdate,true);assert.equal(report.hostVerified,false);
 for(const name of Object.keys(original.zip.files).filter(n=>!original.zip.files[n].dir&&n!=='word/document.xml'))assert.deepEqual(await result.zip.file(name).async('nodebuffer'),await original.zip.file(name).async('nodebuffer'),name);
 const all=await applyNumbering(input,await preflightNumbering(input,{scope:'all',numberFormat:'#E1'}));assert.deepEqual(await numbers(all.buffer),['1','2','3']);
 const current=await applyNumbering(input,await preflightNumbering(input,{scope:'current',index:1,numberFormat:'(#EI)'}));assert.deepEqual(await numbers(current.buffer),['(3.1)','(II)','(3.3)']);
});

test('future-only changes the document default while existing formulas and references remain byte-identical',async()=>{
 const input=await fixture(),before=await JSZip.loadAsync(input),plan=await preflightNumbering(input,{scope:'future',numberFormat:'[#E1]'});
 assert.equal(plan.summary.selected,0);assert.equal(plan.documentDefaultChanged,true);assert.equal(plan.requiresWordFieldUpdate,false);
 const {buffer}=await applyNumbering(input,plan),after=await JSZip.loadAsync(buffer);
 for(const name of Object.keys(before.files).filter(n=>!before.files[n].dir&&n!=='word/settings.xml'))assert.deepEqual(await after.file(name).async('nodebuffer'),await before.file(name).async('nodebuffer'),name);
 assert.equal((await inspectDocx(buffer)).numberFormat,'[#E1]');assert.deepEqual(await numbers(buffer),['(3.1)','(3.2)','(3.3)']);
 const same=await preflightNumbering(buffer,{scope:'future',numberFormat:'[#E1]'});assert.equal(same.documentDefaultChanged,false);assert.deepEqual((await applyNumbering(buffer,same)).buffer,buffer);
});

test('future numbering defaults reuse mixed-case OPC overrides and refuse unrelated parts',async()=>{
 const zip=await JSZip.loadAsync(await createDocx([{latex:'x'}])),rels='word/_rels/document.xml.rels',types='[Content_Types].xml';
 zip.remove('word/settings.xml');
 zip.file(rels,(await zip.file(rels).async('string')).replace(/<Relationship Id="rSettings"[^>]*\/>/,''));
 const overrides=(await zip.file(types).async('string')).replace('/word/settings.xml','/WORD/Settings.xml')
  .replace('</Types>','<Override PartName="/DOCPROPS/CUSTOM.XML" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>');
 zip.file(types,overrides);
 const options={scope:'future',numberFormat:'[#E1]'},input=await zip.generateAsync({type:'nodebuffer'});
 const {buffer}=await applyNumbering(input,await preflightNumbering(input,options));
 const after=await inspectDocx(buffer);
 assert.equal(after.numberFormat,'[#E1]');
 assert.equal(await after.zip.file(types).async('string'),overrides);
 zip.file('DocProps/CUSTOM.xml','unrelated');
 const conflict=await zip.generateAsync({type:'nodebuffer'});
 await assert.rejects(applyNumbering(conflict,await preflightNumbering(conflict,options)),/Custom properties/);
});

test('batch reformats unreferenced MathType fields while retaining the hidden sequence and OLE bytes',async()=>{
 const shared=await createDocx(['x','y'].map(latex=>({latex,layout:{mode:'numbered-right',numberFormat:'(#C1.#E1)',chapter:3}})),{numberingFamily:'mathtype'});
 const input=await mutate(shared,xml=>xml.replace(/<w:bookmark(?:Start|End)\b[^>]*\/>/g,'').replaceAll('ARABIC','Arabic'));
 const before=await inspectDocx(input);
 const plan=await preflightNumbering(input,{scope:'all',numberFormat:'(#C1-#E1)'});
 assert.equal(plan.summary.ready,2,JSON.stringify(plan.targets));
 const output=await applyNumbering(input,plan);
 assert.deepEqual(await numbers(output.buffer),['(3-1)','(3-2)']);
 const after=await inspectDocx(output.buffer);
 for(let i=0;i<before.objects.length;i++){
  assert.deepEqual(after.objects[i].ole,before.objects[i].ole);
  assert.equal(after.objects[i].layout.bookmarkName,null);
 }
 const originalXml=await before.zip.file(before.mainPart).async('string');
 const outputXml=await after.zip.file(after.mainPart).async('string');
 const hidden=/SEQ MTEqn \\h[^<"]*/g;
 assert.deepEqual(outputXml.match(hidden),originalXml.match(hidden));
 const counterChange=await preflightNumbering(input,{scope:'all',numberFormat:'(#E1)'});
 assert.equal(counterChange.summary.skipped,2);
 assert.match(counterChange.targets[0].reason,/counters/);
});

test('explicit reset and repeat switches survive format changes, including Word complex fields',async()=>{
 let input=await mutate(await fixture(),xml=>xml.replace('SEQ EquationLab \\n \\* ARABIC','SEQ EquationLab \\r 7 \\* ARABIC').replace(/(SEQ EquationLab \\r 7[^>]*>\s*<w:r><w:t[^>]*>)1(<\/w:t>)/,'$17$2'));
 // Set the actual displayed counter explicitly; the formatter changes format,
 // not the host's live numbering sequence or its delayed cache refresh.
 input=await mutate(input,xml=>xml.replace(/(<w:fldSimple w:instr="SEQ EquationLab \\r 7[^>]*>)([\s\S]*?)(<\/w:fldSimple>)/,(_all,begin,body,end)=>begin+body.replace('>1<','>7<')+end));
 const reset=await applyNumbering(input,await preflightNumbering(input,{scope:'current',index:0,numberFormat:'[#EI]'}));
 let xml=await (await JSZip.loadAsync(reset.buffer)).file('word/document.xml').async('string');assert.match(xml,/SEQ EquationLab \\r 7 \\\* ROMAN/);assert.equal((await numbers(reset.buffer))[0],'[VII]');
 const repeated=await mutate(input,xml=>xml.replace('SEQ EquationLab \\r 7','SEQ EquationLab \\c').replace(/<w:fldSimple w:instr="(SEQ EquationLab[^"]*)" w:dirty="true">([\s\S]*?)<\/w:fldSimple>/g,(_all,code,body)=>`<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${code}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${body}<w:r><w:fldChar w:fldCharType="end"/></w:r>`));
 const plan=await preflightNumbering(repeated,{scope:'current',index:0,numberFormat:'(#EA)'});assert.equal(plan.summary.ready,1,JSON.stringify(plan.targets));
 const output=await applyNumbering(repeated,plan);xml=await (await JSZip.loadAsync(output.buffer)).file('word/document.xml').async('string');assert.match(xml,/SEQ EquationLab \\c \\\* ALPHABETIC/);assert.equal((await numbers(output.buffer))[0],'(G)');
});

test('unsafe/unknown targets are explicit skips; changing another target does not rewrite them',async()=>{
 for(const [reason,change]of [
  ['locked',xml=>xml.replace('w:instr="SEQ EquationLab \\n','w:fldLock="true" w:instr="SEQ EquationLab \\n')],
  ['Custom',xml=>xml.replace(/(<w:bookmarkStart[^>]*\/>)/,'<w:bookmarkStart w:id="910" w:name="_RefKeep"/>$1<w:bookmarkEnd w:id="910"/>')],
  ['prose',xml=>xml.replace('<w:object','<w:t>Keep this prose</w:t><w:object')],
  ['legacy',xml=>xml.replace('<w:pStyle w:val="EquationLab"','<w:pStyle w:val="MathType"')]
 ]){
  const input=await mutate(await fixture(),change),plan=await preflightNumbering(input,{scope:'all',numberFormat:'[#E1]'});
  assert.equal(plan.targets[0].status,'skipped',reason);assert.match(plan.targets[0].reason,new RegExp(reason,'i'));
  const out=await applyNumbering(input,plan);assert.equal((await numbers(out.buffer))[0],(await numbers(input))[0]);
 }
 const unnumbered=await createDocx([{latex:'x'}]);assert.equal((await preflightNumbering(unnumbered,{scope:'current',index:0,numberFormat:'(#E1)'})).targets[0].status,'skipped');
});

test('plans are bound to exact source bytes and recomputed, with exclusive new-file output',async()=>{
 const input=await fixture(),plan=await preflightNumbering(input,{scope:'current',index:0,numberFormat:'[#E1]',updateFuture:true});
 await assert.rejects(applyNumbering(await fixture(),plan),/changed since/);
 const altered=structuredClone(plan);altered.targets[0].afterNumber='forged';await assert.rejects(applyNumbering(input,altered),/modified/);
 const forged=structuredClone(plan);forged.targets[0].status='skipped';const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;const {planSha256,...body}=forged;forged.planSha256=hash(JSON.stringify(canonical(body)));await assert.rejects(applyNumbering(input,forged),/no longer matches/);
 const directory=await mkdtemp(join(tmpdir(),'equationlab-numbering-'));
 try{
  const source=join(directory,'source.docx'),output=join(directory,'copy.docx');await writeFile(source,input);
  await assert.rejects(applyNumbering(source,plan,{output:source}),/new copy/);
  await symlink(source,join(directory,'sym.docx'));await assert.rejects(applyNumbering(source,plan,{output:join(directory,'sym.docx')}),/new copy/);
  await link(source,join(directory,'hard.docx'));await assert.rejects(applyNumbering(source,plan,{output:join(directory,'hard.docx')}),/EEXIST/);
  const result=await applyNumbering(source,plan,{output});assert.equal(result.report.path,output);assert.deepEqual(await readFile(source),input);
  assert.equal((await inspectDocx(result.buffer)).numberFormat,'[#E1]');await assert.rejects(applyNumbering(source,plan,{output}),/EEXIST/);
 }finally{await rm(directory,{recursive:true,force:true});}
});

test('invalid scopes, duplicate selections, unknown switches and missing chapters never become write plans',async()=>{
 const input=await fixture();
 for(const options of [{scope:'selected',indices:[0,0],numberFormat:'(#E1)'},{scope:'current',index:4,numberFormat:'(#E1)'},{scope:'future',index:0,numberFormat:'(#E1)'},{scope:'all',numberFormat:'(#E1)',extra:true}])await assert.rejects(preflightNumbering(input,options));
 const unsupported=await mutate(input,xml=>xml.replace('SEQ EquationLab \\n','SEQ EquationLab \\s 1'));
 assert.equal((await preflightNumbering(unsupported,{scope:'current',index:0,numberFormat:'[#E1]'})).targets[0].status,'skipped');
 const noChapter=await createDocx([{latex:'x',layout:{mode:'numbered-right'}}],{fragment:true,initializeContext:false});
 assert.equal((await preflightNumbering(noChapter,{scope:'current',index:0,numberFormat:'(#C1.#E1)'})).targets[0].status,'skipped');
});

test('locked references stay untouched and duplicate target bookmarks cannot be reformatted',async()=>{
 const input=await fixture();
 const locked=await mutate(input,xml=>xml.replace(/(<w:fldSimple w:instr="REF [^"]+") w:dirty="true"/,'$1 w:fldLock="true" w:dirty="false"'));
 const result=await applyNumbering(locked,await preflightNumbering(locked,{scope:'current',index:0,numberFormat:'[#E1]'}));
 assert.deepEqual(result.report.references,{markedForUpdate:0,locked:1});
 assert.match(await (await JSZip.loadAsync(result.buffer)).file('word/document.xml').async('string'),/w:instr="REF [^"]+" w:fldLock="true" w:dirty="false"/);
 const {objects}=await inspectDocx(input),duplicate=await mutate(input,xml=>xml.replace(objects[1].layout.bookmarkName,objects[0].layout.bookmarkName));
 const plan=await preflightNumbering(duplicate,{scope:'all',numberFormat:'[#E1]'});assert.equal(plan.targets[0].status,'skipped');assert.equal(plan.targets[1].status,'skipped');assert.match(plan.targets[0].reason,/Duplicate/);assert.equal(plan.targets[2].status,'ready');
});

const referencedNumber=bookmarkName=>createDocx([{latex:'x',layout:{mode:'numbered-right',bookmarkName,bookmarkId:7}}],{fragment:true,references:[{target:0}]});
test('a duplicate bookmark in a formula-free story blocks the same target as the audit, with or without story relationships',async()=>{
 const source=await referencedNumber('EL_keep');
 for(const [part,root,name,rels] of [['header1','hdr','EL_keep',false],['footer2','ftr','el_KEEP',true],['footnotes','footnotes','EL_KEEP',false],['endnotes','endnotes','el_keep',false]]){
  const zip=await JSZip.loadAsync(source);
  zip.file('word/'+part+'.xml','<w:'+root+' xmlns:w="'+NS.w+'"><w:p><w:bookmarkStart w:id="42" w:name="'+name+'"/><w:bookmarkEnd w:id="42"/></w:p></w:'+root+'>');
  if(rels)zip.file('word/_rels/'+part+'.xml.rels','<Relationships xmlns="'+NS.rels+'"/>');
  const input=await zip.generateAsync({type:'nodebuffer'}),audit=await auditDocx(input);
  assert.ok(audit.issues.some(i=>i.code==='duplicate-bookmark-name'),part);
  assert.equal(audit.references[0].state,'ambiguous',part);
  const plan=await preflightNumbering(input,{scope:'all',numberFormat:'[#E1]'});
  assert.equal(plan.targets[0].status,'skipped',part);
  assert.match(plan.targets[0].reason,/Duplicate numbering bookmarks/);
  assert.deepEqual((await applyNumbering(input,plan)).buffer,input,part);
  await assert.rejects(arrangeDocx(input,{indices:[0],layout:{mode:'numbered-right',numberFormat:'[#E1]'}}),/书签重名/);
 }
});

const storyCases=[
 ['word/Header1.xml','header','Header1.xml'],
 ['word/footer.xml','footer','/word/footer.xml'],
 ['word/alt/footerMain.xml','footer','alt/footerMain.xml'],
 ['word/stories/front.xml','header','STORIES/FRONT.xml']
];
async function relatedStory(part,kind,target,content){
 const zip=await JSZip.loadAsync(await referencedNumber('EL_keep'));
 const main='word/document.xml',rels='word/_rels/document.xml.rels',root=kind==='header'?'hdr':'ftr';
 zip.file(main,(await zip.file(main).async('string')).replace(/w:dirty="true"/g,'w:dirty="false"')
  .replace('<w:sectPr>',`<w:sectPr><w:${kind}Reference w:type="default" r:id="rStory"/>`));
 zip.file(rels,(await zip.file(rels).async('string')).replace('</Relationships>',
  `<Relationship Id="rStory" Type="${NS.r}/${kind}" Target="${target}"/></Relationships>`));
 zip.file('[Content_Types].xml',(await zip.file('[Content_Types].xml').async('string')).replace('</Types>',
  `<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml"/></Types>`));
 zip.file(part,`<w:${root} xmlns:w="${NS.w}"><w:p>${content}</w:p></w:${root}>`);
 return zip.generateAsync({type:'nodebuffer'});
}
for(const [part,kind,target] of storyCases){
 test('related story blocks duplicate numbering bookmarks in '+part,async()=>{
  const input=await relatedStory(part,kind,target,'<w:bookmarkStart w:id="42" w:name="EL_keep"/><w:bookmarkEnd w:id="42"/>');
  const audit=await auditDocx(input);
  assert.ok(audit.issues.some(i=>i.code==='duplicate-bookmark-name'));
  assert.equal(audit.references[0].state,'ambiguous');
  assert.equal(audit.targets[0].referenceable,false);
  const plan=await preflightNumbering(input,{scope:'all',numberFormat:'[#E1]'});
  assert.equal(plan.targets[0].status,'skipped');
  assert.match(plan.targets[0].reason,/Duplicate numbering bookmarks/);
  assert.deepEqual((await applyNumbering(input,plan)).buffer,input);
  await assert.rejects(arrangeDocx(input,{indices:[0],layout:{mode:'numbered-right'}}),/书签重名/);
 });
 test('related story marks both REF fields once in the body and '+part,async()=>{
  const input=await relatedStory(part,kind,target,'<w:fldSimple w:instr="REF el_KEEP" w:dirty="false"/>');
  const plan=await preflightNumbering(input,{scope:'all',numberFormat:'[#E1]'});
  const {buffer,report}=await applyNumbering(input,plan);
  assert.deepEqual(report.references,{markedForUpdate:2,locked:0});
  const audit=await auditDocx(input),scans=new Map(),{objects}=await inspectDocx(buffer,{numberingScans:scans});
  assert.deepEqual(audit.coverage.parts,['word/document.xml',part]);
  assert.equal(audit.summary.equationReferences,2);
  assert.equal(objects[0].layout.referenceCount,2);
  assert.deepEqual([...scans.values()].map(scan=>scan.part),audit.coverage.parts);
  for(const {fields} of scans.values()){
   const ref=fields.find(field=>field.instruction.type==='REF');
   assert.equal(ref.node.getAttributeNS(NS.w,'dirty'),'true');
  }
 });
}

test('case-colliding story entries cannot select a different bookmark by ZIP order',async()=>{
 const zip=await JSZip.loadAsync(await relatedStory('word/stories/front.xml','header','stories/front.xml',''));
 zip.file('word/stories/FRONT.xml','<w:hdr xmlns:w="'+NS.w+'"><w:p><w:bookmarkStart w:id="42" w:name="EL_keep"/><w:bookmarkEnd w:id="42"/></w:p></w:hdr>');
 const input=await zip.generateAsync({type:'nodebuffer'});
 await assert.rejects(auditDocx(input),/Duplicate package part name/);
 await assert.rejects(preflightNumbering(input,{scope:'all',numberFormat:'[#E1]'}),/Duplicate package part name/);
 await assert.rejects(arrangeDocx(input,{indices:[0],layout:{mode:'numbered-right'}}),/Duplicate package part name/);
});

test('story selection accepts internal notes, deduplicates aliases and ignores unsafe or unrelated links',async()=>{
 const zip=await JSZip.loadAsync(await referencedNumber('EL_keep')),rels='word/_rels/document.xml.rels';
 const links=[
  ['footnotes','notes/f.xml'],['endnotes','../notes/e.xml'],['header','header1.xml'],['header','/WORD/Header1.xml'],
  ['footer','other.xml','External'],['header','https://example.com/word/other.xml'],['header','//example.com/word/other.xml'],
  ['header','../../word/other.xml'],['footer','%2e%2e/word/other.xml'],['footer','other.xml#anchor'],['image','other.xml'],
  ['footer','..\\word\\other.xml'],['footer','other.xml?v=1'],['comments','notes/remarks.xml']
 ];
 zip.file(rels,(await zip.file(rels).async('string')).replace('</Relationships>',links.map(([type,target,mode],i)=>
  `<Relationship Id="story${i}" Type="${NS.r}/${type}" Target="${target}" TargetMode="${mode??'Internal'}"/>`).join('')+'</Relationships>'));
 for(const [path,root] of [['word/header1.xml','hdr'],['notes/e.xml','endnotes'],['word/notes/f.xml','footnotes'],['word/other.xml','ftr'],['word/notes/remarks.xml','comments']]){
  zip.file(path,`<w:${root} xmlns:w="${NS.w}"><w:p><w:fldSimple w:instr="REF EL_keep"/></w:p></w:${root}>`);
 }
 const input=await zip.generateAsync({type:'nodebuffer'}),audit=await auditDocx(input);
 assert.deepEqual(audit.coverage.parts,['word/document.xml','word/header1.xml','notes/e.xml','word/notes/f.xml','word/notes/remarks.xml']);
 assert.deepEqual((await auditDocx(input,{mainStoryOnly:true})).coverage.parts,['word/document.xml']);
 assert.equal((await inspectDocx(input)).objects[0].layout.referenceCount,5);
});

test('ASCII bookmark matching never aliases the Kelvin sign to K in audit, planning or REF updates',async()=>{
 const zip=await JSZip.loadAsync(await referencedNumber('EL_KEEP')),part='word/header1.xml';
 const header='<w:hdr xmlns:w="'+NS.w+'"><w:p><w:bookmarkStart w:id="9" w:name="EL_Keep"/><w:bookmarkEnd w:id="9"/>'+
  '<w:fldSimple w:instr="REF el_KEEP" w:dirty="false"/></w:p></w:hdr>';
 zip.file(part,header);
 const input=await zip.generateAsync({type:'nodebuffer'}),audit=await auditDocx(input);
 assert.ok(!audit.issues.some(i=>i.code==='duplicate-bookmark-name'));
 assert.deepEqual(audit.references.map(ref=>ref.state),['resolved','resolved']);
 assert.notEqual(audit.references[0].targetId,audit.references[1].targetId);
 const plan=await preflightNumbering(input,{scope:'all',numberFormat:'[#E1]'});
 assert.equal(plan.summary.ready,1);
 const {buffer,report}=await applyNumbering(input,plan);
 assert.equal(report.references.markedForUpdate,1);
 assert.equal(await (await JSZip.loadAsync(buffer)).file(part).async('string'),header);
});

test('mixed-case REF and quoted PAGEREF mark only unlocked fields across stories for Word update',async()=>{
 const zip=await JSZip.loadAsync(await referencedNumber('EL_KEEP')),main='word/document.xml';
 zip.file(main,(await zip.file(main).async('string')).replace(/(w:instr="REF )EL_KEEP([^"]*") w:dirty="true"/,'$1el_keep$2 w:dirty="false"'));
 zip.file('word/footer1.xml','<w:ftr xmlns:w="'+NS.w+'"><w:p><w:bookmarkStart w:id="7" w:name="Other"/><w:bookmarkEnd w:id="7"/>'+
  '<w:r><w:fldChar w:fldCharType="begin" w:dirty="false"/></w:r><w:r><w:instrText>PAGEREF "El_</w:instrText></w:r><w:r><w:instrText>Keep"</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'+
  '<w:fldSimple w:instr="REF el_KEEP" w:fldLock="true" w:dirty="false"/><w:fldSimple w:instr="REF Other" w:dirty="false"/></w:p></w:ftr>');
 const input=await zip.generateAsync({type:'nodebuffer'}),audit=await auditDocx(input);
 assert.equal(audit.references[0].bookmark,'el_keep');
 assert.ok(audit.references.every(ref=>ref.state==='resolved'));
 const plan=await preflightNumbering(input,{scope:'all',numberFormat:'[#E1]'});
 assert.equal(plan.summary.ready,1);
 const {buffer,report}=await applyNumbering(input,plan);
 assert.deepEqual(report.references,{markedForUpdate:2,locked:1});
 const {doc,objects,zip:after}=await inspectDocx(buffer);
 assert.equal(objects[0].layout.bookmarkName,'EL_KEEP');
 assert.equal(objects[0].layout.numberText,'[1]');
 assert.equal(objects[0].layout.referenceCount,2);
 const ref=Array.from(doc.getElementsByTagNameNS(NS.w,'fldSimple')).find(n=>n.getAttributeNS(NS.w,'instr').startsWith('REF el_keep'));
 assert.equal(ref.getAttributeNS(NS.w,'dirty'),'true');
 const footer=parseDocxXml(await after.file('word/footer1.xml').async('string'));
 assert.equal(footer.getElementsByTagNameNS(NS.w,'fldChar')[0].getAttributeNS(NS.w,'dirty'),'true');
 assert.deepEqual(Array.from(footer.getElementsByTagNameNS(NS.w,'fldSimple'),n=>n.getAttributeNS(NS.w,'dirty')),['false','false']);
});

test('document-wide field update setting is not enabled and protected settings reject a future-default change',async()=>{
 const source=await fixture(),zip=await JSZip.loadAsync(source);
 zip.file('word/settings.xml',(await zip.file('word/settings.xml').async('string')).replace(/<w:updateFields[^>]*\/>/,''));
 const input=await zip.generateAsync({type:'nodebuffer'});
 const result=await applyNumbering(input,await preflightNumbering(input,{scope:'current',index:0,numberFormat:'[#E1]',updateFuture:true}));
 assert.doesNotMatch(await (await JSZip.loadAsync(result.buffer)).file('word/settings.xml').async('string'),/updateFields/);
 zip.file('word/settings.xml',(await zip.file('word/settings.xml').async('string')).replace('</w:settings>','<w:documentProtection w:edit="readOnly" w:enforcement="true"/></w:settings>'));
 await assert.rejects(preflightNumbering(await zip.generateAsync({type:'nodebuffer'}),{scope:'future',numberFormat:'[#E1]'}),/Protected/);
});

test('signed packages reject both future-default and existing-number modifications',async()=>{
 const zip=await JSZip.loadAsync(await fixture());zip.file('_xmlsignatures/sig1.xml','<Signature/>');const input=await zip.generateAsync({type:'nodebuffer'});
 for(const options of [{scope:'future',numberFormat:'[#E1]'},{scope:'current',index:0,numberFormat:'[#E1]'}])await assert.rejects(preflightNumbering(input,options),/Signed documents/);
});

test('batch arrangement counts new paragraphs, untouched fields, chapter changes and retained resets in order',async()=>{
 for(const numberingFamily of ['equationlab','mathtype']){
  const numbered=(chapter,equation)=>({mode:'numbered-left',chapter,numberFormat:'(#C1.#E1)',equation,resetEquation:equation!==undefined});
  const input=await createDocx([{},numbered(4,7),{},numbered(4,12),{},numbered(5),{}].map(layout=>({latex:'x',layout})),
   {numberingFamily,fragment:true,references:[{target:3}]});
  const before=await inspectDocx(input);
  const output=await arrangeDocx(input,{indices:[6,4,3,2,0],layout:{mode:'numbered-right',numberFormat:'[#C1.#E1]',chapter:2}});
  const {objects}=await inspectDocx(output);
  assert.deepEqual(objects.map(o=>o.layout.numberText),['[2.1]','(4.7)','[4.8]','[4.12]','[4.13]','(5.1)','[5.2]']);
  assert.deepEqual(objects.map(o=>o.nativeSha256),before.objects.map(o=>o.nativeSha256));
  assert.equal(objects[3].layout.bookmarkName,before.objects[3].layout.bookmarkName);
  assert.equal(objects[3].layout.referenceCount,1);
  const plan=await preflightNumbering(output,{scope:'all',numberFormat:'(#C1-#E1)'});
  assert.equal(plan.summary.ready,7);
  assert.equal((await applyNumbering(output,plan)).report.references.markedForUpdate,1);
 }
});

test('unbookmarked MathType macro rejects a bookmark ending inside it even when its start precedes the macro',async()=>{
 const bytes=await createDocx([{latex:'x',layout:{mode:'numbered-right'}}],{numberingFamily:'mathtype',fragment:true});
 const input=await mutate(bytes,xml=>xml.replace(/<w:bookmarkStart\b[^>]*\/>/,'').replace('<w:body>','<w:body><w:p><w:bookmarkStart w:id="91" w:name="Outer"/></w:p>').replace(/<w:bookmarkEnd\b[^>]*\/>/,'<w:bookmarkEnd w:id="91"/>'));
 const plan=await preflightNumbering(input,{scope:'all',numberFormat:'[#E1]'});
 assert.equal(plan.summary.skipped,1);
 assert.match(plan.targets[0].reason,/reference boundary/);
 assert.deepEqual((await applyNumbering(input,plan)).buffer,input);
});
