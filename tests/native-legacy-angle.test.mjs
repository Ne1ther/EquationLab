import test from 'node:test';
import assert from 'node:assert/strict';
import {makeOle,inspectOle,wrapNative,oleLatex,replaceOleLatex,characters,editCharacters} from '../src/native.mjs';
import {renderNative,nativePdf} from '../src/font-renderer.mjs';
import {vectorPdfRequest,vectorInkBounds} from '../src/vector-pdf.mjs';
import {createDocx,inspectDocx,replaceDocxEquation,hash} from '../src/document.mjs';
import {windowsSymbol} from './helpers/math-font-profile.mjs';

// An original synthetic expression, encoded with the old fixed-size Symbol
// CHAR pair: MTCode 2329/232A and Symbol positions E1/F1. No document fixture.
function oldFixedAngles(latex){
 const old=makeOle(latex),{parsed,data,header}=inspectOle(old),records=[];
 // The current writer uses the original MathType pair. Synthesize the
 // previous Equation Lab Unicode spelling independently for comparison.
 function walk(nodes){for(const n of nodes){if(n.type===2&&[0x2329,0x232a].includes(n.code))records.push(n);if(n.children)walk(n.children);}}
 walk(parsed.records);assert.ok(records.length>0);
 const pieces=[];let offset=0;
 for(const n of records){
  assert.equal(n.options,4);assert.equal(n.typeface,6);
  pieces.push(data.subarray(offset,n.start));const record=Buffer.from(data.subarray(n.start,n.fontPositionOffset));
  record[1]=0;record.writeUInt16LE(n.code===0x2329?0x27e8:0x27e9,n.codeOffset-n.start);
  pieces.push(record);offset=n.end;
 }
 pieces.push(data.subarray(offset));const mtef=Buffer.concat(pieces),h=Buffer.from(header);h.writeUInt32LE(mtef.length,8);
 return {modern:wrapNative(Buffer.concat([h,mtef]),old),old};
}
const angleState=ole=>characters(inspectOle(ole).parsed).filter(n=>[0x2329,0x232a,0x27e8,0x27e9].includes(n.code)).map(({code,typeface,fontPosition})=>({code,typeface,fontPosition}));

test('Old fixed-size MathType angles decode as mathematical brackets and no-op saves retain the entire OLE',()=>{
 const {modern,old}=oldFixedAngles('\\langle u+v\\rangle+\\frac{1}{3}'),before=Buffer.from(old),latex=oleLatex(old);
 assert.equal(latex,oleLatex(modern));assert.match(latex,/\\langle u\+v\\rangle/);
 assert.deepEqual(angleState(old),[{code:0x2329,typeface:6,fontPosition:0xe1},{code:0x232a,typeface:6,fontPosition:0xf1}]);
 assert.deepEqual(replaceOleLatex(old,latex),before);assert.deepEqual(editCharacters(old,{}),before);assert.deepEqual(old,before);
});

test('Old and modern fixed angles use the same real Symbol outlines in vector SVG and PDF',async()=>{
 const {modern,old}=oldFixedAngles('\\langle u+v\\rangle+\\frac{1}{3}'),before=Buffer.from(old);
 const oldPreview=await renderNative(old,{raster:false}),modernPreview=await renderNative(modern,{raster:false});
 assert.equal(oldPreview.svg,modernPreview.svg);assert.deepEqual(oldPreview.warnings,[]);
 assert.equal(oldPreview.faces.find(face=>face.font==='Symbol')?.postscript,windowsSymbol?'SymbolMT':'Symbol');
 assert.ok(oldPreview.faces.every(face=>face.font==='Symbol'||face.font==='Times New Roman'));
 assert.match(oldPreview.svg,windowsSymbol?/data-c="2329"/:/data-c="3008"/);
 assert.match(oldPreview.svg,windowsSymbol?/data-c="232A"/:/data-c="3009"/);
 assert.doesNotMatch(oldPreview.svg,/<(?:text|image)\b|data-mjx-error/);
 const box=/viewBox="([^"]+)"/.exec(oldPreview.svg)[1].split(/\s+/).map(Number),ink=vectorInkBounds(vectorPdfRequest(oldPreview.svg,1,1));
 assert.ok(ink[0]>=box[0]&&ink[1]>=box[1]&&ink[2]<=box[0]+box[2]&&ink[3]<=box[1]+box[3]);
 const pdf=Buffer.from((await nativePdf(old)).pdf,'base64');assert.equal(pdf.subarray(0,5).toString(),'%PDF-');assert.doesNotMatch(pdf.toString('latin1'),/\/Subtype\s*\/Image\b/);
 assert.deepEqual(old,before);
});

test('Character edits preserve old bracket codes and positions; structural edits keep public angle semantics',async()=>{
 const {old}=oldFixedAngles('\\langle u+v\\rangle+\\frac{1}{3}'),u=characters(inspectOle(old).parsed).find(n=>n.char==='u'),edited=editCharacters(old,{[u.offset]:'w'});
 assert.deepEqual(angleState(edited),angleState(old));assert.match(oleLatex(edited),/\\langle w\+v\\rangle/);
 assert.deepEqual((await renderNative(edited,{raster:false})).warnings,[]);
 const rebuilt=replaceOleLatex(old,oleLatex(old)+'+\\sqrt{z}'),decoded=oleLatex(rebuilt);
 assert.match(decoded,/\\langle u\+v\\rangle/);assert.match(decoded,/\\sqrt\{z\}/);
 assert.deepEqual((await renderNative(rebuilt,{raster:false})).warnings,[]);assert.ok((await nativePdf(rebuilt)).pdf);
 assert.deepEqual(replaceOleLatex(rebuilt,decoded),rebuilt);
});

test('The Symbol outline alias does not replace the declared outlines of another native font',async()=>{
 const source=makeOle('\\star\\star'),original=inspectOle(source),native=Buffer.from(original.native);
 const glyphs=characters(original.parsed);assert.equal(glyphs.length,2);assert.ok(glyphs.every(n=>n.typeface<0));
 for(const [i,n]of glyphs.entries())native.writeUInt16LE(0x2329+i,28+n.offset);
 const font=original.parsed.records.find(n=>n.type===17&&n.name==='Cambria Math');
 assert.ok(font);
 const legacyNative=Buffer.concat([native.subarray(0,28+font.start+2),Buffer.from('STIX Two Math\0'),native.subarray(28+font.end)]);
 legacyNative.writeUInt32LE(legacyNative.length-28,8);
 const stix=wrapNative(legacyNative,source),before=Buffer.from(stix),preview=await renderNative(stix,{raster:false});
 assert.match(preview.svg,/data-c="2329"/);assert.match(preview.svg,/data-c="232A"/);assert.doesNotMatch(preview.svg,/data-c="300[89]"/);
 assert.ok(preview.faces.some(face=>face.font==='STIX Two Math'));
 const latex=oleLatex(stix);assert.match(latex,/\\mtstix\{[^}]+\}\{0\}\{2329\}\{\\langle \}.*\\mtstix\{[^}]+\}\{0\}\{232a\}\{\\rangle \}/);
 const rebuilt=replaceOleLatex(stix,latex+'+1');
 assert.deepEqual(characters(inspectOle(rebuilt).parsed).slice(0,2).map(n=>n.code),[0x2329,0x232a]);
 assert.deepEqual(stix,before);
});

test('DOCX readback and save preserve old bracket OLEs and unrelated formula objects',async()=>{
 const {old}=oldFixedAngles('\\frac{\\langle u+v\\rangle}{3}'),base=await createDocx([{latex:'x'},{latex:'y'}]),parsed=await inspectDocx(base);
 parsed.zip.file(parsed.objects[0].path,old);const input=await parsed.zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'}),opened=await inspectDocx(input);
 assert.equal(opened.objects[0].previewError,undefined);assert.match(opened.objects[0].latex,/\\langle u\+v\\rangle/);
 const noop=await inspectDocx(await replaceDocxEquation(input,0,opened.objects[0].latex));
 assert.deepEqual(noop.objects[0].ole,old);assert.equal(noop.objects[1].nativeSha256,opened.objects[1].nativeSha256);
 const edited=await inspectDocx(await replaceDocxEquation(input,0,opened.objects[0].latex+'+2'));
 assert.match(edited.objects[0].latex,/\\langle u\+v\\rangle/);assert.equal(hash(edited.objects[1].ole),hash(opened.objects[1].ole));
});

test('Stretching angle templates keep their existing public LaTeX and native bytes',async()=>{
 const source=makeOle('\\left\\langle\\frac{u}{v}\\right\\rangle'),before=Buffer.from(source),latex=oleLatex(source);
 assert.match(latex,/\\left\\langle/);assert.match(latex,/\\right\\rangle/);
 assert.deepEqual(replaceOleLatex(source,latex),before);assert.deepEqual((await renderNative(source,{raster:false})).warnings,[]);assert.deepEqual(source,before);
});
