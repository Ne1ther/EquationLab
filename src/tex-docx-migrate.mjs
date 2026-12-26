import JSZip from 'jszip';
import { XMLSerializer } from '@xmldom/xmldom';
import { createDocx, hash, inspectDocx, NS } from './document.mjs';
import { asciiLower, parseDocxXml, readBoundedPart, resolveDocxPart, docxPartLookup } from './document-audit.mjs';
import { equationReference } from './layout.mjs';
import { publicEquationLatex } from './public-latex.mjs';
import { JSON_BYTES } from './bounded-input.mjs';

const sections = ['section', 'subsection', 'subsubsection'];
const labelPattern = /^[\p{L}\p{N}_.:+/-]{1,256}$/u;
const xml = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const word = (node, name) => node?.namespaceURI === NS.w && node.localName === name;
const child = (node, name) => Array.from(node?.childNodes ?? []).find(n => word(n, name));
const value = (node, attr = 'val') => node?.getAttributeNS(NS.w, attr);
const elements = (node, name) => Array.from(node.getElementsByTagNameNS(NS.w, name));

function checkLabel(label) {
  if (!labelPattern.test(label)) throw Error(`Invalid equation label: ${label.slice(0, 80)}`);
  return label;
}

function groupEnd(text, start) {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i;
  }
  throw Error(`Unclosed group at offset ${start - 1}`);
}

// Delimiters inside a brace group or a nested matrix never terminate a row.
// Return the source offset so the prose scanner can resume on the same line.
function readMath(source, start, opening, env) {
  const inline = opening === '$' || opening === '\\(';
  const close = env ? `\\end{${env}}` : ({ '$': '$', '$$': '$$', '\\(': '\\)', '\\[': '\\]' })[opening];
  const rows = [], stack = [];
  let row = start, depth = 0;
  const tokens = /\\(?:begin|end)\{([^{}]+)\}|\\\\\*?(?:\s*\[[^\]\n]*\])?|\\.|[{}$]/g;
  tokens.lastIndex = start;
  for (let m; (m = tokens.exec(source));) {
    const token = m[0];
    if (!depth && !stack.length && source.startsWith(close, m.index)) {
      const last = source.slice(row, m.index).trim();
      if (last) rows.push(last);
      if (!rows.length) throw Error(`Empty math at offset ${start}`);
      return { inline, rows, end: m.index + close.length };
    }
    if (m[1]) {
      if (token.startsWith('\\begin')) stack.push(m[1]);
      else if (stack.pop() !== m[1]) throw Error(`Mismatched ${token} at offset ${m.index}`);
    } else if (token === '{') depth++;
    else if (token === '}') depth--;
    else if (!depth && !stack.length && token.startsWith('\\\\') && /^(align|gather)$/.test(env)) {
      rows.push(source.slice(row, m.index).trim());
      row = tokens.lastIndex;
    }
  }
  throw Error(`Missing ${close} after offset ${start}`);
}

function displayRow(source, env, first) {
  let label, tag, suppressed = false;
  let latex = source.replace(/\\(?:label\s*\{([^{}]*)\}|(notag|nonumber)\b)/g, (_, key, hide) => {
    if (hide) suppressed = true;
    else {
      if (label) throw Error('Multiple labels on one equation row');
      label = checkLabel(key.trim());
    }
    return '';
  }).replace(/\\tag\s*\{([^{}]*)\}/g, (_, number) => {
    // A Word chapter number such as 2.3 exports as an explicit amsmath tag.
    // Keep its prefix and let the final decimal component remain a live SEQ.
    if (tag || !/^(?:\d+[.-])*[1-9]\d*$/.test(number) || number.length > 64 || Number(number.split(/[.-]/).at(-1)) > 32767) {
      throw Error('Expected one numeric equation tag such as \\tag{2.3}');
    }
    tag = number;
    return '';
  }).trim();
  if (!latex) throw Error('Empty equation row');
  if (/\\tag\*/.test(latex) || (tag && suppressed)) throw Error('Unsupported explicit equation tag');
  const numbered = Boolean(tag || env && !env.endsWith('*') && !suppressed);
  if (env === 'align' || env === 'align*') latex = `\\begin{aligned}${latex}\\end{aligned}`;
  if (env === 'gather*') latex = `\\begin{gathered}${latex}\\end{gathered}`;
  return { type: 'display', latex, env, first, numbered, label, tag };
}

function parseSource(text, format, warnings) {
  const md = format === 'markdown';
  if (!md) {
    // An escaped percent is text. A TeX comment also consumes the line break.
    text = text.replace(/\\[\\%]|%[^\n]*(?:\n|$)/g, match => match[0] === '%' ? '' : match);
    const body = /\\begin\s*\{document\}/.exec(text);
    if (body) {
      text = text.slice(body.index + body[0].length);
      const end = /\\end\s*\{document\}/.exec(text);
      if (!end) throw Error('Missing \\end{document}');
      text = text.slice(0, end.index);
    }
  }
  const blocks = [], lists = [], unknown = new Set();
  let paragraph, listId = 0;
  function flush() {
    if (paragraph?.runs.length) {
      const runs = paragraph.runs;
      if (runs[0].type === 'text') runs[0].text = runs[0].text.trimStart();
      if (runs.at(-1).type === 'text') runs.at(-1).text = runs.at(-1).text.trimEnd();
      paragraph.runs = runs.filter(run => run.type !== 'text' || run.text);
      if (paragraph.runs.length) blocks.push(paragraph);
    }
    paragraph = null;
  }
  function add(run, style) {
    paragraph ??= { type: 'paragraph', runs: [] };
    const prev = paragraph.runs.at(-1);
    if (run.type === 'text' && prev?.type === 'text' && prev.style === style) prev.text += run.text;
    else paragraph.runs.push({ ...run, style });
  }
  function scan(source, style = 0, depth = 0) {
    if (depth > 64) throw Error('Too many nested text styles');
    const marker = /^(?:[ \t]{0,3})(?:(#{1,3})[ \t]+|([-+*]|\d+[.)])[ \t]+|(`{3,}|~{3,})[^\n]*\n?)/my;
    const tex = /\\(?:(subsubsection|subsection|section)(\*)?(?:\[[^\]\n]*\])?\s*\{|(textbf|textit|emph)\s*\{|(eqref|ref|label)\s*\{([^{}]*)\}|(begin|end)\{(enumerate|itemize)\}|(item|par)\b|(textbackslash|textasciicircum|textasciitilde)\{\}|([A-Za-z]+)|(.))/y;
    const math = /\$\$?|\\\(|\\\[|\\begin\{(equation\*?|align\*?|gather\*?)\}/y;
    const plain = md ? /[^\n\\$`*_]+/y : /[^\n\\$~]+/y;
    const newline = /\n(?:[ \t]*\n)*/y;
    for (let i = 0; i < source.length;) {
      const at = re => { re.lastIndex = i; return re.exec(source); };
      const literal = s => add({ type: 'text', text: s }, style);
      let m;
      if (!depth && md && (m = at(marker))) {
        flush();
        i = marker.lastIndex;
        if (m[3]) {
          const close = new RegExp(`^ {0,3}${m[3][0]}{${m[3].length},}[ \\t]*$`, 'gm');
          close.lastIndex = i;
          const end = close.exec(source);
          const code = source.slice(i, end?.index ?? source.length).replace(/\n$/, '');
          blocks.push({ type: 'code', runs: [{ type: 'text', text: code }] });
          i = end ? close.lastIndex : source.length;
        } else if (m[1]) paragraph = { type: 'heading', level: m[1].length, runs: [] };
        else {
          const list = /\d/.test(m[2]) ? 'enumerate' : 'itemize';
          const prior = blocks.at(-1);
          paragraph = { type: 'item', list, listId: prior?.list === list ? prior.listId : ++listId, runs: [] };
        }
        continue;
      }
      if ((m = at(newline))) {
        if (!depth && (m[0].length > 1 || md && ['item', 'heading'].includes(paragraph?.type))) flush();
        else if (paragraph) literal(' ');
        i = newline.lastIndex;
        continue;
      }
      if ((m = at(math))) {
        let env = m[1];
        let { inline, rows, end } = readMath(source, math.lastIndex, m[0], env);
        if (inline) add({ type: 'inline', latex: rows[0] }, style);
        else {
          if (depth) throw Error('Display math inside inline formatting');
          flush();
          if (md && !env) {
            const nested = /^\\begin\{(equation\*?|align\*?|gather\*?)\}/.exec(rows[0]);
            if (nested) {
              const inner = readMath(rows[0], nested[0].length, nested[0], nested[1]);
              if (inner.end === rows[0].length) {
                env = nested[1];
                rows = inner.rows;
              }
            }
          }
          for (const [n, row] of rows.entries()) blocks.push(displayRow(row, env, n === 0));
        }
        i = end;
        continue;
      }
      if ((m = at(tex))) {
        i = tex.lastIndex;
        const [, heading, star, emphasis, ref, key, action, list, boundary, symbol, command, escaped] = m;
        if (heading || emphasis) {
          const end = groupEnd(source, i);
          if (heading) {
            if (depth) throw Error('Nested heading');
            flush();
            paragraph = { type: 'heading', level: sections.indexOf(heading) + 1, star: !!star, runs: [] };
          }
          scan(source.slice(i, end), emphasis ? style | (emphasis === 'textbf' ? 1 : 2) : style, depth + 1);
          if (heading) flush();
          i = end + 1;
        } else if (ref === 'label') {
          const last = blocks.at(-1);
          if (last?.type === 'display' && !paragraph?.runs.some(run => run.type !== 'text' || run.text.trim())) {
            if (last.label) throw Error('Multiple labels on one equation row');
            last.label = checkLabel(key.trim());
          } else warnings.push(`Skipped non-equation label: ${key}`);
        } else if (ref) add({ type: 'reference', kind: ref, label: checkLabel(key.trim()) }, style);
        else if (action || boundary) {
          flush();
          if (action === 'begin') lists.push({ list, listId: ++listId });
          if (action === 'end' && lists.pop()?.list !== list) throw Error(`Mismatched ${m[0]}`);
          if (boundary === 'item') {
            if (!lists.length) throw Error('\\item outside a list');
            paragraph = { type: 'item', ...lists.at(-1), runs: [] };
          }
        } else if (symbol) literal(({ textbackslash: '\\', textasciicircum: '^', textasciitilde: '~' })[symbol]);
        else if (escaped && (md || '%#&_{}$ \\'.includes(escaped))) literal(escaped === '\\' ? '\n' : escaped);
        else {
          if (command) unknown.add(command);
          literal(m[0]);
        }
        continue;
      }
      if (md && '`*_'.includes(source[i])) {
        const c = source[i], length = source[i + 1] === c ? 2 : 1;
        const end = source.indexOf(c.repeat(length), i + length);
        if (end > i + length && (c !== '_' || !/\w/.test(source[i - 1] ?? ''))) {
          const inner = source.slice(i + length, end);
          if (c === '`') add({ type: 'code', text: inner }, style);
          else scan(inner, style | (length === 2 ? 1 : 2), depth + 1);
          i = end + length;
          continue;
        }
      }
      if ((m = at(plain))) {
        literal(m[0].replace(/[ \t]+/g, ' '));
        i = plain.lastIndex;
      } else {
        literal(source[i] === '~' ? '\u00a0' : source[i]);
        i++;
      }
    }
  }
  scan(text);
  flush();
  if (lists.length) throw Error('Unclosed list');
  for (const command of unknown) warnings.push(`Preserved unsupported command as text: \\${command}`);
  return blocks;
}

function inventory(blocks, warnings) {
  const equations = [], references = [], targets = new Map(), seen = new Set();
  let sections = 0, inlineEquations = 0, numberedEquations = 0, automatic = 0;
  for (const block of blocks) {
    if (block.type === 'heading') sections++;
    for (const node of block.runs ?? [block]) {
      if (node.type === 'reference') references.push(node);
      if (!['display', 'inline'].includes(node.type)) continue;
      if (node.type === 'inline') inlineEquations++;
      node.index = equations.length;
      equations.push(node);
      if (node.label) {
        if (seen.has(node.label)) throw Error(`Duplicate equation label: ${node.label}`);
        seen.add(node.label);
        // A label on a Markdown $$ block is its only numbering signal.
        if (!node.env) node.numbered = true;
        if (!node.numbered) warnings.push(`Label on unnumbered equation: ${node.label}`);
      }
      if (node.numbered) {
        numberedEquations++;
        node.number = node.tag ?? ++automatic;
        node.bookmark = 'EL_Tex_' + hash(node.label ?? `#${numberedEquations}`).slice(0, 30);
        if (node.label) targets.set(node.label, node);
      }
    }
  }
  const mapping = ({ label, bookmark, number, index }) => ({ label, bookmark, number, index });
  const refs = references.map(ref => {
    const target = targets.get(ref.label);
    if (!target) warnings.push(`Unresolved reference: \\${ref.kind}{${ref.label}}`);
    else {
      if (ref.kind === 'ref') target.bare = true;
      ref.target = target;
    }
    return { kind: ref.kind, label: ref.label, resolved: !!target, ...(target && mapping(target)) };
  });
  const summary = { sections, inlineEquations, displayEquations: equations.length - inlineEquations,
    numberedEquations, labels: targets.size, references: refs.length, unresolvedReferences: refs.filter(r => !r.resolved).length };
  return { equations, report: { summary, labels: Array.from(targets.values(), mapping), references: refs, warnings } };
}

function textRun(text, style = 0, id = '') {
  const props = (id ? `<w:rStyle w:val="${id}"/>` : '') + (style & 1 ? '<w:b/>' : '') + (style & 2 ? '<w:i/>' : '');
  const content = xml(text).replaceAll('\n', '</w:t><w:br/><w:t xml:space="preserve">');
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${content}</w:t></w:r>`;
}

const numberText = item => item.bare ? String(item.number) : `(${item.number})`;

function referenceRun({ label, kind, target, style }) {
  if (!target) return textRun(`\\${kind}{${label}}`, style, 'ELUnresolved');
  // REF returns the entire bookmark on field update. For a target also used
  // by \ref, keep punctuation outside the SEQ bookmark and its bare REF.
  const field = equationReference(target.bookmark, { cachedText: numberText(target) });
  if (kind === 'eqref' && target.bare) return textRun('(', style, 'ELRefParen') + field + textRun(')', style, 'ELRefParen');
  return field;
}

function addLists(zip, lists) {
  if (!lists.size) return;
  const definitions = ['itemize', 'enumerate'].map((kind, i) =>
    `<w:abstractNum w:abstractNumId="${i}"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${i ? 'decimal' : 'bullet'}"/><w:lvlText w:val="${i ? '%1.' : '•'}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>`);
  const instances = Array.from(lists, ([id, kind]) =>
    `<w:num w:numId="${id}"><w:abstractNumId w:val="${kind === 'enumerate' ? 1 : 0}"/></w:num>`);
  zip.file('word/numbering.xml', `<w:numbering xmlns:w="${NS.w}">${definitions.join('')}${instances.join('')}</w:numbering>`);
}

// Only splice XML in the package just generated by createDocx. Never depend
// on prefixes, relationship IDs or serialized XML when reading a user's DOCX.
async function compose(blocks, equations, warnings, signal) {
  let counter = 0;
  const spec = equations.map(({ latex, type, numbered, number, bookmark, bare }) => {
    if (!numbered) return { latex, layout: { mode: type } };
    const equation = Number(String(number).split(/[.-]/).at(-1));
    const resetEquation = equation !== counter + 1;
    counter = equation;
    const pattern = String(number).replace(/\d+$/, '#E1');
    return { latex, layout: { mode: 'numbered-right', equation, resetEquation, bookmarkName: bookmark,
      numberFormat: bare ? pattern : `(${pattern})` } };
  });
  const bytes = await createDocx(spec, { signal, fragment: true, compactInline: true,
    onPreviewNotice: (notice, i) => warnings.push(`Equation ${i + 1}: ${notice.message ?? JSON.stringify(notice)}`) });
  const zip = await JSZip.loadAsync(bytes);
  const read = path => zip.file(path).async('string');
  const main = await read('word/document.xml');
  const doc = parseDocxXml(main);
  const serializer = new XMLSerializer();
  const paragraphs = elements(doc, 'p');
  const lists = new Map(), styles = new Set(['ELCode', 'ELRefParen', 'ELNumberParen', 'ELUnresolved']);
  const variables = [];
  const fragments = equations.map(item => {
    let p = paragraphs.shift(), marker = '';
    if (!elements(p, 'object').length) {
      marker = serializer.serializeToString(p);
      p = paragraphs.shift();
    }
    const run = elements(p, 'object')[0].parentNode;
    if (item.type === 'inline') return serializer.serializeToString(run);
    if (item.env && item.env !== 'equation') {
      const name = 'EL' + item.env.replace('*', 'Star') + (item.first ? '' : 'Next');
      styles.add(name);
      const props = child(run, 'rPr');
      const style = doc.createElementNS(NS.w, 'w:rStyle');
      style.setAttributeNS(NS.w, 'w:val', name);
      props.insertBefore(style, props.firstChild);
    }
    if (item.label && item.bookmark) variables.push(`<w:docVar w:name="${item.bookmark}" w:val="${xml(item.label)}"/>`);
    let rendered = serializer.serializeToString(p);
    if (item.bare) rendered = rendered.replace('<w:bookmarkStart ', textRun('(', 0, 'ELNumberParen') + '<w:bookmarkStart ')
      .replace(/<w:bookmarkEnd [^>]*\/>/, end => end + textRun(')', 0, 'ELNumberParen'));
    return marker + rendered;
  });
  const body = blocks.map(block => {
    if (block.type === 'display') return fragments[block.index];
    let props = '';
    if (block.type === 'heading') props = `<w:pStyle w:val="${block.star ? 'ELStar' : ''}Heading${block.level}"/>`;
    if (block.type === 'item') {
      lists.set(block.listId, block.list);
      props = `<w:pStyle w:val="${block.list === 'itemize' ? 'ListBullet' : 'ListNumber'}"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${block.listId}"/></w:numPr>`;
    }
    if (block.type === 'code') props = '<w:pStyle w:val="ELCodeBlock"/>';
    const content = block.runs.map(run => {
      if (run.type === 'inline') return fragments[run.index];
      if (run.type === 'reference') return referenceRun(run);
      return textRun(run.text, run.style, run.type === 'code' ? 'ELCode' : '');
    }).join('');
    return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${content}</w:p>`;
  }).join('');
  zip.file('word/document.xml', main.replace(/<w:body>[\s\S]*?(?=<w:sectPr>)/, () => '<w:body>' + (body || '<w:p/>')));
  const headingStyles = sections.map((_, i) =>
    `<w:style w:type="paragraph" w:styleId="Heading${i + 1}"><w:name w:val="heading ${i + 1}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:outlineLvl w:val="${i}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${36 - i * 4}"/></w:rPr></w:style>`);
  for (const level of new Set(blocks.filter(b => b.star).map(b => b.level))) {
    headingStyles.push(`<w:style w:type="paragraph" w:styleId="ELStarHeading${level}"><w:name w:val="Unnumbered Heading ${level}"/><w:basedOn w:val="Heading${level}"/></w:style>`);
  }
  const styleXml = ['Normal', 'ListBullet', 'ListNumber', 'ELCodeBlock', ...styles].map(id =>
    `<w:style w:type="${styles.has(id) ? 'character' : 'paragraph'}" w:styleId="${id}"${id === 'Normal' ? ' w:default="1"' : ''}><w:name w:val="${id}"/></w:style>`);
  zip.file('word/styles.xml', (await read('word/styles.xml')).replace('</w:styles>', [...styleXml, ...headingStyles].join('') + '</w:styles>'));
  if (variables.length) {
    const settings = await read('word/settings.xml');
    zip.file('word/settings.xml', settings.includes('</w:docVars>')
      ? settings.replace('</w:docVars>', variables.join('') + '</w:docVars>')
      : settings.replace('</w:settings>', `<w:docVars>${variables.join('')}</w:docVars></w:settings>`));
  }
  if (lists.size) {
    addLists(zip, lists);
    const rels = 'word/_rels/document.xml.rels', types = '[Content_Types].xml';
    zip.file(rels, (await read(rels)).replace('</Relationships>', `<Relationship Id="rNumbering" Type="${NS.r}/numbering" Target="numbering.xml"/></Relationships>`));
    zip.file(types, (await read(types)).replace('</Types>', '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'));
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** A dry run parses the complete input but never renders an OLE. */
export async function migrateTex(source, { format = 'tex', dryRun = false, signal } = {}) {
  if (!['tex', 'markdown'].includes(format)) throw Error('Expected tex or markdown');
  if (typeof source !== 'string' || Buffer.byteLength(source) > JSON_BYTES) throw Error('Expected up to 16 MiB of UTF-8 source');
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(source)) throw Error('Invalid control character in source');
  const warnings = [];
  const blocks = parseSource(source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'), format, warnings);
  const { equations, report } = inventory(blocks, warnings);
  if (equations.length > 500) {
    const limit = 'Equation Lab can create up to 500 equations per migration';
    if (!dryRun) throw Error(limit);
    warnings.push(limit);
  }
  if (dryRun) return { dryRun, ...report };
  const buffer = await compose(blocks, equations, warnings, signal);
  const scans = new Map();
  const { doc, objects } = await inspectDocx(buffer, { numberingScans: scans });
  if (objects.length !== equations.length) throw Error('Generated DOCX equation count changed');
  for (const [i, item] of equations.entries()) {
    const { progId, latex, parseError, previewError, layout } = objects[i];
    if (progId !== 'Equation.DSMT4' || !latex || parseError || previewError) throw Error(`Native verification failed for equation ${i + 1}`);
    if (item.numbered && (layout.bookmarkName !== item.bookmark || layout.mode !== 'numbered-right' || layout.numberText !== numberText(item))) {
      throw Error(`Number verification failed for equation ${i + 1}`);
    }
  }
  const refs = scans.get(doc).fields.filter(f => f.instruction.type === 'REF');
  const expected = report.references.filter(r => r.resolved);
  if (refs.length !== expected.length || refs.some((ref, i) => ref.instruction.target !== expected[i].bookmark)) {
    throw Error('Generated REF fields failed verification');
  }
  signal?.throwIfAborted();
  return { buffer, ...report };
}

async function wordMetadata({ mainPart, zip, objects }) {
  const lookup = docxPartLookup(zip);
  const rels = objects.find(o => o.mainDocument)?.rels;
  const links = Array.from(rels?.getElementsByTagNameNS(NS.rels, 'Relationship') ?? []);
  async function metadata(name) {
    const link = links.find(n => n.getAttribute('Type') === NS.r + '/' + name);
    if (link?.getAttribute('TargetMode') === 'External') return null;
    const path = link ? resolveDocxPart(link.getAttribute('Target'), mainPart) : `word/${name}.xml`;
    const file = zip.file(lookup(path));
    return file ? parseDocxXml(await readBoundedPart(file, 'string')) : null;
  }
  const labels = new Map(), lists = new Map();
  const settings = await metadata('settings');
  if (settings) for (const v of elements(settings, 'docVar')) {
    const name = value(v, 'name') ?? '', label = value(v);
    if (/^EL_Tex_/i.test(name) && label && labelPattern.test(label)) labels.set(asciiLower(name), label);
  }
  const numbering = await metadata('numbering');
  if (numbering) {
    const formats = new Map(elements(numbering, 'abstractNum').map(n =>
      [value(n, 'abstractNumId'), value(child(child(n, 'lvl'), 'numFmt'))]));
    for (const n of elements(numbering, 'num')) {
      lists.set(value(n, 'numId'), formats.get(value(child(n, 'abstractNumId'))) === 'bullet' ? 'itemize' : 'enumerate');
    }
  }
  return { labels, lists };
}

const deleted = n => word(n, 'del') || word(n, 'moveFrom');
function hasDeletedAncestor(node) {
  for (let n = node; n; n = n.parentNode) if (deleted(n)) return true;
  return false;
}

function wordEquations(objects, scan, labels, warnings) {
  const byNode = new Map(), byBookmark = new Map(), used = new Set();
  const targets = new Map();
  const referenced = new Set(scan.fields.filter(f => f.instruction.type === 'REF').map(f => asciiLower(f.instruction.target ?? '')));
  for (const b of scan.bookmarks) {
    if (!b.name || b.end === null || b.location.paragraph !== b.endParagraph || scan.index.hasObject(b) || hasDeletedAncestor(b.node)) continue;
    const staticNumber = referenced.has(asciiLower(b.name)) && /^\(?\d+(?:[.-]\d+)*\)?$/.test(b.cachedText.trim());
    if (staticNumber || scan.index.fieldsInside(b).some(f => f.instruction.type === 'SEQ' && !f.instruction.hidden)) {
      const p = b.location.paragraph;
      targets.set(p, targets.has(p) ? null : b);
    }
  }
  for (const object of objects) {
    if (!object.mainDocument || hasDeletedAncestor(object.element)) continue;
    if (!object.latex && !object.previewLatex) throw Error(`Cannot export native equation ${object.index}: ${object.previewError ?? object.parseError}`);
    if (!object.latex) warnings.push(`Used preview LaTeX for protected equation ${object.index}`);
    let latex = publicEquationLatex(object.latex || object.previewLatex).trim()
      .replace(/\\textcolor\{#([a-f0-9]{6})\}/gi, '\\textcolor[HTML]{$1}');
    const { layout, element } = object;
    const paragraph = scan.index.objectByNode.get(element).location.paragraph;
    const fallback = scan.index.objectCounts.get(paragraph) === 1 ? targets.get(paragraph) : null;
    const bookmark = layout.bookmarkName || fallback?.name;
    const numbered = layout.mode.startsWith('numbered-') || !!bookmark;
    const style = value(child(child(element.parentNode.parentNode, 'rPr'), 'rStyle'));
    const group = /^EL(align|gather|equation)(Star)?(Next)?$/.exec(style);
    const env = group ? group[1] + (group[2] ? '*' : '') : numbered ? 'equation' : undefined;
    if (group?.[1] === 'align') latex = latex.replace(/^\\begin\{aligned\}([\s\S]*)\\end\{aligned\}$/, '$1');
    if (env === 'gather*') latex = latex.replace(/^\\begin\{gathered\}([\s\S]*)\\end\{gathered\}$/, '$1');
    const number = (layout.numberText || fallback?.cachedText || '').trim();
    const equation = { latex, env, first: !group?.[3], numbered, number, bookmark, mode: layout.mode };
    if (bookmark) {
      const key = asciiLower(bookmark);
      if (byBookmark.has(key)) throw Error(`Ambiguous numbering bookmark: ${bookmark}`);
      // Labels are metadata only. Always read the formula and its target from
      // the current OLE and field stream, including after an edit in Word.
      let label = labels.get(key);
      if (!label && (!key.startsWith('el_tex_') || referenced.has(key))) {
        label = 'eq:' + (labelPattern.test(bookmark) && bookmark.length < 250 ? bookmark : hash(bookmark).slice(0, 20));
      }
      if (label && used.has(label)) throw Error(`Duplicate equation label: ${label}`);
      if (label) used.add(label);
      equation.label = label;
      byBookmark.set(key, equation);
    }
    byNode.set(element, equation);
  }
  return { byNode, byBookmark };
}

function paragraphRuns(p, fields, equations, warnings) {
  const runs = [];
  let skipUntil, numberId;
  function visit(node, style = 0, id) {
    if (node.nodeType !== 1 || deleted(node) || word(node, 'pPr') || word(node, 'rPr') || word(node, 'p')) return;
    if (word(node, 'bookmarkStart') && equations.byBookmark.has(asciiLower(value(node, 'name') ?? ''))) {
      numberId = value(node, 'id');
      return;
    }
    if (numberId != null) {
      if (word(node, 'bookmarkEnd') && value(node, 'id') === numberId) numberId = null;
      else for (let n = node.firstChild; n; n = n.nextSibling) visit(n, style, id);
      return;
    }
    if (skipUntil) {
      if (node === skipUntil) skipUntil = null;
      else for (let n = node.firstChild; n; n = n.nextSibling) visit(n, style, id);
      return;
    }
    const field = fields.get(node);
    if (field && field.instruction.type === 'REF') {
      const name = field.instruction.target ?? '';
      const target = equations.byBookmark.get(asciiLower(name));
      if (target?.label) {
        const parens = runs.at(-1)?.type === 'paren' && runs.at(-1).text === '(';
        if (parens) runs.pop();
        const kind = parens || /^\(.*\)$/.test(target.number) || !target.number ? 'eqref' : 'ref';
        runs.push({ type: 'reference', kind, label: target.label, style });
      } else {
        warnings.push(`Unresolved Word REF: ${name}`);
        runs.push({ type: 'text', text: field.cachedText || '??', style });
      }
      if (!field.simple) skipUntil = field.endNode;
      return;
    }
    if (word(node, 'r')) {
      const props = child(node, 'rPr');
      const enabled = name => child(props, name) && !/^(0|off|false)$/i.test(value(child(props, name)));
      if (enabled('vanish') || enabled('specVanish')) return;
      style = (enabled('b') ? 1 : 0) | (enabled('i') ? 2 : 0);
      id = value(child(props, 'rStyle'));
      if (id === 'ELNumberParen') return;
    }
    if (word(node, 'object')) {
      const equation = equations.byNode.get(node.getElementsByTagNameNS(NS.o, 'OLEObject')[0]);
      if (equation) runs.push({ type: 'inline', equation, style });
      return;
    }
    if (word(node, 't') || word(node, 'br') || word(node, 'tab') || word(node, 'cr')) {
      const text = word(node, 't') ? node.textContent : word(node, 'tab') ? '\t' : '\n';
      const unresolved = id === 'ELUnresolved' && /^\\(eqref|ref)\{([^{}]+)\}$/.exec(text);
      if (unresolved && labelPattern.test(unresolved[2])) {
        warnings.push(`Unresolved reference: ${text}`);
        runs.push({ type: 'reference', kind: unresolved[1], label: unresolved[2], style });
      } else if (id === 'ELRefParen') {
        if (text !== ')' || runs.at(-1)?.type !== 'reference') runs.push({ type: 'paren', text, style });
      } else {
        const prior = runs.at(-1);
        if (prior?.type === 'text' && prior.style === style && id !== 'ELCode') prior.text += text;
        else runs.push({ type: id === 'ELCode' ? 'code' : 'text', text, style });
      }
      return;
    }
    for (let n = node.firstChild; n; n = n.nextSibling) visit(n, style, id);
  }
  for (let n = p.firstChild; n; n = n.nextSibling) visit(n);
  if (skipUntil || numberId != null) throw Error('A number or REF field crosses a paragraph boundary');
  return runs;
}

function wordBlocks(doc, scan, equations, lists, warnings) {
  const fields = new Map(scan.fields.map(f => [f.node, f]));
  const blocks = [];
  let count = 0;
  for (const p of elements(doc, 'p')) {
    if (hasDeletedAncestor(p)) continue;
    const props = child(p, 'pPr'), style = value(child(props, 'pStyle')) ?? '';
    const runs = paragraphRuns(p, fields, equations, warnings);
    const formulas = runs.filter(r => r.type === 'inline');
    count += formulas.length;
    const equation = formulas.length === 1 && formulas[0].equation;
    const centered = value(child(props, 'jc')) === 'center' && !runs.some(r => r.type !== 'inline' && (r.type !== 'text' || r.text.trim()));
    if (equation && (equation.numbered || equation.mode === 'display' || centered)) {
      // Typing before or after an equation in Word keeps the same paragraph.
      // Only the number range belongs to the display, never adjacent prose.
      const index = runs.indexOf(formulas[0]);
      const surrounding = parts => {
        if (parts.some(r => r.type !== 'text' || r.text.trim())) blocks.push({ type: 'paragraph', runs: parts });
      };
      surrounding(runs.slice(0, index));
      blocks.push({ type: 'display', ...equation });
      surrounding(runs.slice(index + 1));
      continue;
    }
    if (!runs.some(r => r.type !== 'text' || r.text.trim())) continue;
    const heading = /^(ELStar)?(?:Heading|标题)\s*([123])$/i.exec(style);
    const listId = value(child(child(props, 'numPr'), 'numId'));
    if (heading) blocks.push({ type: 'heading', level: Number(heading[2]), star: !!heading[1], runs });
    else if ((listId && listId !== '0') || /^List(Bullet|Number)/i.test(style)) {
      const list = lists.get(listId) ?? (/Number/i.test(style) ? 'enumerate' : 'itemize');
      blocks.push({ type: 'item', list, listId, runs });
    } else blocks.push({ type: style === 'ELCodeBlock' ? 'code' : 'paragraph', runs });
  }
  if (count !== equations.byNode.size) throw Error('Could not locate all native equations in the document body');
  return blocks;
}

const escapeTex = text => text.replace(/[\\{}%$#&_~^\u00a0\n]/g, c => ({
  '\\': '\\textbackslash{}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}',
  '\u00a0': '~', '\n': '\\\\\n'
})[c] ?? '\\' + c);

function sourceRun(run, md) {
  let text;
  if (run.type === 'inline') text = `$${run.equation.latex}$`;
  else if (run.type === 'reference') text = `\\${run.kind}{${run.label}}`;
  else if (run.type === 'code') text = md ? '`' + run.text + '`' : `\\texttt{${escapeTex(run.text)}}`;
  else text = md ? run.text.replace(/[\\$*_`]/g, '\\$&') : escapeTex(run.text);
  if (run.style & 2) text = md ? `*${text}*` : `\\textit{${text}}`;
  if (run.style & 1) text = md ? `**${text}**` : `\\textbf{${text}}`;
  return text;
}

function writeSource(blocks, md) {
  const out = [];
  let counter = 0;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const prose = b => b.runs.map(run => sourceRun(run, md)).join('');
    if (block.type === 'heading') {
      const title = prose(block);
      out.push(md ? '#'.repeat(block.level) + ' ' + title : `\\${sections[block.level - 1]}${block.star ? '*' : ''}{${title}}`);
    } else if (block.type === 'item') {
      const lines = [];
      do {
        const prefix = md ? block.list === 'enumerate' ? `${lines.length + 1}. ` : '- ' : '\\item ';
        lines.push(prefix + prose(blocks[i++]));
      } while (blocks[i]?.type === 'item' && blocks[i].listId === block.listId && blocks[i].list === block.list);
      i--;
      if (!md) {
        lines.unshift(`\\begin{${block.list}}`);
        lines.push(`\\end{${block.list}}`);
      }
      out.push(lines.join('\n'));
    } else if (block.type === 'display') {
      const { env } = block;
      if (!env) {
        out.push(md ? `$$\n${block.latex}\n$$` : `\\[\n${block.latex}\n\\]`);
        continue;
      }
      const rows = [];
      do {
        const row = blocks[i++];
        let suffix = '';
        if (row.numbered) {
          const number = row.number.replace(/^\((.*)\)$/, '$1');
          if (number && (env.endsWith('*') || number !== String(counter + 1))) suffix = ` \\tag{${escapeTex(number)}}`;
          else counter++;
          if (row.label) suffix += ` \\label{${row.label}}`;
        } else if (!env.endsWith('*')) suffix = ' \\notag';
        rows.push(row.latex + suffix);
      } while (blocks[i]?.type === 'display' && !blocks[i].first && blocks[i].env === env);
      i--;
      out.push(`\\begin{${env}}\n${rows.join(' \\\\\n')}\n\\end{${env}}`);
    } else if (block.type === 'code') {
      const code = block.runs.map(r => r.text).join('');
      if (md) out.push('```\n' + code + '\n```');
      else out.push(`\\texttt{${escapeTex(code)}}`);
    } else out.push(prose(block));
  }
  const body = out.join('\n\n') + '\n';
  if (md) return body;
  const documentClass = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u.test(body)
    ? '[UTF8,fontset=fandol]{ctexart}' : '{article}';
  return `\\documentclass${documentClass}
\\usepackage{amsmath,amssymb,bm,xcolor}
\\begin{document}
${body}\\end{document}
`;
}

/** Export the current main story, including simple and complex Word fields. */
export async function exportTex(buffer, { format = 'tex' } = {}) {
  if (!['tex', 'markdown'].includes(format)) throw Error('Expected tex or markdown');
  const scans = new Map(), warnings = [];
  const document = await inspectDocx(buffer, { numberingScans: scans });
  const { doc, objects, ommlCount } = document;
  if (ommlCount) warnings.push(`Skipped ${ommlCount} non-MathType Word math object(s)`);
  if (objects.some(o => !o.mainDocument)) warnings.push('Only equations in the main document are exported');
  const { labels, lists } = await wordMetadata(document);
  const scan = scans.get(doc);
  const equations = wordEquations(objects, scan, labels, warnings);
  const blocks = wordBlocks(doc, scan, equations, lists, warnings);
  const source = writeSource(blocks, format === 'markdown');
  const runs = blocks.flatMap(b => b.runs ?? []);
  return { source, format, warnings, summary: { sections: blocks.filter(b => b.type === 'heading').length,
    inlineEquations: runs.filter(r => r.type === 'inline').length,
    displayEquations: blocks.filter(b => b.type === 'display').length,
    numberedEquations: blocks.filter(b => b.numbered).length, labels: blocks.filter(b => b.label).length,
    references: runs.filter(r => r.type === 'reference').length } };
}
