import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { auditDocx } from '../src/document-audit.mjs';
import { createDocx, inspectDocx, NS, replaceDocxEquation } from '../src/document.mjs';
import { migrateTex, exportTex } from '../src/tex-docx-migrate.mjs';

const paper = String.raw`\documentclass{article}
\usepackage{amsmath}
\begin{document}
\section{研究方法 Methods}
如式~\eqref{eq:mass_a} 和 \ref{eq:mass_a}，见 \eqref{eq:B}。
An \textbf{important \emph{result}} for $x_i$ and \(y^2\). % $ignored$ \eqref{missing}
\subsection{模型 Model}
\begin{equation}
 E=mc^2 \label{eq:mass_a}
\end{equation}
\begin{equation*}u+v=0\end{equation*}
\begin{align}
 A&=\begin{bmatrix}1&2\\3&4\end{bmatrix} \label{eq:matrix}\\[3pt]
 x&=Ay \notag\\
 B&=A^2\label{eq:B}
\end{align}
\begin{align*}v&=a+b\\w&=a-b\end{align*}
\subsubsection{Results}
\begin{gather}
  p=1 \\ q=2 \label{eq:final}
\end{gather}
\[ \frac{a}{b} \]
\begin{itemize}
\item 第一项 $p$.
\item Compare \eqref{eq:final}.
\end{itemize}
\begin{enumerate}\item First\item Second\end{enumerate}
\end{document}`;

const utf8 = { encoding: 'utf8', timeout: 30000 };
const command = fileURLToPath(new URL('../bin/equationlab', import.meta.url));
async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'equationlab-migrate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('bilingual manuscript maps each numbered row, nested matrices and forward references before rendering', async () => {
  const preview = await migrateTex(paper, { dryRun: true });
  assert.equal(preview.buffer, undefined);
  assert.deepEqual(preview.summary, { sections: 3, inlineEquations: 3, displayEquations: 9,
    numberedEquations: 5, labels: 4, references: 4, unresolvedReferences: 0 });
  assert.deepEqual(preview.labels.map(l => [l.label, l.number]), [['eq:mass_a', 1], ['eq:matrix', 2], ['eq:B', 3], ['eq:final', 5]]);
  const { buffer, labels, references, warnings } = await migrateTex(paper);
  assert.deepEqual(labels, preview.labels);
  assert.deepEqual(references, preview.references);
  assert.deepEqual(warnings, []);
  const { objects, doc, zip } = await inspectDocx(buffer);
  assert.equal(objects.length, 12);
  assert.ok(objects.every(o => o.progId === 'Equation.DSMT4' && o.nativeSha256 && o.latex && !o.parseError && !o.previewError));
  assert.equal(objects[0].wordPreview.inline, true);
  assert.match(objects[4].latex, /\\begin\{matrix\}1&2\\\\3&4/);
  assert.deepEqual(objects.filter(o => o.layout.bookmarkName).map(o => o.layout.numberText), ['1', '(2)', '(3)', '(4)', '(5)']);
  for (const { index, bookmark } of labels) {
    assert.match(bookmark, /^[A-Za-z]\w{0,39}$/);
    assert.equal(objects[index].layout.mode, 'numbered-right');
    assert.equal(objects[index].layout.bookmarkName, bookmark);
    const p = objects[index].element.parentNode.parentNode.parentNode;
    assert.match(p.toString(), /<w:tab w:val="right"/);
  }
  assert.equal(doc.getElementsByTagNameNS(NS.w, 'numPr').length, 4);
  assert.ok(zip.file('word/numbering.xml'));
  assert.match(doc.toString(), /<w:b\/><w:i\/>/);
  const audit = await auditDocx(buffer);
  assert.deepEqual(audit.references.map(r => r.bookmark), references.map(r => r.bookmark));
  assert.deepEqual(audit.references.map(r => r.cachedText), ['1', '1', '(3)', '(5)']);
  assert.ok(audit.references.every(r => r.state === 'resolved' && r.targetId));
});

test('TeX round trip preserves document order, editable formulas, label keys and both REF forms', async () => {
  const first = await migrateTex(paper);
  const { source, warnings } = await exportTex(first.buffer);
  assert.deepEqual(warnings, []);
  assert.match(source, /\\documentclass\[UTF8,fontset=fandol\]\{ctexart\}/);
  assert.match(source, /\\section\{研究方法 Methods\}/);
  assert.match(source, /\\eqref\{eq:mass_a\} 和 \\ref\{eq:mass_a\}/);
  assert.match(source, /\\begin\{align\}[\s\S]*\\notag[\s\S]*\\end\{align\}/);
  for (const env of ['equation*', 'align*', 'gather', 'enumerate', 'itemize']) assert.ok(source.includes(`\\begin{${env}}`));
  assert.doesNotMatch(source, /(?:EL_Tex_|MACROBUTTON|EquationLab|ignored|\\mt[a-z]+)/);
  const again = await migrateTex(source);
  assert.deepEqual(again.summary, first.summary);
  assert.deepEqual(again.labels, first.labels);
  assert.deepEqual(again.references, first.references);
  const formulas = async bytes => (await inspectDocx(bytes)).objects.map(o => [o.latex, o.layout.mode, o.layout.numberText]);
  assert.deepEqual(await formulas(again.buffer), await formulas(first.buffer));
});

test('Markdown headings, lists, emphasis, literal code and labelled displays survive both formats', async () => {
  const source = [
    '# 数值实验', 'A **bold** result & *error* < 5% at $t=0$. `$code$`', '',
    '## Trial', '- One', '- Two', '### Data', '1. First', '2. Next',
    '$$', 'a=1\\label{eq:trial}', '$$', 'See \\eqref{eq:trial}.', '',
    '```tex', '\\begin{equation}x\\end{equation}', '```', '', '$$ b=2 $$',
  ].join('\n');
  const first = await migrateTex(source, { format: 'markdown' });
  assert.equal(first.summary.sections, 3);
  assert.equal(first.summary.inlineEquations, 1);
  assert.equal(first.summary.displayEquations, 2);
  assert.equal(first.summary.numberedEquations, 1);
  const md = (await exportTex(first.buffer, { format: 'markdown' })).source;
  assert.match(md, /# 数值实验[\s\S]*\*\*bold\*\* result & \*error\* < 5%/);
  assert.match(md, /- One\n- Two/);
  assert.match(md, /1\. First\n2\. Next/);
  assert.ok(md.includes('`$code$`'));
  assert.match(md, /\\eqref\{eq:trial\}/);
  assert.deepEqual((await migrateTex(md, { format: 'markdown', dryRun: true })).summary, first.summary);
  const { source: tex } = await exportTex(first.buffer);
  assert.match(tex, /\\textbf\{bold\} result \\& \\textit\{error\} < 5\\%/);
});

test('dangling references are reported, remain visible, and never become false Word targets', async () => {
  const source = String.raw`See \eqref{eq:none} and \ref{eq:other}. \begin{equation*}x\end{equation*}`;
  const dry = await migrateTex(source, { dryRun: true });
  const result = await migrateTex(source);
  assert.deepEqual(dry.warnings, result.warnings);
  assert.equal(result.summary.unresolvedReferences, 2);
  assert.ok(result.warnings.some(w => w.includes('eq:none')));
  assert.equal((await auditDocx(result.buffer)).references.length, 0);
  assert.match((await exportTex(result.buffer)).source, /See \\eqref\{eq:none\} and \\ref\{eq:other\}/);
});

test('dry run still inventories a manuscript larger than the DOCX writer capacity', async () => {
  const source = 'Test $x$. '.repeat(501);
  const { warnings, summary } = await migrateTex(source, { dryRun: true });
  assert.equal(summary.inlineEquations, 501);
  assert.ok(warnings.some(w => w.includes('500')));
  await assert.rejects(migrateTex(source), /500/);
});

test('escaped delimiters, comments, punctuation, chapter-free prose and invalid inputs', async () => {
  const text = String.raw`Price \$5, 90\% \& \#1 \_test\_ % ignored $x$
and \textit{more}.`;
  const { buffer, summary } = await migrateTex(text);
  assert.equal(summary.inlineEquations, 0);
  assert.match((await exportTex(buffer)).source, /Price \\\$5, 90\\% \\& \\#1 \\_test\\_/);
  for (const [source, re] of [
    ['Bad $x', /Missing/], ['\\begin{equation}x\\end{align}', /Mismatched/],
    ['\\begin{equation}x\\label{eq:a}\\end{equation}'.repeat(2), /Duplicate/],
    ['\\eqref{unsafe\\command}', /Invalid equation label/],
  ]) await assert.rejects(migrateTex(source, { dryRun: true }), re);
});

test('export follows current native content and split complex REF instructions after Word edits', async () => {
  const input = String.raw`\begin{equation}x=1\label{eq:one}\end{equation}Before \eqref{eq:one} after.`;
  const first = await migrateTex(input);
  const bytes = await replaceDocxEquation(first.buffer, 0, 'y=3');
  const { zip, mainPart } = await inspectDocx(bytes);
  const xml = await zip.file(mainPart).async('string');
  const key = first.labels[0].bookmark;
  zip.file(mainPart, xml.replace('Before ', 'Edited ').replace(/<w:fldSimple w:instr="REF [\s\S]*?<\/w:fldSimple>/,
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> RE</w:instrText></w:r><w:r><w:instrText>F "${key.toUpperCase()}" \\h</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>stale</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`));
  const { source } = await exportTex(await zip.generateAsync({ type: 'nodebuffer' }));
  assert.match(source, /y=3 \\label\{eq:one\}/);
  assert.match(source, /Edited \\eqref\{eq:one\} after\./);
  assert.doesNotMatch(source, /x=1|stale|Before/);
});

test('existing MathType and Equation Lab packages need no migration metadata', async () => {
  for (const numberingFamily of ['mathtype', 'equationlab']) {
    const buffer = await createDocx([{ latex: 'x=2', layout: { mode: 'numbered-left', numberFormat: '(#C1.#E1)' } }],
      { fragment: true, numberingFamily, references: [{ target: 0, prefix: 'See ' }] });
    const { source } = await exportTex(buffer);
    const key = source.match(/\\label\{([^}]+)\}/)?.[1];
    assert.ok(key);
    assert.ok(source.includes(`See \\eqref{${key}}`));
    assert.ok(source.includes('\\tag{1.1}'));
    assert.doesNotMatch(source, /SEQ |MTPlaceRef|MACROBUTTON/);
    const again = await migrateTex(source);
    assert.equal((await inspectDocx(again.buffer)).objects[0].layout.numberText, '(1.1)');
    assert.equal((await auditDocx(again.buffer)).references[0].state, 'resolved');
  }
});

test('Word additions in a numbered paragraph remain in order without field caches or duplicate parentheses', async () => {
  const original = String.raw`\section*{Introduction}
See \ref{eq:first} and \eqref{eq:first}.
\begin{equation}x=1\label{eq:first}\end{equation}`;
  const { buffer } = await migrateTex(original);
  const { zip, mainPart } = await inspectDocx(buffer);
  const xml = await zip.file(mainPart).async('string');
  zip.file(mainPart, xml.replace('<w:r><w:tab/></w:r>', '<w:r><w:t>Before</w:t><w:tab/></w:r>')
    .replace('</w:p><w:sectPr>', '<w:r><w:t>After</w:t></w:r></w:p><w:sectPr>'));
  const { source } = await exportTex(await zip.generateAsync({ type: 'nodebuffer' }));
  assert.match(source, /\\section\*\{Introduction\}/);
  assert.match(source, /Before\s+\\begin\{equation\}\s+x=1 \\label\{eq:first\}\s+\\end\{equation\}\s+After/);
});

test('Markdown math fences keep align rows, nested matrices and chapter tags independent of the automatic counter', async () => {
  const source = String.raw`$$
\begin{align}
 A&=\begin{pmatrix}1\\2\end{pmatrix}\tag{2.3}\label{eq:chapter}\\
 x&=3 \label{eq:auto}
\end{align}
$$
See \eqref{eq:chapter} and \ref{eq:auto}.`;
  const { buffer, summary } = await migrateTex(source, { format: 'markdown' });
  assert.equal(summary.displayEquations, 2);
  assert.deepEqual((await inspectDocx(buffer)).objects.map(o => o.layout.numberText), ['(2.3)', '1']);
  assert.match((await exportTex(buffer)).source, /\\tag\{2\.3\} \\label\{eq:chapter\}/);
  assert.deepEqual((await auditDocx(buffer)).references.map(r => r.cachedText), ['(2.3)', '1']);
});

test('CLI dry run writes nothing and both directions refuse to overwrite any file', async t => {
  const dir = await workspace(t);
  const input = join(dir, '学位论文.tex'), out = join(dir, 'copy.docx'), dest = join(dir, 'new.tex');
  await writeFile(input, paper);
  function cli(args, status = 0) {
    const result = spawnSync(process.execPath, [command, ...args], utf8);
    assert.equal(result.status, status, result.stderr);
    if (!status) return JSON.parse(result.stdout);
  }
  const dry = cli(['migrate-tex', input, '--dry-run', '--out', out]);
  assert.deepEqual(await readdir(dir), ['学位论文.tex']);
  const result = cli(['migrate-tex', input, '--out', out]);
  assert.deepEqual(dry.labels, result.labels);
  cli(['migrate-tex', input, '--out', out], 3);
  cli(['export-tex', out, '--out', input], 3);
  assert.equal(await readFile(input, 'utf8'), paper);
  const exported = cli(['export-tex', out, '--out', dest]);
  assert.equal(exported.sourceSha256, result.outputSha256);
  assert.match(await readFile(dest, 'utf8'), /\\label\{eq:matrix\}/);
});

test('stdio MCP migrates and exports in order and requires a new destination', async t => {
  const dir = await workspace(t);
  const input = join(dir, 'study.md'), doc = join(dir, 'study.docx'), out = join(dir, 'result.md');
  await writeFile(input, '# Title\n\nTest $x$.');
  const messages = [
    { method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { method: 'notifications/initialized' },
    ...[['migrate_tex', { input }], ['migrate_tex', { input, dryRun: true }],
      ['migrate_tex', { input, out: doc }], ['export_tex', { input: doc, out }]]
      .map(([name, args]) => ({ method: 'tools/call', params: { name: 'equationlab_' + name, arguments: args } })),
  ].map((request, i) => JSON.stringify({ jsonrpc: '2.0', id: i === 1 ? undefined : i, ...request })).join('\n') + '\n';
  const result = spawnSync(process.execPath, [command, 'mcp'], { ...utf8, input: messages });
  assert.equal(result.status, 0, result.stderr);
  const [, invalid, preview, created, exported] = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(invalid.error.code, -32602);
  assert.equal(preview.result.structuredContent.summary.inlineEquations, 1);
  assert.equal(created.result.structuredContent.output, doc);
  assert.equal(exported.result.structuredContent.output, out);
  assert.match(await readFile(out, 'utf8'), /# Title\n\nTest \$x\$\./);
});
