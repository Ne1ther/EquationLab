import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const binary = ['../bin', '../.build/release', '../.build/out/Products/Release', '../.build/debug']
 .map(dir => fileURLToPath(new URL(dir + '/EquationFontMetrics', import.meta.url))).find(existsSync);

function stream(requests) {
 assert.ok(binary, 'Build EquationFontMetrics first');
 const out = spawnSync(binary, ['--stdio'], {
  input: requests.map(r => JSON.stringify(r) + '\n').join(''), encoding: 'utf8', maxBuffer: 16_000_000,
 });
 assert.equal(out.status, 0, out.stderr);
 const responses = out.stdout.trim().split('\n').map(line => JSON.parse(line));
 assert.equal(responses.length, requests.length);
 return responses;
}

test('Warm CoreText metrics isolate style, glyph subsets and fallback order across cache eviction', () => {
 const base = {font: 'EquationLabUninstalledFixture', style: 0, characters: [120, 121]};
 const times = {...base, fallbackFonts: ['Times New Roman', 'Arial']};
 const arial = {...base, fallbackFonts: ['Arial', 'Times New Roman']};
 // More than 32 faces and 1024 glyphs. One process must retain neither
 // previous requests' character selections nor an unavailable primary face.
 const flood = Array.from({length: 40}, (_, i) => ({
  ...times, font: base.font + i, style: i % 4,
  characters: Array.from({length: 30}, (_, j) => 65 + j),
 }));
 const results = stream([times, arial, {...times, style: 2}, {...times, characters: [121]}, base,
  {...base, fallbackFonts: []}, ...flood, times].map(face => ({faces: [face]})));
 const [first, second, italic, subset, noFallback, automatic] = results;
 assert.equal(first.packedCommands, true);
 assert.match(first.faces[0].postscript, /^TimesNewRoman/);
 assert.match(second.faces[0].postscript, /^Arial/);
 assert.notEqual(first.faces[0].glyphs[120].path, italic.faces[0].glyphs[120].path);
 assert.deepEqual(subset.faces[0].glyphs, {'121': first.faces[0].glyphs[121]});
 assert.match(noFallback.error, /Font unavailable/);
 assert.ok(automatic.faces[0].glyphs[120].path);
 for (const item of results.slice(6, -1)) assert.equal(Object.keys(item.faces[0].glyphs).length, 30);
 assert.deepEqual(results.at(-1), first);
});

const packed = values => Buffer.from(new Float64Array(values).buffer).toString('base64');
const path = [
 {op: 'M', values: [1, 1]}, {op: 'L', values: [8, 1]},
 {op: 'Q', values: [9.5, 2.25, 8, 8]}, {op: 'C', values: [4, 9, 1, 7, 1, 2]}, {op: 'Z', values: []},
];
const entry = packed(path.flatMap(({op, values}) => [op.charCodeAt(0), ...values]));
const outline = {matrix: [1, 0, 0, 1, 0, 0], fill: '#000000', stroke: '#123456', strokeWidth: 0.2};
const copy = {...outline, matrix: [1, 0, 0, 1, 10, 0], fill: '#ffffff'};
const geometry = {width: 20, height: 10, viewBox: [0, 0, 20, 10], scale: 4};
const indexed = {...geometry, packedCommands: [entry], vector: [outline, copy].map(item => ({...item, commandIndex: 0}))};

test('Shared packed paths give byte-identical rasters and PDF thumbnails to command objects', () => {
 const legacy = {...geometry, vector: [outline, copy].map(item => ({...item, commands: path}))};
 const [a, b, both] = stream([{...legacy, format: 'png'}, {...indexed, format: 'png'}, {...indexed, thumbnail: geometry}]);
 assert.ok(a.png);
 assert.equal(b.png, a.png);
 assert.equal(both.png, a.png);
 assert.match(Buffer.from(both.pdf, 'base64').toString('latin1'), /^%PDF-/);
});

test('Packed paths reject malformed data, ambiguous references and excess work without poisoning the worker', () => {
 const valid = {...indexed, format: 'png'};
 const malformed = ['!', 'AA==', packed([77, 1]), packed([89]), packed([77, Infinity, 2]),
  packed([76, 0, NaN]), packed(new Float64Array(200_001).fill(90))];
 const invalid = [
  ...malformed.map(entry => ({...valid, packedCommands: [entry]})),
  ...[{}, {commandIndex: -1}, {commandIndex: 1}, {commandIndex: 0, commands: path}]
   .map(patch => ({...valid, vector: [{...outline, ...patch}]})),
  {...valid, packedCommands: undefined},
  {...valid, packedCommands: [packed(new Float64Array(1200).fill(90))], vector: Array(1000).fill(valid.vector[0])},
 ];
 const responses = stream([valid, ...invalid, valid]);
 assert.ok(responses[0].png);
 for (const [index, result] of responses.slice(1, -1).entries()) {
  assert.ok(result.error, 'Invalid packed path case ' + index);
 }
 assert.deepEqual(responses.at(-1), responses[0]);
});

// Isolate helper work from SVG parsing and request construction. The same
// benchmark works with a previous helper that does not advertise packed paths.
// EQUATIONLAB_FONT_TIMING=1 node --test --test-name-pattern='CoreText IPC' tests/font-metrics-performance.test.mjs
if (process.env.EQUATIONLAB_FONT_TIMING === '1') test('CoreText IPC time and resident memory', async t => {
 const {spawn, execFileSync} = await import('node:child_process');
 const {createInterface} = await import('node:readline');
 const {outlineCommands} = await import('../src/vector-pdf.mjs');
 const child = spawn(binary, ['--stdio'], {stdio: ['pipe', 'pipe', 'inherit']});
 t.after(() => child.stdin.end());
 const reader = createInterface({input: child.stdout})[Symbol.asyncIterator]();
 async function request(line) {
  child.stdin.write(line + '\n');
  const result = JSON.parse((await reader.next()).value);
  assert.equal(result.error, undefined);
  return result;
 }
 const characters = Array.from('xabcdefg123+-=yz', c => c.codePointAt(0));
 const faces = {faces: [{font: 'Times New Roman', style: 2, characters}]};
 const initial = await request(JSON.stringify(faces));
 const box = {width: 120, height: 18, viewBox: [0, -1000, 10000, 1500]};
 const vector = characters.map((code, i) => {
  const {path, postscript, glyphId, syntheticItalic} = initial.faces[0].glyphs[code];
  return {matrix: [1, 0, 0, -1, i * 600, 0], commands: outlineCommands(path),
   fill: '#000000', stroke: 'none', strokeWidth: 0, clips: [], lineCap: 'butt', lineJoin: 'miter',
   glyph: {postscript, glyphId, syntheticItalic, code}};
 });
 const png = {...box, vector: vector.map(({glyph, ...v}) => v), scale: 4, format: 'png'};
 const pdf = {...box, vector};
 const pdfText = {...box, vector: vector.map(v => ({...v, commands: []}))};
 const cases = {empty: {faces: []}, faces, png, pdf, pdfText};
 if (initial.packedCommands) cases.packedPng = {
  ...png, vector: png.vector.map(({commands, ...v}, commandIndex) => ({...v, commandIndex})),
  packedCommands: vector.map(v => packed(v.commands.flatMap(({op, values}) => [op.charCodeAt(0), ...values]))),
 };
 let original;
 for (const [name, payload] of Object.entries(cases)) {
  const line = JSON.stringify(payload);
  const warmup = await request(line);
  if (name === 'png') original = warmup.png;
  if (name === 'packedPng') assert.equal(warmup.png, original);
  const samples = [];
  for (let i = 0; i < 80; ++i) {
   const start = performance.now();
   await request(line);
   samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  const rssMiB = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(child.pid)])) / 1024;
  t.diagnostic(JSON.stringify({name, samples: samples.length, medianMs: (samples[39] + samples[40]) / 2, rssMiB}));
 }
});
