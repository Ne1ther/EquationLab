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
  'bounded-input.mjs', 'cli-entry.mjs', 'cli.mjs', 'headless-cli.mjs', 'mcp-server.mjs', 'connection-diagnostics.mjs', 'formula-ocr.mjs',
  'compound-storage.mjs', 'document-audit.mjs', 'document-geometry.mjs', 'document-numbering-plan.mjs',
  'document-relations.mjs', 'document-render.mjs', 'document-render-worker.mjs', 'document-typography.mjs', 'document.mjs', 'eqp.mjs', 'font-renderer.mjs', 'formula-diagnostics.mjs',
  'integral-templates.mjs', 'latex-normalize.mjs', 'layout.mjs', 'legacy-glyphs.mjs', 'native-dimensions.mjs', 'native-layout.mjs',
  'native-spacing-tables.json', 'native-template-pieces.json', 'native-text-fonts.mjs', 'native.mjs',
  'new-formula.mjs', 'omml-convert.mjs', 'outline-clearance.mjs', 'ppt-document.mjs', 'preview-images.mjs', 'public-latex.mjs',
  'radical-contour.mjs', 'render-context.mjs', 'render-scheduler.mjs', 'render-transaction.mjs', 'resources/ole-template.json', 'stix-fences.json', 'stix-integrals.json',
  'template-catalog.json', 'tex-docx-migrate.mjs', 'typography-native.mjs', 'user-fonts.mjs', 'user-presets.mjs', 'vector-eps.mjs', 'vector-pdf.mjs', 'version.mjs', 'word-preview.mjs'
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
    if (portable && ['document.mjs', 'document-typography.mjs', 'headless-cli.mjs', 'omml-convert.mjs', 'typography-native.mjs'].includes(file)) {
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
  if (portable) await copyFile(join(root, 'packaging/portable-renderer.mjs'), join(stage, 'src/portable-renderer.mjs'));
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
async function verify(dir, cwd, version, portable) {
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
  const created = run(['create', '--latex', formula, '--out', 'sample.docx']);
  const inspected = run(['inspect', 'sample.docx']);
  assert.equal(inspected.equationCount, 1);
  assert.equal(inspected.equations[0].latex, formula);
  assert.equal(inspected.equations[0].nativeSha256, validated.nativeSha256);
  // Preview warnings must not turn every portable typography target into a skip.
  const format = run(['format', 'sample.docx', '--preset', 'ieee', '--out', 'formatted.docx']);
  const formatted = run(['inspect', 'formatted.docx']);
  const nativeHash = formatted.equations[0].nativeSha256;
  assert.notEqual(nativeHash, validated.nativeSha256);
  const edited = run(['edit', 'formatted.docx', '--index', '0', '--sha', nativeHash, '--latex', 'x+2', '--out', 'edited.docx']);
  assert.equal(run(['inspect', 'edited.docx']).equations[0].latex, 'x+2');
  const checks = ['doctor', 'validate', 'create', 'inspect', 'format', 'edit'];
  // Exercise preset resolution in the extracted bundle across fresh processes.
  // Portable builds cannot consult a Mac's CoreText catalogue.
  env.EQUATIONLAB_USER_PRESETS_PATH = join(cwd, 'user-presets.json');
  const family = portable ? 'Arial' : 'Georgia';
  await writeJson(env.EQUATIONLAB_USER_PRESETS_PATH, {
    schema: 'equationlab.user-presets.v1', layout: [],
    style: [{ name: 'Bundle style', typography: { styles: { 3: { font: family, style: 1 } } } }]
  });
  assert.deepEqual(run(['format', '--list-presets']).customStyles, ['Bundle style']);
  run(['format', 'sample.docx', '--preset', 'Bundle style', '--out', 'custom.docx']);
  const custom = run(['inspect', 'custom.docx', '--index', '0']).equation.typography.styles[2];
  assert.equal(custom.font, family);
  assert.equal(custom.style, 1);
  checks.push('format.customStyle');
  if (portable) {
    const plan = run(['format', 'sample.docx', '--preset', 'ieee', '--dry-run']);
    const {previewNotice} = validated;
    assert.match(previewNotice, /Portable MathJax/);
    for (const result of [created, format, plan]) {
      assert.deepEqual(result.previewNotices, [{index:0, previewNotice}]);
    }
    assert.equal(edited.results[0].previewNotice, previewNotice);
    assert.equal(plan.targets[0].previewNotice, previewNotice);
    assert.equal(plan.targets[0].status, 'ready');
    checks.push('previewNotices');
  }
  for (const [type, prefix] of [['png', '89504e470d0a1a0a'], ['pdf', '255044462d'], ['svg', '3c737667'], ['eps', '252150532d41646f6265']]) {
    const file = 'equation.' + type;
    const result = run(['render', '--latex', formula, '--out', file]);
    const bytes = await readFile(join(cwd, file));
    assert.ok(bytes.toString('hex', 0, prefix.length/2) === prefix, 'Bad ' + type + ' signature');
    if (type === 'png') {
      assert.equal(result.pixelWidth, bytes.readUInt32BE(16));
      assert.equal(result.pixelHeight, bytes.readUInt32BE(20));
      assert.equal(result.dpi, 300);
    }
    checks.push('render.' + type);
  }
  const styled = '\\mtfont{Helvetica}{1}{\\sin x}+\\mtslot{10}{\\operatorname{rank}y}+\\mtslot{2}{\\sin x}' +
    '+\\mathsf{\\text{abc}}+\\mathtt{\\text{abc}}';
  const styledValidation = run(['validate', '--latex', styled]);
  assert.equal(styledValidation.roundtripLatex, styled);
  checks.push('validate.localStyles');
  const painted = '\\textcolor{#ff0000}{\\boxed{\\cancel{x}}}';
  const paint = run(['render', '--latex', painted, '--background', '#00ff00', '--out', 'paint.pdf']);
  assert.equal(paint.background, '#00ff00');
  if (portable) {
    const pdf = await readFile(join(cwd, 'paint.pdf'), 'ascii');
    assert.match(pdf, /0\.000000 1\.000000 0\.000000 rg\n0 0 [\d.]+ [\d.]+ re f/);
    assert.match(pdf, /1\.000000 0\.000000 0\.000000 rg/);
    assert.equal(pdf.match(/1\.000000 0\.000000 0\.000000 RG/g)?.length, 2);
    assert.doesNotMatch(pdf, /\/Subtype\s*\/Image/);
  }
  checks.push('render.pdf.colorBoxCancelBackground');
  if (portable) {
    // Exceed 32 MP at the requested scale and compare the report to IHDR.
    const large = '\\frac{' + 'x'.repeat(34) + '}{x}';
    const png = run(['render', '--latex', large, '--size', '96', '--dpi', '1200', '--out', 'large.png']);
    const bytes = await readFile(join(cwd, 'large.png'));
    assert.equal(png.pixelWidth, bytes.readUInt32BE(16));
    assert.equal(png.pixelHeight, bytes.readUInt32BE(20));
    assert.ok(png.pixelWidth * png.pixelHeight <= 32000000);
    assert.ok(png.dpi > 0 && png.dpi < 1200);
    assert.equal(png.scale, Math.sqrt(31000000 / (png.widthPt * png.heightPt)));
    assert.equal(png.dpi, Math.round(72 * png.scale));
    checks.push('render.png.downsample');
  }
  const request = {jsonrpc: '2.0', id: 1, method: 'initialize', params: {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'bundle-check', version}
  }};
  const reply = run(['mcp'], JSON.stringify(request) + '\n');
  assert.equal(reply.jsonrpc, '2.0');
  assert.equal(reply.id, 1);
  assert.equal(reply.result.protocolVersion, request.params.protocolVersion);
  assert.ok(reply.result.capabilities.tools);
  return [...checks, 'mcp.initialize'];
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
        ? 'MathJax outlines, resvg WebAssembly PNG and RGB vector PDF. Approximate typography and spacing. Glyphs requiring system fonts and some MathType extensions are unsupported.'
        : 'Requires compatible macOS and installed fonts. Build with --portable for other platforms.',
      scope: 'Saved DOCX copies and read-only PPTX inspection. No live Office integration or GUI. No Office round-trip guarantee.'
    };
    await writeJson(join(stage, 'platform-support.json'), support);
    const archive = name + '.tar.gz';
    execFileSync('tar', ['-czf', archive, name], {cwd: scratch, env: {...process.env, COPYFILE_DISABLE: '1'}});
    const check = join(scratch, 'verify');
    await mkdir(check);
    execFileSync('tar', ['-xzf', join(scratch, archive)], {cwd: check});
    const checks = await verify(join(check, name), check, version, portable);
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

await build();
