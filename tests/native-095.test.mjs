import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {
  makeOle, inspectOle, wrapNative, oleLatex, nativePreservingLatex, nativeRgbColor,
  replaceOleLatex, editCharacters, characters,
} from '../src/native.mjs';
import {patchTypography} from '../src/typography-native.mjs';
import {renderNative} from '../src/font-renderer.mjs';
import {normalizeLatex} from '../src/latex-normalize.mjs';
import {publicEquationLatex, publicLatexBrowserScript} from '../src/public-latex.mjs';
import {vectorPdfRequest} from '../src/vector-pdf.mjs';

const tex=String.raw;
const flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children??[])]);
const records=ole=>flatten(inspectOle(ole).parsed.records);
const template=ole=>records(ole).find(n=>n.type===3);
const canonical=text=>oleLatex(makeOle(text));
const render=ole=>renderNative(ole,{raster:false});

test('MathLive empty and double arrows retain their native annotation slots',async()=>{
 for(const [input,variation] of [
   [tex`\xrightarrow{\placeholder{}}`,0x24],
   [tex`\xrightarrow[below]{}`,0x28],
   [tex`\xrightleftharpoons{a}`,6],
   [tex`\xrightleftharpoons[b]{a}`,14],
 ]){
  const ole=makeOle(input),arrow=template(ole);
  assert.equal(arrow.selector,14);
  assert.equal(arrow.variation,variation);
  assert.equal(template(makeOle(oleLatex(ole))).variation,variation);
  assert.doesNotMatch((await render(ole)).svg,/data-mjx-error/);
 }
});

test('single enclosure edges, side limits and baseless scripts round-trip',async()=>{
 for(const [edge,mask] of [['left',2],['right',4],['top',8],['bottom',16]]){
  const input='\\enclose{'+edge+'}{a}';
  assert.equal(template(makeOle(input)).variation,mask);
  assert.equal(canonical(input),input);
  assert.ok((await render(makeOle(input))).width>0);
 }
 const limit=makeOle(tex`\lim\nolimits_{x\to 0} f`);
 assert.equal(template(limit).selector,27);
 assert.match(oleLatex(limit),/^\\lim\\nolimits /);
 assert.equal(template(makeOle(oleLatex(limit))).selector,27);
 assert.equal(template(makeOle(tex`\lim_{x\to0}f`)).selector,23);
 for(const input of ['^2','_i','_i^2',tex`\frac{^2}{_k}`]){
   const latex=canonical(input);
   assert.match(latex,/\{\}[_^]/);
   assert.equal(canonical(latex),latex);
 }
});

test('paste normalization is scoped to math, handles nested groups and leaves canonical input stable',()=>{
 const literal=tex`\text{𝑥 \{abc\}}+\mtfont{𝓐}{0}{x}+\bigcirc`;
 assert.equal(normalizeLatex(literal),literal);
 assert.equal(canonical(tex`\bm{\alpha}`),canonical(tex`\boldsymbol{\alpha}`));
 for(const input of [
   '𝐱+𝑥+𝒙+𝒜+𝔸+𝔵+𝟙+𝟐+𝛼+𝜷+𝕫',
   tex`\bm{x}+\textbf{A}+\textstyle\Biggl(\bigl[a\bigr]\Biggr)`,
   tex`\sum_{\substack{i=1\\j=2}}^n a_i\pmod{p^{k+1}}`,
   tex`\left\{x\middle|x>0\right\}`,
 ]){
   const normalized=normalizeLatex(input);
   assert.equal(normalizeLatex(normalized),normalized);
   const ole=makeOle(input),latex=oleLatex(ole);
   assert.equal(canonical(latex),latex);
   assert.deepEqual(replaceOleLatex(ole,latex),ole);
 }
 assert.throws(()=>makeOle('😀'),/Non-BMP/);
 assert.throws(()=>makeOle(tex`\bigunknown{a}`),/Unsupported LaTeX/);
});

test('CMYK native definitions preserve ink components, browser and CLI agree on public RGB',async()=>{
 const text=tex`\mtcmyk{100}{320}{900}{253}{\frac{a}{b}}`;
 const original=makeOle(text),latex=oleLatex(original);
 assert.equal(latex,text);
 for(const body of ['a+b',tex`x^2+\sqrt{y}`]){
  const expression=tex`\mtcmyk{100}{320}{900}{253}`+'{'+body+'}';
  const packed=makeOle(expression),decoded=oleLatex(packed);
  assert.equal((decoded.match(/\\mtcmyk/g)??[]).length,1);
  assert.deepEqual(inspectOle(makeOle(decoded)).native,inspectOle(packed).native);
 }
 const definition=records(original).find(n=>n.type===16);
 assert.deepEqual(definition.components,[100,320,900,253]);
 assert.equal(definition.options,1);
 assert.equal(nativeRgbColor(definition),'#ab8213');
 assert.match((await render(original)).svg,/#ab8213/i);
 assert.deepEqual(inspectOle(makeOle(latex)).native,inspectOle(original).native);
 const publicLatex=tex`\textcolor{#ab8213}{\frac{a}{b}}`;
 assert.equal(publicEquationLatex(latex),publicLatex);
 const browser={};runInNewContext(publicLatexBrowserScript(),browser);
 assert.equal(browser.publicEquationLatex(latex),publicLatex);
 assert.throws(()=>makeOle(tex`\mtcmyk{0}{0}{0}{1001}{x}`),/CMYK/);
 assert.ok(nativeRgbColor({options:1,components:[1001,0,0,0]}) instanceof Error);
});

test('native Symbol and MT Extra omissions and control spaces produce vector ink',async()=>{
 const input=tex`\iddots\measuredangle\sphericalangle\bigcirc\nsubset\nsupset″≙♦♥`;
 const ole=makeOle(input),latex=oleLatex(ole);
 assert.equal(canonical(latex),latex);
 const chars=characters(inspectOle(ole).parsed);
 assert.equal(chars.map(n=>n.char).join(''),'⋰∡∢○⊄⊅″≙♦♥');
 assert.deepEqual(chars.slice(0,4).map(n=>n.fontPosition),[0x4e,0x52,0x53,0x64]);
 assert.deepEqual(chars.filter(n=>'⊄″♦♥'.includes(n.char)).map(n=>n.fontPosition),[0xcb,0xb2,0xa8,0xa9]);
 const preview=await render(ole);
 assert.deepEqual(preview.warnings,[]);
 const space=makeOle(tex`x\mtspace{1}y\mtspace{7}z`);
 assert.deepEqual(records(space).filter(n=>n.typeface===24).map(n=>n.code),[0xef01,0xef07]);
 assert.equal(canonical(oleLatex(space)),oleLatex(space));
 assert.ok((await render(space)).width>0);
});

test('common relations in aligned piles round-trip on their direct CHAR',async()=>{
 const input=tex`\begin{aligned}x&\in A\\f&\mapsto g\\p&\Rightarrow q\\a&\subseteq B\\x&\propto y\end{aligned}`;
 const ole=makeOle(input),latex=oleLatex(ole);
 assert.equal(canonical(latex),latex);
 assert.equal(records(ole).find(n=>n.type===4).halign,4);
 assert.ok((await render(ole)).height>0);
});

test('native dashed and dotted matrix rules survive re-encoding and vector export',async()=>{
 const outputs=[];
 for(const v of [0,2]){
  const input='\\mtmatrix{1}{'+v+'}{1}'+tex`{\mtpartition{023}{320}{\begin{array}{cc}\frac{x}{z}&y\\q&s\end{array}}}`;
  const original=makeOle(input),latex=oleLatex(original);
  const matrix=records(makeOle(latex)).find(n=>n.type===5);
  assert.deepEqual(matrix.rowPartitions,[56]);assert.deepEqual(matrix.colPartitions,[11]);
  assert.equal(matrix.vjust,v);
  assert.equal(canonical(latex),latex);
  assert.doesNotMatch(publicEquationLatex(latex),/\\mt/);
  const preview=await render(original);
  assert.match(preview.svg,/data-equation-rule="dotted"/);
  assert.match(preview.svg,/data-equation-rule="dashed"/);
  assert.ok(vectorPdfRequest(preview.svg,preview.width,preview.height).vector.some(v=>v.strokeWidth>0&&v.commands.filter(c=>c.op==='M').length>1));
  outputs.push(preview.svg);
 }
 assert.notEqual(outputs[0],outputs[1]);
});

function nudge(ole,predicate,dx,dy){
 const {header,data}=inspectOle(ole),target=records(ole).find(predicate);
 const offset=Buffer.alloc(7);offset[0]=target.options|8;offset[1]=offset[2]=128;
 offset.writeInt16LE(dx,3);offset.writeInt16LE(dy,5);
 const body=Buffer.concat([data.subarray(0,target.start+1),offset,data.subarray(target.start+2)]);
 header.writeUInt32LE(body.length,8);
 return wrapNative(Buffer.concat([header,body]),ole);
}

test('nudge offsets change vector placement by exact physical distances and preserve sibling advances',async()=>{
 const original=makeOle('xyz'),nudged=nudge(original,n=>n.code===121,32,-64);
 const vector=async ole=>{
  const {svg,width,height}=await render(ole);
  return vectorPdfRequest(svg,width,height).vector.map(v=>v.matrix.slice(-2));
 };
 const before=await vector(original),after=await vector(nudged);
 assert.equal(before.length,3);assert.equal(after.length,3);
 assert.deepEqual(before[0],after[0]);assert.deepEqual(before[2],after[2]);
 assert.ok(Math.abs((after[1][0]-before[1][0])*12/1000-1)<0.001);
 assert.ok(Math.abs((after[1][1]-before[1][1])*12/1000-2)<0.001);
 const {parsed}=inspectOle(nudged);
 const offset=characters(parsed)[1].offset;
 const changed=editCharacters(nudged,{[offset]:'b'});
 assert.equal(nativePreservingLatex(inspectOle(changed).parsed),'xbz');
 const patched=patchTypography(changed,{fullSize:18});
 assert.deepEqual(records(patched).find(n=>n.code===98).nudge,[32,-64]);
 assert.throws(()=>replaceOleLatex(patched,'abc'),{code:'native-layout'});
});

test('native offsets on line, script, template, table, pile and mark reach the renderer',async()=>{
 for(const [input,type] of [
  ['z_0',1],['z_0',3],[tex`\frac{x}{y}`,3],
  [tex`\begin{gathered}a\\b\end{gathered}`,4],
  [tex`\begin{matrix}a&b\end{matrix}`,5],["x'",6],[tex`\hat{z}`,6],
 ]){
  const original=makeOle(input),shifted=nudge(original,n=>n.type===type,3,-9);
  assert.throws(()=>oleLatex(shifted),{code:'native-layout'});
  const preview=await render(shifted);
  assert.match(preview.svg,/data-equation-nudge="3,-9"/,input);
  assert.ok(preview.width>0);
 }
});

test('all assigned Mathematical Alphanumeric Symbols can be written to 16-bit MTCode',()=>{
 const letters=[];
 for(let i=0x1d400;i<=0x1d7ff;i++){
  const ch=String.fromCodePoint(i);
  if(/\p{Assigned}/u.test(ch))letters.push(ch);
 }
 const equation=letters.join('');
 assert.doesNotMatch(normalizeLatex(equation),/[\u{1d400}-\u{1d7ff}]/u);
 const ole=makeOle(equation);
 assert.equal(characters(inspectOle(ole).parsed).length,letters.length);
 assert.equal(canonical(oleLatex(ole)),oleLatex(ole));
});
