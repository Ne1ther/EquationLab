import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs, { link, mkdtemp, open, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { hash, inspectDocx } from '../src/document.mjs';
import { inspectOle } from '../src/native.mjs';
import { MATHTYPE_FACTORY_TYPOGRAPHY } from '../src/new-formula.mjs';
import { execute } from '../src/headless-cli.mjs';
import { syntheticFont } from './helpers/synthetic-font.mjs';

const entry = fileURLToPath(new URL('../bin/equationlab', import.meta.url));
async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), 'el-cli-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function invoke(args, { status = 0, input, plain = false, nodeArgs = [], env } = {}) {
  const p = spawnSync(process.execPath, [...nodeArgs, entry, ...args], { encoding: 'utf8', input, env, timeout: 30000 });
  if (p.error) throw p.error;
  assert.equal(p.status, status, [args.join(' '), p.stderr, p.stdout].join('\n'));
  if (p.stderr) {
    assert.notEqual(status, 0);
    assert.equal(p.stdout, '');
    const problem = JSON.parse(p.stderr);
    assert.equal(problem.exitCode, status);
    assert.equal(problem.ok, false);
    return problem;
  }
  return plain ? p.stdout.trim() : JSON.parse(p.stdout);
}

test('doctor checks the actual engine and reports the package version even with no live document', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url)));
  assert.equal(pkg.bin.equationlab, './bin/equationlab');
  const doc = invoke(['doctor']);
  assert.ok(doc.ok && doc.headless && doc.engineReady);
  assert.equal(doc.version, pkg.version);
  assert.equal(doc.nodeVersion, process.version);
  assert.equal(doc.platform, process.platform);
  assert.equal(doc.arch, process.arch);
  assert.equal(doc.runtime, process.execPath);
  assert.equal(doc.cliPath, entry);
  assert.equal(typeof doc.skillInstalled, 'boolean');
  assert.equal(typeof doc.wordLiveBridge.connected, 'boolean');
  assert.equal(invoke(['--version'], { plain: true }), doc.version);
  const help = invoke(['--help'], { plain: true });
  for (const term of ['edit-batch', 'fonts import', 'fonts clear', '--no-user-fonts']) assert.ok(help.includes(term));
  const { presets } = invoke(['presets']);
  assert.deepEqual(presets.map(p => [p.id, p.size]), [['mathtype', 12], ['gb-thesis', 12], ['cjk-5', 10.5], ['ieee', 10], ['ppt', 20]]);
  assert.deepEqual(presets[0].typography, MATHTYPE_FACTORY_TYPOGRAPHY);
  assert.deepEqual(invoke(['format', '--list-presets']).presets, presets);
  assert.equal(presets.find(p => p.id === 'ppt').typography.styles[3].font, 'Arial');
});

test('fonts tracks local copies, doctor reports them, and --no-user-fonts only affects one render', async t => {
  const root = await directory(t), dir = join(root, 'UserFonts'), configPath = join(root, 'user-fonts.json');
  const env = { ...process.env, EQUATIONLAB_USER_FONTS_DIR: dir, EQUATIONLAB_USER_FONTS_CONFIG: configPath };
  delete env.EQUATIONLAB_USER_FONTS_ENABLED;
  const run = (args, options) => invoke(args, { env, ...options });
  for (const args of [['import'], ['clear', 'unexpected'], ['install']]) run(['fonts', ...args], { status: 2 });
  const empty = run(['fonts']);
  assert.ok(empty.ok && empty.enabled && !empty.active);
  assert.equal(empty.dir, dir);
  assert.equal(empty.configPath, configPath);
  assert.equal(empty.fileCount, 0);
  assert.deepEqual(empty.files, []);
  assert.deepEqual(empty.detectedFamilies, []);

  const symbol = join(root, 'symbol.ttf'), source = join(root, 'MathType Fonts');
  await fs.mkdir(join(source, 'subfolder'), { recursive: true });
  await writeFile(symbol, syntheticFont('Symbol', 'SymbolMT', [0xf03d, 0xf061, 0xf0f2]));
  await writeFile(join(source, 'extra.OTF'), syntheticFont('MT Extra', 'ELFixture-Extra', [0xf04c]));
  await writeFile(join(source, 'euclid.ttf'), syntheticFont('Euclid', 'ELFixture-Euclid', [120]));
  await writeFile(join(source, 'subfolder', 'nested.ttf'), syntheticFont('ELNested', 'ELNested', [120]));
  const result = run(['fonts', 'import', symbol, source]);
  assert.ok(result.ok && result.status.active);
  assert.equal(result.imported.length, 3);
  assert.ok(Array.isArray(result.skipped));
  const status = run(['fonts', 'status']);
  assert.deepEqual(status, { ok: true, ...result.status });
  assert.equal(status.fileCount, 3);
  assert.deepEqual(status.files.slice().sort(), ['euclid.ttf', 'extra.OTF', 'symbol.ttf']);
  assert.deepEqual(status.detectedFamilies.slice().sort(), ['Euclid', 'MT Extra', 'Symbol']);
  const detectedGroups = { windowsSymbol: true, mtExtra: true, euclid: true };
  assert.deepEqual(status.detectedGroups, detectedGroups);
  const summary = { enabled: true, active: true, dir, fileCount: 3, detectedGroups };
  assert.deepEqual(run(['doctor']).userFonts, summary);
  assert.deepEqual(run(['--no-user-fonts', 'doctor']).userFonts, { ...summary, enabled: false, active: false });
  const render = ['render', '--latex', '\\int', '--stdout'];
  const original = run(render, { plain: true });
  const fallback = run([...render, '--no-user-fonts'], { plain: true });
  assert.notEqual(original, fallback);
  assert.deepEqual(run(['fonts']), status);

  const disabled = run(['fonts', 'disable']);
  assert.ok(disabled.ok && !disabled.enabled && !disabled.active);
  assert.deepEqual(disabled.files, status.files);
  assert.deepEqual(JSON.parse(await readFile(configPath)), { schema: 'equationlab.user-fonts.v1', enabled: false });
  assert.deepEqual(run(['fonts']), disabled);
  assert.equal(run(render, { plain: true }), fallback);
  assert.deepEqual(run(['fonts', 'enable']), status);
  const cleared = run(['fonts', 'clear']);
  assert.ok(cleared.ok && !cleared.status.active && cleared.status.enabled);
  assert.equal(cleared.removed.length, 3);
  assert.equal(cleared.status.fileCount, 0);
  assert.deepEqual(await readdir(dir), []);
  assert.ok((await readFile(symbol)).length > 0);
});

test('the legacy cli command cannot reach the demo writer or other low-level commands', () => {
  // The old demo uses paths relative to src/cli.mjs even with an isolated cwd.
  const permission = process.allowedNodeEnvironmentFlags.has('--permission') ? '--permission' : '--experimental-permission';
  const nodeArgs = ['--no-warnings', permission, '--allow-fs-read=*'];
  for (const command of ['demo', 'edit-batch']) {
    assert.match(invoke(['cli', command], { status: 2, nodeArgs }).error, /Unknown command/);
  }
  assert.doesNotMatch(invoke(['--help'], { plain: true }), /^\s*cli\b|src\/cli\.mjs/m);
});

test('stdin validation returns all rows in order, including parse errors with exit 3', () => {
  const latex = '\\frac{x}{2}';
  const single = invoke(['validate', '--latex', latex]);
  assert.deepEqual(invoke(['validate', '--stdin'], { input: latex + '\n' }), single);
  const rows = invoke(['validate', '--stdin'], { input: JSON.stringify([latex, '\\frac{', 'x']), status: 3 });
  assert.deepEqual(rows[0], single);
  assert.match(single.nativeSha256, /^[0-9a-f]{64}$/);
  assert.ok(single.nativeBytes > 28 && single.widthPt > 0 && single.baselinePt > 0 && single.heightPt >= single.baselinePt);
  assert.deepEqual(rows.map(r => r.ok), [true, false, true]);
  assert.ok(rows[1].error);
  assert.equal(rows[1].nativeSha256, null);
  assert.deepEqual(rows[2].warnings, []);
  assert.equal(invoke(['validate', '--stdin'], { input: '{x+1}' }).roundtripLatex, 'x+1');
});

test('stdin distinguishes bracketed LaTeX from JSON formula objects', () => {
  const formulas = ['[{x},y]', '[]+x', '[1,2]'];
  const expected = formulas.map(latex => invoke(['validate', '--latex', latex]));
  for (const [i, input] of formulas.entries()) {
    assert.deepEqual(invoke(['validate', '--stdin'], { input }), expected[i]);
  }
  const input = JSON.stringify(formulas.map(latex => ({ latex })));
  assert.deepEqual(invoke(['validate', '--stdin'], { input }), expected);
  invoke(['validate', '--stdin'], { input: '[]', status: 2 });
});

test('failed sync neither exposes the destination during the write nor unlinks a concurrent file', async t => {
  const dir = await directory(t);
  const out = join(dir, 'result.mtef'), other = join(dir, 'other');
  await writeFile(other, 'independent file');
  const handle = await open(entry, 'r');
  const prototype = Object.getPrototypeOf(handle);
  await handle.close();
  let duringWrite;
  const write = prototype.writeFile;
  t.mock.method(prototype, 'writeFile', async function (bytes) {
    duringWrite = await readdir(dir);
    return write.call(this, bytes);
  });
  t.mock.method(prototype, 'sync', async () => {
    await rename(other, out);
    throw Object.assign(Error('injected sync failure'), { code: 'EIO' });
  });
  await assert.rejects(execute('convert', { latex: 'x', to: 'mtef', out }), { code: 'EIO' });
  assert.equal(await readFile(out, 'utf8'), 'independent file');
  assert.ok(!duringWrite.includes('result.mtef'));
  assert.deepEqual(await readdir(dir), ['result.mtef']);
});

test('concurrent publishers produce exactly one complete file and one conflict', async t => {
  const dir = await directory(t);
  const out = join(dir, 'result.mtef');
  const results = await Promise.allSettled(['x', 'y'].map(latex => execute('convert', { latex, to: 'mtef', out })));
  assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(results.find(r => r.reason).reason.exitCode, 3);
  assert.equal(hash(await readFile(out)), results.find(r => r.value).value.outputSha256);
  assert.deepEqual(await readdir(dir), ['result.mtef']);
});

test('an unsupported hard link cannot trigger a destructive fallback', async t => {
  const dir = await directory(t);
  const out = join(dir, 'result.mtef');
  const mock = t.mock.method(fs, 'link', async (_, target) => {
    if (target === out) await writeFile(out, 'concurrent file', { flag: 'wx' });
    const code = target === out ? 'EPERM' : basename(target);
    throw Object.assign(Error('links unavailable'), { code });
  });
  syncBuiltinESMExports();
  try {
    for (const code of ['EXDEV', 'ENOSYS', 'ENOTSUP', 'EPERM']) {
      const target = join(dir, code);
      const result = await execute('convert', { latex: 'x', to: 'mtef', out: target });
      assert.equal(hash(await readFile(target)), result.outputSha256);
      await rm(target);
    }
    await assert.rejects(execute('convert', { latex: 'x', to: 'mtef', out }), { exitCode: 3 });
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(await readFile(out, 'utf8'), 'concurrent file');
  assert.deepEqual(await readdir(dir), ['result.mtef']);
});

test('render supports raw SVG, base64 PNG/PDF, file output, point geometry and scaled DPI', async t => {
  const path = await directory(t);
  const args = ['render', '--latex', 'x_i', '--compact-inline', '--preset', 'ieee', '--size', '13'];
  const svg = invoke([...args, '--stdout'], { plain: true });
  assert.match(svg, /^<svg\b/);
  const out = join(path, 'formula.svg');
  assert.equal(invoke([...args, '--out', out]).outputSha256, hash(svg));
  assert.equal(await readFile(out, 'utf8'), svg);
  const png = invoke([...args, '--format', 'png', '--stdout', '--dpi', '300']);
  const bytes = Buffer.from(png.base64, 'base64');
  assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16), Math.ceil(png.widthPt * 300 / 72));
  const pdf = invoke([...args, '--format', 'pdf', '--stdout']);
  assert.equal(Buffer.from(pdf.base64, 'base64').toString('ascii', 0, 5), '%PDF-');
  invoke([...args, '--out', out], { status: 3 });
  assert.equal(await readFile(out, 'utf8'), svg);
});

test('raw MTEF, Equation Native and CFB OLE round-trip to LaTeX and previews', async t => {
  const folder = await directory(t);
  const latex = 'x^{2}';
  const ole = join(folder, 'ole.bin'), raw = join(folder, 'raw.mtef'), native = join(folder, 'native.bin');
  for (const [format, file] of [['mtef', raw], ['ole', ole]]) {
    const result = invoke(['convert', '--latex', latex, '--to', format, '--out', file]);
    assert.equal(result.outputSha256, hash(await readFile(file)));
  }
  const record = inspectOle(await readFile(ole));
  assert.deepEqual(await readFile(raw), record.data);
  await writeFile(native, record.native);
  for (const input of [raw, native, ole]) assert.equal(invoke(['convert', input, '--to', 'latex']).latex, latex);
  assert.match(invoke(['convert', raw, '--to', 'svg']).svg, /^<svg/);
  const out = join(folder, 'from ole.png');
  invoke(['convert', ole, '--to', 'png', '--out', out]);
  assert.equal((await readFile(out)).toString('ascii', 1, 4), 'PNG');
});

test('truncated MTEF and unknown record types are both validation failures', async t => {
  const dir = await directory(t);
  const file = join(dir, 'invalid.mtef');
  const header = [5, 1, 0, 6, 5, 0, 0];
  for (const [bytes, message] of [[header, /Truncated MTEF/], [[...header, 99, 0], /record 99/]]) {
    await writeFile(file, Buffer.from(bytes));
    assert.match(invoke(['convert', file, '--to', 'latex'], { status: 3 }).error, message);
  }
});

test('reverse convert rejects invalid options before opening the input', async t => {
  const missing = join(await directory(t), 'missing.bin');
  for (const [to, flag, value] of [
    ['latex', '--preset', 'missing'], ['svg', '--size', 'NaN'], ['png', '--size', '97'],
    ['svg', '--font-size', '-1'], ['latex', '--dpi', '1201'],
  ]) invoke(['convert', missing, '--to', to, flag, value], { status: 2 });
});

test('batch specs and single edits bind the package even when its Native hash still matches', async t => {
  const dir = await directory(t);
  const input = join(dir, 'input.docx'), out = join(dir, 'copy.docx'), spec = join(dir, 'edits.json');
  const original = await execute('create', { out: input, formulas: ['x'] });
  const sourceSha256 = original.outputSha256;
  const nativeSha256 = original.equations[0].nativeSha256;
  const edits = [{ index: 0, nativeSha256, latex: 'y' }];
  const { zip, mainPart } = await inspectDocx(await readFile(input));
  const xml = await zip.file(mainPart).async('string');
  zip.file(mainPart, xml.replace('</w:body>', '<!-- other changes --></w:body>'));
  await writeFile(input, await zip.generateAsync({ type: 'nodebuffer' }));
  const current = await execute('inspect', { input });
  assert.notEqual(current.sourceSha256, sourceSha256);
  assert.equal(current.equations[0].nativeSha256, nativeSha256);

  const batch = ['edit-batch', input, spec, out];
  const edit = ['edit', input, '--out', out];
  const stale = ['--source-sha256', sourceSha256];
  const fresh = ['--source-sha256', current.sourceSha256];
  const object = JSON.stringify({ sourceSha256, edits });
  await writeFile(spec, JSON.stringify({ edits }));
  invoke(batch, { status: 2 });
  await writeFile(spec, object);
  invoke(batch, { status: 3 });
  invoke([...batch, ...fresh], { status: 3 });
  invoke([...edit, '--stdin', ...fresh], { input: object, status: 3 });
  invoke([...edit, '--index', '0', '--sha', nativeSha256, '--latex', 'y', ...stale], { status: 3 });
  await writeFile(spec, JSON.stringify(edits));
  invoke(batch, { status: 2 });
  invoke([...batch, ...stale], { status: 3 });
  invoke([...edit, '--stdin', ...stale], { input: JSON.stringify(edits), status: 3 });
  assert.deepEqual((await readdir(dir)).sort(), ['edits.json', 'input.docx']);
  assert.equal(invoke([...batch, ...fresh]).sourceSha256, current.sourceSha256);
  assert.equal((await execute('inspect', { input: out })).equations[0].latex, 'y');
  assert.equal(hash(await readFile(input)), current.sourceSha256);
});

test('both spec orders, native edit shortcut and legacy edit-batch preserve unselected objects', async t => {
  const dir = await directory(t);
  const a = join(dir, 'first.docx'), b = join(dir, 'second.docx'), c = join(dir, 'third.docx');
  const spec = join(dir, 'spec.json');
  await writeFile(spec, JSON.stringify({ equations: [{ latex: 'x' }, { latex: 'y' }] }));
  const before = invoke(['create', a, spec, '--no-user-fonts']);
  const [x, y] = before.equations;
  const change = ['edit', a, '--out', b, '--index', '1', '--latex', 'z', '--sha'];
  invoke([...change, 'a'.repeat(64)], { status: 3 });
  const edited = invoke([...change, y.nativeSha256, '--no-user-fonts']);
  const detail = invoke(['inspect', b, '--index', '1']);
  assert.equal(detail.sourceSha256, edited.outputSha256);
  assert.equal(detail.equation.latex, 'z');
  const batch = join(dir, 'batch.json');
  await writeFile(batch, JSON.stringify({ sourceSha256: edited.outputSha256, edits: [
    { index: 1, expectedNativeSha256: detail.equation.nativeSha256, latex: 'w' },
  ] }));
  invoke(['edit-batch', b, batch, c]);
  const after = invoke(['inspect', c]);
  assert.equal(after.equations[0].nativeSha256, x.nativeSha256);
  assert.equal(after.equations[1].latex, 'w');
  assert.equal(hash(await readFile(a)), before.outputSha256);
  const classic = invoke(['create', spec, join(dir, 'classic.docx')]);
  assert.equal(classic.equations[0].nativeSha256, x.nativeSha256);
});

test('MathType create and format write all 49 Native preferences and limit explicit overrides', async t => {
  const dir = await directory(t);
  const created = join(dir, 'created.docx'), custom = join(dir, 'custom.docx');
  const formatted = join(dir, 'formatted.docx'), overridden = join(dir, 'overridden.docx');
  const factory = MATHTYPE_FACTORY_TYPOGRAPHY;
  async function check(path, expected) {
    const { typography } = (await inspectDocx(await readFile(path))).objects[0];
    assert.deepEqual(typography.styles.slice(0, 11).map(({ font, style }) => ({ font, style })), Object.values(expected.styles));
    for (const key of ['sizes', 'spaces', 'extraSizes']) assert.deepEqual(typography[key], Object.values(expected[key]));
  }
  invoke(['create', '--latex', 'x+1', '--preset', 'mathtype', '--out', created]);
  await check(created, factory);

  const changed = structuredClone(factory);
  for (const entry of Object.values(changed.styles)) entry.style ^= 1;
  changed.styles[9].font = 'Arial';
  for (const key of ['sizes', 'spaces', 'extraSizes']) {
    for (const entry of Object.values(changed[key])) entry.value = String(Number(entry.value) + 1);
  }
  await execute('create', { out: custom, formulas: [{ latex: 'x+1', typography: changed }] });
  await check(custom, changed);
  invoke(['format', custom, '--preset', 'mathtype', '--out', formatted, '--no-user-fonts']);
  await check(formatted, factory);

  const expected = structuredClone(factory);
  expected.sizes[0].value = '14';
  for (const id of [1, 2, 3, 7, 8]) expected.styles[id].font = 'Arial';
  invoke(['create', '--latex', 'x+1', '--preset', 'MathType 7.8', '--size', '14', '--font', 'Arial', '--out', overridden]);
  await check(overridden, expected);
});

test('presets and overrides reach Native typography, preflight is non-writing, all existing aliases are protected', async t => {
  const dir = await directory(t);
  const src = join(dir, 'source.docx'), out = join(dir, 'styled.docx');
  const result = invoke(['create', '--latex', 'x_i', '--preset', 'cjk-5', '--no-compact-inline', '--out', src]);
  assert.equal(invoke(['inspect', src, '0']).equation.typography.sizes[0].value, '10.5');
  const args = ['format', src, '--preset', 'ppt', '--size', '14', '--compact-inline', '--source-sha256', result.outputSha256];
  const dry = invoke([...args, '--dry-run', '--out', out]);
  assert.equal(dry.summary.ready, 1);
  assert.deepEqual(await readdir(dir), ['source.docx']);
  const apply = invoke([...args, '--out', out]);
  assert.equal(apply.planSha256, dry.planSha256);
  const { objects } = await inspectDocx(await readFile(out));
  assert.equal(objects[0].typography.sizes[0].value, '14');
  assert.equal(objects[0].typography.styles[2].font, 'Arial');
  await link(src, join(dir, 'hard.docx'));
  const names = ['source.docx', 'hard.docx', 'styled.docx'];
  if (process.platform !== 'win32') {
    await symlink(src, join(dir, 'soft.docx'));
    names.push('soft.docx');
  }
  for (const name of names) invoke([...args, '--out', join(dir, name)], { status: 3 });
  assert.equal(hash(await readFile(src)), result.outputSha256);
  assert.equal(hash(await readFile(out)), apply.outputSha256);
});

test('number dry run predicts new chapter and section, preserving bookmarks, references and Native bytes', async t => {
  const dir = await directory(t);
  const input = join(dir, 'before.docx'), out = join(dir, 'after.docx');
  const spec = { equations: [{ latex: 'x', layout: { mode: 'numbered-left', numberFormat: '(#C1.#S1.#E1)' } }],
    references: [{ target: 0 }] };
  const before = invoke(['create', '--out', input, '--stdin'], { input: JSON.stringify(spec) });
  const args = ['number', input, '--format', '(#C1.#S1.#E1)', '--chapter', '3', '--section', '2'];
  const dry = invoke([...args, '--dry-run']);
  assert.equal(dry.targets[0].afterNumber, '(3.2.1)');
  assert.equal(dry.summary.ready, 1);
  const written = invoke([...args, '--out', out]);
  assert.equal(written.planSha256, dry.planSha256);
  assert.ok(written.requiresWordFieldUpdate);
  const [after] = invoke(['inspect', out]).equations;
  assert.equal(after.layout.numberText, dry.targets[0].afterNumber);
  assert.equal(after.nativeSha256, before.equations[0].nativeSha256);
  assert.equal(after.layout.bookmarkName, before.equations[0].layout.bookmarkName);
  assert.equal(invoke(['references', out, after.layout.bookmarkName])[0].bookmark, after.layout.bookmarkName);
  assert.equal(invoke(['audit', out]).references[0].state, 'resolved');
  const multi = join(dir, 'multi.docx');
  await execute('create', { out: multi, formulas: [1, 2].map(chapter => ({ latex: 'x', layout: { mode: 'numbered-right', chapter } })) });
  await assert.rejects(execute('number', { input: multi, chapter: 3, dryRun: true }), /one standard/);
});

test('invalid options are usage errors and missing files are runtime failures', async t => {
  const dir = await directory(t);
  for (const args of [
    ['inspect', 'a.docx', '--index', '-1'], ['doctor', '--unknown'], ['validate', '--stdin', '--latex', 'x'],
    ['doctor', '--no-user-fonts=false'], ['--no-user-fonts', 'doctor', '--no-user-fonts'],
    ['render', '--latex', 'x', '--stdout', '--format', 'webp'], ['create', '--out', join(dir, 'x.docx'), '--latex', 'x', '--preset', 'oops'],
    ['create', '--latex', 'x', '--out', 'out.docx', '--compact-inline', '--no-compact-inline'],
  ]) invoke(args, { status: 2 });
  invoke(['inspect', join(dir, 'missing.docx')], { status: 1 });
  assert.deepEqual(await readdir(dir), []);
});

test('CLI JSON manifests and stdin enforce the same 16 MiB byte limit', async t => {
  const dir = await directory(t), input = join(dir, 'manifest.json');
  const bytes = Buffer.alloc(16 * 1024 * 1024 + 1, 32);
  await writeFile(input, bytes);
  assert.match(invoke(['create', input, join(dir, 'unused.docx')], { status: 2 }).error, /16 MiB/);
  assert.match(invoke(['validate', '--stdin'], { status: 2, input: bytes }).error, /16 MiB/);
  assert.deepEqual(await readdir(dir), ['manifest.json']);
});
