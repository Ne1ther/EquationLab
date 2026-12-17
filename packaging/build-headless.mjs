import {strict as assert} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {access, chmod, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {pruneDependencies} from './prune-dependencies.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const writeJson = (file, data) => writeFile(file, JSON.stringify(data, null, 2) + '\n', {flag: 'wx'});
const windows = process.platform === 'win32';
const {values} = parseArgs({options: {
  output: {type: 'string'}, portable: {type: 'boolean'}, help: {type: 'boolean', short: 'h'}
}});
if (values.help) {
  console.log('Usage: node packaging/build-headless.mjs [--output EMPTY_DIRECTORY] [--portable]\n' +
    'Requires Node 20+, npm and tar. macOS uses EquationFontMetrics when available.\n' +
    '--portable uses MathJax outlines and a bundled WebAssembly rasterizer on any platform.');
  process.exit(0);
}

// Only include the saved-document engine. No HTTP/desktop services, live host
// session workers, research fixtures, home-directory bindings or dev modules.
const engineFiles = [
  'cli-entry.mjs', 'cli.mjs', 'headless-cli.mjs', 'mcp-server.mjs', 'connection-diagnostics.mjs',
  'compound-storage.mjs', 'document-audit.mjs', 'document-geometry.mjs', 'document-numbering-plan.mjs',
  'document-typography.mjs', 'document.mjs', 'eqp.mjs', 'font-renderer.mjs', 'formula-diagnostics.mjs',
  'integral-templates.mjs', 'layout.mjs', 'legacy-glyphs.mjs', 'native-dimensions.mjs', 'native-layout.mjs',
  'native-spacing-tables.json', 'native-template-pieces.json', 'native-text-fonts.mjs', 'native.mjs',
  'new-formula.mjs', 'outline-clearance.mjs', 'ppt-document.mjs', 'preview-images.mjs', 'public-latex.mjs',
  'radical-contour.mjs', 'resources/ole-template.json', 'stix-fences.json', 'stix-integrals.json',
  'template-catalog.json', 'typography-native.mjs', 'vector-eps.mjs', 'vector-pdf.mjs', 'version.mjs', 'word-preview.mjs'
];

async function installHelper(stage) {
  if (values.portable || process.platform !== 'darwin') return false;
  const helper = 'EquationFontMetrics';
  const target = join(stage, 'bin', helper);
  for (const dir of ['bin', '.build/release', '.build/out/Products/Release', '.build/debug']) {
    const source = join(root, dir, helper);
    if (await access(source, constants.X_OK).then(() => true, () => false)) {
      await copyFile(source, target);
      return true;
    }
  }
  // Compile only the command-line CoreText tool, never the app target.
  try {
    execFileSync('/usr/bin/xcode-select', ['-p'], {stdio: 'ignore'});
    execFileSync('/usr/bin/swiftc', ['-O', '-swift-version', '5', join(root, 'font-metrics/main.swift'), '-o', target],
      {timeout: 120000, stdio: ['ignore', 'ignore', 'pipe']});
    return true;
  } catch (error) {
    await rm(target, {force: true});
    console.error('EquationFontMetrics unavailable. Using portable previews.', error.message);
    return false;
  }
}

async function installDependencies(stage, manifest, portable) {
  const lock = await readJson(join(root, 'package-lock.json'));
  assert.equal(lock.version, manifest.version, 'package-lock.json version differs from package.json');
  // Stage a production-only lock. The fallback has one extra locked dependency,
  // with no postinstall or platform-specific native package.
  delete manifest.scripts;
  delete manifest.devDependencies;
  for (const [key, pkg] of Object.entries(lock.packages)) if (pkg.dev) delete lock.packages[key];
  manifest.dependencies['crc-32'] = lock.packages['node_modules/crc-32'].version;
  if (portable) {
    const name = '@resvg/resvg-wasm';
    manifest.dependencies[name] = '2.6.2';
    lock.packages['node_modules/' + name] = {
      version: '2.6.2', license: 'MPL-2.0',
      resolved: 'https://registry.npmjs.org/@resvg/resvg-wasm/-/resvg-wasm-2.6.2.tgz',
      integrity: 'sha512-FqALmHI8D4o6lk/LRWDnhw95z5eO+eAa6ORjVg09YRR7BkcM6oPHU9uyC0gtQG5vpFLvgpeU4+zEAz2H8APHNw=='
    };
    await writeFile(join(stage, 'assets/licenses/resvg-wasm.txt'),
      '@resvg/resvg-wasm 2.6.2 © 2021-present yisibl, unmodified WebAssembly distribution.\n' +
      'MPL 2.0 https://www.mozilla.org/MPL/2.0/\nSource https://github.com/yisibl/resvg-js/tree/v2.6.2\n');
  }
  lock.packages[''] = {name: manifest.name, version: manifest.version, license: manifest.license,
    dependencies: manifest.dependencies, bin: manifest.bin};
  await writeJson(join(stage, 'package.json'), manifest);
  await writeJson(join(stage, 'package-lock.json'), lock);
  execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', '--no-bin-links'],
    {cwd: stage, shell: windows, stdio: ['ignore', 2, 2]});
  await pruneDependencies(join(stage, 'node_modules'));
}

async function installSources(stage, portable) {
  await mkdir(join(stage, 'src/resources'), {recursive: true});
  for (const file of engineFiles) {
    const source = join(root, 'src', file);
    const target = join(stage, 'src', file);
    if (portable && ['document.mjs', 'document-typography.mjs', 'headless-cli.mjs'].includes(file)) {
      const code = await readFile(source, 'utf8');
      assert.match(code, /['"]\.\/font-renderer\.mjs['"]/);
      await writeFile(target, code.replaceAll('./font-renderer.mjs', './portable-renderer.mjs'));
    } else if (file === 'preview-images.mjs') {
      // Early Node 20 builds lack zlib.crc32. Use CFB's existing CRC library.
      const code = await readFile(source, 'utf8');
      await writeFile(target, code.replace("import {crc32} from 'node:zlib';",
        "import CRC32 from 'crc-32';\nconst crc32 = bytes => CRC32.buf(bytes) >>> 0;"));
    } else {
      await copyFile(source, target);
    }
  }
  if (portable) await writeFile(join(stage, 'src/portable-renderer.mjs'), portableSource);
  for (const path of ['assets/fonts', 'assets/licenses', 'skills/equation-lab', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) {
    await cp(join(root, path), join(stage, path), {recursive: true, filter: file => !/[\\/]\.[^\\/]*$/.test(file)});
  }
  await copyFile(join(root, 'bin/equationlab'), join(stage, 'bin/equationlab'));
  // Early Node 20 ESM loaders reject extensionless main files. The launcher
  // uses dynamic import, so this package boundary works on every supported Node.
  await writeJson(join(stage, 'bin/package.json'), {type: 'commonjs'});
  for (const path of ['bin/equationlab', 'skills/equation-lab/scripts/run']) await chmod(join(stage, path), 0o755);
}

// Test the extracted archive, with no checkout working directory, user Skill,
// NODE_PATH, NODE_OPTIONS, or inherited path to an installed Equation Lab.
async function verify(dir, cwd, version) {
  const entry = join(dir, 'bin/equationlab');
  const env = {HOME: cwd, USERPROFILE: cwd, PATH: dirname(process.execPath)};
  if (windows) env.SystemRoot = process.env.SystemRoot;
  function run(args, input = '') {
    const [file, argv] = windows ? [process.execPath, [entry, ...args]] : [entry, args];
    return JSON.parse(execFileSync(file, argv, {cwd, env, input, timeout: 30000, encoding: 'utf8'}));
  }
  const doctor = run(['doctor']);
  assert.equal(doctor.ok, true);
  assert.equal(doctor.engineReady, true);
  assert.equal(doctor.version, version);
  const formula = 'x+1';
  const validated = run(['validate', '--latex', formula]);
  assert.ok(validated.ok && validated.widthPt > 0 && validated.heightPt > 0 && /^[a-f0-9]{64}$/.test(validated.nativeSha256));
  run(['create', '--latex', formula, '--out', 'sample.docx']);
  const inspected = run(['inspect', 'sample.docx']);
  assert.equal(inspected.equationCount, 1);
  assert.equal(inspected.equations[0].latex, formula);
  assert.equal(inspected.equations[0].nativeSha256, validated.nativeSha256);
  // Preview warnings must not turn every portable typography target into a skip.
  run(['format', 'sample.docx', '--preset', 'ieee', '--out', 'formatted.docx']);
  const formatted = run(['inspect', 'formatted.docx']);
  const nativeHash = formatted.equations[0].nativeSha256;
  assert.notEqual(nativeHash, validated.nativeSha256);
  run(['edit', 'formatted.docx', '--index', '0', '--sha', nativeHash, '--latex', 'x+2', '--out', 'edited.docx']);
  assert.equal(run(['inspect', 'edited.docx']).equations[0].latex, 'x+2');
  for (const [type, prefix] of [['png', '89504e470d0a1a0a'], ['pdf', '255044462d'], ['svg', '3c737667'], ['eps', '252150532d41646f6265']]) {
    const file = 'equation.' + type;
    run(['render', '--latex', formula, '--out', file]);
    assert.ok((await readFile(join(cwd, file))).toString('hex').startsWith(prefix), 'Bad ' + type + ' signature');
  }
  const request = {jsonrpc: '2.0', id: 1, method: 'initialize', params: {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'bundle-check', version}
  }};
  const reply = run(['mcp'], JSON.stringify(request) + '\n');
  assert.equal(reply.jsonrpc, '2.0');
  assert.equal(reply.id, 1);
  assert.equal(reply.result.protocolVersion, request.params.protocolVersion);
  assert.ok(reply.result.capabilities.tools);
  return ['doctor', 'validate', 'create', 'inspect', 'format', 'edit', 'render.svg', 'render.png', 'render.pdf', 'mcp.initialize'];
}

async function build() {
  if (Number(process.versions.node.split('.')[0]) < 20) throw Error('Node 20 or newer is required');
  const manifest = await readJson(join(root, 'package.json'));
  const {version} = manifest;
  const name = ['equation-lab-headless', version, process.platform, process.arch].join('-');
  const output = resolve(values.output ?? join(root, 'dist/headless'));
  await mkdir(output, {recursive: true});
  if ((await readdir(output)).length) throw Error('Choose an empty output directory: ' + output);
  const scratch = await mkdtemp(join(tmpdir(), 'equationlab-headless-'));
  try {
    const stage = join(scratch, name);
    await mkdir(join(stage, 'bin'), {recursive: true});
    const portable = !await installHelper(stage);
    await installSources(stage, portable);
    await installDependencies(stage, manifest, portable);
    const support = {
      version, node: '>=20 (external runtime)', platform: process.platform, arch: process.arch,
      renderer: portable ? 'mathjax-fallback' : 'EquationFontMetrics',
      preview: portable
        ? 'MathJax outlines, resvg WebAssembly PNG and monochrome vector PDF. Approximate typography and spacing. Glyphs requiring system fonts and some MathType extensions are unsupported.'
        : 'Requires compatible macOS and installed fonts. Build with --portable for other platforms.',
      scope: 'Saved DOCX copies and read-only PPTX inspection. No live Office integration or GUI. No Office round-trip guarantee.'
    };
    await writeJson(join(stage, 'platform-support.json'), support);
    const archive = name + '.tar.gz';
    execFileSync('tar', ['-czf', archive, name], {cwd: scratch, env: {...process.env, COPYFILE_DISABLE: '1'}});
    const check = join(scratch, 'verify');
    await mkdir(check);
    execFileSync('tar', ['-xzf', join(scratch, archive)], {cwd: check});
    const checks = await verify(join(check, name), check, version);
    const report = {...support, testedNode: process.version, checks, directory: name, archive,
      sha256: createHash('sha256').update(await readFile(join(scratch, archive))).digest('hex')};
    await cp(stage, join(output, name), {recursive: true, errorOnExist: true, force: false});
    await copyFile(join(scratch, archive), join(output, archive), constants.COPYFILE_EXCL);
    await writeJson(join(output, 'headless-report.json'), report);
    console.log(JSON.stringify({...report, output}, null, 2));
  } finally {
    await rm(scratch, {recursive: true, force: true});
  }
}

// This small adapter exists only in portable packages. The native renderer is
// kept byte-for-byte intact. Its baseline helper is pure and starts no process.
const portableSource = String.raw`import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {mathjax} from 'mathjax-full/js/mathjax.js';
import {TeX} from 'mathjax-full/js/input/tex.js';
import {SVG} from 'mathjax-full/js/output/svg.js';
import {liteAdaptor} from 'mathjax-full/js/adaptors/liteAdaptor.js';
import {RegisterHTMLHandler} from 'mathjax-full/js/handlers/html.js';
import {AllPackages} from 'mathjax-full/js/input/tex/AllPackages.js';
import {initWasm, Resvg} from '@resvg/resvg-wasm';
import {inspectOle, nativePreviewLatex} from './native.mjs';
import {publicEquationLatex} from './public-latex.mjs';
import {nativeDimension32} from './native-dimensions.mjs';
import {readTypography} from './typography-native.mjs';
import {parseVectorSvg, vectorInkBounds, vectorPdfRequest} from './vector-pdf.mjs';
import {renderVectorEps} from './vector-eps.mjs';
export {alignWordPreviewBaseline, GRAPHIC_FORMATS, normalizeGraphicFormat, normalizeGraphicBackground, applySvgBackground} from './font-renderer.mjs';

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const packages = AllPackages.filter(p => !['noerrors', 'noundefined', 'html', 'require', 'autoload'].includes(p));
const math = mathjax.document('', {InputJax: new TeX({packages}), OutputJax: new SVG({fontCache: 'none'})});
let wasm;
export async function rasterizeNativeSvg(svg, width, height, {scale = 8, maxWidth, maxHeight} = {}) {
  if (!(scale > 0 && scale <= 8)) throw Error('Invalid raster scale');
  scale = Math.min(scale, (maxWidth ?? Infinity) / width, (maxHeight ?? Infinity) / height);
  if (Math.ceil(width * scale) * Math.ceil(height * scale) > 32000000) scale = Math.sqrt(31000000 / (width * height));
  const w = Math.ceil(width * scale), h = Math.ceil(height * scale);
  if (!(w > 0 && h > 0 && w * h <= 32000000)) throw Error('Invalid raster dimensions');
  await (wasm ??= initWasm(readFile(createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm'))));
  const source = svg.replace(/width="[^"]+"/, 'width="' + w + '"').replace(/height="[^"]+"/, 'height="' + h + '"');
  const renderer = new Resvg(source, {font: {loadSystemFonts: false}});
  let image;
  try {
    image = renderer.render();
    if (image.width !== w || image.height !== h) throw Error('Incorrect portable raster dimensions');
    return Buffer.from(image.asPng());
  } finally {
    image?.free();
    renderer.free();
  }
}

export async function renderNative(ole, {raster = true, compactInline = false, ...options} = {}) {
  const record = inspectOle(ole);
  const raw = nativePreviewLatex(record.parsed);
  if (raw.includes('\\mtmissing')) throw Error('Unmapped MathType glyph. Preserve the original file.');
  const latex = publicEquationLatex(raw);
  const fullSize = nativeDimension32(readTypography(ole, record).sizes[0]) / 32;
  if (fullSize < 2 || fullSize > 127 || latex.length > 20000) throw Error('Unsupported size or formula length');
  const wrapper = adaptor.outerHTML(math.convert(latex, {display: false}));
  if (/data-mjx-error|<text\b/.test(wrapper)) {
    throw Error('Missing portable MathJax outline or unsupported formula. Try the macOS renderer.');
  }
  let svg = wrapper.slice(wrapper.indexOf('<svg'), wrapper.indexOf('</svg>') + 6);
  const parsed = parseVectorSvg(svg);
  const [x, y, w, h] = parsed.viewBox;
  const [l, t, r, b] = vectorInkBounds(parsed) ?? [x, y, x + w, y + h];
  const unit = fullSize / 1000, padX = compactInline ? 1 : 2, padY = compactInline ? 0.5 : 2;
  const left = (compactInline ? l : Math.min(l, x)) * unit - padX;
  const right = (compactInline ? r : Math.max(r, x + w)) * unit + padX;
  const ascent = Math.max(0, -(compactInline ? t : Math.min(t, y)) * unit) + padY;
  const depth = Math.max(0, (compactInline ? b : Math.max(b, y + h)) * unit) + padY;
  const width = Math.max(2, right - left), height = Math.max(2, ascent + depth);
  if (!(width <= 10000 && height <= 10000 && width * height * 16 <= 32000000)) throw Error('Formula preview too large');
  const box = [left, -ascent, width, height].map(n => n / unit).join(' ');
  svg = svg.replace(/viewBox="[^"]+"/, 'viewBox="' + box + '"')
    .replace(/width="[^"]+"/, 'width="' + width + 'pt"').replace(/height="[^"]+"/, 'height="' + height + 'pt"')
    .replace(/style="vertical-align:[^"]+"/, 'style="vertical-align: -' + depth + 'pt"');
  const png = raster ? await rasterizeNativeSvg(svg, width, height, options) : undefined;
  return {svg, png, width, height, depth, fullSize, faces: [], sizeSource: 'native', warnings: [],
    previewNotice: 'Portable MathJax preview approximates native fonts, spacing and local formatting.'};
}

// MathJax emits monochrome closed outlines. Translate the same bounded paths
// to a one-page vector PDF. Reject unsupported paint instead of losing strokes.
export async function nativePdf(ole, options = {}) {
  const {svg, width, height} = await renderNative(ole, {...options, raster: false});
  const {vector, viewBox: [x, y, w, h]} = vectorPdfRequest(svg, width, height);
  const nums = values => values.map(n => n.toFixed(6)).join(' ');
  let stream = nums([width/w, 0, 0, -height/h, -x*width/w, height+y*height/h]) + ' cm\n';
  for (const {matrix, commands, fill, stroke, strokeWidth, clips} of vector) {
    if (fill !== '#000000' || (stroke !== 'none' && strokeWidth > 0) || clips.length) {
      throw Error('Unsupported portable PDF paint. Export SVG or PNG instead.');
    }
    stream += 'q ' + nums(matrix) + ' cm\n';
    let px = 0, py = 0;
    for (const {op, values} of commands) {
      if (op === 'Z') { stream += 'h\n'; continue; }
      const [a, b, c, d] = values;
      if (op === 'Q') {
        stream += nums([(px+2*a)/3, (py+2*b)/3, (c+2*a)/3, (d+2*b)/3, c, d]) + ' c\n';
      } else stream += nums(values) + ' ' + op.toLowerCase() + '\n';
      [px, py] = values.slice(-2);
    }
    stream += 'f Q\n';
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /Resources << >> /Contents 4 0 R /MediaBox [0 0 ' + nums([width, height]) + '] >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream'
  ];
  // All tokens are ASCII, so string lengths equal byte offsets.
  let file = '%PDF-1.4\n', index = 'xref\n0 5\n0000000000 65535 f \n';
  for (const [id, object] of objects.entries()) {
    index += String(file.length).padStart(10, '0') + ' 00000 n \n';
    file += (id + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  file += index + 'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + file.length + '\n%%EOF\n';
  return {pdf: Buffer.from(file).toString('base64'), width: Math.round(width*2540/72), height: Math.round(height*2540/72)};
}

export async function exportNativeGraphic(ole, {format = 'svg', dpi = 300, background, quality = 0.95, compactInline = false} = {}) {
  const {normalizeGraphicFormat, normalizeGraphicBackground, applySvgBackground} = await import('./font-renderer.mjs');
  const normalizedFormat = normalizeGraphicFormat(format);
  if (!normalizedFormat) throw Error('未知图像格式');
  const effectiveBackground = normalizeGraphicBackground(background, normalizedFormat);
  if (normalizedFormat === 'tiff' || normalizedFormat === 'jpeg') {
    throw Error(normalizedFormat.toUpperCase() + ' export requires the macOS EquationFontMetrics renderer. Use svg, eps, pdf or png in portable mode.');
  }
  const rendered = await renderNative(ole, {raster: false, compactInline});
  const {width, height, depth, warnings, previewNotice} = rendered;
  if (normalizedFormat === 'svg') {
    const svg = applySvgBackground(rendered.svg, effectiveBackground);
    return {format: 'svg', bytes: Buffer.from(svg, 'utf8'), svg, width, height, depth, warnings, previewNotice, background: effectiveBackground};
  }
  if (normalizedFormat === 'eps') {
    const req = vectorPdfRequest(rendered.svg, width, height);
    const eps = renderVectorEps(req, {background: effectiveBackground});
    return {format: 'eps', bytes: Buffer.from(eps, 'ascii'), eps, width, height, depth, warnings, previewNotice, background: effectiveBackground};
  }
  if (normalizedFormat === 'pdf') {
    const pdf = Buffer.from((await nativePdf(ole, {compactInline})).pdf, 'base64');
    return {format: 'pdf', bytes: pdf, width, height, depth, warnings, previewNotice, background: effectiveBackground};
  }
  if (!Number.isInteger(dpi) || dpi < 1 || dpi > 576) throw Error('Use an integer DPI between 1 and 576 in portable mode');
  const svg = applySvgBackground(rendered.svg, effectiveBackground);
  const scale = dpi / 72;
  const png = await rasterizeNativeSvg(svg, width, height, {scale});
  return {format: 'png', bytes: png, width, height, depth, warnings, previewNotice, pixelWidth: Math.ceil(width * scale), pixelHeight: Math.ceil(height * scale), dpi, background: effectiveBackground};
}
`;

await build();
