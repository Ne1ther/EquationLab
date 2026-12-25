import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, join, parse, resolve, sep } from 'node:path';
import { normalizeTypographyPatch, requireTypographyKeys as keys } from './eqp.mjs';

const schema = 'equationlab.user-presets.v1';
const fields = { style: ['styles', 'sizes', 'extraSizes'], layout: ['spaces'] };
const kinds = Object.keys(fields);
const limit = 100, entryBytes = 32 * 1024;
const packageBytes = kinds.length * limit * entryBytes + 4096;
const empty = () => ({ schema, style: [], layout: [] });
const storagePath = () => resolve(process.env.EQUATIONLAB_USER_PRESETS_PATH ||
  join(homedir(), 'Library', 'Application Support', 'Equation Lab', 'user-presets.json'));

export const scenePresets = {
  mathtype: { name: 'MathType 原版', english: 'MathType 7.8', size: 12, font: 'Times New Roman', fullFactory: true },
  'gb-thesis': { name: '国标论文', english: 'Standard Paper', size: 12, font: 'Times New Roman' },
  'cjk-5': { name: '中文五号', english: 'Compact 10.5', size: 10.5, font: 'Times New Roman' },
  ieee: { name: 'IEEE 双栏', english: 'IEEE Two-Col', size: 10, font: 'Times New Roman' },
  ppt: { name: 'PPT 演示', english: 'Slide 20 pt', size: 20, font: 'Arial' },
};

export function scenePresetID(name) {
  if (typeof name !== 'string') return;
  const key = name.trim().toLowerCase();
  return Object.keys(scenePresets).find(id =>
    [id, scenePresets[id].name, scenePresets[id].english].some(alias => alias.toLowerCase() === key));
}

function fail(zh, en, cause) {
  throw Object.assign(Error(en, { cause }), { presetMessages: { zh, en } });
}

function checkKind(kind) {
  if (!Object.hasOwn(fields, kind) || typeof kind !== 'string') fail('未知的预设类别。', 'Unknown preset category.');
}

function checkName(value) {
  if (typeof value !== 'string' || value.length > 160 || !value.trim() ||
      /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value) || [...value].length > 80) {
    fail('预设名称须为 1–80 个字符，不能包含控制字符。', 'Use 1–80 characters without control characters for the preset name.');
  }
  const name = value.trim().normalize('NFC');
  if (scenePresetID(name)) fail('内置预设名称为只读，请换一个名称。', 'Built-in preset names are read-only. Choose another name.');
  return name;
}

function checkCount(count) {
  if (count > limit) fail('每类最多保存 100 个预设。', 'Each category can contain at most 100 presets.');
}

function normalizeEntry(kind, value) {
  keys(value, ['name', 'typography'], 'preset');
  if (Buffer.byteLength(JSON.stringify(value)) > entryBytes) fail('单个预设不能超过 32 KiB。', 'A preset cannot exceed 32 KiB.');
  const name = checkName(value.name);
  keys(value.typography, fields[kind], kind + ' preset');
  return { name, typography: normalizeTypographyPatch(value.typography) };
}

function normalizePackage(value) {
  keys(value, ['schema', ...kinds], 'preset package');
  if (value.schema !== schema) fail('不支持此预设包版本。', 'Unsupported preset package version.');
  const result = empty();
  for (const kind of kinds) {
    const items = value[kind];
    if (!Array.isArray(items)) fail('预设包需要样式和排版两个列表。', 'Expected style and layout lists in the preset package.');
    checkCount(items.length);
    const seen = new Set();
    for (const item of items) {
      const entry = normalizeEntry(kind, item);
      if (seen.has(entry.name)) fail('预设包中存在同名项。', 'Duplicate name in preset package.');
      seen.add(entry.name);
      result[kind].push(entry);
    }
  }
  return result;
}

// Listing is part of inspector setup. Only an explicit save, import
// or use needs to resolve installed fonts or construct a native equation.
async function verifyEntry({ name, typography }) {
  const { prepareTypographyFonts } = await import('./typography-native.mjs');
  const { makeNewOle } = await import('./new-formula.mjs');
  try {
    await prepareTypographyFonts(typography);
    makeNewOle('x', typography);
  } catch (cause) {
    fail('预设“' + name + '”无法应用，请检查字体、字号和间距。', 'Cannot apply preset “' + name + '”. ' + cause.message, cause);
  }
}

async function verifyPackage(data) {
  for (const kind of kinds) for (const entry of data[kind]) await verifyEntry(entry);
}

function unsafe() {
  fail('预设路径不安全，请选择普通文件和文件夹。', 'Unsafe preset path. Choose a regular file and directory.');
}

function packagePath(path) {
  if (typeof path !== 'string' || extname(path).toLowerCase() !== '.json') fail('请选择 .json 预设包。', 'Choose a .json preset package.');
  return resolve(path);
}

// Check ancestors before creating directories. /tmp and /var are system
// aliases on macOS, including in paths returned by os.tmpdir().
async function checkDirectory(path, create) {
  const directory = dirname(path);
  let current = parse(directory).root;
  for (const part of directory.slice(current.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    if (process.platform === 'darwin' && (current === '/tmp' || current === '/var')) current = '/private' + current;
    let info;
    try { info = await lstat(current); }
    catch (error) {
      if (error.code !== 'ENOENT' || !create) throw error;
      await mkdir(current, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
      info = await lstat(current);
    }
    if (!info.isDirectory()) unsafe();
  }
}

async function checkFile(path, local) {
  const info = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (info && (!info.isFile() || (local && process.getuid && info.uid !== process.getuid()))) unsafe();
  return info;
}

async function readPackage(path, local) {
  let file;
  try {
    await checkDirectory(path, false);
    const before = await checkFile(path, local);
    if (!before) {
      if (local) return empty();
      fail('找不到预设包。', 'Preset package not found.');
    }
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || info.dev !== before.dev || info.ino !== before.ino) unsafe();
    if (info.size > packageBytes) fail('预设包过大。', 'Preset package is too large.');
    const bytes = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== info.size) fail('预设包已变化，请重新打开。', 'Preset package changed while reading. Reopen it.');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    return normalizePackage(JSON.parse(text));
  } catch (cause) {
    if (cause.presetMessages) throw cause;
    if (local && cause.code === 'ENOENT') return empty();
    fail('无法读取预设包，请检查文件格式与访问权限。', 'Cannot read preset package. ' + cause.message, cause);
  } finally { await file?.close(); }
}

async function writePackage(path, data) {
  await checkDirectory(path, true);
  await checkFile(path, true);
  const temporary = join(dirname(path), '.equationlab-presets-' + randomUUID() + '.tmp');
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(data) + '\n');
      await file.sync();
    } finally { await file.close(); }
    await checkFile(path, true);
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

export const listUserPresets = () => readPackage(storagePath(), true);

export async function userStylePreset(name) {
  const key = checkName(name);
  const entry = (await listUserPresets()).style.find(item => item.name === key);
  if (entry) await verifyEntry(entry);
  return entry?.typography;
}

async function request(action, payload) {
  const path = storagePath();
  const data = await readPackage(path, true);
  if (action === 'userPresetsList') return data;
  if (action === 'userPresetsExport') {
    keys(payload, ['output'], 'export');
    const output = packagePath(payload.output);
    // A backup must remain possible when a referenced font is unavailable.
    await writePackage(output, data);
    return data;
  }
  if (action === 'userPresetsImport') {
    keys(payload, ['input', 'mode'], 'import');
    if (!['merge', 'replace'].includes(payload.mode)) fail('请选择合并或覆盖同名预设。', 'Choose merge or replace for matching names.');
    const imported = await readPackage(packagePath(payload.input), false);
    // Even entries that lose a name conflict must pass the native writer.
    await verifyPackage(imported);
    for (const kind of kinds) {
      const items = new Map(data[kind].map(item => [item.name, item]));
      for (const item of imported[kind]) {
        if (payload.mode === 'replace' || !items.has(item.name)) items.set(item.name, item);
      }
      checkCount(items.size);
      data[kind] = [...items.values()];
    }
  } else {
    const save = action === 'userPresetsSave';
    if (!save && action !== 'userPresetsDelete') throw Error('Unknown preset operation');
    keys(payload, save ? ['kind', 'name', 'typography', 'overwrite'] : ['kind', 'name'], 'preset request');
    const { kind, typography, overwrite = false } = payload;
    checkKind(kind);
    const name = checkName(payload.name);
    const items = data[kind], index = items.findIndex(item => item.name === name);
    if (save) {
      if (typeof overwrite !== 'boolean') throw Error('Invalid overwrite flag');
      if (index >= 0 && !overwrite) fail('同名预设已存在，请勾选覆盖或更换名称。', 'Preset already exists. Confirm overwrite or choose another name.');
      if (index < 0) checkCount(items.length + 1);
      const entry = normalizeEntry(kind, { name, typography });
      await verifyEntry(entry);
      items[index < 0 ? items.length : index] = entry;
    } else {
      if (index < 0) fail('预设已不存在，请刷新列表。', 'Preset no longer exists. Refresh the list.');
      items.splice(index, 1);
    }
  }
  await writePackage(path, data);
  return data;
}

// The desktop worker can serve multiple windows. Serialize the entire
// read-modify-write, including asynchronous native checks, across requests.
let pending = Promise.resolve();
export function userPresetsRequest(action, payload = {}) {
  const result = pending.then(() => request(action, payload)).catch(cause => {
    if (cause.presetMessages) throw cause;
    fail('无法处理预设，请检查设置和文件权限。', 'Cannot process preset. ' + cause.message, cause);
  });
  pending = result.catch(() => {});
  return result;
}
