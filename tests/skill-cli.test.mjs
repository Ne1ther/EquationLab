import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { createDocx, hash, inspectDocx } from '../src/document.mjs';
import { makeNewOle } from '../src/new-formula.mjs';
import { inspectOle } from '../src/native.mjs';
import { renderNative } from '../src/font-renderer.mjs';

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const scriptPath = fileURLToPath(new URL('../skills/equation-lab/scripts/equation-lab.mjs', import.meta.url));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function runSkill(args) {
  const { stdout } = await execFileAsync(process.execPath, [scriptPath, '--repo', repoRoot, ...args]);
  return JSON.parse(stdout);
}

async function buildPptx({ slides, order }) {
  const zip = new JSZip();
  const sldOrder = order ?? slides.map((_, i) => i + 1);
  const presSlideIds = sldOrder.map((slideNum, idx) => `<p:sldId id="${256 + idx}" r:id="rIdSlide${slideNum}"/>`).join('');
  const presRels = slides
    .map((_, i) => `<Relationship Id="rIdSlide${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`)
    .join('');
  zip.file(
    'ppt/presentation.xml',
    `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${presSlideIds}</p:sldIdLst></p:presentation>`
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`
  );

  let embedCounter = 1;
  for (let i = 0; i < slides.length; i++) {
    const slideNum = i + 1;
    const shapes = slides[i];
    const rels = [];
    const xmlShapes = [];
    for (const s of shapes) {
      const rId = `rIdOle${embedCounter}`;
      const embName = `oleObject${embedCounter}.bin`;
      embedCounter++;
      zip.file(`ppt/embeddings/${embName}`, s.bytes);
      rels.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="../embeddings/${embName}"/>`);
      const oleTag = `<p:oleObj progId="${s.progId ?? 'Equation.DSMT4'}" r:id="${rId}"/>`;
      const body = s.alternateContent
        ? `<mc:AlternateContent><mc:Choice Requires="v">${oleTag}</mc:Choice><mc:Fallback>${oleTag}<p:pic/></mc:Fallback></mc:AlternateContent>`
        : oleTag;
      xmlShapes.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${s.shapeId}" name="${s.shapeName}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData>${body}</a:graphicData></a:graphic></p:graphicFrame>`);
    }
    zip.file(
      `ppt/slides/slide${slideNum}.xml`,
      `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><p:cSld><p:spTree>${xmlShapes.join('')}</p:spTree></p:cSld></p:sld>`
    );
    zip.file(
      `ppt/slides/_rels/slide${slideNum}.xml.rels`,
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`
    );
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function corruptEquationOle(docxBytes, index) {
  const { zip, objects } = await inspectDocx(docxBytes);
  zip.file(objects[index].path, Buffer.from('corrupted-ole-stream'));
  return zip.generateAsync({ type: 'nodebuffer' });
}

test('inspect preserves default JSON output and supports --summary, --offset/--limit, --errors-only, and INDEX detail', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'el-skill-inspect-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const baseDocx = await createDocx([
    { latex: 'x^{2}+1', layout: { mode: 'numbered-right', chapter: 1, numberFormat: '(#C1.#E1)' } },
    { latex: '\\frac{a}{b}', layout: { mode: 'display' } },
    { latex: '\\alpha+\\beta', layout: { mode: 'inline' } },
    { latex: 'y^{3}', layout: { mode: 'numbered-right', numberFormat: '(#C1.#E1)' } },
  ], { fragment: true });
  const docxWithError = await corruptEquationOle(baseDocx, 2);
  const inputPath = join(dir, 'sample.docx');
  await writeFile(inputPath, docxWithError);
  const expectedSha = hash(docxWithError);

  // 1. Default full output stays 100% backward compatible (no extra pagination fields).
  const full = await runSkill(['inspect', inputPath]);
  assert.deepEqual(Object.keys(full).sort(), ['equationCount', 'equations', 'numberFormat', 'sourceSha256']);
  assert.equal(full.sourceSha256, expectedSha);
  assert.equal(full.equationCount, 4);
  assert.equal(full.equations.length, 4);
  assert.equal(full.equations[0].latex, 'x^{2}+1');
  assert.ok(full.equations[2].error);

  // 2. Single-index detail query stays backward compatible.
  const detail = await runSkill(['inspect', inputPath, '0']);
  assert.equal(detail.sourceSha256, expectedSha);
  assert.equal(detail.equation.index, 0);
  assert.ok(Array.isArray(detail.equation.characters));
  assert.ok('typography' in detail.equation);
  assert.ok('ruler' in detail.equation);

  // 3. --summary omits equations array and reports errorCount + per-part distribution.
  const summary = await runSkill(['inspect', inputPath, '--summary']);
  assert.equal(summary.sourceSha256, expectedSha);
  assert.equal(summary.equationCount, 4);
  assert.equal(summary.errorCount, 1);
  assert.equal(summary.equations, undefined);
  assert.deepEqual(summary.parts, { 'word/document.xml': 4 });

  // 4. --offset / --limit paginates with totalCount + returnedCount.
  const page = await runSkill(['inspect', inputPath, '--offset', '1', '--limit', '2']);
  assert.equal(page.equationCount, 4);
  assert.equal(page.totalCount, 4);
  assert.equal(page.returnedCount, 2);
  assert.equal(page.offset, 1);
  assert.equal(page.limit, 2);
  assert.deepEqual(page.equations.map(item => item.index), [1, 2]);

  // 5. --errors-only returns only broken items.
  const errorsOnly = await runSkill(['inspect', inputPath, '--errors-only']);
  assert.equal(errorsOnly.equationCount, 4);
  assert.equal(errorsOnly.totalCount, 1);
  assert.equal(errorsOnly.returnedCount, 1);
  assert.equal(errorsOnly.errorsOnly, true);
  assert.deepEqual(errorsOnly.equations.map(item => item.index), [2]);

  // 6. Conflicting flag combinations are rejected.
  await assert.rejects(runSkill(['inspect', inputPath, '--summary', '--limit', '2']), /cannot be combined/);
});

test('Skill create defaults to compact inline, accepts document and equation overrides, and forwards cli edit-batch', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'el-skill-create-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const spec = join(dir, 'spec.json'), input = join(dir, 'in.docx'), output = join(dir, 'out.docx');
  const create = async (body, path) => {
    await writeFile(spec, JSON.stringify(body));
    return runSkill(['create', spec, path]);
  };
  const inspect = async path => (await inspectDocx(await readFile(path), { wordPreviewLimits: true })).objects;
  const heights = rows => rows.map(row => row.wordPreview.oldFrame.height);
  const item = { latex: 'x_j' };
  await assert.rejects(create({ compactInline: 1, equations: [item] }, input), /compactInline/);
  await assert.rejects(create({ equations: [{ ...item, compactInline: null }] }, input), /compactInline/);
  const generated = await create({ equations: [
    item, { ...item, compactInline: false }, { ...item, layout: { mode: 'display' } },
    { ...item, layout: { mode: 'numbered-right' }, compactInline: true },
  ] }, input);
  const rows = await inspect(input);
  assert.deepEqual(heights(rows), [11, 18, 18, 18]);
  await create({ compactInline: false, equations: [item, { ...item, compactInline: true }] }, output);
  assert.deepEqual(heights(await inspect(output)), [18, 11]);
  await writeFile(spec, JSON.stringify({ sourceSha256: generated.outputSha256, edits: [
    { index: 1, expectedNativeSha256: rows[1].nativeSha256, latex: 'x_i', compactInline: true },
  ] }));
  const edited = join(dir, 'edited.docx');
  await execFileAsync('sh', [join(repoRoot, 'skills/equation-lab/scripts/run'), 'cli', 'edit-batch', input, spec, edited]);
  const revised = await inspect(edited);
  assert.equal(revised[1].wordPreview.oldFrame.height, 9.75);
  assert.equal(revised[0].nativeSha256, rows[0].nativeSha256);
});

test('Skill typography compacts alone or with font and size changes and the second pass is byte-identical', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'el-skill-compact-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const spec = join(dir, 'spec.json'), input = join(dir, 'input.docx');
  const original = await createDocx(['inline', 'display', 'numbered-left'].map(mode => ({ latex: 'x_i', layout: { mode } })), { fragment: true });
  await writeFile(input, original);
  const transact = async (path, options, output) => {
    await writeFile(spec, JSON.stringify({ sourceSha256: hash(await readFile(path)), ...options }));
    return runSkill(['typography', path, spec, output]);
  };
  await assert.rejects(transact(input, { compactInline: 'true' }, join(dir, 'invalid.docx')), /compactInline/);
  for (const combined of [false, true]) {
    const path = join(dir, combined + '.docx'), copy = join(dir, combined + '-again.docx');
    const options = { compactInline: true };
    if (combined) options.typography = { fullSize: 14, styles: { 3: { font: 'Arial', style: 2 } } };
    const first = await transact(input, options, path);
    assert.equal(first.summary.ready, combined ? 3 : 1);
    const bytes = await readFile(path);
    const { objects } = await inspectDocx(bytes, { wordPreviewLimits: true });
    const before = (await inspectDocx(original)).objects;
    for (const row of objects) {
      if (combined) assert.equal(row.typography.sizes[0].value, '14');
      else assert.deepEqual(row.ole, before[row.index].ole);
      const expected = await renderNative(row.ole, { raster: false, compactInline: row.index === 0 });
      assert.equal(row.wordPreview.oldFrame.height, expected.height);
    }
    const again = await transact(path, options, copy);
    assert.equal(again.changed, false);
    assert.deepEqual(again.summary, { selected: 3, ready: 0, unchanged: 3, skipped: 0 });
    assert.deepEqual(await readFile(copy), bytes);
  }
});

test('single-process typography transaction enforces sourceSha256, allowSkipped guard, and writes verified new copy', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'el-skill-typography-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const cleanDocx = await createDocx([
    { latex: 'x^{2}+1' },
    { latex: '\\frac{a+b}{c}' },
  ], { fragment: true });
  const inputPath = join(dir, 'clean.docx');
  await writeFile(inputPath, cleanDocx);
  const cleanSha = hash(cleanDocx);

  // Stale sourceSha256 is rejected and creates no output file.
  const staleSpec = join(dir, 'stale.json');
  const staleOut = join(dir, 'stale-out.docx');
  await writeFile(staleSpec, JSON.stringify({
    sourceSha256: '0'.repeat(64),
    indices: [0, 1],
    typography: { fullSize: 14 },
  }));
  await assert.rejects(runSkill(['typography', inputPath, staleSpec, staleOut]), /Source changed/);
  await assert.rejects(access(staleOut), error => error.code === 'ENOENT');

  // Refuses overwriting the source document.
  const validSpec = join(dir, 'style.json');
  await writeFile(validSpec, JSON.stringify({
    sourceSha256: cleanSha,
    indices: [0, 1],
    typography: { fullSize: 14 },
  }));
  await assert.rejects(runSkill(['typography', inputPath, validSpec, inputPath]), /new copy/);

  // Succeeds in one process and updates typography cleanly.
  const styledOut = join(dir, 'styled.docx');
  const result = await runSkill(['typography', inputPath, validSpec, styledOut]);
  assert.equal(result.output, styledOut);
  assert.equal(result.sourceSha256, cleanSha);
  assert.equal(result.changed, true);
  assert.deepEqual(result.summary, { selected: 2, ready: 2, unchanged: 0, skipped: 0 });
  assert.deepEqual(result.skipped, []);
  const written = await readFile(styledOut);
  assert.equal(result.outputSha256, hash(written));
  const readback = await inspectDocx(written);
  assert.equal(readback.objects[0].typography.sizes[0].value, '14');
  assert.equal(readback.objects[1].typography.sizes[0].value, '14');

  // allowSkipped guard: default refuses to write when any target is skipped.
  const mixedDocx = await corruptEquationOle(cleanDocx, 1);
  const mixedPath = join(dir, 'mixed.docx');
  await writeFile(mixedPath, mixedDocx);
  const mixedSha = hash(mixedDocx);

  const strictSpec = join(dir, 'strict.json');
  const strictOut = join(dir, 'strict-out.docx');
  await writeFile(strictSpec, JSON.stringify({
    sourceSha256: mixedSha,
    indices: [0, 1],
    typography: { fullSize: 14 },
  }));
  await assert.rejects(runSkill(['typography', mixedPath, strictSpec, strictOut]), /Skipped 1 target\(s\).*allowSkipped/);
  await assert.rejects(access(strictOut), error => error.code === 'ENOENT');

  // With allowSkipped: true, ready targets are applied and skipped list is returned.
  const allowedSpec = join(dir, 'allowed.json');
  const allowedOut = join(dir, 'allowed-out.docx');
  await writeFile(allowedSpec, JSON.stringify({
    sourceSha256: mixedSha,
    indices: [0, 1],
    typography: { fullSize: 14 },
    allowSkipped: true,
  }));
  const allowedResult = await runSkill(['typography', mixedPath, allowedSpec, allowedOut]);
  assert.equal(allowedResult.summary.ready, 1);
  assert.equal(allowedResult.summary.skipped, 1);
  assert.equal(allowedResult.skipped.length, 1);
  assert.equal(allowedResult.skipped[0].index, 1);
  assert.ok(allowedResult.skipped[0].reason);
  const allowedBack = await inspectDocx(await readFile(allowedOut));
  assert.equal(allowedBack.objects[0].typography.sizes[0].value, '14');
});

test('single-process numbering transaction enforces sourceSha256 and allowSkipped guard', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'el-skill-numbering-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const docx = await createDocx([
    { latex: 'x^{2}+1', layout: { mode: 'numbered-right', chapter: 2, numberFormat: '(#C1.#E1)' } },
    { latex: 'y+1', layout: { mode: 'inline' } },
  ], { fragment: true, references: [{ target: 0, prefix: 'Eq. ' }] });
  const inputPath = join(dir, 'numbered.docx');
  await writeFile(inputPath, docx);
  const sourceSha = hash(docx);

  // Scope 'all' hits the unnumbered inline equation as skipped; default rejects without writing.
  const allStrictSpec = join(dir, 'all-strict.json');
  const allStrictOut = join(dir, 'all-strict-out.docx');
  await writeFile(allStrictSpec, JSON.stringify({
    sourceSha256: sourceSha,
    scope: 'all',
    numberFormat: '[#C1-#E1]',
    updateFuture: true,
  }));
  await assert.rejects(runSkill(['numbering', inputPath, allStrictSpec, allStrictOut]), /Skipped 1 target\(s\).*allowSkipped/);
  await assert.rejects(access(allStrictOut), error => error.code === 'ENOENT');

  // With allowSkipped: true, numbered equation is updated and skipped item is reported.
  const allAllowedSpec = join(dir, 'all-allowed.json');
  const allAllowedOut = join(dir, 'all-allowed-out.docx');
  await writeFile(allAllowedSpec, JSON.stringify({
    sourceSha256: sourceSha,
    scope: 'all',
    numberFormat: '[#C1-#E1]',
    updateFuture: true,
    allowSkipped: true,
  }));
  const res = await runSkill(['numbering', inputPath, allAllowedSpec, allAllowedOut]);
  assert.equal(res.output, allAllowedOut);
  assert.equal(res.sourceSha256, sourceSha);
  assert.equal(res.changed, true);
  assert.equal(res.documentDefaultChanged, true);
  assert.equal(res.requiresWordFieldUpdate, true);
  assert.deepEqual(res.summary, { selected: 2, ready: 1, unchanged: 0, skipped: 1 });
  assert.equal(res.skipped.length, 1);
  assert.equal(res.skipped[0].index, 1);

  const readback = await inspectDocx(await readFile(allAllowedOut));
  assert.equal(readback.objects[0].layout.numberFormat, '[#C1-#E1]');
  assert.equal(readback.objects[0].layout.numberText, '[2-1]');
});

test('inspect-pptx inspects slides in presentation order with --summary, --slide, pagination, --errors-only, and single index', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'el-skill-pptx-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const ole1 = makeNewOle('E=mc^{2}');
  const ole2 = makeNewOle('\\frac{a+b}{c}');
  const pptxBytes = await buildPptx({
    order: [2, 1],
    slides: [
      // slide1.xml -> presentation slideNumber 2
      [
        { shapeId: 10, shapeName: 'Equation A', bytes: ole2, alternateContent: true },
        { shapeId: 11, shapeName: 'Excel Sheet', progId: 'Excel.Sheet.12', bytes: Buffer.from('not-mathtype') },
        { shapeId: 12, shapeName: 'Broken Eq', progId: 'Equation.DSMT4', bytes: Buffer.from('bad-ole-data') },
      ],
      // slide2.xml -> presentation slideNumber 1
      [
        { shapeId: 5, shapeName: 'Hero Eq', bytes: ole1, alternateContent: true },
      ],
    ],
  });

  const deckPath = join(dir, 'slides.pptx');
  await writeFile(deckPath, pptxBytes);
  const expectedSha = sha256(pptxBytes);

  // Full inspect-pptx
  const full = await runSkill(['inspect-pptx', deckPath]);
  assert.equal(full.sourceSha256, expectedSha);
  assert.equal(full.slideCount, 2);
  assert.equal(full.equationCount, 3);
  assert.equal(full.equations.length, 3);
  assert.equal(full.equations[0].slideNumber, 1);
  assert.equal(full.equations[0].shapeName, 'Hero Eq');
  assert.equal(full.equations[0].latex, 'E=mc^{2}');
  assert.equal(full.equations[0].nativeSha256, sha256(inspectOle(ole1).native));
  assert.equal(full.equations[0].readOnly, false);
  assert.equal(full.equations[0].error, null);
  assert.equal(full.equations[2].slideNumber, 2);
  assert.equal(full.equations[2].readOnly, true);
  assert.ok(full.equations[2].error);

  // --summary
  const summary = await runSkill(['inspect-pptx', deckPath, '--summary']);
  assert.equal(summary.slideCount, 2);
  assert.equal(summary.equationCount, 3);
  assert.equal(summary.errorCount, 1);
  assert.equal(summary.equations, undefined);
  assert.deepEqual(summary.slides, { '1': 1, '2': 2 });

  // --slide 2
  const slide2 = await runSkill(['inspect-pptx', deckPath, '--slide', '2']);
  assert.equal(slide2.totalCount, 2);
  assert.equal(slide2.returnedCount, 2);
  assert.deepEqual(slide2.equations.map(item => item.index), [1, 2]);

  // --offset / --limit
  const paged = await runSkill(['inspect-pptx', deckPath, '--offset', '1', '--limit', '1']);
  assert.equal(paged.totalCount, 3);
  assert.equal(paged.returnedCount, 1);
  assert.equal(paged.equations[0].index, 1);
  assert.equal(paged.equations[0].latex, '\\frac{a+b}{c}');

  // --errors-only
  const errors = await runSkill(['inspect-pptx', deckPath, '--errors-only']);
  assert.equal(errors.totalCount, 1);
  assert.equal(errors.returnedCount, 1);
  assert.equal(errors.equations[0].index, 2);
  assert.equal(errors.equations[0].shapeName, 'Broken Eq');

  // Single index detail does not leak raw oleBytes
  const detail = await runSkill(['inspect-pptx', deckPath, '0']);
  assert.equal(detail.sourceSha256, expectedSha);
  assert.equal(detail.slideCount, 2);
  assert.equal(detail.equation.index, 0);
  assert.equal(detail.equation.latex, 'E=mc^{2}');
  assert.equal(detail.equation.oleBytes, undefined);
});

test('P2-3: inspect --summary and --errors-only include typographyError and expose distinct diagnostic fields', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'el-skill-typo-err-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const { wrapNative } = await import('../src/native.mjs');
  const baseDocx = await createDocx([
    { latex: 'x+1' },
    { latex: 'y+2' },
    { latex: 'z+3' },
  ], { fragment: true });
  const { zip, objects } = await inspectDocx(baseDocx);
  // Equation 1: corrupt OLE -> parseError.
  zip.file(objects[1].path, Buffer.from('corrupt-ole'));
  // Equation 2: valid parse/preview, missing EQN_PREFS -> typographyError only.
  const { header, data, parsed } = inspectOle(objects[2].ole);
  const pref = parsed.records.find(r => r.type === 18);
  const stripped = Buffer.concat([data.subarray(0, pref.start), data.subarray(pref.end)]);
  const nextHeader = Buffer.from(header);
  nextHeader.writeUInt32LE(stripped.length, 8);
  zip.file(objects[2].path, wrapNative(Buffer.concat([nextHeader, stripped]), objects[2].ole));
  const docxBytes = await zip.generateAsync({ type: 'nodebuffer' });
  const inputPath = join(dir, 'mixed-errors.docx');
  await writeFile(inputPath, docxBytes);

  const summary = await runSkill(['inspect', inputPath, '--summary']);
  assert.equal(summary.equationCount, 3);
  assert.equal(summary.errorCount, 2);
  assert.equal(summary.parseErrorCount, 1);
  assert.equal(summary.previewErrorCount, 0);
  assert.equal(summary.typographyErrorCount, 1);

  const errorsOnly = await runSkill(['inspect', inputPath, '--errors-only']);
  assert.equal(errorsOnly.totalCount, 2);
  assert.deepEqual(errorsOnly.equations.map(item => item.index), [1, 2]);
  assert.ok(errorsOnly.equations[0].parseError);
  assert.equal(errorsOnly.equations[0].previewError, null);
  assert.equal(errorsOnly.equations[0].typographyError, null);
  assert.equal(errorsOnly.equations[1].parseError, null);
  assert.equal(errorsOnly.equations[1].previewError, null);
  assert.match(errorsOnly.equations[1].typographyError, /EQN_PREFS/);
  assert.equal(errorsOnly.equations[1].error, errorsOnly.equations[1].typographyError);
});
