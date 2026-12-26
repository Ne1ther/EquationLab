import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { link, open, realpath, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSON_BYTES, readBoundedFile } from './bounded-input.mjs';
import { withFontGeneration, checkFontGeneration } from './render-transaction.mjs';
import { withBatchRender } from './render-context.mjs';
import { isMainModule } from './cli-entry.mjs';
import { collectConnectionDiagnostics } from './connection-diagnostics.mjs';
import { arrangeDocx, assertDocxCopyWritable, createDocx, editDocxBatch, hash, inspectDocx, NS } from './document.mjs';
import { auditDocx, getReferenceTargets, readDocxInput, readOfficeFile } from './document-audit.mjs';
import { preflightNumbering, applyNumbering } from './document-numbering-plan.mjs';
import { preflightTypography, applyTypography } from './document-typography.mjs';
import * as renderer from './font-renderer.mjs';
import { previewNumberFormat } from './layout.mjs';
import { inspectOle, oleLatex, wrapNative } from './native.mjs';
import { makeNewOle, MATHTYPE_FACTORY_TYPOGRAPHY } from './new-formula.mjs';
import { inspectPptx, MAX_PPTX_BYTES } from './ppt-document.mjs';
import { userFontManager } from './native-text-fonts.mjs';
import { TYPOGRAPHY_SPACES, TYPOGRAPHY_EXTRA_SIZES, TYPOGRAPHY_FONTS, prepareTypographyFonts } from './typography-native.mjs';
import { scenePresets as presets, scenePresetID, userStylePreset, listUserPresets } from './user-presets.mjs';

export const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version;
const modes = ['inline', 'display', 'numbered-right', 'numbered-left'];
const { renderNative, exportNativeGraphic, normalizeGraphicFormat } = renderer;
const portable = existsSync(new URL('./portable-renderer.mjs', import.meta.url));

function usageError(message) { throw Object.assign(Error(message), { exitCode: 2 }); }
function conflict(message) { throw Object.assign(Error(message), { exitCode: 3 }); }

function keys(record, allowed, label) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) usageError('Invalid ' + label);
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) usageError('Unknown ' + label + ' field: ' + key);
  }
}

function checkBoolean(value, key) {
  if (value !== undefined && typeof value !== 'boolean') usageError('Invalid ' + key + ' flag');
}

async function typography({ preset, size, font }) {
  const base = presets[scenePresetID(preset)];
  let patch = {};
  if (base?.fullFactory) {
    patch = structuredClone(MATHTYPE_FACTORY_TYPOGRAPHY);
  } else if (base) {
    size ??= base.size;
    font ??= base.font;
  } else if (preset !== undefined) {
    if (typeof preset !== 'string') usageError('Supply a preset name');
    patch = await userStylePreset(preset);
    if (!patch) usageError('Unknown style preset. Run equationlab format --list-presets.');
  }
  if (size === undefined && font === undefined && preset === undefined) return undefined;
  if (size !== undefined && (!Number.isFinite(size) || size < 4 || size > 96)) usageError('Use a size of 4–96 pt');
  if (font !== undefined && (typeof font !== 'string' || !font.trim())) usageError('Supply a font family');
  // Text, Function, Variable, Vector-Matrix and Number. Keep the Greek, Symbol,
  // user and MT Extra encodings, and all inherited italic / bold settings.
  if (size !== undefined) {
    if (patch.sizes) patch.sizes[0] = { unit: 'pt', value: size };
    else patch.fullSize = size;
  }
  if (font) {
    patch.styles ??= {};
    for (const id of [1, 2, 3, 7, 8]) patch.styles[id] = { ...patch.styles[id], font };
  }
  await prepareTypographyFonts(patch);
  return patch;
}

async function fontSummary() {
  const manager = !portable && await userFontManager();
  if (!manager) return null;
  const { enabled, active, dir, fileCount, detectedGroups } = await manager.inspectUserFonts();
  return { enabled, active, dir, fileCount, detectedGroups };
}

async function fonts({ action = 'status', paths = [] }) {
  const manager = !portable && await userFontManager();
  if (!manager) usageError('This build does not include local font management for macOS');
  if (action === 'import') {
    if (!paths.length || paths.some(path => !path.trim())) usageError('Use fonts import FILE_OR_DIRECTORY ...');
  } else if (paths.length || !['status', 'enable', 'disable', 'clear'].includes(action)) {
    usageError('Use fonts status, import, enable, disable or clear');
  }
  if (action === 'status') return { ok: true, ...await manager.inspectUserFonts() };
  let result;
  if (action === 'import') result = await manager.importUserFontFiles(paths.map(path => resolve(path)));
  else if (action === 'clear') result = await manager.clearUserFonts();
  else result = await manager.setUserFontsEnabled(action === 'enable');
  const sync = await manager.notifyFontReload();
  return { ok: true, ...result, ...(sync.reason !== 'disabled' && { sync }) };
}

async function doctor() {
  const [{ service }, probe, userFonts] = await Promise.all([
    collectConnectionDiagnostics({}, { timeoutMs: 250 }), validate('x', {}), fontSummary(),
  ]);
  return {
    ok: probe.ok, version, runtime: process.execPath, nodeVersion: process.version,
    platform: process.platform, arch: process.arch, engineReady: probe.ok, headless: true,
    cliPath: resolve(process.env.EQUATIONLAB_CLI_PATH || process.argv[1] || fileURLToPath(new URL('../bin/equationlab', import.meta.url))),
    skillInstalled: existsSync(resolve(homedir(), '.agents/skills/equation-lab/scripts/run')),
    renderer: portable ? 'mathjax-fallback' : 'EquationFontMetrics', userFonts,
    wordLiveBridge: { connected: service.state === 'available' && service.workspaceConnected === true, state: service.state, version: service.version },
    ...(!probe.ok && { error: probe.error }),
  };
}

function formulaInfo(ole, rendered, nativePreview = false) {
  const { native } = inspectOle(ole);
  return {
    roundtripLatex: oleLatex(ole), nativeSha256: hash(native), nativeBytes: native.length,
    ...(nativePreview && { preview: { nativeBase64: native.toString('base64'), svg: rendered.svg } }),
    widthPt: rendered.width, heightPt: rendered.height, baselinePt: rendered.height - rendered.depth,
    warnings: rendered.previewNotice ? [...rendered.warnings, rendered.previewNotice] : rendered.warnings,
    ...(rendered.previewNotice && { previewNotice: rendered.previewNotice }),
  };
}

async function validate(latex, options) {
  const patch = await typography(options);
  try {
    if (typeof latex !== 'string' || !latex.trim()) throw Error('Supply nonempty LaTeX');
    const ole = makeNewOle(latex, patch);
    const rendered = await renderNative(ole, { raster: false, compactInline: options.compactInline });
    return { ok: true, latex, ...formulaInfo(ole, rendered, options.nativePreview), error: null };
  } catch (error) {
    return { ok: false, latex, roundtripLatex: null, nativeSha256: null, nativeBytes: 0,
      widthPt: null, heightPt: null, baselinePt: null, warnings: [], error: error.message };
  }
}

async function render(ole, { out, format, compactInline = false, dpi = 300, background, quality = 0.95 }) {
  const rawExtension = out && extname(out).slice(1).toLowerCase();
  const extensionFormat = rawExtension ? normalizeGraphicFormat(rawExtension) : null;
  const requestedFormat = format !== undefined ? normalizeGraphicFormat(format) : (extensionFormat ?? 'svg');
  if (!requestedFormat || (out && extensionFormat !== requestedFormat)) {
    usageError('Choose a matching .pdf, .svg, .eps, .png, .tiff or .jpeg output');
  }
  if (!Number.isInteger(dpi) || dpi < 1 || dpi > 1200) usageError('Use an integer DPI between 1 and 1200');
  if (!Number.isFinite(quality) || quality < 0.1 || quality > 1) usageError('Use a JPEG quality between 0.1 and 1.0');
  if (background !== undefined && background !== 'transparent' && background !== 'white' && !/^#[0-9a-fA-F]{6}$/.test(background)) {
    usageError('Use --background transparent, white or #RRGGBB');
  }
  const exported = await exportNativeGraphic(ole, { format: requestedFormat, dpi, background, quality, compactInline });
  const bytes = exported.bytes;
  const result = {
    ok: true,
    format: exported.format,
    ...formulaInfo(ole, exported),
    bytes: bytes.length,
    background: exported.background,
    ...(exported.pixelWidth !== undefined ? { pixelWidth: exported.pixelWidth, pixelHeight: exported.pixelHeight, dpi: exported.dpi,
      ...(exported.scale !== undefined && { scale: exported.scale }) } : {}),
  };
  if (!out) {
    return {
      ...result,
      ...(exported.format === 'svg' ? { svg: exported.svg } : exported.format === 'eps' ? { eps: exported.eps } : { base64: bytes.toString('base64') }),
    };
  }
  await saveCopy(out, bytes);
  return { ...result, output: out, outputSha256: hash(bytes) };
}

async function convert(options) {
  const { input, latex, to, out } = options;
  if (latex !== undefined) {
    if (!latex.trim() || input || !out || !['ole', 'mtef'].includes(to)) usageError('Use --latex TEXT --to mtef|ole --out FILE');
    const ole = makeNewOle(latex, await typography(options));
    const { native, data } = inspectOle(ole);
    const bytes = to === 'ole' ? ole : data;
    await saveCopy(out, bytes);
    return { ok: true, output: out, format: to, nativeSha256: hash(native), bytes: bytes.length, outputSha256: hash(bytes) };
  }
  const targetFormat = to === 'latex' ? 'latex' : normalizeGraphicFormat(to);
  if (!input || !targetFormat) usageError('Use INPUT.bin --to latex|pdf|svg|eps|png|tiff|jpeg [--out FILE]');
  const bytes = await readBoundedFile(input, 128 * 1024 * 1024, 'Native input exceeds 128 MiB');
  // Accept CFB/OLE, a full Equation Native stream, or the raw MTEF v5 payload.
  let ole = bytes;
  if (bytes[0] === 5) {
    const { header } = inspectOle(makeNewOle('x'));
    header.writeUInt32LE(bytes.length, 8);
    ole = wrapNative(Buffer.concat([header, bytes]));
  } else if (bytes[0] === 28) ole = wrapNative(bytes);
  if (targetFormat !== 'latex') return render(ole, { ...options, format: targetFormat });
  const text = oleLatex(ole);
  if (out) await saveCopy(out, Buffer.from(text));
  return { ok: true, format: 'latex', latex: text, nativeSha256: hash(inspectOle(ole).native), ...(out && { output: out }) };
}

async function publishCopy(tmpPath, path, bytes) {
  checkFontGeneration();
  try {
    await link(tmpPath, path);
  } catch (error) {
    if (!['EXDEV', 'EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
    // Filesystems without hard links still support exclusive creation. A
    // concurrent destination wins. Only clean up our own failed creation.
    checkFontGeneration();
    const target = await open(path, 'wx');
    try {
      try {
        await target.writeFile(bytes);
        await target.sync();
        checkFontGeneration();
      } finally {
        await target.close();
      }
    } catch (cause) {
      await unlink(path).catch(() => {});
      throw cause;
    }
  }
}

async function saveCopy(path, bytes) {
  const tmpPath = join(dirname(path), '.equationlab-tmp-' + process.pid + '-' + randomBytes(8).toString('hex'));
  const file = await open(tmpPath, 'wx');
  try {
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    await publishCopy(tmpPath, path, bytes);
  } finally {
    await unlink(tmpPath);
  }
}

async function assertDistinctOutputPath(input, output) {
  if (typeof output !== 'string' || !output.trim() || extname(output).toLowerCase() !== '.docx') {
    usageError('Use a .docx output path');
  }
  if (!input) return;
  const inputReal = await realpath(input);
  const resolvedOut = resolve(output);
  const outputReal = await realpath(resolvedOut).catch(() => resolvedOut);
  if (inputReal === outputReal) {
    conflict('Output must be a new copy, not the original document');
  }
}

function row(object) {
  const parseError = object.parseError ?? null;
  const previewError = parseError ? null : (object.previewError ?? null);
  const typographyError = parseError ? null : (object.typographyError ?? null);
  return {
    index: object.index,
    part: object.part,
    mainDocument: object.mainDocument,
    latex: object.latex ?? null,
    nativeSha256: object.nativeSha256,
    layout: object.layout,
    parseError,
    previewError,
    typographyError,
    error: parseError ?? previewError ?? typographyError ?? null,
  };
}

function pptxRow(object) {
  return {
    index: object.index,
    slideNumber: object.slideIndex,
    slideOrdinal: object.slideOrdinal,
    shapeId: object.shapeId,
    shapeName: object.shapeName,
    part: object.part,
    progId: object.progId,
    latex: object.latex || null,
    ...(object.publicLatex && object.publicLatex !== object.latex ? { publicLatex: object.publicLatex } : {}),
    nativeSha256: object.nativeSha256 ?? null,
    readOnly: Boolean(object.readOnly),
    error: object.error ?? null,
  };
}

function assertPlainTarget(object) {
  if (!object?.mainDocument || object.parseError || !object.nativeSha256) {
    throw Error('Select a readable equation in the main document body');
  }
  const container = object.element.parentNode;
  const run = container.parentNode;
  if (!object.shape || !object.image || container.namespaceURI !== NS.w
    || container.localName !== 'object' || run.namespaceURI !== NS.w || run.localName !== 'r'
    || container.getElementsByTagNameNS(NS.o, 'OLEObject').length !== 1
    || container.getElementsByTagNameNS(NS.v, 'shape').length !== 1
    || Array.from(run.childNodes).some(node => node.nodeType === 1 && node !== container
      && !(node.namespaceURI === NS.w && node.localName === 'rPr'))) {
    throw Error('This equation wrapper or shared text run requires a Word host operation');
  }
  for (let node = container; node; node = node.parentNode) {
    if (node.namespaceURI === NS.w && ['ins', 'del', 'moveFrom', 'moveTo', 'sdt'].includes(node.localName)) {
      throw Error('Tracked or content-controlled equations require a Word host operation');
    }
  }
}

function compareReadback(before, after) {
  if (before.length !== after.length || before.some((object, index) => {
    const updated = after[index];
    return object.part !== updated.part
      || (object.layout.bookmarkName && object.layout.bookmarkName !== updated.layout.bookmarkName)
      || object.nativeSha256 !== updated.nativeSha256;
  })) throw Error('Readback changed the equation order, an existing bookmark, or a Native stream');
}

function referenceIdentity(report) {
  return report.references.map(ref => [ref.location.part, ref.type, ref.bookmark, ref.state, ref.locked]);
}

function formatSkippedTargets(plan) {
  return plan.targets
    .filter(target => target.status === 'skipped')
    .map(target => ({
      index: target.index,
      part: target.part,
      reason: target.reason,
      ...(target.reasonMessages ? { reasonMessages: target.reasonMessages } : {}),
    }));
}

function assertAllowedSkipped(skipped, allowSkipped) {
  if (!skipped.length || allowSkipped) return;
  const details = skipped.slice(0, 5).map(item => `#${item.index}: ${item.reason ?? 'skipped'}`).join('; ');
  const suffix = skipped.length > 5 ? `; +${skipped.length - 5} more` : '';
  conflict(`Skipped ${skipped.length} target(s) (${details}${suffix}). No output was written; set "allowSkipped": true to proceed with ready targets.`);
}

async function inspect({ input, summary, index, slide, query, errorsOnly, offset, limit }, pptx) {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) usageError('Invalid --limit');
  if (!pptx && slide !== undefined) usageError('--slide requires a PPTX file');
  const paged = offset !== undefined || limit !== undefined || errorsOnly;
  if (summary && paged) usageError('--summary cannot be combined with --offset, --limit, or --errors-only');
  if (index !== undefined && (paged || summary || slide !== undefined || query !== undefined)) {
    usageError('--index cannot be combined with summary or filters');
  }
  const bytes = pptx ? await readOfficeFile(input, MAX_PPTX_BYTES, 'PowerPoint file exceeds size limit') : await readDocxInput(input);
  const doc = await (pptx ? inspectPptx(bytes) : inspectDocx(bytes));
  const meta = { sourceSha256: hash(bytes), ...(pptx ? { slideCount: doc.slideCount } : { ommlCount: doc.ommlCount }) };
  if (index !== undefined) {
    const item = doc.objects[index];
    if (!item) usageError('Equation index not found');
    const equation = pptx ? {
      ...pptxRow(item), publicLatex: item.publicLatex || null, numberText: item.numberText ?? null,
      application: item.application ?? null, ...(item.formulaIssue && { formulaIssue: item.formulaIssue }),
    } : { ...row(item), characters: item.characters, ruler: item.ruler, typography: item.typography ?? null };
    return { ...meta, equation };
  }
  if (!pptx) meta.numberFormat = doc.numberFormat;
  meta.equationCount = doc.objects.length;
  const rows = doc.objects.map(pptx ? pptxRow : row);
  if (slide !== undefined) meta.slide = slide;
  if (query !== undefined) meta.query = query;
  const needle = query?.toLowerCase();
  const filtered = rows.filter(item => (slide === undefined || item.slideNumber === slide)
    && (!errorsOnly || item.error !== null)
    && (!needle || [item.latex, item.publicLatex, item.shapeName, item.layout?.numberText, item.layout?.bookmarkName]
      .some(value => value?.toLowerCase().includes(needle))));
  if (summary) {
    if (slide !== undefined || needle) meta.matchedCount = filtered.length;
    const groups = {};
    for (const item of filtered) {
      const key = pptx ? item.slideNumber : item.part;
      groups[key] = (groups[key] ?? 0) + 1;
    }
    const count = key => filtered.filter(item => item[key] !== null).length;
    const errorCount = count('error');
    return pptx ? { ...meta, errorCount, slides: groups } : {
      ...meta, errorCount, parts: groups, parseErrorCount: count('parseError'),
      previewErrorCount: count('previewError'), typographyErrorCount: count('typographyError'),
    };
  }
  if (!paged && slide === undefined && query === undefined) return { ...meta, equations: rows };
  const start = offset ?? 0;
  const equations = filtered.slice(start, limit === undefined ? undefined : start + limit);
  return { ...meta, totalCount: filtered.length, returnedCount: equations.length, offset: start,
    ...(limit !== undefined && { limit }), ...(errorsOnly && { errorsOnly }), equations };
}

async function create(options) {
  keys(options, ['out', 'formulas', 'equations', 'mode', 'preset', 'size', 'font', 'compactInline', 'references', 'numberingFamily'], 'document spec');
  const { out, mode, references = [], numberingFamily = 'mathtype', compactInline = true } = options;
  await assertDistinctOutputPath(null, out);
  checkBoolean(compactInline, 'compactInline');
  if (options.formulas && options.equations) usageError('Choose either formulas or equations');
  const items = options.formulas ?? options.equations;
  if (!Array.isArray(items) || !items.length || items.length > 500) usageError('Supply 1–500 equations');
  const defaults = await typography(options);
  const equations = items.map(value => {
    const item = typeof value === 'string' ? { latex: value } : value;
    keys(item, ['latex', 'mode', 'label', 'layout', 'typography', 'ruler', 'compactInline'], 'new equation');
    checkBoolean(item.compactInline, 'compactInline');
    if (typeof item.latex !== 'string' || !item.latex.trim()) usageError('Supply equation LaTeX');
    if (item.label !== undefined && typeof item.label !== 'string') usageError('Invalid equation label');
    if (item.layout !== undefined) keys(item.layout, ['mode', 'numberFormat', 'chapter', 'section', 'equation', 'resetEquation'], 'layout');
    const layout = { mode: item.mode ?? mode ?? 'inline', ...item.layout };
    if (!modes.includes(layout.mode)) usageError('Choose a supported layout mode');
    return { ...item, layout, typography: item.typography ?? defaults };
  });
  if (!Array.isArray(references)) usageError('Invalid reference list');
  for (const ref of references) {
    keys(ref, ['target', 'prefix'], 'cross-reference');
    if (!Number.isSafeInteger(ref.target) || !equations[ref.target]
      || (ref.prefix !== undefined && typeof ref.prefix !== 'string')) usageError('Invalid cross-reference');
  }
  const previewNotices = [];
  const bytes = await createDocx(equations, { fragment: true, numberingFamily, references, compactInline,
    onPreviewNotice: (previewNotice, index) => previewNotices.push({ index, previewNotice }) });
  const { objects } = await inspectDocx(bytes);
  if (objects.length !== items.length || objects.some(item => !item.nativeSha256 || item.previewError || item.parseError)) {
    conflict('Generated equations did not round-trip in the native parser');
  }
  if (references.length) {
    const audit = await auditDocx(bytes);
    if (audit.references.length !== references.length || audit.references.some((ref, i) =>
      ref.state !== 'resolved' || ref.bookmark !== objects[references[i].target].layout.bookmarkName)) {
      conflict('Generated cross-references did not resolve to their requested equations');
    }
  }
  await saveCopy(out, bytes);
  return { output: out, outputSha256: hash(bytes), equations: objects.map(row),
    ...(previewNotices.length && { previewNotices }) };
}

async function arrange(bytes, { indices, layout }) {
  const source = await inspectDocx(bytes);
  await assertDocxCopyWritable(source.zip, source.mainPart);
  if (!Array.isArray(indices) || !indices.length || new Set(indices).size !== indices.length
    || indices.some(i => !Number.isSafeInteger(i) || !source.objects[i])) usageError('Supply distinct zero-based equation indices');
  keys(layout, ['mode', 'numberFormat'], 'arrangement layout');
  if (!modes.includes(layout.mode)) usageError('Supply a supported equation layout mode');
  for (const index of indices) assertPlainTarget(source.objects[index]);
  let references;
  const buffer = await arrangeDocx(bytes, { indices, layout, defaultNumberingFamily: 'mathtype',
    onReferences: counts => { references = counts; } });
  if (JSON.stringify(referenceIdentity(await auditDocx(bytes))) !== JSON.stringify(referenceIdentity(await auditDocx(buffer)))) {
    conflict('Readback changed an existing reference or its resolution');
  }
  const result = await inspectDocx(buffer);
  compareReadback(source.objects, result.objects);
  return { buffer, report: { references, equations: indices.map(index => row(result.objects[index])) } };
}

async function edit(bytes, { edits, compactInline, font }) {
  if (!Array.isArray(edits) || !edits.length) usageError('Supply at least one edit');
  const defaults = await typography({ font });
  const seen = new Set();
  const changes = edits.map(item => {
    keys(item, ['index', 'nativeSha256', 'expectedNativeSha256', 'latex', 'replacements', 'typography', 'ruler', 'compactInline'], 'edit');
    const { index, nativeSha256, expectedNativeSha256 = nativeSha256, ...patch } = item;
    if (!Number.isSafeInteger(index) || index < 0 || seen.has(index)) usageError('Use distinct zero-based equation indices');
    seen.add(index);
    if (!expectedNativeSha256 || (nativeSha256 !== undefined && nativeSha256 !== expectedNativeSha256)) {
      usageError('Supply the nativeSha256 from inspect for every edit');
    }
    if (defaults && patch.typography === undefined) patch.typography = defaults;
    return { index, expectedNativeSha256, ...patch };
  });
  const result = await editDocxBatch(bytes, changes, { compactInline });
  return { buffer: result.bytes, report: { results: result.results } };
}

async function transaction(bytes, command, opts) {
  const { allowSkipped, dryRun, chapter, section, format, size, font, ...options } = opts;
  checkBoolean(allowSkipped, 'allowSkipped');
  if (command === 'convert-omml') {
    checkBoolean(dryRun, 'dryRun');
    if (!['omml-to-native', 'native-to-omml'].includes(options.direction)) usageError('Choose --direction omml-to-native or native-to-omml');
    const { convertOmml } = await import('./omml-convert.mjs');
    const result = await convertOmml(bytes, { direction: options.direction, dryRun, allowSkipped: allowSkipped ?? false, checkpoint: options.checkpoint });
    if (options.planSha256 !== undefined && result.report.planSha256 !== options.planSha256) conflict('Conversion changed. Run preflight again.');
    if (!dryRun && !result.buffer) {
      const { summary } = result.report;
      throw Object.assign(Error(`Skipped ${summary.skipped} target(s). No output was written. Review the report before using --allow-skipped.`),
        { exitCode: 3, report: result.report });
    }
    return result;
  }
  const numbering = command === 'number';
  if (numbering) {
    options.scope ??= 'all';
    options.numberFormat ??= format ?? '(#C1.#E1)';
    try { previewNumberFormat(options.numberFormat, { chapter, section }); }
    catch (error) { usageError(error.message); }
  } else if (typeof options.preset === 'string' || size !== undefined || font !== undefined) {
    if (options.typography !== undefined) usageError('Choose a typography patch or preset, size and font options');
    options.typography = await typography(opts);
    delete options.preset;
  } else if (!options.compactInline && options.typography === undefined && options.preset === undefined) {
    usageError('Choose a preset, size, font or --compact-inline');
  }
  const hasCounters = chapter !== undefined || section !== undefined;
  const plan = numbering ? await preflightNumbering(bytes, options, { reuseDocument: !dryRun || hasCounters })
    : await preflightTypography(bytes, options, { reuseDocument: !dryRun });
  const skipped = formatSkippedTargets(plan);
  const planSha256 = hasCounters ? hash(JSON.stringify([plan.planSha256, chapter, section])) : plan.planSha256;
  const report = { planSha256, summary: plan.summary, skipped };
  const notices = plan.targets.filter(target => target.previewNotice).map(({ index, previewNotice }) => ({ index, previewNotice }));
  if (notices.length) report.previewNotices = notices;
  if (!dryRun) assertAllowedSkipped(skipped, allowSkipped);
  if (dryRun && !hasCounters) return { report: { ...report, dryRun, targets: plan.targets } };
  const result = numbering ? await applyNumbering(bytes, plan, { chapter, section }) : await applyTypography(bytes, plan);
  const { buffer, targets = plan.targets, summary = plan.summary } = result;
  const { documentDefaultChanged, requiresWordFieldUpdate, references, presetChanged } = result.report;
  return { buffer, report: {
    ...report, summary, changed: !bytes.equals(buffer),
    ...(dryRun && { dryRun, targets }),
    ...(numbering ? { documentDefaultChanged, requiresWordFieldUpdate, references }
      : { presetChanged }),
  } };
}

async function changeDocument(command, { input, out, sourceSha256, ...opts }) {
  if (!opts.dryRun || out) await assertDistinctOutputPath(input, out);
  const bytes = await readDocxInput(input);
  const digest = hash(bytes);
  if (sourceSha256 !== undefined && sourceSha256 !== digest) conflict('Source changed. Inspect again and rebuild the request.');
  const { buffer, report } = command === 'edit' ? await edit(bytes, opts)
    : command === 'arrange-copy' ? await arrange(bytes, opts)
    : await transaction(bytes, command, opts);
  if (opts.dryRun) return { sourceSha256: digest, ...report };
  await saveCopy(out, buffer);
  return { output: out, sourceSha256: digest, outputSha256: hash(buffer), ...report };
}

async function migrateDocument(command, { input, out, dryRun = false }) {
  const importing = command === 'migrate-tex';
  checkBoolean(dryRun, 'dryRun');
  const sourcePath = importing ? input : out;
  const extension = typeof sourcePath === 'string' && extname(sourcePath).toLowerCase();
  if (!['.tex', '.md', '.markdown'].includes(extension)) usageError('Use a .tex, .md or .markdown source path');
  const format = extension === '.tex' ? 'tex' : 'markdown';
  if (importing) {
    if (!dryRun || out !== undefined) await assertDistinctOutputPath(input, out);
  } else if (dryRun || typeof input !== 'string' || extname(input).toLowerCase() !== '.docx') {
    usageError('Use export-tex INPUT.docx --out NEW.tex|NEW.md');
  }
  const { migrateTex, exportTex } = await import('./tex-docx-migrate.mjs');
  const bytes = importing ? await readBoundedFile(input, JSON_BYTES, 'Source exceeds 16 MiB') : await readDocxInput(input);
  const { source, buffer, ...report } = importing
    ? await migrateTex(new TextDecoder('utf-8', { fatal: true }).decode(bytes), { format, dryRun })
    : await exportTex(bytes, { format });
  report.sourceSha256 = hash(bytes);
  if (dryRun) return report;
  const result = buffer ?? Buffer.from(source);
  await saveCopy(out, result);
  return { ...report, output: out, outputSha256: hash(result) };
}

// Shared in-process API. Transport-specific parsing and output stay outside it.
export async function execute(command, options = {}) {
  if (!['validate', 'create', 'edit', 'render', 'convert', 'convert-omml', 'format', 'arrange-copy', 'migrate-tex'].includes(command)) return runCommand(command, options);
  return withFontGeneration(renderer.syncFontGeneration, async () => {
    const result = await runCommand(command, options);
    if (!result.output) checkFontGeneration();
    return result;
  });
}

async function runCommand(command, options) {
  try {
    switch (command) {
      case 'doctor': return await doctor();
      case 'fonts': return await fonts(options);
      case 'presets': {
        const builtins = await Promise.all(Object.entries(presets).map(async ([id, item]) =>
          ({ id, ...item, typography: await typography({ preset: id }) })));
        const { style } = await listUserPresets();
        return { presets: builtins, customStyles: style.map(item => item.name) };
      }
      case 'catalog': return { spaces: TYPOGRAPHY_SPACES, extraSizes: TYPOGRAPHY_EXTRA_SIZES, candidateFonts: TYPOGRAPHY_FONTS };
      case 'recognize': return await (await import('./formula-ocr.mjs')).recognizeFormulaImage(options);
      case 'validate': {
        if (!Array.isArray(options.latex)) return await validate(options.latex, options);
        const rows = [];
        for (const item of options.latex) rows.push(await validate(item, options));
        return rows;
      }
      case 'render': return await render(makeNewOle(options.latex, await typography(options)), options);
      case 'convert': return await convert(options);
      case 'inspect-pptx':
      case 'inspect': return await inspect(options, command === 'inspect-pptx' || extname(options.input).toLowerCase() === '.pptx');
      case 'audit': return await auditDocx(options.input);
      case 'references': return getReferenceTargets(await auditDocx(options.input), { query: options.query });
      case 'create': return await withBatchRender(() => create(options));
      case 'migrate-tex':
      case 'export-tex': return await withBatchRender(() => migrateDocument(command, options));
      case 'edit':
      case 'convert-omml':
      case 'format':
      case 'number':
      case 'arrange-copy': return await withBatchRender(() => changeDocument(command, options));
      default: usageError('Unknown command. Run equationlab --help.');
    }
  } catch (error) {
    if (error.code === 'NUMBERING_CONTEXT') conflict(error.message);
    if (error.code === 'EEXIST') conflict('Output already exists. Choose a new copy path.');
    if (/^native-/.test(error.code)) conflict(error.message);
    if (error.exitCode || error.code || /字体工具|helper|runtime/i.test(error.message)) throw error;
    // The document and native parsers throw ordinary Errors for invalid data.
    conflict(error.message);
  }
}

const help = [
  'Equation Lab ' + version + ' — editable MathType formulas, saved documents and stdio MCP',
  'Usage: equationlab [--no-user-fonts] COMMAND [arguments]',
  '  doctor | presets | catalog | --help | --version | mcp',
  '  fonts [status] | fonts import FILE_OR_DIRECTORY ... | fonts enable | fonts disable | fonts clear',
  '  --no-user-fonts ignores imported fonts for this command only. The saved setting is unchanged.',
  '  validate --latex TEX | --stdin                   (plain text or JSON array)',
  '  recognize (IMAGE | --stdin) [--provider local-cli|openai-compatible] [--native-preview] [--allow-remote]',
  '    PNG/JPEG/WebP file or a data URL on stdin. Set EQUATIONLAB_OCR_COMMAND or EQUATIONLAB_OCR_BASE_URL and EQUATIONLAB_OCR_MODEL.',
  '  render --latex TEX (--out FILE | --stdout [--format pdf|svg|eps|png|tiff|jpeg]) [--size PT] [--dpi 300] [--background transparent|white] [--quality 0.95]',
  '  convert --latex TEX --to mtef|ole --out FILE [--preset ID] [--size PT]',
  '  convert INPUT.bin --to latex|pdf|svg|eps|png|tiff|jpeg [--out FILE]',
  '  convert-omml INPUT.docx --direction omml-to-native|native-to-omml (--dry-run | --out NEW.docx)',
  '    [--source-sha256 HASH] [--allow-skipped] [--json]   (per-equation JSON report)',
  '  inspect FILE.docx|FILE.pptx [--summary | --index N | --query TEXT] [--slide N]',
  '    [--offset N] [--limit N] [--errors-only]       (also inspect-pptx FILE.pptx)',
  '  create --out NEW.docx (--stdin | --latex TEX) [--mode ' + modes.join('|') + '] [--preset NAME] [--size PT] [--font NAME]',
  '  edit INPUT.docx --out NEW.docx (--stdin | --index N --sha NATIVE_SHA256 [--latex TEX]) [--font NAME]',
  '    edit/edit-batch: include sourceSha256 in a batch object or use --source-sha256 HASH with an array',
  '  format --list-presets                          (built-ins and custom style names)',
  '  format INPUT.docx [--out NEW.docx] [--preset NAME] [--size PT] [--font NAME] [--compact-inline]',
  '  number INPUT.docx [--out NEW.docx] [--format "(#C1.#E1)"] [--chapter N] [--section N]',
  '    format/number: --dry-run (no output required), --allow-skipped, --source-sha256 HASH',
  '  audit INPUT.docx | references INPUT.docx [QUERY]',
  '  migrate-tex INPUT.tex|INPUT.md (--dry-run | --out NEW.docx)',
  '  export-tex INPUT.docx --out NEW.tex|NEW.md',
  '  create SPEC.json NEW.docx | create NEW.docx SPEC.json',
  '  edit-batch | typography | numbering | arrange-copy   INPUT.docx SPEC.json NEW.docx',
  'Presets: ' + Object.keys(presets).join(', ') + '. Use --preset ID and --[no-]compact-inline with create/render.',
  'Indices are zero-based. Output must be new. Exit 0 success, 1 runtime, 2 usage, 3 validation/conflict.',
].join('\n');

const inspection = 'summary index query slide offset limit errors-only';
const display = 'preset size compact-inline no-compact-inline';
const transactions = 'out source-sha256 allow-skipped dry-run';
const accepted = {
  doctor: '', fonts: '', mcp: '', presets: '', catalog: '', audit: '', references: 'query',
  validate: 'latex stdin ' + display,
  recognize: 'stdin provider native-preview allow-remote',
  render: 'latex out stdout format dpi background quality ' + display,
  'convert-omml': transactions + ' direction json',
  convert: 'latex out to dpi background quality ' + display,
  inspect: inspection, 'inspect-pptx': inspection,
  'migrate-tex': 'out dry-run', 'export-tex': 'out',
  create: 'latex out stdin mode font ' + display,
  edit: 'out stdin index sha latex font source-sha256 compact-inline no-compact-inline',
  format: transactions + ' preset size font compact-inline list-presets',
  number: transactions + ' format chapter section',
  'edit-batch': 'source-sha256', typography: '', numbering: '', 'arrange-copy': '',
};
const switches = new Set(['json', 'stdin', 'stdout', 'summary', 'errors-only', 'compact-inline', 'no-compact-inline', 'allow-skipped', 'dry-run', 'list-presets', 'no-user-fonts', 'native-preview', 'allow-remote']);
const integers = new Set(['slide', 'chapter', 'section', 'index', 'offset', 'limit', 'dpi']);

function parseFlags(command, args) {
  if (!Object.hasOwn(accepted, command)) usageError('Unknown command. Run equationlab --help.');
  const allowed = [...accepted[command].split(' '), 'no-user-fonts'];
  const flags = {}, paths = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === '--') { paths.push(...args.slice(i + 1)); break; }
    if (!token.startsWith('--')) { paths.push(token); continue; }
    const [, name, inline] = /^--([^=]+)(?:=([\s\S]*))?$/.exec(token) ?? [];
    if (!allowed.includes(name)) usageError('Unsupported ' + command + ' argument: ' + token);
    const key = name.replace(/^no-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (Object.hasOwn(flags, key)) usageError('Duplicate or conflicting flag: ' + token);
    if (switches.has(name)) {
      if (inline !== undefined) usageError('Unexpected value for ' + token);
      flags[key] = !name.startsWith('no-');
      continue;
    }
    const raw = inline ?? args[++i];
    if (raw === undefined || (inline === undefined && raw.startsWith('--')) || !raw.trim()) usageError('Missing value for --' + name);
    if (integers.has(name)) {
      const min = ['index', 'offset'].includes(name) ? 0 : 1;
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < min) usageError('Invalid --' + name);
      flags[key] = Number(raw);
    } else flags[key] = (name === 'size' || name === 'quality') ? Number(raw) : raw;
  }
  return { flags, paths };
}

function json(raw) {
  try { return JSON.parse(raw); }
  catch (error) { usageError('Invalid JSON: ' + error.message); }
}

function validationInput(raw) {
  // Groups and intervals like [{x},y] and [1,2] are LaTeX. Recognize a
  // batch only if the complete input is JSON containing formula entries.
  if (!['"', '[', '{'].includes(raw[0])) return raw;
  let data;
  try { data = JSON.parse(raw); }
  catch { return raw; }
  const value = data?.latex ?? data;
  if (!Array.isArray(value)) return typeof value === 'string' ? value : raw;
  if (!value.length) usageError('Supply a nonempty JSON array');
  if (!value.some(item => typeof item === 'string' || item?.latex !== undefined)) return raw;
  return value.map(item => item?.latex ?? item);
}

async function jsonFile(path) {
  try {
    return json((await readBoundedFile(path, JSON_BYTES, 'JSON input exceeds 16 MiB')).toString('utf8'));
  } catch (error) {
    if (error.message === 'JSON input exceeds 16 MiB') usageError(error.message);
    throw error;
  }
}

async function stdin() {
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > JSON_BYTES) usageError('stdin exceeds 16 MiB');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) usageError('Empty stdin');
  return raw;
}

const legacy = { typography: 'format', numbering: 'number', 'edit-batch': 'edit', 'arrange-copy': 'arrange-copy' };
const specFields = {
  edit: ['sourceSha256', 'edits', 'compactInline'],
  format: ['sourceSha256', 'indices', 'typography', 'preset', 'compactInline', 'allowSkipped'],
  number: ['sourceSha256', 'scope', 'index', 'indices', 'numberFormat', 'updateFuture', 'allowSkipped'],
  'arrange-copy': ['sourceSha256', 'indices', 'layout'],
};

function checkSpec(command, spec, sourceSha256) {
  if (command === 'edit' && Array.isArray(spec)) {
    if (!sourceSha256) usageError('Supply --source-sha256 from inspect for an edits array');
    spec = { edits: spec, sourceSha256 };
  }
  keys(spec, specFields[command], command + ' spec');
  if (typeof spec.sourceSha256 !== 'string') usageError('Supply sourceSha256 from inspect');
  if (sourceSha256 !== undefined && sourceSha256 !== spec.sourceSha256) conflict('Conflicting source hashes');
  return spec;
}

async function parseCommand(command, flags, paths) {
  if (flags.listPresets) {
    if (Object.keys(flags).length !== 1 || paths.length) usageError('Use format --list-presets alone');
    return { command: 'presets' };
  }
  const [input, second, third] = paths;
  const arity = count => {
    if (paths.length !== count || paths.some(p => !p.trim())) usageError('Wrong arguments for ' + command + '. Run equationlab --help.');
  };
  if (Object.hasOwn(legacy, command)) {
    arity(3);
    const spec = await jsonFile(second);
    command = legacy[command];
    const options = checkSpec(command, spec, flags.sourceSha256);
    return { command, options: { ...options, input, out: third } };
  }
  let options = flags;
  switch (command) {
    case 'fonts':
      options = { action: input, paths: paths.slice(1) };
      break;
    case 'inspect':
    case 'inspect-pptx':
      arity(second === undefined ? 1 : 2);
      if (second !== undefined) {
        if (!/^\d+$/.test(second) || flags.index !== undefined) usageError('Use one zero-based index');
        flags.index = Number(second);
      }
      options.input = input;
      break;
    case 'references':
      arity(second === undefined ? 1 : 2);
      if (second && flags.query) usageError('Supply the query once');
      options = { input, query: second ?? flags.query };
      break;
    case 'audit':
    case 'convert-omml':
    case 'migrate-tex':
    case 'export-tex':
    case 'format':
    case 'number':
      arity(1);
      options.input = input;
      break;
    case 'recognize': {
      const { stdin: pipe, ...params } = flags;
      arity(pipe ? 0 : 1);
      const image = pipe ? await stdin() : await (await import('./formula-ocr.mjs')).readFormulaImage(input);
      options = { ...params, image };
      break;
    }
    case 'validate': {
      arity(0);
      if (!!flags.stdin === !!flags.latex) usageError('Use either --latex or --stdin');
      if (flags.stdin) options.latex = validationInput(await stdin());
      break;
    }
    case 'render':
      arity(0);
      if (!flags.latex || !!flags.stdout === !!flags.out) usageError('Use --latex and either --out or --stdout');
      break;
    case 'convert':
      arity(flags.latex ? 0 : 1);
      if (!flags.latex && (flags.preset !== undefined || flags.size !== undefined)) {
        usageError('Use --preset and --size only when converting from LaTeX');
      }
      if (flags.dpi > 1200) usageError('Use an integer DPI between 1 and 1200');
      options.input = input;
      break;
    case 'create': {
      let { out, stdin: pipe, latex, ...overrides } = flags;
      let spec;
      if (paths.length) {
        arity(2);
        if (pipe || latex || out) usageError('Use positional files or --out with --stdin/--latex');
        const reversed = extname(input).toLowerCase() === '.docx';
        out = reversed ? input : second;
        spec = await jsonFile(reversed ? second : input);
      } else {
        if (!out || !!pipe === !!latex) usageError('Use --out with either --stdin or --latex');
        spec = pipe ? json(await stdin()) : [latex];
      }
      if (Array.isArray(spec)) spec = { formulas: spec };
      if (!spec || typeof spec !== 'object' || Object.hasOwn(spec, 'out')) usageError('Supply a document spec and a separate --out path');
      options = { ...spec, ...overrides, out };
      break;
    }
    case 'edit': {
      arity(1);
      const { stdin: pipe, out, index, sha, latex, ...overrides } = flags;
      if (!out) usageError('Supply --out NEW.docx');
      if (pipe) {
        if (index !== undefined || sha || latex) usageError('Use --stdin without single-edit flags');
        const spec = checkSpec('edit', json(await stdin()), overrides.sourceSha256);
        options = { ...spec, ...overrides, input, out };
      } else {
        if (index === undefined || !sha || (!latex && !overrides.font)) usageError('Use --stdin or --index N --sha NATIVE_SHA256 with --latex or --font');
        options = { ...overrides, input, out, edits: [{ index, nativeSha256: sha, latex }] };
      }
      break;
    }
    default: arity(0);
  }
  return { command, options };
}

export async function main([command, ...args]) {
  const previous = process.env.EQUATIONLAB_USER_FONTS_ENABLED;
  let override = false;
  try {
    if (command === '--no-user-fonts') {
      command = args.shift();
      args.unshift('--no-user-fonts');
    }
    if (!command || command === '--help' || command === '-h') return console.log(help);
    if (command === '--version' || command === '-v') return console.log(version);
    const { flags, paths } = parseFlags(command, args);
    if (flags.userFonts === false) {
      delete flags.userFonts;
      override = true;
      process.env.EQUATIONLAB_USER_FONTS_ENABLED = '0';
      await renderer.reloadNativeFontRenderer?.();
    }
    if (command === 'mcp') {
      if (paths.length) usageError('Use equationlab mcp with no arguments');
      const { startMcpServer } = await import('./mcp-server.mjs');
      await startMcpServer();
      return;
    }
    const parsed = await parseCommand(command, flags, paths);
    const result = await execute(parsed.command, parsed.options);
    const rawText = command === 'render' && parsed.options.stdout && (result.svg || result.eps);
    process.stdout.write((rawText || JSON.stringify(result)) + '\n');
    if (['validate', 'recognize'].includes(command) && (Array.isArray(result) ? result.some(r => !r.ok) : !result.ok)) process.exitCode = 3;
    if (command === 'doctor' && !result.ok) process.exitCode = 1;
  } catch (error) {
    process.exitCode = error.exitCode ?? 1;
    console.error(JSON.stringify({ ok: false, error: error.message, exitCode: process.exitCode, report: error.report }));
  } finally {
    if (override) {
      if (previous === undefined) delete process.env.EQUATIONLAB_USER_FONTS_ENABLED;
      else process.env.EQUATIONLAB_USER_FONTS_ENABLED = previous;
      await renderer.reloadNativeFontRenderer?.();
    }
  }
}

if (await isMainModule(import.meta.url)) main(process.argv.slice(2));
