import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {inspectOle,latexAst,nativePreviewLatex,oleLatex,oleRenderLatex,replaceOleLatex,wrapNative} from '../src/native.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {editFormulaOle,patchTypography,readTypography} from '../src/typography-native.mjs';
import {createDocx,inspectDocx} from '../src/document.mjs';
import {nativePdf,renderNative} from '../src/font-renderer.mjs';
import {parseVectorSvg} from '../src/vector-pdf.mjs';
import {publicEquationLatex} from '../src/public-latex.mjs';

const mathliveDirectory=await mkdtemp(join(tmpdir(),'equationlab-native-complex-'));let mathlive;
const previousHTMLElement=globalThis.HTMLElement;globalThis.HTMLElement=class {};
try{
 const source=await readFile(new URL('../node_modules/mathlive/mathlive.mjs',import.meta.url),'utf8');
 const expose=`\nexport function equationTestParse(text){const context={...getDefaultContext()};return new Atom({type:'root',mode:'math',body:parseLatex(text,{context,parseMode:'math',mathstyle:'displaystyle'})});}\n`;
 const file=join(mathliveDirectory,'mathlive-test.mjs');await writeFile(file,source+expose);mathlive=await import(pathToFileURL(file));
}catch(error){await rm(mathliveDirectory,{recursive:true,force:true});throw Error(`MathLive parser fixture failed: ${error.message}`);}
if(previousHTMLElement===undefined)delete globalThis.HTMLElement;else globalThis.HTMLElement=previousHTMLElement;
test.after(async()=>rm(mathliveDirectory,{recursive:true,force:true}));

function records(ole){
 const {parsed}=inspectOle(ole),found=[];const walk=items=>{for(const n of items){found.push(n);if(n.children)walk(n.children);}};walk(parsed.records);return found;
}
function assertPdf(pdf){assert.equal(Buffer.from(pdf.pdf,'base64').subarray(0,5).toString(),'%PDF-');}

test('generic dots remain native and the complex Schrodinger input reaches preview/PDF',async()=>{
 const latex=String.raw`i\hbar\frac{\partial}{\partial t}\Psi(\mathbf{r}_1,\dots,\mathbf{r}_N,t) = \left[-\frac{\hbar^2}{2m}\sum_{i=1}^{N}\nabla_i^2 + V(\mathbf{r}_1,\dots,\mathbf{r}_N,t)\right]\Psi(\mathbf{r}_1,\dots,\mathbf{r}_N,t)`,ole=makeNewOle(latex),decoded=oleLatex(ole);
 assert.match(decoded,/\\ldots/);assert.ok(records(ole).some(n=>n.type===2&&n.code===0x2026),'ellipsis is stored as a native character');
 const preview=await renderNative(ole,{raster:false});assert.ok(preview.width>100);assertPdf(await nativePdf(ole));
});

test('cases row spacing uses a PILE with default tab stops through MathLive, structural edits and preview',async()=>{
 const latex=String.raw`f(x) = \begin{cases}\dfrac{\sin x}{x}, & x \neq 0 \\[6pt]1, & x = 0\end{cases}`,withoutGap=latex.replace('\\\\[6pt]','\\\\'),ole=makeNewOle(latex),pile=records(ole).find(n=>n.type===4&&n.children?.some(c=>c.type===1&&c.lineSpacing===191));
 const checkPile=pile=>{
  assert.ok(pile,'a PILE uses the MTEF explicit LINE spacing field');
  assert.equal(pile.options&2,0);assert.equal(pile.ruler,undefined);
  const lines=pile.children.filter(c=>c.type===1);
  assert.deepEqual(lines.map(c=>c.lineSpacing),[undefined,191]);
  for(const line of lines)assert.equal(line.children.filter(c=>c.type===2&&c.typeface===23&&c.code===9&&c.fontPosition===9).length,1);
 };
 checkPile(pile);
 const decoded=oleLatex(ole);assert.match(decoded,/\\begin\{cases\}/);assert.match(decoded,/\\\\\[5\.96875bp\]/);assert.doesNotMatch(decoded,/\\el(?:rows|ruler)/);
 const mathliveValue=mathlive.equationTestParse(decoded).bodyToLatex({expandMacro:false});assert.match(mathliveValue,/\\begin\{cases\}/);assert.doesNotMatch(mathliveValue,/\\el(?:rows|ruler)/,'desktop MathLive receives ordinary LaTeX only');
 const edited=replaceOleLatex(ole,decoded.replace('f(x)','g(x)'));assert.match(oleLatex(edited),/^g\(x\)/);
 for(const object of [makeNewOle(decoded),makeNewOle(mathliveValue),edited])checkPile(records(object).find(n=>n.type===4));
 const rendererLatex=oleRenderLatex(ole,n=>String.fromCharCode(n.code));assert.match(rendererLatex,/\\elrows\{191\}/);assert.match(rendererLatex,/\\elruler\{\}\{\}\{2\}/,'native preview uses default tab stops');
 const preview=await renderNative(ole,{raster:false}),plain=await renderNative(makeNewOle(withoutGap),{raster:false});assert.ok(preview.height>plain.height+4,'the requested six-point gap remains visible');assertPdf(await nativePdf(ole));
 const docx=await createDocx([{ole,label:'Cases'}],{fragment:true}),readback=await inspectDocx(docx);assert.equal(readback.objects.length,1);assert.equal(readback.objects[0].parseError,undefined);assert.equal(readback.objects[0].previewError,undefined);assert.equal(readback.objects[0].latex,decoded);
});

test('MAT-05 writes the 7.8-compatible PILE and still reads the previous local ruler',()=>{
 const ole=makeNewOle(String.raw`f(x)=\begin{cases}x^2&x\ge 0\\[6pt]-x&x<0\end{cases}`),{data,header}=inspectOle(ole),pile=records(ole).find(n=>n.type===4);
 assert.equal(data.subarray(pile.start,pile.start+7).toString('hex'),'040002010a0100');
 const second=pile.children.filter(n=>n.type===1)[1];
 assert.equal(data.subarray(second.start,second.start+4).toString('hex'),'0104bf00');
 function oldRuler(type){
  const legacy=Buffer.concat([header,data.subarray(0,pile.start),Buffer.from([4,2,2,1,7,1,type,0,3]),data.subarray(pile.start+4)]);
  legacy.writeUInt32LE(legacy.length-28,8);
  return wrapNative(legacy,ole);
 }
 const legacy=oldRuler(0),decoded=oleLatex(legacy);
 assert.equal(decoded,oleLatex(ole));
 assert.match(oleRenderLatex(legacy,n=>String.fromCharCode(n.code)),/\\elruler\{768\}\{0\}\{2\}/);
 const edited=replaceOleLatex(legacy,decoded+'+1');
 assert.equal(oleLatex(edited),decoded+'+1');
 assert.equal(records(edited).find(n=>n.type===4).ruler,undefined);
 assert.throws(()=>oleLatex(oldRuler(1)),{code:'native-layout'},'custom rulers remain protected');
});

test('gathered gaps use standard LaTeX and survive MathLive and native reopen',()=>{
 const original=makeNewOle(String.raw`\begin{gathered}x=1\\[6pt]y=2\end{gathered}`),decoded=oleLatex(original),pile=records(original).find(n=>n.type===4&&n.children?.some(c=>c.type===1&&c.lineSpacing===191));
 assert.match(decoded,/\\begin\{gathered\}/);assert.match(decoded,/\\\\\[5\.96875bp\]/);assert.doesNotMatch(decoded,/\\el(?:rows|ruler)/);
 const mathliveValue=mathlive.equationTestParse(decoded).bodyToLatex({expandMacro:false}),reopened=makeNewOle(mathliveValue),reopenedPile=records(reopened).find(n=>n.type===4&&n.children?.some(c=>c.type===1&&c.lineSpacing===191));
 assert.equal(pile?.children.find(c=>c.type===1&&c.lineSpacing===191).lineSpacing,191);assert.equal(reopenedPile?.children.find(c=>c.type===1&&c.lineSpacing===191).lineSpacing,191);assert.equal(reopenedPile?.ruler,undefined);
 const bp=makeNewOle(String.raw`\begin{gathered}x\\[6bp]y\end{gathered}`),bpPile=records(bp).find(n=>n.type===4&&n.children?.some(c=>c.type===1&&c.lineSpacing===192));assert.ok(bpPile,'one PostScript bp maps to exactly 32 native units');
});

test('aligned, align*, split and bare lines preserve native spacing and ordinary MathLive LaTeX',async()=>{
 for(const env of ['aligned','align*','split',null]){
  const latex=env?'\\begin{'+env+'}x&=a\\\\[6pt]y&=b\\end{'+env+'}':'x=a\\\\[6pt]y=b';
  const source=makeNewOle(latex),decoded=oleLatex(source);
  const checkPile=ole=>{
   const pile=records(ole).find(n=>n.type===4);
   assert.equal(pile.halign,env?4:2);
   assert.equal(pile.valign,1);
   const lines=pile.children.filter(n=>n.type===1);
   assert.deepEqual(lines.map(n=>n.lineSpacing),[undefined,191]);
   assert.equal(lines[1].options&4,4);
   assert.ok(!records(ole).some(n=>n.type===2&&[91,93].includes(n.code)));
  };
  checkPile(source);
  assert.equal(decoded,env?'\\begin{aligned}x&=a\\\\[5.96875bp]y&=b\\end{aligned}':'\\begin{gathered}x=a\\\\[5.96875bp]y=b\\end{gathered}');
  assert.equal(nativePreviewLatex(inspectOle(source).parsed),decoded);
  const live=mathlive.equationTestParse(decoded).bodyToLatex({expandMacro:false});
  assert.doesNotMatch(live,/\\(?:el|mt)[A-Za-z]+/);
  assert.equal(oleLatex(makeNewOle(live)),decoded);
  assert.deepEqual(replaceOleLatex(source,decoded),source);
  assert.deepEqual(replaceOleLatex(source,live),source);
  const changed=replaceOleLatex(source,live.replace('x','x^{2}+z'));
  checkPile(changed);
  assert.equal(oleLatex(changed),decoded.replace('x','x^{2}+z'));
  const doc=await inspectDocx(await createDocx([{ole:changed}],{fragment:true}));
  assert.deepEqual(doc.objects[0].ole,changed);
  assert.equal(doc.objects[0].latex,oleLatex(changed));
  const spaced=await renderNative(source,{raster:false}),plain=await renderNative(makeNewOle(latex.replace('[6pt]','')),{raster:false});
  assert.equal(spaced.width,plain.width);
  assert.ok(Math.abs(spaced.height-plain.height-191/32)<1);
  assertPdf(await nativePdf(changed));
 }
});

test('MathLive whitespace and typography preserve imported LINE annotations',async t=>{
 const source=makeNewOle('\\begin{aligned}x&=1\\\\[6pt]y&=2\\end{aligned}');
 const {header,data}=inspectOle(source),at=records(source).find(n=>n.code===121).start;
 const comment=Buffer.from('text/plain\0Imported row\0');
 const body=Buffer.concat([data.subarray(0,at),Buffer.from([102,comment.length]),comment,data.subarray(at)]);
 header.writeUInt32LE(body.length,8);
 const annotated=wrapNative(Buffer.concat([header,body]),source);
 const decoded=oleLatex(annotated),live=mathlive.equationTestParse(decoded).bodyToLatex({expandMacro:false});
 assert.notEqual(live,decoded,'exercise the normalized LaTeX path');
 assert.ok(replaceOleLatex(annotated,live).equals(annotated),'reserializing the same rows must keep the imported bytes');
 for(const typography of [{fullSize:12},{fullSize:14},{}]){
  await t.test('normalized submission with '+JSON.stringify(typography),()=>{
   const saved=editFormulaOle(annotated,{latex:live,typography});
   const second=records(saved).find(n=>n.type===4).children.filter(n=>n.type===1)[1];
   assert.equal(second.lineSpacing,191);
   const note=second.children.find(n=>n.type===102);
   assert.ok(note,'the comment must remain in the second LINE');
   assert.deepEqual(inspectOle(saved).data.subarray(note.start+2,note.end),comment);
   assert.equal(Number(readTypography(saved).sizes[0].value),typography.fullSize??12);
   assert.ok(saved.equals(typography.fullSize===14?patchTypography(annotated,typography):annotated));
  });
 }
});

test('mixed gaps bind to the following LINE and stay editable through MathLive',()=>{
 const original=makeNewOle('\\begin{aligned}a&=1\\\\b&=2\\\\ [6pt]cc&=3\\\\[-1bp]d&=4\\end{aligned}');
 const live=mathlive.equationTestParse(oleLatex(original)).bodyToLatex({expandMacro:false});
 const edited=replaceOleLatex(original,live.replace('cc','cc+1'));
 const lines=records(edited).find(n=>n.type===4).children.filter(n=>n.type===1);
 assert.deepEqual(lines.map(n=>n.lineSpacing),[undefined,undefined,191,-32]);
 assert.match(oleLatex(edited),/cc\+1&=3/);
});

for(const gap of ['[6pt]','']){
 test('aligned rejects earlier relations emitted directly in a LINE '+(gap||'without spacing'),()=>{
  for(const lhs of ['P(X{=}0)','P(X{{=}}0)','P(X\\mathrm{=}0)','P(X\\text{=}0)']){
   const latex='\\begin{aligned}'+lhs+'&=p\\\\'+gap+'y&=b\\end{aligned}';
   assert.throws(()=>makeNewOle(latex),/earlier relation|alignment point/,latex);
  }
  // A template slot has its own LINE, so its relation does not compete.
  const valid='\\begin{aligned}\\frac{x=0}{2}&=p\\\\'+gap+'y&=b\\end{aligned}';
  assert.equal(oleLatex(makeNewOle(valid)),valid.replace('[6pt]','[5.96875bp]'));
 });
}

test('PILE rejects horizontal rules and conflicting relation alignment',()=>{
 for(const latex of [
  '\\begin{aligned}x&=1\\\\[2pt]\\hline y&=2\\end{aligned}',
  '\\begin{aligned}x&=1\\\\\\hline y&=2\\end{aligned}',
  '\\begin{gathered}\\hline x\\\\y\\end{gathered}',
  '\\begin{cases}a&b\\\\[2pt]\\hline c&d\\end{cases}'
 ]){
  assert.throws(()=>makeNewOle(latex),/hline|horizontal rule/i);
 }
 assert.throws(()=>makeNewOle('\\mtpile{2}{1}{\\begin{aligned}x&=1\\\\y&=2\\end{aligned}}'),/alignment point/);
});

test('MATRIX and invalid row dimensions are rejected instead of silently discarded',()=>{
 for(const env of ['matrix','pmatrix','bmatrix','array']){
  assert.throws(()=>makeNewOle('\\begin{'+env+'}'+(env==='array'?'{cc}':'')+'a&b\\\\[6pt]c&d\\end{'+env+'}'),/MATRIX cannot store line spacing/);
 }
 for(const gap of ['[6em]','[bad]','[1024bp]','[12pt']){
  assert.throws(()=>makeNewOle('x=a\\\\'+gap+'y=b'),/row spacing/);
 }
 assert.throws(()=>makeNewOle('\\begin{aligned}x&=1\\\\[6pt]\\end{aligned}'),/following row/);
 assert.throws(()=>makeNewOle('\\begin{aligned}x=&1\\\\[6pt]y&=2\\end{aligned}'),/alignment point/);
});

test('displaystyle in a fraction denominator preserves display size and stacked operator limits',async()=>{
 const bayes=String.raw`P(A_i \mid B) = \frac{P(B \mid A_i)\,P(A_i)}{\displaystyle\sum_{j=1}^{n} P(B \mid A_j)\,P(A_j)}`,display=makeNewOle(bayes),plain=makeNewOle(bayes.replace('\\displaystyle',''));
 const decoded=oleLatex(display),mathliveValue=mathlive.equationTestParse(decoded).bodyToLatex({expandMacro:false});assert.match(decoded,/\\displaystyle/);assert.match(mathliveValue,/\\displaystyle/);
 const sum=records(display).find(n=>n.type===3&&n.selector===16);assert.ok(sum);assert.equal(sum.variation&0x40,0x40,'the MTEF summation stores stacked limits');
 const countType10=ole=>records(ole).filter(n=>n.type===10).length;assert.ok(countType10(display)>countType10(plain),'displaystyle writes a full-size native SIZE record in the denominator');
 const reopenedDisplay=makeNewOle(mathliveValue),reopenedSum=records(reopenedDisplay).find(n=>n.type===3&&n.selector===16);assert.ok(reopenedSum.variation&0x40,'displaystyle survives decode, MathLive parse and native save');assert.ok(countType10(reopenedDisplay)>countType10(makeNewOle(oleLatex(plain))));
 const displayIntegral=makeNewOle(String.raw`\tfrac{x}{\displaystyle\int_0^1 t\,dt}`),textIntegral=makeNewOle(String.raw`\tfrac{x}{\int_0^1 t\,dt}`),integral=records(displayIntegral).find(n=>n.type===3&&n.selector===15),inline=records(textIntegral).find(n=>n.type===3&&n.selector===15);
 assert.ok(integral.variation&0x40,'displaystyle selects stacked integral limits');assert.equal(inline.variation&0x40,0,'textstyle retains side limits');
 const preview=await renderNative(display,{raster:false});assert.ok(preview.width>40);assertPdf(await nativePdf(display));
});

test('Laplace text annotation stays outside the integral body after native decoding',async()=>{
 const latex=String.raw`\mathcal{L}\{\,f(t)\,\}(s) = \int_{0^{-}}^{\infty} e^{-st} f(t)\,dt\quad\text{（拉普拉斯变换）}`,ole=makeNewOle(latex),decoded=oleLatex(ole),ast=latexAst(decoded),items=ast.kind==='seq'?ast.items:[],integral=items.find(n=>n.kind==='bigop'&&n.command==='int');
 assert.ok(integral);const containsText=n=>n?.kind==='text'||n?.items?.some(containsText)||n?.body&&containsText(n.body);assert.equal(!!containsText(integral.body),false);
 assert.ok(items.some(n=>n.kind==='text'),'the Chinese explanation remains a separate trailing text item');
 const preview=await renderNative(ole,{raster:false});assert.ok(preview.width>50);assertPdf(await nativePdf(ole));
});

test('single-token alphabets and grouped roman labels keep the next variable and script separate',()=>{
 const input=String.raw`\mathcal Ax_{\rm ref,k}+\mathbb R^2+\mathscr B`;
 const explicit=String.raw`\mathcal{A}x_{\mathrm{ref,k}}+\mathbb{R}^2+\mathscr{B}`;
 assert.deepEqual(makeNewOle(input),makeNewOle(explicit));
 assert.throws(()=>makeNewOle(String.raw`\mathbb x`),/capital Latin/);
 assert.throws(()=>makeNewOle(String.raw`x\rm ref`),/Unsupported/);
 assert.throws(()=>makeNewOle(String.raw`x_{\rm ref`),/Unclosed group/);
});

test('break hints and tight fences use native spacing without joining commands or dropping arbitrary kerns',()=>{
 const input=String.raw`\alpha\allowbreak x+\exp\!\left(-t^4\right)+g\!\bigl(x\bigr)`;
 assert.deepEqual(makeNewOle(input),makeNewOle(String.raw`\alpha x+\exp\left(-t^4\right)+g(x)`));
 for(const source of [String.raw`x\!y`,String.raw`x\!\leftarrow y`,String.raw`x\allowbreaks`,String.raw`\text{a\allowbreak b}`])
  assert.throws(()=>makeNewOle(source),/Negative TeX spacing|Unsupported/);
});

test('aligned leading ampersands anchor unequal rows at the left and preserve the explicit row gap',async()=>{
 const input=String.raw`\begin{aligned}&x=1\\[2bp]&x+z=0\end{aligned}`;
 const ole=makeNewOle(input),pile=records(ole).find(n=>n.type===4);
 assert.equal(pile.halign,1);
 assert.deepEqual(pile.children.filter(n=>n.type===1).map(n=>n.lineSpacing),[undefined,64]);
 assert.equal(publicEquationLatex(oleLatex(ole)),input);
 assert.deepEqual(makeNewOle(oleLatex(ole)),ole);
 const {vector}=parseVectorSvg((await renderNative(ole,{raster:false})).svg);
 assert.equal(vector[0].matrix[4],vector[3].matrix[4]);
 assert.ok(vector[3].matrix[5]>vector[0].matrix[5]);
 const relational=makeNewOle(String.raw`\begin{aligned}&=x\\&=y\end{aligned}`);
 assert.equal(records(relational).find(n=>n.type===4).halign,4);
 assert.throws(()=>makeNewOle(String.raw`\begin{aligned}x&=1\\y&+2\end{aligned}`),/alignment point/);
});

test('direct sums use native custom operators and keep commas inside the main slot',async()=>{
 for(const [placement,selector,variation] of [['_i',22,80],['^n',22,96],['_i^n',22,112],['\\nolimits_i^n',21,48]]){
  const ole=makeNewOle('\\bigoplus'+placement+' f(x,y+z)+w');
  const template=records(ole).find(n=>n.type===3);
  assert.deepEqual([template.selector,template.variation],[selector,variation]);
  const slots=template.children.filter(n=>n.type===1);
  assert.equal(slots.length,4);
  assert.equal(slots[3].children.find(n=>n.type===2).code,0x2295);
  assert.match(oleLatex(ole),/\{f\(x,y\+z\)\}.*\+w$/);
  assert.deepEqual(makeNewOle(oleLatex(ole)),ole);
  const copied=publicEquationLatex(oleLatex(ole));
  assert.match(copied,/^\\bigoplus/);
  assert.deepEqual(makeNewOle(copied),ole);
  assert.deepEqual((await renderNative(ole,{raster:false})).warnings,[]);
 }
 const unbounded=makeNewOle(String.raw`\bigoplus x`);
 assert.equal(oleLatex(unbounded),'⨁x');
 assert.deepEqual(makeNewOle(oleLatex(unbounded)),unbounded);
 assert.deepEqual((await renderNative(unbounded,{raster:false})).warnings,[]);
 assert.equal(oleLatex(makeNewOle(String.raw`\sum_i f(a,b)^2+z`)),String.raw`\sum_{i}{f(a,b)^{2}}+z`);
});

test('a block equation keeps matrix pitch, nested powers and a first-baseline continuation through DOCX',async()=>{
 const input=String.raw`\setlength{\arraycolsep}{3.2pt}
 \begin{aligned}q&=\begin{bmatrix}a&b\\[3pt]c&d\end{bmatrix}
 \begin{bmatrix}u_i^4\\[3pt]v_{j_k}^4\end{bmatrix}\\
 &\quad -g\!\left(u\odot v\right)+q_{\text{out}}\end{aligned}`;
 const ole=makeNewOle(input),list=records(ole),pile=list.find(n=>n.type===4);
 assert.deepEqual([pile.halign,pile.valign],[1,0]);
 assert.equal(list.filter(n=>n.type===5).length,2);
 assert.equal(list.filter(n=>n.type===2&&n.code===0x2299).length,1);
 assert.deepEqual(readTypography(ole).spaces.slice(1,3),[{unit:'pt',value:'21'},{unit:'pt',value:'6.375'}]);
 assert.deepEqual(replaceOleLatex(ole,input),ole);
 const changed=replaceOleLatex(ole,input.replace('3.2pt','2bp'));
 assert.equal(readTypography(changed).spaces[2].value,'4');
 const decoded=oleLatex(ole);
 assert.match(decoded,/v_\{j_\{k\}\}\^\{4\}/);
 const edited=replaceOleLatex(ole,decoded.replace('u_{i}','u_{n}'));
 assert.match(oleLatex(edited),/u_\{n\}/);
 assert.deepEqual(readTypography(edited).spaces,readTypography(ole).spaces);
 const p=await renderNative(edited,{raster:false});
 assert.deepEqual(p.warnings,[]);
 assertPdf(await nativePdf(edited,{forWord:true}));
 const doc=await inspectDocx(await createDocx([{ole:edited}],{fragment:true}));
 assert.deepEqual(doc.objects[0].ole,edited);
 assert.equal(doc.objects[0].latex,oleLatex(edited));
});

test('matrix declarations reject local, conflicting and out-of-range dimensions',()=>{
 const decl=String.raw`\setlength{\arraycolsep}{2bp}`;
 const matrix=String.raw`\begin{bmatrix}a&b\\[2bp]c&d\end{bmatrix}`;
 assert.throws(()=>makeNewOle(decl+matrix+matrix.replace('[2bp]','')),/uniform/);
 assert.throws(()=>makeNewOle(decl+matrix,{spaces:{1:{unit:'%',value:160}}}),/conflicts/);
 assert.throws(()=>makeNewOle(decl+'x'),/matrix is required/);
 assert.throws(()=>makeNewOle('x+'+decl+matrix),/Unsupported/);
 for(const bad of ['-1pt','2em','513bp','NaNpt'])assert.throws(()=>makeNewOle(decl.replace('2bp',bad)+matrix),/spacing/);
});
