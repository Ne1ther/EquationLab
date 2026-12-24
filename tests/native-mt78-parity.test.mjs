import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {characters,editCharacters,inspectOle,nativeLatex,oleLatex,parseNative,wrapNative} from '../src/native.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {editFormulaOle,readTypography} from '../src/typography-native.mjs';
import {renderNative} from '../src/font-renderer.mjs';
import {localLegacyOptions} from './helpers/local-legacy-evidence.mjs';
import {euclidOne,euclidTwo,mtExtra} from './helpers/math-font-profile.mjs';

const tex=String.raw;
const flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children??[])]);
const chars=ole=>characters(inspectOle(ole).parsed);
const wire=ole=>chars(ole).map(c=>[c.code,c.typeface,c.fontPosition]);
function editAndRestore(ole,label){
 const {parsed,data}=inspectOle(ole),latex=nativeLatex(parsed);
 assert.deepEqual(editFormulaOle(ole,{latex}),ole,label);
 const changed=editFormulaOle(ole,{latex:latex+'+1'});
 assert.equal(oleLatex(changed),latex+'+1',label);
 const restored=editFormulaOle(changed,{latex});
 assert.equal(oleLatex(restored),latex,label);
 for(const result of [changed,restored]){
  assert.deepEqual(inspectOle(result).data.subarray(0,parsed.headerEnd),data.subarray(0,parsed.headerEnd),label);
 }
 return restored;
}

test('Native math spacing uses the control face without changing literal text or inventing a negative kern',async()=>{
 const ole=makeNewOle(tex`\,\:\;\ \quad\qquad\thinspace\enspace`);
 assert.deepEqual(wire(ole),[0xef08,0xef03,0xef04,0xef03,0xef05,0xef06,0xef02,0xef04,0xef03].map(c=>[c,24,undefined]));
 assert.deepEqual(wire(editAndRestore(ole)),wire(ole));
 assert.equal(readTypography(ole).styles.length,12);
 assert.throws(()=>makeNewOle(tex`x\!y`),/Negative TeX spacing/);
 assert.deepEqual(chars(makeNewOle('\\text{日\u2009本}')).map(c=>c.code),[0x65e5,0x2009,0x672c]);
 const p=await renderNative(makeNewOle(tex`x\,x\:x\;x\quad x\qquad x`),{raster:false});
 assert.deepEqual(p.warnings,[]);
});

test('Fixed bars use Text FE under both Symbol profiles, expanding fences keep their side-specific decorations',()=>{
 for(const font of ['Symbol','Times New Roman']){
  const ole=makeNewOle(tex`\|x\Vert_2`,{styles:{6:{font}}});
  assert.deepEqual(wire(ole).filter(([c])=>c===0x2016),[[0x2016,12,undefined],[0x2016,12,undefined]]);
  assert.equal(readTypography(ole).styles[11].font,'SimSun');
  assert.deepEqual(wire(editAndRestore(ole)),wire(ole));
 }
 const fences=makeNewOle(tex`\left\langle\left\Vert x\right\|\right\rangle`);
 assert.deepEqual(wire(fences).filter(([,face])=>face===22).map(([c])=>c),[0xec09,0xec0a,0x2329,0x232a]);
 assert.deepEqual(wire(editAndRestore(fences)),wire(fences));
});

test('MT Extra ellipses, h-bar and script l carry their one-byte glyph positions',async()=>{
 const ole=makeNewOle(tex`\ldots\cdots\vdots\ddots\hbar\ell`);
 assert.deepEqual(wire(ole),[[0x2026,11,0x4b],[0x22ef,11,0x4c],[0x22ee,11,0x4d],[0x22f1,11,0x4f],[0x210f,11,0x68],[0x2113,11,0x6c]]);
 assert.deepEqual(wire(editAndRestore(ole)),wire(ole));
 assert.deepEqual((await renderNative(ole,{raster:false})).warnings,[]);
});

test('All 52 capitals use Windows-compatible MTCode, encoding, font and glyph positions',async()=>{
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ',extra={C:0xa3,N:0xa5,Q:0xa4,R:0xa1,Z:0xa2};
 for(const [cmd,base,bmp,family,encoding,outline] of [
  ['mathbb',0xf080,{C:'ℂ',H:'ℍ',N:'ℕ',P:'ℙ',Q:'ℚ',R:'ℝ',Z:'ℤ'},'Euclid Math Two','EuclidMath2','MathJax AMS'],
  ['mathcal',0xf100,{B:'ℬ',E:'ℰ',F:'ℱ',H:'ℋ',I:'ℐ',L:'ℒ',M:'ℳ',R:'ℛ'},'Euclid Math One','EuclidMath1','MathJax Calligraphic']
 ]){
  const ole=makeNewOle('\\'+cmd+'{'+alphabet+'}'),nodes=flatten(inspectOle(ole).parsed.records);
  const fonts=nodes.filter(n=>n.type===17),styles=nodes.filter(n=>n.type===8);
  assert.equal(oleLatex(ole),[...alphabet].map(c=>'\\'+cmd+'{'+c+'}').join(''));
  for(const [i,c] of chars(ole).entries()){
   const letter=alphabet[i],mt=cmd==='mathbb'&&extra[letter];
   assert.equal(c.code,bmp[letter]?.charCodeAt(0)??base+i);
   assert.equal(c.fontPositionSize,1);
   assert.equal(c.fontPosition,mt||65+i);
   assert.equal(c.encoding,mt?'MTExtra':encoding);
   if(mt)assert.equal(c.typeface,11);
   else assert.equal(fonts[styles[-c.typeface-1].font-1].name,family);
  }
  assert.deepEqual(wire(editAndRestore(ole)),wire(ole));
  const preview=await renderNative(ole,{raster:false});
  const original=cmd==='mathbb'?euclidTwo:euclidOne;
  const expected=[original?family:outline];
  if(cmd==='mathbb'&&mtExtra)expected.push('MT Extra');
  assert.deepEqual(preview.faces.map(f=>f.font),expected);
  if(original)assert.equal(preview.faces[0].postscript,family.replaceAll(' ',''));
  if(cmd==='mathbb'&&mtExtra)assert.equal(preview.faces[1].postscript,'MT-Extra');
  assert.deepEqual(preview.warnings,[]);
 }
});

test('Unrecoverable MT Extra replacements stay visible and individually replaceable',()=>{
 const token='\\mtmissing{fffd}{110}{MT Extra}{MTExtra}{0}',ole=makeNewOle('x'+token+'y');
 assert.deepEqual(wire(editAndRestore(ole))[1],[0xfffd,11,0x6e]);
 assert.deepEqual(wire(editFormulaOle(ole,{latex:'x\\,y'}))[1],[0xef08,24,undefined]);
 assert.throws(()=>makeNewOle(token.replace('110','111')),/Invalid preserved missing glyph/);
});

test('A rejected Windows TeX control stays literal and retains its status while the rest remains editable',()=>{
 const {parsed,data,header}=inspectOle(makeNewOle('x')),root=parsed.records.find(n=>n.type===1);
 const comment=Buffer.from('TeX Input Language\0\\unknown{x}\0');
 const flagged=Buffer.from([...tex`\unknown`].flatMap(c=>[2,0x80,129,c.charCodeAt(0),0]));
 const mtef=Buffer.concat([data.subarray(0,parsed.headerEnd),Buffer.from([102,comment.length]),comment,
  data.subarray(parsed.headerEnd,root.start+2),flagged,data.subarray(root.start+2)]);
 header.writeUInt32LE(mtef.length,8);
 const source=wrapNative(Buffer.concat([header,mtef]));
 assert.equal(oleLatex(source),tex`\text{\\unknown}x`);
 assert.ok(inspectOle(editAndRestore(source)).data.includes(flagged));
 const letter=chars(source)[1];
 assert.equal(letter.editable,false);
 assert.throws(()=>editCharacters(source,{[letter.offset]:'z'}),/Unparsed/);
 assert.equal(oleLatex(editFormulaOle(source,{latex:'y+2'})),'y+2');
});

const corpus=name=>JSON.parse(readFileSync(new URL('../.local/mt78-parity/'+name+'.json',import.meta.url)));
function fromWindows(item){
 const data=Buffer.from(item.mtefBase64,'base64'),{header}=inspectOle(makeNewOle('x'));
 header.writeUInt32LE(data.length,8);
 const native=Buffer.concat([header,data]),{parsed}=parseNative(native);
 assert.equal(parsed.consumed,data.length);
 assert.equal(parsed.application,'DSMT7');
 assert.deepEqual([...data.subarray(0,5)],[5,1,0,7,8]);
 return {parsed,ole:wrapNative(native)};
}

for(const [key,count] of [['passA',78],['passC',80]]){
 test('Windows 7.8 '+key+' opens, renders and structurally edits every returned MTEF',localLegacyOptions,async()=>{
  const rows=corpus('win-from-windows')[key].filter(r=>r.mtefBase64);
  assert.equal(rows.length,count);
  const badText=parsed=>flatten(parsed.records).filter(n=>n.type===2&&n.options===0x80).map(n=>n.code);
  for(const row of rows){
   const {parsed,ole}=fromWindows(row),latex=nativeLatex(parsed);
   assert.ok(latex,row.id);
   const restored=editAndRestore(ole,row.id);
   assert.deepEqual(badText(inspectOle(restored).parsed),badText(parsed),row.id);
   if(row.id==='FONT-07')assert.match(latex,/速度 speed.*加速度/);
   for(const result of [ole,restored]){
    const preview=await renderNative(result,{raster:false});
    assert.doesNotMatch(preview.svg,/data-mjx-error/,row.id);
    assert.ok(preview.width>0&&preview.height>0,row.id);
   }
  }
 });
}

test('Round two changes all 18 failed glyphs to the corresponding native 7.8 records',localLegacyOptions,()=>{
 const {passA,passC}=corpus('win-from-windows'),mac=corpus('mac-corpus');
 assert.equal(mac.length,80);
 const affected=new Map();
 for(const row of passA.filter(r=>r.mtefBase64)){
  const count=characters(fromWindows(row).parsed).filter(c=>c.code===0xfffd).length;
  if(count)affected.set(row.id,count);
 }
 assert.equal(affected.size,12);
 assert.equal([...affected.values()].reduce((a,b)=>a+b),18);
 const target=new Set([0xef08,0xef03,0x2016,0x2329,0x232a,0x222b,0xee11,0x22ef,0x2131,0x2112,0x210f,0x2113,0x211d,0x211a,0x2124]);
 // In OP-04/05 the TeX importer puts the differential outside the
 // integrand. Compare the encoded glyphs independently of slot order.
 const signature=parsed=>characters(parsed).filter(c=>target.has(c.code))
  .map(c=>[c.code,c.typeface,c.encoding,c.fontPosition,c.fontPositionSize]).sort(([a],[b])=>a-b);
 for(const row of mac){
  const ole=makeNewOle(row.latex,row.typographyPatch),{parsed,data}=inspectOle(ole);
  assert.equal(parsed.application,'DSMT6');
  assert.deepEqual([...data.subarray(0,5)],[5,1,0,6,5]);
  assert.ok(!characters(parsed).some(c=>[0xfffd,0x2009,0x27e8,0x27e9,0x222c,0x222d,0x222e].includes(c.code)),row.id);
  if(affected.has(row.id)||['OP-07','FONT-01'].includes(row.id)){
   const expected=signature(fromWindows(passC.find(x=>x.id===row.id)).parsed);
   assert.ok(expected.length>= (affected.get(row.id)??1),row.id);
   assert.deepEqual(signature(parsed),expected,row.id);
  }
  if(row.id==='MAT-05'){
   const old=Buffer.from(row.mtefBase64,'base64').toString('hex');
   assert.equal(data.toString('hex'),old.replace('040202010701000003','04000201'));
  }
 }
});
