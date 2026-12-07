import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {DOMParser} from '@xmldom/xmldom';
import sharp from 'sharp';
import {nativePdf,renderNative} from '../src/font-renderer.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {inspectOle,replaceOleLatex,oleLatex} from '../src/native.mjs';
import {outlineCommands,vectorPdfRequest,vectorInkBounds} from '../src/vector-pdf.mjs';

test('Ink bounds measure transformed Bezier extrema and intersect nested viewports',()=>{
 const svg='<svg viewBox="0 0 10 10"><g transform="translate(-5 2) scale(2)"><path d="M0 0Q10 20 20 0"/></g></svg>';
 assert.deepEqual(vectorInkBounds(vectorPdfRequest(svg,1,1)),[-5,2,35,22]);
 const cubic='<svg viewBox="0 0 10 10"><path d="M0 0C0 20 20 20 20 0"/></svg>';
 assert.deepEqual(vectorInkBounds(vectorPdfRequest(cubic,1,1)),[0,0,20,15]);
 const clipped='<svg viewBox="0 0 100 100"><svg x="10" y="20" width="30" height="40" viewBox="0 0 30 40"><path d="M0 -100L30 100"/></svg></svg>';
 assert.deepEqual(vectorInkBounds(vectorPdfRequest(clipped,1,1)),[10,20,40,60]);
});

test('Native outlines become PDF vector paths without bitmap XObjects',async()=>{
 for(const latex of ['x+1','\\frac{a+b}{\\sqrt{x^2+y^2}}','\\int_0^1 x^2','\\iint_D f(x,y)','\\begin{bmatrix}a&b\\\\c&d\\end{bmatrix}','\\begin{vmatrix}a&b\\\\c&d\\end{vmatrix}','\\hat{x}+\\sin{x}']){
  const ole=makeNewOle(latex),before=Buffer.from(ole),preview=await renderNative(ole),result=await nativePdf(ole),pdf=Buffer.from(result.pdf,'base64');
  assert.ok(pdf.length>500);assert.match(pdf.toString('latin1'),/^%PDF-/);assert.doesNotMatch(pdf.toString('latin1'),/\/Subtype\s*\/Image/);
  assert.equal(result.width,Math.round(preview.width*2540/72));assert.equal(result.height,Math.round(preview.height*2540/72));assert.deepEqual(ole,before);
  assert.ok(vectorPdfRequest(preview.svg,preview.width,preview.height).vector.length>0);
 }
});
test('Nested SVG delimiter viewports retain their translation and clipping in PDF',()=>{
 const result=vectorPdfRequest('<svg viewBox="0 0 100 100"><svg x="10" y="20" width="30" height="40" viewBox="0 -5 30 40"><path d="M0 -100L0 100"/></svg></svg>',12,12);
 assert.deepEqual(result.vector[0].matrix,[1,0,0,1,10,25]);
 assert.deepEqual(result.vector[0].clips,[{matrix:[1,0,0,1,0,0],rect:[10,20,30,40]}]);
});
test('Rounded-box native exports preserve the corners drawn in SVG',async()=>{
 const ole=makeNewOle(String.raw`\enclose{roundedbox}{x}`),before=Buffer.from(ole);
 const preview=await renderNative(ole),dom=new DOMParser().parseFromString(preview.svg,'image/svg+xml');
 const borderElement=Array.from(dom.getElementsByTagName('rect')).find(rect=>rect.hasAttribute('rx'));
 assert.ok(borderElement,'MathJax draws this template as a rounded SVG rectangle');
 const [x,y,w]=['x','y','width'].map(name=>Number(borderElement.getAttribute(name)));
 const {vector,viewBox}=vectorPdfRequest(preview.svg,preview.width,preview.height);
 const border=vector.find(part=>part.fill==='none'&&part.strokeWidth>0);
 assert.ok(border.commands.filter(command=>command.op==='C').length>=4,'all four corners must have curves');
 const {data,info}=await sharp(preview.png).raw().toBuffer({resolveWithObject:true});
 const [a,b,c,d,e,f]=border.matrix,[vx,vy,vw,vh]=viewBox;
 const alpha=(x,y)=>{
  const col=Math.floor((a*x+c*y+e-vx)*preview.width*8/vw);
  const row=Math.floor((b*x+d*y+f-vy)*preview.height*8/vh);
  return data[(row*info.width+col)*info.channels+info.channels-1];
 };
 assert.equal(alpha(x,y),0,'the old right-angle corner must be transparent');
 assert.ok(alpha(x+w/2,y)>200,'the straight border must stay visible');
 const pdf=Buffer.from((await nativePdf(ole)).pdf,'base64').toString('latin1');
 assert.match(pdf,/^%PDF-/);assert.doesNotMatch(pdf,/\/Subtype\s*\/Image/);
 assert.deepEqual(ole,before);
});
test('Vector rounded radii inherit the missing axis, clamp to the rectangle and keep zero radii square',()=>{
 const commands=attrs=>vectorPdfRequest('<svg viewBox="0 0 100 100"><rect x="10" y="20" width="30" height="40" '+attrs+'/></svg>',12,12).vector[0].commands;
 assert.deepEqual(commands('ry="7"'),commands('rx="7"'));
 assert.deepEqual(commands('rx="90" ry="50"')[0].values,[25,20]);
 assert.deepEqual(commands('rx="0" ry="8"'),commands(''));
});
test('Outline normalization preserves relative geometry and reflected curve controls',()=>{
 assert.deepEqual(outlineCommands('M1 2h3v4q1 2 3 4t5 6z'),[
  {op:'M',values:[1,2]},{op:'L',values:[4,2]},{op:'L',values:[4,6]},
  {op:'Q',values:[5,8,7,10]},{op:'Q',values:[9,12,12,16]},{op:'Z',values:[]}
 ]);
 const arc=outlineCommands('M0 0A2 2 0 0 0 4 4');assert.ok(arc.slice(1).every(c=>c.op==='C'));assert.deepEqual(arc.at(-1).values.slice(-2),[4,4]);
 assert.throws(()=>outlineCommands('M0 0A2 2 0 2 0 4 4'),/Invalid vector arc/);
});
test('Unmodified structure editing keeps every original native and companion byte',()=>{
 const original=makeNewOle('\\frac{x+1}{y}'),before=inspectOle(original).native;
 assert.deepEqual(replaceOleLatex(original,oleLatex(original)),original);
 assert.deepEqual(inspectOle(replaceOleLatex(original,oleLatex(original))).native,before);
});
test('Image/PDF size limits fail with actionable guidance and preserve the native formula',async()=>{
 const svg='<svg viewBox="0 0 1 1"><path d="M0 0L1 1"/></svg>';
 assert.equal(vectorPdfRequest(svg,10000,10000).width,10000);
 for(const [width,height] of [[10000.01,1],[1,10000.01]])assert.throws(()=>vectorPdfRequest(svg,width,height),/10,000 pt.*add line breaks or reduce the font size/);
 for(const [width,height] of [[0,1],[1,NaN],[-1,1]])assert.throws(()=>vectorPdfRequest(svg,width,height),/Invalid vector output dimensions/);
 const ole=makeNewOle(Array.from({length:400},(_,i)=>`x_{${i}}`).join('+')),before=Buffer.from(ole),preview=await renderNative(ole,{raster:false});
 assert.ok(preview.width>10000);assert.ok(preview.svg.includes('<path'));
 await assert.rejects(nativePdf(ole),/10,000 pt.*add line breaks or reduce the font size/);
 assert.deepEqual(ole,before);
});
test('Hybrid real-font PDF embeds TrueType subsets compactly without CFF bloat and preserves colors',async()=>{
 for(const [label,latex,maxBytes] of [
  ['x_{y^2}','x_{y^2}',35_000],
  ['complex',String.raw`\frac{\partial f}{\partial x_{y^2}} = \sum_{i=1}^{n} \alpha_i`,35_000],
  ['stix delimiters',String.raw`\left(\frac{a}{b}\right)`,35_000],
  ['stix operator',String.raw`a \geqslant b`,35_000],
  ['cjk',String.raw`\text{中文}+x`,35_000],
  ['white on dark',String.raw`\textcolor{#ffffff}{x^2+1}`,35_000],
  ['red colored',String.raw`\textcolor{#ff0000}{x^2+1}`,35_000]
 ]){
  const ole=makeNewOle(latex),before=Buffer.from(ole),result=await nativePdf(ole),pdf=Buffer.from(result.pdf,'base64'),text=pdf.toString('latin1');
  assert.match(text,/^%PDF-/,label);
  assert.ok(text.includes('Equation Lab Vector Preview v1'),`${label} keeps creator`);
  assert.match(text,/\/Font\b/,`${label} embeds real font`);
  assert.match(text,/\/FontFile2\b/,`${label} embeds TrueType subset`);
  assert.doesNotMatch(text,/\/FontFile3\b/,`${label} must not embed CFF/OTF tables`);
  assert.doesNotMatch(text,/\/Subtype\s*\/Image/,`${label} must stay vector`);
  assert.ok(pdf.length<maxBytes,`${label} PDF size ${pdf.length}B exceeds ${maxBytes}B`);
  assert.deepEqual(ole,before);
 }
 // Verify colored formulas carry non-black fill color in the rendered SVG & PDF request.
 const whitePreview=await renderNative(makeNewOle(String.raw`\textcolor{#ffffff}{x^2+1}`),{raster:false});
 assert.match(whitePreview.svg,/fill="#ffffff"/i);
});
test('Word PDF and thumbnail share outlines while retaining independent baseline and scale',async()=>{
 const ole=makeNewOle(String.raw`\frac{a_{1}}{b^2}`),thumbnail={maxWidth:144,maxHeight:75};
 const original=await renderNative(ole,thumbnail);
 const result=await nativePdf(ole,{forWord:true,wordLayout:{retainedPosition:-24},thumbnail});
 assert.deepEqual(result.png,original.png);
 assert.match(Buffer.from(result.pdf,'base64').toString('latin1'),/\/FontFile2\b/);
 const invalid=await nativePdf(ole,{thumbnail:{scale:0}});
 assert.equal(invalid.png,undefined);
 assert.match(Buffer.from(invalid.pdf,'base64').toString('latin1'),/^%PDF-/);
});

test('Font metrics helper rejects invalid or unsafe text-glyph payloads',()=>{
 const binary=['../bin/EquationFontMetrics','../.build/release/EquationFontMetrics','../.build/out/Products/Release/EquationFontMetrics','../.build/debug/EquationFontMetrics']
  .map(candidate=>fileURLToPath(new URL(candidate,import.meta.url))).find(existsSync);
 assert.ok(binary,'EquationFontMetrics binary must exist');
 const run=payload=>{
  const out=spawnSync(binary,[],{input:JSON.stringify(payload),encoding:'utf8',maxBuffer:8_000_000});
  assert.equal(out.status,0,out.stderr);
  return JSON.parse(out.stdout);
 };
 const metrics=run({faces:[{font:'Times New Roman',style:2,characters:[0x78]}]});
 const xGlyph=metrics.faces[0].glyphs['120'];
 assert.equal(xGlyph.trueType,true);assert.equal(xGlyph.postscript,'TimesNewRomanPS-ItalicMT');assert.ok(xGlyph.glyphId>0);
 const baseOutline={matrix:[1,0,0,-1,0,0],commands:[{op:'M',values:[0,0]},{op:'L',values:[10,10]}],fill:'#000000',stroke:'none',strokeWidth:0,clips:[],lineCap:'butt',lineJoin:'miter',glyph:{postscript:xGlyph.postscript,glyphId:xGlyph.glyphId,code:0x78,syntheticItalic:false}};
 const baseRequest={vector:[baseOutline],viewBox:[0,-1000,1000,1000],width:12,height:12};
 const valid=run(baseRequest);
 assert.equal(valid.error,undefined);assert.match(Buffer.from(valid.pdf,'base64').toString('latin1'),/\/FontFile2\b/);
 const invalidCases=[
  ['path traversal postscript',{...baseOutline,glyph:{...baseOutline.glyph,postscript:'../etc/passwd'}}],
  ['dot-prefixed system font',{...baseOutline,glyph:{...baseOutline.glyph,postscript:'.SFNS-Regular'}}],
  ['bundled OTF font',{...baseOutline,glyph:{...baseOutline.glyph,postscript:'STIXTwoMath-Regular'}}],
  ['unknown font',{...baseOutline,glyph:{...baseOutline.glyph,postscript:'NonExistentFont-FakeMT'}}],
  ['zero glyphId',{...baseOutline,glyph:{...baseOutline.glyph,glyphId:0}}],
  ['overflow glyphId',{...baseOutline,glyph:{...baseOutline.glyph,glyphId:70000}}],
  ['mismatched glyphId for code',{...baseOutline,glyph:{...baseOutline.glyph,glyphId:xGlyph.glyphId+1}}],
  ['surrogate code',{...baseOutline,glyph:{...baseOutline.glyph,code:0xd800}}],
  ['negative code',{...baseOutline,glyph:{...baseOutline.glyph,code:-1}}],
  ['stroked glyph',{...baseOutline,stroke:'#000000',strokeWidth:10}],
  ['unfilled glyph',{...baseOutline,fill:'none'}],
  ['mirrored matrix',{...baseOutline,matrix:[-1,0,0,-1,0,0]}]
 ];
  for(const [label,outline]of invalidCases){
  const res=run({...baseRequest,vector:[outline]});
  assert.ok(typeof res.error==='string'&&res.error.length>0,`${label} must be rejected`);
 }
});

test('Upright STIX OTF integrals stay vector paths while regular text embeds TrueType subsets, and empty paths are skipped',async()=>{
 const ole=makeNewOle('\\int_0^1 x^2');
 const result=await nativePdf(ole);
 const pdf=Buffer.from(result.pdf,'base64').toString('latin1');
 assert.match(pdf,/^%PDF-/);
 assert.match(pdf,/\/FontFile2\b/,'ordinary characters must stay TrueType subsets');
 assert.doesNotMatch(pdf,/\/FontFile3\b/,'STIX OTF integral must draw as vector path, not CFF/FontFile3');
 assert.doesNotMatch(pdf,/\/Subtype\s*\/Image/);

 // P1-2: zero-command empty <path d=""/> must be ignored rather than emitting blank vector ops.
 const parsed=vectorPdfRequest('<svg viewBox="0 0 10 10"><path d=""/><path d="M0 0L10 10"/></svg>',10,10);
 assert.equal(parsed.vector.length,1);
 assert.deepEqual(parsed.vector[0].commands,[{op:'M',values:[0,0]},{op:'L',values:[10,10]}]);
});
