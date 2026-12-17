import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeNewOle } from '../src/new-formula.mjs';
import { exportNativeGraphic, normalizeGraphicFormat } from '../src/font-renderer.mjs';
import { renderVectorEps } from '../src/vector-eps.mjs';
import { desktopRequest } from '../src/desktop-rpc.mjs';
import { PassThrough } from 'node:stream';
import { execute } from '../src/headless-cli.mjs';
import { startMcpServer } from '../src/mcp-server.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const cliEntry = join(repoRoot, 'bin/equationlab');

test('normalizeGraphicFormat accepts all 6 formats and common extensions', () => {
  assert.equal(normalizeGraphicFormat('pdf'), 'pdf');
  assert.equal(normalizeGraphicFormat('SVG'), 'svg');
  assert.equal(normalizeGraphicFormat('eps'), 'eps');
  assert.equal(normalizeGraphicFormat('png'), 'png');
  assert.equal(normalizeGraphicFormat('tiff'), 'tiff');
  assert.equal(normalizeGraphicFormat('tif'), 'tiff');
  assert.equal(normalizeGraphicFormat('jpeg'), 'jpeg');
  assert.equal(normalizeGraphicFormat('JPG'), 'jpeg');
  assert.equal(normalizeGraphicFormat('webp'), null);
});

test('exportNativeGraphic produces valid PDF, SVG, EPS, PNG, TIFF and JPEG with DPI and background options', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'el-graphic-formats-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ole = makeNewOle('\\int_0^\\infty \\frac{e^{-x^2}}{\\sqrt{x^2+1}}\\,dx = \\frac{\\sqrt{\\pi}}{2}');

  const pdf = await exportNativeGraphic(ole, { format: 'pdf', background: 'white' });
  assert.equal(pdf.format, 'pdf');
  assert.equal(pdf.background, 'white');
  assert.equal(pdf.bytes.subarray(0, 5).toString('ascii'), '%PDF-');

  const svgTransparent = await exportNativeGraphic(ole, { format: 'svg', background: 'transparent' });
  const svgWhite = await exportNativeGraphic(ole, { format: 'svg', background: 'white' });
  assert.doesNotMatch(svgTransparent.svg, /fill="#ffffff"/i);
  assert.match(svgWhite.svg, /<rect[^>]+fill="#ffffff"\/>/);

  const eps = await exportNativeGraphic(ole, { format: 'eps', background: 'transparent' });
  const epsWhite = await exportNativeGraphic(ole, { format: 'eps', background: 'white' });
  assert.equal(eps.format, 'eps');
  assert.ok(eps.eps.startsWith('%!PS-Adobe-3.0 EPSF-3.0\n'));
  assert.match(eps.eps, /%%BoundingBox: 0 0 \d+ \d+/);
  assert.match(eps.eps, /%%HiResBoundingBox: 0 0 [\d.]+ [\d.]+/);
  assert.ok(eps.eps.trimEnd().endsWith('%%EOF'));
  assert.equal(eps.eps.match(/\bgsave\b/g)?.length, eps.eps.match(/\bgrestore\b/g)?.length);
  assert.match(epsWhite.eps, /1 1 1 setrgbcolor\n0 0 [\d.]+ [\d.]+ rectfill/);

  if (existsSync('/opt/homebrew/bin/gs')) {
    const epsPath = join(dir, 'formula.eps');
    const gsPng = join(dir, 'gs-rendered.png');
    await writeFile(epsPath, eps.bytes);
    execFileSync('/opt/homebrew/bin/gs', ['-q', '-dSAFER', '-dBATCH', '-dNOPAUSE', '-dEPSCrop', '-r300', '-sDEVICE=pngalpha', `-sOutputFile=${gsPng}`, epsPath]);
    const rendered = await readFile(gsPng);
    assert.equal(rendered.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.ok(rendered.length > 500);
  }

  const png = await exportNativeGraphic(ole, { format: 'png', dpi: 600, background: 'transparent' });
  assert.equal(png.format, 'png');
  assert.equal(png.dpi, 600);
  assert.equal(png.bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.pixelWidth, Math.ceil(png.width * (600 / 72)));
  assert.equal(png.pixelHeight, Math.ceil(png.height * (600 / 72)));

  const tiff = await exportNativeGraphic(ole, { format: 'tiff', dpi: 600, background: 'transparent' });
  assert.equal(tiff.format, 'tiff');
  assert.equal(tiff.dpi, 600);
  assert.ok(['49492a00', '4d4d002a'].includes(tiff.bytes.subarray(0, 4).toString('hex')));
  const tiffPath = join(dir, 'formula.tiff');
  await writeFile(tiffPath, tiff.bytes);
  if (process.platform === 'darwin' && existsSync('/usr/bin/sips')) {
    const info = execFileSync('/usr/bin/sips', ['-g', 'dpiWidth', '-g', 'dpiHeight', '-g', 'hasAlpha', tiffPath], { encoding: 'utf8' });
    assert.match(info, /dpiWidth:\s*600/);
    assert.match(info, /hasAlpha:\s*yes/);
  }

  const jpegHigh = await exportNativeGraphic(ole, { format: 'jpeg', dpi: 600, background: 'transparent', quality: 0.95 });
  const jpegLow = await exportNativeGraphic(ole, { format: 'jpeg', dpi: 600, background: 'transparent', quality: 0.5 });
  assert.equal(jpegHigh.format, 'jpeg');
  assert.equal(jpegHigh.background, 'white');
  assert.equal(jpegHigh.bytes[0], 0xff);
  assert.equal(jpegHigh.bytes[1], 0xd8);
  assert.equal(jpegHigh.bytes[2], 0xff);
  assert.ok(jpegHigh.bytes.length > jpegLow.bytes.length);
  const jpgPath = join(dir, 'formula.jpg');
  await writeFile(jpgPath, jpegHigh.bytes);
  if (process.platform === 'darwin' && existsSync('/usr/bin/sips')) {
    const info = execFileSync('/usr/bin/sips', ['-g', 'dpiWidth', '-g', 'hasAlpha', jpgPath], { encoding: 'utf8' });
    assert.match(info, /dpiWidth:\s*600/);
    assert.match(info, /hasAlpha:\s*no/);
  }

  const png1200 = await exportNativeGraphic(ole, { format: 'png', dpi: 1200 });
  assert.equal(png1200.dpi, 1200);
  assert.ok(png1200.pixelWidth > png.pixelWidth);

  await assert.rejects(exportNativeGraphic(ole, { format: 'png', dpi: 1201 }), /Invalid raster DPI/);
  await assert.rejects(exportNativeGraphic(ole, { format: 'jpeg', quality: 1.5 }), /Invalid JPEG quality/);
  await assert.rejects(exportNativeGraphic(ole, { format: 'svg', background: 'not-a-color' }), /Invalid graphic background/);
});

test('renderVectorEps handles quadratic curves, strokes and clips cleanly', () => {
  const eps = renderVectorEps({
    viewBox: [0, 0, 100, 50],
    width: 100,
    height: 50,
    vector: [{
      matrix: [1, 0, 0, 1, 0, 0],
      commands: [
        { op: 'M', values: [10, 10] },
        { op: 'Q', values: [50, 40, 90, 10] },
        { op: 'Z', values: [] },
      ],
      fill: '#112233',
      stroke: '#ff0000',
      strokeWidth: 2,
      lineCap: 'round',
      lineJoin: 'bevel',
      clips: [{ matrix: [1, 0, 0, 1, 0, 0], rect: [0, 0, 100, 50] }],
    }],
  }, { background: 'white' });
  assert.match(eps, /rectclip setmatrix/);
  assert.match(eps, /curveto/);
  assert.match(eps, /gsave fill grestore/);
  assert.match(eps, /1 setlinecap/);
  assert.match(eps, /2 setlinejoin/);
});

test('desktop-rpc supports all 6 formats and exportGraphicPreview with compact bounds', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'el-rpc-graphics-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const latex = 'x_i^2 + y_i^2';

  const classic = await desktopRequest({ action: 'exportGraphicPreview', payload: { latex, compactInline: false } });
  const compact = await desktopRequest({ action: 'exportGraphicPreview', payload: { latex, compactInline: true } });
  assert.ok(classic.width > 0 && classic.height > 0);
  assert.ok(Buffer.from(classic.png, 'base64').subarray(1, 4).toString('ascii') === 'PNG');
  assert.ok(compact.height < classic.height);

  for (const [format, ext] of [['pdf', 'pdf'], ['svg', 'svg'], ['eps', 'eps'], ['png', 'png'], ['tiff', 'tiff'], ['jpeg', 'jpg']]) {
    const out = join(dir, `eq.${ext}`);
    const result = await desktopRequest({
      action: 'exportGraphic',
      payload: { format, output: out, latex, dpi: 300, background: 'transparent', quality: 0.9, compactInline: true },
    });
    assert.equal(result.format, format);
    assert.ok(result.bytes > 100);
    const bytes = await readFile(out);
    assert.equal(bytes.length, result.bytes);
  }
});

test('headless CLI and MCP render_formula support EPS, TIFF, JPEG, DPI and background', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'el-cli-mcp-gfx-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  for (const [file, format] of [['a.eps', 'eps'], ['b.tiff', 'tiff'], ['c.jpg', 'jpeg']]) {
    const out = join(dir, file);
    const raw = execFileSync(cliEntry, ['render', '--latex', 'E=mc^2', '--dpi', '600', '--background', 'white', '--out', out], { encoding: 'utf8' });
    const result = JSON.parse(raw);
    assert.equal(result.ok, true);
    assert.equal(result.format, format);
    assert.equal(result.background, 'white');
    assert.ok((await readFile(out)).length === result.bytes);
  }

  const mtefPath = join(dir, 'eq.mtef');
  await execute('convert', { latex: '\\alpha+\\beta', to: 'mtef', out: mtefPath });
  const epsFromMtef = await execute('convert', { input: mtefPath, to: 'eps', out: join(dir, 'from-mtef.eps') });
  assert.equal(epsFromMtef.format, 'eps');

  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on('data', chunk => chunks.push(chunk));
  const server = startMcpServer({ input, output });
  input.write(JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
  }) + '\n');
  input.write(JSON.stringify({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: {
      name: 'equationlab_render_formula',
      arguments: { latex: 'x^2+1', format: 'tiff', dpi: 600, background: 'transparent', out: join(dir, 'mcp.tiff') },
    },
  }) + '\n');
  input.write(JSON.stringify({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'equationlab_render_formula', arguments: { latex: 'x', format: 'png', dpi: 2000 } },
  }) + '\n');
  input.end();
  await server;
  const replies = Buffer.concat(chunks).toString('utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(replies.length, 3);
  assert.ok(replies[0].result.capabilities.tools);
  assert.equal(replies[1].result.isError, false);
  const payload = JSON.parse(replies[1].result.content[0].text);
  assert.equal(payload.format, 'tiff');
  assert.equal(payload.dpi, 600);
  assert.equal(replies[2].error.code, -32602);
});
