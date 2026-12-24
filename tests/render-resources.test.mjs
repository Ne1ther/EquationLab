import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TeXFont} from 'mathjax-full/js/output/svg/fonts/tex.js';
import sharp from 'sharp';
import {inspectOle,oleLatex,replaceOleLatex,wrapNative} from '../src/native.mjs';
import {hash} from '../src/document.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {renderNative,nativePdf} from '../src/font-renderer.mjs';
import {outlineCommands,vectorInkBounds,vectorPdfRequest} from '../src/vector-pdf.mjs';
import {fontMetricsBinary} from '../src/native-text-fonts.mjs';
import {euclidOne,euclidTwo,mtExtra,windowsSymbol} from './helpers/math-font-profile.mjs';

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

// Request the Windows slots directly, independently of the renderer's
// MTCode decoder. Only the locally installed font supplies the outlines.
async function originalGlyphs(font,slots){
 const face={font,style:0,characters:Object.keys(slots).map(Number),fontPositions:slots};
 const response=JSON.parse(execFileSync(await fontMetricsBinary(),{input:JSON.stringify({faces:[face]})}));
 assert.equal(response.error,undefined);
 const result=response.faces[0];
 assert.equal(result.postscript,font==='MT Extra'?'MT-Extra':font==='Symbol'?'SymbolMT':font.replaceAll(' ',''));
 return result.glyphs;
}

test('All 52 regular math capitals retain the selected outlines across SVG, PNG and Word vector PDF',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'equationlab-capitals-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const font=new TeXFont();
 // Equation Lab 0.8.8 build 126 emits the original v0.8.6 streams below.
 // Preserve those inputs independently of the current Windows-compatible
 // writer, including the eight Cambria Math BMP exceptions in mathcal.
 const historical={
  mathbb:
   'HAAAAAIAIsOCAQAAVADjAFDxVQAAAAAADADjAAUBAAYFRFNNVDYAABNXaW5BbGxCYXNpY0NvZGVQYWdlcwARBVRpbWVz'+
   'IE5ldyBSb21hbgARA1N5bWJvbAARBUNvdXJpZXIgTmV3ABEETVQgRXh0cmEAEgAIIS9Fj0QvQVD0EA9HX0FQ8h8eQVD0'+
   'FQ9BAPRF9CX0j0JfQQD0EA9DX0EA9I9F9CpfSPSPQQD0EA9A9I9Bf0j0EA9BKl9EX0X0X0X0X0EPDAEAAQABAgICAgAC'+
   'AAEBAQADAAEABAAAE0V1Y2xpZE1hdGgyABEGRXVjbGlkIE1hdGggVHdvAAgFAAoBAAIEf4DwQQIEf4HwQgIEf4LwQwIE'+
   'f4PwRAIEf4TwRQIEf4XwRgIEf4bwRwIEf4fwSAIEf4jwSQIEf4nwSgIEf4rwSwIEf4vwTAIEf4zwTQIEf43wTgIEf47w'+
   'TwIEf4/wUAIEf5DwUQIEf5HwUgIEf5LwUwIEf5PwVAIEf5TwVQIEf5XwVgIEf5bwVwIEf5fwWAIEf5jwWQIEf5nwWgAA',
  mathcal:
   'HAAAAAIAIsOMAQAAVADjAFDxVQAAAAAADADjAAUBAAYFRFNNVDYAABNXaW5BbGxCYXNpY0NvZGVQYWdlcwARBVRpbWVz'+
   'IE5ldyBSb21hbgARA1N5bWJvbAARBUNvdXJpZXIgTmV3ABEETVQgRXh0cmEAEgAIIS9Fj0QvQVD0EA9HX0FQ8h8eQVD0'+
   'FQ9BAPRF9CX0j0JfQQD0EA9DX0EA9I9F9CpfSPSPQQD0EA9A9I9Bf0j0EA9BKl9EX0X0X0X0X0EPDAEAAQABAgICAgAC'+
   'AAEBAQADAAEABAAAE0V1Y2xpZE1hdGgxABEGRXVjbGlkIE1hdGggT25lAAgFABEFQ2FtYnJpYSBNYXRoAAgGAAoBAAIE'+
   'fwDxQQIAfiwhAgR/AvFDAgR/A/FEAgB+MCECAH4xIQIEfwbxRwIAfgshAgB+ECECBH8J8UoCBH8K8UsCAH4SIQIAfjMh'+
   'AgR/DfFOAgR/DvFPAgR/D/FQAgR/EPFRAgB+GyECBH8S8VMCBH8T8VQCBH8U8VUCBH8V8VYCBH8W8VcCBH8X8VgCBH8Y'+
   '8VkCBH8Z8VoAAA=='
 };
 for(const [macro,family,sha] of [
  ['mathbb','MathJax AMS','20a72d0cd9990bf11f90d0c6f59b1a72a080e490858b107156a3e94dc254c6e1'],
  ['mathcal','MathJax Calligraphic','5253ddc7899afd0fe509a04633f4a453c6d81376c30fa6e21be27b54478e8d47']
 ]){
  const ole=wrapNative(Buffer.from(historical[macro],'base64')),before=Buffer.from(ole);
  assert.equal(hash(inspectOle(ole).native),sha);
  const preview=await renderNative(ole),bb=macro==='mathbb';
  const current=makeNewOle('\\'+macro+'{ABCDEFGHIJKLMNOPQRSTUVWXYZ}');
  const modern=await renderNative(current);
  const original=bb?euclidTwo:euclidOne,face=bb?'Euclid Math Two':'Euclid Math One';
  const slots=Object.fromEntries(Array.from({length:26},(_,i)=>[65+i,65+i]));
  const primary=original?await originalGlyphs(face,slots):null;
  const extra=bb&&mtExtra?await originalGlyphs('MT Extra',{67:0xa3,78:0xa5,81:0xa4,82:0xa1,90:0xa2}):null;
  // Current MTEF uses MT Extra for five sets, while the original streams
  // select Euclid Math Two throughout. The N counter differs in the two fonts.
  const distinct=original&&!!extra;
  if(!distinct)assert.deepEqual(modern,preview,macro+' old and new outlines, raster and geometry');
  else assert.deepEqual([modern.width,modern.height,modern.depth],[preview.width,preview.height,preview.depth]);
  assert.deepEqual(replaceOleLatex(current,oleLatex(current)),current);
  for(const [source,p] of distinct?[[ole,preview],[current,modern]]:[[ole,preview]]){
   const sets=extra&&(source===current||!original)?extra:null;
   const expected=[original?face:family];
   if(sets)expected.push('MT Extra');
   assert.deepEqual(p.faces.map(f=>f.font),expected);
   assert.deepEqual(p.warnings,[]);
   assert.doesNotMatch(p.svg,/<text\b|data-mjx-error/);
   const {vector,viewBox}=vectorPdfRequest(p.svg,p.width,p.height);
   assert.equal(vector.length,26);
   const boxes=vector.map((item,i)=>{
    const code=65+i,glyph=sets?.[code]??primary?.[code];
    const entry=bb?font.getChar('normal',font.getChar('double-struck',code)[3].smp):font.getChar('-tex-calligraphic',code);
    const path=glyph?glyph.path:'M'+entry[3].p;
    assert.deepEqual(item.commands,outlineCommands(path+'Z'),macro+' '+String.fromCharCode(code));
    assert.equal(item.matrix[5],0,'shared baseline');
    const box=vectorInkBounds({vector:[item]}),top=-box[1];
    assert.ok(top>=680&&top<=(bb?705:790),macro+' cap height '+top);
    assert.ok(box[0]>viewBox[0]&&box[1]>viewBox[1]&&box[2]<viewBox[0]+viewBox[2]&&box[3]<viewBox[1]+viewBox[3]);
    return box;
   });
   await checkPaintedCapitals(p.png,boxes,viewBox,macro+' PNG');
   const pdf=Buffer.from((await nativePdf(source,{forWord:true})).pdf,'base64');
   assert.match(pdf.toString('latin1'),/^%PDF-/);
   assert.doesNotMatch(pdf.toString('latin1'),/\/Subtype\s*\/Image|\/FontFile\d?\b/);
   // Reopen the PDF independently. A thumbnail alone cannot prove that
   // vectorPDF painted every outline on the actual Word page.
   const file=join(directory,macro+'.pdf'),raster=join(directory,macro+'.png');
   await writeFile(file,pdf);
   execFileSync('/usr/bin/sips',['-s','format','png','-Z',String(p.width*8),file,'--out',raster]);
   await checkPaintedCapitals(raster,boxes,viewBox,macro+' PDF');
  }
  assert.deepEqual(replaceOleLatex(ole,oleLatex(ole)),before);
  assert.deepEqual(ole,before);
 }
});

test('The expectation symbol clears its square bracket in a mixed Word formula',async()=>{
 const ole=makeNewOle(String.raw`\mathbb{E}[|x_d|^2] = P_{\mathrm{U}}`);
 const preview=await renderNative(ole),{vector}=vectorPdfRequest(preview.svg,preview.width,preview.height);
 const [e,bracket]=vector.slice(0,2).map(item=>vectorInkBounds({vector:[item]}));
 const gap=bracket[0]-e[2];
 if(windowsSymbol||euclidTwo){
  // Half a thin space separates the two cells. The visible gap also
  // includes the trailing bearing of E and the leading bearing of [.
  const left=windowsSymbol?(await originalGlyphs('Symbol',{91:91}))[91].left:41.016;
  const capital=euclidTwo?(await originalGlyphs('Euclid Math Two',{69:69}))[69]:{advance:677,right:640};
  const expected=1000/12+left+capital.advance-capital.right;
  assert.ok(Math.abs(gap-expected)<.1,'E to [ ink gap '+gap+'/1000 em, expected '+expected);
 }else assert.ok(gap>=120&&gap<=180,'E to [ ink gap '+gap+'/1000 em');
 assert.deepEqual(preview.warnings,[]);
 const pdf=Buffer.from((await nativePdf(ole,{forWord:true})).pdf,'base64').toString('latin1');
 assert.match(pdf,/\/FontFile2\b/);
 assert.doesNotMatch(pdf,/\/Subtype\s*\/Image/);
});
