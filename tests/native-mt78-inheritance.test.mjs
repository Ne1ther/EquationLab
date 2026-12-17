import assert from 'node:assert/strict';
import test from 'node:test';
import {characters, inspectOle, nativePreviewLatex, oleLatex} from '../src/native.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {editFormulaOle, patchTypography, readTypography} from '../src/typography-native.mjs';
import {renderNative} from '../src/font-renderer.mjs';

const variable = style => ({styles: {3: {style}}});
const ink = async ole => (await renderNative(ole, {scale: 300 / 72})).png;

function variableFaces(ole) {
  const {parsed} = inspectOle(ole);
  return characters(parsed).filter(c => c.editCategory === 'letter').map(c => c.typeface);
}

test('PREF-08 retains all six Variable references after rebuild, edit, restore and italic toggle', async () => {
  const source = makeNewOle(String.raw`x_i^2+y_i^2=\frac{a}{b}`, variable(0));
  const latex = oleLatex(source);
  const rebuilt = makeNewOle(latex, variable(0));
  const appended = editFormulaOle(source, {latex: latex + '+1'});
  const restored = editFormulaOle(appended, {latex});
  for (const ole of [source, rebuilt, appended, restored]) {
    assert.deepEqual(variableFaces(ole), [3, 3, 3, 3, 3, 3]);
    assert.equal(inspectOle(ole).parsed.records.some(n => n.type === 8), false);
  }

  const upright = await ink(source), italic = await ink(patchTypography(source, variable(2)));
  assert.ok(!upright.equals(italic));
  for (const ole of [rebuilt, restored]) {
    assert.ok((await ink(ole)).equals(upright));
    assert.ok((await ink(patchTypography(ole, variable(2)))).equals(italic));
  }
});

for (const [font, command] of [['Arial', '\\mathsf'], ['Courier New', '\\mathtt']]) {
  test(`PREF-08 upright ${font} Variable follows italic after adding and removing +1`, async () => {
    const source = makeNewOle('x', {styles: {3: {font, style: 0}}});
    const appended = editFormulaOle(source, {latex: oleLatex(source) + '+1'});
    const restored = editFormulaOle(appended, {latex: oleLatex(appended).slice(0, -2)});
    const italic = patchTypography(restored, variable(2));
    for (const ole of [source, appended, restored, italic]) {
      assert.deepEqual(variableFaces(ole), [3]);
      assert.equal(readTypography(ole).styles[2].font, font);
    }
    assert.equal(oleLatex(appended), 'x+1');
    assert.equal(oleLatex(restored), 'x');
    assert.equal(nativePreviewLatex(inspectOle(restored).parsed), command + '{x}');
    const uprightInk = await ink(restored), italicInk = await ink(italic);
    assert.ok(uprightInk.equals(await ink(source)));
    assert.ok(!italicInk.equals(uprightInk));
    assert.ok(italicInk.equals(await ink(patchTypography(source, variable(2)))));
  });

  test(`${font} explicit letters and styled numbers keep their family commands`, () => {
    const latex = 'x+' + command + '{x}';
    const source = makeNewOle(latex, {styles: {3: {font, style: 0}}});
    const edited = editFormulaOle(source, {latex: oleLatex(source) + '+1', typography: variable(2)});
    assert.deepEqual(variableFaces(edited), [3, -1]);
    assert.equal(oleLatex(edited), latex + '+1');
    const number = makeNewOle('1', {styles: {8: {font, style: 1}}});
    assert.equal(oleLatex(number), '\\mathbf{' + command + '{1}}');
  });
}

test('Explicit local styles sharing the same letter and style bits remain independent of Variable', () => {
  const latex = String.raw`x+\mathrm{x}+\mathit{x}+\mathbf{x}+\boldsymbol{x}`;
  for (const bits of [0, 1, 2, 3]) {
    const source = makeNewOle(latex, variable(bits));
    const edited = editFormulaOle(source, {latex: oleLatex(source) + '+1', typography: variable(bits ^ 2)});
    assert.deepEqual(variableFaces(edited), [3, -1, -2, -3, -4]);
    const {parsed} = inspectOle(edited);
    assert.equal(parsed.records.find(n => n.type === 18).styles[2].style, bits ^ 2);
    assert.deepEqual(parsed.records.filter(n => n.type === 8).map(n => n.style), [0, 2, 1, 3]);
    assert.equal(oleLatex(edited), latex + '+1');
  }
});
