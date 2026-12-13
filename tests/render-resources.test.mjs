import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TeXFont} from 'mathjax-full/js/output/svg/fonts/tex.js';
import sharp from 'sharp';
import {inspectOle,oleLatex,replaceOleLatex} from '../src/native.mjs';
import {hash} from '../src/document.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {renderNative,nativePdf} from '../src/font-renderer.mjs';
import {outlineCommands,vectorInkBounds,vectorPdfRequest} from '../src/vector-pdf.mjs';

test('Replacement operators and parametric marks render as SVG and vector PDF without changing native data',async()=>{
 const samples=[String.raw`\coprod_i^n x_i+\bigcap_i^n A_i+\bigcup_i^n B_i`,
  String.raw`\mtjstat{x}+\mtjstat{ABCD}`,String.raw`\oint x+\oiint x+\oiiint x`,
  String.raw`\ointctrclockwise x+\varointclockwise x`];
 for(const latex of samples){
  const ole=makeNewOle(latex),before=Buffer.from(ole),preview=await renderNative(ole),pdf=Buffer.from((await nativePdf(ole)).pdf,'base64');
  assert.ok(preview.width>0&&preview.height>0,latex);
  assert.ok(preview.png.length>100,latex);
  assert.doesNotMatch(preview.svg,/<text\b|data-mjx-error/,latex);
  assert.match(pdf.toString('latin1'),/^%PDF-/,latex);
  assert.doesNotMatch(pdf.toString('latin1'),/\/Subtype\s*\/Image/,latex);
  assert.deepEqual(ole,before,latex);
 }
});

// Check actual painted ink in the middle of each glyph. Calligraphic
// swashes may share the outer edges of two adjacent bounding boxes.
async function checkPaintedCapitals(image,boxes,[x,,width],label){
 const {data,info}=await sharp(image).flatten({background:'white'}).greyscale().raw().toBuffer({resolveWithObject:true});
 const pixel=value=>Math.round((value-x)*info.width/width);
 for(const [i,[left,,right]] of boxes.entries()){
  const inset=(right-left)*.2,start=pixel(left+inset),end=pixel(right-inset);
  let ink=0;
  for(let row=0;row<info.height;row++)for(let col=start;col<end;col++){
   if(data[row*info.width+col]<180)ink++;
  }
  assert.ok(ink>(end-start)*info.height*.03,label+' missing '+String.fromCharCode(65+i));
 }
}

test('All 52 regular math capitals share their TeX outlines across SVG, PNG and Word vector PDF',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'equationlab-capitals-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const font=new TeXFont();
 // Native streams captured before the preview change (v0.8.6). The BMP
 // mathcal exceptions already use Cambria Math alongside Euclid Math One.
 for(const [macro,family,sha] of [
  ['mathbb','MathJax AMS','20a72d0cd9990bf11f90d0c6f59b1a72a080e490858b107156a3e94dc254c6e1'],
  ['mathcal','MathJax Calligraphic','5253ddc7899afd0fe509a04633f4a453c6d81376c30fa6e21be27b54478e8d47']
 ]){
  const ole=makeNewOle('\\'+macro+'{ABCDEFGHIJKLMNOPQRSTUVWXYZ}'),before=Buffer.from(ole);
  assert.equal(hash(inspectOle(ole).native),sha);
  const preview=await renderNative(ole);
  assert.deepEqual(preview.faces.map(f=>f.font),[family]);
  assert.deepEqual(preview.warnings,[]);
  assert.doesNotMatch(preview.svg,/<text\b|data-mjx-error/);
  const {vector,viewBox}=vectorPdfRequest(preview.svg,preview.width,preview.height);
  assert.equal(vector.length,26);
  const boxes=vector.map((item,i)=>{
   const code=65+i,bb=macro==='mathbb';
   const entry=bb?font.getChar('normal',font.getChar('double-struck',code)[3].smp):font.getChar('-tex-calligraphic',code);
   assert.deepEqual(item.commands,outlineCommands('M'+entry[3].p+'Z'),macro+' '+String.fromCharCode(code));
   assert.equal(item.matrix[5],0,'shared baseline');
   const box=vectorInkBounds({vector:[item]}),top=-box[1];
   assert.ok(top>=680&&top<=(bb?705:790),macro+' cap height '+top);
   assert.ok(box[0]>viewBox[0]&&box[1]>viewBox[1]&&box[2]<viewBox[0]+viewBox[2]&&box[3]<viewBox[1]+viewBox[3]);
   return box;
  });
  await checkPaintedCapitals(preview.png,boxes,viewBox,macro+' PNG');
  const pdf=Buffer.from((await nativePdf(ole,{forWord:true})).pdf,'base64');
  assert.match(pdf.toString('latin1'),/^%PDF-/);
  assert.doesNotMatch(pdf.toString('latin1'),/\/Subtype\s*\/Image|\/FontFile\d?\b/);
  // Reopen the PDF independently. A thumbnail alone cannot prove that
  // vectorPDF painted every outline on the actual Word page.
  const file=join(directory,macro+'.pdf'),raster=join(directory,macro+'.png');
  await writeFile(file,pdf);
  execFileSync('/usr/bin/sips',['-s','format','png','-Z',String(preview.width*8),file,'--out',raster]);
  await checkPaintedCapitals(raster,boxes,viewBox,macro+' PDF');
  assert.deepEqual(replaceOleLatex(ole,oleLatex(ole)),before);
  assert.deepEqual(ole,before);
 }
});

test('The expectation symbol clears its square bracket in a mixed Word formula',async()=>{
 const ole=makeNewOle(String.raw`\mathbb{E}[|x_d|^2] = P_{\mathrm{U}}`);
 const preview=await renderNative(ole),{vector}=vectorPdfRequest(preview.svg,preview.width,preview.height);
 const [e,bracket]=vector.slice(0,2).map(item=>vectorInkBounds({vector:[item]}));
 const gap=bracket[0]-e[2];
 assert.ok(gap>=120&&gap<=180,'E to [ ink gap '+gap+'/1000 em');
 assert.deepEqual(preview.warnings,[]);
 const pdf=Buffer.from((await nativePdf(ole,{forWord:true})).pdf,'base64').toString('latin1');
 assert.match(pdf,/\/FontFile2\b/);
 assert.doesNotMatch(pdf,/\/Subtype\s*\/Image/);
});
