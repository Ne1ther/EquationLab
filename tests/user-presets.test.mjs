import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { desktopRequest } from '../src/desktop-rpc.mjs';
import { createDocx, hash, inspectDocx } from '../src/document.mjs';
import { nativeRendererStats } from '../src/font-renderer.mjs';
import { scenePresetID } from '../src/user-presets.mjs';

const entry = fileURLToPath(new URL('../bin/equationlab', import.meta.url));
const rpc = (action, payload) => desktopRequest({ action, payload });
const call = (verb, payload) => rpc('userPresets' + verb, payload);
const style = (name, font = 'Arial') => ({
  name, typography: { styles: { 3: { font, style: 1 } }, sizes: { 0: { unit: 'pt', value: '16' } },
    extraSizes: { 2: { unit: 'pt', value: '2' } } },
});
const layout = name => ({ name, typography: { spaces: { 0: { unit: '%', value: '127' } } } });
const pack = (style = [], layout = []) => ({ schema: 'equationlab.user-presets.v1', style, layout });
const save = (item, kind = 'style', overwrite = false) => call('Save', { kind, ...item, overwrite });

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'el-user-presets-'));
  const path = join(dir, 'data', 'presets.json');
  const before = process.env.EQUATIONLAB_USER_PRESETS_PATH;
  process.env.EQUATIONLAB_USER_PRESETS_PATH = path;
  t.after(async () => {
    if (before === undefined) delete process.env.EQUATIONLAB_USER_PRESETS_PATH;
    else process.env.EQUATIONLAB_USER_PRESETS_PATH = before;
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, path, input: join(dir, 'import.json') };
}

function invoke(...args) {
  const result = spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('Inspector startup can list installed-font presets without launching the CoreText helper', async t => {
  const { dir, path } = await fixture(t);
  assert.deepEqual(await call('List'), pack());
  assert.deepEqual(await readdir(dir), []);
  await mkdir(join(dir, 'data'));
  const saved = pack([style('论文', 'Avenir Next')]);
  await writeFile(path, JSON.stringify(saved));
  await rpc('typography-default');
  assert.deepEqual(await call('List'), saved);
  assert.equal(nativeRendererStats().helperStarts, 0);
});

test('Preset changes serialize across windows, atomically replace the file and require explicit overwrite', async t => {
  const { dir, path } = await fixture(t);
  const original = style('同名');
  await save(original);
  const snapshot = join(dir, 'before.json');
  await link(path, snapshot);
  const before = await readFile(snapshot);
  await assert.rejects(save(style('同名', 'Calibri')), /already exists/);
  await assert.rejects(call('Save', { kind: 'style', ...original, overwrite: 1 }), /overwrite/);
  assert.deepEqual(await readFile(path), before);
  await Promise.all([save(style('同名', 'Calibri'), 'style', true), save(layout('同名'), 'layout'), save(style('另一套'))]);
  assert.deepEqual(await readFile(snapshot), before);
  assert.notEqual((await lstat(path)).ino, (await lstat(snapshot)).ino);
  assert.equal((await lstat(path)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(join(dir, 'data')), ['presets.json']);
  assert.deepEqual(await call('Delete', { kind: 'style', name: '同名' }), pack([style('另一套')], [layout('同名')]));
  assert.deepEqual(JSON.parse(await readFile(path)), await call('List'));
});

test('Preset package import merges or overwrites only matching names in the same category', async t => {
  const { input, path } = await fixture(t);
  const a = style('A'), b = style('B'), other = style('A', 'Calibri');
  await save(a);
  await save(b);
  await call('Export', { output: input });
  assert.deepEqual(await readFile(input), await readFile(path));
  await writeFile(input, JSON.stringify(pack([other, style('C')], [layout('A')])));
  assert.deepEqual(await call('Import', { input, mode: 'merge' }), pack([a, b, style('C')], [layout('A')]));
  assert.deepEqual(await call('Import', { input, mode: 'replace' }), pack([other, b, style('C')], [layout('A')]));
  await assert.rejects(call('Import', { input, mode: 'reset' }), /merge or replace/);
  await assert.rejects(call('Export', { output: path + '.docx' }), /json/);
});

test('MathType aliases are reserved for both style and layout presets', async t => {
  const { input } = await fixture(t);
  for (const name of ['mathtype', 'MathType 原版', 'MathType 7.8', ' MATHTYPE ']) {
    assert.equal(scenePresetID(name), 'mathtype');
    await assert.rejects(save(style(name), 'style', true), /read-only/);
    await assert.rejects(save(layout(name), 'layout'), /read-only/);
    await writeFile(input, JSON.stringify(pack([style(name)])));
    await assert.rejects(call('Import', { input, mode: 'replace' }), /read-only/);
  }
  assert.deepEqual(await call('List'), pack());
});

test('Invalid or excessive entries, including skipped conflicts and native-only errors, reject the whole import', async t => {
  const { input, path } = await fixture(t);
  await save(style('safe'));
  const before = await readFile(path);
  const importFile = () => call('Import', { input, mode: 'merge' });
  for (const name of ['国标论文', '中文五号', 'IEEE 双栏', 'PPT 演示', 'Standard Paper', 'Compact 10.5',
    'IEEE Two-Col', 'Slide 20 pt', ' gb-thesis ', 'PPT', ' ', 'x\u0080', 'a\n', 'a\u202eb', '字'.repeat(81)]) {
    await assert.rejects(save(style(name)));
  }
  for (const value of [
    '{bad', Buffer.from([0xff]), Buffer.alloc(7 * 1024 * 1024), null, [], {}, { ...pack(), schema: 'wrong' },
    { ...pack(), layout: {} }, { ...pack(), other: [] }, pack([style('A'), style(' A ')]),
    pack([style('first'), style('safe', 'Unverified Font')]), pack([style('big', '中'.repeat(11000))]),
    pack([style('A', 'Arial\u0000')]), pack([style('X'), layout('Y')]), pack([], [style('Y')]),
    pack([{ name: 'malformed', typography: { styles: { 12: { style: 1 } } } }]),
    pack([{ name: 'bad', typography: { sizes: { 0: { unit: '%', value: 12 } } } }]),
    pack([{ name: 'bad', typography: { styles: { 3: { font: 'Arial', encoding: 3 } } } }]),
    pack([style('国标论文')]), pack(Array.from({ length: 101 }, (_, i) => style('P' + i))),
    pack(Array.from({ length: 100 }, (_, i) => style('P' + i))),
  ]) {
    await writeFile(input, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
    await assert.rejects(importFile());
    assert.deepEqual(await readFile(path), before);
  }
  await writeFile(path, '[bad');
  await assert.rejects(save(style('do not reset')));
  assert.equal(await readFile(path, 'utf8'), '[bad');
});

test('Local preset data, parent directories, imports and exports reject symbolic links', async t => {
  const { dir, path, input } = await fixture(t);
  await save(style('safe'));
  const before = await readFile(path);
  await symlink(path, input);
  await assert.rejects(call('Import', { input, mode: 'replace' }), /Unsafe/);
  await assert.rejects(call('Export', { output: input }), /Unsafe/);
  const original = join(dir, 'original.json');
  await rename(path, original);
  await symlink(original, path);
  await assert.rejects(call('List'), /Unsafe/);
  await assert.rejects(save(style('bad')), /Unsafe/);
  await symlink(dir, join(dir, 'linked'));
  process.env.EQUATIONLAB_USER_PRESETS_PATH = join(dir, 'linked', 'subfolder', 'presets.json');
  await assert.rejects(save(style('bad')), /Unsafe/);
  assert.deepEqual(await readFile(original), before);
  await assert.rejects(lstat(join(dir, 'subfolder')), { code: 'ENOENT' });
});

test('CLI resolves desktop styles in a fresh process, applies explicit overrides, and keeps layout separate', async t => {
  const { dir } = await fixture(t);
  const name = '论文 A', input = join(dir, 'input.docx'), out = join(dir, 'copy.docx');
  await save(style(name, 'Avenir Next'));
  await save(layout(name), 'layout');
  await save(layout('layout only'), 'layout');
  assert.deepEqual(invoke('format', '--list-presets').customStyles, [name]);
  const source = invoke('create', '--latex', 'x+1', '--out', input, '--font', 'Georgia');
  assert.equal((await inspectDocx(await readFile(input))).objects[0].typography.styles[2].font, 'Georgia');
  invoke('format', input, '--preset', name, '--size', '15', '--out', out);
  const { typography, nativeSha256 } = (await inspectDocx(await readFile(out))).objects[0];
  assert.equal(typography.styles[2].font, 'Avenir Next');
  assert.equal(typography.styles[2].style, 1);
  assert.equal(typography.sizes[0].value, '15');
  assert.equal(typography.extraSizes[2].value, '2');
  assert.notEqual(typography.spaces[0].value, '127');
  const edited = join(dir, 'edited.docx');
  invoke('edit', out, '--index', '0', '--sha', nativeSha256, '--font', 'Georgia', '--out', edited);
  assert.equal((await inspectDocx(await readFile(edited))).objects[0].typography.styles[2].font, 'Georgia');
  assert.equal(hash(await readFile(input)), source.outputSha256);
});

test('Desktop validation, graphics, save and whole-document copy use installed fonts without touching the source', async t => {
  const { dir } = await fixture(t);
  const input = join(dir, 'input.docx'), output = join(dir, 'copy.docx');
  const bytes = await createDocx([{ latex: 'x' }, { latex: 'y+1' }]);
  await writeFile(input, bytes);
  const { typography } = style('test', 'Avenir Next');
  const payload = { latex: 'x', typography };
  await rpc('validate', payload);
  const graphic = join(dir, 'preview.svg');
  await rpc('exportGraphic', { ...payload, output: graphic, format: 'svg' });
  assert.match(await readFile(graphic, 'utf8'), /<svg/);
  const single = join(dir, 'single.docx');
  await rpc('saveEdit', { ...payload, input, index: 0, mode: 'rebuild', output: single });
  assert.equal((await inspectDocx(await readFile(single))).objects[0].typography.styles[2].font, 'Avenir Next');
  const plan = await rpc('documentTypographyPreflight', { input, options: { typography } });
  assert.equal(plan.summary.ready, 2);
  await rpc('documentTypographyApply', { input, plan: JSON.parse(JSON.stringify(plan)), output });
  for (const item of (await inspectDocx(await readFile(output))).objects) assert.equal(item.typography.styles[2].font, 'Avenir Next');
  assert.deepEqual(await readFile(input), bytes);
});

test('JSON backup preserves styles even if their fonts can no longer be activated', async t => {
  const { path, dir } = await fixture(t);
  const data = pack([style('旧字体', 'Absent Fixture Family 095')]);
  await mkdir(join(dir, 'data'));
  await writeFile(path, JSON.stringify(data));
  const output = join(dir, 'backup.json');
  const before = nativeRendererStats().helperRequests;
  await call('Export', { output });
  assert.equal(nativeRendererStats().helperRequests, before);
  assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), data);
  await assert.rejects(call('Import', { input: output, mode: 'replace' }), /Cannot apply preset/);
});
