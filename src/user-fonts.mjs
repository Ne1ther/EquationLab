import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, parse, resolve, sep } from 'node:path';
import { fontMetricsBinary, validTypographyFontName } from './native-text-fonts.mjs';

const schema = 'equationlab.user-fonts.v1';
const maxFiles = 64, maxBytes = 32 * 1024 * 1024;
const support = () => join(homedir(), 'Library', 'Application Support', 'Equation Lab');
export const userFontsDir = () => resolve(process.env.EQUATIONLAB_USER_FONTS_DIR || join(support(), 'UserFonts'));
export const userFontsConfigPath = () => resolve(process.env.EQUATIONLAB_USER_FONTS_CONFIG ||
  join(process.env.EQUATIONLAB_USER_FONTS_DIR || support(), 'user-fonts.json'));

// The config is replaced by rename. The collection is published by removing
// the writer lock after the last link/unlink. File identities and nanosecond
// timestamps keep the digest comparable in other processes, including after
// toggling back to a previous setting. Reading never creates a font directory.
const lockPath = dir => join(dir, '.font-write.lock');
const listeners = new Set();
let generation, fingerprint, lastFolder, names;
export function onFontGenerationChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function identity(info) {
  return info ? [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join('/') : '';
}
function publishGeneration(next, explicit) {
  if (next === fingerprint && !explicit) return generation;
  // A forced reload retires transactions even if no file changed. Drop the
  // local nonce on the next commit so all processes agree on its digest.
  const local = explicit && next === fingerprint;
  const previous = generation;
  fingerprint = next;
  generation = createHash('sha256').update(local ? next + randomUUID() : next).digest('hex');
  if (previous || explicit) for (const listener of listeners) listener(generation);
  return generation;
}

function refreshGeneration(explicit, retry = true) {
  const dir = userFontsDir(), config = userFontsConfigPath();
  const stat = path => lstatSync(path, { bigint: true, throwIfNoEntry: false });
  const folder = stat(dir), files = [];
  if (folder?.isDirectory()) {
    // A renamed/added file changes the directory, an in-place replacement
    // only changes the file. Ignore staging folders and unrelated files.
    const stamp = dir + ':' + identity(folder);
    if (stamp !== lastFolder) {
      if (!checkedDirectory(dir)) throw Error('Missing font directory');
      names = readdirSync(dir).filter(fontName).sort();
      lastFolder = stamp;
    }
    for (const name of names) {
      const info = stat(join(dir, name));
      if (info?.isFile() && info.size > 0n && info.size <= BigInt(maxBytes)) files.push([name, identity(info)]);
      if (files.length === maxFiles) break;
    }
    const lock = stat(lockPath(dir));
    if (lock && Date.now() - Number(lock.mtimeMs) <= 120000) {
      throw Error('Font collection is being updated; retry the request');
    }
    if (identity(folder) !== identity(stat(dir))) {
      if (retry) return refreshGeneration(explicit, false);
      throw Error('Font collection changed while reading; retry the request');
    }
  }
  return publishGeneration(JSON.stringify([dir, files, config, identity(stat(config)),
    process.env.EQUATIONLAB_USER_FONTS_ENABLED]), explicit);
}

export const syncFontGeneration = () => refreshGeneration(false);
export const invalidateFontGeneration = () => refreshGeneration(true);
function committedGeneration() {
  try { syncFontGeneration(); }
  catch {
    // A different writer may already have acquired the next lock. Retire
    // the old caches now and obtain the durable digest on the next read.
    publishGeneration(randomUUID(), true);
  }
}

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
    committedGeneration();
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
  syncFontGeneration();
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
  return committedStatus();
}

// A helper failure cannot roll back a published change or suppress reload
// notification. Keep the explicit status action strict and retryable.
async function committedStatus() {
  try { return await inspectUserFonts(); }
  catch (error) {
    return { enabled: isUserFontsEnabled(), dir: userFontsDir(), configPath: userFontsConfigPath(),
      statusError: error.code || 'font-inspection-failed' };
  }
}

function collectionFiles(dir) {
  const entries = [];
  for (const name of readdirSync(dir).filter(fontName).sort()) {
    const path = join(dir, name), info = lstatSync(path, { throwIfNoEntry: false });
    if (info?.isFile()) entries.push({ name, path, info });
  }
  return entries;
}
async function commitCollection(dir, commit) {
  const lock = lockPath(dir), deadline = performance.now() + 5000;
  while (true) {
    if (!checkedDirectory(dir)) throw Error('Missing font directory');
    try { mkdirSync(lock, { mode: 0o700 }); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const info = lstatSync(lock, { throwIfNoEntry: false });
      if (info && !info.isDirectory()) throw Error('Unsafe font lock');
      if (info && Date.now() - info.mtimeMs > 120000) {
        try { rmdirSync(lock); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        continue;
      }
      if (performance.now() > deadline) throw Error('Font collection is busy');
      await delay(10);
    }
  }
  // No font probing or file copying while locked. Recount after acquiring
  // the lock so two processes cannot both claim the last slot.
  try { commit(collectionFiles(dir)); }
  finally {
    rmdirSync(lock);
    committedGeneration();
  }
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
      if (input.includes('\0')) { skip(input, 'unsafe-path'); continue; }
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
    const validated = await probe(batch);
    await commitCollection(dir, files => {
      for (const { name, path, source, families } of validated) {
        if (!families.length) { skip(source, 'invalid-font'); continue; }
        if (files.length + imported.length >= maxFiles) { skip(source, 'file-limit'); continue; }
        try {
          linkSync(path, join(dir, name));
        } catch (error) { skip(source, error.code === 'EEXIST' ? 'already-exists' : error.code); continue; }
        // Finalize the inode's link count (and ctime) before publishing it.
        unlinkSync(path);
        imported.push(name);
      }
    });
  } finally { await rm(staging, { recursive: true, force: true }); }
  return { imported, skipped, status: await committedStatus() };
}

export async function clearUserFonts() {
  const dir = userFontsDir(), removed = [];
  // Finder can put more files here than the 64 a renderer is allowed to
  // load. Don't let clearing the first batch silently activate the next one.
  if (checkedDirectory(dir)) await commitCollection(dir, files => {
    for (const { name, path, info } of files) {
      // A damaged font cannot pass a CoreText probe. Still clear it, but
      // never descend into directories or remove aliases or unrelated data.
      if (!checkedDirectory(dir)) throw Error('Missing font directory');
      const current = lstatSync(path, { throwIfNoEntry: false });
      if (!current?.isFile() || current.dev !== info.dev || current.ino !== info.ino) continue;
      unlinkSync(path);
      removed.push(name);
    }
  });
  return { removed, status: await committedStatus() };
}

export async function notifyFontReload() {
  // Only the fixed native port serves Office controls. A test server on
  // an ephemeral port must never notify the user's live Office session.
  if (process.env.EQUATIONLAB_NATIVE_PORT && process.env.EQUATIONLAB_NATIVE_PORT !== '37952') return { synced: false, reason: 'disabled' };
  const controller = new AbortController();
  const { signal } = controller;
  let timer;
  try {
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ synced: false, reason: 'timeout' });
      }, 750);
    });
    const notify = async () => {
      const response = await fetch('http://127.0.0.1:37952/api/reload-fonts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        signal, redirect: 'error',
      });
      await response.body?.cancel();
      return { synced: response.status >= 200 && response.status < 300, status: response.status };
    };
    return await Promise.race([notify(), deadline]);
  } catch (error) {
    return { synced: false, reason: signal.aborted || error.name === 'TimeoutError' ? 'timeout' : 'unavailable' };
  } finally { clearTimeout(timer); }
}
