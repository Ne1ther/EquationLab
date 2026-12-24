import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DOMParser,XMLSerializer} from '@xmldom/xmldom';
import JSZip from 'jszip';
import sharp from 'sharp';
import {inspectOle,oleLatex,replaceOleLatex,wrapNative} from '../src/native.mjs';
import {publicEquationLatex} from '../src/public-latex.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {renderNative} from '../src/font-renderer.mjs';
import {hash} from '../src/document.mjs';
import {vectorPdfRequest,vectorInkBounds} from '../src/vector-pdf.mjs';
import {windowsSymbol,euclidOne,euclidTwo,mtExtra} from './helpers/math-font-profile.mjs';
import {localLegacyOptions} from './helpers/local-legacy-evidence.mjs';

const tex=String.raw;
const identity=tex`\begin{matrix}Identity=x&Identity'=1\end{matrix}`;

function near(actual,expected,tolerance,label){
 assert.ok(Math.abs(actual-expected)<tolerance,`${label}: expected ${expected} ± ${tolerance}, got ${actual}`);
}

function identityGeometry(preview,continued){
 const {vector}=vectorPdfRequest(preview.svg,preview.width,preview.height),pt=preview.fullSize/1000;
 const [firstI,,,,,,,firstY,firstEquals,firstX,secondI,,,,,,,secondY,prime,secondEquals,one,zero]=vector;
 assert.equal(vector.length,continued?22:21);
 near((firstY.matrix[4]-firstI.matrix[4])*pt,31.3125,.12,'Identity left cell I-to-y step');
 near((secondY.matrix[4]-secondI.matrix[4])*pt,31.3125,.32,'Identity right cell I-to-y step');
 near((firstX.matrix[4]-firstEquals.matrix[4])*pt,9.9375,.25,'relation-to-variable origin distance');
 near((one.matrix[4]-secondEquals.matrix[4])*pt,8.0625,.15,'relation-to-digit origin distance');
 near((prime.matrix[4]-secondY.matrix[4])*pt,5.625,.08,'prime offset to the right of y');
 near((secondY.matrix[5]-prime.matrix[5])*pt,.6875,.08,'prime lift over the y baseline');
 near(prime.matrix[0]*preview.fullSize,12,.01,'native Symbol prime point size');
 if(continued){
  near((zero.matrix[4]-one.matrix[4])*pt,6,.03,'continuous decimal digits in the matrix cell');
  assert.equal(one.matrix[5],zero.matrix[5]);
 }
 return vector;
}

async function checkIdentityGeometry(source){
 const input=Buffer.from(source);
 const original=await renderNative(source,{raster:false}),edited=replaceOleLatex(source,oleLatex(source).replace(/=1(?=\\end\{matrix\})/,'=10'));
 const continued=await renderNative(edited,{raster:false});
 const before=identityGeometry(original,false),after=identityGeometry(continued,true);
 for(const row of [before,after]){
  const bounds=row.map(glyph=>vectorInkBounds({vector:[glyph]}));
  for(const [base,next] of [[17,18],[18,19],[19,20],...(row.length===22?[[20,21]]:[])]){
   assert.ok(bounds[base][2]<bounds[next][0],`Visible glyphs ${base} and ${next} overlap`);
  }
 }
 assert.deepEqual(source,input);
 return original;
}

async function overlapPixels(preview){
 // The italic ink may share horizontal bounds. Verify the strokes stay
 // disjoint by rasterizing alternating glyphs on one shared pixel grid.
 const dom=new DOMParser().parseFromString(preview.svg,'image/svg+xml'),serializer=new XMLSerializer();
 const mask=async parity=>{
  const clone=dom.cloneNode(true);
  for(const [index,node] of Array.from(clone.getElementsByTagName('use')).entries()){
   if(index%2!==parity)node.parentNode.removeChild(node);
  }
  return sharp(Buffer.from(serializer.serializeToString(clone))).resize({width:1600}).ensureAlpha().raw().toBuffer();
 };
 const [even,odd]=await Promise.all([mask(0),mask(1)]);
 assert.equal(even.length,odd.length);
 let overlap=0;
 // Fractional coverage at both edges can come from the antialiasing filter.
 // Require both masks to cover at least half a pixel to count it as ink.
 for(let i=3;i<even.length;i+=4)if(even[i]>=128&&odd[i]>=128)overlap++;
 return overlap;
}

test('Identity matrix redraw keeps original letter, relation and full-size prime placements without colliding italic pairs',async()=>{
 const preview=await checkIdentityGeometry(makeNewOle(identity));
 assert.equal(await overlapPixels(preview),0,'Identity has compact but separate visible strokes');
 for(const pair of ['fY','fV','kJ']){
  const rendered=await renderNative(makeNewOle(pair),{raster:false});
  assert.ok(rendered.faces.some(face=>face.postscript==='TimesNewRomanPS-ItalicMT'));
  assert.equal(await overlapPixels(rendered),0,`${pair} has no visible ink overlap`);
 }
});

test('Math capitals clear adjacent italic strokes and scripts without widening ordinary scripts',async()=>{
 for(const [latex,scriptX] of [
  [tex`\mathbb{Q}f`],[tex`\mathbb{Q}j`],[tex`\mathcal{A}x`],[tex`\mathcal{D}^f`],
  [tex`\mathbb{Q}f^2`],[tex`\mathcal{D}_i^f`],
  [tex`\mathbb{R}^n`,mtExtra?755.3:800.1],[tex`\mathbb{E}_X`,euclidTwo?749.9:745.1],[tex`\mathcal{L}_2`,euclidOne?721.9:768.1]
 ]){
  const preview=await renderNative(makeNewOle(latex),{raster:false});
  const {vector}=vectorPdfRequest(preview.svg,preview.width,preview.height);
  assert.ok(vector.length>=2,latex);
  assert.equal(await overlapPixels(preview),0,latex);
  // Original 12 pt script origins in 1/1000 em. A blanket increase in
  // script spacing would pass the collision check but lose the fit.
  if(scriptX!==undefined)near(vector[1].matrix[4],scriptX,1,latex);
 }
});

test('The original MathType Identity matrix redraws and rebuilds from the historical Word copy',localLegacyOptions,async()=>{
 const file=new URL('../.local/word-catalog-skill-20261120/skill-编号完成.docx',import.meta.url);
 const zip=await JSZip.loadAsync(await readFile(file)),source=await zip.file('word/embeddings/oleObject6.bin').async('nodebuffer');
 assert.equal(hash(inspectOle(source).native),'f8b0c78efdf8c4ebbe07473f6a326205a5324a6f0b8aecf63119e6b2513443f5');
 await checkIdentityGeometry(source);
});

test('Repeated native prime ink retains the base size, while an explicit prime keeps its script size',async()=>{
 for(const count of [1,2,3]){
  const preview=await renderNative(makeNewOle("y"+"'".repeat(count)),{raster:false});
  const [base,...marks]=vectorPdfRequest(preview.svg,preview.width,preview.height).vector;
  assert.equal(marks.length,count);
  assert.ok(preview.faces.some(face=>face.postscript===(windowsSymbol?'SymbolMT':'Symbol')));
  for(const [i,mark] of marks.entries()){
   assert.equal(mark.matrix[0],base.matrix[0]);
   assert.equal(mark.matrix[5],marks[0].matrix[5]);
   if(i)assert.ok(marks[i-1].matrix[4]<mark.matrix[4]);
  }
 }
 const explicit=await renderNative(makeNewOle(tex`y^{\prime}`),{raster:false});
 const [base,mark]=vectorPdfRequest(explicit.svg,explicit.width,explicit.height).vector;
 assert.ok(mark.matrix[0]<base.matrix[0]*.7);
});

test('Primed function names stay contiguous and editable, with distinct fixed and template parentheses',async()=>{
 const source=makeNewOle(tex`\tanh\left(x\right)=\frac{e^x-e^{-x}}{e^x+e^{-x}}\quad \tanh'\left(x\right)=1-\left(\frac{2}{1+e^{-2x}}\right)^2`);
 const decoded=oleLatex(source);
 assert.match(decoded,/\\mtembD\{\\tanh \}\\left\(x\\right\)/,'primed function stays intact rather than splitting into tan + h');
 assert.equal(publicEquationLatex(decoded),tex`\tanh \left(x\right)=\frac{e^{x}-e^{-x}}{e^{x}+e^{-x}}\quad \tanh'\left(x\right)=1-\left(\frac{2}{1+e^{-2x}}\right)^{2}`);
 const edited=replaceOleLatex(source,decoded.replace(/\^\{2\}$/,'^{3}'));
 const before=inspectOle(source).native,after=inspectOle(edited).native;
 assert.equal(after.length,before.length,'digit-only edit preserves exact native MTEF length');
 let changedBytes=0;
 for(let i=0;i<before.length;i++)if(before[i]!==after[i])changedBytes++;
 assert.equal(changedBytes,1,'changing ^2 to ^3 patches only the single character byte');
 const plain=await renderNative(makeNewOle(tex`\tanh(x)`),{raster:false});
 const fenced=await renderNative(makeNewOle(tex`\tanh\left(x\right)`),{raster:false});
 const spaced=await renderNative(makeNewOle(tex`\tanh x`),{raster:false});
 const firstParen=p=>vectorInkBounds({vector:[vectorPdfRequest(p.svg,p.width,p.height).vector[4]]});
 const fixedInk=firstParen(plain),templateInk=firstParen(fenced);
 const stretch=(templateInk[3]-templateInk[1])/(fixedInk[3]-fixedInk[1]);
 assert.ok(stretch>1.15&&stretch<1.4,'template covers a full line with FenceOver, fixed parentheses keep their text size');
 assert.ok(fenced.width<plain.width+2,'short fenced function argument adds no bogus thin space before (');
 const fencedStarts=[...fenced.svg.matchAll(/data-mml-node="(?:mi|mstyle)"[^>]*transform="translate\(([^,)]+)/g)].map(m=>Number(m[1]));
 const spacedStarts=[...spaced.svg.matchAll(/data-mml-node="mi"[^>]*transform="translate\(([^,)]+)/g)].map(m=>Number(m[1]));
 assert.ok(spacedStarts.at(-1)-fencedStarts.at(-1)>120,'function-to-variable spacing still preserves thin space when not fenced');
 const primed=await renderNative(makeNewOle(tex`\tanh'\left(x\right)`),{raster:false});
 assert.match(primed.svg,/data-mml-node="TeXAtom" data-mjx-texclass="OP"[^>]*>(?:(?!<\/g><g data-mml-node="mo").)*data-c="74".*data-c="61".*data-c="6E".*data-c="68"/,'tanh prime stays inside one function OP atom');
 assert.ok(primed.height<fenced.height+1.5,'prime on ascender function letter h stays level instead of floating high above h');
 // Function-typeface (tf=2) parentheses must not be wrapped in \mathop and sprayed with thin spaces.
 const fnParenSource=makeNewOle(tex`\tanh(x)`),{native:fnNative,parsed:fnParsed}=inspectOle(fnParenSource);
 const patched=Buffer.from(fnNative);
 for(const c of fnParsed.records.find(r=>r.type===1).children.filter(r=>r.type===2&&(r.code===0x28||r.code===0x29))){
  // CHAR record layout: tag(1), options(1), typeface(1 = tf+128), ...
  patched[28+c.start+2]=128+2;
 }
 const fnParenOle=wrapNative(patched,fnParenSource);
 const fnParenRendered=await renderNative(fnParenOle,{raster:false});
 assert.ok(fnParenRendered.width<plain.width+1,'function-typeface parentheses add no bogus thin spaces around tanh(x)');
 // Superscript on a tall fenced fraction must sit near the top of the closing fence
 // (ScrBoxClass 0x681e43..0x681ebe aligns sup math axis to base.top + 0.1*em),
 // use full-sized caps and a straight stem, and follow MathType 7.8 0x679aa0
 // whole-point ceiling + PicturePadding = 2pt margins on all four sides.
 const tallSup=await renderNative(makeNewOle(tex`1-\left(\frac{2}{1+e^{-2x}}\right)^3`),{raster:false});
 const supY=Number(/data-mml-node="TeXAtom" transform="translate\([^,]+,([^)]+)\)(?:[^"]*)"[^>]*><g data-mml-node="mn"[^>]*><use data-c="33"/.exec(tallSup.svg)?.[1]);
 assert.ok(supY>1000,`tall fenced fraction superscript should follow 0x681e43 top anchor, got y=${supY}`);
 const pieces=[...tallSup.svg.matchAll(/href="#MJX-\d+-TEX-(SymbolMT|Geometric)-F0([EF][678])"/g)];
 assert.deepEqual(pieces.map(m=>m[2]),['E6','E7','E8','F6','F7','F8']);
 assert.ok(pieces.every(m=>m[1]===(windowsSymbol?'SymbolMT':'Geometric')));
 assert.ok(tallSup.width<80,`assembled fence with 2pt PicturePadding keeps width compact, got ${tallSup.width}`);
 assert.equal(tallSup.width,Math.round(tallSup.width),'MathType 0x679aa0 picture width is rounded to integer points');
 assert.equal(tallSup.height,Math.round(tallSup.height),'MathType 0x679aa0 picture height is rounded to integer points');
 assert.equal(tallSup.depth,Math.round(tallSup.depth),'MathType 0x679aa0 picture depth is rounded to integer points');
 const fullTanh=await renderNative(source,{raster:false});
 assert.ok(fullTanh.height>=33&&fullTanh.height<=39,`full tanh equation height matches Windows MathType 37pt WMF closely, got ${fullTanh.height}`);
 assert.ok(fullTanh.depth>=12&&fullTanh.depth<=15,`full tanh equation depth matches Windows MathType 14pt WMF closely, got ${fullTanh.depth}`);
});

test('Function-open uses EF01, with a separate gap for variables and explicit spaces',async()=>{
 for(const name of ['tanh','sin','cos']){
  const command='\\'+name;
  const position=async suffix=>{
   const p=await renderNative(makeNewOle(command+suffix),{raster:false});
   const {vector}=vectorPdfRequest(p.svg,p.width,p.height);
   return vector[name.length].matrix[4]*p.fullSize/1000;
  };
  const start=await position('(x)');
  near(start,await position(tex`\left(x\right)`),.01,name+' fixed and template origins');
  near(await position(' x')-start,61/32,.01,name+' Function-to-variable thin space');
  near(await position(tex`\,(x)`)-start,1,.01,name+' explicit point space');
 }
});

test('A scripted absolute value retains the native line height next to an axis-aligned plus',async()=>{
 const preview=await renderNative(makeNewOle(tex`a\ast b+\left|x^{\ast}\right|`),{raster:false});
 assert.deepEqual([preview.width,preview.height,preview.depth],[52,22,8]);
});

test('Windows operator spacing and fence geometry survive a single-digit edit in a two-cell matrix',async()=>{
 const source=makeNewOle(tex`\begin{matrix}\tanh(x)=\frac{e^x-e^{-x}}{e^x+e^{-x}}&\mtembD{\tanh}\left(x\right)=1-\left(\frac{2}{1+e^{-2x}}\right)^2\end{matrix}`);
 const edited=replaceOleLatex(source,oleLatex(source).replace(/\^\{2\}(?=\\end)/,'^{3}'));
 assert.match(oleLatex(edited),/\^\{3\}\\end/);
 const draw=async ole=>{
  const p=await renderNative(ole,{raster:false});
  return {size:[p.width,p.height,p.depth],...vectorPdfRequest(p.svg,p.width,p.height)};
 };
 const before=await draw(source),after=await draw(edited);
 assert.deepEqual(after.size,before.size);
 assert.deepEqual(after.viewBox,before.viewBox);
 assert.deepEqual(after.vector.slice(0,-1),before.vector.slice(0,-1));
 assert.deepEqual(after.vector.at(-1).matrix,before.vector.at(-1).matrix);
 assert.notDeepEqual(after.vector.at(-1).commands,before.vector.at(-1).commands);
 const boxes=after.vector.map(g=>vectorInkBounds({vector:[g]}));
 for(const [i,j] of [[9,10],[10,11],[15,16],[16,17],[30,31],[36,37],[37,38]]){
  const gap=(boxes[j][0]-boxes[i][2])*384/1000;
  assert.ok(gap>=82&&gap<=104,'binary gap '+i+' in native units: '+gap);
 }
});
