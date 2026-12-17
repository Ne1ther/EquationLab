import assert from 'node:assert/strict';
import test from 'node:test';
import {inspectOle, oleLatex, replaceOleLatex, wrapNative} from '../src/native.mjs';
import {makeNewOle} from '../src/new-formula.mjs';

// Reduced ACC-06. The last index leaves SUB active through the annotation.
// Windows native TeX restores FULL before the brace. The resaved legacy
// input leaves the decoration at SUB instead.
function brace(size) {
  return [
    3, 0, 24, 0, 0,
    1, 0, 2, 0, 131, 120, 0,
    3, 0, 27, 0, 0, 11, 1, 0, 2, 0, 131, 105, 0, 0, 1, 1, 0, 0,
    1, 0, 2, 0, 131, 110, 0, 0,
    ...size, 2, 0, 150, 0x38, 0xfe, 0,
  ];
}

function withBraces(...sizes) {
  const {data, header, parsed} = inspectOle(makeNewOle('x'));
  const root = parsed.records.find(n => n.type === 1);
  const line = Buffer.from([1, 0, ...sizes.flatMap(size => [10, ...brace(size)]), 0]);
  const mtef = Buffer.concat([data.subarray(0, root.start), line, data.subarray(root.end)]);
  header.writeUInt32LE(mtef.length, 8);
  return wrapNative(Buffer.concat([header, mtef]));
}

function decorationSizes(ole) {
  let size = 10;
  const result = [];
  function visit(records) {
    for (const n of records) {
      if (n.type >= 10 && n.type <= 14) size = n.type;
      if (n.type === 2 && n.typeface === 22) result.push(size);
      if (n.children) visit(n.children);
    }
  }
  visit(inspectOle(ole).parsed.records);
  return result;
}

test('ACC-06 retains both Windows and legacy brace sizes across structural edits', () => {
  const source = withBraces([10], [], [10]);
  const latex = oleLatex(source);
  assert.equal(latex, '\\underbrace{x_{i}}_{n}'.repeat(3));
  const appended = replaceOleLatex(source, latex + '+1');
  const restored = replaceOleLatex(appended, latex);
  for (const ole of [source, appended, restored]) assert.deepEqual(decorationSizes(ole), [10, 11, 10]);
  assert.equal(oleLatex(restored), latex);
  assert.throws(() => oleLatex(withBraces([12])), {code: 'native-layout', recordType: 12});
});

test('New horizontal fences restore their own parent size after the annotation', () => {
  const latex = '\\underbrace{x}_{n}+a_{\\overbracket{b}^{m}}';
  const source = makeNewOle(latex);
  assert.deepEqual(decorationSizes(source), [10, 11]);
  assert.deepEqual(decorationSizes(replaceOleLatex(source, oleLatex(source) + '+1')), [10, 11]);
});
