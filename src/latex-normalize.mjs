// Only fold the Mathematical Alphanumeric Symbols block. Applying NFKC to
// the whole equation would turn superscripts, spacing or letterlike symbols
// into ordinary characters, even inside text and native metadata.
const alphabets = [
  'mathbf', 'mathit', 'boldsymbol', 'mathcal', 'mathcal', '', 'mathbb',
  'mathbf', 'mathsf', 'mathbf mathsf', 'mathit mathsf', 'boldsymbol mathsf', 'mathtt',
];

function mathLetter(character) {
  const code = character.codePointAt(0);
  const letter = character.normalize('NFKC');
  if (letter === character) return character; // Unassigned code point.
  let style;
  if (code <= 0x1d6a3) {
    style = alphabets[Math.floor((code - 0x1d400) / 52)];
    // MTCode has no complete fraktur, lowercase script or lowercase
    // double-struck alphabet. Preserve the letter in those cases.
    if (style === 'mathcal' && !/[A-Zego]/.test(letter)) style = '';
    if (style === 'mathbb' && !/[A-Z]/.test(letter)) style = '';
  } else if (code >= 0x1d6a8 && code <= 0x1d7c9) {
    style = ['mathbf','mathit','boldsymbol','mathbf','boldsymbol'][Math.floor((code-0x1d6a8)/58)];
  } else if (code >= 0x1d7ce) {
    style = ['mathbf','','mathsf','mathbf mathsf','mathtt'][Math.floor((code-0x1d7ce)/10)];
  }
  return style ? style.split(' ').reduceRight((body,name)=>'\\'+name+'{'+body+'}',letter) : letter;
}

function groupAt(text, index) {
  while (/\s/.test(text[index] ?? '')) index++;
  if (text[index] !== '{') return;
  let depth = 1;
  for (let end = index + 1; end < text.length; end++) {
    if (text[end] === '\\') end++;
    else if (text[end] === '{') depth++;
    else if (text[end] === '}' && --depth === 0) return {start:index + 1, end};
  }
  throw Error('Unclosed group');
}

function normalize(text, depth) {
  if (depth > 100) throw Error('LaTeX nesting limit');
  const tokens = /\\(?:[A-Za-z]+|.)|[\u{1d400}-\u{1d7ff}]/gu;
  let result = '', start = 0, match;
  while ((match = tokens.exec(text))) {
    result += text.slice(start, match.index);
    const token = match[0], command = token.slice(1);
    if (token[0] !== '\\') result += mathLetter(token);
    else if (command === 'bm') result += '\\boldsymbol';
    else if (command === 'textbf') result += '\\mathbf';
    // A single Word object has no internal line-break opportunities. Let
    // native fences set their own spacing, but keep rejecting other negative
    // kerns (in particular, x\!y must not silently become xy).
    else if (/^(?:[bB]igg?[lrm]?|textstyle|allowbreak)$/.test(command)) result += ' ';
    else if (command === '!' && /^\s*\\(?:left|[bB]igg?l)(?![A-Za-z])/.test(text.slice(tokens.lastIndex))) result += ' ';
    else if (command === 'middle' && /^\s*\|/.test(text.slice(tokens.lastIndex))) result += ' ';
    else if (['text','textrm','mtfont','operatorname','substack','pmod'].includes(command)) {
      const group = groupAt(text, tokens.lastIndex);
      if (!group) result += token;
      else {
        if (command === 'substack' || command === 'pmod') {
          const body = normalize(text.slice(group.start, group.end),depth + 1);
          result += command === 'substack' ? '{\\begin{gathered}' + body + '\\end{gathered}}'
            : '{\\quad(\\mathrm{mod}\\ ' + body + ')}';
        } else result += text.slice(match.index, group.end + 1);
        tokens.lastIndex = group.end + 1;
      }
    } else result += token;
    start = tokens.lastIndex;
  }
  return result + text.slice(start);
}

/** Normalize pasted math only. Native wire comparisons use the strict parser. */
export function normalizeLatex(input) {
  if (typeof input !== 'string') throw Error('Formula must be LaTeX text');
  if (input.length > 100000) throw Error('LaTeX input limit');
  if (!/\\(?:bm|textbf|substack|pmod|[bB]ig|middle|textstyle|allowbreak|!)|[\u{1d400}-\u{1d7ff}]/u.test(input)) return input;
  return normalize(input, 0);
}
