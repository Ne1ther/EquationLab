import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile, spawnSync } from 'node:child_process';
import { access, cp, mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { JSON_BYTES } from '../src/bounded-input.mjs';
import { ocrProviders, readFormulaImage, recognizeFormulaImage } from '../src/formula-ocr.mjs';
import { inspectOle, oleLatex, wrapNative } from '../src/native.mjs';
import { makeNewOle } from '../src/new-formula.mjs';
import { localServer } from '../src/server.mjs';
import { desktopRequest } from '../src/desktop-rpc.mjs';
import { buildMathLiveEditor } from '../packaging/mathlive-editor.mjs';

const vision = 'openai-compatible';
const screenshot = format => sharp({ create: { width: 4, height: 2, channels: 3, background: 'white' } }).toFormat(format).toBuffer();
const png = await screenshot('png');
const dataURL = (image, type = 'png') => 'data:image/' + type + ';base64,' + image.toString('base64');
const image = dataURL(png);
const raw = ['```latex', String.raw`\[\textbf{x}+\frac{1}{2}\]`, '```'].join('\n');
const normalized = '\\mathbf{x}+\\frac{1}{2}';
const posix = { skip: process.platform === 'win32' };
const recognize = (config, request = {}) => recognizeFormulaImage({ image, ...request }, { config });

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'equationlab mock ocr-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return 'http://127.0.0.1:' + server.address().port;
}
async function mockVision(t, reply) {
  const calls = [];
  const url = await listen(t, createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ path: req.url, method: req.method, headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) });
    reply(res, calls.length);
  }));
  const options = { baseUrl: url + '/v1/', model: 'offline-vision', apiKey: randomUUID() };
  return { calls, options, config: { [vision]: options } };
}
const completion = content => JSON.stringify({ choices: [{ message: { content } }] });

test('unconfigured hosts give setup hints without probing or falling back', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network request'); });
  const entries = ocrProviders({}).providers;
  assert.deepEqual(entries.map(p => p.configured), [false, false]);
  assert.match(entries[0].hint, /OCR_COMMAND/);
  assert.match(entries[1].hint, /OCR_BASE_URL/);
  await assert.rejects(recognize({}), /OCR_COMMAND/);
  await assert.rejects(recognize({}, { provider: vision }), /OCR_MODEL/);
  const remote = { baseUrl: 'https://vision.invalid/v1', model: 'mock' };
  await assert.rejects(recognize({ [vision]: remote }, { provider: vision, allowRemote: true }), /ALLOW_REMOTE/);
  const config = { [vision]: { ...remote, allowRemote: true } };
  await assert.rejects(recognize(config), /OCR_COMMAND/);
  await assert.rejects(recognize(config, { provider: vision }), /上传/);
  for (const baseUrl of ['http://vision.invalid', 'https://a@vision.invalid', 'https://vision.invalid/?auth=x']) {
    await assert.rejects(recognize({ [vision]: { ...config[vision], baseUrl } }, { provider: vision, allowRemote: true }), /HTTPS/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('bounded files, buffers and data URLs reject oversize, spoofed or unsupported input before OCR', async t => {
  const path = join(await temp(t), 'large.png');
  await writeFile(path, png);
  await truncate(path, JSON_BYTES + 1);
  await assert.rejects(readFormulaImage(path), /16 MiB/);
  for (const value of [Buffer.alloc(JSON_BYTES + 1), 'data:image/png;base64,' + 'A'.repeat(JSON_BYTES)]) {
    await assert.rejects(recognize({}, { image: value }), /16 MiB/);
  }
  for (const value of [path, 'https://image.invalid', Buffer.from('%PDF'), dataURL(png, 'jpeg'), image + '!']) {
    await assert.rejects(recognize({}, { image: value }), /PNG|Base64/);
  }
});

test('vision sends one exact image per call and returns normalized LaTeX, diagnostics and real Native bytes', async t => {
  const { calls, options, config } = await mockVision(t, res => res.end(completion(raw)));
  assert.ok(!JSON.stringify(ocrProviders(config)).includes(options.apiKey));
  for (const type of ['png', 'jpeg', 'webp']) {
    const bytes = await screenshot(type);
    const result = await recognize(config, { image: type === 'jpeg' ? dataURL(bytes, type) : bytes, provider: vision, nativePreview: type === 'png' });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.rawLatex, raw);
    assert.equal(result.normalizedLatex, normalized);
    assert.equal(result.diagnostics.error, null);
    const call = calls.at(-1);
    assert.equal(call.path, '/v1/chat/completions');
    assert.equal(call.method, 'POST');
    assert.equal(call.headers.authorization, 'Bearer ' + options.apiKey);
    assert.equal(call.body.model, options.model);
    assert.equal(call.body.messages[0].content[1].image_url.url, dataURL(bytes, type));
    if (type === 'png') {
      const native = Buffer.from(result.nativePreview.nativeBase64, 'base64');
      assert.deepEqual(native, inspectOle(makeNewOle(normalized)).native);
      assert.equal(native.length, result.diagnostics.nativeBytes);
      assert.equal(oleLatex(wrapNative(native)), result.diagnostics.roundtripLatex);
      assert.match(result.nativePreview.svg, /<svg/);
    } else assert.equal(result.nativePreview, undefined);
  }
  assert.equal(calls.length, 3);
});

test('invalid LaTeX stays available for correction and has no successful preview', async t => {
  const expressions = ['$$\\frac{$$', '\\text{\\bm{x}'];
  const { config } = await mockVision(t, (res, n) => res.end(completion(expressions[n - 1])));
  for (const expression of expressions) {
    const result = await recognize(config, { provider: vision, nativePreview: true });
    assert.equal(result.rawLatex, expression);
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.error);
    assert.equal(result.nativePreview, undefined);
  }
});

test('vision does not follow redirects, echo secrets, retry, or wait on a stalled body', async t => {
  const { config, calls, options } = await mockVision(t, (res, n) => {
    if (n === 1) return res.writeHead(307, { Location: '/other' }).end();
    if (n === 2) return res.writeHead(401).end(options.apiKey);
    if (n === 3) return res.end('{');
    if (n === 4) return res.end(completion(''));
    if (n === 5) return res.end('x'.repeat(300000));
    res.write('{');
  });
  for (const expected of [/无法连接/, /401/, /JSON/, /LaTeX/, /过大/, /超时/]) {
    if (calls.length === 5) config.timeoutMs = 150;
    await assert.rejects(recognize(config, { provider: vision }), error =>
      expected.test(error.message) && !error.message.includes(options.apiKey));
  }
  assert.deepEqual(calls.map(c => c.path), Array(6).fill('/v1/chat/completions'));
});

async function mockCli(t, program) {
  const dir = await temp(t), command = join(dir, 'mock-ocr');
  await writeFile(command, '#!/usr/bin/env node\n' + program, { mode: 0o700 });
  return { dir, command, config: { 'local-cli': { command, args: ['--input', '{image}'] } } };
}

test('local CLI uses a private generated path, literal arguments and cleans up the image', posix, async t => {
  const { config, dir } = await mockCli(t, [
    "const fs = require('node:fs'), file = process.argv[3];",
    "if (process.argv[2] !== '--input' || process.argv.length !== 4 || process.env.EQUATIONLAB_OCR_API_KEY) process.exit(9);",
    "if ((fs.statSync(file).mode & 0o077) || fs.readFileSync(file).toString('base64') !== " + JSON.stringify(png.toString('base64')) + ") process.exit(8);",
    "fs.writeFileSync(__dirname + '/path',file);",
    'process.stdout.write(file + ": " + ' + JSON.stringify(raw) + ');',
  ].join('\n'));
  const result = await recognize(config);
  assert.equal(result.rawLatex, raw);
  assert.equal(result.normalizedLatex, normalized);
  assert.equal(result.ok, true);
  await assert.rejects(access(await readFile(join(dir, 'path'), 'utf8')), { code: 'ENOENT' });
});

test('untrusted config overrides and non-whitelisted argument templates are refused', async () => {
  for (const command of ['pix2tex; id', 'sh', '$(echo test)', '/bin/x|cat', '/bin/x\nid']) {
    await assert.rejects(recognize({ 'local-cli': { command } }), /命令/);
  }
  for (const args of ['not-json', [], ['{image}', '{image}'], ['--eval', '{image}'], ['{image};id'], ['--input', '{image}', '$(id)']]) {
    await assert.rejects(recognize({ 'local-cli': { command: 'pix2tex', args } }), /参数/);
  }
  for (const key of ['command', 'args', 'apiKey', 'baseUrl', 'config', 'path']) {
    await assert.rejects(recognize({}, { [key]: 'untrusted' }), /仅接受/);
  }
});

test('CLI errors, timeout and output overflow are bounded and do not leak stderr', posix, async t => {
  for (const [program, expected] of [
    ['setInterval(()=>{},1000)', /超时/],
    ['process.stdout.write("a".repeat(300000))', /过大/],
    ['console.error("private details"); process.exit(2)', /识别失败/],
  ]) {
    const { config } = await mockCli(t, program);
    config.timeoutMs = program.startsWith('setInterval') ? 200 : 5000;
    await assert.rejects(recognize(config), error => expected.test(error.message) && !error.message.includes('private'));
  }
  await assert.rejects(recognize({ 'local-cli': { command: join(await temp(t), 'missing') } }), /无法启动/);
});

test('loopback service and desktop worker use the same configured adapter and reject request overrides', async t => {
  const { options, calls } = await mockVision(t, res => res.end(completion('\\(x^2\\)')));
  const env = { BASE_URL: options.baseUrl, API_KEY: options.apiKey, MODEL: options.model, TIMEOUT_MS: '5000' };
  for (const [name, value] of Object.entries(env)) {
    const key = 'EQUATIONLAB_OCR_' + name, before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }
  const api = await listen(t, localServer({ port: 0 })) + '/api/ocr/';
  const providers = await fetch(api + 'providers');
  assert.equal(providers.status, 200);
  assert.equal(providers.headers.get('cache-control'), 'no-store');
  const list = await providers.json();
  assert.ok(!JSON.stringify(list).includes(options.apiKey));
  assert.deepEqual(list.providers, (await desktopRequest({ action: 'ocrProviders' })).providers);
  assert.equal(calls.length, 0);
  const payload = { image, provider: vision };
  const post = (body, headers) => fetch(api + 'recognize', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  assert.equal((await post(payload, { Origin: 'https://untrusted.invalid' })).status, 403);
  assert.equal((await post({ ...payload, command: 'other' })).status, 400);
  assert.equal(calls.length, 0);
  const response = await post(payload);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.normalizedLatex, 'x^2');
  assert.deepEqual(await desktopRequest({ action: 'ocrRecognize', payload }), result);
  assert.equal(calls.length, 2);
});

test('recognize CLI file and stdin plus MCP stdio round-trip through the mock executable', posix, async t => {
  const { dir, command } = await mockCli(t, "process.stdout.write('$$x+1$$')");
  const path = join(dir, 'shot; literal.png');
  await writeFile(path, png);
  const env = { ...process.env, EQUATIONLAB_OCR_COMMAND: command, EQUATIONLAB_OCR_ARGS: '["{image}"]', EQUATIONLAB_OCR_TIMEOUT_MS: '5000' };
  function run(args, input) {
    const child = spawnSync(process.execPath, ['bin/equationlab', ...args], { env, input, timeout: 15000, encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout.trim().split('\n').map(line => JSON.parse(line));
  }
  const [result] = run(['recognize', path, '--native-preview']);
  assert.ok(result.nativePreview.svg);
  assert.equal(result.normalizedLatex, 'x+1');
  assert.equal(run(['recognize', '--stdin'], image)[0].normalizedLatex, 'x+1');
  const name = 'equationlab_recognize_formula_image';
  const messages = [
    { method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ocr-test' } } },
    { method: 'tools/call', params: { name, arguments: { image, nativePreview: true } } },
    { method: 'tools/call', params: { name, arguments: { image, command } } },
  ];
  const [, success, blocked] = run(['mcp'], messages.map((msg, id) => JSON.stringify({ jsonrpc: '2.0', id, ...msg }) + '\n').join(''));
  assert.deepEqual(success.result.structuredContent, result);
  assert.equal(blocked.error.code, -32602);
});

// Run the actual editor and MathLive in the existing offscreen WebKit host.
// Only the IPC replies and clipboard/drop events are synthetic.
async function exercisePanel(png) {
  const panel = document.querySelector('#ocr-panel'), field = document.querySelector('#formula');
  const get = selector => panel.querySelector(selector);
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function waitFor(check, reason) {
    for (let n = 0; n < 150; n++) {
      if (check()) return;
      await pause(20);
    }
    throw Error(reason + ' ' + get('[role=status]').textContent);
  }
  await window.desktopTypographyReady;
  const file = new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'crop.png', { type: 'image/png' });
  const submit = () => window.imeRequests.filter(r => r.action === 'ocrRecognize');
  function send(type) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    if (type === 'drop') Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } });
    else Object.defineProperty(event, 'clipboardData', { value: { items: [{ kind: 'file', type: file.type, getAsFile: () => file }] } });
    document.activeElement.dispatchEvent(event);
    if (!event.defaultPrevented) throw Error(type + ' ignored');
  }
  document.getElementById('formula-ocr').click();
  await waitFor(() => panel.open && get('select').options.length === 2, 'no providers');
  if (!document.activeElement.isContentEditable) throw Error('missing paste target');
  send('paste');
  await waitFor(() => !get('.recognize').disabled, 'paste');
  if (submit().length) throw Error('automatic upload');
  get('select').value = 'openai-compatible';
  get('select').dispatchEvent(new Event('change'));
  if (!get('.recognize').disabled || get('.permission').hidden) throw Error('remote consent missing');
  send('drop');
  await waitFor(() => get('img').naturalWidth > 0, 'drop');
  get('select').value = 'local-cli';
  get('select').dispatchEvent(new Event('change'));
  get('.recognize').click();
  await waitFor(() => !get('.primary').disabled, 'recognition');
  const [request] = submit();
  if (submit().length !== 1 || request.payload.allowRemote || request.payload.image !== 'data:image/png;base64,' + png) throw Error('unexpected payload');
  get('.primary').click();
  await waitFor(() => !panel.open && field.value === 'x+1', 'editor did not update');
  fixture.ocrRecognize = { ok: false, rawLatex: '<unparsed>', normalizedLatex: null, diagnostics: { error: 'invalid' } };
  send('drop');
  await waitFor(() => panel.open && !get('.recognize').disabled, 'new screenshot');
  get('.recognize').click();
  await waitFor(() => !get('textarea').hidden, 'missing error output');
  if (!get('.primary').disabled || get('textarea').value !== '<unparsed>') throw Error('unsafe replacement');
  get('.close').click();
  await pause(120);
  return { latex: document.getElementById('latex').value, errors: window.errors };
}

test('desktop mounts without console errors, accepts paste and drop, and requires explicit recognition and replacement',
  { skip: process.platform !== 'darwin', timeout: 65000 }, async t => {
    const dir = await temp(t), root = fileURLToPath(new URL('..', import.meta.url));
    const run = promisify(execFile);
    await cp(join(root, 'desktop'), dir, { recursive: true });
    const vendor = join(dir, 'vendor'), mathliveDirectory = join(root, 'node_modules/mathlive');
    await mkdir(vendor, { recursive: true });
    await buildMathLiveEditor({ root, mathliveDirectory, output: join(vendor, 'mathlive.min.js') });
    await cp(join(mathliveDirectory, 'fonts'), join(vendor, 'fonts'), { recursive: true });
    const page = join(dir, 'index.html'), binary = join(dir, 'webkit'), output = join(dir, 'result.json');
    const before = '<script>window.imeRequests=[];window.errors=[];window.equationLabWorkbenchVersion=2;' +
      'console.error=(...args)=>errors.push(args.join(" "));window.addEventListener("error",e=>errors.push(e.message));' +
      'window.addEventListener("unhandledrejection",e=>errors.push(String(e.reason)));</script>';
    const replies = {
      'typography-default': await desktopRequest({ action: 'typography-default' }),
      draftStatus: { available: false }, userPresetsList: { style: [], layout: [] },
      ocrProviders: { maxRequestBytes: 5000000, providers: [
        { id: 'local-cli', configured: true, remote: false },
        { id: vision, configured: true, remote: true, origin: 'https://vision.invalid' },
      ] },
      ocrRecognize: { ok: true, normalizedLatex: 'x+1', diagnostics: { warnings: [] } },
    };
    const bridge = '<script>const fixture=' + JSON.stringify(replies) + ';const reply=window.nativeReply;' +
      'window.nativeReply=({id,result})=>{const action=imeRequests.find(r=>r.id===id)?.action;' +
      'result.data=fixture[action]??result.data;reply({id,result});};</script>';
    const check = '<script>window.ready=(' + exercisePanel.toString() + ')("' + png.toString('base64') + '")' +
      '.then(data=>window.result=data).catch(error=>window.result={failure:String(error),errors:window.errors});window.readout=()=>window.result;</script>';
    await writeFile(page, (await readFile(page, 'utf8'))
      .replace('<script src="vendor/mathlive.min.js">', before + '<script src="vendor/mathlive.min.js">')
      .replace('<script src="preferences.js">', bridge + '<script src="preferences.js">')
      .replace('</body>', check + '</body>'));
    await run('/usr/bin/swiftc', [join(root, 'tests/fixtures/ime-webkit.swift'), '-o', binary], { timeout: 25000 });
    await run(binary, [page, output], { timeout: 35000 });
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), { latex: 'x+1', errors: [] });
  });
