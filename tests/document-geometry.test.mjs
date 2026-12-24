import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {DOMParser,XMLSerializer} from '@xmldom/xmldom';
import {createDocx,inspectDocx,arrangeDocx,replaceDocxEquation,editDocxBatch,NS} from '../src/document.mjs';
import {auditDocx} from '../src/document-audit.mjs';
import {documentGeometry} from '../src/document-geometry.mjs';
import {renderNative,alignWordPreviewBaseline,nativeRendererStats} from '../src/font-renderer.mjs';
import {wordPreviewBox} from '../src/word-preview.mjs';
import {applyTypography,preflightTypography} from '../src/document-typography.mjs';
import {windowsSymbol} from './helpers/math-font-profile.mjs';

const parse=xml=>new DOMParser().parseFromString(xml,'application/xml');
const serialize=node=>new XMLSerializer().serializeToString(node);
const nodes=(node,name)=>Array.from(node.getElementsByTagNameNS(NS.w,name));
const first=(node,name)=>nodes(node,name)[0];
const finalSection=body=>Array.from(body.childNodes).find(n=>n.namespaceURI===NS.w&&n.localName==='sectPr');
const paragraph=object=>{let node=object;while(node.localName!=='p')node=node.parentNode;return node;};
const section=(width=11906,left=1440,right=1440,gutter=0,extra='')=>`<w:sectPr><w:pgSz w:w="${width}" w:h="16838"/><w:pgMar w:top="1440" w:bottom="1440" w:left="${left}" w:right="${right}" w:gutter="${gutter}"/>${extra}</w:sectPr>`;
let base;
test.before(async()=>{base=await createDocx(['a','b','c','d'].map(latex=>({latex,layout:{mode:'numbered-right'}})),{fragment:true,references:[{target:0},{target:1},{target:2}]});});
async function fixture(change){
 const zip=await JSZip.loadAsync(base),doc=parse(await zip.file('word/document.xml').async('string'));
 const paragraphs=Array.from(doc.getElementsByTagNameNS(NS.o,'OLEObject')).map(paragraph),body=first(doc,'body');
 const insert=(parent,xml,before=null)=>parent.insertBefore(doc.importNode(parse(`<root xmlns:w="${NS.w}">${xml}</root>`).documentElement.firstChild,true),before);
 await change({zip,doc,paragraphs,body,insert});
 zip.file('word/document.xml',serialize(doc));return zip.generateAsync({type:'nodebuffer'});
}
function tabs(object){const p=paragraph(object.element);return nodes(first(p,'tabs'),'tab').filter(n=>n.getAttributeNS(NS.w,'val')!=='clear').map(n=>[n.getAttributeNS(NS.w,'val'),Number(n.getAttributeNS(NS.w,'pos'))]);}

test('copy arrangement uses each target section, landscape dimensions and equal column width without changing Native or references',async()=>{
 const source=await fixture(({paragraphs,body,insert})=>{
  first(paragraphs[0],'ind').setAttributeNS(NS.w,'w:left','720');first(paragraphs[0],'ind').setAttributeNS(NS.w,'w:start','720');first(paragraphs[0],'ind').setAttributeNS(NS.w,'w:right','360');first(paragraphs[0],'ind').setAttributeNS(NS.w,'w:end','360');
  insert(body,`<w:p><w:pPr>${section(11906,1800,1200,360)}</w:pPr></w:p>`,paragraphs[1]);
  insert(body,`<w:p><w:pPr>${section(16838,1440,1440,0).replace('<w:pgSz','<w:pgSz w:orient="landscape"')}</w:pPr></w:p>`,paragraphs[2]);
  first(paragraphs[2],'ind').setAttributeNS(NS.w,'w:left','200');first(paragraphs[2],'ind').setAttributeNS(NS.w,'w:start','200');first(paragraphs[2],'ind').setAttributeNS(NS.w,'w:right','300');first(paragraphs[2],'ind').setAttributeNS(NS.w,'w:end','300');
  body.replaceChild(insert(body.ownerDocument.createDocumentFragment(),section(12240,1080,1080,360,'<w:cols w:num="2" w:space="720"/>')),finalSection(body));
 });
 const before=await inspectDocx(source),unchanged=serialize(paragraph(before.objects[3].element));
 const output=await arrangeDocx(source,{indices:[0,1,2],layout:{mode:'numbered-left',widthTwips:9000}}),after=await inspectDocx(output);
 assert.deepEqual(after.objects.slice(0,3).map(tabs),[[['center',4453],['right',8186]],[['center',6979],['right',13958]],[['center',2200],['right',4200]]]);
 assert.deepEqual(after.objects.map(o=>[o.nativeSha256,o.layout.bookmarkName,o.layout.numberText,o.layout.referenceCount]),before.objects.map(o=>[o.nativeSha256,o.layout.bookmarkName,o.layout.numberText,o.layout.referenceCount]));
 assert.equal(serialize(paragraph(after.objects[3].element)),unchanged);
 assert.deepEqual(nodes(after.doc,'sectPr').map(serialize),nodes(before.doc,'sectPr').map(serialize));
 assert.deepEqual(nodes(after.doc,'fldSimple').filter(n=>/^REF /.test(n.getAttributeNS(NS.w,'instr'))).map(serialize),nodes(before.doc,'fldSimple').filter(n=>/^REF /.test(n.getAttributeNS(NS.w,'instr'))).map(serialize));
 for(const path of Object.keys(before.zip.files).filter(path=>!before.zip.files[path].dir&&!['word/document.xml','word/styles.xml'].includes(path)))assert.deepEqual(await after.zip.file(path).async('nodebuffer'),await before.zip.file(path).async('nodebuffer'),path);
});

test('Word previews fit both page axes, and copy arrangement resizes the picture, original extents and baseline together',async()=>{
 const row=Array.from({length:54},(_,index)=>`x_{${index+1}}`).join('+');
 const wide=`\\begin{matrix}${Array(20).fill(row).join('\\\\')}\\end{matrix}`;
 const input=await createDocx([{latex:wide},{latex:'y_2'}],{fragment:true}),before=await inspectDocx(input);
 const natural=await renderNative(before.objects[0].ole,{raster:false});
 const dimensions=object=>{
  const result=Object.fromEntries([...object.shape.getAttribute('style').matchAll(/(width|height):([\d.]+)pt/g)].map(([,key,value])=>[key,Number(value)]));
  return {...result,depth:-Number(first(paragraph(object.element),'position').getAttributeNS(NS.w,'val'))/2};
 };
 const wideBefore=dimensions(before.objects[0]);
 assert.ok(natural.width>600,'the native sample is wider than the default 451.3 pt body');
 assert.equal(wideBefore.width,451.3);
 assert.ok(Math.abs(wideBefore.width/wideBefore.height-natural.width/natural.height)<.001);
 const smallBefore=dimensions(before.objects[1]);
 const smallNatural=await renderNative(before.objects[1].ole,{raster:false});
 assert.equal(smallBefore.width,Number(smallNatural.width.toFixed(3)));
 assert.equal(smallBefore.height,Number(smallNatural.height.toFixed(3)));

 const xml=(await before.zip.file('word/document.xml').async('string')).replace('w:w="11906" w:h="16838"','w:w="7680" w:h="6480"');
 before.zip.file('word/document.xml',xml);
 const narrow=await before.zip.generateAsync({type:'nodebuffer'}),output=await arrangeDocx(narrow,{layout:{mode:'display'}});
 const after=await inspectDocx(output),fitted=dimensions(after.objects[0]),factor=fitted.width/wideBefore.width;
 assert.ok(fitted.width<=240&&fitted.height+fitted.depth<=156&&factor<1);
 assert.ok(Math.abs(fitted.height-wideBefore.height*factor)<.002);
 assert.ok(Math.abs(fitted.depth-wideBefore.depth*factor)<=.25);
 assert.equal(Number(after.objects[0].element.parentNode.getAttributeNS(NS.w,'dxaOrig')),Math.round(fitted.width*20));
 assert.equal(Number(after.objects[0].element.parentNode.getAttributeNS(NS.w,'dyaOrig')),Math.round(fitted.height*20));
 assert.deepEqual(dimensions(after.objects[1]),smallBefore);
 for(const [index,object] of after.objects.entries()){
  assert.deepEqual(object.ole,before.objects[index].ole);
  assert.deepEqual(await after.zip.file(object.imagePath).async('nodebuffer'),await before.zip.file(before.objects[index].imagePath).async('nodebuffer'));
 }
});

// Each story reuses the body OLE/PNG via its own relationships. Section breaks
// may explicitly select a story or inherit the previous section's selection.
async function storyFixture(sections,stories){
 const input=await createDocx([{latex:'a+b+c+d+e+f+g'}],{fragment:true});
 const zip=await JSZip.loadAsync(input),main='word/document.xml',rels='word/_rels/document.xml.rels';
 const xml=await zip.file(main).async('string'),paragraphXml=serialize(first(parse(xml),'p'));
 const links=await zip.file(rels).async('string');
 let relationships='',overrides='';
 for(const name of stories){
  const kind=name.startsWith('header')?'header':'footer',tag=kind==='header'?'hdr':'ftr';
  zip.file('word/'+name+'.xml','<w:'+tag+' xmlns:w="'+NS.w+'">'+paragraphXml+'</w:'+tag+'>');
  zip.file('word/_rels/'+name+'.xml.rels',links.replace(/<Relationship Id="r(?:Styles|Settings)"[^>]+\/>/g,''));
  relationships+='<Relationship Id="r'+name+'" Type="'+NS.r+'/'+kind+'" Target="'+(kind==='footer'?'/word/':'')+name+'.xml"/>';
  overrides+='<Override PartName="/word/'+name+'.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.'+kind+'+xml"/>';
 }
 zip.file(rels,links.replace('</Relationships>',relationships+'</Relationships>'));
 zip.file('[Content_Types].xml',(await zip.file('[Content_Types].xml').async('string')).replace('</Types>',overrides+'</Types>'));
 const breaks=sections.map((s,i)=>i===sections.length-1?s:'<w:p><w:pPr>'+s+'</w:pPr></w:p>').join('');
 zip.file(main,xml.replace(/<w:sectPr>[\s\S]*?<\/w:sectPr>/,breaks));
 return zip.generateAsync({type:'nodebuffer'});
}
const headerRef='<w:headerReference w:type="default" r:id="rheader1"/>';
const footerRef='<w:footerReference w:type="even" r:id="rfooter1"/>';
const storySection=(width,refs='')=>section(width,1200,1400,200).replace('<w:sectPr>','<w:sectPr>'+refs);
const enlarge={typography:{fullSize:36}};
// Six plus signs use the selected Symbol face's own advances and bearings.
// A character indent with no resolvable width must retain this original frame.
const storyWidth=windowsSymbol?118:117;

const indentCases=[
 ['EquationLab','',160],
 ['EquationLab','w:left="600"',130],
 ['EquationLab','w:firstLine="600"',130],
 ['EquationLab','w:left="200" w:firstLine="400"',130],
 ['Derived','',130],
 ['Derived','w:firstLine="0"',160],
 ['Derived','w:left="200"',120],
 ['EquationLab','w:firstLineChars="200"',storyWidth],
 ['Chars','',storyWidth],
 ['Chars','w:firstLineChars="0" w:firstLine="600"',130],
 ['EquationLab','w:firstLine="-200"',160],
 ['EquationLab','w:hanging="600"',160],
 ['Derived','w:hanging="200"',160],
 ['Hanging','w:firstLine="600"',130],
 ['EquationLab','w:firstLine="2000"',60],
 ['Chars','w:firstLine="600"',130],
 ['Chars','w:firstLine="600" w:firstLineChars="200"',storyWidth],
 ['Chars','w:firstLine="600" w:leftChars="100"',storyWidth]
];
async function indentFixture(){
 const zip=await JSZip.loadAsync(await storyFixture([storySection(6000)],[]));
 const main='word/document.xml',styles='word/styles.xml',xml=await zip.file(main).async('string');
 const rels='word/_rels/document.xml.rels';
 zip.file(rels,(await zip.file(rels).async('string')).replace('Target="styles.xml"','Target="STYLES.xml"'));
 zip.file(main,xml.replace(/<w:p>.*?<\/w:p>/s,p=>indentCases.map(([style,attrs])=>
  p.replace('w:val="EquationLab"',`w:val="${style}"`).replace(/<w:ind [^>]+\/>/,`<w:ind ${attrs}/>`)).join('')));
 zip.file(styles,(await zip.file(styles).async('string')).replace('</w:styles>',
  '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:ind w:firstLine="600"/></w:pPr></w:style>'+
  '<w:style w:type="paragraph" w:styleId="Derived"><w:basedOn w:val="Base"/></w:style>'+
  '<w:style w:type="paragraph" w:styleId="Hanging"><w:pPr><w:ind w:hanging="200"/></w:pPr></w:style>'+
  '<w:style w:type="paragraph" w:styleId="Chars"><w:pPr><w:ind w:firstLineChars="200"/></w:pPr></w:style></w:styles>'));
 return zip.generateAsync({type:'nodebuffer'});
}
function assertStoredWidth(object,width){
 assert.equal(object.wordPreview.oldFrame.width,width);
 assert.equal(Number(object.element.parentNode.getAttributeNS(NS.w,'dxaOrig')),width*20);
}
test('retained first-line indents fit each typography preview without extra renders',async()=>{
 const input=await indentFixture(),before=await inspectDocx(input,{wordPreviewLimits:true});
 assert.deepEqual(before.objects.map(o=>o.wordPreview.oldFrame.width),indentCases.map(()=>storyWidth));
 const start=nativeRendererStats().helperRequests,plan=await preflightTypography(input,enlarge);
 assert.deepEqual(plan.targets.map(t=>Number(t.preview.width.toFixed(3))),indentCases.map(c=>c[2]));
 const {buffer}=await applyTypography(input,plan);
 assert.equal(nativeRendererStats().helperRequests-start,1);
 const after=await inspectDocx(buffer,{wordPreviewLimits:true});
 for(const [i,o] of after.objects.entries()){
  assertStoredWidth(o,indentCases[i][2]);
  assert.equal(serialize(first(paragraph(o.element),'pPr')),serialize(first(paragraph(before.objects[i].element),'pPr')));
 }
});

test('retained first-line indents fit single and batch replacements, while arrangement resets them',async()=>{
 const input=await indentFixture(),before=await inspectDocx(input),latex='a+b+c+d+e+f+x';
 const edits=before.objects.map(o=>({index:o.index,expectedNativeSha256:o.nativeSha256,latex,...enlarge}));
 const replaced=await inspectDocx((await editDocxBatch(input,edits)).bytes,{wordPreviewLimits:true});
 for(const [i,[,,width]] of indentCases.entries()){
  const single=await inspectDocx(await replaceDocxEquation(input,i,latex,enlarge),{wordPreviewLimits:true});
  assertStoredWidth(single.objects[i],width);
  assertStoredWidth(replaced.objects[i],width);
 }
 const arranged=await inspectDocx(await arrangeDocx(input,{indices:[2,4,7],layout:{mode:'numbered-right'}}));
 for(const index of [2,4,7])assert.deepEqual(tabs(arranged.objects[index]),[['center',1600],['right',3200]]);
});

test('retained character indents keep a frame bound even without usable section geometry',async()=>{
 const zip=await JSZip.loadAsync(await storyFixture([storySection(6000,footerRef)],['footer1']));
 const main='word/document.xml',part='word/footer1.xml';
 zip.file(main,(await zip.file(main).async('string')).replace('w:firstLineChars="0"','w:firstLineChars="150"').replace('w:w="6000"','w:w="bad"'));
 zip.file(part,(await zip.file(part).async('string')).replace('w:firstLineChars="0"','w:firstLineChars="150"').replace(/style="width:[^"]+"/,''));
 const input=await zip.generateAsync({type:'nodebuffer'}),plan=await preflightTypography(input,enlarge);
 assert.deepEqual(plan.targets.map(t=>t.status),['ready','skipped']);
 assertStoredWidth((await inspectDocx((await applyTypography(input,plan)).buffer,{wordPreviewLimits:true})).objects[0],storyWidth);
 await assert.rejects(replaceDocxEquation(input,1,'x+y'),/preview layout/);
});

test('retained first-line indents reduce the innermost table cell width exactly once',async()=>{
 const input=await fixture(({paragraphs,body,insert})=>{
  const table=insert(body,'<w:tbl><w:tr><w:tc><w:tcPr><w:tcW w:type="dxa" w:w="3430"/></w:tcPr></w:tc></w:tr></w:tbl>',paragraphs[0]);
  first(table,'tc').appendChild(paragraphs[0]);
  first(paragraphs[0],'ind').setAttributeNS(NS.w,'w:firstLine','600');
 });
 const output=await replaceDocxEquation(input,0,'a+b+c+d+e+f+g',enlarge);
 assertStoredWidth((await inspectDocx(output,{wordPreviewLimits:true})).objects[0],130);
});

test('related nested header keeps its own first-line indent, ZIP spelling and narrowest owner',async()=>{
 const zip=await JSZip.loadAsync(await storyFixture([storySection(9400,headerRef),storySection(6000)],['header1']));
 const part='word/stories/front.xml',rels='word/stories/_rels/FRONT.xml.rels',mainRels='word/_rels/document.xml.rels';
 zip.file(part,(await zip.file('word/header1.xml').async('string')).replace('w:firstLine="0"','w:firstLine="600"'));
 zip.file(rels,(await zip.file('word/_rels/header1.xml.rels').async('string')).replaceAll('Target="','Target="../'));
 zip.remove('word/header1.xml');zip.remove('word/_rels/header1.xml.rels');
 zip.file('word/_rels/Document.xml.rels',(await zip.file(mainRels).async('string')).replace('Target="header1.xml"','Target="Stories/Front.xml"').replace('Target="settings.xml"','Target="Settings.xml"'));
 zip.remove(mainRels);
 zip.file('[Content_Types].xml',(await zip.file('[Content_Types].xml').async('string')).replace('word/header1.xml',part));
 const input=await zip.generateAsync({type:'nodebuffer'}),plan=await preflightTypography(input,enlarge);
 assert.deepEqual(plan.targets.map(t=>t.preview.width),[330,130]);
 const {buffer}=await applyTypography(input,plan),after=await inspectDocx(buffer,{wordPreviewLimits:true});
 assertStoredWidth(after.objects[1],130);
 assert.equal(after.objects[1].relPart,rels);
 assert.equal(after.zip.file(mainRels),null);
 assert.equal(after.zip.file('word/stories/_rels/front.xml.rels'),null);
 assert.equal(after.zip.file('word/Stories/Front.xml'),null);
 assert.deepEqual((await auditDocx(buffer)).equations.map(o=>o.nativeSha256),after.objects.map(o=>o.nativeSha256));
 const single=await inspectDocx(await replaceDocxEquation(input,1,'x+b+c+d+e+f+g',enlarge),{wordPreviewLimits:true});
 assertStoredWidth(single.objects[1],130);
});

test('header and footer fit the 160 pt body width at 36 pt in preflight and stored frames',async()=>{
 const input=await storyFixture([storySection(6000,headerRef+footerRef)],['header1','footer1']);
 const before=await inspectDocx(input,{wordPreviewLimits:true});
 assert.deepEqual(before.objects.map(o=>o.wordPreview.oldFrame.width),[storyWidth,storyWidth,storyWidth]);
 const start=nativeRendererStats().helperRequests;
 const plan=await preflightTypography(input,enlarge);
 assert.equal(plan.summary.ready,3);
 assert.deepEqual(plan.targets.map(t=>t.preview.width),[160,160,160]);
 const {buffer}=await applyTypography(input,plan);
 assert.equal(nativeRendererStats().helperRequests-start,1);
 const {objects}=await inspectDocx(buffer,{wordPreviewLimits:true});
 assert.equal(new Set(plan.targets.map(t=>t.preview.pngSha256)).size,1);
 for(const o of objects){
  assert.equal(o.wordPreview.widthTwips,3200);
  assert.equal(o.wordPreview.oldFrame.width,160);
  assert.equal(o.element.parentNode.getAttributeNS(NS.w,'dxaOrig'),'3200');
 }
});

test('shared headers and footers take the narrowest explicit or inherited section until replaced',async()=>{
 const input=await storyFixture([
  storySection(9400,headerRef+footerRef),storySection(6000,headerRef),
  storySection(4800,headerRef.replace('rheader1','rheader2')+footerRef.replace('rfooter1','rfooter2'))
 ],['header1','footer1','header2','footer2']);
 const plan=await preflightTypography(input,enlarge);
 assert.deepEqual(plan.targets.map(t=>t.preview.width),[330,160,160,100,100]);
});

test('shared headers retain per-paragraph indents when a footer link cannot be resolved',async()=>{
 const source=await storyFixture([storySection(9400,headerRef),storySection(6000,footerRef)],['header1']);
 const zip=await JSZip.loadAsync(source),part='word/header1.xml',header=parse(await zip.file(part).async('string'));
 const second=first(header,'p').cloneNode(true);
 first(second,'ind').setAttributeNS(NS.w,'w:right','400');
 first(second,'ind').setAttributeNS(NS.w,'w:end','400');
 header.documentElement.appendChild(second);
 zip.file(part,serialize(header));
 const input=await zip.generateAsync({type:'nodebuffer'});
 const plan=await preflightTypography(input,enlarge);
 assert.deepEqual(plan.targets.map(t=>t.preview.width),[330,160,140]);
});

test('unresolved headers and footers cannot grow past their own frame even with another wide owner',async()=>{
 const invalid=storySection(6000,headerRef).replace('w:w="6000"','w:w="bad"');
 const input=await storyFixture([storySection(9400,headerRef),invalid],['header1','footer1']);
 const plan=await preflightTypography(input,enlarge);
 assert.equal(plan.targets[0].preview.width,330);
 for(const {preview} of plan.targets.slice(1))assert.ok(preview.width<=storyWidth&&preview.width>storyWidth-.001);
 const after=await inspectDocx((await applyTypography(input,plan)).buffer,{wordPreviewLimits:true});
 assert.deepEqual(after.objects.map(o=>o.wordPreview.oldFrame.width),[330,storyWidth,storyWidth]);
});

test('unresolved headers without a measurable frame are skipped without blocking another target',async()=>{
 const zip=await JSZip.loadAsync(await storyFixture([storySection(6000)],['header1']));
 const part='word/header1.xml',header=parse(await zip.file(part).async('string'));
 header.getElementsByTagNameNS(NS.v,'shape')[0].removeAttribute('style');
 first(header,'object').removeAttributeNS(NS.w,'dxaOrig');
 zip.file(part,serialize(header));
 const input=await zip.generateAsync({type:'nodebuffer'}),plan=await preflightTypography(input,enlarge);
 assert.deepEqual(plan.targets.map(t=>t.status),['ready','skipped']);
 const after=await JSZip.loadAsync((await applyTypography(input,plan)).buffer);
 assert.equal(await after.file(part).async('string'),serialize(header));
 await assert.rejects(replaceDocxEquation(input,1,'x+y'),/preview layout/);
});

test('A 200 pt formula fits the net width of its 72 pt Word table cell in both preview and replacement',async()=>{
 const source=await fixture(({paragraphs,body,insert})=>{
  const table=insert(body,`<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:type="dxa" w:w="100"/><w:right w:type="dxa" w:w="100"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="1440"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:type="dxa" w:w="1440"/><w:tcMar><w:end w:type="dxa" w:w="140"/></w:tcMar></w:tcPr></w:tc></w:tr></w:tbl>`,paragraphs[0]);
  first(table,'tc').appendChild(paragraphs[0]);
 });
 const input=await inspectDocx(source,{wordPreviewLimits:true}),limits=input.objects[0].wordPreview;
 assert.equal(limits.widthTwips,1200,'72 pt minus 5 pt table margin and 7 pt cell override');
 assert.deepEqual(wordPreviewBox({width:200,height:50,depth:0},limits),{width:60,height:15,depth:0});
 const wide=Array.from({length:25},(_,i)=>`x_{${i+1}}`).join('+');
 const updated=await inspectDocx(await replaceDocxEquation(source,0,wide)),object=updated.objects[0];
 const natural=await renderNative(object.ole,{raster:false});assert.ok(natural.width>200);
 assert.match(object.shape.getAttribute('style'),/width:60\.000pt/);
 assert.equal(object.element.parentNode.getAttributeNS(NS.w,'dxaOrig'),'1200');
 assert.equal(updated.objects[1].nativeSha256,input.objects[1].nativeSha256);
});

test('Table grid sums the actual spanned columns and respects the enclosing section and row margins',async()=>{
 const source=await fixture(async({zip,paragraphs,body,insert})=>{
  const style='<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:tblPr><w:tblCellMar><w:end w:type="dxa" w:w="100"/></w:tblCellMar></w:tblPr></w:style>';
  zip.file('word/styles.xml',(await zip.file('word/styles.xml').async('string')).replace('</w:styles>',style+'</w:styles>'));
  const table=insert(body,`<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${[300,500,700,1100,2600].map(w=>`<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid><w:tr><w:tblPrEx><w:tblCellMar><w:start w:type="dxa" w:w="120"/></w:tblCellMar></w:tblPrEx><w:trPr><w:gridBefore w:val="1"/></w:trPr><w:tc><w:p/></w:tc><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:tcMar><w:start w:type="nil"/></w:tcMar></w:tcPr></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl>`,paragraphs[0]);
  const cells=nodes(table,'tc');cells[1].appendChild(paragraphs[0]);cells[2].appendChild(paragraphs[1]);
  body.replaceChild(insert(body.ownerDocument.createDocumentFragment(),section(6000,1000,1000,0,'<w:cols w:num="2" w:space="400"/>')),finalSection(body));
 });
 const {objects}=await inspectDocx(source,{wordPreviewLimits:true});
 assert.equal(objects[0].wordPreview.widthTwips,1580,'span the 700 and 1100 twip columns after the grid offset');
 assert.equal(objects[1].wordPreview.widthTwips,1800,'larger cell remains constrained by its section column');
});

test('A known fixed cell with no net room cannot fall back to a wider old frame',async()=>{
 const source=await fixture(({paragraphs,body,insert})=>{
  const table=insert(body,'<w:tbl><w:tr><w:tc><w:tcPr><w:tcW w:type="dxa" w:w="230"/></w:tcPr></w:tc></w:tr></w:tbl>',paragraphs[0]);
  first(table,'tc').appendChild(paragraphs[0]);
 });
 const {objects}=await inspectDocx(source,{wordPreviewLimits:true});
 assert.ok(objects[0].wordPreview.oldFrame.width>.05);
 assert.equal(objects[0].wordPreview.widthTwips,1,'the built-in 115 twip margins consume the fixed width');
});

test('An unresolved automatic or percentage cell blocks preview growth beyond the old frame',async()=>{
 for(const type of ['auto','pct']){
  const source=await fixture(({paragraphs,body,insert})=>{
   const table=insert(body,`<w:tbl><w:tblPr><w:tblLayout w:type="autofit"/></w:tblPr><w:tblGrid><w:gridCol w:w="8000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:type="${type}" w:w="${type==='auto'?0:5000}"/></w:tcPr></w:tc></w:tr></w:tbl>`,paragraphs[0]);
   first(table,'tc').appendChild(paragraphs[0]);
   const object=first(paragraphs[0],'object');
   const shape=Array.from(object.childNodes).find(n=>n.namespaceURI===NS.v&&n.localName==='shape');
   shape.setAttribute('style',type==='auto'?'width:52pt;height:22pt':'width:52pt');
  });
  const {objects}=await inspectDocx(source,{wordPreviewLimits:true});
  const limits=objects[0].wordPreview;
  assert.equal(limits.widthTwips,1040,type);
  assert.deepEqual(wordPreviewBox({width:200,height:50,depth:0},limits),{width:52,height:13,depth:0});
  assert.deepEqual(wordPreviewBox({width:30,height:10,depth:0},limits),{width:30,height:10,depth:0});
 }
});

test('A cell without tcW uses its 400 pt grid only with an explicit or inherited fixed layout',async()=>{
 const style=(id,properties,base='',isDefault=false)=>`<w:style w:type="table" w:styleId="${id}"${isDefault?' w:default="1"':''}>${base?`<w:basedOn w:val="${base}"/>`:''}${properties}</w:style>`;
 const layout=value=>value?`<w:tblLayout w:type="${value}"/>`:'';
 const fixed=style('FixedGrid','<w:tblPr>'+layout('fixed')+'</w:tblPr>');
 const inherited=style('InheritedGrid','','FixedGrid');
 const auto=style('AutoGrid','<w:tblPr>'+layout('autofit')+'</w:tblPr>','FixedGrid');
 const whole=style('WholeGrid','<w:tblStylePr w:type="wholeTable"><w:tblPr>'+layout('fixed')+'</w:tblPr></w:tblStylePr>');
 const defaultFixed=style('DefaultFixedGrid','','FixedGrid',true);
 const cases=[
  {label:'fixed',direct:'fixed',width:400},
  {label:'autofit',direct:'autofit',width:52},
  {label:'omitted',width:52},
  {label:'basedOn fixed',tableStyle:'InheritedGrid',width:400},
  {label:'autofit overrides style',direct:'autofit',tableStyle:'InheritedGrid',width:52},
  {label:'derived style overrides base',tableStyle:'AutoGrid',width:52},
  {label:'wholeTable style',tableStyle:'WholeGrid',width:400},
  {label:'default table style',defaultStyle:defaultFixed,width:400},
 ];
 for(const {label,direct,tableStyle,defaultStyle='',width} of cases){
  const source=await fixture(async({zip,paragraphs,body,insert})=>{
   const styles=await zip.file('word/styles.xml').async('string');
   zip.file('word/styles.xml',styles.replace('</w:styles>',fixed+inherited+auto+whole+defaultStyle+'</w:styles>'));
   const reference=tableStyle?`<w:tblStyle w:val="${tableStyle}"/>`:'';
   const table=insert(body,`<w:tbl><w:tblPr>${reference}${layout(direct)}<w:tblCellMar><w:left w:type="dxa" w:w="0"/><w:right w:type="dxa" w:w="0"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="8000"/></w:tblGrid><w:tr><w:tc/></w:tr></w:tbl>`,paragraphs[0]);
   first(table,'tc').appendChild(paragraphs[0]);
   first(paragraphs[0],'object').getElementsByTagNameNS(NS.v,'shape')[0].setAttribute('style','width:52pt;height:22pt');
  });
  const {objects:[object]}=await inspectDocx(source,{wordPreviewLimits:true});
  assert.equal(object.wordPreview.widthTwips,width*20,label);
  assert.equal(wordPreviewBox({width:200,height:50,depth:0},object.wordPreview).width,Math.min(width,200),label);
  if(label==='omitted'){
   const wide=Array.from({length:25},(_,i)=>`x_{${i+1}}`).join('+');
   const {objects:[replacement]}=await inspectDocx(await replaceDocxEquation(source,0,wide));
   assert.match(replacement.shape.getAttribute('style'),/width:52\.000pt/);
   assert.equal(replacement.element.parentNode.getAttributeNS(NS.w,'dxaOrig'),'1040');
  }
 }
});

for(const [settings,expected]of [['<w:mirrorMargins/>',8546],['<w:gutterAtTop/>',8906],['<w:mirrorMargins/><w:gutterAtTop/>',8546]])test(`gutter placement follows document settings ${settings}`,async()=>{
 const source=await fixture(async({zip,body,insert})=>{
  body.replaceChild(insert(body.ownerDocument.createDocumentFragment(),section(11906,1800,1200,360)),finalSection(body));
  zip.file('word/settings.xml',(await zip.file('word/settings.xml').async('string')).replace('</w:settings>',settings+'</w:settings>'));
 });
 const result=await inspectDocx(await arrangeDocx(source,{indices:[0],layout:{mode:'numbered-right'}}));
 assert.deepEqual(tabs(result.objects[0]),[['center',Math.floor(expected/2)],['right',expected]]);
});

test('copy arrangement uses the related styles and settings when they have relocated',async()=>{
 const source=await fixture(async({zip,paragraphs,body,insert})=>{
  body.replaceChild(insert(body.ownerDocument.createDocumentFragment(),section(11906,1800,1200,360)),finalSection(body));
  const props=first(paragraphs[0],'pPr');props.removeChild(first(props,'ind'));
  const styles=parse(await zip.file('word/styles.xml').async('string'));
  first(first(styles,'style'),'basedOn').setAttributeNS(NS.w,'w:val','Normal');
  const inherited=parse(`<w:style xmlns:w="${NS.w}" w:type="paragraph" w:default="1" w:styleId="Normal"><w:pPr><w:ind w:left="600" w:right="120"/></w:pPr></w:style>`);
  styles.documentElement.appendChild(styles.importNode(inherited.documentElement,true));
  const settings=(await zip.file('word/settings.xml').async('string')).replace('</w:settings>','<w:gutterAtTop/></w:settings>');
  const relPath='word/_rels/document.xml.rels',rels=await zip.file(relPath).async('string');
  zip.file(relPath,rels.replace('Target="styles.xml"','Target="prefs/body-styles.xml"').replace('Target="settings.xml"','Target="prefs/body-settings.xml"'));
  const types=await zip.file('[Content_Types].xml').async('string');
  zip.file('[Content_Types].xml',types.replace('/word/styles.xml','/word/prefs/body-styles.xml').replace('/word/settings.xml','/word/prefs/body-settings.xml'));
  zip.remove('word/styles.xml');zip.remove('word/settings.xml');
  zip.file('word/prefs/body-styles.xml',serialize(styles));zip.file('word/prefs/body-settings.xml',settings);
 });
 const before=await inspectDocx(source);
 const result=await inspectDocx(await arrangeDocx(source,{indices:[0],layout:{mode:'numbered-right'}}));
 assert.deepEqual(tabs(result.objects[0]),[['center',4693],['right',8786]]);
 const indent=first(paragraph(result.objects[0].element),'ind');
 assert.equal(indent.getAttributeNS(NS.w,'left'),'600');
 assert.equal(indent.getAttributeNS(NS.w,'right'),'120');
 assert.deepEqual(result.objects.map(o=>o.nativeSha256),before.objects.map(o=>o.nativeSha256));
 for(const name of ['body-styles.xml','body-settings.xml']){
  const path='word/prefs/'+name;
  assert.equal(await result.zip.file(path).async('string'),await before.zip.file(path).async('string'));
 }
 assert.equal(result.zip.file('word/styles.xml'),null);
 assert.equal(result.zip.file('word/settings.xml'),null);
});

test('paragraph style defaults and basedOn indents are resolved, direct indents override them and inherited tabs are cleared',async()=>{
 const source=await fixture(async({zip,paragraphs})=>{
  const props=first(paragraphs[0],'pPr');props.removeChild(first(props,'ind'));
  props.appendChild(paragraphs[0].ownerDocument.importNode(parse(`<w:ind xmlns:w="${NS.w}" w:right="360"/>`).documentElement,true));
  const styles=parse(await zip.file('word/styles.xml').async('string'));
  first(first(styles,'style'),'basedOn').setAttributeNS(NS.w,'w:val','EquationBody');
  for(const xml of ['<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:pPr><w:ind w:left="240" w:right="120"/><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr></w:style>','<w:style w:type="paragraph" w:styleId="EquationBody"><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="600"/></w:pPr></w:style>'])styles.documentElement.appendChild(styles.importNode(parse(`<root xmlns:w="${NS.w}">${xml}</root>`).documentElement.firstChild,true));
  zip.file('word/styles.xml',serialize(styles));
 });
 const result=await inspectDocx(await arrangeDocx(source,{indices:[0],layout:{mode:'numbered-right'}})),p=paragraph(result.objects[0].element);
 assert.deepEqual(tabs(result.objects[0]),[['center',4633],['right',8666]]);
 assert.equal(first(p,'ind').getAttributeNS(NS.w,'left'),'600');assert.equal(first(p,'ind').getAttributeNS(NS.w,'right'),'360');
 assert.ok(nodes(first(p,'tabs'),'tab').some(n=>n.getAttributeNS(NS.w,'val')==='clear'&&n.getAttributeNS(NS.w,'pos')==='720'));
});

test('a continuous section inherits omitted page properties from the following section, not the preceding section',async()=>{
 const source=await fixture(({paragraphs,body,insert})=>{
  insert(body,`<w:p><w:pPr>${section(11906,1440,1440)}</w:pPr></w:p>`,paragraphs[1]);
  insert(body,'<w:p><w:pPr><w:sectPr><w:type w:val="continuous"/><w:cols w:num="2" w:space="720"/></w:sectPr></w:pPr></w:p>',paragraphs[2]);
  body.replaceChild(insert(body.ownerDocument.createDocumentFragment(),section(16838,1440,1440)),finalSection(body));
 });
 const result=await inspectDocx(await arrangeDocx(source,{indices:[1],layout:{mode:'numbered-right'}}));
 assert.deepEqual(tabs(result.objects[1]),[['center',3309],['right',6619]]);
});

for(const [label,change]of [
 ['table',({paragraphs,body,insert})=>{const table=insert(body,'<w:tbl><w:tr><w:tc/></w:tr></w:tbl>',paragraphs[0]);first(table,'tc').appendChild(paragraphs[0]);}],
 ['unequal columns',({body,insert})=>{first(body,'sectPr').appendChild(insert(body.ownerDocument.createDocumentFragment(),'<w:cols w:equalWidth="0"><w:col w:w="4000"/><w:col w:w="4306"/></w:cols>'));}],
 ['missing page width',({body})=>first(body,'pgSz').removeAttributeNS(NS.w,'w')],
 ['invalid margin units',({body})=>first(body,'pgMar').setAttributeNS(NS.w,'w:left','72pt')],
 ['insufficient width',({body})=>first(body,'pgMar').setAttributeNS(NS.w,'w:left','11000')],
 ['unknown column gap',({body,insert})=>first(body,'sectPr').appendChild(insert(body.ownerDocument.createDocumentFragment(),'<w:cols w:num="2"/>'))],
 ['character indent',({paragraphs})=>first(paragraphs[0],'ind').setAttributeNS(NS.w,'w:leftChars','100')],
 ['vertical section',({body,insert})=>first(body,'sectPr').appendChild(insert(body.ownerDocument.createDocumentFragment(),'<w:textDirection w:val="tbRl"/>'))]
])test(`copy arrangement rejects ${label} instead of using the blank-document width`,async()=>{
 const source=await fixture(change),before=Buffer.from(source);
 await assert.rejects(arrangeDocx(source,{indices:[0],layout:{mode:'numbered-right'}}),/无法确定公式可用宽度/);
 assert.deepEqual(source,before);
});

test('isolated equation layout clears inherited first-line and hanging indents without rejecting ordinary body styles',async()=>{
 for(const [name,value] of [['firstLine','240'],['firstLineChars','200'],['hanging','240'],['hangingChars','200']]){
  const source=await fixture(({paragraphs})=>first(paragraphs[0],'ind').setAttributeNS(NS.w,'w:'+name,value));
  const arranged=await inspectDocx(await arrangeDocx(source,{indices:[0],layout:{mode:'numbered-right'}}));
  const ind=first(arranged.objects[0].element.parentNode.parentNode.parentNode,'ind');
  assert.equal(ind.getAttributeNS(NS.w,name),'0');
  assert.equal(arranged.objects[0].nativeSha256,(await inspectDocx(source)).objects[0].nativeSha256);
 }
});

test('geometry rejects style cycles and paragraphs outside the main document body',()=>{
 const doc=parse(`<w:document xmlns:w="${NS.w}"><w:body><w:p><w:pPr><w:pStyle w:val="A"/></w:pPr></w:p>${section()}</w:body></w:document>`),styles=parse(`<w:styles xmlns:w="${NS.w}"><w:style w:type="paragraph" w:styleId="A"><w:basedOn w:val="B"/></w:style><w:style w:type="paragraph" w:styleId="B"><w:basedOn w:val="A"/></w:style></w:styles>`);
 assert.throws(()=>documentGeometry(doc,{styles})(first(doc,'p')),/循环继承/);
 assert.throws(()=>documentGeometry(parse(`<w:hdr xmlns:w="${NS.w}"><w:p/></w:hdr>`))(first(doc,'p')),/不是正文容器/);
});

test('in-place Word baseline calibration pads SVG bottom to match retained w:position without scaling ink',()=>{
 const sample={width:100,height:24,depth:10,svg:'<svg viewBox="0 -1400 10000 2400" width="100pt" height="24pt"></svg>'};
 const aligned=alignWordPreviewBaseline(sample,{retainedPosition:-12});
 assert.equal(aligned.depth,12);
 assert.equal(aligned.height,26);
 assert.match(aligned.svg,/viewBox="0 -1400 10000 2600"/);
 assert.match(aligned.svg,/height="26pt"/);
 // Already deep enough, non-lowered, or selection-only captures remain unchanged.
 assert.equal(alignWordPreviewBaseline(sample,{retainedPosition:-9}),sample);
 assert.equal(alignWordPreviewBaseline(sample,{retainedPosition:0}),sample);
 assert.equal(alignWordPreviewBaseline(sample,{retainedPosition:-12,pendingOwnerCapture:true}),sample);
});
