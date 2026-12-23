import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {DOMParser} from '@xmldom/xmldom';
import {TeX} from 'mathjax-full/js/input/tex.js';
import {characters, editCharacters, inspectOle, nativePreviewLatex, oleLatex, oleRenderLatex} from '../src/native.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {editFormulaOle, patchTypography} from '../src/typography-native.mjs';
import {publicEquationLatex, publicLatexBrowserScript} from '../src/public-latex.mjs';
import {vectorPdfRequest} from '../src/vector-pdf.mjs';
import {exportNativeGraphic, nativePdf, rasterDimensions, renderNative, renderVectorPdf} from '../packaging/portable-renderer.mjs';

const tree = ole => inspectOle(ole).parsed;
const glyph = n => '<' + String.fromCharCode(n.code) + '>';

test('Styled native function starts and ends survive same-face arguments, neighbouring letters and structural edits', () => {
  for (const [command, face] of [['\\mtfont{Helvetica}{1}',-1], ['\\mtslot{10}',9], ['\\mtslot{2}',2]]) {
    for (const body of ['\\sin x', 'a\\sin x\\cos y', '\\operatorname{sin}z', '\\operatorname{arg max}a', '\\sin\\cos x']) {
      const latex = command + '{' + body + '}', ole = makeNewOle(latex);
      assert.equal(oleLatex(ole),latex);
      assert.equal(nativePreviewLatex(tree(ole)),latex);
      assert.equal(oleLatex(editFormulaOle(ole,{latex:latex+'+1'})),latex+'+1');
      assert.ok(characters(tree(ole)).every(c => c.typeface === face));
    }
    const ole = makeNewOle(command+'{a\\sin x}');
    const letters = tree(ole).records.find(n=>n.type===1).children.filter(n=>n.type===2);
    assert.deepEqual(letters.map(c=>c.options & 2),[0,2,0,0,0]);
    assert.equal(oleRenderLatex(ole,glyph),'<a>\\mathop{<s><i><n>}\\nolimits<x>');
    // The comment holds only the role. Spelling always comes from current CHARs.
    const edited = editCharacters(ole,{[letters[1].codeOffset]:'p'});
    assert.equal(oleLatex(edited),command+'{a\\operatorname{pin}x}');
    const primed = makeNewOle(command+"{\\sin'x}");
    assert.equal(oleLatex(primed),command+'{\\mtembD{\\sin}x}');
    assert.equal(oleLatex(makeNewOle(oleLatex(primed))),oleLatex(primed));
  }
  assert.equal(oleRenderLatex(makeNewOle('\\sin\\mtslot{2}{abc}'),glyph),'\\mathop{<s><i><n>}\\nolimits<a><b><c>');
  assert.equal(oleLatex(makeNewOle('\\mtslot{2}{sinx}')),'\\mtslot{2}{sinx}');
});

test('Nested family text keeps literal spacing and the actual local font', () => {
  for (const [command,font] of [['mathsf','Arial'],['mathtt','Courier New']]) {
    for (const text of ['abc','A b\\&C']) {
      const latex = '\\'+command+'{\\text{'+text+'}}', ole = makeNewOle(latex);
      const parsed = tree(ole), defs = parsed.records.filter(n=>n.type===8), fonts = parsed.records.filter(n=>n.type===17);
      assert.equal(oleLatex(ole),latex);
      for (const c of characters(parsed)) assert.equal(fonts[defs[-c.typeface-1].font-1].name,font);
    }
  }
});

test('Public clipboard and headless conversion preserve a stripped style group on either side of a script', () => {
  const context = {};
  vm.runInNewContext(publicLatexBrowserScript(),context);
  for (const convert of [publicEquationLatex,context.publicEquationLatex]) {
    assert.equal(convert('\\mtslot{10}{x+y}^{2}'),'{x+y}^{2}');
    assert.equal(convert('\\mtslot{11}{xy} _{n}'),'{xy} _{n}');
    assert.equal(convert('z^\\mtslot{3}{x+y}'),'z^{x+y}');
    assert.equal(convert('\\mtslot{10}{\\sin x}^{2}'),'{\\sin x}^{2}');
    assert.equal(convert('\\mtslot{10}{x}^{2}'),'x^{2}');
    assert.equal(convert('\\mtslot{10}{\\sin}x'),'\\sin x');
  }
});

test('Decoding templates uses no growing prefix slices and keeps consecutive script attachment', () => {
  const source = 'x^{2}'.repeat(1000), parsed = tree(makeNewOle(source));
  const slice = Array.prototype.slice;
  let copied = 0, actual;
  try {
    Array.prototype.slice = function(start,end) {
      if (start===0 && end>0 && this[0]?.type===2) copied+=end;
      return slice.apply(this,arguments);
    };
    actual = nativePreviewLatex(parsed);
  } finally {
    Array.prototype.slice = slice;
  }
  assert.equal(actual,source);
  assert.equal(copied,0);
  const nested = '{{x^{2}}^{3}}_{4}';
  assert.equal(oleLatex(makeNewOle(nested)),nested);
});

test('Portable PDF reuses the measured SVG and emits a colored fill, box and strike over an opaque page', async t => {
  const ole = makeNewOle('\\textcolor{#ff0000}{\\boxed{\\cancel{x}}}');
  const compile = t.mock.method(TeX.prototype,'compile');
  const parse = t.mock.method(DOMParser.prototype,'parseFromString');
  const result = await exportNativeGraphic(ole,{format:'pdf',background:'#00ff00'});
  assert.equal(compile.mock.callCount(),1);
  assert.equal(parse.mock.calls.filter(c=>c.arguments[1]==='image/svg+xml').length,1);
  assert.match(result.previewNotice,/Portable MathJax/);
  const text = result.bytes.toString('ascii');
  assert.match(text,/0\.000000 1\.000000 0\.000000 rg\n0 0 [\d.]+ [\d.]+ re f/);
  assert.match(text,/1\.000000 0\.000000 0\.000000 rg/);
  assert.equal(text.match(/1\.000000 0\.000000 0\.000000 RG/g)?.length,2);
  assert.match(text,/\nS Q\n/);
  assert.doesNotMatch(text,/\/Subtype\s*\/Image/);
  const direct = await nativePdf(ole,{background:'#00ff00'});
  assert.deepEqual(Buffer.from(direct.pdf,'base64'),result.bytes);
  const transparent = (await exportNativeGraphic(ole,{format:'pdf'})).bytes.toString('ascii');
  assert.doesNotMatch(transparent,/ re f\n/);
  assert.equal(text.indexOf('xref\n'),Number(/startxref\n(\d+)/.exec(text)[1]));
});

test('Portable PDF applies nested viewport clips before the outline matrix, then fills and strokes one path', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><g transform="translate(5,7)">' +
    '<svg x="1" y="2" width="12" height="8" viewBox="0 0 6 4">' +
    '<path d="M0 0L10 10Z" fill="#00ff00" stroke="#0000ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="bevel"/>' +
    '</svg></g></svg>';
  const text = renderVectorPdf(vectorPdfRequest(svg,40,40),'white').toString('ascii');
  assert.match(text,/1\.000000 1\.000000 1\.000000 rg/);
  assert.match(text,/6\.000000 9\.000000 m\n18\.000000 9\.000000 l\n18\.000000 17\.000000 l\n6\.000000 17\.000000 l\nh W n\n/);
  assert.match(text,/0\.000000 0\.000000 1\.000000 RG\n2\.000000 w\n1 J\n2 j\n/);
  assert.match(text,/\nB Q\n/);
});

test('Portable font choices honor user slot face 9, selected operator letters, traits and literal text', async () => {
  const svg = async ole => (await renderNative(ole,{raster:false})).svg;
  const slot = makeNewOle('\\mtslot{10}{\\sin x}');
  assert.equal(await svg(slot),await svg(makeNewOle('\\mtfont{Courier New}{0}{\\sin x}')));
  const changed = patchTypography(slot,{styles:{9:{font:'Arial',style:1}}});
  assert.equal(await svg(changed),await svg(makeNewOle('\\mtfont{Helvetica}{1}{\\sin x}')));
  assert.notEqual(await svg(slot),await svg(changed));
  assert.match(await svg(changed),/data-c="1D600"/); // Bold sans-serif s in the operator.
  assert.notEqual(await svg(makeNewOle('\\mathsf{\\text{abc}}')),await svg(makeNewOle('\\mathtt{\\text{abc}}')));
  const variants = await Promise.all([0,1,2,3].map(bits=>svg(makeNewOle('\\mtfont{Helvetica}{'+bits+'}{w}'))));
  assert.equal(new Set(variants).size,4);
});

test('Portable raster plan returns the actual capped pixel dimensions and scale', () => {
  const normal = rasterDimensions(31.25,10.1,{scale:300/72});
  assert.deepEqual(normal,{pixelWidth:131,pixelHeight:43,scale:300/72});
  assert.deepEqual(rasterDimensions(48,32,{scale:8,maxWidth:120,maxHeight:64}),{pixelWidth:96,pixelHeight:64,scale:2});
  const large = rasterDimensions(2000,500,{scale:8});
  assert.equal(large.pixelWidth,Math.ceil(2000*large.scale));
  assert.equal(large.pixelHeight,Math.ceil(500*large.scale));
  assert.equal(Math.round(large.scale*72),401);
  assert.ok(large.pixelWidth*large.pixelHeight<=32_000_000);
});
