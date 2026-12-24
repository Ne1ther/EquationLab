import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, lstatSync, readFileSync } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, open, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, parse, resolve, sep } from 'node:path';
import { fontMetricsBinary, validTypographyFontName } from './native-text-fonts.mjs';

const schema = 'equationlab.user-fonts.v1';
const maxFiles = 64, maxBytes = 32 * 1024 * 1024;
const support = () => join(homedir(), 'Library', 'Application Support', 'Equation Lab');
export const userFontsDir = () => resolve(process.env.EQUATIONLAB_USER_FONTS_DIR || join(support(), 'UserFonts'));
export const userFontsConfigPath = () => resolve(process.env.EQUATIONLAB_USER_FONTS_CONFIG ||
  join(process.env.EQUATIONLAB_USER_FONTS_DIR || support(), 'user-fonts.json'));

// Never follow a link into a different collection, including during clear.
// /tmp and /var are the system aliases used by macOS temporary directories.
function checkedDirectory(path) {
  let current = parse(path).root;
  for (const part of path.slice(current.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    if (process.platform === 'darwin' && ['/tmp', '/var'].includes(current)) current = '/private' + current;
    const info = lstatSync(current, { throwIfNoEntry: false });
    if (!info) return false;
    if (!info.isDirectory()) throw Error('Unsafe font directory: ' + current);
  }
  return true;
}

async function ensureDirectory(path) {
  if (!checkedDirectory(path)) await mkdir(path, { recursive: true, mode: 0o700 });
  if (!checkedDirectory(path)) throw Error('Missing font directory');
}

export function readUserFontsConfig() {
  const path = userFontsConfigPath();
  try {
    const info = lstatSync(path);
    if (info.isFile() && info.size <= 4096 && checkedDirectory(dirname(path))) {
      const data = JSON.parse(readFileSync(path, 'utf8'));
      if (data?.schema === schema && typeof data.enabled === 'boolean') return { schema, enabled: data.enabled };
    }
  } catch (error) {
    if (!(error instanceof SyntaxError) && !['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
  }
  return { schema, enabled: true };
}

export async function writeUserFontsConfig({ enabled }) {
  if (typeof enabled !== 'boolean') throw Error('Expected a boolean font setting');
  const path = userFontsConfigPath(), parent = dirname(path);
  await ensureDirectory(parent);
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw Error('Unsafe font configuration path');
  const temporary = join(parent, '.user-fonts-' + randomUUID());
  const config = { schema, enabled };
  try {
    await writeFile(temporary, JSON.stringify(config) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  return config;
}

export function isUserFontsEnabled() {
  const flag = process.env.EQUATIONLAB_USER_FONTS_ENABLED;
  return flag ? !/^(0|false)$/i.test(flag) : readUserFontsConfig().enabled;
}

const fontName = name => !name.startsWith('.') && /\.(ttf|otf|ttc)$/i.test(name) &&
  !/[/\\:\p{Cc}\p{Cf}\p{Cs}]/u.test(name) && Buffer.byteLength(name) <= 255;
const fontFile = info => info?.isFile() && info.size > 0 && info.size <= maxBytes;

async function candidates(dir, limit = maxFiles) {
  if (!checkedDirectory(dir)) return [];
  const entries = [];
  for (const name of (await readdir(dir)).filter(fontName).sort()) {
    const path = join(dir, name);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (fontFile(info)) entries.push({ name, path, info });
    if (entries.length === limit) break;
  }
  return entries;
}

// A short-lived metadata probe never registers the input. In particular, a
// disabled collection is still identifiable without enabling the renderer.
async function probe(entries) {
  if (!entries.length) return [];
  const binary = await fontMetricsBinary();
  const output = await new Promise((resolve, reject) => {
    const child = execFile(binary, [], {
      env: { ...process.env, EQUATIONLAB_USER_FONTS_ENABLED: '0' }, timeout: 15000,
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.on('error', reject);
    child.stdin.end(JSON.stringify({ inspectFontFiles: entries.map(item => item.path) }));
  });
  const data = JSON.parse(output);
  if (!Array.isArray(data) || data.length !== entries.length) throw Error('Invalid font inspection response');
  return entries.map((entry, index) => ({
    ...entry, families: data[index].families.filter(validTypographyFontName), windowsSymbol: data[index].windowsSymbol === true,
  }));
}

export async function inspectUserFonts() {
  const dir = userFontsDir(), configPath = userFontsConfigPath(), enabled = isUserFontsEnabled();
  const entries = (await probe(await candidates(dir))).filter(item => item.families.length);
  const files = entries.map(item => item.name);
  const detectedFamilies = [...new Set(entries.flatMap(item => item.families))].sort();
  const detectedGroups = {
    windowsSymbol: entries.some(item => item.windowsSymbol),
    mtExtra: detectedFamilies.some(name => /^MT Extra$/i.test(name)),
    euclid: detectedFamilies.some(name => /^Euclid(?: |$)/i.test(name)),
  };
  return { enabled, active: enabled && files.length > 0, dir, configPath, fileCount: files.length,
    files, detectedGroups, detectedFamilies, ...(!enabled && process.env.EQUATIONLAB_USER_FONTS_ENABLED && { forcedDisabled: true }) };
}

export async function setUserFontsEnabled(enabled) {
  await writeUserFontsConfig({ enabled });
  return inspectUserFonts();
}

async function stageFont(source, path) {
  const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!fontFile(info)) return false;
    const bytes = Buffer.allocUnsafe(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) return false;
      offset += bytesRead;
    }
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
    return true;
  } finally { await file.close(); }
}

export async function importUserFontFiles(paths) {
  if (!Array.isArray(paths) || !paths.length || !paths.every(p => typeof p === 'string' && p)) throw Error('Expected font paths');
  const dir = userFontsDir(), imported = [], skipped = [];
  const skip = (path, reason) => skipped.push({ path, reason });
  await ensureDirectory(dir);
  const existing = await candidates(dir);
  const staging = await mkdtemp(join(dir, '.import-'));
  const batch = [];
  async function stage(source) {
    const name = basename(source);
    if (!fontName(name)) return skip(source, 'invalid-name');
    if (!fontFile(lstatSync(source, { throwIfNoEntry: false }))) return skip(source, 'invalid-file');
    if (lstatSync(join(dir, name), { throwIfNoEntry: false })) return skip(source, 'already-exists');
    if (batch.length + existing.length >= maxFiles) return skip(source, 'file-limit');
    const path = join(staging, batch.length + extname(name));
    try {
      if (!await stageFont(source, path)) return skip(source, 'invalid-file');
    } catch (error) {
      await rm(path, { force: true });
      return skip(source, error.code || 'invalid-file');
    }
    batch.push({ name, path, source });
  }
  try {
    for (const input of paths) {
      if (input.includes('\0') || input.split(sep).includes('..')) { skip(input, 'unsafe-path'); continue; }
      const path = resolve(input);
      try {
        if (!checkedDirectory(dirname(path))) { skip(input, 'missing'); continue; }
        const info = await lstat(path);
        if (info.isDirectory()) {
          for (const name of (await readdir(path)).sort()) {
            if (/\.(ttf|otf|ttc)$/i.test(name)) await stage(join(path, name));
          }
        } else await stage(path);
      } catch (error) { skip(input, error.code || 'unsafe-path'); }
    }
    // Publish only the bytes CoreText validated. Hard-linking is atomic and
    // cannot replace an existing file or follow a destination symlink.
    for (const { name, path, source, families } of await probe(batch)) {
      if (!families.length) { skip(source, 'invalid-font'); continue; }
      try {
        await link(path, join(dir, name));
        imported.push(name);
      } catch (error) { skip(source, error.code === 'EEXIST' ? 'already-exists' : error.code); }
    }
  } finally { await rm(staging, { recursive: true, force: true }); }
  return { imported, skipped, status: await inspectUserFonts() };
}

export async function clearUserFonts() {
  const dir = userFontsDir(), removed = [];
  // Finder can put more files here than the 64 a renderer is allowed to
  // load. Don't let clearing the first batch silently activate the next one.
  const entries = await candidates(dir, Infinity);
  for (let i = 0; i < entries.length; i += maxFiles) {
    for (const { path, info, name, families } of await probe(entries.slice(i, i + maxFiles))) {
      if (!families.length || !checkedDirectory(dir)) continue;
      const current = lstatSync(path, { throwIfNoEntry: false });
      if (!fontFile(current) || current.dev !== info.dev || current.ino !== info.ino) continue;
      await unlink(path);
      removed.push(name);
    }
  }
  return { removed, status: await inspectUserFonts() };
}

export async function notifyFontReload() {
  // Only the fixed native port serves Office controls. A test server on
  // an ephemeral port must never notify the user's live Office session.
  if (process.env.EQUATIONLAB_NATIVE_PORT && process.env.EQUATIONLAB_NATIVE_PORT !== '37952') return;
  try {
    const response = await fetch('http://127.0.0.1:37952/api/reload-fonts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      signal: AbortSignal.timeout(750), redirect: 'error',
    });
    await response.body?.cancel();
  } catch { /* The standalone renderer can run without the Word service. */ }
}
