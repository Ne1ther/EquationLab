import assert from 'node:assert/strict';
import test from 'node:test';
import {characters, inspectOle, oleLatex} from '../src/native.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {editFormulaOle, patchTypography} from '../src/typography-native.mjs';
import {renderNative} from '../src/font-renderer.mjs';
import {vectorPdfRequest} from '../src/vector-pdf.mjs';

// A negative CHAR typeface indexes a local FONT_STYLE_DEF. A positive one
// follows EQN_PREFS, even when both happen to select the same italic glyph.
function bindings(ole) {
  const {parsed} = inspectOle(ole);
  const local = parsed.records.filter(n => n.type === 8);
  const global = parsed.records.find(n => n.type === 18).styles;
  return characters(parsed).map(({char, typeface}) => [
    char, typeface < 0 ? 'local' : typeface,
    (typeface < 0 ? local[-typeface - 1] : global[typeface - 1]).style
  ]);
}

async function preview(ole) {
  const result = await renderNative(ole, {scale: 300 / 72});
  assert.deepEqual(result.warnings, []);
  return result;
}

test('Only the second subscript w changes in the COS formula, including after a native round trip', async () => {
  const source = String.raw`S_{\mathrm{COS}}=\frac{1}{2}\times\frac{\beta S_t}{FC_0}\times\frac{S_{\mathrm{c,gasification}}M_{w,\mathrm{COS}}}{M_{w,\mathrm{S}}V_{\mathrm{c}}}`;
  const before = makeNewOle(source);
  const selected = String.raw`M_{w,\mathrm{S}}`;
  const upright = String.raw`M_{\mathrm{w},\mathrm{S}}`;
  const after = editFormulaOle(before, {latex: source.replace(selected, upright)});
  assert.equal(oleLatex(after), oleLatex(before).replace(selected, upright));
  const expected = bindings(before);
  assert.equal(expected.filter(([, face]) => face === 3).map(([c]) => c).join(''), 'SStFCSMwMwV');
  expected[expected.findLastIndex(([c]) => c === 'w')] = ['w', 'local', 0];
  const rebuilt = makeNewOle(oleLatex(after));
  assert.deepEqual(bindings(after), expected);
  assert.deepEqual(bindings(rebuilt), expected);
  const ink = (await preview(after)).png;
  assert.ok(!ink.equals((await preview(before)).png));
  assert.ok(ink.equals((await preview(rebuilt)).png));
});

test('CoreText changes only w and leaves the surrounding variables linked to global italic', async () => {
  const original = makeNewOle('M_{w,\\mathrm{S}}SFCV');
  const edited = editFormulaOle(original, {latex: 'M_{\\mathrm{w},\\mathrm{S}}SFCV'});
  const globalUpright = {styles: {3: {style: 0}}};
  const outlines = async ole => {
    const {svg, width, height} = await preview(ole);
    return vectorPdfRequest(svg, width, height).vector.map(glyph => glyph.commands);
  };
  const before = await outlines(original), after = await outlines(edited);
  const upright = await outlines(patchTypography(original, globalUpright));
  assert.equal(before.length, 8);
  assert.notDeepEqual(before[1], after[1]);
  assert.deepEqual(after, before.with(1, upright[1]));
  assert.deepEqual(await outlines(patchTypography(edited, globalUpright)), upright);
  for (const i of [0, 4, 5, 6, 7]) assert.notDeepEqual(after[i], upright[i]);
});

for (const [latex, glyph, face, font] of [['w', 'w', 3, 'Times New Roman'], ['\\beta', 'β', 4, 'Symbol']]) {
  test('MTEF and CoreText retain all four explicit styles and restore inheritance for ' + glyph, async () => {
    let ole = makeNewOle(latex);
    const inks = [];
    for (const [command, bits] of [['mathrm', 0], ['mathbf', 1], ['mathit', 2], ['boldsymbol', 3], ['', 2]]) {
      const target = command ? '\\' + command + '{' + latex + '}' : latex;
      ole = editFormulaOle(ole, {latex: target});
      const decoded = oleLatex(ole);
      assert.equal(decoded.replace(/\\beta\s*/g, '\\beta'), target);
      const rebuilt = makeNewOle(decoded);
      for (const current of [ole, rebuilt]) {
        assert.deepEqual(bindings(current), [[glyph, command ? 'local' : face, bits]]);
      }
      const {faces, png} = await preview(ole);
      assert.deepEqual(faces.map(f => [f.font, f.style]), [[font, bits]]);
      assert.ok(png.equals((await preview(rebuilt)).png));
      if (command) {
        assert.ok(inks.every(previous => !png.equals(previous)), target);
        inks[bits] = png;
      } else {
        assert.ok(png.equals(inks[2]));
      }
    }
  });
}

test('A multi-character selection styles the comma too and restores all three default references', () => {
  const original = makeNewOle('M_{w,S}');
  const bold = editFormulaOle(original, {latex: 'M_{\\mathbf{w,S}}'});
  const rebuilt = makeNewOle(oleLatex(bold));
  const expected = [['M', 3, 2], ['w', 'local', 1], [',', 'local', 1], ['S', 'local', 1]];
  assert.deepEqual(bindings(bold), expected);
  assert.deepEqual(bindings(rebuilt), expected);
  assert.deepEqual(bindings(editFormulaOle(rebuilt, {latex: 'M_{w,S}'})), bindings(original));
});
