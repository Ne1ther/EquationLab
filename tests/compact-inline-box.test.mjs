import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import JSZip from 'jszip';
import sharp from 'sharp';
import {DOMParser,XMLSerializer} from '@xmldom/xmldom';
import {makeNewOle} from '../src/new-formula.mjs';
import {renderNative,nativePdf,nativeRendererStats} from '../src/font-renderer.mjs';
import {createDocx,editDocx,editDocxBatch,replaceDocxEquation,inspectDocx,NS} from '../src/document.mjs';
import {isInlineEquationObject,preflightTypography,applyTypography} from '../src/document-typography.mjs';
import {readTypography} from '../src/typography-native.mjs';

function parseXml(text){
 return new DOMParser().parseFromString(text,'application/xml');
}

function shapeDims(shape){
 const style=shape.getAttribute('style')??'';
 const w=Number(/width\s*:\s*(\d+(?:\.\d+)?)pt/i.exec(style)?.[1]);
 const h=Number(/height\s*:\s*(\d+(?:\.\d+)?)pt/i.exec(style)?.[1]);
 return {width:w,height:h};
}

function runPositionVal(object){
 const container=object.element.parentNode,run=container.parentNode;
 const rPr=Array.from(run.childNodes).find(n=>n.nodeType===1&&n.namespaceURI===NS.w&&n.localName==='rPr');
 const pos=Array.from(rPr?.childNodes??[]).find(n=>n.nodeType===1&&n.namespaceURI===NS.w&&n.localName==='position');
 return pos?Number(pos.getAttributeNS(NS.w,'val')):0;
}

async function mutateDocxXml(bytes,mutator){
 const zip=await JSZip.loadAsync(bytes);
 const doc=parseXml(await zip.file('word/document.xml').async('string'));
 mutator(doc);
 zip.file('word/document.xml',new XMLSerializer().serializeToString(doc));
 return zip.generateAsync({type:'nodebuffer'});
}

test('renderNative compactInline compresses inline formulas below 15 pt without altering default rendering',async()=>{
 for(const latex of ['x','x_i','a^2','x_i^2']){
  const ole=makeNewOle(latex);
  const standardDefault=await renderNative(ole);
  const standardExplicit=await renderNative(ole,{compactInline:false});
  const compact=await renderNative(ole,{compactInline:true});

  assert.equal(standardDefault.width,standardExplicit.width);
  assert.equal(standardDefault.height,standardExplicit.height);
  assert.equal(standardDefault.depth,standardExplicit.depth);

  assert.ok(compact.height<15,`${latex} compact height ${compact.height} pt should be < 15 pt`);
  assert.ok(compact.height<standardDefault.height,`${latex} compact height should be smaller than standard ${standardDefault.height} pt`);
  assert.ok(compact.depth>=0.5,`${latex} compact depth ${compact.depth} pt should include 0.5 pt padV`);
  assert.ok(compact.width>=2&&compact.png.length>0);
 }

 const xCompact=await renderNative(makeNewOle('x'),{compactInline:true});
 const xiCompact=await renderNative(makeNewOle('x_i'),{compactInline:true});
 assert.ok(xiCompact.depth>xCompact.depth,'subscript formula should have greater baseline depth than plain x');

 const pdfStandard=await nativePdf(makeNewOle('x_i'),{forWord:true});
 const pdfCompact=await nativePdf(makeNewOle('x_i'),{forWord:true,compactInline:true});
 assert.ok(pdfCompact.height<pdfStandard.height,'nativePdf compactInline should shrink PDF height');
});

test('isInlineEquationObject accurately distinguishes inline prose, EquationLab inline, standalone, centered, and numbered equations',async()=>{
 // Build a document with 6 equations, then shape their paragraphs to test every case:
 // 0: Normal prose paragraph (text + equation) -> inline = true
 // 1: EquationLab inline paragraph -> inline = true
 // 2: Normal paragraph with only 1 equation + vanished text + instrText -> inline = false
 // 3: Centered Normal paragraph -> inline = false
 // 4: EquationLab display -> inline = false
 // 5: EquationLab numbered-right -> inline = false
 // 6 & 7: Normal paragraph with two equations and no prose (uncentered, unnumbered) -> inline = true
 const base=await createDocx([
  {latex:'x',layout:{mode:'inline'}},
  {latex:'y',layout:{mode:'inline'}},
  {latex:'a+b',layout:{mode:'inline'}},
  {latex:'c+d',layout:{mode:'inline'}},
  {latex:'e+f',layout:{mode:'display'}},
  {latex:'g+h',layout:{mode:'numbered-right'}},
  {latex:'u',layout:{mode:'inline'}},
  {latex:'v',layout:{mode:'inline'}}
 ],{fragment:true});

 const mutated=await mutateDocxXml(base,doc=>{
  const body=doc.getElementsByTagNameNS(NS.w,'body')[0];
  const paragraphs=Array.from(body.childNodes).filter(n=>n.nodeType===1&&n.localName==='p');
  const stripPStyle=p=>{
   const pPr=Array.from(p.childNodes).find(n=>n.nodeType===1&&n.localName==='pPr');
   if(pPr)p.removeChild(pPr);
  };

  // 0: Normal prose paragraph with visible text
  stripPStyle(paragraphs[0]);
  const rProse=doc.createElementNS(NS.w,'w:r');
  const tProse=doc.createElementNS(NS.w,'w:t');
  tProse.textContent='令 ';
  rProse.appendChild(tProse);
  paragraphs[0].insertBefore(rProse,paragraphs[0].firstChild);

  // 1: Keep as EquationLab inline paragraph

  // 2: Normal standalone equation + vanished text + instrText (not prose!)
  stripPStyle(paragraphs[2]);
  const rHidden=doc.createElementNS(NS.w,'w:r');
  const rPrHidden=doc.createElementNS(NS.w,'w:rPr');
  rPrHidden.appendChild(doc.createElementNS(NS.w,'w:vanish'));
  rHidden.appendChild(rPrHidden);
  const tHidden=doc.createElementNS(NS.w,'w:t');
  tHidden.textContent='Hidden marker';
  rHidden.appendChild(tHidden);
  paragraphs[2].appendChild(rHidden);
  const rInstr=doc.createElementNS(NS.w,'w:r');
  const instr=doc.createElementNS(NS.w,'w:instrText');
  instr.textContent=' PRIVATE ';
  rInstr.appendChild(instr);
  paragraphs[2].appendChild(rInstr);

  // 3: Centered Normal paragraph
  stripPStyle(paragraphs[3]);
  const pPrCenter=doc.createElementNS(NS.w,'w:pPr');
  const jcCenter=doc.createElementNS(NS.w,'w:jc');
  jcCenter.setAttributeNS(NS.w,'w:val','center');
  pPrCenter.appendChild(jcCenter);
  paragraphs[3].insertBefore(pPrCenter,paragraphs[3].firstChild);

  // 4: Keep EquationLab display
  // 5: Keep EquationLab numbered-right (note: createDocx inserts a chapterBreak paragraph before numbered-right!)
  const p6=paragraphs[paragraphs.length-2];
  const p7=paragraphs[paragraphs.length-1];
  stripPStyle(p6);
  stripPStyle(p7);
  // Move equation run from p7 into p6 so p6 has two equations and no prose
  for(const child of Array.from(p7.childNodes))p6.appendChild(child);
  body.removeChild(p7);
 });

 const inspected=await inspectDocx(mutated);
 assert.equal(inspected.objects.length,8);
 assert.equal(inspected.objects[0].layout.mode,'unknown');
 assert.equal(isInlineEquationObject(inspected.objects[0]),true,'Normal prose paragraph should be inline');
 assert.equal(inspected.objects[1].layout.mode,'inline');
 assert.equal(isInlineEquationObject(inspected.objects[1]),true,'EquationLab inline should be inline');
 assert.equal(inspected.objects[2].layout.mode,'unknown');
 assert.equal(isInlineEquationObject(inspected.objects[2]),false,'Standalone Normal paragraph with only hidden text/instrText should NOT be inline');
 assert.equal(inspected.objects[3].layout.mode,'unknown');
 assert.equal(isInlineEquationObject(inspected.objects[3]),false,'Centered Normal paragraph should NOT be inline');
 assert.equal(inspected.objects[4].layout.mode,'display');
 assert.equal(isInlineEquationObject(inspected.objects[4]),false,'Display equation should NOT be inline');
 assert.equal(inspected.objects[5].layout.mode,'numbered-right');
 assert.equal(isInlineEquationObject(inspected.objects[5]),false,'Numbered equation should NOT be inline');
 assert.equal(isInlineEquationObject(inspected.objects[6]),true,'Multiple equations in uncentered unnumbered paragraph should be inline');
 assert.equal(isInlineEquationObject(inspected.objects[7]),true,'Second equation in uncentered unnumbered paragraph should be inline');
 const edits=inspected.objects.map(o=>({index:o.index,expectedNativeSha256:o.nativeSha256,latex:'x_j'}));
 const changed=await editDocxBatch(mutated,edits,{compactInline:true});
 assert.deepEqual((await inspectDocx(changed.bytes)).objects.map(o=>shapeDims(o.shape).height),[11,11,18,18,18,18,11,11]);
});

test('inline paragraphs respect style precedence and require a reliable classification',async()=>{
 const zip=await JSZip.loadAsync(await createDocx([{latex:'x_i'}],{fragment:true}));
 const xml=await zip.file('word/document.xml').async('string');
 const styles=await zip.file('word/styles.xml').async('string');
 const center='<w:jc w:val="center"/>',left='<w:jc w:val="left"/>';
 const style=(name,props,base='',flags='')=>'<w:style w:type="paragraph" w:styleId="'+name+'" '+flags+'>'+
  (base?'<w:basedOn w:val="'+base+'"/>':'')+'<w:pPr>'+props+'</w:pPr></w:style>';
 const use=name=>'<w:pStyle w:val="'+name+'"/>';
 zip.file('word/styles.xml',styles.replace('</w:docDefaults>','<w:pPrDefault><w:pPr>'+center+'</w:pPr></w:pPrDefault></w:docDefaults>')
  .replace('</w:styles>',style('Base',center)+style('Default','', 'Base','w:default="1"')+style('Derived',left,'Base')+
   style('Cycle',left,'Cycle')+style('List','<w:numPr/>','Derived')+style('ByDefaults','')+'</w:styles>'));
 for(const [properties,expected] of [
  ['',false],[left,true],[use('ByDefaults'),false],[use('Derived'),true],[use('Derived')+center,false],
  [use('Cycle'),false],[use('List'),false],[use('Missing'),false]
 ]){
  zip.file('word/document.xml',xml.replace(/<w:pPr>.*?<\/w:pPr>/,'<w:pPr>'+properties+'</w:pPr><w:r><w:t>Let </w:t></w:r>'));
  const bytes=await zip.generateAsync({type:'nodebuffer'});
  const {objects:[row]}=await inspectDocx(bytes);
  assert.equal(isInlineEquationObject(row),expected,properties);
  const changed=await replaceDocxEquation(bytes,0,'x_j',{compactInline:true});
  assert.equal(shapeDims((await inspectDocx(changed)).objects[0].shape).height,expected?11:18,properties);
 }
 assert.equal(isInlineEquationObject({layout:{mode:'inline'}}),false,'missing classification in a projected snapshot');
});

test('standalone compactInline batch preflight & apply compacts inline equations, preserves OLE bytes, skips non-inline, and is idempotent',async()=>{
 const base=await createDocx([
  {latex:'x_i',layout:{mode:'inline'}},
  {latex:'a^2',layout:{mode:'display'}},
  {latex:'x_i^2',layout:{mode:'numbered-right'}}
 ],{fragment:true});

 // Turn eq 0 into a Normal prose paragraph to test real-world legacy Word documents
 const input=await mutateDocxXml(base,doc=>{
  const p0=doc.getElementsByTagNameNS(NS.w,'p')[0];
  const pPr=Array.from(p0.childNodes).find(n=>n.nodeType===1&&n.localName==='pPr');
  if(pPr)p0.removeChild(pPr);
  const r=doc.createElementNS(NS.w,'w:r');
  const t=doc.createElementNS(NS.w,'w:t');
  t.textContent='其中变量 ';
  r.appendChild(t);
  p0.insertBefore(r,p0.firstChild);
 });

 const before=await inspectDocx(input);
 const beforeDims0=shapeDims(before.objects[0].shape);
 const beforeDims1=shapeDims(before.objects[1].shape);
 const beforeDims2=shapeDims(before.objects[2].shape);

 const plan=await preflightTypography(input,{indices:[0,1,2],compactInline:true});
 assert.equal(plan.options.compactInline,true);
 assert.equal(plan.options.typography,undefined);
 assert.equal(plan.summary.ready,1);
 assert.equal(plan.summary.unchanged,2);
 assert.equal(plan.summary.skipped,0);
 assert.equal(plan.targets[0].status,'ready');
 assert.equal(plan.targets[0].afterNativeSha256,before.objects[0].nativeSha256);
 assert.equal(plan.targets[1].status,'unchanged');
 assert.equal(plan.targets[1].reason,'Equation is not inline');
 assert.equal(plan.targets[1].reasonMessages.zh,'非行内公式，保留原有留白。');
 assert.equal(plan.targets[2].status,'unchanged');
 assert.equal(plan.targets[2].reason,'Equation is not inline');

 const {buffer,report}=await applyTypography(input,JSON.parse(JSON.stringify(plan)));
 assert.equal(report.changed,true);
 assert.equal(report.ready,1);
 assert.equal(report.unchanged,2);

 const after=await inspectDocx(buffer);
 const compactExpected=await renderNative(before.objects[0].ole,{compactInline:true});
 const afterDims0=shapeDims(after.objects[0].shape);
 const afterDims1=shapeDims(after.objects[1].shape);
 const afterDims2=shapeDims(after.objects[2].shape);

 assert.ok(afterDims0.height<beforeDims0.height,'inline equation height should shrink');
 assert.ok(Math.abs(afterDims0.height-compactExpected.height)<0.05);
 assert.ok(Math.abs(afterDims0.width-compactExpected.width)<0.05);
 assert.equal(runPositionVal(after.objects[0]),-Math.round(compactExpected.depth*2));
 assert.deepEqual(after.objects[0].ole,before.objects[0].ole,'OLE bytes must remain identical');
 assert.equal(after.objects[0].nativeSha256,before.objects[0].nativeSha256);

 // Display and numbered equations remain untouched
 assert.deepEqual(afterDims1,beforeDims1);
 assert.deepEqual(afterDims2,beforeDims2);

 // Second pass is strictly idempotent
 const secondPlan=await preflightTypography(buffer,{indices:[0,1,2],compactInline:true});
 assert.equal(secondPlan.summary.ready,0);
 assert.equal(secondPlan.summary.unchanged,3);
 assert.equal(secondPlan.targets[0].reason,'Inline spacing is already compact');
 assert.equal(secondPlan.targets[0].reasonMessages.zh,'此行内公式已是紧凑盒尺寸。');
 const secondApply=await applyTypography(buffer,secondPlan);
 assert.equal(secondApply.report.changed,false);
 assert.deepEqual(secondApply.buffer,buffer);
});

test('combined typography + compactInline changes size and compacts only inline equations (including matching-OLE inline)',async()=>{
 const input=await createDocx([
  {latex:'x_i',layout:{mode:'inline'}},
  {latex:'x_i',layout:{mode:'display'}}
 ],{fragment:true});

 // 1. Same fullSize (12 pt) + compactInline: inline is still ready (needs box compaction), display is unchanged
 const sameSizePlan=await preflightTypography(input,{indices:[0,1],typography:{fullSize:12},compactInline:true});
 assert.equal(sameSizePlan.targets[0].status,'ready');
 assert.equal(sameSizePlan.targets[1].status,'unchanged');

 // 2. New fullSize (14 pt) + compactInline: both ready, inline gets compact box, display gets standard +2pt box
 const plan=await preflightTypography(input,{indices:[0,1],typography:{fullSize:14},compactInline:true});
 assert.equal(plan.summary.ready,2);
 const {buffer}=await applyTypography(input,plan);
 const after=await inspectDocx(buffer);
 assert.equal(readTypography(after.objects[0].ole).sizes[0].value,'14');
 assert.equal(readTypography(after.objects[1].ole).sizes[0].value,'14');

 const expectedInline=await renderNative(after.objects[0].ole,{compactInline:true});
 const expectedDisplay=await renderNative(after.objects[1].ole,{compactInline:false});
 const dims0=shapeDims(after.objects[0].shape);
 const dims1=shapeDims(after.objects[1].shape);
 assert.ok(Math.abs(dims0.height-expectedInline.height)<0.05);
 assert.ok(Math.abs(dims1.height-expectedDisplay.height)<0.05);
 assert.ok(dims0.height<dims1.height,'inline equation should have tighter box than identical display equation');

 // Re-running the exact same combined plan is idempotent
 const again=await preflightTypography(buffer,{indices:[0,1],typography:{fullSize:14},compactInline:true});
 assert.equal(again.summary.ready,0);
 assert.equal(again.summary.unchanged,2);
});

test('shared raw previews fit each column, paragraph indent and baseline independently',async()=>{
 const latex='f(x)=\\sum_{k=1}^{n}\\frac{x_k^2+1}{\\sqrt{1+k^2}}+\\int_0^1\\frac{a^2+b^2}{1+x^2}dx+\\sqrt{a+b}';
 const base=await createDocx(['inline','inline','display','display'].map((mode,i)=>({
  latex,layout:{mode,rightIndentTwips:i===1?7000:i===3?1000:0}
 })),{fragment:true});
 const bytes=await mutateDocxXml(base,doc=>{
  const section=doc.getElementsByTagNameNS(NS.w,'sectPr')[0];
  doc.getElementsByTagNameNS(NS.w,'pPr')[2].appendChild(section.cloneNode(true));
  const cols=doc.createElementNS(NS.w,'w:cols');
  cols.setAttributeNS(NS.w,'w:num','2');cols.setAttributeNS(NS.w,'w:space','720');section.appendChild(cols);
 });
 const options={typography:{fullSize:14},compactInline:true};
 const calls=()=>nativeRendererStats().helperRequests,start=calls();
 const plan=await preflightTypography(bytes,options);
 assert.equal(plan.summary.ready,4);
 assert.equal(calls()-start,2);
 const {buffer}=await applyTypography(bytes,JSON.parse(JSON.stringify(plan)));
 assert.equal(calls()-start,2);
 const {objects,zip}=await inspectDocx(buffer,{wordPreviewLimits:true});
 assert.deepEqual(objects.map(o=>o.wordPreview.widthTwips),[9026,2026,9026,3153]);
 assert.equal(new Set(objects.map(o=>o.nativeSha256)).size,1);
 for(const [i,object]of objects.entries()){
  const raw=await renderNative(object.ole,{compactInline:i<2});
  const scale=Math.min(1,object.wordPreview.widthTwips/20/raw.width);
  const {width,height,depth}=plan.targets[i].preview;
  assert.deepEqual([width,height,depth],[raw.width*scale,raw.height*scale,raw.depth*scale]);
  assert.deepEqual(shapeDims(object.shape),{width:Number(width.toFixed(3)),height:Number(height.toFixed(3))});
  assert.equal(runPositionVal(object),-Math.round(depth*2));
  assert.deepEqual(await zip.file(object.imagePath).async('nodebuffer'),raw.png);
 }
 const again=await preflightTypography(buffer,options);
 assert.equal(again.summary.unchanged,4);
 assert.deepEqual((await applyTypography(buffer,again)).buffer,buffer);
 // The last preflight displaced the first one. Cold apply must also deduplicate.
 const cold=calls();
 await applyTypography(bytes,plan);
 assert.equal(calls()-cold,2);
});

test('createDocx applies compactInline only to inline mode and never to display or numbered equations',async()=>{
 const equations=[
  {latex:'x_i',layout:{mode:'inline'}},
  {latex:'x_i',layout:{mode:'display'}},
  {latex:'x_i',layout:{mode:'numbered-right'}},
  {latex:'x_i',layout:{mode:'numbered-left'}}
 ];
 const standardDoc=await inspectDocx(await createDocx(equations,{fragment:true}));
 const compactDoc=await inspectDocx(await createDocx(equations,{fragment:true,compactInline:true}));

 const stdInline=shapeDims(standardDoc.objects[0].shape);
 const cmpInline=shapeDims(compactDoc.objects[0].shape);
 const expectedCompact=await renderNative(compactDoc.objects[0].ole,{compactInline:true});

 assert.ok(cmpInline.height<stdInline.height,'inline mode should use compact box when compactInline=true');
 assert.ok(Math.abs(cmpInline.height-expectedCompact.height)<0.05);
 assert.equal(runPositionVal(compactDoc.objects[0]),-Math.round(expectedCompact.depth*2));

 for(const idx of [1,2,3]){
  assert.deepEqual(shapeDims(compactDoc.objects[idx].shape),shapeDims(standardDoc.objects[idx].shape),`equation ${idx} (${equations[idx].layout.mode}) must stay standard`);
  assert.equal(runPositionVal(compactDoc.objects[idx]),runPositionVal(standardDoc.objects[idx]));
 }
});

test('desktop/document-tools.js supports compact-inline scope and attaches compactInline when enabled',async()=>{
 const script=await readFile(new URL('../desktop/document-tools.js',import.meta.url),'utf8');
 function makeContext(compactOn){
  const calls=[];
  const doc={path:'doc.docx',hasDocumentContext:true,documentIdentity:'id1',documentSnapshot:1,objects:[{index:0,nativeSha256:'h0'},{index:1,nativeSha256:'h1'}]};
  const c=vm.createContext({
   source:doc,selected:doc.objects[0],wordTicket:null,
   window:{desktopTypographySnapshot:()=>({fullSize:12}),getCompactInlineBox:()=>compactOn},
   $:()=>({value:'(#E1)'}),wordSourceUnavailable:()=>false,perform:fn=>fn(),message(){},
   native:async(action,payload)=>{
    calls.push({action,payload});
    if(action==='documentTypographyPreflight')return {schema:'plan',targets:[]};
    return {};
   }
  });
  vm.runInContext(script,c);
  return {c,calls};
 }

 const on=makeContext(true);
 await on.c.window.nativeDocumentTypographyPlan('compact-inline');
 const compactCall=on.calls.find(x=>x.action==='documentTypographyPreflight');
 assert.deepEqual(Array.from(compactCall.payload.options.indices),[0,1]);
 assert.equal(compactCall.payload.options.compactInline,true);
 assert.equal(compactCall.payload.options.typography,undefined);

 on.calls.length=0;
 await on.c.window.nativeDocumentTypographyPlan('all');
 const allOn=on.calls.find(x=>x.action==='documentTypographyPreflight');
 assert.equal(allOn.payload.options.compactInline,true);
 assert.equal(allOn.payload.options.typography.fullSize,12);

 const off=makeContext(false);
 await off.c.window.nativeDocumentTypographyPlan('all');
 const allOff=off.calls.find(x=>x.action==='documentTypographyPreflight');
 assert.equal(allOff.payload.options.compactInline,undefined);
 assert.equal(allOff.payload.options.typography.fullSize,12);
});

test('single edits keep a compact frame, respect explicit overrides and preserve unrelated Native',async()=>{
 const input=await createDocx([{latex:'x_i'},{latex:'x_i',compactInline:false},{latex:'y'}],{fragment:true,compactInline:true});
 const {objects}=await inspectDocx(input);
 const offset=objects[0].characters.find(c=>c.char==='i').offset;
 const expected=await renderNative(makeNewOle('x_j'),{compactInline:true});
 assert.ok(Math.abs(expected.height-11)<0.6);
 for(const [index,compactInline,compact] of [[0,undefined,true],[0,false,false],[1,true,true],[1,undefined,false]]){
  const bytes=await editDocx(input,index,{[offset]:'j'},{compactInline});
  const rows=(await inspectDocx(bytes)).objects;
  assert.equal(rows[index].latex,'x_{j}');
  assert.equal(shapeDims(rows[index].shape).height,compact?expected.height:18);
  for(const other of objects)if(other.index!==index)assert.equal(rows[other.index].nativeSha256,other.nativeSha256);
 }
 assert.deepEqual(await replaceDocxEquation(input,0,objects[0].latex),input);
 await assert.rejects(editDocx(input,0,{[offset]:'j'},{compactInline:'true'}),/compactInline/);
});

test('compact copies leave transparent pixels on all four edges of the stored formula image',async()=>{
 const samples=['x_i^2','\\sqrt{x_i+1}','\\frac{a+b}{x_j}','\\int_0^1 x^2\\,dx',
  '\\begin{bmatrix}a&b\\\\c&d\\end{bmatrix}','\\begin{aligned}x&=a\\\\[6pt]y&=b\\end{aligned}'];
 const input=await createDocx(samples.map(()=>({latex:'x_i'})),{fragment:true,compactInline:true});
 const {objects}=await inspectDocx(input);
 const edits=objects.map(o=>({index:o.index,expectedNativeSha256:o.nativeSha256,latex:samples[o.index]}));
 const after=await inspectDocx((await editDocxBatch(input,edits)).bytes);
 for(const row of after.objects){
  const compact=await renderNative(row.ole,{compactInline:true,raster:false});
  assert.equal(shapeDims(row.shape).height,compact.height);
  const png=await after.zip.file(row.imagePath).async('nodebuffer');
  const {data,info:{width,height}}=await sharp(png).extractChannel('alpha').raw().toBuffer({resolveWithObject:true});
  assert.ok(data.some(pixel=>pixel>0));
  for(let i=0;i<data.length;i++){
   if(i<width||i>=width*(height-1)||i%width===0||i%width===width-1)assert.equal(data[i],0,samples[row.index]+' at pixel '+i);
  }
 }
});

test('unlinked mixed-format static numbers and style-inherited equation tab stops stay at classic height',async()=>{
 const cases=[
  {label:'(1,1)',format:'(#C1,#E1)'},
  {label:'(1;1)',format:'(#C1;#E1)'},
  {label:'式（1）',format:'式（#E1）'},
  {label:'Eq. (2.1)',format:'Eq. (#C1.#E1)'},
  {label:'Equation Number 1',format:'Equation Number #E1'},
  {label:'(A)',format:'(#EA)',inheritTabs:true},
  {label:'Equation Number 1',format:'Equation Number #E1',inheritTabs:true},
 ];
 for(const side of ['numbered-left','numbered-right']){
  for(const {label,format,inheritTabs} of cases){
   const raw=await createDocx([{latex:'x_i',layout:{mode:side,numberFormat:format}}],{fragment:true});
   const zip=await JSZip.loadAsync(raw);
   let xml=await zip.file('word/document.xml').async('string');
   // Fully unlink SEQ complex fields, w:fldSimple wrappers, and bookmarks,
   // leaving only the static visible label run and numbered tab stops.
   xml=xml
    .replace(/<w:bookmarkStart[^/]*\/>|<w:bookmarkEnd[^/]*\/>/g,'')
    .replace(/<w:fldSimple[^>]*>([\s\S]*?)<\/w:fldSimple>/g,'$1')
    .replace(/<w:r[^>]*>(?:<w:rPr>[\s\S]*?<\/w:rPr>)?<w:fldChar[^>]*\/><\/w:r>/g,'')
    .replace(/<w:r[^>]*>(?:<w:rPr>[\s\S]*?<\/w:rPr>)?<w:instrText[^>]*>[\s\S]*?<\/w:instrText><\/w:r>/g,'');
   assert.ok(!/SEQ|fldSimple|fldChar|instrText|bookmarkStart/i.test(xml),`${side} ${label} must have all fields/bookmarks stripped`);
   if(inheritTabs){
    // Move the center+right tab stops out of direct pPr into a custom paragraph style to test style inheritance.
    const tabsMatch=xml.match(/<w:tabs>[\s\S]*?<\/w:tabs>/);
    assert.ok(tabsMatch,`${side} should contain w:tabs`);
    xml=xml.replace(tabsMatch[0],'').replace(/<w:pStyle w:val="[^"]*"\/>/,'<w:pStyle w:val="EqNumberedInherited"/>');
    let styles=await zip.file('word/styles.xml').async('string');
    styles=styles.replace('</w:styles>',`<w:style w:type="paragraph" w:styleId="EqNumberedInherited"><w:name w:val="EqNumberedInherited"/><w:basedOn w:val="Normal"/><w:pPr>${tabsMatch[0]}</w:pPr></w:style></w:styles>`);
    zip.file('word/styles.xml',styles);
   }
   zip.file('word/document.xml',xml);
   const doc=await zip.generateAsync({type:'nodebuffer'});
   const {objects}=await inspectDocx(doc);
   assert.equal(isInlineEquationObject(objects[0]),false,`${side} ${label} must not be classified as inline`);
   const offset=objects[0].characters.find(c=>c.char==='i').offset;
   const edited=await editDocx(doc,0,{[offset]:'j'},{compactInline:true});
   const after=(await inspectDocx(edited)).objects[0];
   assert.equal(shapeDims(after.shape).height,18,`${side} ${label} must stay classic 18pt`);
  }
 }
});
