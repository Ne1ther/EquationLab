import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,symlink,link} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import JSZip from 'jszip';
import CFB from 'cfb';
import {preflightTypography,applyTypography,readTypographyPreset,normalizeTypographyPatch} from '../src/document-typography.mjs';
import {createDocx,flatOpc,hash,inspectDocx,NS,replaceDocxEquation} from '../src/document.mjs';
import {nativeRendererStats,renderNative} from '../src/font-renderer.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {inspectOle,wrapNative} from '../src/native.mjs';
import {readTypography} from '../src/typography-native.mjs';
import {auditDocx,parseDocxXml} from '../src/document-audit.mjs';
import {baseCompatibilityDocument,mutateDocument} from './helpers/document-compat-corpus.mjs';

const sourcePromise=baseCompatibilityDocument();
test('cooperative read-only typography yields without changing its plan or apply result',async()=>{
 const input=await sourcePromise,options={indices:[0,1,2],typography:{fullSize:18}};
 const ordinary=await preflightTypography(input,options);let checkpoints=0;
 const cooperative=await preflightTypography(input,options,{checkpoint:async()=>{checkpoints++;}});
 assert.ok(checkpoints>=3);assert.deepEqual(cooperative,ordinary);
 const result=await applyTypography(input,cooperative);assert.equal(result.report.planSha256,ordinary.planSha256);
 await assert.rejects(preflightTypography(input,{...options,checkpoint:true}),/Unknown/);
 await assert.rejects(preflightTypography(input,options,{checkpoint:async()=>{throw Error('checkpoint failed');}}),/checkpoint failed/);
});
test('typography leaves prose sharing an equation run and its baseline untouched',async()=>{
 const input=await mutateDocument(await sourcePromise,doc=>{
  const object=doc.getElementsByTagNameNS(NS.o,'OLEObject')[0],run=object.parentNode.parentNode;
  const text=doc.createElementNS(NS.w,'w:t');text.textContent='Prose that must not move';run.appendChild(text);
 });
 const plan=await preflightTypography(input,{indices:[0],typography:{fullSize:22}});
 assert.equal(plan.targets[0].status,'skipped');assert.match(plan.targets[0].reason,/shares a text run/);
 assert.match(plan.targets[0].reasonMessages.zh,/共用一个文本片段/);
 const result=await applyTypography(input,plan);
 assert.deepEqual(result.report.targets[0].reasonMessages,plan.targets[0].reasonMessages);
 assert.deepEqual(result.buffer,input);
});
function suffix(ole){const s=inspectOle(ole),pref=s.parsed.records.find(n=>n.type===18);return s.data.subarray(pref.end);}
function companions(ole){const s=inspectOle(ole);return s.cfb.FileIndex.flatMap((entry,i)=>entry.type===2&&entry.name!=='Equation Native'?[[s.cfb.FullPaths[i],Buffer.from(entry.content)]]:[]);}

test('batch typography patches only selected preferences, preserving native structure, streams, numbers and references',async()=>{
 const bytes=await sourcePromise,original=Buffer.from(bytes),before=await inspectDocx(bytes);
 const plan=await preflightTypography(bytes,{indices:[2,0],typography:{fullSize:18,styles:{3:{style:3}}}});
 assert.deepEqual(plan.options.indices,[0,2]);assert.equal(plan.summary.ready,2);assert.equal(plan.summary.skipped,0);
 assert.deepEqual(bytes,original);assert.equal(plan.targets[0].preview.width>0,true);
 const {buffer,report}=await applyTypography(bytes,JSON.parse(JSON.stringify(plan))),after=await inspectDocx(buffer);
 assert.equal(report.ready,2);assert.equal(report.hostVerified,false);
 for(const index of [0,2]){
  assert.deepEqual(suffix(after.objects[index].ole),suffix(before.objects[index].ole));
  assert.deepEqual(companions(after.objects[index].ole),companions(before.objects[index].ole));
  assert.equal(readTypography(after.objects[index].ole).sizes[0].value,'18');
 }
 assert.deepEqual(after.objects[1].ole,before.objects[1].ole);
 assert.deepEqual(after.objects.map(o=>o.layout),before.objects.map(o=>o.layout));
 const auditBefore=await auditDocx(bytes),auditAfter=await auditDocx(buffer);
 assert.deepEqual(auditAfter.targets.map(t=>[t.bookmark,t.cachedText,t.referenceIds.length]),auditBefore.targets.map(t=>[t.bookmark,t.cachedText,t.referenceIds.length]));
 const superseded=new Set([0,2].flatMap(i=>[before.objects[i].path,before.objects[i].imagePath]));
 for(const part of Object.keys(before.zip.files).filter(p=>!before.zip.files[p].dir&&!['word/document.xml','word/_rels/document.xml.rels','[Content_Types].xml'].includes(p))){
  if(superseded.has(part))assert.equal(after.zip.file(part),null,part);
  else assert.deepEqual(await after.zip.file(part).async('nodebuffer'),await before.zip.file(part).async('nodebuffer'),part);
 }
});

test('a new preflight after application is byte-idempotent and stale plans cannot be replayed',async()=>{
 const bytes=await sourcePromise,options={indices:[0,1,2],typography:{fullSize:16}},first=await preflightTypography(bytes,options),changed=(await applyTypography(bytes,first)).buffer;
 await assert.rejects(applyTypography(changed,first),/changed since/);
 const again=await preflightTypography(changed,options);assert.equal(again.summary.ready,0);assert.equal(again.summary.unchanged,3);
 const result=await applyTypography(changed,again);assert.deepEqual(result.buffer,changed);assert.equal(result.report.changed,false);
});

test('tampered plans and source changes fail before writing',async()=>{
 const bytes=await sourcePromise,plan=await preflightTypography(bytes,{indices:[0],typography:{fullSize:17}}),tampered=structuredClone(plan);tampered.options.indices=[1];
 await assert.rejects(applyTypography(bytes,tampered),/modified/);
 const {planSha256,...body}=structuredClone(plan);
 body.targets[0].preview.depth+=1;
 const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
 const forged={...body,planSha256:hash(JSON.stringify(canonical(body)))};
 assert.notEqual(forged.planSha256,planSha256);
 await assert.rejects(applyTypography(bytes,forged),/no longer matches/);
 const changed=await mutateDocument(bytes,doc=>doc.documentElement.setAttribute('data-test','changed'));
 await assert.rejects(applyTypography(changed,plan),/changed since/);
});

test('unknown native preferences are skipped without rewriting their OLE or neighboring formulas',async()=>{
 const bytes=await sourcePromise,before=await inspectDocx(bytes),zip=await JSZip.loadAsync(bytes),ole=before.objects[1].ole,s=inspectOle(ole),pref=s.parsed.records.find(n=>n.type===18),native=Buffer.from(s.native);
 native[s.header.length+pref.start+1]=1;const unsupported=wrapNative(native,ole);zip.file(before.objects[1].path,unsupported);
 const input=await zip.generateAsync({type:'nodebuffer'}),plan=await preflightTypography(input,{typography:{fullSize:18}});
 assert.equal(plan.summary.ready,2);assert.equal(plan.targets[1].status,'skipped');assert.match(plan.targets[1].reason,/EQN_PREFS/);
 const result=await inspectDocx((await applyTypography(input,plan)).buffer);assert.deepEqual(result.objects[1].ole,unsupported);
});

test('shared source OLE and preview parts are cloned so an unselected occurrence stays unchanged',async()=>{
 const bytes=await sourcePromise,input=await mutateDocument(bytes,async(doc,zip)=>{
  const xml=await zip.file('word/_rels/document.xml.rels').async('string');zip.file('word/_rels/document.xml.rels',xml.replace('embeddings/oleObject2.bin','embeddings/oleObject1.bin').replace('media/image2.png','media/image1.png'));
 });
 const before=await inspectDocx(input);assert.equal(before.objects[0].path,before.objects[1].path);
 const plan=await preflightTypography(input,{indices:[0],typography:{fullSize:22}}),after=await inspectDocx((await applyTypography(input,plan)).buffer);
 assert.notEqual(after.objects[0].path,after.objects[1].path);assert.deepEqual(after.objects[1].ole,before.objects[1].ole);
 assert.deepEqual(await after.zip.file(before.objects[0].path).async('nodebuffer'),before.objects[0].ole);
});

test('document presets persist a declared patch for future equations without silently styling existing ones',async()=>{
 const bytes=await sourcePromise,preset={name:'Synthetic thesis style',scope:'new-equations',typography:{fullSize:15,sizes:{1:{unit:'%',value:60}},styles:{3:{font:'Times New Roman',style:2}}}};
 const plan=await preflightTypography(bytes,{indices:[],preset});assert.equal(plan.summary.selected,0);assert.equal(plan.presetChanged,true);
 const result=await applyTypography(bytes,plan),read=await readTypographyPreset(result.buffer);
 assert.equal(read.name,preset.name);assert.equal(read.scope,'new-equations');assert.deepEqual(read.typography,normalizeTypographyPatch(preset.typography));
 assert.deepEqual((await inspectDocx(result.buffer)).objects.map(o=>o.nativeSha256),(await inspectDocx(bytes)).objects.map(o=>o.nativeSha256));
 const again=await preflightTypography(result.buffer,{indices:[],preset});assert.equal(again.presetChanged,false);assert.deepEqual((await applyTypography(result.buffer,again)).buffer,result.buffer);
 const clear=await preflightTypography(result.buffer,{indices:[],preset:null});assert.equal(await readTypographyPreset((await applyTypography(result.buffer,clear)).buffer),null);
});

test('new-copy output refuses the original, existing files, hard links and symlinks',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'el-typography-'));
 try{
  const input=join(dir,'source.docx'),output=join(dir,'copy.docx'),bytes=await sourcePromise;await writeFile(input,bytes);
  const plan=await preflightTypography(input,{indices:[0],typography:{fullSize:13}});
  await assert.rejects(applyTypography(input,plan,{output:input}),/new copy/);
  await link(input,join(dir,'hard.docx'));await symlink(input,join(dir,'sym.docx'));
  await assert.rejects(applyTypography(input,plan,{output:join(dir,'hard.docx')}),/exist/i);await assert.rejects(applyTypography(input,plan,{output:join(dir,'sym.docx')}),/new copy|exist/i);
  const result=await applyTypography(input,plan,{output});assert.equal(result.report.path,output);assert.deepEqual(await readFile(input),bytes);assert.deepEqual(await readFile(output),result.buffer);
  await assert.rejects(applyTypography(input,plan,{output}),/exist/i);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('tracked equations are skipped and malformed batch scopes are rejected',async()=>{
 const bytes=await sourcePromise,input=await mutateDocument(bytes,doc=>{
  const object=doc.getElementsByTagNameNS(NS.o,'OLEObject')[0],run=object.parentNode.parentNode,ins=doc.createElementNS(NS.w,'w:ins');run.parentNode.replaceChild(ins,run);ins.appendChild(run);
 });
 const plan=await preflightTypography(input,{indices:[0],typography:{fullSize:20}});assert.equal(plan.targets[0].status,'skipped');assert.match(plan.targets[0].reason,/Tracked/);
 assert.deepEqual((await applyTypography(input,plan)).buffer,input);
 for(const indices of [[0,0],[-1],[3],['0']])await assert.rejects(preflightTypography(bytes,{indices,typography:{fullSize:12}}),/indices/);
 await assert.rejects(preflightTypography(bytes,{indices:[0],typography:{fullSize:0}}),/size range/);
 await assert.rejects(preflightTypography(bytes,{indices:[],preset:{scope:'all-equations',typography:{fullSize:12}}}),/future equations/);
});

test('protected and signed packages are rejected before any copy mutation',async()=>{
 const bytes=await sourcePromise,protectedZip=await JSZip.loadAsync(bytes);
 protectedZip.file('word/settings.xml',(await protectedZip.file('word/settings.xml').async('string')).replace('</w:settings>','<w:documentProtection w:enforcement="1"/></w:settings>'));
 await assert.rejects(preflightTypography(await protectedZip.generateAsync({type:'nodebuffer'}),{typography:{fullSize:18}}),/Protected/);
 const signed=await JSZip.loadAsync(bytes);signed.file('_xmlsignatures/sig1.xml','<Signature/>');
 await assert.rejects(preflightTypography(await signed.generateAsync({type:'nodebuffer'}),{typography:{fullSize:18}}),/Signed/);
});

const requests=()=>nativeRendererStats().helperRequests;
test('repeat preflights reuse raw images only for the same source and normalized request',async()=>{
 const input=await sourcePromise,options={indices:[1,0],typography:{fullSize:14}};
 const plan=await preflightTypography(input,options),start=requests();
 plan.targets[0].preview.width=0;
 const again=await preflightTypography(Buffer.from(input),{...options,indices:[0,1]});
 assert.equal(again.planSha256,plan.planSha256);
 assert.ok(again.targets[0].preview.width>0);
 await applyTypography(input,again);
 assert.equal(requests(),start);
 await preflightTypography(input,{...options,typography:{fullSize:15}});
 assert.equal(requests()-start,2);
 const changed=await mutateDocument(input,doc=>doc.documentElement.setAttribute('data-test','another source'));
 await preflightTypography(changed,{...options,typography:{fullSize:15}});
 assert.equal(requests()-start,4);
});

test('post-patch Native identity separates fonts, sizes and spacing but preserves each OLE companion',async()=>{
 const latex='x_i+y',base=makeNewOle(latex),{cfb}=inspectOle(base);
 CFB.utils.cfb_add(cfb,'Private companion',Buffer.from('occurrence two'));
 const privateOle=Buffer.from(CFB.write(cfb,{type:'buffer'}));
 const variants=[base,privateOle,makeNewOle(latex,{styles:{3:{font:'Arial'}}}),
  makeNewOle(latex,{sizes:{1:{unit:'%',value:85}}}),makeNewOle(latex,{spaces:{0:{unit:'%',value:175}}})];
 const input=await createDocx(variants.map(ole=>({ole})),{fragment:true});
 const start=requests(),plan=await preflightTypography(input,{typography:{fullSize:14}});
 assert.equal(plan.summary.ready,5);
 assert.equal(new Set(plan.targets.map(t=>t.afterNativeSha256)).size,4);
 const result=await applyTypography(input,plan);
 assert.equal(requests()-start,4);
 const {objects,zip}=await inspectDocx(result.buffer);
 for(const [i,o]of objects.entries()){
  assert.deepEqual(companions(o.ole),companions(variants[i]));
  assert.equal(o.nativeSha256,plan.targets[i].afterNativeSha256);
  assert.deepEqual(await zip.file(o.imagePath).async('nodebuffer'),(await renderNative(o.ole)).png);
 }
});

test('batch allocations skip existing IDs and both kinds of part without consuming gaps',async()=>{
 const input=await mutateDocument(await sourcePromise,async(_doc,zip)=>{
  const part='word/_rels/document.xml.rels',rels=await zip.file(part).async('string');
  zip.file(part,rels.replace('</Relationships>',[1,3].map(i=>'<Relationship Id="rELTypography'+i+'" Type="'+NS.r+'/image" Target="media/image1.png"/>').join('')+'</Relationships>'));
  zip.file('word/media/elTypography1.png','original image');
  zip.file('word/embeddings/elTypography3.bin','original embedding');
 });
 const plan=await preflightTypography(input,{typography:{fullSize:14}});
 const {objects,zip}=await inspectDocx((await applyTypography(input,plan)).buffer);
 assert.deepEqual(objects.map(o=>o.imagePath),[2,4,5].map(i=>'word/media/elTypography'+i+'.png'));
 assert.deepEqual(objects.map(o=>o.path),[2,4,5].map(i=>'word/embeddings/elTypography'+i+'.bin'));
 assert.deepEqual(objects.flatMap(o=>[o.image,o.element].map(n=>n.getAttributeNS(NS.r,'id'))),[2,4,5,6,7,8].map(i=>'rELTypography'+i));
 assert.equal(await zip.file('word/media/elTypography1.png').async('string'),'original image');
 assert.equal(await zip.file('word/embeddings/elTypography3.bin').async('string'),'original embedding');
 const conflict=await JSZip.loadAsync(input),name='[Content_Types].xml';
 conflict.file(name,(await conflict.file(name).async('string')).replace('</Types>','<Override PartName="/word/media/elTypography2.png" ContentType="image/jpeg"/></Types>'));
 const bytes=await conflict.generateAsync({type:'nodebuffer'});
 await assert.rejects(applyTypography(bytes,await preflightTypography(bytes,plan.options)),/Conflicting package content type/);
});

test('OPC allocation folds ASCII case for both ZIP parts and content type overrides',async()=>{
 const types='[Content_Types].xml',oldParts=['word/media/ELTYPOGRAPHY1.png','word/embeddings/ELTYPOGRAPHY1.bin','word/EMBEDDINGS/ElTypography2.bin'];
 const input=await mutateDocument(await sourcePromise,async(_doc,zip)=>{
  for(const name of oldParts)zip.file(name,'keep '+name);
  zip.file(types,(await zip.file(types).async('string')).replace('/word/settings.xml','/WORD/SETTINGS.xml')
   .replace('</Types>','<Override PartName="/Word/Media/ELTYPOGRAPHY3.PNG" ContentType="image/png"/></Types>'));
 });
 const options={indices:[0],preset:{name:'Larger',typography:{fullSize:18}}};
 const {buffer}=await applyTypography(input,await preflightTypography(input,options));
 const {objects,zip}=await inspectDocx(buffer);
 assert.equal(objects[0].imagePath,'word/media/elTypography3.png');
 assert.equal(objects[0].path,'word/embeddings/elTypography3.bin');
 for(const name of oldParts)assert.equal(await zip.file(name).async('string'),'keep '+name);
 const names=Object.keys(zip.files).filter(name=>!zip.files[name].dir);
 const overrides=Array.from(parseDocxXml(await zip.file(types).async('string')).getElementsByTagName('Override'),n=>n.getAttribute('PartName'));
 for(const paths of [names,overrides])assert.equal(new Set(paths.map(p=>p.toLowerCase())).size,paths.length);
 assert.ok(overrides.includes('/WORD/SETTINGS.xml'));
 assert.ok(overrides.includes('/Word/Media/ELTYPOGRAPHY3.PNG'));
 assert.match(await flatOpc(buffer),/pkg:name="\/word\/settings.xml" pkg:contentType="application\/vnd.openxmlformats-officedocument.wordprocessingml.settings\+xml"/);
 const conflict=await JSZip.loadAsync(input);
 conflict.file(types,(await conflict.file(types).async('string')).replace('ELTYPOGRAPHY3.PNG" ContentType="image/png','ELTYPOGRAPHY3.PNG" ContentType="image/jpeg'));
 const bytes=await conflict.generateAsync({type:'nodebuffer'});
 await assert.rejects(applyTypography(bytes,await preflightTypography(bytes,options)),/Conflicting package content type/);
});

test('ambiguous OPC inputs fail closed, and replacement avoids mixed-case nativeBridge parts',async()=>{
 const zip=await JSZip.loadAsync(await sourcePromise);
 zip.file('word/media/NATIVEBRIDGE1.PNG','keep');
 const bytes=await zip.generateAsync({type:'nodebuffer'});
 const after=await inspectDocx(await replaceDocxEquation(bytes,0,'x+y'));
 assert.equal(after.objects[0].imagePath,'word/media/nativeBridge2.png');
 assert.equal(await after.zip.file('word/media/NATIVEBRIDGE1.PNG').async('string'),'keep');
 zip.file('word/media/nativeBridge1.png','already ambiguous');
 const input=await zip.generateAsync({type:'nodebuffer'});
 const plan=await preflightTypography(input,{indices:[0],typography:{fullSize:18}});
 await assert.rejects(applyTypography(input,plan),/Duplicate package part name/);
});

const complexFormula=i=>'f_{'+i+'}(x)=\\sum_{k=1}^{n}\\frac{x_k^2+1}{\\sqrt{1+k^2}}+\\int_0^1\\frac{a^2+b^2}{1+x^2}dx+\\sqrt{a+b}';
test('over-budget preflight keeps the FIFO tail and apply rerenders only evicted PNGs',async()=>{
 const equations=Array.from({length:52},(_,i)=>({latex:complexFormula(i)}));
 const input=await createDocx(equations,{fragment:true});
 const plan=await preflightTypography(input,{typography:{fullSize:36}});
 assert.equal(plan.summary.ready,equations.length);
 const start=requests(),{buffer}=await applyTypography(input,plan),misses=requests()-start;
 const {objects,zip}=await inspectDocx(buffer);
 const lengths=[];
 for(const object of objects)lengths.push((await zip.file(object.imagePath).async('nodebuffer')).length);
 let remaining=lengths.reduce((a,b)=>a+b,0),evicted=0;
 while(remaining>8*1024*1024)remaining-=lengths[evicted++];
 assert.ok(evicted>0&&evicted<objects.length,'fixture should exceed the cache budget');
 assert.equal(misses,evicted);
});

// Opt in to the long-document measurements without putting timing thresholds
// in the normal suite. Fixture creation warms glyphs and is outside the timer.
if(process.env.EQUATIONLAB_TYPOGRAPHY_BENCH==='1')for(const count of [160,500]){
 test('14 pt batch benchmark, '+count+' numbered equations',async t=>{
  const equations=Array.from({length:count},(_,i)=>({
   latex:count===160?complexFormula(i%10):'x_{'+i+'}+y='+i,
   layout:{mode:'numbered-right',bookmarkId:i+1,bookmarkName:'ZEqnNum'+(100000+i)}
  }));
  const input=await mutateDocument(await createDocx(equations,{fragment:true,numberingFamily:'mathtype',references:equations.map((_,target)=>({target}))}),()=>{});
  const expected=count===160?10:500;
  for(let round=1;round<=3;round++){
   // Displace the last plan so every timed run starts without its previews.
   await preflightTypography(await sourcePromise,{indices:[],typography:{fullSize:14}});
   global.gc?.();
   const start=requests(),t0=performance.now(),plan=await preflightTypography(input,{typography:{fullSize:14}}),t1=performance.now();
   const {buffer}=await applyTypography(input,JSON.parse(JSON.stringify(plan))),t2=performance.now();
   const calls=requests()-start;
   t.diagnostic(JSON.stringify({round,preflightMs:t1-t0,applyMs:t2-t1,totalMs:t2-t0,calls,maxRSSKiB:process.resourceUsage().maxRSS,plan:plan.planSha256}));
   assert.equal(plan.summary.ready,count);
   assert.equal(calls,expected);
   if(round!==3)continue;
   const {objects,zip}=await inspectDocx(buffer),lengths=new Map();
   for(const object of objects){
    assert.equal(object.nativeSha256,plan.targets[object.index].afterNativeSha256);
    assert.equal(object.layout.referenceCount,1);
    if(!lengths.has(object.nativeSha256))lengths.set(object.nativeSha256,(await zip.file(object.imagePath).async('nodebuffer')).length);
   }
   assert.equal(lengths.size,expected);
   t.diagnostic('Unique PNG bytes '+[...lengths.values()].reduce((sum,n)=>sum+n,0));
  }
 });
}
