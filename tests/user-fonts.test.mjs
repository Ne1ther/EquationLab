import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {inflateSync} from 'node:zlib';
import {availableSystemFonts, nativePdf, nativeRendererStats, reloadNativeFontRenderer, renderNative, warmNativeRenderer} from '../src/font-renderer.mjs';
import {clearUserFonts, importUserFontFiles, inspectUserFonts, isUserFontsEnabled, readUserFontsConfig, syncFontGeneration,
  setUserFontsEnabled, userFontsConfigPath, userFontsDir, writeUserFontsConfig} from '../src/user-fonts.mjs';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {prepareTypographyFonts} from '../src/typography-native.mjs';
import {withBatchRender} from '../src/render-context.mjs';
import {localServer} from '../src/server.mjs';
import {once} from 'node:events';
import http from 'node:http';
import vm from 'node:vm';
import {makeNewOle} from '../src/new-formula.mjs';
import {outlineCommands, parseVectorSvg} from '../src/vector-pdf.mjs';
import {syntheticFont} from './helpers/synthetic-font.mjs';

const helper = ['../bin', '../.build/release', '../.build/out/Products/Release', '../.build/debug']
  .map(dir => fileURLToPath(new URL(dir + '/EquationFontMetrics', import.meta.url))).find(existsSync);
const key = 'EQUATIONLAB_USER_FONTS_DIR';
function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'equationlab-fonts-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return root;
}
function query(folder, request) {
  const result = JSON.parse(execFileSync(helper, {
    env: {...process.env, [key]: folder}, input: JSON.stringify(request),
  }));
  assert.equal(result.error, undefined);
  return result;
}

test('User font discovery is process-local, non-creating, shallow and bounded', t => {
  const root = temporary(t), folder = join(root, 'UserFonts');
  const available = dir => query(dir, {availableFonts: true}).fonts.filter(f => f.startsWith('ELFixture'));
  const font = suffix => syntheticFont('ELFixture' + suffix, 'ELFixture' + suffix, [120]);
  assert.deepEqual(available(folder), []);
  assert.ok(!existsSync(folder));
  mkdirSync(folder);
  const external = join(root, 'external.ttf');
  writeFileSync(external, font('External'));
  symlinkSync(external, join(folder, 'link.ttf'));
  mkdirSync(join(folder, 'sub'));
  writeFileSync(join(folder, 'sub', 'sub.ttf'), font('Nested'));
  writeFileSync(join(folder, 'wrong.txt'), font('Wrong'));
  const huge = join(folder, 'huge.otf');
  writeFileSync(huge, font('Oversized'));
  truncateSync(huge, 32 * 1024 * 1024 + 1);
  writeFileSync(join(folder, '01.TtF'), font('Local'));
  assert.deepEqual(available(folder), ['ELFixtureLocal']);
  assert.deepEqual(available(join(root, 'missing')), []);
  const alias = join(root, 'alias');
  symlinkSync(folder, alias);
  assert.deepEqual(available(alias), []);
  assert.deepEqual(available(join(alias, 'sub')), []);
  for (let i = 1; i < 64; i++) writeFileSync(join(folder, 'file' + i + '.ttf'), font('Local'));
  writeFileSync(join(folder, 'z.ttf'), font('BeyondLimit'));
  assert.deepEqual(available(folder), ['ELFixtureLocal']);
});

test('Private Euclid faces preserve bold and italic traits for primary and fallback glyphs', t => {
  const dir = temporary(t);
  const faces = [];
  for (const style of [3, 2, 1, 0]) {
    writeFileSync(join(dir, (3 - style) + '.ttf'), syntheticFont('Euclid', 'ELFixture-' + style, [120], style));
    faces.push({font: 'euclid', characters: [120], style});
  }
  writeFileSync(join(dir, 'symbol-italic.ttf'), syntheticFont('Euclid Symbol', 'ELFixture-Slanted', [0xf061], 2));
  faces.push({font: 'Euclid Symbol', characters: [945], fontPositions: {945: 0x61}, style: 2});
  faces.push({font: 'ELUnavailable', fallbackFonts: ['Euclid'], characters: [120], style: 1});
  const result = query(dir, {probeMathFonts: true, faces});
  assert.ok(result.mathFonts.includes('Euclid') && result.mathFonts.includes('Euclid Symbol'));
  assert.deepEqual(result.faces.map(f => f.postscript), [
    'ELFixture-3', 'ELFixture-2', 'ELFixture-1', 'ELFixture-0', 'ELFixture-Slanted', 'ELFixture-1',
  ]);
  for (const face of result.faces) {
    assert.equal(face.syntheticBold || face.syntheticItalic, false);
    const [glyph] = Object.values(face.glyphs);
    assert.equal(glyph.trueType, face.font !== 'Euclid Symbol');
  }
});

test('Windows Symbol signs and integral and MT Extra slots reach Word PDF as original vector outlines', async t => {
  const dir = temporary(t), previous = process.env[key];
  process.env[key] = dir;
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  // Same family AND PostScript name as the macOS face. No semantic Unicode mappings.
  const slots = [0x61, 0xf2, 0x2b, 0x2d, 0x3d, 0x3c, 0x3e, 0xa3, 0xb3];
  writeFileSync(join(dir, 'symbol.ttf'), syntheticFont('Symbol', 'Symbol', slots.map(p => 0xf000 + p)));
  writeFileSync(join(dir, 'extra.otf'), syntheticFont('MT Extra', 'ELFixture-Extra', [0xf04c, 0xf0d1]));
  const probe = query(dir, {probeMathFonts: true, faces: [
    {font: 'Symbol', style: 0, characters: [0x222b], fontPositions: {0x222b: 0xf2}},
    {font: 'MT Extra', style: 0, characters: [0x22ef], fontPositions: {0x22ef: 0x4c}},
  ]});
  assert.ok(probe.mathFonts.includes('Symbol') && probe.mathFonts.includes('MT Extra'));
  assert.equal(probe.integralOverlays[0xee11].advance, 500);
  for (const face of probe.faces) {
    const [glyph] = Object.values(face.glyphs);
    assert.equal(glyph.right, 317);
    assert.equal(glyph.trueType, false);
    assert.ok(glyph.path);
  }
  await warmNativeRenderer();
  const rectangle = outlineCommands(probe.faces[0].glyphs[0x222b].path);
  for (const [latex, count] of [['+-=<>≤≥', 7], ['\\int', 1], ['\\cdots', 1]]) {
    const ole = makeNewOle(latex), original = Buffer.from(ole);
    const preview = await renderNative(ole, {raster: false});
    const {vector} = parseVectorSvg(preview.svg);
    assert.equal(vector.length, count, latex);
    for (const item of vector) {
      // Compare source commands before the display operator size transform.
      // MathJax can close an already closed CoreText contour a second time.
      const commands = item.commands.filter(({op}, i, list) => op !== 'Z' || list[i - 1]?.op !== 'Z');
      assert.deepEqual(commands, rectangle, latex + ' used a substituted outline');
    }
    const pdf = Buffer.from((await nativePdf(ole, {forWord: true})).pdf, 'base64').toString('latin1');
    assert.match(pdf, /^%PDF/);
    assert.doesNotMatch(pdf, /\/Type\s*\/Font\b|\/Subtype\s*\/Image\b/);
    assert.deepEqual(ole, original);
  }
});

test('SymbolMT matches the Windows italic shear in outlines and PDF text without changing logical bearings', t => {
  const dir = temporary(t), code = 0x3b1;
  // Include both a legacy slot and a semantic glyph so both PDF routes
  // can be exercised with the same 317 by 600 rectangle.
  writeFileSync(join(dir, 'symbol.ttf'), syntheticFont('Symbol', 'SymbolMT', [code, 0xf061, 0xf0f2]));
  writeFileSync(join(dir, 'euclid.ttf'), syntheticFont('Euclid', 'ELFixture-Euclid', [code]));
  const {faces} = query(dir, {faces: [
    {font: 'Symbol', style: 2, characters: [code], fontPositions: {[code]: 0x61}},
    {font: 'Symbol', style: 2, characters: [code]},
    {font: 'Symbol', style: 0, characters: [code]},
    {font: 'Euclid', style: 2, characters: [code]},
  ]});
  const [legacy, text, normal, other] = faces.map(f => f.glyphs[code]);
  const topLeft = g => Math.min(...outlineCommands(g.path).filter(c => c.values[1] === 600).map(c => c.values[0]));
  assert.deepEqual([legacy.trueType, text.trueType], [false, true]);
  assert.deepEqual([legacy, text, normal, other].map(topLeft), [200, 200, 0, 120]);
  assert.deepEqual([legacy.right, text.right, normal.right, other.right], [437, 437, 317, 437]);
  const {postscript, glyphId, syntheticItalic} = text;
  const {pdf} = query(dir, {width: 20, height: 20, viewBox: [0, -1000, 1000, 1000], vector: [{
    fill: '#000000', stroke: 'none', strokeWidth: 0, matrix: [1, 0, 0, -1, 0, 0],
    commands: [], glyph: {postscript, glyphId, code, syntheticItalic},
  }]});
  // Inspect the actual Quartz page operator so a text-only regression
  // cannot hide behind the thumbnail, which always draws outlines.
  const streams = Buffer.from(pdf, 'base64').toString('latin1').matchAll(/stream\r?\n([\s\S]*?)endstream/g);
  let shear;
  for (const [, s] of streams) {
    const page = s.charCodeAt(0) === 0x78 ? inflateSync(Buffer.from(s, 'latin1')).toString('latin1') : s;
    if (!/\bBT\b[\s\S]*\bTm\b/.test(page)) continue;
    // Quartz can fold the transform into the text matrix.
    for (const [, c, d] of page.matchAll(/([\d.]+)\s+([\d.]+)\s+[-\d.]+\s+[-\d.]+\s+(?:cm|Tm)\b/g)) {
      if (+c && +d) shear = +c / +d;
    }
    break;
  }
  assert.ok(Math.abs(shear - 1 / 3) < 1e-5, 'PDF shear ' + shear);
});

test('SymbolMT uses native sign advances and full-line display limits at Windows WMF origins', async t => {
  const dir = temporary(t), previous = process.env[key];
  process.env[key] = dir;
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  // F0xx rectangles only. The Greek bounds include room for CoreText's
  // synthetic shear. No commercial font, document or pre-rendered paths.
  const slots = new Map([
    [0xf061, [631, 82, -16, 536, 460]], [0xf062, [549, 59, -216, 432, 694]],
    [0xf02b, [549, 18, 0, 531, 513]], [0xf02d, [549, 18, 233, 531, 281]],
    [0xf03d, [549, 18, 140, 531, 371]], [0xf0e5, [713, 21, -100, 693, 741]],
    [0xf0f2, [274, 0, -107, 273, 910]],
  ]);
  writeFileSync(join(dir, 'symbol.ttf'), syntheticFont('Symbol', 'SymbolMT', slots));
  writeFileSync(join(dir, 'extra.ttf'), syntheticFont('MT Extra', 'MT-Extra',
    new Map([[0xf067, [304, 34, 143, 270, 379]]])));
  writeFileSync(join(dir, 'math-two.ttf'), syntheticFont('Euclid Math Two', 'EuclidMathTwo',
    new Map([[0xf045, [667, 14, 0, 639, 685]]])));
  // An independent helper and cache must discover this folder even when
  // another test has already warmed the renderer with a different Symbol.
  const renderer = await import('../src/font-renderer.mjs?symbol-metrics');
  async function geometry(latex, expected, face = 'SymbolMT') {
    const ole = makeNewOle(latex);
    const p = await renderer.renderNative(ole, {raster: false});
    assert.ok(p.faces.some(f => f.postscript === face), face);
    assert.deepEqual([p.width, p.height, p.depth], expected, latex);
    const {vector, viewBox} = parseVectorSvg(p.svg);
    const r = await renderer.nativePdf(ole, {forWord: true});
    assert.ok(Math.abs(r.width * 72 / 2540 - p.width) < .02 && Math.abs(r.height * 72 / 2540 - p.height) < .02);
    return vector.map(({matrix}) => [(matrix[4] - viewBox[0]) * .384, (matrix[5] - viewBox[1]) * .384]);
  }
  // MathType 7.8, 12 pt, in 1/32 pt units. Compare internal origins as
  // well as the rounded picture size so padding cannot mask a baseline bug.
  const near = (x, ref, tolerance) => assert.ok(Math.abs(x - ref) <= tolerance, x + ' vs ' + ref);
  const signs = await geometry('\\alpha+\\beta=1', [49, 16, 5]);
  near(signs[1][0], 388, 10);
  near(signs[3][0], 1056, 12);
  const sum = await geometry('\\sum_{i=1}^n{x_i}', [27, 34, 14]);
  for (const [i, y] of [[0, 728], [1, 1004], [4, 250], [5, 640]]) near(sum[i][1], y, 6);
  near(sum[2][0] - sum[1][0], 87, 10);
  const integral = await geometry('\\int_0^1{x^2}', [25, 26, 9]);
  for (const [i, y] of [[0, 682], [1, 253], [2, 753], [3, 544]]) near(integral[i][1], y, 6);
  near(integral[1][0], 254, 2);
  near(integral[2][0], 218, 2);
  // Neither unary minus nor a scripted plus needs the Apple substitution's
  // advance correction. The Script slot is 222/32 pt at 12 pt Full.
  const script = await geometry('x^{-2+1}', [26, 16, 3]);
  for (const i of [1, 3]) near(script[i + 1][0] - script[i][0], 222 * .549, .2);
  const fraction = await geometry('1-\\left(\\frac{2}{1+e^{-2x}}\\right)^2', [71, 37, 14]);
  near(fraction[8][0] - fraction[7][0], 290, 2);
  const dot = await geometry('a\\centerdot x', [20, 14, 3], 'MT-Extra');
  near(dot[2][0] - dot[1][0], 134, 2);
  const expectation = await geometry('\\mathbb{E}\\left[x\\right]', [28, 19, 7], 'EuclidMathTwo');
  near(expectation[1][0] - expectation[0][0], 338, 2);
});

const configKey = 'EQUATIONLAB_USER_FONTS_CONFIG', enabledKey = 'EQUATIONLAB_USER_FONTS_ENABLED';
function isolatedCollection(t) {
  const root = temporary(t), folder = join(root, 'UserFonts');
  const before = {...process.env};
  process.env[key] = folder;
  process.env[configKey] = join(root, 'user-fonts.json');
  delete process.env[enabledKey];
  t.after(async () => {
    await reloadNativeFontRenderer();
    for (const name of [key, configKey, enabledKey, 'EQUATIONLAB_NATIVE_PORT']) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  });
  return {root, folder, config: userFontsConfigPath()};
}

test('UserFonts has a single default-on config shared by the helper, with isolated and forced modes', async t => {
  const {folder, config} = isolatedCollection(t);
  const expected = {schema: 'equationlab.user-fonts.v1', enabled: true};
  assert.deepEqual(readUserFontsConfig(), expected);
  assert.equal(userFontsDir(), folder);
  assert.equal((await inspectUserFonts()).active, false);
  assert.ok(!existsSync(config) && !existsSync(folder));
  mkdirSync(folder);
  const family = 'ELFixtureConfig';
  writeFileSync(join(folder, 'config.ttf'), syntheticFont(family, family, [120]));
  const present = () => query(folder, {availableFonts: true}).fonts.includes(family);
  assert.ok(present());
  await assert.rejects(writeUserFontsConfig({enabled: 'false'}), /boolean/);
  await writeUserFontsConfig({enabled: false});
  assert.deepEqual(JSON.parse(readFileSync(config)), {...expected, enabled: false});
  assert.equal(isUserFontsEnabled(), false);
  assert.equal(present(), false);
  delete process.env[configKey];
  assert.equal(userFontsConfigPath(), join(folder, 'user-fonts.json'));
  assert.ok(present() && isUserFontsEnabled());
  await setUserFontsEnabled(false);
  assert.equal(present(), false);
  await setUserFontsEnabled(true);
  assert.equal(JSON.parse(readFileSync(config)).enabled, false);
  for (const flag of ['0', 'false', 'FALSE']) {
    process.env[enabledKey] = flag;
    const status = await inspectUserFonts();
    assert.ok(!isUserFontsEnabled() && !present() && !status.active && status.forcedDisabled);
    assert.deepEqual(status.detectedFamilies, [family]);
    assert.deepEqual(readUserFontsConfig(), expected);
  }
  delete process.env[enabledKey];
  for (const contents of ['{', '{"schema":"other","enabled":false}', '{"schema":"equationlab.user-fonts.v1","enabled":"false"}']) {
    writeFileSync(userFontsConfigPath(), contents);
    assert.ok(present() && isUserFontsEnabled());
  }
});

test('import normalizes paths, rejects aliases and fake fonts, and clear removes damaged font files', async t => {
  const {root, folder, config} = isolatedCollection(t), from = join(root, 'from');
  mkdirSync(from);mkdirSync(folder);
  const good = syntheticFont('ELFixtureSafe', 'ELFixtureSafe', [120]);
  const target = join(root, 'private.ttf');
  writeFileSync(target, good);
  symlinkSync(target, join(from, 'reference.ttf'));
  symlinkSync(target, join(folder, 'taken.ttf'));
  symlinkSync(from, join(root, 'alias'));
  for (const name of ['taken.ttf', 'real.TTF', '..\\escape.ttf', '.hidden.ttf', 'unsafe\n.otf', 'x.dat']) writeFileSync(join(from, name), good);
  writeFileSync(join(from, 'fake.ttc'), 'not a font');
  writeFileSync(join(from, 'empty.otf'), '');
  writeFileSync(join(from, 'huge.ttf'), good);
  truncateSync(join(from, 'huge.ttf'), 32 * 1024 * 1024 + 1);
  const result = await importUserFontFiles([from, from + '/../private.ttf', join(root, 'alias', 'real.TTF'), join(from, 'x.dat')]);
  assert.deepEqual(result.imported, ['real.TTF', 'private.ttf']);
  assert.ok(result.skipped.some(item => item.reason === 'unsafe-path'));
  assert.ok(result.skipped.some(item => item.reason === 'invalid-font'));
  assert.deepEqual(result.status.detectedFamilies, ['ELFixtureSafe']);
  assert.deepEqual(result.status.detectedGroups, {windowsSymbol: false, mtExtra: false, euclid: false});
  writeFileSync(join(from, 'real.TTF'), syntheticFont('Other', 'Other', [121]));
  assert.equal((await importUserFontFiles([join(from, 'real.TTF')])).skipped[0].reason, 'already-exists');
  assert.deepEqual(readFileSync(join(folder, 'real.TTF')), good);
  writeFileSync(join(folder, 'other.ttf'), 'non-font data');
  writeFileSync(join(folder, 'note.txt'), 'keep');
  mkdirSync(join(folder, 'nested.ttf'));
  writeFileSync(join(folder, 'nested.ttf', 'nested.ttf'), good);
  assert.deepEqual((await clearUserFonts()).removed, ['other.ttf', 'private.ttf', 'real.TTF']);
  assert.ok(lstatSync(join(folder, 'taken.ttf')).isSymbolicLink());
  assert.ok(!existsSync(join(folder, 'other.ttf')));
  assert.ok(existsSync(join(folder, 'note.txt')) && existsSync(join(folder, 'nested.ttf', 'nested.ttf')));
  symlinkSync(target, config);
  await assert.rejects(setUserFontsEnabled(false), /Unsafe/);
  process.env[key] = join(root, 'alias');
  await assert.rejects(clearUserFonts(), /Unsafe/);
  await assert.rejects(importUserFontFiles([target]), /Unsafe/);
  assert.deepEqual(readFileSync(target), good);
  assert.ok(existsSync(join(from, 'real.TTF')));
});

test('font file limit includes previous imports and Windows Symbol requires both private slots', async t => {
  const {root, folder} = isolatedCollection(t);
  mkdirSync(folder);
  const bytes = syntheticFont('Symbol', 'ELFixtureNoSlots', [120]);
  for (let i = 0; i < 63; i++) writeFileSync(join(folder, i + '.ttf'), bytes);
  const paths = ['first.ttf', 'overflow.ttf'].map(name => join(root, name));
  for (const path of paths) writeFileSync(path, bytes);
  const result = await importUserFontFiles(paths);
  assert.equal(result.status.fileCount, 64);
  assert.equal(result.status.detectedGroups.windowsSymbol, false);
  assert.deepEqual(result.imported, ['first.ttf']);
  assert.equal(result.skipped[0].reason, 'file-limit');
  assert.ok(!existsSync(join(folder, 'overflow.ttf')));
  writeFileSync(join(folder, 'manually-added.ttf'), bytes);
  assert.equal((await inspectUserFonts()).fileCount, 64);
  assert.equal((await clearUserFonts()).status.active, false);
  assert.ok(!existsSync(join(folder, 'manually-added.ttf')));
});

test('desktop actions restart both renderer lanes, switch real outlines and refresh typography verification', async t => {
  const {root} = isolatedCollection(t);
  await reloadNativeFontRenderer();
  const family = 'ELFixtureReload', patch = {styles: {3: {font: family}}};
  const formula = makeNewOle('\\int');
  const preview = () => renderNative(formula, {raster: false});
  const original = await preview();
  await assert.rejects(prepareTypographyFonts(patch), /mapping/);
  const rpc = (action, payload) => desktopRequest({action, payload});
  assert.equal((await rpc('userFontsStatus')).fileCount, 0);
  const paths = [join(root, 'renamed.otf'), join(root, 'family.ttf')];
  writeFileSync(paths[0], syntheticFont('Symbol', 'SymbolMT', [0xf02b, 0xf03d, 0xf061, 0xf0f2]));
  writeFileSync(paths[1], syntheticFont(family, family, [120]));
  const posts = [];
  process.env.EQUATIONLAB_NATIVE_PORT = '37952';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    posts.push([url, options.method, options.body]);
    throw Error('offline');
  });
  const imported = await rpc('userFontsImport', {paths});
  assert.ok(imported.status.active && imported.status.detectedGroups.windowsSymbol);
  const local = await preview();
  assert.ok(local.faces.some(face => face.postscript === 'SymbolMT'));
  assert.notEqual(local.svg, original.svg);
  await prepareTypographyFonts(patch);
  assert.ok((await availableSystemFonts()).includes(family));
  await withBatchRender(() => renderNative(makeNewOle('y+1')));
  assert.ok(nativeRendererStats().interactiveActive && nativeRendererStats().batchActive);
  const disabled = await rpc('userFontsSetEnabled', {enabled: false});
  assert.ok(!disabled.active && disabled.fileCount === 2);
  const stats = nativeRendererStats();
  assert.ok(!stats.interactiveActive && !stats.batchActive);
  assert.deepEqual([stats.cachedFaces, stats.cachedGlyphs, stats.cachedRenders], [0, 0, 0]);
  assert.equal((await preview()).svg, original.svg);
  assert.ok(!(await availableSystemFonts()).includes(family));
  await assert.rejects(prepareTypographyFonts(patch), /mapping/);
  await rpc('userFontsSetEnabled', {enabled: true});
  assert.equal((await preview()).svg, local.svg);
  assert.equal((await rpc('userFontsClear')).removed.length, 2);
  assert.equal((await preview()).svg, original.svg);
  assert.deepEqual(posts, Array(4).fill(['http://127.0.0.1:37952/api/reload-fonts', 'POST', '{}']));
});

test('reload-fonts accepts only local control requests and reloads a warm Word renderer', async t => {
  const {folder} = isolatedCollection(t);
  await reloadNativeFontRenderer();
  mkdirSync(folder);
  const family = 'ELFixtureService';
  writeFileSync(join(folder, 'service.ttf'), syntheticFont(family, family, [120]));
  assert.ok((await availableSystemFonts()).includes(family));
  await writeUserFontsConfig({enabled: false});
  assert.ok(!(await availableSystemFonts()).includes(family));
  const generation = syncFontGeneration();
  const server = localServer({port: 0});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  t.mock.method(server, 'address', () => ({...address, port: 37952}));
  function post(body, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({host: '127.0.0.1', port: address.port, path: '/api/reload-fonts', method: 'POST',
        agent: false, headers: {Host: '127.0.0.1:37952', 'Content-Type': 'application/json', ...headers}}, res => {
        res.resume();res.once('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
  }
  assert.equal(await post({}, {Origin: 'https://outside.invalid'}), 403);
  assert.equal(await post({}, {Host: 'outside.invalid'}), 403);
  assert.equal(await post({enabled: true}), 400);
  assert.equal(syncFontGeneration(), generation);
  assert.equal(await post({}), 200);
  assert.notEqual(syncFontGeneration(), generation);
  assert.ok(!(await availableSystemFonts()).includes(family));
});

test('font changes invalidate desktop thumbnails and revalidate the current editor without a model edit', async () => {
  const app = readFileSync(new URL('../desktop/app.js', import.meta.url), 'utf8');
  const source = {objects: [{nativeSha256: 'x', image: 'old'}, {error: 'read only', image: 'stored'}],
    favoriteThumbnailLookup: new Map([['x','old']])};
  let previews = 0, resets = 0;
  const context = vm.createContext({wordNavigating: false, busy: false, source, timer: null, clearTimeout,
    workbenchFavoriteImages: new Map([['x','old']]), revision: 1, requestWorkbenchSync(){},
    window: {sidebarPublisher: {reset(){resets++;}}, markWorkbenchDirty(){}, wordThumbnailJob: {}},
    native: async () => ({enabled: false}), validateEditor: async () => {previews++;}});
  vm.runInContext(app.slice(app.indexOf('function refreshFontPreviews('), app.indexOf("document.body.classList.add('workbench-canvas')")), context);
  const action = context.window.workbenchAction;
  await action('userFontsStatus');
  assert.equal(previews, 0);
  await action('userFontsSetEnabled', {enabled: false});
  assert.equal(previews, 1);
  assert.equal(resets, 1);
  assert.equal(context.workbenchFavoriteImages.size, 0);
  assert.equal(context.window.wordThumbnailJob, null);
  assert.equal(source.objects[0].image, null);
  assert.equal(source.objects[1].image, 'stored');
  assert.equal(source.favoriteThumbnailLookup, undefined);
});
