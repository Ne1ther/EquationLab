import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {characters, inspectOle, latexAst, nativeLatex, oleLatex} from '../src/native.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {editFormulaOle, patchTypography} from '../src/typography-native.mjs';
import {exportNativeGraphic, nativePdf, renderNative} from '../src/font-renderer.mjs';
import {publicEquationLatex, publicLatexBrowserScript} from '../src/public-latex.mjs';
import {createDocx, inspectDocx} from '../src/document.mjs';

const tex=String.raw;
const parsed=ole=>inspectOle(ole).parsed;
const faces=ole=>characters(parsed(ole)).map(c=>c.typeface);
const slots=[[1,1],[2,2],[3,3],[7,7],[10,9],[11,10]];
const preview=ole=>renderNative(ole,{raster:false});

test('Private style arguments reject unknown slots, malformed bits and unsafe font names',()=>{
  for(const id of ['','0','4','9','12','07',' 7','+7','7.0','{7}','3e0']){
    assert.throws(()=>latexAst('\\mtslot{'+id+'}{x}'));
  }
  for(const bits of ['',' ','00','-1','1.5','4','0x2','{2}']){
    assert.throws(()=>latexAst('\\mtfont{Helvetica}{'+bits+'}{x}'));
  }
  for(const family of ['','  ','a\nb','a\0b','a\x7fb','a\u0085b','a'.repeat(129)]){
    assert.throws(()=>latexAst('\\mtfont{'+family+'}{1}{x}'));
  }
  for(const family of ['a'.repeat(128),tex`A\&B\_\#\%\{\}\\`]){
    const latex='\\mtfont{'+family+'}{0}{x}';
    assert.equal(oleLatex(makeNewOle(latex)),latex);
  }
});

test('Explicit slot runs survive structural edits and keep native User 1/2 separate from MT Extra',()=>{
  for(const [id,face] of slots){
    const latex='x_{\\mtslot{'+id+'}{w,S}}y';
    const ole=makeNewOle(latex);
    assert.deepEqual(faces(ole),[3,face,face,face,3]);
    assert.equal(oleLatex(ole),latex);
    assert.equal(parsed(ole).records.filter(n=>n.type===8).length,0);
    const rebuilt=editFormulaOle(ole,{latex:oleLatex(ole)+'+1'});
    assert.deepEqual(faces(rebuilt),[3,face,face,face,3,6,8]);
    assert.equal(oleLatex(rebuilt),latex+'+1');
    assert.deepEqual(faces(editFormulaOle(rebuilt,{latex:'x_{w,S}y'})),[3,3,6,3,3]);
  }
  assert.deepEqual(faces(makeNewOle('\\mtslot{10}{x}\\mtslot{11}{x}\\ell')),[9,10,11]);
});

test('Old unmarked Vector-Matrix, explicit bold and automatic Variable keep their previous spellings',()=>{
  const legacy=parsed(makeNewOle('x'));
  legacy.records.find(n=>n.type===1).children.find(n=>n.type===2).typeface=7;
  assert.equal(nativeLatex(legacy),'\\mathbf{x}');
  const input='x\\mtslot{3}{x}\\mathbf{x}\\mtslot{7}{x}';
  const ole=makeNewOle(input);
  assert.equal(oleLatex(ole),input);
  assert.deepEqual(faces(ole),[3,3,-1,7]);
  assert.equal(oleLatex(editFormulaOle(makeNewOle('x'),{latex:'\\mtslot{3}{x}'})),'\\mtslot{3}{x}');
});

test('Changing each global style redraws its bound character, leaving the adjacent local font alone',async()=>{
  for(const [id,face] of slots){
    const input='\\mtslot{'+id+'}{w}\\mtfont{Helvetica Neue}{1}{x}';
    const ole=makeNewOle(input);
    const next=patchTypography(ole,{styles:{[face]:{font:'Arial',style:3}}});
    assert.equal(oleLatex(next),input);
    const before=await preview(ole),after=await preview(next);
    assert.notEqual(before.svg,after.svg);
    assert.deepEqual(after.faces.map(f=>[f.font,f.style]),[['Arial',3],['Helvetica Neue',1]]);
    assert.deepEqual(before.faces.at(-1),after.faces.at(-1));
    assert.deepEqual(after.warnings,[]);
  }
});

test('Other font reuses MTEF definitions, retains all four CoreText traits and survives a DOCX round trip',async()=>{
  const input=[0,1,2,3].map(bits=>'\\mtfont{Helvetica Neue}{'+bits+'}{wx}').join('');
  const ole=makeNewOle(input),tree=parsed(ole);
  const fonts=tree.records.filter(n=>n.type===17);
  assert.equal(fonts.filter(n=>n.name==='Helvetica Neue').length,1);
  assert.deepEqual(tree.records.filter(n=>n.type===8).map(n=>[fonts[n.font-1].name,n.style]),
                   [0,1,2,3].map(bits=>['Helvetica Neue',bits]));
  assert.deepEqual(faces(ole),[-1,-1,-2,-2,-3,-3,-4,-4]);
  assert.equal(oleLatex(ole),input);
  const rendered=await preview(ole);
  assert.deepEqual(rendered.faces.map(f=>[f.font,f.style]),[0,1,2,3].map(bits=>['Helvetica Neue',bits]));
  assert.equal(new Set(rendered.faces.map(f=>f.postscript)).size,4);
  assert.equal((await inspectDocx(await createDocx([{ole}]))).objects[0].latex,input);
  const imported=tree.records.find(n=>n.type===1);
  imported.children=imported.children.filter(n=>n.type!==102);
  for(const c of imported.children)delete c.explicitSelection;
  assert.equal(nativeLatex(tree),input,'an imported custom family needs no editor hint');
  const common='\\mathsf{x}\\mtfont{Arial}{0}{y}\\mathtt{z}\\mtfont{Courier New}{0}{w}';
  assert.equal(oleLatex(makeNewOle(common)),common);
});

test('Explicit black differs from clearing ink, including accented Greek and literal text',()=>{
  const body='\\vec{\\mtfont{Helvetica Neue}{3}{\\beta }}';
  const input='\\textcolor{#000000}{'+body+'}';
  const ole=makeNewOle(input);
  assert.equal(oleLatex(ole),input);
  assert.equal(oleLatex(editFormulaOle(ole,{latex:body})),body);
  const text=makeNewOle('\\mtslot{1}{\\text{A @~B}}');
  const rebuilt=makeNewOle(oleLatex(text));
  assert.equal(characters(parsed(rebuilt)).map(c=>c.char).join(''),'A @~B');
  assert.deepEqual(faces(rebuilt),[1,1,1,1,1]);
});

test('Selection color and all five annotations preserve styled contents and export vector and raster ink',async()=>{
  const content='\\textcolor{#173d8a}{\\mtfont{Helvetica Neue}{3}{wx}}';
  for(const command of ['boxed','cancel','vec','overline','underline']){
    const ole=makeNewOle('\\'+command+'{'+content+'}'),latex=oleLatex(ole);
    assert.ok(latex.includes(content),latex);
    assert.deepEqual(faces(ole).filter(f=>f!==22),[-1,-1]);
    const rendered=await preview(ole);
    assert.match(rendered.svg,/#173d8a/);
    assert.equal((await preview(makeNewOle(latex))).svg,rendered.svg);
    assert.doesNotMatch(publicEquationLatex(latex),/\\mt[a-z]+/i);
  }
  const ole=makeNewOle(content);
  assert.ok(parsed(ole).records.some(n=>n.type===16));
  assert.deepEqual(parsed(ole).records.find(n=>n.type===1).children.filter(n=>n.type===15).map(n=>n.color),[1,0]);
  for(const format of ['png','svg','pdf','eps']){
    const graphic=await exportNativeGraphic(ole,{format});
    assert.deepEqual(graphic.warnings,[]);
    assert.ok(graphic.bytes.length>100,format);
    const plain=await exportNativeGraphic(makeNewOle('\\textcolor{#173d8a}{wx}'),{format});
    assert.notDeepEqual(graphic.bytes,plain.bytes);
    if(format==='pdf')assert.match(graphic.bytes.toString('latin1'),/HelveticaNeue-BoldItalic/);
  }
  const word=Buffer.from((await nativePdf(ole,{forWord:true})).pdf,'base64');
  assert.equal(word.toString('ascii',0,5),'%PDF-');
  assert.match(word.toString('latin1'),/HelveticaNeue-BoldItalic/);
  assert.doesNotMatch(word.toString('latin1'),/\/Subtype\s*\/Image/);
});

test('Public desktop and Node LaTeX remove nested slot/font metadata without joining control words',()=>{
  const context={};
  vm.runInNewContext(publicLatexBrowserScript(),context);
  for(const convert of [publicEquationLatex,context.publicEquationLatex]){
    assert.equal(convert('\\mtslot{7}{v}+\\mtslot{1}{A}\\mtslot{2}{sin}'),'\\mathbf{v}+\\mathrm{A}\\mathrm{sin}');
    assert.equal(convert('\\alpha\\mtslot{3}{x}+\\mtslot{10}{y}+\\mtslot{11}{z}'),'\\alpha x+y+z');
    assert.equal(convert('\\boxed{\\mtfont{Helvetica Neue}{3}{\\mtslot{10}{x}}}'),'\\boxed{\\boldsymbol{x}}');
    assert.equal(convert('a^\\mtslot{3}{xy}'),'a^{xy}');
  }
});
