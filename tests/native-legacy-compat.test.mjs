import test from 'node:test';
import assert from 'node:assert/strict';
import {MtefReader,makeOle,inspectOle,wrapNative,oleLatex,replaceOleLatex,characters} from '../src/native.mjs';
import {renderNative,nativePdf} from '../src/font-renderer.mjs';
import {publicEquationLatex} from '../src/public-latex.mjs';
import {euclidOne,euclidTwo,mtExtra,windowsSymbol} from './helpers/math-font-profile.mjs';

function editRecords(ole,change){const s=inspectOle(ole),data=change(s),header=Buffer.from(s.header);header.writeUInt32LE(data.length,8);return wrapNative(Buffer.concat([header,data]),ole);}
test('A Windows MathType ANSI SimSun FONT_DEF resolves without altering source bytes',()=>{
 const data=Buffer.from('050100070844534d543700001106cbcecce50000','hex');
 const reader=new MtefReader(data),font=reader.read().records[0];
 assert.equal(font.name,'SimSun');
 assert.equal(font.encoding,6);
 assert.equal(reader.b.subarray(font.start,font.end).toString('hex'),'1106cbcecce500');
});

test('MathType private capitals and center dot use the bound outlines without rewriting Native',async()=>{
 const ole=makeOle('\\mathbb{E}+\\mathcal{N}+\\centerdot'),before=Buffer.from(ole),latex=oleLatex(ole);
 assert.match(latex,/\\mathbb\{E\}/);assert.match(latex,/\\mathcal\{N\}/);assert.match(latex,/\\centerdot/);
 const preview=await renderNative(ole,{raster:false});
 assert.deepEqual(preview.faces.map(f=>f.font),[euclidTwo?'Euclid Math Two':'MathJax AMS','Symbol',euclidOne?'Euclid Math One':'MathJax Calligraphic',mtExtra?'MT Extra':'STIX Two Math']);
 if(windowsSymbol)assert.equal(preview.faces[1].postscript,'SymbolMT');
 if(mtExtra)assert.equal(preview.faces[3].postscript,'MT-Extra');
 assert.ok(preview.svg.includes('1D53C'));assert.ok(preview.svg.includes('1D4A9'));
 assert.deepEqual(replaceOleLatex(ole,latex),before);assert.deepEqual(ole,before);assert.ok((await nativePdf(ole)).pdf);
});

test('A PILE directly inside a fence template retains alignment and renders all rows',async()=>{
 const ole=makeOle('\\left\\{\\mtpile{1}{1}{\\begin{gathered}a=1\\\\b=2\\end{gathered}}\\right.');
 const direct=editRecords(ole,({data,parsed})=>{const root=parsed.records.find(n=>n.type===1),fence=root.children.find(n=>n.type===3),line=fence.children.find(n=>n.type===1),pile=line.children.find(n=>n.type===4);return Buffer.concat([data.subarray(0,line.start),data.subarray(pile.start,pile.end),data.subarray(line.end)]);});
 const latex=oleLatex(direct);assert.match(latex,/\\mtpile\{1\}\{1\}/);const svg=(await renderNative(direct,{raster:false})).svg;assert.ok(svg.includes('data-c="61"'));assert.ok(svg.includes('data-c="62"'));assert.deepEqual(replaceOleLatex(direct,latex),direct);
});

test('Explicit color definitions survive public LaTeX, native preview and a structural edit',async()=>{
 const ole=makeOle('\\textcolor{#ff0000}{\\sin x}+y'),latex=oleLatex(ole);assert.match(latex,/\\textcolor\{#ff0000\}/);
 const preview=await renderNative(ole,{raster:false});assert.match(preview.svg,/fill="#ff0000"/);
 const changed=replaceOleLatex(ole,latex+'+1'),readback=oleLatex(changed);assert.match(readback,/\\textcolor\{#ff0000\}/);assert.match((await renderNative(changed,{raster:false})).svg,/fill="#ff0000"/);
});

test('Consecutive native scripts separated by SIZE records do not become invalid double exponents',async()=>{
 const original=makeOle('x^{a}'),ole=editRecords(original,({data,parsed})=>{const root=parsed.records.find(n=>n.type===1),script=root.children.find(n=>n.type===3);return Buffer.concat([data.subarray(0,script.end),Buffer.from([10]),data.subarray(script.start,script.end),data.subarray(script.end)]);});
 assert.doesNotMatch(oleLatex(ole),/\^\{a\}\^/);assert.ok((await renderNative(ole,{raster:false})).svg.includes('<svg'));assert.deepEqual(replaceOleLatex(ole,oleLatex(ole)),ole);
});

test('An original unmapped glyph stays explicit and byte-preserved instead of blocking the entire formula',async()=>{
 for(const [slot,font,encoding] of [[109,'Euclid Math One','EuclidMath1'],[108,'Euclid Math Two','EuclidMath2'],[108,'Euclid Math One','MTCode']]){
  const token='\\mtmissing{f700}{'+slot+'}{'+font+'}{'+encoding+'}{0}';
  const ole=makeOle('x+'+token+'+y'),before=Buffer.from(ole),latex=oleLatex(ole);
  assert.ok(latex.includes(token));
  const preview=await renderNative(ole,{raster:false});
  assert.equal(preview.warnings.length,1);
  assert.ok(preview.svg.includes('25A1'));
  assert.deepEqual(replaceOleLatex(ole,latex),before);
  const changed=replaceOleLatex(ole,latex+'+1');
  assert.deepEqual(characters(inspectOle(changed).parsed).filter(n=>n.code===0xf700).map(n=>n.fontPosition),[slot]);
 }
});

test('Euclid Math One unencoded 6C has no ink or advance and survives structural edits',async()=>{
 const token='\\mtmissing{f700}{108}{Euclid Math One}{EuclidMath1}{0}';
 const ole=makeOle('\\mathcal{M}'+token+'_a+z'),before=Buffer.from(ole),latex=oleLatex(ole);
 assert.ok(latex.includes('\\mtfont{Euclid Math One}{0}{\\text{\u200b}}'));
 const copied=publicEquationLatex(latex);
 assert.doesNotMatch(copied,/\\(?:mtmissing|square)/);
 const preview=await renderNative(ole,{raster:false});
 assert.deepEqual(preview.warnings,[]);
 assert.equal(preview.svg,(await renderNative(makeOle('\\mathcal{M}_a+z'),{raster:false})).svg);
 assert.equal(preview.svg,(await renderNative(makeOle(copied),{raster:false})).svg);
 assert.deepEqual(replaceOleLatex(ole,latex),before);
 const changed=replaceOleLatex(ole,latex+'+\\frac{1}{y}');
 for(const result of [ole,changed]){
  const {parsed}=inspectOle(result),glyphs=characters(parsed).filter(n=>n.code===0xf700);
  assert.deepEqual(glyphs.map(n=>[n.fontPositionSize,n.fontPosition,n.encoding]),[[1,108,'EuclidMath1']]);
  const style=parsed.records.filter(n=>n.type===8)[-glyphs[0].typeface-1];
  assert.equal(parsed.records.filter(n=>n.type===17)[style.font-1].name,'Euclid Math One');
  assert.ok((await nativePdf(result,{forWord:true})).pdf);
 }
 assert.ok((await nativePdf(makeOle(token),{forWord:true})).pdf);
 assert.deepEqual(ole,before);
});
