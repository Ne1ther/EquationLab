import { open, readFile, realpath, unlink } from 'node:fs/promises';
import { dirname, extname, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const usage = `Usage: node equation-lab.mjs [--repo ROOT] inspect INPUT.docx [INDEX | --summary | --offset N --limit N --errors-only]
       node equation-lab.mjs [--repo ROOT] inspect-pptx INPUT.pptx [INDEX | --summary | --slide N --offset N --limit N --errors-only]
       node equation-lab.mjs [--repo ROOT] catalog
       node equation-lab.mjs [--repo ROOT] create SPEC.json NEW.docx
       node equation-lab.mjs [--repo ROOT] arrange-copy INPUT.docx SPEC.json NEW.docx
       node equation-lab.mjs [--repo ROOT] typography INPUT.docx SPEC.json NEW.docx
       node equation-lab.mjs [--repo ROOT] numbering INPUT.docx SPEC.json NEW.docx`;

function keys(record, allowed, label) {
  if (!record || typeof record !== 'object' || Array.isArray(record)
    || Object.keys(record).some(key => !allowed.includes(key))) {
    throw Error('Invalid ' + label);
  }
}

async function loadEngine(explicitRoot) {
  const script = await realpath(fileURLToPath(import.meta.url));
  const candidates = explicitRoot ? [resolve(explicitRoot)]
    : [resolve(dirname(script), '../../..'), process.cwd()];
  for (const root of candidates) {
    const manifest = await readFile(resolve(root, 'package.json'), 'utf8').catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!manifest || JSON.parse(manifest).name !== 'equationlab') continue;
    const load = name => import(pathToFileURL(resolve(root, 'src', name)).href);
    return load;
  }
  throw Error('Equation Lab checkout unavailable. Use --repo ROOT or run from its checkout.');
}

async function readSpec(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function saveCopy(path, bytes) {
  if (extname(path).toLowerCase() !== '.docx') throw Error('Use a .docx output path');
  const file = await open(path, 'wx');
  try {
    await file.writeFile(bytes);
  } catch (error) {
    await file.close();
    await unlink(path).catch(() => {});
    throw error;
  }
  await file.close();
}

async function assertDistinctOutputPath(input, output) {
  if (typeof output !== 'string' || !output.trim() || extname(output).toLowerCase() !== '.docx') {
    throw Error('Use a .docx output path');
  }
  const inputReal = await realpath(input);
  const resolvedOut = resolve(output);
  const outputReal = await realpath(resolvedOut).catch(() => resolvedOut);
  if (inputReal === outputReal) {
    throw Error('Output must be a new copy, not the original document');
  }
}

function row(object) {
  return {
    index: object.index,
    part: object.part,
    mainDocument: object.mainDocument,
    latex: object.latex ?? null,
    nativeSha256: object.nativeSha256,
    layout: object.layout,
    error: object.parseError ?? object.previewError ?? null,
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

function parseNonNegativeInt(raw, flagName) {
  if (raw === undefined || !/^\d+$/.test(raw)) throw Error(`Invalid ${flagName} value`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw Error(`Invalid ${flagName} value`);
  return value;
}

function parsePositiveInt(raw, flagName) {
  const value = parseNonNegativeInt(raw, flagName);
  if (value < 1) throw Error(`Invalid ${flagName} value`);
  return value;
}

function parseInspectOptions(rest, { allowSlide = false } = {}) {
  if (!rest.length) return { mode: 'full' };
  if (rest.length === 1 && !rest[0].startsWith('-')) {
    if (!/^\d+$/.test(rest[0])) throw Error('Use a zero-based equation index');
    return { mode: 'detail', index: Number(rest[0]) };
  }
  const opts = { summary: false, errorsOnly: false, offset: undefined, limit: undefined, slide: undefined };
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token === '--summary') opts.summary = true;
    else if (token === '--errors-only') opts.errorsOnly = true;
    else if (token === '--offset') opts.offset = parseNonNegativeInt(rest[++i], '--offset');
    else if (token === '--limit') opts.limit = parseNonNegativeInt(rest[++i], '--limit');
    else if (allowSlide && token === '--slide') opts.slide = parsePositiveInt(rest[++i], '--slide');
    else throw Error(`Unsupported inspect argument: ${token}`);
  }
  if (opts.summary && (opts.offset !== undefined || opts.limit !== undefined || opts.errorsOnly)) {
    throw Error('--summary cannot be combined with --offset, --limit, or --errors-only');
  }
  return { mode: opts.summary ? 'summary' : 'filtered', ...opts };
}

async function assertWritableCopy(engine, source) {
  const { zip, mainPart } = source;
  const { NS, parseDocxXml, resolveDocxPart } = engine;
  if (Object.keys(zip.files).some(name => /^_xmlsignatures\//i.test(name))) {
    throw Error('Signed documents require their authorized Word workflow');
  }
  const relationshipFile = zip.file(mainPart.replace(/([^/]+)$/, '_rels/$1.rels'));
  const relationships = relationshipFile ? parseDocxXml(await relationshipFile.async('string')) : null;
  const links = Array.from(relationships?.getElementsByTagNameNS(NS.rels, 'Relationship') ?? [])
    .filter(link => link.getAttribute('Type') === NS.r + '/settings');
  if (links.length > 1 || links[0]?.getAttribute('TargetMode') === 'External') {
    throw Error('Ambiguous document settings relationship');
  }
  const settingsPath = links.length ? resolveDocxPart(links[0].getAttribute('Target'), mainPart) : null;
  if (settingsPath && !zip.file(settingsPath)) throw Error('DOCX settings part is missing');
  for (const name of new Set([settingsPath, posix.join(posix.dirname(mainPart), 'settings.xml')])) {
    if (!name || !zip.file(name)) continue;
    const settings = parseDocxXml(await zip.file(name).async('string'));
    const protectedDocument = Array.from(settings.getElementsByTagNameNS(NS.w, 'documentProtection'))
      .some(node => /^(?:1|true|on)$/i.test(node.getAttributeNS(NS.w, 'enforcement')));
    if (protectedDocument) throw Error('Protected documents require an authorized Word host operation');
  }
}

function assertPlainTarget(engine, object) {
  if (!object?.mainDocument || object.parseError || !object.nativeSha256) {
    throw Error('Select a readable equation in the main document body');
  }
  const container = object.element.parentNode;
  const run = container.parentNode;
  if (!object.shape || !object.image || container.namespaceURI !== engine.NS.w
    || container.localName !== 'object' || run.namespaceURI !== engine.NS.w || run.localName !== 'r'
    || container.getElementsByTagNameNS(engine.NS.o, 'OLEObject').length !== 1
    || container.getElementsByTagNameNS(engine.NS.v, 'shape').length !== 1
    || Array.from(run.childNodes).some(node => node.nodeType === 1 && node !== container
      && !(node.namespaceURI === engine.NS.w && node.localName === 'rPr'))) {
    throw Error('This equation wrapper or shared text run requires a Word host operation');
  }
  for (let node = container; node; node = node.parentNode) {
    if (node.namespaceURI === engine.NS.w && ['ins', 'del', 'moveFrom', 'moveTo', 'sdt'].includes(node.localName)) {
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
  throw Error(`Skipped ${skipped.length} target(s) (${details}${suffix}). No output was written; set "allowSkipped": true to proceed with ready targets.`);
}

const layoutModes = ['inline', 'display', 'numbered-left', 'numbered-right'];

async function run() {
  let args = process.argv.slice(2), root;
  if (args[0] === '--repo') {
    root = args[1];
    if (!root) throw Error(usage);
    args = args.slice(2);
  }
  const [command, ...rest] = args;
  if (!command || command === '--help') {
    console.log(usage);
    return;
  }
  const load = await loadEngine(root);
  if (command === 'catalog') {
    if (rest.length !== 0) throw Error(usage);
    const { TYPOGRAPHY_SPACES, TYPOGRAPHY_EXTRA_SIZES, TYPOGRAPHY_FONTS } = await load('typography-native.mjs');
    return { spaces: TYPOGRAPHY_SPACES, extraSizes: TYPOGRAPHY_EXTRA_SIZES, candidateFonts: TYPOGRAPHY_FONTS };
  }
  if (command === 'inspect-pptx') {
    if (rest.length < 1) throw Error(usage);
    return runInspectPptx(load, rest[0], rest.slice(1));
  }
  if (command === 'inspect') {
    if (rest.length < 1) throw Error(usage);
    return runInspectDocx(load, rest[0], rest.slice(1));
  }
  const fixedArities = { create: 2, 'arrange-copy': 3, typography: 3, numbering: 3 };
  if (!Object.hasOwn(fixedArities, command) || rest.length !== fixedArities[command]) throw Error(usage);
  if (command === 'typography' || command === 'numbering') {
    return runTransactionCommand(load, command, rest[0], rest[1], rest[2]);
  }
  return runDocumentCommand(load, command, rest[0], rest[1], rest[2]);
}

async function runInspectDocx(load, input, flags) {
  const parsed = parseInspectOptions(flags);
  const engine = { ...await load('document.mjs'), ...await load('document-audit.mjs') };
  const bytes = await engine.readDocxInput(input);
  const sourceSha256 = engine.hash(bytes);
  const source = await engine.inspectDocx(bytes);
  if (parsed.mode === 'detail') {
    const object = source.objects[parsed.index];
    if (!object) throw Error('Equation index not found');
    return {
      sourceSha256,
      equation: {
        ...row(object),
        characters: object.characters,
        ruler: object.ruler,
        typography: object.typography ?? null,
        typographyError: object.typographyError ?? null,
      },
    };
  }
  const rows = source.objects.map(row);
  if (parsed.mode === 'full') {
    return {
      sourceSha256,
      numberFormat: source.numberFormat,
      equationCount: source.objects.length,
      equations: rows,
    };
  }
  if (parsed.mode === 'summary') {
    const parts = {};
    let errorCount = 0;
    for (const item of rows) {
      parts[item.part] = (parts[item.part] ?? 0) + 1;
      if (item.error !== null) errorCount++;
    }
    return {
      sourceSha256,
      numberFormat: source.numberFormat,
      equationCount: source.objects.length,
      errorCount,
      parts,
    };
  }
  const filtered = parsed.errorsOnly ? rows.filter(item => item.error !== null) : rows;
  const start = parsed.offset ?? 0;
  const sliced = parsed.limit === undefined ? filtered.slice(start) : filtered.slice(start, start + parsed.limit);
  return {
    sourceSha256,
    numberFormat: source.numberFormat,
    equationCount: source.objects.length,
    totalCount: filtered.length,
    returnedCount: sliced.length,
    offset: start,
    ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
    ...(parsed.errorsOnly ? { errorsOnly: true } : {}),
    equations: sliced,
  };
}

async function runInspectPptx(load, input, flags) {
  const parsed = parseInspectOptions(flags, { allowSlide: true });
  const [{ inspectPptx }, { hash }] = await Promise.all([load('ppt-document.mjs'), load('document.mjs')]);
  const bytes = await readFile(input);
  const sourceSha256 = hash(bytes);
  const result = await inspectPptx(bytes);
  if (parsed.mode === 'detail') {
    const object = result.objects[parsed.index];
    if (!object) throw Error('Equation index not found');
    return {
      sourceSha256,
      slideCount: result.slideCount,
      equation: {
        ...pptxRow(object),
        publicLatex: object.publicLatex || null,
        numberText: object.numberText ?? null,
        application: object.application ?? null,
        ...(object.formulaIssue ? { formulaIssue: object.formulaIssue } : {}),
      },
    };
  }
  const allRows = result.objects.map(pptxRow);
  const slideScoped = parsed.slide !== undefined
    ? allRows.filter(item => item.slideNumber === parsed.slide)
    : allRows;
  if (parsed.mode === 'full') {
    return {
      sourceSha256,
      slideCount: result.slideCount,
      equationCount: result.objects.length,
      equations: allRows,
    };
  }
  if (parsed.mode === 'summary') {
    const slides = {};
    let errorCount = 0;
    for (const item of slideScoped) {
      const key = String(item.slideNumber);
      slides[key] = (slides[key] ?? 0) + 1;
      if (item.error !== null) errorCount++;
    }
    return {
      sourceSha256,
      slideCount: result.slideCount,
      equationCount: result.objects.length,
      ...(parsed.slide !== undefined ? { slide: parsed.slide, matchedCount: slideScoped.length } : {}),
      errorCount,
      slides,
    };
  }
  const filtered = parsed.errorsOnly ? slideScoped.filter(item => item.error !== null) : slideScoped;
  const start = parsed.offset ?? 0;
  const sliced = parsed.limit === undefined ? filtered.slice(start) : filtered.slice(start, start + parsed.limit);
  return {
    sourceSha256,
    slideCount: result.slideCount,
    equationCount: result.objects.length,
    totalCount: filtered.length,
    returnedCount: sliced.length,
    offset: start,
    ...(parsed.slide !== undefined ? { slide: parsed.slide } : {}),
    ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
    ...(parsed.errorsOnly ? { errorsOnly: true } : {}),
    equations: sliced,
  };
}

async function runTransactionCommand(load, command, input, specPath, output) {
  await assertDistinctOutputPath(input, output);
  const [{ readDocxInput }, { hash }] = await Promise.all([load('document-audit.mjs'), load('document.mjs')]);
  const bytes = await readDocxInput(input);
  const sourceSha256 = hash(bytes);
  const spec = await readSpec(specPath);
  const allowedKeys = command === 'typography'
    ? ['sourceSha256', 'allowSkipped', 'indices', 'typography', 'preset']
    : ['sourceSha256', 'allowSkipped', 'scope', 'index', 'indices', 'numberFormat', 'updateFuture'];
  keys(spec, allowedKeys, `${command} spec`);
  if (typeof spec.sourceSha256 !== 'string' || spec.sourceSha256 !== sourceSha256) {
    throw Error('Source changed. Inspect again and rebuild the request.');
  }
  if (spec.allowSkipped !== undefined && typeof spec.allowSkipped !== 'boolean') {
    throw Error('Invalid allowSkipped flag');
  }
  const allowSkipped = spec.allowSkipped === true;
  const { sourceSha256: _ignoredHash, allowSkipped: _ignoredAllow, ...options } = spec;

  if (command === 'typography') {
    const { preflightTypography, applyTypography } = await load('document-typography.mjs');
    const plan = await preflightTypography(bytes, options);
    const skipped = formatSkippedTargets(plan);
    assertAllowedSkipped(skipped, allowSkipped);
    const { report } = await applyTypography(bytes, plan, { output });
    return {
      output,
      sourceSha256: report.sourceSha256,
      outputSha256: report.outputSha256,
      planSha256: report.planSha256,
      changed: report.changed,
      presetChanged: report.presetChanged,
      summary: plan.summary,
      skipped,
    };
  }

  const { preflightNumbering, applyNumbering } = await load('document-numbering-plan.mjs');
  const plan = await preflightNumbering(bytes, options);
  const skipped = formatSkippedTargets(plan);
  assertAllowedSkipped(skipped, allowSkipped);
  const { report } = await applyNumbering(bytes, plan, { output });
  return {
    output,
    sourceSha256: report.sourceSha256,
    outputSha256: report.outputSha256,
    planSha256: report.planSha256,
    changed: report.changed,
    documentDefaultChanged: report.documentDefaultChanged,
    requiresWordFieldUpdate: report.requiresWordFieldUpdate,
    references: report.references,
    summary: plan.summary,
    skipped,
  };
}

async function runDocumentCommand(load, command, input, specOrIndex, output) {
  const engine = { ...await load('document.mjs'), ...await load('document-audit.mjs') };
  if (command === 'create') {
    const spec = await readSpec(input);
    keys(spec, ['equations', 'references', 'numberingFamily'], 'document spec');
    if (!Array.isArray(spec.equations) || spec.equations.length < 1 || spec.equations.length > 500) {
      throw Error('Supply 1–500 equations');
    }
    for (const item of spec.equations) {
      keys(item, ['latex', 'label', 'layout', 'typography', 'ruler'], 'new equation');
      if (typeof item.latex !== 'string' || !item.latex.trim()) throw Error('Supply equation LaTeX');
      if (item.label !== undefined && typeof item.label !== 'string') throw Error('Invalid equation label');
      if (item.layout !== undefined) {
        keys(item.layout, ['mode', 'numberFormat', 'chapter', 'section', 'equation', 'resetEquation'], 'new equation layout');
        if (!layoutModes.includes(item.layout.mode)) throw Error('Supply a supported equation layout mode');
      }
    }
    if (spec.references !== undefined) {
      if (!Array.isArray(spec.references)) throw Error('Invalid reference list');
      for (const ref of spec.references) {
        keys(ref, ['target', 'prefix'], 'cross-reference');
        if (!Number.isSafeInteger(ref.target) || ref.target < 0 || ref.target >= spec.equations.length
          || (ref.prefix !== undefined && typeof ref.prefix !== 'string')) throw Error('Invalid cross-reference');
      }
    }
    const bytes = await engine.createDocx(spec.equations, {
      fragment: true, numberingFamily: spec.numberingFamily ?? 'mathtype', references: spec.references ?? [],
    });
    const { objects } = await engine.inspectDocx(bytes);
    if (objects.length !== spec.equations.length || objects.some(object => !object.nativeSha256 || object.previewError)) {
      throw Error('Generated equations did not round-trip in the native parser');
    }
    if (spec.references?.length) {
      const { references } = await engine.auditDocx(bytes);
      if (references.length !== spec.references.length || references.some((reference, index) =>
        reference.state !== 'resolved' || reference.bookmark !== objects[spec.references[index].target].layout.bookmarkName)) {
        throw Error('Generated cross-references did not resolve to their requested equations');
      }
    }
    await saveCopy(specOrIndex, bytes);
    return { output: specOrIndex, outputSha256: engine.hash(bytes), equations: objects.map(row) };
  }

  const bytes = await engine.readDocxInput(input);
  const sourceSha256 = engine.hash(bytes);
  const source = await engine.inspectDocx(bytes);
  const spec = await readSpec(specOrIndex);
  if (spec?.sourceSha256 !== sourceSha256) throw Error('Source changed. Inspect again and rebuild the request.');
  await assertWritableCopy(engine, source);

  keys(spec, ['sourceSha256', 'indices', 'layout'], 'arrangement spec');
  if (!Array.isArray(spec.indices) || !spec.indices.length || new Set(spec.indices).size !== spec.indices.length
    || spec.indices.some(index => !Number.isSafeInteger(index) || !source.objects[index])) {
    throw Error('Supply distinct zero-based equation indices');
  }
  keys(spec.layout, ['mode', 'numberFormat'], 'arrangement layout');
  if (!layoutModes.includes(spec.layout.mode)) {
    throw Error('Supply a supported equation layout mode');
  }
  for (const index of spec.indices) assertPlainTarget(engine, source.objects[index]);
  const updated = await engine.arrangeDocx(bytes, { indices: spec.indices, layout: spec.layout, defaultNumberingFamily: 'mathtype' });
  const beforeAudit = await engine.auditDocx(bytes);
  const afterAudit = await engine.auditDocx(updated);
  if (JSON.stringify(referenceIdentity(beforeAudit)) !== JSON.stringify(referenceIdentity(afterAudit))) {
    throw Error('Readback changed an existing reference or its resolution');
  }
  const result = await engine.inspectDocx(updated);
  compareReadback(source.objects, result.objects);
  await saveCopy(output, updated);
  return { output, sourceSha256, outputSha256: engine.hash(updated), equations: spec.indices.map(index => row(result.objects[index])) };
}

run().then(result => {
  if (result) console.log(JSON.stringify(result));
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
