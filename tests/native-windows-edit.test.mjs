import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {cp,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import JSZip from 'jszip';
import {buildMathLiveEditor} from '../packaging/mathlive-editor.mjs';
import {characters,inspectOle,oleLatex,patchRuler,replaceOleLatex} from '../src/native.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {nativeSessionOperation as session} from '../src/word-native-session.mjs';
import {editDocxBatch,inspectDocx} from '../src/document.mjs';
import {renderNative} from '../src/font-renderer.mjs';
import {parseVectorSvg} from '../src/vector-pdf.mjs';

const tex=String.raw,root=fileURLToPath(new URL('../',import.meta.url));
const matrix=tex`\begin{matrix}\tanh(x)=\frac{e^{x}-e^{-x}}{e^{x}+e^{-x}} & \mtembD{\tanh}\left(x\right)=1-\left(\frac{2}{1+e^{-2x}}\right)^2\end{matrix}`;
const inputs=[
 tex`\frac{a+c}{\sqrt{x^2+y^2}}`,tex`\left[\begin{matrix}a&b\\c&d\end{matrix}\right]`,
 tex`\alpha+\beta=1`,tex`\sum_{i=1}^n{x_i}`,tex`\int_0^1{x^2}`,
 tex`\tanh^{\prime}(x)=1-\left(\frac{2}{1+e^{-2x}}\right)^2`
];
const black=body=>tex`\textcolor{#000000}{`+body+'}';
const generated=()=>inputs.map(input=>makeNewOle(black(input)));
const expectedEdit=(ole,from,to)=>{
 const {native,parsed}=inspectOle(ole);
 const target=characters(parsed).findLast(c=>c.char===from);
 assert.ok(target?.editable&&target.fontPosition===undefined);
 const expected=Buffer.from(native);
 expected.writeUInt16LE(to.charCodeAt(0),28+target.offset);
 return expected;
};

test('MathLive can regroup color runs around templates while explicit color and structure edits still apply',()=>{
 const source=generated().at(-1);
 const changed=tex`\textcolor{#000000}{\tanh^{\prime}(x)=1-\left(\frac{2}{1+e^{\textcolor{#000000}{-2x}}}\right)}^3`;
 assert.deepEqual(inspectOle(replaceOleLatex(source,changed)).native,expectedEdit(source,'2','3'));
 const colored=makeNewOle(black('x+1'));
 assert.equal(oleLatex(replaceOleLatex(colored,black('x+')+'1')),black('x')+black('+')+'1');
 assert.equal(oleLatex(replaceOleLatex(colored,'x+'+black('2'))),'x+'+black('2'));
 const red=tex`\textcolor{#ff0000}{2}`;
 assert.equal(oleLatex(replaceOleLatex(colored,black('x+')+red)),black('x')+black('+')+red);
 assert.equal(oleLatex(replaceOleLatex(colored,black('x+12'))),black('x')+black('+')+black('1')+black('2'));
 const split=tex`\textcolor{#000000}{\int_0^1}{\textcolor{#000000}{x}^3}`;
 const integral=generated()[4];
 assert.deepEqual(inspectOle(replaceOleLatex(integral,split)).native,expectedEdit(integral,'2','3'));
 const mixed=makeNewOle('\\textcolor{#143167}{x+1}='+black('y'));
 const regrouped='\\textcolor{#143167}{x+}2='+black('y');
 assert.deepEqual(inspectOle(replaceOleLatex(mixed,regrouped)).native,expectedEdit(mixed,'1','2'));
});

// Never access a running Word instance. Route the real desktop RPC requests
// to an isolated native session and feed its decoded objects to WKWebView.
test('Windows MathType edits in the production MathLive field preserve every unrelated native byte through Word save',
 {skip:process.platform!=='darwin',timeout:65000},async t=>{
 const run=promisify(execFile),dir=await mkdtemp(join(tmpdir(),'el-win-mathlive-'));
 const opened=[],fetch=globalThis.fetch;
 t.after(async()=>{
  globalThis.fetch=fetch;
  for(const {ticket} of opened){
   await session('native-cancel',{ticket}).catch(()=>{});
   await session('native-poll',{ticket}).catch(()=>{});
  }
  await rm(dir,{recursive:true,force:true});
 });
 globalThis.fetch=async(url,{body})=>{
  assert.equal(new URL(url).origin,'http://127.0.0.1:37952');
  const value=await session(new URL(url).pathname,JSON.parse(body));
  return {ok:true,json:async()=>value};
 };
 // The Windows reference DOCX stays outside Git. Exercise the same structures
 // and color scopes in a clean checkout with generated native formulas.
 const doc=await readFile(join(root,'output/windows-compatibility/win-mathtype-fresh-12pt.docx')).catch(error=>{
  if(error.code!=='ENOENT')throw error;
 });
 const zip=doc&&await JSZip.loadAsync(doc);
 const samples=zip?await Promise.all(inputs.map((_,i)=>zip.file('word/embeddings/oleObject'+(i+1)+'.bin').async('nodebuffer'))):generated();
 t.diagnostic(zip?'Local Windows 7.8 OLEs':'Generated formulas');
 if(zip)for(const [i,ole] of samples.entries()){
  const wmf=await zip.file('word/media/image'+(i+1)+'.wmf').async('nodebuffer');
  assert.equal(wmf.readUInt32LE(0),0x9ac6cdd7);
  const marker=wmf.indexOf('MathType\0','latin1');
  assert.ok(marker>=0);
  // MathType stores 32 logical units per point. The placeable header
  // estimates 2305 units/inch in fixtures 1–5 and 2304 in fixture 6.
  const scale=1/32;
  const p=await renderNative(ole,{raster:false});
  assert.deepEqual([p.width,p.height,p.depth],
   [wmf.readInt16LE(10)*scale,wmf.readInt16LE(12)*scale,wmf.readUInt16LE(marker+10)/16],'WMF '+(i+1));
  // Original GDI MOVETO / EXTTEXTOUT origins in 1/32 pt from the
  // picture's top left. Catch offsets hidden by whole-point rounding.
  const {vector,viewBox}=parseVectorSvg(p.svg);
  const anchors=i===1?[[0,64,420],[1,64,788],[2,64,1056],[3,228,390],[4,804,390],[5,237,966],[6,792,966],
    [7,1040,420],[8,1040,788],[9,1040,1056]]:
   i===2?[[1,388,352],[3,1056,352],[4,1334,352]]:
   i===5?[[4,741,564],[5,832,736],[6,988,736],[8,1404,736],[9,1682,736],[10,1916,736],
    [11,2192,520],[12,2192,843],[13,2192,1084],
    [14,2857,490],[15,2380,1040],[16,2614,1040],[17,2902,1040],
    [18,3085,868],[19,3206,868],[20,3342,868],
    [22,3553,520],[23,3553,843],[24,3553,1084],[25,3712,259]]:[];
  for(const [index,x,y] of anchors){
   const [gx,gy]=vector[index].matrix.slice(-2);
   assert.ok(Math.abs((gx-viewBox[0])*.384-x)<12&&Math.abs((gy-viewBox[1])*.384-y)<8,'origin '+index);
  }
 }
 samples.push(makeNewOle(matrix),patchRuler(makeNewOle(tex`\mtmatrix{129}{129}{4}{`+matrix+'}'),[{position:768,type:2}]));
 const objects=[];
 for(const [i,ole] of samples.entries()){
  const {native}=inspectOle(ole);
  const {ticket}=await session('native-open',{session:String(983000+i),native:native.toString('base64')});
  opened.push({ticket});
  const {objects:[object],activePath}=await desktopRequest({action:'wordSessionRead',payload:{ticket}});
  opened[i].input=activePath;
  assert.equal(object.latex,oleLatex(ole));
  const {styles,sizes,spaces,extraSizes}=object.typography;
  assert.deepEqual([styles.length,sizes.length,spaces.length,extraSizes.length],[12,5,30,3]);
  objects.push({...object,index:i,from:'2b112222'[i],to:'3z993333'[i]});
 }
 const defaults=await desktopRequest({action:'typography-default'});
 await cp(join(root,'desktop'),dir,{recursive:true});await mkdir(join(dir,'vendor'),{recursive:true});
 await buildMathLiveEditor({root,mathliveDirectory:join(root,'node_modules/mathlive'),output:join(dir,'vendor/mathlive.min.js')});
 await cp(join(root,'node_modules/mathlive/fonts'),join(dir,'vendor/fonts'),{recursive:true});
 const page=join(dir,'index.html'),binary=join(dir,'webkit'),report=join(dir,'result.json');
 const init=`<script>
 window.imeRequests=[];window.requestAnimationFrame=fn=>setTimeout(()=>fn(performance.now()),16);
 const originalNative=native;
 native=async(action,payload)=>action==='typography-default'?${JSON.stringify(defaults)}:action==='userPresetsList'?{style:[],layout:[]}:originalNative(action,payload);
 </script>`;
 const fixture=`<script>
 const out={changes:[]};window.readout=()=>out;
 window.ready=(async()=>{
  await desktopTypographyReady;await document.fonts.ready;
  desktopTypographyNew({sizes:{0:{unit:'pt',value:'23'}}});
  out.preset=desktopTypographyPatch();
  source={path:'fixture',objects:${JSON.stringify(objects).replaceAll('<','\\u003c')}};
  // A source spelling that the controls normalize is still not a manual edit.
  const imported=structuredClone(source.objects[0].typography);
  imported.styles[0].font+=' ';
  desktopTypographyLoad(imported);out.untouched=desktopTypographyPatch();
  for(const item of source.objects){
   selectObject(item.index,{scheduleValidation:false});
   const before=sourceEditMode(),initial=desktopTypographyPatch();
   const model=mf._mathfield.model,at=model.offsetOf(model.atoms.findLast(a=>a.value===item.from));
   if(at<1)throw Error('Missing editable glyph '+item.from);
   mf.selection={ranges:[[at-1,at]],direction:'forward'};
   mf.insert(item.to,{format:'latex'});changed(false);
   out.changes.push({before,initial,mode:sourceEditMode(),latex:mf.value,typography:desktopTypographyPatch(),...rulerPatch()});
  }
 })().catch(error=>out.error=error.message+' '+error.stack);
 </script>`;
 const html=(await readFile(page,'utf8')).replace('<script src="preferences.js">',init+'<script src="preferences.js">').replace('</body>',()=>fixture+'</body>');
 await writeFile(page,html);
 await run('/usr/bin/swiftc',[join(root,'tests/fixtures/ime-webkit.swift'),'-o',binary],{timeout:25000});
 await run(binary,[page,report],{timeout:35000});
 const result=JSON.parse(await readFile(report,'utf8'));
 assert.equal(result.error,undefined);assert.equal(result.preset.sizes[0].value,'23');
 assert.equal(result.untouched,null);
 assert.equal(result.changes.length,samples.length);
 for(const [i,{before,initial,...change}] of result.changes.entries()){
  assert.equal(before,'characters');assert.equal(change.mode,'rebuild');
  assert.equal(initial,null);assert.equal(change.typography,null);
  if(i>=6)assert.match(change.latex,/\\mtembD\{\\tanh\s*\}\\left\(x\\right\)/);
  const {ticket,input}=opened[i];
  await desktopRequest({action:'wordSessionSave',payload:{ticket,input,...change}});
  const saved=await session('native-poll',{ticket});
  assert.match(Buffer.from(saved.pdf,'base64').toString('ascii',0,5),/^%PDF-/);
  assert.deepEqual(Buffer.from(saved.native,'base64'),expectedEdit(samples[i],objects[i].from,objects[i].to),'formula '+(i+1)+' changed outside its selected CHAR');
 }
 if(doc){
  const original=await inspectDocx(doc);
  const edits=original.objects.map(({index,nativeSha256})=>({index,expectedNativeSha256:nativeSha256,latex:result.changes[index].latex}));
  const copy=await inspectDocx((await editDocxBatch(doc,edits)).bytes);
  assert.equal(copy.objects.length,inputs.length);
  for(const {index,ole} of copy.objects){
   assert.deepEqual(inspectOle(ole).native,expectedEdit(samples[index],objects[index].from,objects[index].to));
   if(index===5){
    const [original,edited]=await Promise.all([samples[index],ole].map(o=>renderNative(o,{raster:false})));
    assert.deepEqual([edited.width,edited.height,edited.depth],[122,37,14]);
    const before=parseVectorSvg(original.svg),after=parseVectorSvg(edited.svg);
    assert.deepEqual(after.viewBox,before.viewBox);
    assert.deepEqual(after.vector.slice(0,-1),before.vector.slice(0,-1));
    assert.deepEqual(after.vector.at(-1).matrix,before.vector.at(-1).matrix);
   }
  }
 }
});
