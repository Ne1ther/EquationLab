import {posix} from 'node:path';
import {XMLSerializer} from '@xmldom/xmldom';
import {DOCX_BYTES} from './bounded-input.mjs';
import {docxRelationshipsPart, docxStories, openDocxPackage, parseDocxXml, resolveDocxPart} from './document-audit.mjs';
import {assertDocxCopyWritable, docxPartWriter, hash, NS, objectRun, readDocxPart} from './document.mjs';
import {documentGeometry} from './document-geometry.mjs';
import {renderRows} from './document-render.mjs';
import {renderNative} from './font-renderer.mjs';
import {normalizeLatex} from './latex-normalize.mjs';
import {legacyGlyph} from './legacy-glyphs.mjs';
import {inspectOle, latexAst, nativeLatex} from './native.mjs';
import {makeNewOle, MATHTYPE_FACTORY_TYPOGRAPHY} from './new-formula.mjs';
import {readTypography} from './typography-native.mjs';
import {hasExclusiveWordRun, wordPreviewBox} from './word-preview.mjs';

const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const {w, r, o, v} = NS;
const children = node => Array.from(node?.childNodes ?? []).filter(n => n.nodeType === 1);
const is = (n, name, ns = M) => n?.namespaceURI === ns && n.localName === name;
const all = (node, name, ns = M) => children(node).filter(n => is(n, name, ns));
const child = (node, name, ns = M) => all(node, name, ns)[0];
const find = (node, name, ns = M) => Array.from(node.getElementsByTagNameNS(ns, name));
const val = (node, fallback, ns = M) => node?.getAttributeNS(ns, 'val') ?? fallback;
const on = (node, ns = M) => !!node && !/^(0|off|false)$/i.test(val(node, '1', ns));
const operators = {
  '∑':'sum', '∏':'prod', '∐':'coprod', '⋃':'bigcup', '⋂':'bigcap', '⨁':'bigoplus',
  '∫':'int', '∬':'iint', '∭':'iiint', '∮':'oint', '∯':'oiint', '∰':'oiiint', '∲':'varointclockwise', '∳':'ointctrclockwise'
};
const accents = {
  '\u0302':'hat', '\u0303':'tilde', '\u0307':'dot', '\u0308':'ddot', '\u20db':'dddot', '\u20dc':'ddddot',
  '\u0305':'bar', '\u20d7':'vec', '\u20d6':'overleftarrow', '\u20e1':'overleftrightarrow', '\u0311':'overparen'
};
const styles = {p:'mathrm', i:'mathit', b:'mathbf', bi:'boldsymbol'};
const reverse = map => Object.fromEntries(Object.entries(map).map(([a,b]) => [b,a]));
const byCommand = reverse(operators), accentMark = reverse(accents), styleName = reverse(styles);
const spaces = {1:'\u200b', 2:'\u200a', 3:'\u2005', 4:'\u2004', 5:'\u2003', 6:'\u2003\u2003', 8:'\u2009'};
const spaceTex = {' ':'\\ ', '\u200b':'\\mtspace{1}', '\u200a':'\\thinspace ', '\u2005':'\\:', '\u2004':'\\;', '\u2003':'\\quad ', '\u2002':'\\enspace ', '\u2009':'\\,'};
const textEscape = s => s.replace(/[\\{}%$#&_]/g, '\\$&');
const texText = s => `\\text{${textEscape(s)}}`;

function unsupported(structure, reason = 'Unsupported structure') {
  throw Object.assign(Error(`${reason}: ${structure}`), {structure});
}

function checkChildren(node, allowed, word = []) {
  for (const n of Array.from(node.childNodes)) {
    if ((n.nodeType === 3 || n.nodeType === 4) && n.data.trim()) unsupported(node.nodeName, 'Unexpected text');
    if (n.nodeType !== 1) continue;
    if (n.namespaceURI === M && allowed.includes(n.localName) || n.namespaceURI === w && word.includes(n.localName)) continue;
    unsupported(n.nodeName);
  }
}

// Treat m:t as literal characters, never as user-supplied TeX commands.
function mathText(value) {
  return Array.from(value, c => {
    if (spaceTex[c]) return spaceTex[c];
    if (c === '\\') return '\\backslash ';
    if (c === '^' || c === '~' || c === "'") return texText(c);
    if (c === '−') return '-';
    if (/\s/u.test(c)) return texText(c);
    if (c === '\ufffd' || /[\ue000-\uf8ff]/.test(c)) unsupported('U+' + c.codePointAt(0).toString(16));
    return textEscape(c);
  }).join('');
}

function runLatex(node, context, aligned) {
  checkChildren(node, ['rPr','t'], ['rPr']);
  const pr = child(node,'rPr'), wp = child(node,'rPr',w);
  if (pr) checkChildren(pr, ['lit','nor','scr','sty','brk','aln']);
  if (all(node,'rPr').length > 1 || all(node,'rPr',w).length > 1) unsupported('m:r','Repeated run properties');
  if (wp) {
    for (const prop of children(wp)) {
      if (['del','ins','rPrChange','vanish','strike','dstrike','vertAlign'].includes(prop.localName)) unsupported(prop.nodeName);
      if (!['rFonts','b','bCs','i','iCs','sz','szCs','color','lang','noProof','rtl','cs'].includes(prop.localName)) context.warn(`Run formatting approximated: ${prop.nodeName}`);
    }
  }
  const t = all(node,'t');
  if (!t.length || t.some(n => children(n).length)) unsupported('m:t', 'Missing or invalid run text');
  const value = t.map(n => n.textContent).join('');
  const normal = on(child(pr,'nor'));
  if (normal && child(pr,'scr')) unsupported('m:nor + m:scr');
  if (on(child(pr,'lit'))) context.warn('Word literal spacing uses MathType spacing');
  const b = child(wp,'b',w) ?? child(wp,'bCs',w), i = child(wp,'i',w) ?? child(wp,'iCs',w);
  const sty = val(child(pr,'sty'), b || i ? (on(b,w) ? 'b' : '') + (on(i,w) ? 'i' : '') || 'p' : '');
  if (sty && !Object.hasOwn(styles, sty)) unsupported('m:sty/' + sty);
  const script = val(child(pr,'scr'), 'roman');
  const fonts = child(wp,'rFonts',w);
  const font = fonts?.getAttributeNS(w,'ascii') || fonts?.getAttributeNS(w,'hAnsi') || fonts?.getAttributeNS(w,'eastAsia');
  const color = val(child(wp,'color',w), '', w);
  const size = val(child(wp,'sz',w), '', w);
  if (size) context.sizes.add(Number(size) / 2);
  if (on(child(pr,'brk'))) context.warn('Manual line breaks depend on Word layout');
  const format = text => {
    if (!text) return '';
    let latex = normal ? texText(text) : mathText(text);
    if (script !== 'roman') {
      const cmd = {'double-struck':'mathbb',script:'mathcal','sans-serif':'mathsf',monospace:'mathtt'}[script];
      if (!cmd || !/^[A-Za-z0-9]+$/.test(text)) unsupported('m:scr/' + script);
      latex = `\\${cmd}{${latex}}`;
    }
    const family = normal && sty && sty !== 'p' && (!font || font === 'Cambria Math') ? 'Times New Roman' : font;
    if (family && (normal && sty && sty !== 'p' || !/^(?:Cambria Math|Times New Roman|Symbol)$/i.test(family))) {
      if (!/^[\p{L}\p{N} ._-]{1,80}$/u.test(family)) unsupported('w:rFonts', 'Invalid font family');
      const bits = (sty.includes('b') ? 1 : 0) | (sty.includes('i') || !sty && !normal && /^\p{L}+$/u.test(text) ? 2 : 0);
      latex = `\\mtfont{${family}}{${bits}}{${latex}}`;
    } else if (sty && !(normal && sty === 'p') && !(script !== 'roman' && sty === 'p')) {
      latex = `\\${styles[sty]}{${latex}}`;
    }
    if (color && color !== 'auto') {
      if (!/^[a-f\d]{6}$/i.test(color)) unsupported('w:color');
      latex = `\\textcolor{#${color}}{${latex}}`;
    }
    return latex;
  };
  if (aligned && !normal && value.includes('&')) return value.split('&').map(format).join('&');
  return (aligned && on(child(pr,'aln')) ? '&' : '') + format(value);
}

const structures = {
  f:['num','den'], rad:['deg','e'], sSup:['e','sup'], sSub:['e','sub'], sSubSup:['e','sub','sup'], sPre:['sub','sup','e'],
  nary:['sub','sup','e'], m:['mr'], d:['e'], func:['fName','e'], acc:['e'], bar:['e'], limLow:['e','lim'], limUpp:['e','lim'], eqArr:['e']
};
const properties = {
  f:['type'], rad:['degHide'], nary:['chr','limLoc','grow','subHide','supHide'], d:['begChr','endChr','sepChr','grow','shp'],
  acc:['chr'], bar:['pos'], sSubSup:['alnScr'], m:['baseJc','plcHide','rSpRule','cGpRule','rSp','cSp','cGp','mcs'],
  eqArr:['baseJc','maxDist','objDist','rSpRule','rSp']
};

function functionName(name) {
  return name.replace(/^(\\mathrm\{([a-zA-Z ]+)\}|([a-zA-Z ]+))$/, (_, raw, roman, plain) =>
    `\\operatorname{${roman ?? plain}}`);
}

function readMath(root, context) {
  function sequence(node, depth, aligned = false) {
    if (depth > 90) unsupported('OMML depth limit');
    checkChildren(node, ['argPr','r','t', ...Object.keys(structures)]);
    return children(node).map(n => {
      if (is(n,'argPr')) {
        checkChildren(n,['argSz']);
        if (children(n).length) context.warn('Local argument size uses MathType defaults');
        return '';
      }
      if (is(n,'r')) return runLatex(n, context, aligned);
      if (is(n,'t') && !children(n).length) return mathText(n.textContent);
      return structure(n, depth + 1);
    }).join('');
  }
  function structure(node, depth) {
    const kind = node.localName, names = structures[kind], props = kind + 'Pr';
    if (!names) unsupported(node.nodeName);
    checkChildren(node, [props, ...names]);
    if (all(node,props).length > 1) unsupported(props,'Repeated properties');
    const pr = child(node,props);
    if (pr) {
      checkChildren(pr, ['ctrlPr', ...(properties[kind] ?? [])]);
      const control = child(pr,'ctrlPr');
      if (control) checkChildren(control,[],['rPr']);
      for (const prop of children(pr)) {
        if (['baseJc','maxDist','objDist','rSpRule','cGpRule','rSp','cSp','cGp','shp','alnScr'].includes(prop.localName) ||
            is(prop,'grow') && !on(prop)) context.warn(`MathType uses native spacing and sizing for ${prop.nodeName}`);
      }
    }
    const prop = (name, fallback) => {
      const list = all(pr,name);
      if (list.length > 1 || list.length && !list[0].hasAttributeNS(M,'val')) unsupported('m:'+name,'Ambiguous property');
      return val(list[0],fallback);
    };
    const slot = (name, optional = false) => {
      const list = all(node,name);
      if (list.length > 1) unsupported('m:' + name, 'Repeated argument');
      const value = list.length ? sequence(list[0], depth) : '';
      if (!optional && !value) unsupported('m:' + name, 'Missing or empty argument');
      return value;
    };
    const e = () => is(node.parentNode,'fName') && kind.startsWith('s') ? functionName(slot('e')) : slot('e');
    switch (kind) {
      case 'f': {
        const num = slot('num'), den = slot('den'), type = prop('type','bar');
        if (type === 'noBar') {
          context.warn('Barless fraction represented as a two-row stack');
          return `\\begin{gathered}${num}\\\\${den}\\end{gathered}`;
        }
        const cmd = {bar:'frac',skw:'sfrac',lin:'mtfrac{6}'}[type];
        if (!cmd) unsupported('m:f/' + type);
        return `\\${cmd}{${num}}{${den}}`;
      }
      case 'rad': {
        const deg = slot('deg',true);
        if (deg.includes(']')) unsupported('m:deg','Ambiguous degree with closing bracket');
        if (deg && on(child(pr,'degHide'))) unsupported('m:deg', 'Hidden degree contains data');
        return `\\sqrt${deg ? '[' + deg + ']' : ''}{${e()}}`;
      }
      case 'sSup': case 'sSub': case 'sSubSup': case 'sPre': {
        const pre = kind === 'sPre';
        const sub = kind === 'sSup' ? '' : slot('sub',pre);
        const sup = kind === 'sSub' ? '' : slot('sup',pre);
        const primes = {'′':1,'″':2,'‴':3}[sup];
        if (primes && !sub && !pre && [...child(node,'e').textContent].length === 1)
          return `{${e()}}${"'".repeat(primes)}`;
        if (pre && !sub && !sup) unsupported('m:sPre','Empty prescript');
        if (pre) return `\\prescript{${sup}}{${sub}}{${e()}}`;
        return `{${e()}}${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''}`;
      }
      case 'nary': {
        if (!child(node,'e')) unsupported('m:e','Missing operator argument');
        const chr = prop('chr','∫'), cmd = operators[chr];
        if (!Object.hasOwn(operators,chr)) unsupported('m:nary/' + chr);
        const sub = slot('sub',true), sup = slot('sup',true);
        if (sub && on(child(pr,'subHide')) || sup && on(child(pr,'supHide'))) unsupported('m:nary','Hidden limit contains data');
        const placement = prop('limLoc','');
        if (!['','undOvr','subSup'].includes(placement)) unsupported('m:limLoc/' + placement);
        const limits = placement ? placement === 'undOvr' ? '\\limits' : '\\nolimits' : '';
        return `\\${cmd}${limits}${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''}{${slot('e',true)}}`;
      }
      case 'm': {
        const rows = all(node,'mr').map(row => {
          checkChildren(row,['e']);
          return all(row,'e').map(cell => sequence(cell,depth));
        });
        const width = rows[0]?.length;
        if (!width || rows.some(row => row.length !== width)) unsupported('m:m','Empty or ragged matrix');
        const alignment = new Set((pr ? find(pr,'mcJc') : []).map(n => val(n,'center')));
        if (alignment.size > 1) context.warn('Mixed matrix column alignment was centered');
        const column = alignment.size === 1 && {left:'l',right:'r'}[alignment.values().next().value];
        const env = column ? 'array' : 'matrix';
        return `\\begin{${env}}${column ? '{' + column.repeat(width) + '}' : ''}${rows.map(row => row.join('&')).join('\\\\')}\\end{${env}}`;
      }
      case 'd': {
        const entries = all(node,'e').map(n => sequence(n,depth));
        if (!entries.length) unsupported('m:d', 'Missing delimiter argument');
        const fence = c => {
          if (c === '') return '.';
          if (c === '‖' || c === '∥') return '\\|';
          if (!'()[]{}|⟨⟩⌊⌋⌈⌉⟦⟧'.includes(c)) unsupported('m:d/' + c);
          return textEscape(c);
        };
        const left = prop('begChr','('), right = prop('endChr',')'), sep = prop('sepChr','|');
        if ([left,right,sep].some(s => [...s].length > 1)) unsupported('m:d', 'Invalid delimiter');
        const body = entries.join(mathText(sep));
        if (entries.length > 1) context.warn('Delimiter separators use fixed-size symbols');
        return !left && !right ? `{${body}}` : `\\left${fence(left)}${body}\\right${fence(right)}`;
      }
      case 'func': {
        const fn = functionName(slot('fName'));
        return `${fn}{${e()}}`;
      }
      case 'bar': {
        const position = prop('pos','bot');
        if (!['top','bot'].includes(position)) unsupported('m:bar/' + position);
        return `\\${position === 'top' ? 'overline' : 'underline'}{${e()}}`;
      }
      case 'acc': {
        const mark = prop('chr','\u0302'), base = e();
        const cmd = accents[mark] ?? {'^':'hat','~':'tilde','¯':'bar','→':'vec','.':'dot','\u0304':'bar'}[mark];
        if (!cmd) unsupported('m:acc/' + mark);
        const wide = [...child(node,'e').textContent].length > 1 || children(child(node,'e')).some(n => !is(n,'r'));
        return `\\${wide && ({hat:'widehat',tilde:'widetilde',bar:'overline',vec:'overrightarrow'})[cmd] || cmd}{${base}}`;
      }
      case 'limLow': case 'limUpp': {
        const base = e(), script = slot('lim'), low = kind === 'limLow';
        const name = /^(?:\\mathrm\{)?(lim|liminf|limsup|min|max|sup|inf)\}?$/.exec(base);
        if (name) return `\\${name[1]}\\limits${low ? '_' : '^'}{${script}}`;
        return `\\${low ? 'underset' : 'overset'}{${script}}{${base}}`;
      }
      case 'eqArr': {
        const rows = all(node,'e').map(row => sequence(row,depth,true));
        if (!rows.length || rows.some(s => !s)) unsupported('m:eqArr','Empty equation row');
        const env = rows.some(s => /(?<!\\)&/.test(s)) ? 'aligned' : 'gathered';
        return `\\begin{${env}}${rows.join('\\\\')}\\end{${env}}`;
      }
    }
  }
  if (!is(root,'oMath')) unsupported(root.nodeName);
  const latex = normalizeLatex(sequence(root,0));
  if (!latex.trim()) unsupported('m:oMath','Empty equation');
  return latex;
}

export function ommlToLatex(xml, {warnings = [], sizes = new Set()} = {}) {
  const root = typeof xml === 'string' ? parseDocxXml(xml).documentElement : xml;
  const seen = new Set(warnings);
  const context = {warn(message) {
    if (!seen.has(message)) { seen.add(message); warnings.push(message); }
  }, sizes};
  if (!is(root,'oMathPara')) return readMath(root,context);
  checkChildren(root,['oMathParaPr','oMath']);
  const equations = all(root,'oMath').map(node => readMath(node,context));
  if (!equations.length) unsupported('m:oMathPara','Empty equation paragraph');
  return equations.join('\\quad ');
}

const xml = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const tag = (name, body) => `<m:${name}>${body}</m:${name}>`;
const property = (name, value) => `<m:${name} m:val="${xml(value)}"/>`;
const bitsStyle = ['p','b','i','bi'];

function runXml(text, {sty, normal, script, font, color, size}) {
  if (/[\u0000-\u001f\uFFFD\uFFFE\uFFFF\uE000-\uF8FF]/u.test(text)) unsupported('Native control or unmapped character');
  if (normal && script) unsupported('Mixed text and math alphabet');
  const pr = (normal ? '<m:nor/>' : '') + (script ? property('scr',script) : '') + (sty && !normal ? property('sty',sty) : '');
  let wp = font ? `<w:rFonts w:ascii="${xml(font)}" w:hAnsi="${xml(font)}"/>` : '';
  if (normal && sty?.includes('b')) wp += '<w:b/>';
  if (normal && sty?.includes('i')) wp += '<w:i/>';
  if (color) wp += `<w:color w:val="${xml(color)}"/>`;
  if (size) wp += `<w:sz w:val="${size}"/>`;
  return tag('r', (pr ? tag('rPr',pr) : '') + (wp ? `<w:rPr>${wp}</w:rPr>` : '') +
    `<m:t${/^\s|\s$/u.test(text) ? ' xml:space="preserve"' : ''}>${xml(text)}</m:t>`);
}

// The native reader has already checked template slots, glyphs and layout.
// Keep its AST boundaries, especially the operand of a large operator.
export function latexToOmml(latex, {display = false, alignment = 'center', typography, warnings = []} = {}) {
  const warn = message => warnings.push(message);
  const size = Number(typography?.sizes?.[0]?.value);
  const sizeHalf = size ? Math.round(size * 2) : null;
  if (size && sizeHalf !== size * 2) warn('Full size rounded to half-points');
  function inherit(style,slot) {
    if (style.sty || style.font || style.script) return style;
    const face = typography?.styles[slot-1], base = MATHTYPE_FACTORY_TYPOGRAPHY.styles[slot];
    if (!face || face.style === base.style && face.font === base.font) return style;
    return {...style,sty:bitsStyle[face.style],font:face.font === base.font ? undefined : face.font};
  }
  function write(n, style) {
    if (!n) return '';
    const emit = item => write(item, style);
    const slot = (name, item) => tag(name,emit(item));
    const base = () => slot('e',n.body);
    switch (n.kind) {
      case 'seq': {
        let out = '';
        for (let i = 0; i < n.items.length; i++) {
          const item = n.items[i], next = n.items[i+1];
          const fn = item.kind === 'function' || item.kind === 'script' && item.base.kind === 'function';
          // A MTEF function label has no separate operand slot. Only group
          // an adjacent atom when its boundary is unambiguous.
          if (fn && next?.kind === 'char' && next.value === '(') {
            let depth = 0, end = i + 1;
            for (; end < n.items.length; end++) {
              const token = n.items[end];
              if (token.kind !== 'char') continue;
              if (token.value === '(') depth++;
              if (token.value === ')' && --depth === 0) break;
            }
            if (end < n.items.length) {
              out += tag('func',slot('fName',item) + slot('e',{kind:'seq',items:n.items.slice(i+1,end+1)}));
              i = end;
              continue;
            }
          }
          if (fn && next && (['sqrt','fraction','fence','script','style'].includes(next.kind) ||
              next.kind === 'char' && /^[\p{L}\p{N}]$/u.test(next.value))) {
            out += tag('func',slot('fName',item) + slot('e',next));
            i++;
          } else out += emit(item);
        }
        return out;
      }
      case 'char': {
        const legacy = legacyGlyph(n.value.codePointAt(0));
        const value = legacy ? String.fromCodePoint(legacy.unicode) : n.value;
        const role = /[a-zA-Z]/.test(value) ? 3 : /[0-9]/.test(value) ? 8 :
          /[α-ϖϰϱϵ]/.test(value) ? 4 : /[Α-Ω]/.test(value) ? 5 : 6;
        return runXml(value === '-' ? '−' : value, inherit(style,role));
      }
      case 'text': return runXml(n.value, {...inherit(style,1),normal:true});
      case 'space': {
        const space = spaces[n.code - 0xef00];
        if (!space) unsupported('Native space ' + n.code);
        return runXml(space,style);
      }
      case 'color':
        if (Array.isArray(n.color)) unsupported('CMYK color');
        return write(n.body,{...style, color:n.color.slice(1)});
      case 'style': {
        const spec = n.style;
        if (styleName[spec]) return write(n.body,{...style,sty:styleName[spec]});
        if (spec === 'mathsf' || spec === 'mathtt') return write(n.body,{...style,script:spec === 'mathsf' ? 'sans-serif' : 'monospace'});
        // User 1/2 selection commands are 10/11, native EQN_PREFS faces 9/10.
        const slotId = spec.slot >= 10 ? spec.slot-1 : spec.slot;
        const face = spec.slot ? typography?.styles[slotId-1] : spec;
        if (!face?.font) unsupported('Native font style');
        return write(n.body,{...style,font:face.font,sty:bitsStyle[face.bits ?? face.style]});
      }
      case 'stixGlyph':
        warn('Word will choose the math font for STIX glyphs');
        return emit(n.body);
      case 'fraction': {
        if (n.small) warn('Word controls fraction size');
        const type = n.variation === 6 ? 'lin' : n.variation & 2 ? 'skw' : 'bar';
        return tag('f',tag('fPr',property('type',type)) + slot('num',n.num) + slot('den',n.den));
      }
      case 'sqrt': return tag('rad',tag('radPr',property('degHide',n.index ? 0 : 1)) + slot('deg',n.index) + base());
      case 'script': {
        const sub = slot('sub',n.sub), sup = slot('sup',n.sup);
        if (n.pre) return tag('sPre',sub + sup + slot('e',n.base));
        return tag(n.sub && n.sup ? 'sSubSup' : n.sub ? 'sSub' : 'sSup',
          slot('e',n.base) + (n.sub ? sub : '') + (n.sup ? sup : ''));
      }
      case 'function': {
        const fn = inherit(style,2);
        return runXml(n.value,{...fn,sty:fn.sty ?? 'p'});
      }
      case 'limit': case 'limitbox': {
        let result = n.kind === 'limit' ? runXml(n.value,{...style,sty:'p'}) : emit(n.body);
        if (n.sub) result = tag('limLow',tag('e',result) + slot('lim',n.sub));
        if (n.sup) result = tag('limUpp',tag('e',result) + slot('lim',n.sup));
        return result;
      }
      case 'custombigop': case 'bigop': {
        let chr = byCommand[n.command], stacked = n.limits ?? !/int/.test(n.command);
        if (n.kind === 'custombigop') {
          const parts = n.operator.items;
          if (!parts?.every(item => item.kind === 'char')) unsupported('Custom operator');
          const raw = parts.map(item => item.value).join('');
          chr = {'∫∫':'∬','∫∫∫':'∭','⊕':'⨁'}[raw] ?? raw;
          stacked = n.selector === 22;
        }
        if (!Object.hasOwn(operators,chr)) unsupported('Native operator ' + chr);
        const sub = emit(n.sub), sup = emit(n.sup);
        const props = property('chr',chr) + property('limLoc',stacked ? 'undOvr' : 'subSup') +
          property('subHide',sub ? 0 : 1) + property('supHide',sup ? 0 : 1);
        return tag('nary',tag('naryPr',props) + tag('sub',sub) + tag('sup',sup) + base());
      }
      case 'fence':
        return tag('d',tag('dPr',property('begChr',n.left === '.' ? '' : n.left) +
          property('endChr',n.right === '.' ? '' : n.right)) + base());
      case 'bar':
        if (n.double) unsupported('Double bar');
        return tag('bar',tag('barPr',property('pos',n.under ? 'bot' : 'top')) + base());
      case 'accent': case 'wideaccent': {
        const prime = {5:'′',6:'″',18:'‴'}[n.embellishment];
        if (prime) return tag('sSup',base() + tag('sup',runXml(prime,style)));
        const mark = accentMark[n.command] ?? {widehat:'\u0302',widetilde:'\u0303',overrightarrow:'\u20d7'}[n.command];
        if (!mark) unsupported('Native accent ' + (n.command ?? n.embellishment));
        return tag('acc',tag('accPr',property('chr',mark)) + base());
      }
      case 'matrix': {
        if (n.rowRules?.some(Boolean) || n.colRules?.some(Boolean)) unsupported('Matrix partition lines');
        if (n.rowSpacing?.some(Boolean) || n.valign !== undefined && n.valign !== 1 || n.halign !== undefined)
          warn('Word controls matrix spacing and baseline');
        if (['aligned','gathered'].includes(n.env)) {
          return tag('eqArr',n.rows.map(row => tag('e',row.map(emit).join(runXml('&',style)))).join(''));
        }
        const align = {l:'left',c:'center',r:'right'}[n.columns?.[0]] ?? ['left','center','right'][n.hjust] ?? 'center';
        const mcPr = property('count',n.cols) + property('mcJc',align);
        const pr = tag('mPr', tag('mcs',tag('mc',tag('mcPr',mcPr))));
        const matrix = tag('m',pr + n.rows.map(row => tag('mr',row.map(cell => slot('e',cell)).join(''))).join(''));
        const pair = {pmatrix:'()',bmatrix:'[]',Bmatrix:'{}',vmatrix:'||',Vmatrix:'‖‖',cases:'{'}[n.env];
        if (!pair) return matrix;
        return tag('d',tag('dPr',property('begChr',pair[0]) + property('endChr',pair[1] ?? '')) + tag('e',matrix));
      }
      default: unsupported('Native ' + n.kind);
    }
  }
  const body = write(latexAst(latex),{size:sizeHalf});
  if (!body) unsupported('Native empty equation');
  const ns = `xmlns:m="${M}" xmlns:w="${w}"`;
  if (!display) return `<m:oMath ${ns}>${body}</m:oMath>`;
  return `<m:oMathPara ${ns}>${tag('oMathParaPr',property('jc',alignment))}${tag('oMath',body)}</m:oMathPara>`;
}

// Replace a display group as a unit. This prevents a partial conversion from
// leaving Word runs inside m:oMathPara or changing bookmark ranges.
function targetsFor(doc, forward) {
  if (!forward) return find(doc,'OLEObject',o).filter(n => n.getAttribute('ProgID') === 'Equation.DSMT4')
    .map(node => ({node, members:[node]}));
  const groups = [];
  for (const node of Array.from(doc.getElementsByTagNameNS(M,'*'))) {
    if (is(node,'oMathPara')) groups.push({node,members:all(node,'oMath'),display:true});
    if (is(node,'oMath') && !is(node.parentNode,'oMathPara')) groups.push({node,members:[node]});
  }
  return groups;
}

function paragraphFor(node) {
  let p;
  for (let n = node; n; n = n.parentNode) {
    if (is(n,'p',w)) p ??= n;
    if (n.namespaceURI === w && ['ins','del','moveFrom','moveTo','sdt','fldSimple'].includes(n.localName) ||
        n.localName === 'AlternateContent') unsupported(n.nodeName,'Protected or alternate content');
    if (n !== node && (is(n,'oMath') || is(n,'oMathPara'))) unsupported(n.nodeName,'Nested equation');
  }
  return p;
}

const alignments = ['center','centerGroup','left','right'];
function displayAlignment(para) {
  const jc = val(child(child(para,'oMathParaPr'),'jc'),'centerGroup');
  if (!alignments.includes(jc)) unsupported('m:jc/' + jc);
  return jc;
}

function setDisplayAlignment(p, align) {
  if (find(p,'t',w).some(n => n.textContent.trim()) || find(p,'tab',w).length || find(p,'fldChar',w).length) return;
  const doc = p.ownerDocument;
  let pr = child(p,'pPr',w);
  if (!pr) {
    pr = doc.createElementNS(w,'w:pPr');
    p.insertBefore(pr,p.firstChild);
  }
  if (child(pr,'jc',w)) return;
  const jc = doc.createElementNS(w,'w:jc');
  jc.setAttributeNS(w,'w:val',align === 'centerGroup' ? 'center' : align);
  const later = ['textDirection','textAlignment','textboxTightWrap','outlineLvl','divId','cnfStyle','rPr','sectPr','pPrChange'];
  pr.insertBefore(jc,children(pr).find(n => later.includes(n.localName)) ?? null);
}

function nativePlacement(p, shape) {
  // Word can reassign VML ids when saving. For third-party objects fall back
  // to the paragraph, including equations centered using numbering tabs.
  const marker = /^#_EquationLab_OMML_(inline|centerGroup|center|left|right)_\d+$/.exec(shape?.getAttribute('type'));
  if (marker) return marker[1] === 'inline' ? {} : {display:true,alignment:marker[1]};
  const pr = child(p,'pPr',w);
  const align = val(child(pr,'jc',w),'',w);
  const prose = find(p,'t',w).map(n => n.textContent).join('').trim();
  const numbered = find(p,'instrText',w).some(n => /\bSEQ\b/i.test(n.textContent)) ||
    /^(?:\([0-9.\-]+\)|（[0-9.\-]+）|\[[0-9.\-]+\])$/.test(prose);
  const block = !prose && (['center','right'].includes(align) || !align && val(child(pr,'pStyle',w),'',w) === 'EquationLab');
  return block || numbered && find(p,'tab',w).length ? {display:true,alignment:align === 'right' ? 'right' : 'center'} : {};
}

function storyState(part, partDoc, relPart, rels, lookup) {
  const byId = new Map();
  if (!is(rels.documentElement,'Relationships',NS.rels)) throw Error('Invalid DOCX relationships');
  for (const rel of children(rels.documentElement)) {
    const id = rel.getAttribute('Id');
    if (!is(rel,'Relationship',NS.rels) || !id || byId.has(id)) throw Error('Invalid or duplicate relationship');
    byId.set(id,rel);
  }
  function target(node, type) {
    const rel = byId.get(node.getAttributeNS(r,'id'));
    if (rel?.getAttribute('Type') !== r + '/' + type || (rel.getAttribute('TargetMode') ?? 'Internal') !== 'Internal')
      unsupported(type,'Missing or external relationship');
    return lookup(resolveDocxPart(rel.getAttribute('Target'),part));
  }
  function link(id, type, path) {
    const rel = rels.createElementNS(NS.rels,'Relationship');
    rel.setAttribute('Id',id);
    rel.setAttribute('Type',r + '/' + type);
    rel.setAttribute('Target',posix.relative(posix.dirname(part),path));
    rels.documentElement.appendChild(rel);
    byId.set(id,rel);
  }
  return {part,partDoc,relPart,rels,byId,target,link};
}

async function fromNative(node, story, zip, budget, row) {
  const container = node.parentNode, run = container.parentNode, p = paragraphFor(run);
  if (!p || !is(container,'object',w) || !hasExclusiveWordRun(container) ||
      !is(run.parentNode,'p',w) || find(run,'rPrChange',w).length ||
      all(container,'OLEObject',o).length !== 1 || all(container,'shape',v).length > 1 ||
      children(container).some(n => n !== node && !is(n,'shape',v) && !is(n,'shapetype',v)) ||
      (node.getAttribute('Type') ?? 'Embed') !== 'Embed') unsupported('w:object','Ambiguous or shared Word run');
  const shape = child(container,'shape',v), image = child(shape,'imagedata',v);
  if (shape && (find(shape,'textbox',v).length || find(shape,'imagedata',v).length > 1)) unsupported('v:shape');
  const path = story.target(node,'oleObject'), imagePath = image && story.target(image,'image');
  const placement = nativePlacement(p,shape);
  row.mode = placement.display ? 'display' : 'inline';
  const file = zip.file(path);
  if (!file) unsupported('oleObject','Missing embedded file');
  const ole = await readDocxPart(file,'nodebuffer',budget);
  const inspected = inspectOle(ole);
  row.nativeSha256 = hash(inspected.native);
  row.latex = nativeLatex(inspected.parsed);
  const typography = readTypography(ole,inspected);
  const output = latexToOmml(row.latex,{...placement,typography,warnings:row.warnings});
  const math = story.partDoc.importNode(parseDocxXml(output).documentElement,true);
  return {run,math,image,path,imagePath};
}

async function toNative(node, display, row, limits, render = renderNative) {
  const sizes = new Set();
  row.latex = ommlToLatex(node,{warnings:row.warnings,sizes});
  if (sizes.size > 1) row.warnings.push('Mixed font sizes use the largest size as the MathType full size');
  const fullSize = sizes.size ? Math.max(...sizes) : 12;
  if (!Number.isFinite(fullSize) || fullSize < 2 || fullSize > 127) unsupported('w:sz','Invalid full size');
  const ole = makeNewOle(row.latex, fullSize === 12 ? undefined : {fullSize});
  const inspected = inspectOle(ole);
  row.nativeSha256 = hash(inspected.native);
  const preview = await render(ole,{compactInline:!display});
  if (preview.previewNotice) row.warnings.push(preview.previewNotice.message ?? String(preview.previewNotice));
  const box = wordPreviewBox(preview,limits);
  if (box.width < preview.width - .001) row.warnings.push('Preview scaled to fit the page');
  return {ole,png:preview.png,box};
}

function insertObject(story, writer, data, ids, align, expected) {
  // All four id spaces are independent of ZIP paths and may already be used
  // by Word, other OLE servers, or an earlier partial conversion.
  let n, type;
  do {
    n = ++ids.next;
    type = `_EquationLab_OMML_${align}_${n}`;
  } while (story.byId.has('rImg'+n) || story.byId.has('rOle'+n) || ids.used.has(type) ||
           ids.used.has('_x0000_i'+(1024+n)) || ids.used.has('_'+(1700000000+n)));
  const {imagePart,olePart} = writer.nextEquationParts('ommlEquation');
  writer.writeBinary(imagePart,data.png);
  writer.writeBinary(olePart,data.ole);
  writer.contentType(imagePart,'image/png');
  writer.contentType(olePart,'application/vnd.openxmlformats-officedocument.oleObject');
  story.link('rImg'+n,'image',imagePart);
  story.link('rOle'+n,'oleObject',olePart);
  expected.set(olePart,{ole:hash(data.ole),imagePart,png:hash(data.png)});
  const wrapper = `<root xmlns:w="${w}" xmlns:r="${r}" xmlns:v="${v}" xmlns:o="${o}">${objectRun(n,data.box,type)}</root>`;
  return story.partDoc.importNode(parseDocxXml(wrapper).documentElement.firstChild,true);
}

function replaceMath(group, story, runs, align) {
  const {node,display} = group, doc = story.partDoc;
  const p = is(node.parentNode,'p',w) ? node.parentNode : doc.createElementNS(w,'w:p');
  const block = p !== node.parentNode;
  const fragment = doc.createDocumentFragment();
  let i = 0;
  for (const n of display ? children(node) : [node]) {
    if (is(n,'oMath')) fragment.appendChild(runs[i++]);
    else if (!is(n,'oMathParaPr')) fragment.appendChild(n.cloneNode(true));
  }
  if (block) p.appendChild(fragment);
  node.parentNode.replaceChild(block ? p : fragment,node);
  if (display) setDisplayAlignment(p,align);
}

function checkGroup(group, measure, rows) {
  const {node,display,members} = group;
  const p = paragraphFor(node);
  if (!is(node.parentNode,'p',w) && !is(node.parentNode,'body',w)) unsupported(node.parentNode.nodeName,'Unsupported equation parent');
  if (display) {
    checkChildren(node,['oMath','oMathParaPr'],['bookmarkStart','bookmarkEnd','proofErr']);
    const pr = child(node,'oMathParaPr');
    if (pr) checkChildren(pr,['jc']);
    if (!members.length) unsupported('m:oMathPara','Empty equation paragraph');
  }
  let limits;
  if (p && measure) {
    try { limits = measure(p); }
    catch { for (const row of rows) row.warnings.push('Page geometry unavailable. Check the preview size in Word'); }
  }
  return {align:display ? displayAlignment(node) : 'inline',limits};
}

async function verifyCopy(buffer, changed, expected) {
  const budget = {remaining:DOCX_BYTES};
  const {zip,lookup} = await openDocxPackage(buffer,budget);
  const read = async name => parseDocxXml(await readDocxPart(zip.file(name),'string',budget));
  await read('[Content_Types].xml');
  for (const {part,relPart,mathCount,objectCount} of changed.values()) {
    const doc = await read(part);
    const story = storyState(part,doc,relPart,await read(relPart),lookup);
    if (find(doc,'oMath').length !== mathCount || find(doc,'OLEObject',o).length !== objectCount)
      throw Error('Converted equation count does not match the source and report');
    if (!expected.size) continue;
    for (const node of find(doc,'OLEObject',o)) {
      if (node.getAttribute('ProgID') !== 'Equation.DSMT4') continue;
      const path = story.target(node,'oleObject'), data = expected.get(path);
      if (!data) continue;
      const image = story.target(find(node.parentNode,'imagedata',v)[0],'image');
      const digest = async name => hash(await readDocxPart(zip.file(name),'nodebuffer',budget));
      if (data.imagePart !== image || data.ole !== await digest(path) || data.png !== await digest(image))
        throw Error('Native equation or preview failed readback');
      expected.delete(path);
    }
  }
  if (expected.size) throw Error('Missing converted equation relationships');
}

/** Run the same parser, renderer and safety checks in preflight and apply.
 * The caller owns atomic publication. No source path is ever opened for writing. */
export async function convertOmml(input, {direction, dryRun = false, allowSkipped = true, checkpoint, signal} = {}) {
  if (!['omml-to-native','native-to-omml'].includes(direction)) throw Error('Invalid OMML conversion direction');
  if (typeof dryRun !== 'boolean') throw Error('Invalid dryRun flag');
  const forward = direction === 'omml-to-native';
  const budget = {remaining:DOCX_BYTES};
  const {zip,mainPart,lookup,bytes,sourceSha256} = await openDocxPackage(input,budget);
  await assertDocxCopyWritable(zip,mainPart);
  const read = async part => parseDocxXml(await readDocxPart(zip.file(part),'string',budget));
  const writer = docxPartWriter(zip,await read('[Content_Types].xml'));
  const {parts,mainRelationships} = await docxStories(zip,mainPart,lookup,false,budget);
  const targets = [], changed = new Map(), expected = new Map();
  const ids = {next:0,used:new Set()};
  let added = 0;
  for (const part of parts) {
    const partDoc = await read(part), relPart = docxRelationshipsPart(zip,part,lookup);
    if (part === mainPart && !is(partDoc.documentElement,'document',w)) throw Error('Expected a Word DOCX main document');
    const groups = targetsFor(partDoc,forward);
    if (!groups.length) continue;
    const rels = (part === mainPart ? mainRelationships : zip.file(relPart) && await read(relPart)) ??
      parseDocxXml(`<Relationships xmlns="${NS.rels}"/>`);
    const story = storyState(part,partDoc,relPart,rels,lookup);
    story.mathCount = find(partDoc,'oMath').length;
    story.objectCount = find(partDoc,'OLEObject',o).length;
    const measure = forward && part === mainPart && documentGeometry(partDoc,{preserveParagraph:true});
    if (forward) {
      for (const node of Array.from(partDoc.getElementsByTagName('*'))) {
        for (const attr of ['id','ObjectID']) if (node.hasAttribute(attr)) ids.used.add(node.getAttribute(attr));
      }
    }
    async function prepare(group, index, render) {
      const {node,members,display} = group;
      const rows = (members.length ? members : [node]).map((_,i) => ({
        index:targets.length+i, part, mode:display ? 'display' : 'inline', status:'ready', warnings:[]
      }));
      targets.push(...rows);
      let prepared, align;
      try {
        if (forward) {
          const layout = checkGroup(group,measure,rows);
          align = layout.align;
          prepared = [];
          for (const [i,math] of members.entries()) prepared.push(await toNative(math,display,rows[i],layout.limits,render));
        } else prepared = await fromNative(node,story,zip,budget,rows[0]);
      } catch (error) {
        if (error.code === 'DOCX_PART_LIMIT' || error.name === 'AbortError') throw error;
        for (const row of rows) {
          row.status = 'skipped';
          row.reason = (rows.length > 1 ? 'Display group preserved. ' : '') + error.message;
          row.unsupported = error.structure ?? error.code ?? 'conversion';
        }
        return {group};
      }
      return {group,prepared,align};
    }
    for await (const {group,prepared,align} of renderRows(groups,prepare,{parallel:forward,signal})) {
      await checkpoint?.();
      if (!prepared) continue;
      const {node,members} = group;
      // Commit only fully prepared groups. Package/serialization failures
      // below this point abort the entire copy, never a partially edited ZIP.
      if (forward) {
        for (const item of prepared) added += item.ole.length + item.png.length;
        if (added > DOCX_BYTES) throw Error('Generated equations exceed DOCX size limit');
        if (!dryRun) replaceMath(group,story,prepared.map(data => insertObject(story,writer,data,ids,align,expected)),align);
      } else if (!dryRun) {
        const {run,math,image,path,imagePath} = prepared;
        run.parentNode.replaceChild(math,run);
        const object = {...story,path,imagePath};
        writer.retireRelation(object,node,'oleObject');
        if (image) writer.retireRelation(object,image,'image');
      }
      if (!dryRun) {
        story.mathCount += forward ? -members.length : 1;
        story.objectCount += forward ? members.length : -1;
        changed.set(relPart,story);
      }
    }
  }
  const ready = targets.filter(t => t.status === 'ready').length;
  const blocked = !dryRun && !allowSkipped && ready !== targets.length;
  const summary = {total:targets.length,ready,converted:dryRun || blocked ? 0 : ready,skipped:targets.length-ready,
    warnings:targets.reduce((sum,t) => sum + t.warnings.length,0)};
  const unsupportedStructures = [...new Set(targets.filter(t => t.unsupported).map(t => t.unsupported))];
  const planSha256 = hash(JSON.stringify([sourceSha256,direction,targets]));
  const report = {schema:'equationlab.omml-convert.v1',direction,sourceSha256,planSha256,dryRun,summary,targets,unsupportedStructures};
  if (dryRun || blocked) return {report};
  if (!changed.size) return {buffer:bytes,report};
  for (const row of targets) if (row.status === 'ready') row.status = 'converted';
  await writer.finishRelationships(changed);
  const serializer = new XMLSerializer();
  for (const {part,partDoc} of changed.values()) writer.writeXml(part,serializer.serializeToString(partDoc));
  const buffer = await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
  await verifyCopy(buffer,changed,expected);
  signal?.throwIfAborted();
  return {buffer,report};
}
