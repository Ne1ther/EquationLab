import CFB from 'cfb';
import {normalizeLatex} from './latex-normalize.mjs';
import {cmykToHex} from './public-latex.mjs';
import {createHash} from 'node:crypto';
import { readFileSync } from 'node:fs';
import {integralMacroName,integralMacroVariation,integralGlyphs,integralLoopPosition} from './integral-templates.mjs';
import {euclidZeroWidth,isEuclidZeroWidth,legacyGlyph,mathFontPosition,mtExtraPosition} from './legacy-glyphs.mjs';
import {writeCompoundStorage} from './compound-storage.mjs';
import {patchTypography,readTypography} from './typography-native.mjs';
import {defaultTextEncoding,eastAsianRunFont,eastAsianTextFont,extendedTextFont,isLegacyTextFont,textFontFallbacks} from './native-text-fonts.mjs';

export const template = JSON.parse(readFileSync(new URL('./resources/ole-template.json', import.meta.url)));
const b64 = s => Buffer.from(s, 'base64');
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const cat = (...parts) => Buffer.concat(parts.map(p => Buffer.isBuffer(p) ? p : Buffer.from(p)));
// The v5 spec defines length framing for all future records. MathType's
// record 102 is an equation comment (type and data), with no layout role.
const COMMENT_RECORD = 102;
// Automatic x and explicitly choosing Variable produce identical CHAR bytes.
// A skippable v5 comment marks that choice on the immediately following CHAR.
// The actual binding is always in CHAR/EQN_PREFS or FONT_STYLE_DEF.
const selectionTag=Buffer.from('ELStyle\0v1\0');
const selectionComment=cat([COMMENT_RECORD,selectionTag.length],selectionTag);
// CHAR's function-start bit cannot say where a function ends if the next
// variable uses the same face. Tag each participating CHAR, never its value:
// letter edits still read the current MTCode and other readers can skip this.
const styleRoles=['function','operator','text','familyText'].map(role=>{
  const tag=Buffer.from('ELStyle\0v1:'+role+'\0');
  return {role,tag,comment:cat([COMMENT_RECORD,tag.length],tag)};
});
const roleComments=new Map(styleRoles.map(({role,comment})=>[role,comment]));
// User 1/2 are faces 9/10 in EQN_PREFS. Face 11 is reserved for MT Extra.
const selectionFaces=new Map([[1,1],[2,2],[3,3],[7,7],[10,9],[11,10]]);
const selectionSlots=new Map([...selectionFaces].map(([slot,face])=>[face,slot]));
const validFamily=family=>!!family?.trim()&&[...family].length<=128&&!/\p{Cc}/u.test(family);
const isDefinition = type => [8,15,16,17,18,19].includes(type);
const isSizeRecord = type => type >= 9 && type <= 14;
function nativeError(message, code='native-unsupported', details={}) {
  return Object.assign(Error(`${message}; original native data remains unchanged`), {code,...details});
}
// MathType for Windows can put a local ANSI family name in FONT_DEF without
// declaring the host code page. Recognize the observed GBK name for SimSun.
const windowsSimSunName = Buffer.from('cbcecce5', 'hex');
const windowsFanHeitiName = Buffer.from('41646f626520b7b1badaf377205374642042','hex');
// The original Equation Lab round-trip QA generated these two known objects
// with an automatic STIX fallback for fixed square brackets. DSMT headers
// and FONT_DEF placement alone cannot identify this legacy exporter.
const legacyAutomaticStixNative = new Set([
  '84e445755eb5c93419f44165a6cdb44e1e642cb1718bc0a467dc7c99122abfe2',
  '32637369177354308eaf8a179156d1ddc04dbb3b8aacd35618d02a367f946384',
]);

export class MtefReader {
  constructor(data) { this.b = Buffer.from(data); this.p = 0; this.nodes = 0; }
  byte() { if (this.p >= this.b.length) throw Error('Truncated MTEF'); return this.b[this.p++]; }
  word() { return this.byte() | this.byte() << 8; }
  signedWord() { const n=this.word(); return n>=32768?n-65536:n; }
  uint() { const n = this.byte(); return n === 255 ? this.word() : n; }
  sint() { const n = this.byte(); return n === 255 ? this.word() - 32768 : n - 128; }
  zstrBytes() { const p = this.p; while (this.byte()) {} return this.b.subarray(p, this.p - 1); }
  zstr() { return this.zstrBytes().toString('utf8'); }
  skip(n) { if (n < 0 || this.p + n > this.b.length) throw Error('Invalid MTEF length'); this.p += n; }
  nudge() {
    const x=this.byte(),y=this.byte();
    return x===128&&y===128?[this.signedWord(),this.signedWord()]:[x-128,y-128];
  }
  ruler(depth) {
    if(this.b[this.p]!==7)throw nativeError('Expected a RULER record','native-record',{recordType:7});
    return this.record(depth);
  }
  dimensions() {
    const count = this.byte(), values = []; let current = [];
    while (values.length < count) {
      const v = this.byte();
      for (const nibble of [v >> 4, v & 15]) {
        if (values.length === count) break;
        if (nibble === 15) { values.push(current); current = []; } else current.push(nibble);
      }
    }
    return values;
  }
  list(depth = 0) {
    if (depth > 100) throw Error('MTEF nesting limit');
    const nodes = [];
    while (true) {
      const n = this.record(depth);
      if (n.type === 0) break;
      const marker=nodes.at(-1);
      if(n.type===2&&marker?.selectionTag){
        if(marker.styleRole)n.styleRole=marker.styleRole;
        if(n.styleRole!=='familyText')n.explicitSelection=true;
      }
      nodes.push(n);
    }
    return nodes;
  }
  record(depth = 0) {
    if (++this.nodes > 100000) throw Error('MTEF node limit');
    const start = this.p, type = this.byte(), n = { type, start };
    if (type === 0 || (type >= 10 && type <= 14)) {}
    else if (type === 19) n.name = this.zstr();
    else if (type === 17) {
      n.encoding = this.uint();
      const name = this.zstrBytes();
      n.name=name.toString('utf8');
      if(this.platform===1&&name.equals(windowsSimSunName)){
        n.sourceName='宋体';
        n.name='SimSun';
      }
      // 7.8 selects Adobe Fan Heiti for Han text on some Chinese systems.
      // Retain the original name/bytes and use the portable Han fallback.
      if(this.platform===1&&name.equals(windowsFanHeitiName)){
        n.sourceName='Adobe 繁黑體 Std B';
        n.name='SimSun';
      }
    }
    else if (type === 18) {
      n.options = this.byte(); n.sizes = this.dimensions(); n.spaces = this.dimensions();
      const count = this.byte(); n.styles = [];
      for (let i = 0; i < count; i++) { const font = this.uint(); n.styles.push({font,style:font ? this.byte() : 0}); }
    } else if (type === 8) { n.font = this.uint(); n.style = this.byte(); }
    else if (type === 9) {
      const size = this.byte();
      if (size === 101) { n.pointSize = this.word(); }
      else if (size === 100) { n.logicalSize = this.byte(); n.delta = this.word(); if (n.delta >= 32768) n.delta -= 65536; }
      else { n.logicalSize = size; n.delta = this.byte()-128; }
    }
    else if (type === 15) n.color = this.uint();
    else if (type === 16) { n.options = this.byte(); n.components=Array.from({length:n.options&1?4:3},()=>this.word()); if (n.options & 4) n.name=this.zstr(); }
    else if (type === 7) { const count=this.byte(); n.tabs=Array.from({length:count},()=>({type:this.byte(),position:this.word()})); }
    else if (type >= 100) {
      const length=this.uint(),offset=this.p;this.skip(length);
      if(type===COMMENT_RECORD){
        const data=this.b.subarray(offset,this.p);
        if(data.equals(selectionTag))n.selectionTag=true;
        else{
          const marker=styleRoles.find(({tag})=>data.equals(tag));
          if(marker){n.selectionTag=true;n.styleRole=marker.role;}
        }
      }
      if(type===COMMENT_RECORD&&this.platform===1){
        const label='TeX Input Language\0',comment=this.b.toString('latin1',offset,this.p);
        if(comment.startsWith(label)&&comment.endsWith('\0'))n.texInput=comment.slice(label.length,-1);
      }
    }
    else if ([1,2,3,4,5,6].includes(type)) {
      n.options = this.byte();
      // Original CHAR writer 0x66d520 also emits 0x40 unparsed input and
      // 0x80 bad input. Preserve these status bits even when preview rejects.
      const mask = type === 1 ? 15 : type === 2 ? 255 : type === 4 ? 10 : 8;
      if (n.options & ~mask) throw nativeError(`Unknown MTEF options ${n.options} for record ${type}`,'native-record',{recordType:type});
      if (n.options & 8) n.nudge=this.nudge();
      if (type === 1) {
        if (n.options & 4) n.lineSpacing=this.signedWord();
        if (n.options & 2) n.ruler=this.ruler(depth + 1);
        n.children = n.options & 1 ? [] : this.list(depth + 1);
      } else if (type === 2) {
        n.typeface = this.sint();
        if (!(n.options & 32)) { n.codeOffset = this.p; n.code = this.word(); }
        if (n.options & 4) { n.fontPositionOffset = this.p; n.fontPosition = this.byte(); n.fontPositionSize = 1; }
        if (n.options & 16) { n.fontPositionOffset = this.p; n.fontPosition = this.word(); n.fontPositionSize = 2; }
        if (n.options & 1) n.children = this.list(depth + 1);
      } else if (type === 3) {
        n.selector = this.byte(); const v = this.byte(); n.variation = v & 128 ? (v & 127) | this.byte() << 8 : v;
        n.templateOptions = this.byte(); n.children = this.list(depth + 1);
      } else if (type === 4) {
        n.halign = this.byte(); n.valign = this.byte(); if (n.options & 2) n.ruler=this.ruler(depth + 1);
        n.children = this.list(depth + 1);
      } else if (type === 5) {
        n.valign = this.byte(); n.hjust = this.byte(); n.vjust = this.byte(); n.rows = this.byte(); n.cols = this.byte();
        n.rowPartitions = Array.from({length:Math.ceil((n.rows + 1) / 4)},()=>this.byte());
        n.colPartitions = Array.from({length:Math.ceil((n.cols + 1) / 4)},()=>this.byte());
        n.children = this.list(depth + 1);
      } else n.embellishment = this.byte();
    } else throw nativeError(`Unsupported MTEF record ${type} at ${start}`,'native-record',{recordType:type});
    n.end = this.p; return n;
  }
  read({allowTrailing = false} = {}) {
    if (this.byte() !== 5) throw Error('This prototype supports MTEF v5 only');
    const platform = this.platform = this.byte(), product = this.byte(), major = this.byte(), minor = this.byte();
    const application = this.zstr(), options = this.byte(), headerEnd = this.p;
    const records = this.list();
    if (!allowTrailing && this.p !== this.b.length) throw Error(`Trailing MTEF bytes: ${this.b.length - this.p}`);
    return { platform, product, major, minor, application, options, headerEnd, records, consumed:this.p };
  }
}

export function parseNative(native) {
  native = Buffer.from(native);
  if (native.length < 28) throw Error('Invalid Equation Native header or length');
  const h = native.readUInt16LE(0), len = native.readUInt32LE(8);
  if (h !== 28 || len !== native.length - h) throw Error('Invalid Equation Native header or length');
  const data=native.subarray(h),parsed=new MtefReader(data).read();
  if(parsed.records.some(n=>n.type===17&&n.name==='STIX Two Math')&&legacyAutomaticStixNative.has(createHash('sha256').update(native).digest('hex')))parsed.legacyAutomaticStix=true;
  return {data,header:native.subarray(0,h),parsed};
}

export function inspectOle(buffer) {
  const cfb = CFB.read(buffer, {type:'buffer'});
  const entry = CFB.find(cfb, 'Equation Native');
  if (!entry) throw Error('Selected object has no Equation Native stream');
  const native = Buffer.from(entry.content), result = parseNative(native);
  return { cfb, native, ...result };
}

export function wrapNative(native, sourceOle) {
  const cfb = sourceOle ? CFB.read(sourceOle, {type:'buffer'}) : CFB.utils.cfb_new({root:'Root Entry'});
  if (!sourceOle) {
    cfb.FileIndex[0].clsid = '03ce020000000000c000000000000046';
    for (const [name, value] of Object.entries(template.streams)) CFB.utils.cfb_add(cfb, name, b64(value));
  }
  CFB.utils.cfb_add(cfb, 'Equation Native', native);
  return writeCompoundStorage(cfb);
}

// MTEF v5 structure comes from WIRIS' published specification. Two published
// errata (big-operator limit bits and slot order) are anchored to actual MathType
// toolbar records; see evidence/mtef-extended-validation.json.
const glyphs = {
 nsubset:'⊄',vardiamondsuit:'♦',varheartsuit:'♥',
 centerdot:'\ue98f',
 alpha:'α',beta:'β',gamma:'γ',delta:'δ',epsilon:'ϵ',varepsilon:'ε',zeta:'ζ',eta:'η',theta:'θ',vartheta:'ϑ',iota:'ι',kappa:'κ',varkappa:'ϰ',lambda:'λ',mu:'μ',nu:'ν',xi:'ξ',omicron:'ο',pi:'π',varpi:'ϖ',rho:'ρ',varrho:'ϱ',sigma:'σ',varsigma:'ς',tau:'τ',upsilon:'υ',phi:'ϕ',varphi:'φ',chi:'χ',psi:'ψ',omega:'ω',
 Gamma:'Γ',Delta:'Δ',Theta:'Θ',Lambda:'Λ',Xi:'Ξ',Pi:'Π',Sigma:'Σ',Upsilon:'Υ',Phi:'Φ',Psi:'Ψ',Omega:'Ω',
  times:'×',cdot:'⋅',div:'÷',pm:'±',mp:'∓',le:'≤',leq:'≤',ge:'≥',geq:'≥',ne:'≠',neq:'≠',approx:'≈',equiv:'≡',sim:'∼',simeq:'≃',propto:'∝',ll:'≪',gg:'≫',infty:'∞',partial:'∂',nabla:'∇',ell:'ℓ',hbar:'ℏ',Re:'ℜ',Im:'ℑ',emptyset:'∅',varnothing:'∅',forall:'∀',exists:'∃',nexists:'∄',in:'∈',notin:'∉',ni:'∋',subset:'⊂',supset:'⊃',subseteq:'⊆',supseteq:'⊇',cup:'∪',cap:'∩',setminus:'∖',land:'∧',lor:'∨',neg:'¬',lnot:'¬',oplus:'⊕',otimes:'⊗',odot:'⊙',circ:'∘',bullet:'•',star:'⋆',ast:'∗',perp:'⊥',parallel:'∥',angle:'∠',triangle:'△',square:'□',therefore:'∴',because:'∵',to:'→',rightarrow:'→',leftarrow:'←',leftrightarrow:'↔',Rightarrow:'⇒',Leftarrow:'⇐',Leftrightarrow:'⇔',mapsto:'↦',uparrow:'↑',downarrow:'↓',updownarrow:'↕',dots:'…',ldots:'…',cdots:'⋯',vdots:'⋮',ddots:'⋱',prime:'′',degree:'°',colon:':',langle:'⟨',rangle:'⟩',lfloor:'⌊',rfloor:'⌋',lceil:'⌈',rceil:'⌉',lbrace:'{',rbrace:'}',vert:'|',lvert:'|',rvert:'|',Vert:'‖',lVert:'‖',rVert:'‖',backslash:'\\'
};
const originalNativeGlyphs=new Set(Object.values(glyphs));
Object.assign(glyphs,{
 leqq:'≦',geqq:'≧',leqslant:'⩽',geqslant:'⩾',nleq:'≰',ngeq:'≱',nless:'≮',ngtr:'≯',lesssim:'≲',gtrsim:'≳',lessapprox:'⪅',gtrapprox:'⪆',lessgtr:'≶',gtrless:'≷',lesseqgtr:'⋚',gtreqless:'⋛',prec:'≺',succ:'≻',preceq:'≼',succeq:'≽',precsim:'≾',succsim:'≿',doteq:'≐',doteqdot:'≑',fallingdotseq:'≒',risingdotseq:'≓',triangleq:'≜',coloneqq:'≔',eqqcolon:'≕',bumpeq:'≏',Bumpeq:'≎',asymp:'≍',cong:'≅',ncong:'≇',nsim:'≁',simeq:'≃',nparallel:'∦',mid:'∣',nmid:'∤',models:'⊨',vdash:'⊢',dashv:'⊣',Vdash:'⊩',Vvdash:'⊪',nvdash:'⊬',nvDash:'⊭',Subset:'⋐',Supset:'⋑',sqsubset:'⊏',sqsupset:'⊐',sqsubseteq:'⊑',sqsupseteq:'⊒',nsubseteq:'⊈',nsupseteq:'⊉',subsetneq:'⊊',supsetneq:'⊋',uplus:'⊎',sqcap:'⊓',sqcup:'⊔',amalg:'⨿',wr:'≀',diamond:'⋄',bigtriangleup:'△',bigtriangledown:'▽',triangleleft:'◁',triangleright:'▷',lhd:'⊲',rhd:'⊳',unlhd:'⊴',unrhd:'⊵',boxplus:'⊞',boxminus:'⊟',boxtimes:'⊠',boxdot:'⊡',ominus:'⊖',oslash:'⊘',dagger:'†',ddagger:'‡',aleph:'ℵ',beth:'ℶ',gimel:'ℷ',daleth:'ℸ',wp:'℘',hslash:'ℏ',imath:'ı',jmath:'ȷ',mho:'℧',top:'⊤',bot:'⊥',surd:'√',checkmark:'✓',vartriangle:'△',blacktriangle:'▲',blacktriangledown:'▼',blacksquare:'■',lozenge:'◊',blacklozenge:'◆',clubsuit:'♣',diamondsuit:'♢',heartsuit:'♡',spadesuit:'♠',longrightarrow:'⟶',longleftarrow:'⟵',longleftrightarrow:'⟷',Longrightarrow:'⟹',Longleftarrow:'⟸',Longleftrightarrow:'⟺',longmapsto:'⟼',hookrightarrow:'↪',hookleftarrow:'↩',leftharpoonup:'↼',leftharpoondown:'↽',rightharpoonup:'⇀',rightharpoondown:'⇁',rightleftharpoons:'⇌',leftrightharpoons:'⇋',nearrow:'↗',searrow:'↘',swarrow:'↙',nwarrow:'↖',Uparrow:'⇑',Downarrow:'⇓',Updownarrow:'⇕',leadsto:'⇝',rightsquigarrow:'⇝',rightleftarrows:'⇄',leftrightarrows:'⇆',twoheadrightarrow:'↠',twoheadleftarrow:'↞',lbrack:'[',rbrack:']'
});
Object.assign(glyphs,{iddots:'⋰',measuredangle:'∡',sphericalangle:'∢',bigcirc:'○',nsupset:'⊅',wedgeq:'≙',digamma:'ϝ',Digamma:'Ϝ',lBrack:'⟦',rBrack:'⟧',llbracket:'⟦',rrbracket:'⟧',backprime:'‵',frown:'⌢',smile:'⌣'});
export const supportedGlyphs=Object.freeze({...glyphs});
const nativeMathGlyphs=new Set(['∬','∭','∐','∮','∯','∰','∲','∳','⨁',...Object.values(glyphs).filter(c=>!originalNativeGlyphs.has(c)&&c.charCodeAt(0)>127)]);
const nativeGreekGlyphs=new Set(['ϰ','ϱ','ϵ']);
// MTCode is 16-bit. Use the Letterlike code where one exists, otherwise
// the Euclid private code. Both forms share the same resolved outline.
function capitalCode(base,i){
 const code=base+i,{unicode}=legacyGlyph(code);
 return String.fromCharCode(unicode<=0xffff?unicode:code);
}
const scriptLetters={e:'ℯ',g:'ℊ',o:'ℴ'};
for(let i=0;i<26;i++)scriptLetters[String.fromCharCode(65+i)]=capitalCode(0xf100,i);
for(const value of Object.values(scriptLetters))nativeMathGlyphs.add(value);
// Actual CoreText checks against the shipping macOS Symbol face show these
// existing commands have no glyph. Author their real native font explicitly;
// a renderer-only fallback would leave Word's saved object inconsistent.
for(const code of [0x2213,0x2243,0x226a,0x226b,0x2113,0x210f,0x2204,0x220b,0x2216,0x2299,0x2218,0x22c6,0x2225,0x25b3,0x25a1,0x2235,0x21a6,0x2195,0x22ef,0x22ee,0x22f1])nativeMathGlyphs.add(String.fromCharCode(code));
// Both families ship with Windows 10/11. The Cambria Math cmap lacks these
// glyphs, which the Windows Segoe UI Symbol cmap provides.
const segoeMathGlyphs=new Set([0x2035,0x25b2,0x25b7,0x25bc,0x25bd,0x25c1,0x25c6,0x2662,0x2663,0x2713]);
function windowsMathFont(code){return segoeMathGlyphs.has(code)?'Segoe UI Symbol':'Cambria Math';}
export function usesBundledMathOutline(code,font,encoding){
  // A Unicode text symbol can share its family and code point with a math
  // symbol. WinAllCodePages distinguishes the text font definition.
  if(font.toLowerCase()==='segoe ui symbol'&&encoding==='WinAllCodePages')return false;
  const value=String.fromCharCode(code);
  return (nativeMathGlyphs.has(value)||nativeGreekGlyphs.has(value))&&font.toLowerCase()===windowsMathFont(code).toLowerCase();
}
const reverseGlyphs = Object.fromEntries(Object.entries(glyphs).map(([k,v])=>[v,`\\${k} `]));
const functions = new Set(['sin','cos','tan','cot','sec','csc','arcsin','arccos','arctan','sinh','cosh','tanh','coth','log','ln','lg','exp','det','dim','ker','arg','gcd','hom','Pr']);
const bigOperators = {
 bigoplus:{selector:22,value:'⨁',sum:true},
 sum:{selector:16,value:'∑',sum:true},prod:{selector:17,value:'∏',sum:true},coprod:{selector:18,value:'∐',sum:true},bigcup:{selector:19,value:'∪',sum:true},bigcap:{selector:20,value:'∩',sum:true},
 int:{selector:15,value:'∫',variant:1},iint:{selector:15,value:'∬',variant:2},iiint:{selector:15,value:'∭',variant:3},oint:{selector:15,value:'∮',variant:5},oiint:{selector:15,value:'∯',variant:6},oiiint:{selector:15,value:'∰',variant:7},varointclockwise:{selector:15,value:'∲',variant:9},ointctrclockwise:{selector:15,value:'∳',variant:13}
};
const reverseSpaces = {'\u2009':'\\,','\u2005':'\\:','\u2004':'\\;','\u2003':'\\quad ','\u2002':'\\enspace ',' ':'\\ '};
// Space (24) is a control face. 7.8 translates \, to a fixed point and
// escaped space to EF03. EF01 is zero width, not a negative TeX kern.
const spaceCodes=new Map([['thinspace',0xef02],[':',0xef03],[';',0xef04],['quad',0xef05],['qquad',0xef06],[',',0xef08]]);
const spaceLatex=new Map([...spaceCodes].map(([name,code])=>[code,'\\'+name+(name.length>1?' ':'')]));
for(const id of [1,7])spaceLatex.set(0xef00+id,'\\mtspace{'+id+'}');
const fencePairs = [['⟨','⟩'],['(',')'],['{','}'],['[',']'],['|','|'],['‖','‖'],['⌊','⌋'],['⌈','⌉'],['⟦','⟧']];
// MathType's expanding CHAR records use side-specific MTCode from the 7.8
// template definitions. The LaTeX delimiters above describe their appearance.
const fenceNativeCodes = {0:[0x2329,0x232a],4:[0xec07,0xec08],5:[0xec09,0xec0a],6:[0xf8f0,0xf8fb],7:[0xf8ee,0xf8f9],8:[0x301a,0x301b]};
const accentCodes = {dot:2,ddot:3,dddot:4,ddddot:24,hat:9,tilde:8,vec:11,overrightarrow:11,overleftarrow:12,overleftrightarrow:13,bar:17,underdot:25,underddot:26,underdddot:27,underddddot:28,undertilde:30,underleftarrow:34,underrightarrow:33,underleftrightarrow:35};
const accentCommands = Object.fromEntries(Object.entries(accentCodes).map(([k,v])=>[v,k]));
// Embellishment 11 is a single-character vector accent. The expanding arrow
// template is decoded separately below; using it here clips a full-size arrow
// to a narrow character's advance in the SVG/PDF preview.
Object.assign(accentCommands,{10:'not',11:'vec'});
const primeCounts={5:1,6:2,18:3};
const primeEmbellishments=[5,6,18];
const seqNode = items => ({kind:'seq',items});
const emptyNode = n => !n || n.kind==='seq' && n.items.every(emptyNode);
const onlyChar = n => n?.kind==='char' ? n : n?.kind==='seq' && n.items.length===1 ? onlyChar(n.items[0]) : null;
function compoundIntegralGlyphs(command){
  const {value,variant}=bigOperators[command];
  return command==='iint'||command==='iiint'
    ?seqNode(Array.from({length:variant},()=>({kind:'char',value:'∫'})))
    :{kind:'char',value};
}
const preservedMacro=(command,...args)=>'\\'+command+args.map(value=>`{${value===''?'{}':value}}`).join('');
const embellishmentMacro=id=>'mtemb'+(id-2<26?String.fromCharCode(65+id-2):'A'+String.fromCharCode(65+id-28));
const embellishmentMacroIds=new Map(Array.from({length:36},(_,i)=>[embellishmentMacro(i+2),i+2]));
const pileRelations=new Set([...'=<>≤≥≠≈≡∼≃≅≇≁≍≦≧⩽⩾≪≫≰≱≮≯≲≳⪅⪆≶≷⋚⋛≺≻≼≽≾≿≐≑≒≓≜≙≔≕≏≎∝∈∉∋⊂⊃⊆⊇⊄⊅⊈⊉⊊⊋⊏⊐⊑⊒⊥∣∤∥∦⊨⊢⊣⊩⊪⊬⊭→←↔⇒⇐⇔↦↪↩⇌⇋⇄⇆⟶⟵⟷⟹⟸⟺⟼⇝↠↞↑↓↕⇑⇓⇕']);
const isPileRelation=record=>record.type===2&&pileRelations.has(String.fromCharCode(record.code));

/** A deliberately bounded LaTeX grammar. Unsupported commands are errors, never
 * ignored. It accepts the common MathLive output families used by the editor. */
export function latexAst(input) {
  return parseLatex(normalizeLatex(input));
}

function parseLatex(input,compareInk=false) {
  if (typeof input!=='string') throw Error('Formula must be LaTeX text');
  let text=input.trim();
  if ((text.startsWith('\\(')&&text.endsWith('\\)'))||(text.startsWith('\\[')&&text.endsWith('\\]'))) text=text.slice(2,-2);
  else if (text.startsWith('$$')&&text.endsWith('$$')) text=text.slice(2,-2);
  else if (text.startsWith('$')&&text.endsWith('$')) text=text.slice(1,-1);
  if (text.length>100000) throw Error('LaTeX input limit');
  let p=0,depth=0;
  // Only a formula-wide declaration can set the shared MATRIX preferences.
  const declaration=/^\s*\\setlength\s*\{\s*\\arraycolsep\s*\}\s*\{([^{}]*)\}/.exec(text);
  let matrixColumns,matrixGap,hasMatrix=false;
  if(declaration){
    matrixColumns=dimension32(declaration[1],2);
    if(matrixColumns<0)throw Error('Negative matrix column spacing is unsupported');
    p=declaration[0].length;
  }
  function white(){while(p<text.length&&/\s/.test(text[p]))p++;}
  function control(){
    if(text[p++]!=='\\')throw Error('Expected LaTeX command');
    const m=/^[A-Za-z]+/.exec(text.slice(p));if(m){p+=m[0].length;return m[0];}
    if(p===text.length)throw Error('Incomplete LaTeX command');return text[p++];
  }
  // A TeX argument without braces is ONE atom. Consuming its postfix here
  // incorrectly changes x_i^2 into x_{i^2}, or an integral's two limits into one.
  function group(){white();if(text[p]==='{'){p++;return seq('}');}return atom();}
  function alphabetArgument(){
    white();
    if(/^[A-Za-z]$/.test(text[p]??''))return text[p++];
    return textGroup();
  }
  function textGroup(literal=false){
    white();if(text[p++]!=='{')throw Error('Text/style command requires a braced argument');
    let s='',level=1;
    while(p<text.length){const c=text[p++];if(c==='{'){if(literal)throw Error('Unexpected group inside style argument');level++;continue;}if(c==='}'){if(--level===0)return s;continue;}
      if(c==='\\'){const next=text[p++];if(next===undefined||!/[{}%$#&_\\ ]/.test(next))throw Error('Unsupported command inside text argument');s+=next;}else s+=c;}
    throw Error('Unclosed text group');
  }
  function dimension32(raw,factor=1){
    const match=/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(pt|bp|pc|in|cm|mm|dd|cc|sp)$/i.exec(raw.trim());
    const name=factor===2?'matrix column spacing':'row spacing';
    if(!match)throw Error('Explicit '+name+' requires an absolute TeX dimension');
    // Equation Native dimensions use PostScript points (1/72 inch), while TeX
    // pt is 1/72.27 inch. Keep TeX's physical units exact before quantizing to
    // MTEF's signed 1/32 point LINE field.
    const texPoint=72/72.27,points=Number(match[1])*({pt:texPoint,bp:1,pc:12*texPoint,in:72,cm:72/2.54,mm:72/25.4,dd:1.07*texPoint,cc:12*1.07*texPoint,sp:texPoint/65536}[match[2].toLowerCase()]);
    const value=Math.round(points*factor*32);if(!Number.isFinite(points)||value < -32768||value>32767)throw Error('Explicit '+name+' exceeds the MTEF range');
    return value;
  }
  function parseRowSpacing(){
    white();
    if(text[p]!=='[')return undefined;
    const end=text.indexOf(']',p+1);if(end<0)throw Error('Unclosed row spacing');
    const value=dimension32(text.slice(p+1,end));
    p=end+1;return value;
  }
  function delimiter(){
    white();const command=text[p]==='\\';let d=command?control():text[p++];if(command&&d==='|')d='‖';
    if(glyphs[d])d=glyphs[d];if(d==='|')d='|';if(d==='.')return '.';
    if(!fencePairs.flat().includes(d)&&![')',']','(' ,'['].includes(d))throw Error(`Unsupported fence ${d}`);
    return d;
  }
  function environment(){
    const inputEnv=textGroup(),env=({align:'aligned','align*':'aligned',gather:'gathered','gather*':'gathered',split:'aligned'})[inputEnv]??inputEnv,supported=new Set(['matrix','pmatrix','bmatrix','Bmatrix','vmatrix','Vmatrix','cases','aligned','gathered','array']);
    if(!supported.has(env))throw Error(`Unsupported LaTeX environment ${env}`);
    const columnSpec=env==='array'?textGroup():null,columns=columnSpec?.replace(/\|/g,'');
    if(columnSpec&&(!/^[lcr|]+$/.test(columnSpec)||!(/^(l+|c+|r+)$/.test(columns))||columnSpec.includes('||')))throw Error('Only uniformly aligned arrays with single solid partition lines are supported');
    const rows=[],rowRules=[],rowSpacings=[];let row=[];
    while(true){white();if(!row.length&&text.startsWith('\\hline',p)&&!/[A-Za-z]/.test(text[p+6]||'')){control();if(rowRules[rows.length])throw Error('Repeated horizontal rules are unsupported');rowRules[rows.length]=1;white();if(text.startsWith('\\end',p)){control();if(textGroup()!==inputEnv)throw Error(`Mismatched environment ${inputEnv}`);break;}}
      row.push(seq(null,{env,cell:true}));white();
      if(text[p]==='&'){p++;continue;}
      if(text.startsWith('\\\\',p)){p+=2;const spacing=parseRowSpacing();rows.push(row);if(spacing!==undefined)rowSpacings[rows.length-1]=spacing;row=[];continue;}
      if(text.startsWith('\\end',p)&&!/[A-Za-z]/.test(text[p+4]||'')){control();if(textGroup()!==inputEnv)throw Error(`Mismatched environment ${inputEnv}`);if(row.length>1||!emptyNode(row[0])||!rows.length)rows.push(row);break;}
      throw Error(`Unclosed environment ${env}`);
    }
    const cols=Math.max(...rows.map(r=>r.length));
    if(rows.length>31||cols>31)throw Error('MathType matrices support at most 31 rows and 31 columns');
    if(rowSpacings[rows.length-1])throw Error('Explicit row spacing requires a following row');
    if(!['cases','gathered','aligned'].includes(env)){
      hasMatrix=true;
      if(declaration){
        for(let i=0;i<rows.length-1;i++){
          const gap=rowSpacings[i]??0;
          if(matrixGap!==undefined&&gap!==matrixGap)throw Error('Native matrix row spacing must be uniform across the equation');
          matrixGap=gap;
        }
      }else if(rowSpacings.some(value=>value!==0))throw Error('MATRIX cannot store line spacing. Use cases, gathered or aligned for custom row spacing');
    }
    if(env==='cases'&&cols!==2)throw Error('Cases require exactly two columns');
    if(env==='aligned'&&cols!==2)throw Error('Aligned equations support one relation alignment point per row');
    if(columns&&columns.length!==cols)throw Error('Array column declaration does not match its cells');
    if(!['aligned','gathered','cases'].includes(env)&&rows.some(r=>r.length!==cols))throw Error('Matrix rows must contain equal numbers of cells');
    if(env==='gathered'&&cols!==1)throw Error('Gathered equations require one column');
    // aligned/cases permit omitted trailing cells; preserve these as empty slots.
    for(const r of rows)while(r.length<cols)r.push(seqNode([]));
    const colRules=[];if(columnSpec){let c=0;for(const ch of columnSpec){if(ch==='|')colRules[c]=1;else c++;}}
    return {kind:'matrix',env,rows,cols,columns,rowRules,colRules,rowSpacing:rowSpacings};
  }
  function atom(){
    white();const c=text[p++];if(c===undefined)throw Error('Missing formula operand');
    if(c==='{')return {...seq('}'),explicitGroup:true};
    if(c==='\\'){
      p--;const command=control();
      if(command==='eltab')return {kind:'char',value:'\t'};
      if(command==='displaystyle')return {kind:'mathstyle',style:'display'};
      if(command==='mtmissing'){
        const code=textGroup(),position=Number(textGroup()),font=textGroup(),encoding=textGroup(),bits=Number(textGroup());
        if(code==='fffd'&&position===0x6e&&font==='MT Extra'&&encoding==='MTExtra'&&bits===0)return {kind:'replacementGlyph'};
        if(code.toLowerCase()!=='f700'||!Number.isInteger(position)||position<0||position>255||!['Euclid Math One','Euclid Math Two','MT Extra','Symbol','Times New Roman'].includes(font)||!['EuclidMath1','EuclidMath2','MTExtra','Symbol','WinAllBasicCodePages','MTCode'].includes(encoding)||![0,1,2,3].includes(bits))throw Error('Invalid preserved missing glyph');
        return {kind:'missingGlyph',position,font,encoding,bits};
      }
      if(command==='mtstix'){
        const encoding=textGroup(),bits=textGroup(),wire=textGroup(),body=group();
        const parsed=/^([1-9a-f][0-9a-f]{0,3})(?:-([sw])([0-9a-f]{1,4}))?$/.exec(wire);
        if(!/^(?:b[1-4]|u(?:[0-9a-f]{2}){1,128})$/.test(encoding)||!/^[0-3]$/.test(bits)||!parsed||parsed[2]==='s'&&parseInt(parsed[3],16)>255)throw Error('Invalid preserved STIX glyph');
        return {kind:'stixGlyph',body,binding:{encoding,bits:Number(bits),code:parseInt(parsed[1],16),wire,position:parsed[2]?parseInt(parsed[3],16):undefined,widePosition:parsed[2]==='w'}};
      }
      if(command==='mtslot'){
        const slot=textGroup(true);
        if(!selectionFaces.has(Number(slot))||String(Number(slot))!==slot)throw Error('Invalid MathType style slot');
        return {kind:'style',style:{slot:Number(slot)},body:group()};
      }
      if(command==='mtfont'){
        const font=textGroup(true),bits=textGroup(true);
        if(!validFamily(font)||!/^[0-3]$/.test(bits))throw Error('Invalid MathType font family or style bits');
        return {kind:'style',style:{font,bits:Number(bits)},body:group()};
      }
      if(command==='mtcmyk'){
        const channels=Array.from({length:4},()=>textGroup(true));
        if(!channels.every(value=>/^\d{1,4}$/.test(value)&&Number(value)<=1000))throw Error('CMYK components must be integers in 0..1000');
        return {kind:'color',color:channels.map(Number),body:group()};
      }
      if(command==='mtspace'){
        const id=textGroup(true);
        if(!/^[17]$/.test(id))throw Error('Invalid native space');
        return {kind:'space',code:0xef00+Number(id)};
      }
      if(command==='textcolor'){
        const color=textGroup();if(!/^#[0-9a-f]{6}$/i.test(color))throw Error('Color must be a six-digit RGB value');
        return {kind:'color',color:color.toLowerCase(),body:group()};
      }
      if(command==='mtpile'){
        const halign=Number(textGroup()),valign=Number(textGroup()),body=group();let pile=body;
        while(pile?.kind==='seq'&&pile.items.length===1)pile=pile.items[0];
        if(![1,2,3,4].includes(halign)||![0,1,2,3,4].includes(valign)||pile?.kind!=='matrix'||!['gathered','aligned'].includes(pile.env))throw Error('Invalid native pile settings');
        Object.assign(pile,{pileHalign:halign,valign});return body;
      }
      if(command==='elrows'){
        const raw=textGroup(),values=raw===''?[]:raw.split(',').map(Number),body=group();let matrix=body;
        while(matrix?.kind==='seq'&&matrix.items.length===1)matrix=matrix.items[0];
        if(!values.every(v=>Number.isInteger(v)&&v>=-32768&&v<=32767)||matrix?.kind!=='matrix'||!['gathered','aligned'].includes(matrix.env)||values.length!==Math.max(0,matrix.rows.length-1))throw Error('Invalid native pile row spacing');
        matrix.rowSpacing=values;return body;
      }
      if(command==='elruler'){
        const rawPositions=textGroup(),rawTypes=textGroup(),rawCount=textGroup(),positions=rawPositions===''?[]:rawPositions.split(',').map(Number),types=rawTypes===''?[]:rawTypes.split(',').map(Number),count=Number(rawCount);
        if(!Number.isInteger(count)||count<1||count>256||positions.length!==types.length||positions.length>255||positions.some((v,i)=>!Number.isInteger(v)||v<0||v>32767||i&&v<=positions[i-1])||types.some(v=>!Number.isInteger(v)||v<0||v>4))throw Error('Invalid native ruler row');
        const parts=Array.from({length:count},()=>group());return {kind:'tabbedRow',parts,ruler:positions.map((position,i)=>({position,type:types[i]}))};
      }
      if(embellishmentMacroIds.has(command))return {kind:'accent',body:group(),embellishment:embellishmentMacroIds.get(command)};
      if(command==='mtjstat'||command==='overgroup')return {kind:'wideaccent',command:'mtjstat',body:group()};
      if(command==='mtdoublearrow'){
        const raw=textGroup();if(!/^[0-9]+$/.test(raw))throw Error('Invalid native double-arrow variation');const variation=Number(raw);
        if(![5,9,13,21,25,29,37,41,45,6,10,14,22,26,30,38,42,46].includes(variation))throw Error('Unknown original double-arrow variation');
        const above=group(),below=group();if(!(variation&4)&&!emptyNode(above)||!(variation&8)&&!emptyNode(below))throw Error('Hidden double-arrow annotation contains data');
        return {kind:'arrow',command,variation,above,below};
      }
      if(command==='mtpartition'){
        const rows=textGroup(true),cols=textGroup(true),value=group();
        let matrix=value;
        while(matrix.kind==='seq'&&matrix.items.length===1)matrix=matrix.items[0];
        if(matrix.kind!=='matrix'||['aligned','gathered','cases'].includes(matrix.env)||
           !/^[0-3]+$/.test(rows)||!/^[0-3]+$/.test(cols)||rows.length!==matrix.rows.length+1||cols.length!==matrix.cols+1)
          throw Error('Invalid native matrix partition');
        matrix.rowRules=[...rows].map(Number);matrix.colRules=[...cols].map(Number);
        return value;
      }
      if(command==='mtmatrix'){
        const hjust=Number(textGroup()),vjust=Number(textGroup()),valign=Number(textGroup()),value=group();let matrix=value;
        while(matrix.kind==='fence'||matrix.kind==='seq'&&matrix.items.length===1)matrix=matrix.kind==='fence'?matrix.body:matrix.items[0];
        if(matrix.kind!=='matrix'||['aligned','gathered'].includes(matrix.env)||!Number.isInteger(hjust)||!Number.isInteger(vjust)||!Number.isInteger(valign)||![0,1,2].includes(hjust&127)||![0,1,2].includes(vjust&127)||hjust<0||hjust>130||vjust<0||vjust>130||![0,1,2,3,4].includes(valign))throw Error('Native matrix settings require one matrix, optionally wrapped in fences');
        Object.assign(matrix,{hjust,vjust,valign});return value;
      }
      if(command==='mtfrac'){const variation=Number(textGroup());if(![0,1,2,3,6].includes(variation))throw Error('Unknown native fraction variation');return {kind:'fraction',variation,small:!!(variation&1),num:group(),den:group()};}
      if(integralMacroVariation(command)!==undefined){
        const variation=integralMacroVariation(command),raw=textGroup();if(!/^[01]$/.test(raw))throw Error('Unknown native integral option');
        const body=group(),sub=group(),sup=group();if(!(variation&16)&&!emptyNode(sub)||!(variation&32)&&!emptyNode(sup))throw Error('Hidden integral limit contains data');
        return {kind:'expandedintegral',variation,templateOptions:Number(raw),body,sub,sup};
      }
      if(command==='mtbigop'){
        const selector=Number(textGroup()),variation=Number(textGroup());if(![21,22].includes(selector)||![selector===21?0x10:0x50,selector===21?0x20:0x60,selector===21?0x30:0x70].includes(variation))throw Error('Unknown native custom large operator');
        const operator=group(),body=group(),sub=group(),sup=group();if(!(variation&16)&&!emptyNode(sub)||!(variation&32)&&!emptyNode(sup))throw Error('Hidden custom operator limit contains data');
        return {kind:'custombigop',selector,variation,operator,body,sub,sup};
      }
      if(command==='mtdoubleoverline'||command==='mtdoubleunderline')return {kind:'bar',under:command==='mtdoubleunderline',double:true,body:group()};
      if(command==='placeholder'){white();if(text[p]==='['){const end=text.indexOf(']',++p);if(end<0)throw Error('Unclosed placeholder identifier');p=end+1;}group();return seqNode([]);}
      if(['frac','dfrac','tfrac','cfrac','sfrac','nicefrac'].includes(command))return {kind:'fraction',num:group(),den:group(),small:command==='tfrac',variation:['sfrac','nicefrac'].includes(command)?2:command==='tfrac'?1:0};
      if(['binom','dbinom','tbinom'].includes(command)){const num=group(),den=group();return {kind:'fence',left:'(',right:')',body:{kind:'matrix',env:'gathered',rows:[[num],[den]],cols:1}};}
      if(command==='prescript'){const sup=group(),sub=group(),base=group();return {kind:'script',base,sub,sup,pre:true};}
      if(['overbrace','underbrace','overbracket','underbracket'].includes(command))return {kind:'hbrace',body:group(),over:command.startsWith('over'),bracket:command.endsWith('bracket')};
      if(['cancel','bcancel','xcancel','sout'].includes(command))return {kind:'strike',body:group(),variation:{cancel:2,bcancel:4,xcancel:6,sout:1}[command]};
      if(['overparen','overarc'].includes(command))return {kind:'wideaccent',command:'overparen',body:group()};
      if(['underrightarrow','underleftarrow','underleftrightarrow','overrightharpoon','underrightharpoon'].includes(command))return {kind:'widevector',command,body:group()};
      if(['xrightarrow','xleftarrow','xleftrightarrow','xrightleftharpoons','xleftrightharpoons'].includes(command)){white();let below;if(text[p]==='['){p++;below=seq(']');}return {kind:'arrow',command,above:group(),below};}
      if(command==='overset'||command==='underset'){const annotation=group(),body=group(),single=body.kind==='seq'&&body.items.length===1?body.items[0]:body;if(command==='overset'&&single.kind==='longdiv')return {...single,quotient:annotation};return {kind:'limitbox',body,sub:command==='underset'?annotation:undefined,sup:command==='overset'?annotation:undefined};}
      if(['bra','ket','braket','Bra','Ket','Braket'].includes(command)){
        const body=group(),lower=command.toLowerCase();if(lower==='bra')return {kind:'braket',left:body};if(lower==='ket')return {kind:'braket',right:body};
        const at=body.items?.findIndex(n=>n.kind==='char'&&n.value==='|')??-1;if(at<0)throw Error('Braket requires a separating vertical bar');
        return {kind:'braket',left:seqNode(body.items.slice(0,at)),right:seqNode(body.items.slice(at+1))};
      }
      if(command==='mathop')return {kind:'limitbox',body:group(),explicitMathop:true};
      if(command==='enclose'){
        const notation=textGroup().split(/[ ,]+/).filter(Boolean),body=group();
        if(notation.length===1&&notation[0]==='longdiv')return {kind:'longdiv',body};
        if(notation.length===1&&['horizontalstrike','updiagonalstrike','downdiagonalstrike'].includes(notation[0]))return {kind:'strike',body,variation:{horizontalstrike:1,updiagonalstrike:2,downdiagonalstrike:4}[notation[0]]};
        const bits=notation.reduce((v,x)=>v|({box:30,roundedbox:31,left:2,right:4,top:8,bottom:16}[x]??0),0);
        if(!bits||notation.some(x=>!['box','roundedbox','left','right','top','bottom'].includes(x)))throw Error('Unsupported enclosure notation');
        return {kind:'box',body,variation:bits};
      }
      if(command==='sqrt'){white();let index;if(text[p]==='['){p++;index=seq(']');}return {kind:'sqrt',body:group(),index};}
      if(command==='left'||command==='mleft'){
        const left=delimiter(),body=seq(null,{fence:true});white();const close=control();if(close!=='right'&&close!=='mright')throw Error('Missing right fence');
        return {kind:'fence',left,right:delimiter(),body};
      }
      if(command==='begin')return environment();
      if(command==='mathbb'){
        const letters=alphabetArgument();if(!/^[A-Z]+$/.test(letters))throw Error('Blackboard letters must be capital Latin letters');
        return seqNode([...letters].map(value=>({kind:'char',value:capitalCode(0xf080,value.charCodeAt(0)-65)})));
      }
      if(command==='mathcal'||command==='mathscr'){
        const letters=alphabetArgument();
        return seqNode([...letters].map(value=>{if(!scriptLetters[value])throw Error(`Script letter ${value} has no supported native character`);return {kind:'char',value:scriptLetters[value]};}));
      }
      if(command==='text'||command==='textrm')return {kind:'text',value:textGroup()};
      if(['mathrm','mathbf','mathit','boldsymbol','bm','mathsf','mathtt'].includes(command))return {kind:'style',style:command==='bm'?'boldsymbol':command,body:group()};
      if(command==='operatorname'){
        const limits=text[p]==='*';if(limits)p++;
        // MathLive serializes the roman operator name with a \mathrm wrapper.
        white();if(text[p]!=='{')throw Error('Operator name requires a braced argument');
        const roman=/^\{\s*\\mathrm\s*\{([A-Za-z ]+)\}\s*\}/.exec(text.slice(p));
        const value=roman?(p+=roman[0].length,roman[1]):textGroup();
        if(!/^[A-Za-z ]+$/.test(value))throw Error('Operator name must contain Latin letters/spaces');
        return {kind:limits?'limit':'function',value,operatorName:true};
      }
      if(['lim','limsup','liminf','sup','inf','max','min'].includes(command))return {kind:'limit',value:command,allowSideScripts:['min','max'].includes(command)};
      if(bigOperators[command])return {kind:'bigop',command};
      if(functions.has(command))return {kind:'function',value:command};
      if(command==='overline'||command==='underline')return {kind:'bar',under:command==='underline',body:group()};
      if(command==='widehat'||command==='widetilde')return {kind:'wideaccent',command,body:group()};
      if(accentCodes[command])return {kind:'accent',command,body:group()};
      if(command==='boxed')return {kind:'box',body:group()};
      if(command==='not'){const body=group();if(!onlyChar(body))throw Error('Negation is supported for one character only');return {kind:'accent',command:'not',embellishment:10,body};}
      if(command==='!'||command==='negthinspace')throw Error('Negative TeX spacing has no equivalent native space');
      if(command===' '||command==='space')return {kind:'space',code:0xef03};
      // The width factors for EF04 and EF03 are 27% and 22% of an em.
      if(command==='enspace')return seqNode([{kind:'space',code:0xef04},{kind:'space',code:0xef03}]);
      if(spaceCodes.has(command))return {kind:'space',code:spaceCodes.get(command)};
      if(command==='doubleprime'||command==='tripleprime')return seqNode(Array.from({length:command==='doubleprime'?2:3},()=>({kind:'char',value:'′'})));
      if(glyphs[command])return {kind:'char',value:glyphs[command]};
      if(['{','}','%','$','#','&','_','|','\\'].includes(command))return {kind:'char',value:command==='|'?'‖':command};
      throw Error(`Unsupported LaTeX command \\${command}; no conversion was applied`);
    }
    if('}^_&#$%'.includes(c))throw Error(`Unexpected ${c}`);
    if(c==="'")return {kind:'char',value:'′'};
    if(c==='⨁')return {kind:'bigop',command:'bigoplus'};
    if(c==='∬'||c==='∭')return {kind:'bigop',command:c==='∬'?'iint':'iiint'};
    const cp=c.codePointAt(0);
    if(cp>=0xd800&&cp<=0xdfff)throw Error('Non-BMP characters are unsupported');
    return {kind:'char',value:c};
  }
  function postfix(n){
    let sub,sup,limits;
    while(true){white();
      if(text[p]==="'"){let count=0;while(text[p]==="'"){p++;count++;}if(count>3)throw Error('At most three native prime embellishments are supported');n={kind:'accent',embellishment:primeEmbellishments[count-1],body:n};continue;}
      if(text[p]==='^'||text[p]==='_'){
        const op=text[p++],value=group();if(op==='^'){if(sup)throw Error('Duplicate superscript');sup=value;}else{if(sub)throw Error('Duplicate subscript');sub=value;}continue;
      }
      if(text.startsWith('\\limits',p)&&!/[A-Za-z]/.test(text[p+7]||'')){p+=7;limits=true;continue;}
      if(text.startsWith('\\nolimits',p)&&!/[A-Za-z]/.test(text[p+9]||'')){p+=9;limits=false;continue;}
      break;
    }
    // MTEF custom operator templates require at least one limit.
    if(n.kind==='bigop'&&n.command==='bigoplus'&&!sub&&!sup)return {kind:'char',value:'⨁'};
    if(n.kind==='bigop')return {...n,sub,sup,limits};
    if(n.kind==='limit'&&(limits===false||n.allowSideScripts&&limits===undefined&&!sub&&!sup)){
      n={kind:'function',value:n.value};limits=undefined;
    }
    if(n.kind==='limit'||n.kind==='limitbox'||n.kind==='hbrace')return {...n,sub:sub??n.sub,sup:sup??n.sup,limits};
    if(n.kind==='seq'&&n.items.length===0&&(sub||sup)){
      const atEnd=p===text.length||/[}&\]]/.test(text[p])||/^\\(?:\\|end\b|m?right\b)/.test(text.slice(p));
      return {kind:'script',base:atEnd?n:atom(),sub,sup,pre:!atEnd};
    }
    if(limits!==undefined)throw Error('Limits placement is supported on large operators only');
    return sub||sup?{kind:'script',base:n,sub,sup}:n;
  }
  function bindOperators(items){
    const out=[];let displayStyle=false;
    for(let i=0;i<items.length;i++){
      let n=items[i];
      if(n.kind==='mathstyle'){displayStyle=n.style==='display';continue;}
      if(displayStyle)n={...n,displayStyle:true};
      // MathLive can close a color run after a large operator's limits,
      // then put its braced operand outside the run. Reconnect the slot
      // for comparison only. A real structural edit uses the author's AST.
      if(compareInk&&n.kind==='color'&&items[i+1]?.explicitGroup&&n.body.items?.length===1){
        const op=n.body.items[0];
        if(op.kind==='bigop'&&emptyNode(op.body)&&!op.body.explicitGroup){
          op.body={kind:'color',color:null,body:items[++i]};
        }
      }
      if(n.explicitMathop&&n.limits===false&&Boolean(n.sub)!==Boolean(n.sup)&&items[i+1]?.explicitGroup){
        const [base,extra]=n.body.items??[],op=base?.kind==='bigop'?bigOperators[base.command]:null;
        // The public single-limit T21 spelling wraps just the integral in a
        // mathop. Leave ordinary authored single limits and other mathops alone.
        if(!extra&&op?.selector===15&&op.variant!==1&&!base.sub&&!base.sup&&base.limits===undefined&&!base.displayStyle&&emptyNode(base.body)){
          n={...n,kind:'custombigop',selector:21,variation:n.sub?0x10:0x20,operator:compoundIntegralGlyphs(base.command),body:items[++i]};
        }
      }
      // A braced operand is the native main slot, including an empty slot.
      // Only ungrouped author input needs an inferred operand boundary.
      if(n.kind==='bigop'&&items[i+1]?.explicitGroup){
        n={...n,body:items[++i]};
      }else if(n.kind==='bigop'){
        const body=[];let j=i+1,nesting=0;
        for(;j<items.length;j++){
          const x=items[j],space=x.kind==='space'||x.kind==='seq'&&x.items.length>0&&x.items.every(c=>c.kind==='space');
          // Plain parentheses are individual CHARs, unlike \left...\right.
          // Keep commas and signs inside f(x,y+z) in the operator's main slot.
          if(!nesting&&space&&items[j+1]?.kind==='text')break;
          const base=x.kind==='script'?x.base:x;
          if(base.kind==='char'){
            if(!nesting&&/[+\-=,;<>≤≥≠≈∈)\]]/.test(base.value))break;
            if(base.value==='('||base.value==='[')nesting++;
            if(base.value===')'||base.value===']')nesting--;
          }
          body.push(x);
        }
        n={...n,displayStyle:n.displayStyle||displayStyle,body:seqNode(bindOperators(body))};i=j-1;
      }
      out.push(n);
    }
    return out;
  }
  function seq(stop,opts={}){
    if(++depth>100)throw Error('LaTeX nesting limit');let items=[];const rows=[],rowSpacing=[];let closed=!stop;
    // A leading declaration applies to the rest of its braced math group.
    // Keep the closing brace as the boundary, including in script arguments.
    white();
    if(stop==='}'&&/^\\rm(?![A-Za-z])/.test(text.slice(p))){
      control();
      const body=seq('}');depth--;
      return seqNode([{kind:'style',style:'mathrm',body}]);
    }
    while(p<text.length){white();if(p===text.length)break;
      if(stop&&text[p]===stop){p++;closed=true;break;}
      if(opts.fence&&/^\\(?:mright|right)(?![A-Za-z])/.test(text.slice(p)))break;
      if(opts.cell&&(text[p]==='&'||text.startsWith('\\\\',p)||/^\\end(?![A-Za-z])/.test(text.slice(p))))break;
      if(!opts.cell&&text.startsWith('\\\\',p)){
        p+=2;
        const spacing=parseRowSpacing();
        if(spacing!==undefined)rowSpacing[rows.length]=spacing;
        rows.push([seqNode(bindOperators(items))]);items=[];continue;
      }
      if(text[p]==='}')throw Error('Unexpected closing group');items.push(postfix(!items.length&&/[_^]/.test(text[p])?seqNode([]):atom()));
    }
    depth--;if(!closed)throw Error('Unclosed group');if(opts.fence&&!/^\\(?:mright|right)(?![A-Za-z])/.test(text.slice(p)))throw Error('Unclosed fence');
    if(rows.length){rows.push([seqNode(bindOperators(items))]);if(rows.length>31)throw Error('Multiline equations support at most 31 rows');return seqNode([{kind:'matrix',env:'gathered',rows,cols:1,rowSpacing}]);}
    return seqNode(bindOperators(items));
  }
  const result=seq();white();if(p!==text.length)throw Error('Unexpected trailing LaTeX');
  if(declaration){
    if(!hasMatrix)throw Error('A matrix is required for arraycolsep');
    result.matrixSpacing={columns:matrixColumns,gap:matrixGap};
  }
  return result;
}

const uintRecord=n=>n<255?Buffer.from([n]):cat([255],u16(n));
const signedRecord=n=>n>=-128&&n<127?Buffer.from([n+128]):cat([255],u16(n+32768));
const signedWord=n=>{const b=Buffer.alloc(2);b.writeInt16LE(n);return b;};
function charRecord(value,{typeface,options=0,embellishments=[],fontPosition,widePosition=false}={}){
  let code=value.codePointAt(0);if([...value].length!==1||code>65535||code===0)throw Error('Unsupported native character');
  if(code===9)return cat([2,4],signedRecord(23),u16(9),[9]);
  if(typeface===undefined)typeface=/^[0-9]$/.test(value)?8:/^[A-Za-z]$/.test(value)?3:(code>=0x3b1&&code<=0x3d6)||[0x3f0,0x3f1,0x3f5].includes(code)?4:code>=0x391&&code<=0x3a9?5:reverseSpaces[value]?1:6;
  // A math-mode keyboard '-' denotes minus. Text-style hyphens stay U+002D.
  if(code===0x2d&&typeface===6)code=0x2212;
  const position=fontPosition===undefined?Buffer.alloc(0):widePosition?u16(fontPosition):Buffer.from([fontPosition]);
  return cat([2,options|(embellishments.length?1:0)|(fontPosition===undefined?0:widePosition?16:4)],signedRecord(typeface),u16(code),position,...(embellishments.length?[...embellishments.map(e=>Buffer.from([6,0,e])),Buffer.from([0])]:[]));
}
const inheritedSize=ctx=>10+(ctx.logicalSize??0);
const scriptSize=ctx=>10+([1,2,2,4,4,5,6][ctx.logicalSize??0]??1);
// MathType's symbol-size mask maps FULL to SYM and SUB to SUBSYM.
// Smaller or already-symbol sizes retain their logical size.
const nativeOperatorSize=logical=>10+([3,4][logical]??logical);
function operatorSize(ctx,selector,variant=0){
  const logical=ctx.logicalSize??0;
  const source=ctx.legacyOperatorSizes?.get(operatorScope(selector,variant,logical));
  if(source?.legacy[source.next++])return 13;
  return nativeOperatorSize(logical);
}
function slot(node,ctx,size=inheritedSize(ctx),style){return emptyNode(node)?Buffer.from([1,1]):cat([size,1,0],emit(node,{...ctx,logicalSize:size-10},style),[0]);}
function rulerRecord(tabs){return cat([7,tabs.length],...tabs.map(({position,type})=>cat([type],u16(position))));}
function pileLine(node,ctx,style,lineSpacing=0){
  const empty=emptyNode(node),options=(empty?1:0)|(lineSpacing?4:0),line=cat([1,options],...(lineSpacing?[signedWord(lineSpacing)]:[]),...(empty?[]:[emit(node,{...ctx,logicalSize:ctx.logicalSize??0},style),[0]]));
  return cat([inheritedSize(ctx)],line);
}
function pileRecord(rows,ctx,style,{rowSpacing=[],ruler=[],halign=2,valign=1}={}){
  const hasRuler=!!ruler.length,lines=rows.map((row,index)=>pileLine(row,ctx,style,index?rowSpacing[index-1]??0:0));
  return cat([4,hasRuler?2:0,halign,valign],...(hasRuler?[rulerRecord(ruler)]:[]),...lines,[0]);
}
function tabbedPileRows(n){
  let ruler=null;
  const rows=n.rows.map(([cell])=>{
    const candidate=cell?.kind==='seq'&&cell.items.length===1&&cell.items[0].kind==='tabbedRow'?cell.items[0]:null;
    if(!candidate)return cell;
    if(ruler&&JSON.stringify(ruler)!==JSON.stringify(candidate.ruler))throw Error('Native pile rows use different rulers');
    ruler=candidate.ruler;
    const items=[];for(const [i,part]of candidate.parts.entries()){if(i)items.push({kind:'char',value:'\t'});items.push(...(part.kind==='seq'?part.items:[part]));}
    return seqNode(items);
  });
  return {rows,ruler:ruler??[]};
}
function tmpl(selector,slots,variation=0,options=0){
  if(variation&0x80)throw Error('Unsupported template variation bit 0x80');
  const variationBytes=variation>127?[128|(variation&127),variation>>8]:[variation];
  return cat([3,0,selector],variationBytes,[options],...slots,[0]);
}
function nativePointSize(d){
  if(!Array.isArray(d)||d.length<2)return undefined;
  const raw=d.slice(1).map(n=>n<10?String(n):n===10?'.':n===11?'-':null).join('');if(!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw))return undefined;
  const factor={0:72,1:72/2.54,2:1,3:12}[d[0]],value=Number(raw)*factor;
  return Number.isFinite(value)&&value>0&&value<=512?value:undefined;
}
const operatorKey=(selector,variant=0)=>selector*16+variant;
const operatorScope=(selector,variant,logical)=>operatorKey(selector,variant)*8+logical;
function hasLegacyOperatorSize(n,operatorType){
  // The old writer placed one SYM immediately after the upper-limit LINE.
  // It emitted direct operator glyphs without a font-position field.
  const operator=n.children.at(-1);
  return n.children.at(-3)?.type===1&&n.children.at(-2)?.type===13&&operator?.type===operatorType&&operator.fontPosition===undefined;
}
function sourceOperatorBindings(parsed,compareLegacySizes=false){
  const bindings=new Map(),legacySizes=new Map();
  let logical=0;
  function keepSourceSize(n,legacy,parentSize=logical){
    if(n.selector<=22&&nativeOperatorSize(parentSize)===13)return;
    const scope=operatorScope(n.selector,n.variation&15,parentSize);
    let source=legacySizes.get(scope);
    if(!source){source={legacy:[],next:0};legacySizes.set(scope,source);}
    source.legacy.push(legacy);
  }
  function visit(records,owner){
    const parentSize=logical;
    for(const n of records){
      if(isSizeRecord(n.type))logical=n.type===9?n.logicalSize:n.type-10;
      if(n.type===3&&n.selector>=15&&n.selector<=20&&!(n.variation&0x100)){
        const key=operatorKey(n.selector,n.variation&15);
        const glyphs=n.children.filter(c=>c.type===2).map(c=>({
          code:c.code,typeface:c.typeface<0?null:c.typeface,
          fontPosition:c.fontPosition,widePosition:c.fontPositionSize===2,
        }));
        const previous=bindings.get(key);
        // Distinct source appearances of the same operator do not have a
        // distinguishing editable TeX token. Retain homogeneous bindings.
        if(previous===undefined)bindings.set(key,{glyphs,templateOptions:n.templateOptions});
        else if(previous&&(previous.templateOptions!==n.templateOptions||previous.glyphs.length!==glyphs.length||
          previous.glyphs.some((c,i)=>c.code!==glyphs[i].code||c.typeface!==glyphs[i].typeface)))bindings.set(key,null);
        // Older Equation Lab wrote an unconditional SYM directly before the
        // final glyph (or the custom operator LINE below). Recognize the
        // legacy spelling when validating the same formula. Full structural
        // rebuilds use contextual defaults and need no source occurrence map.
        if(compareLegacySizes)keepSourceSize(n,glyphs.length===1&&hasLegacyOperatorSize(n,2));
      }else if(compareLegacySizes&&n.type===3&&[21,22].includes(n.selector)){
        keepSourceSize(n,hasLegacyOperatorSize(n,1));
      }else if(n.type===2&&(owner?.selector===24||owner?.selector===25)){
        // MathType restores the parent size for the expanding brace. Older
        // Equation Lab output used the annotation size. Track the effective
        // size at the glyph, since Windows can omit redundant SIZE records.
        keepSourceSize(owner,logical!==parentSize,parentSize);
      }
      if(n.children)visit(n.children,n);
    }
  }
  visit(parsed.records);
  return {bindings,legacySizes};
}
// Windows' TeX importer marks unknown controls as literal Text CHARs.
// Accept only complete ASCII control runs or an alignment marker, and keep
// their original status on a structural save. Never execute the comment.
function texErrorRuns(parsed){
 const runs=new Map();
 if(!parsed.records.some(n=>n.texInput))return runs;
 const flagged=n=>n?.type===2&&n.typeface===1&&n.options===0x80&&n.code<128;
 function visit(nodes){
  for(let i=0;i<nodes.length;i++){
   const n=nodes[i];
   if(n.children)visit(n.children);
   if(!flagged(n))continue;
   let value=String.fromCharCode(n.code);
   while(flagged(nodes[i+1]))value+=String.fromCharCode(nodes[++i].code);
   if(/^(?:\\[A-Za-z]+|&)$/.test(value))runs.set(n.start,value);
  }
 }
 visit(parsed.records);
 return runs;
}
function sourceContext(parsed,implicitStixBindings,operators=sourceOperatorBindings(parsed),source=parsed){
  const fonts=[],styles=[],preferenceStyles=[];
  for(const n of parsed.records){if(n.type===17)fonts.push(n);if(n.type===8)styles.push(n);if(n.type===18)preferenceStyles.splice(0,preferenceStyles.length,...n.styles);}
  const extras=[],badText=new Map();
  for(const value of texErrorRuns(source).values())badText.set(value,(badText.get(value)??0)+1);
  const fullPointSize=nativePointSize(parsed.records.find(n=>n.type===18)?.sizes?.[0])??12;
  const encodings=parsed.records.filter(n=>n.type===19).map(n=>n.name),colors=parsed.records.filter(n=>n.type===16).map(n=>n.components);
  return {fonts,styles,preferenceStyles,extras,fullPointSize,implicitStixBindings,badText,operatorGlyphs:operators.bindings,legacyOperatorSizes:operators.legacySizes,color(color){
    const components=Array.isArray(color)?color:[1,3,5].map(i=>Math.round(parseInt(color.slice(i,i+2),16)*1000/255));let index=colors.findIndex(c=>JSON.stringify(c)===JSON.stringify(components));
    if(index<0){index=colors.length;colors.push(components);extras.push(cat([16,components.length===4?1:0],...components.map(u16)));}return index+1;
  },textTypeface(value,eastAsianFont=eastAsianTextFont(value)){
    if(eastAsianFont&&preferenceStyles[11]?.font)return 12;
    const text=fonts[preferenceStyles[0]?.font-1];
    // A system CJK family chosen for Text can own Han runs when the optional
    // East Asian slot is empty. Retain portable families' existing bindings.
    if(isLegacyTextFont(text?.name)||eastAsianFont&&encodings[text?.encoding-5]==='WinAllCodePages'&&!textFontFallbacks(text.name))return 1;
    const font=eastAsianFont??extendedTextFont(value);
    if(!font)return 1;
    const encoding=font==='Segoe UI Symbol'&&usesBundledMathOutline(value.codePointAt(0),font)
      ?'WinAllCodePages':defaultTextEncoding(font);
    return this.explicit({font,encoding,bits:0},value);
  },explicit(style,value){
    if(typeof style==='string')style=combineStyle(null,style);
    const symbolic=!/^[\x20-\x7e]$/.test(value)&&!reverseSpaces[value];
    const code=value.codePointAt(0);
    const prefFont=(...ids)=>{for(const id of ids){const name=fonts[preferenceStyles[id-1]?.font-1]?.name;if(name)return name;}};
    const inheritedFamily=()=>{
      if(!symbolic)return /^[0-9]$/.test(value)?prefFont(8,3,1)??'Times New Roman':prefFont(3,1)??'Times New Roman';
      if(code>=0x03b1&&code<=0x03c9||code===0x03d5||code===0x03d6||code===0x03f1||code===0x03f5)return prefFont(4,6)??'Symbol';
      if(code>=0x0391&&code<=0x03a9)return prefFont(5,6)??'Symbol';
      return prefFont(6)??'Symbol';
    };
    const family=style.font??(style.family==='math'?windowsMathFont(code):style.family==='sans'?'Arial':style.family==='mono'?'Courier New':inheritedFamily());
    const defineEncoding=name=>{let i=encodings.indexOf(name);if(i<0){i=encodings.length;encodings.push(name);extras.push(cat([19],Buffer.from(name+'\0','utf8')));}return i+5;};
    let encoding;
    if(style.nativeEncoding){
      const kind=style.nativeEncoding[0],value=style.nativeEncoding.slice(1);
      const name=kind==='u'?Buffer.from(value,'hex').toString('utf8'):null;
      if(name?.includes('\0'))throw Error('Invalid preserved font encoding');
      encoding=kind==='b'?Number(value):defineEncoding(name);
    }
    const encodingName=style.encoding??(style.family==='math'&&family==='Segoe UI Symbol'?'WinAllBasicCodePages':undefined);
    if(encoding===undefined&&encodingName&&encodingName!=='MTExtra')encoding=defineEncoding(encodingName);
    let font=fonts.findIndex(f=>f.name.toLowerCase()===family.toLowerCase()&&(encoding===undefined||f.encoding===encoding))+1;
    if(!font){
      const windowsEncoding=encodings.indexOf('WinAllBasicCodePages');
      if(encoding===undefined)encoding=family==='Symbol'?3:family==='MT Extra'?4:windowsEncoding>=0?windowsEncoding+5:1;
      fonts.push({name:family,encoding});font=fonts.length;extras.push(cat([17],uintRecord(encoding),Buffer.from(family+'\0','utf8')));
    }
    const bits=style.bits;
    let index=styles.findIndex(s=>s.font===font&&s.style===bits)+1;
    if(!index){styles.push({font,style:bits});index=styles.length;extras.push(cat([8],uintRecord(font),[bits]));}
    return -index;
  }};
}
function combineStyle(parent,command){
 if(typeof command==='object')return command;
 if(command==='mathsf'||command==='mathtt')return {family:command==='mathsf'?'sans':'mono',bits:parent?.bits??0};
 if(command==='mathrm')return {family:'serif',bits:0};
 const bits=command==='mathbf'?1:command==='mathit'?2:3;
 return parent?.font?{font:parent.font,bits}:{family:parent?.family??'serif',bits};
}
const isSelectionStyle=style=>!!(style?.slot||style?.font);
function authoredTypeface(ctx,value,style){
 if(style?.slot)return selectionFaces.get(style.slot);
 if(style?.font)return ctx.explicit(style,value);
 const mathematical=nativeGreekGlyphs.has(value)||nativeMathGlyphs.has(value);
 // MathLive can commit an IME character in math mode.
 const eastAsianFont=!style&&!mathematical&&eastAsianTextFont(value);
 if(eastAsianFont)return ctx.textTypeface(value,eastAsianFont);
 if(style)return ctx.explicit(mathematical?{...style,family:'math'}:style,value);
 if(mathematical)return ctx.explicit({family:'math',bits:nativeGreekGlyphs.has(value)?2:0},value);
 return undefined;
}
// Original Symbol encoder (MathType 7.8 at 0x944a60): U+2217 and U+2032
// use 0x2A and 0xA2. Fixed square brackets use their ASCII positions.
const symbolOperatorPositions = {0x2217:0x2a,0x2032:0xa2,0x005b:0x5b,0x005d:0x5d,0x222b:0xf2,0x2329:0xe1,0x232a:0xf1};
for(const ch of '⊄″♦♥'){
 const code=ch.charCodeAt(0);
 symbolOperatorPositions[code]=mathFontPosition('Symbol',code);
}
export function symbolOperatorPosition(code){return symbolOperatorPositions[code];}
function integralDecorations(variation,ctx,glyphSize){
 // The Windows writer emits one size change for the entire decoration.
 // Legacy single-CHAR compound operators must also upgrade on rebuild.
 return cat([glyphSize],...integralGlyphs(variation).map(({code,typeface})=>{
   const encoding=ctx.fonts[ctx.preferenceStyles[typeface-1]?.font-1]?.encoding;
   const fontPosition=encoding===4?integralLoopPosition(code):encoding===3?symbolOperatorPosition(code):undefined;
   return charRecord(String.fromCharCode(code),{typeface,fontPosition});
 }));
}
function authoredCharRecord(value,ctx,style,embellishments){
 const original=ctx.implicitStixBindings?.get(value.codePointAt(0));
 if(original?.remaining&&(!style||style.family==='serif'&&style.bits===original.binding.bits)){
  original.remaining--;return stixCharRecord(value,ctx,original.binding,embellishments);
 }
 if(value==='*'&&!style)value='∗';
 if(value==='⟨'||value==='⟩')value=value==='⟨'?'〈':'〉';
 if(value==='‖'&&!style)return charRecord(value,{typeface:12,embellishments});
 const code=value.codePointAt(0),legacy=!isSelectionStyle(style)&&legacyGlyph(code);
 const extra=mtExtraPosition(code);
 if(extra!==undefined&&!style){
  const typeface=ctx.fonts[ctx.preferenceStyles[10]?.font-1]?.encoding===4?11:ctx.explicit({font:'MT Extra',encoding:'MTExtra',bits:0},value);
  return charRecord(value,{typeface,fontPosition:extra,embellishments});
 }
 const typeface=legacy?ctx.explicit({font:legacy.font,encoding:legacy.encoding,bits:style?.bits??0},value):authoredTypeface(ctx,value,style);
 const symbolPosition=symbolOperatorPosition(code);
 let fontPosition=legacy?.position;
 if(symbolPosition!==undefined){
  const face=typeface??6,definition=face<0?ctx.styles[-face-1]:ctx.preferenceStyles[face-1];
  if(ctx.fonts[definition?.font-1]?.encoding===3)fontPosition=symbolPosition;
 }
 const record=charRecord(value,{typeface,fontPosition,embellishments});
 return isSelectionStyle(style)&&typeface!==9&&typeface!==10?cat(selectionComment,record):record;
}
function stixCharRecord(value,ctx,binding,embellishments){
 const original=String.fromCharCode(binding.code),matching=original===value||glyphLatex({code:binding.code})===glyphLatex({code:value.codePointAt(0)});
 const typeface=ctx.explicit({font:'STIX Two Math',nativeEncoding:binding.encoding,bits:binding.bits},value);
 return charRecord(matching?original:value,{typeface,embellishments,...matching?{fontPosition:binding.position,widePosition:binding.widePosition}:{}});
}
function styledString(node,ctx,style){
 const fn=node.kind==='function';
 const role=fn?(node.operatorName?'operator':'function'):isSelectionStyle(style)?'text':'familyText';
 const marker=roleComments.get(role);
 return cat(...[...node.value].map((value,i)=>cat(marker,charRecord(value,{
   typeface:style.slot?selectionFaces.get(style.slot):ctx.explicit(style,value),
   options:fn&&i===0?2:0,embellishments:i===node.value.length-1?node.embellishments:undefined,
 }))));
}
function embellishedFunction(node,style){
 if(node?.kind==='seq'&&node.items.length===1)return embellishedFunction(node.items[0],style);
 if(node?.kind==='style')return embellishedFunction(node.body,combineStyle(style,node.style));
 if(node?.kind==='accent'){
  const id=node.embellishment??accentCodes[node.command];
  if(!primeCounts[id])return null;
  const fn=embellishedFunction(node.body,style);
  if(fn)fn.embellishments.push(id);
  return fn;
 }
 if(node?.kind==='function'&&node.value.length)return {...node,style,embellishments:[]};
 return null;
}
function embellishedCharacter(node,style){
 if(node?.kind==='seq'&&node.items.length===1)return embellishedCharacter(node.items[0],style);
 if(node?.kind==='style')return embellishedCharacter(node.body,combineStyle(style,node.style));
 if(node?.kind==='stixGlyph'){
  const character=embellishedCharacter(node.body,style);
  return character?{...character,binding:node.binding}:null;
 }
 if(node?.kind==='accent'){
  const character=embellishedCharacter(node.body,style);
  const id=node.embellishment??accentCodes[node.command];
  if(character&&id)character.embellishments.push(id);
  return id?character:null;
 }
 if((node?.kind==='char'||node?.kind==='text')&&[...node.value].length===1)return {node,style,embellishments:[]};
 return null;
}
function fenceChars(selector,left,right){
 const chars=[];
 for(const [side,delimiter] of [left,right].entries())if(delimiter!=='.'){
  const code=fenceNativeCodes[selector]?.[side]??delimiter.charCodeAt(0);
  chars.push(charRecord(String.fromCharCode(code),{typeface:22}));
 }
 return chars;
}
function emit(n,ctx,style){
  if(n.displayStyle&&!ctx.displayStyle){const {displayStyle,...body}=n;return cat([10],emit(body,{...ctx,logicalSize:0,displayStyle:true},style),[inheritedSize(ctx)]);}
  if(n.kind==='seq'){
    const parts=[];
    for(let i=0;i<n.items.length;i++){
      const item=n.items[i];
      if(!style&&item.kind==='char'&&eastAsianTextFont(item.value)){
        let end=i+1;
        while(n.items[end]?.kind==='char'&&eastAsianTextFont(n.items[end].value))end++;
        parts.push(emit({kind:'text',value:n.items.slice(i,end).map(node=>node.value).join('')},ctx));
        i=end-1;
      }else{
        parts.push(emit(item,ctx,style));
        if(['bigop','custombigop','expandedintegral','limit','limitbox','hbrace','arrow'].includes(item.kind)||item.kind==='sqrt'&&item.index||item.kind==='fraction'&&item.small)parts.push([inheritedSize(ctx)]);
      }
    }
    return cat(...parts);
  }
  if(n.kind==='char')return authoredCharRecord(n.value,ctx,style);
  if(n.kind==='space')return charRecord(String.fromCharCode(n.code),{typeface:24});
  if(n.kind==='replacementGlyph')return charRecord('\ufffd',{typeface:11,fontPosition:0x6e});
  // Keep the zero-width wire binding local to the explicit Euclid face.
  // Ordinary Unicode text and the MT Extra script l use their normal paths.
  if(n.kind==='text'&&n.value===euclidZeroWidth.unicode&&style?.font===euclidZeroWidth.font)
    return charRecord('\uf700',{typeface:ctx.explicit({...style,encoding:euclidZeroWidth.encoding},'\uf700'),fontPosition:euclidZeroWidth.position});
  if(n.kind==='missingGlyph')return charRecord('\uf700',{typeface:ctx.explicit({font:n.font,encoding:n.encoding,bits:n.bits},'\uf700'),fontPosition:n.position});
  if(n.kind==='function'&&isSelectionStyle(style)||n.kind==='text'&&(isSelectionStyle(style)||style?.family==='sans'||style?.family==='mono'))
    return styledString(n,ctx,style);
  if(n.kind==='text'){
    const count=ctx.badText.get(n.value);
    if(count){
      ctx.badText.set(n.value,count-1);
      return cat(...[...n.value].map(c=>charRecord(c,{typeface:1,options:0x80})));
    }
    const runFont=eastAsianRunFont(n.value);
    return cat(...[...n.value].map(c=>charRecord(c,{typeface:ctx.textTypeface(c,eastAsianTextFont(c,runFont))})));
  }
  if(n.kind==='style')return emit(n.body,ctx,combineStyle(style,n.style));
  if(n.kind==='color'){const color=n.color===null?0:ctx.color(n.color);return cat([15],uintRecord(color),emit(n.body,{...ctx,currentColor:color},style),[15],uintRecord(ctx.currentColor??0));}
  if(n.kind==='tabbedRow')throw Error('Native ruler rows must be inside a gathered pile');
  if(n.kind==='function')return cat(...[...n.value].map((c,i)=>charRecord(c,{typeface:2,options:i===0?2:0})));
  if(n.kind==='fraction')return tmpl(11,[slot(n.num,ctx,n.small?scriptSize(ctx):inheritedSize(ctx),style),slot(n.den,ctx,n.small?scriptSize(ctx):inheritedSize(ctx),style)],n.variation??(n.small?1:0));
  if(n.kind==='sqrt')return tmpl(10,[slot(n.body,ctx,undefined,style),slot(n.index,ctx,scriptSize(ctx),style)],n.index?1:0);
  if(n.kind==='script'){const sub=emptyNode(n.sub)?undefined:n.sub,sup=emptyNode(n.sup)?undefined:n.sup,script=tmpl(sub&&sup?29:sub?27:28,[slot(sub,ctx,scriptSize(ctx),style),slot(sup,ctx,scriptSize(ctx),style)],n.pre?1:0);return n.pre?cat(script,[inheritedSize(ctx)],emit(n.base,ctx,style)):cat(emit(n.base,ctx,style),script,[inheritedSize(ctx)]);}
  if(n.kind==='fence'){
    if(n.left==='.'&&n.right==='.')throw Error('Two invisible fences have no native MathType fence');
    let selector=fencePairs.findIndex(([l,r])=>(n.left==='.'||l===n.left)&&(n.right==='.'||r===n.right)),variation=(n.left==='.'?0:1)|(n.right==='.'?0:2);
    if(selector<0){
      const interval=['(',')','[',']'];if(!interval.includes(n.left)||!interval.includes(n.right))throw Error(`Unsupported native fence pair ${n.left} ${n.right}`);
      selector=9;variation=interval.indexOf(n.left)|(interval.indexOf(n.right)<<4);
    }
    return tmpl(selector,[slot(n.body,ctx,undefined,style),...fenceChars(selector,n.left,n.right)],variation);
  }
  if(n.kind==='bigop'){
    const op=bigOperators[n.command],sub=n.sub??(n.sup?seqNode([]):undefined),hasLimits=!!(sub||n.sup);
    if(n.command==='bigoplus'){
      // The operator slot is symbol-sized. Use the ordinary circled plus.
      const stacked=n.limits!==false;
      return emit({...n,kind:'custombigop',selector:stacked?22:21,variation:(stacked?64:0)|(n.sub?16:0)|(n.sup?32:0),operator:{kind:'char',value:'⊕'}},ctx,style);
    }
    // In the stock constructor table, upper limits also enable the lower
    // slot. With no limits, only the SUM constructor has the stacking bit.
    const sum=hasLimits?n.limits??(ctx.displayStyle||!!op.sum):op.selector===16;
    const variation=(op.variant||0)|(sub?0x10:0)|(n.sup?0x20:0)|(sum?0x40:0);
    if(op.selector===15&&(op.variant!==1)&&n.sup){
      const operator=compoundIntegralGlyphs(n.command),selector=sum?22:21;
      return emit({kind:'custombigop',selector,variation:(sub?16:0)|(n.sup?32:0)|(sum?64:0),operator,body:n.body,sub,sup:n.sup},ctx,style);
    }
    const glyphSize=operatorSize(ctx,op.selector,op.variant);
    // MathType-generated records use main, LOWER, UPPER, operator. The public
    // MTEF web page reverses the two limit slots in its prose.
    const slots=[slot(n.body,ctx,undefined,style),slot(sub,ctx,scriptSize(ctx),style),slot(n.sup,ctx,scriptSize(ctx),style)];
    const source=ctx.operatorGlyphs.get(operatorKey(op.selector,op.variant));
    if(op.selector===15&&(!source||op.variant!==1&&source.glyphs.length===1)){
      return tmpl(15,[...slots,integralDecorations(variation,ctx,glyphSize)],variation,source?.templateOptions);
    }
    const glyphs=source?.glyphs??[{code:op.value.charCodeAt(0)}];
    const glyphRecords=glyphs.map(({code,typeface,fontPosition,widePosition})=>{
      const value=String.fromCharCode(code);
      const face=typeface??(nativeMathGlyphs.has(value)?ctx.explicit({family:'math',bits:0},value):6);
      return charRecord(value,{typeface:face,fontPosition,widePosition});
    });
    return tmpl(op.selector,[...slots,[glyphSize],...glyphRecords],variation,source?.templateOptions);
  }
  if(n.kind==='limit'){
    return tmpl(23,[slot({kind:'function',value:n.value},ctx),slot(n.sub,ctx,scriptSize(ctx),style),slot(n.sup,ctx,scriptSize(ctx),style)],(n.sub?0x10:0)|(n.sup?0x20:0));
  }
  if(n.kind==='limitbox'){
    // A color wrapper can hide a bare named operator from the selector
    // 23 decoder. Keep its Function CHAR run in the base slot instead
    // of creating a second, empty limit template inside that slot.
    const base=node=>{
      if(node.kind==='seq'&&node.items.length===1)return {...node,items:[base(node.items[0])]};
      if(node.kind==='color')return {...node,body:base(node.body)};
      if(node.kind==='limit'&&!node.sub&&!node.sup&&node.limits===undefined)return {kind:'function',value:node.value};
      return node;
    };
    return tmpl(23,[slot(base(n.body),ctx,undefined,style),slot(n.sub,ctx,scriptSize(ctx),style),slot(n.sup,ctx,scriptSize(ctx),style)],(n.sub?0x10:0)|(n.sup?0x20:0));
  }
  if(n.kind==='custombigop'){
    const glyphSize=operatorSize(ctx,n.selector);
    return tmpl(n.selector,[slot(n.body,ctx,undefined,style),slot(n.sub,ctx,scriptSize(ctx),style),slot(n.sup,ctx,scriptSize(ctx),style),slot(n.operator,ctx,glyphSize,style)],n.variation);
  }
  if(n.kind==='expandedintegral'){
    const glyphSize=nativeOperatorSize(ctx.logicalSize??0);
    return tmpl(15,[slot(n.body,ctx,undefined,style),slot(n.sub,ctx,scriptSize(ctx),style),slot(n.sup,ctx,scriptSize(ctx),style),integralDecorations(n.variation,ctx,glyphSize)],n.variation,n.templateOptions);
  }
  if(n.kind==='hbrace'){
    if(n.over&&n.sub||!n.over&&n.sup)throw Error('Horizontal brace annotation must be on the brace side');
    const glyph=n.bracket?(n.over?'\uec0d':'\uec0c'):(n.over?'\ufe37':'\ufe38');
    const selector=n.bracket?25:24,variation=n.over?1:0,annotation=n.over?n.sup:n.sub;
    const slots=[slot(n.body,ctx,undefined,style),slot(annotation,ctx,scriptSize(ctx),style)];
    const source=ctx.legacyOperatorSizes.get(operatorScope(selector,variation,ctx.logicalSize??0));
    if(!source?.legacy[source.next++]&&!emptyNode(annotation))slots.push([inheritedSize(ctx)]);
    return tmpl(selector,[...slots,charRecord(glyph,{typeface:22})],variation);
  }
  if(n.kind==='strike')return tmpl(36,[slot(n.body,ctx,undefined,style)],n.variation);
  if(n.kind==='braket')return tmpl(30,[slot(n.left,ctx,undefined,style),slot(n.right,ctx,undefined,style),...(n.left?[charRecord('〈',{typeface:22})]:[]),charRecord('\uec07',{typeface:22}),...(n.right?[charRecord('〉',{typeface:22})]:[])],(n.left?1:0)|(n.right?2:0));
  if(n.kind==='arrow'){
    const annotations=(!emptyNode(n.above)||n.below===undefined?4:0)|(n.below!==undefined?8:0);
    if(n.command==='xrightleftharpoons')n={...n,command:'mtdoublearrow',variation:2|annotations};
    if(n.command==='mtdoublearrow'){const harpoon=(n.variation&3)===2;return tmpl(14,[slot(n.above,ctx,scriptSize(ctx),style),slot(n.below,ctx,scriptSize(ctx),style),charRecord(harpoon?'⇀':'→',{typeface:22}),charRecord(harpoon?'↽':'←',{typeface:22})],n.variation);}
    const left=n.command==='xleftarrow',both=n.command==='xleftrightarrow',double=n.command.includes('harpoons');
    if(double)throw Error('Asymmetric double-arrow templates require exact native construction');
    const variation=(left?0x10:both?0x30:0x20)|annotations;
    return tmpl(14,[slot(n.above,ctx,scriptSize(ctx),style),slot(n.below,ctx,scriptSize(ctx),style),charRecord(left?'←':both?'↔':'→',{typeface:22})],variation);
  }
  if(n.kind==='widevector'){
    const under=n.command.startsWith('under'),direction=n.command.includes('leftright')?3:n.command.includes('left')?1:2,harpoon=n.command.includes('harpoon');
    const variation=direction|(under?4:0)|(harpoon?8:0),mark=harpoon?(under?'\ueb19':'\u20d1'):direction===1?'⃖':direction===3?'⃡':'⃗';
    return tmpl(31,[slot(n.body,ctx,undefined,style),charRecord(mark,{typeface:22})],variation);
  }
  if(n.kind==='alignedRow'){
    // A relational PILE aligns on the first direct CHAR relation. Groups and
    // styles can disappear during emission, but template slots stay nested.
    const left=emit(n.lhs,ctx,style),body=cat(left,emit(n.rhs,ctx,style));
    const first=new MtefReader(cat(body,[0])).list().find(isPileRelation);
    if(first?.start!==left.length)throw Error('Aligned rows must place the alignment point immediately before their first native relation');
    return body;
  }
  if(n.kind==='matrix'){
    const spacedCases=n.env==='cases'&&n.rowSpacing?.some(value=>value!==0);
    if((n.env==='aligned'||n.env==='gathered'||spacedCases)&&n.rowRules?.some(Boolean))throw Error('PILE cannot store horizontal rules (\\hline)');
    if(n.env==='aligned'){
      if(n.pileHalign!==undefined&&n.pileHalign!==4)throw Error('A non-relational PILE cannot store an alignment point');
      // With an empty first column the anchor is the start of each line,
      // even when the first relation appears much later (or not at all).
      if(n.pileHalign===undefined&&n.rows.every(([lhs])=>emptyNode(lhs))&&
         n.rows.some(([,rhs])=>!pileRelations.has(onlyChar(rhs.items[0])?.value))){
        return pileRecord(n.rows.map(([,rhs])=>rhs),ctx,style,{rowSpacing:n.rowSpacing,halign:1,valign:n.valign??1});
      }
      // A continuation such as "a &= b \\ &\quad + c" has no relation to
      // align on. Put the right column in a left-aligned, first-baseline pile.
      const [first,...rest]=n.rows;
      if(n.pileHalign===undefined&&rest.length&&!emptyNode(first[0])&&onlyChar(first[1].items[0])?.value==='='&&
         rest.every(([lhs,rhs])=>emptyNode(lhs)&&rhs.items[0]?.kind==='space')){
        const lines=n.rows.map(([,rhs])=>rhs);
        return cat(emit(first[0],ctx,style),pileRecord(lines,ctx,style,{rowSpacing:n.rowSpacing,halign:1,valign:0}));
      }
      const rows=n.rows.map(([lhs,rhs])=>({kind:'alignedRow',lhs,rhs}));
      return pileRecord(rows,ctx,style,{rowSpacing:n.rowSpacing,halign:4,valign:n.valign??1});
    }
    if(spacedCases){
      // MathType 7.8 rejects the nested 2-em PILE ruler (MAT-05). Use
      // default tab stops. LINE spacing is independent of LP_RULER.
      const rows=n.rows.map(([left,right])=>seqNode([...left.items,{kind:'char',value:'\t'},...right.items]));
      const pile=pileRecord(rows,ctx,style,{rowSpacing:n.rowSpacing}),body=cat([inheritedSize(ctx),1,0],pile,[0]);
      return tmpl(2,[body,charRecord('{',{typeface:22})],1);
    }
    if(n.env==='gathered'){
      const decoded=tabbedPileRows(n),spaced=n.rowSpacing?.some(value=>value!==0),ruler=decoded.ruler;
      if(spaced||ruler.length)return pileRecord(decoded.rows,ctx,style,{rowSpacing:n.rowSpacing,ruler,halign:n.pileHalign??2,valign:n.valign??1});
      return cat([4,0,n.pileHalign??2,n.valign??1],...decoded.rows.map(row=>slot(row,ctx,undefined,style)),[0]);
    }
    // MatrixSpec column_align wire enums: left0, center1, right2. Original
    // 0x679330 writes these bytes directly; 1..5 belongs to the UI mapping.
    const hjust=n.hjust??(n.env==='cases'||n.columns?.[0]==='l'?0:n.columns?.[0]==='r'?2:1);
    const pack=(rules,count)=>{const b=Buffer.alloc(Math.ceil((count+1)/4));for(let i=0;i<=count;i++)b[i>>2]|=(rules?.[i]||0)<<((i&3)*2);return b;};
    const cells=n.rows.flat(),matrix=cat([5,0,n.valign??1,hjust,n.vjust??1,n.rows.length,n.cols],pack(n.rowRules,n.rows.length),pack(n.colRules,n.cols),...cells.map(c=>slot(c,ctx,undefined,style)),[0]);
    const wrappers={pmatrix:['(',')'],bmatrix:['[',']'],Bmatrix:['{','}'],vmatrix:['|','|'],Vmatrix:['‖','‖'],cases:['{','.']};
    if(wrappers[n.env]){const [left,right]=wrappers[n.env],selector=fencePairs.findIndex(([l])=>l===left);return tmpl(selector,[cat([inheritedSize(ctx),1,0],matrix,[0]),...fenceChars(selector,left,right)],right==='.'?1:3);}
    return matrix;
  }
  if(n.kind==='bar')return tmpl(n.under?12:13,[slot(n.body,ctx,undefined,style)],n.double?1:0);
  if(n.kind==='box')return tmpl(37,[slot(n.body,ctx,undefined,style)],n.variation??0x1e);
  if(n.kind==='longdiv')return tmpl(26,[slot(n.body,ctx,undefined,style),slot(n.quotient,ctx,undefined,style)],n.quotient?1:0);
  if(n.kind==='wideaccent'){
    // Hat/tilde templates have a contents line and an expanding accent char.
    const hat=n.command==='widehat',arc=n.command==='overparen',joint=n.command==='mtjstat';return tmpl(joint?35:arc?34:hat?33:32,[slot(n.body,ctx,undefined,style),charRecord(joint?'\uee0d':arc?'⌢':hat?'̂':'̃',{typeface:22})]);
  }
  if(n.kind==='accent'||n.kind==='stixGlyph'){
    const fn=n.kind==='accent'?embellishedFunction(n,style):null;
    if(fn&&isSelectionStyle(fn.style))return styledString(fn,ctx,fn.style);
    if(fn)return cat(...[...fn.value].map((ch,i)=>charRecord(ch,{typeface:2,options:i===0?2:0,...i===fn.value.length-1?{embellishments:fn.embellishments}:{}})));
    const c=embellishedCharacter(n,style);
    if(!c){
      if(n.command==='bar')return tmpl(13,[slot(n.body,ctx,undefined,style)]);
      if(['vec','overrightarrow','overleftarrow','overleftrightarrow'].includes(n.command)){
        const direction=n.command==='overleftarrow'?1:n.command==='overleftrightarrow'?3:2,mark=direction===1?'⃖':direction===3?'⃡':'⃗';
        return tmpl(31,[slot(n.body,ctx,undefined,style),charRecord(mark,{typeface:22})],direction);
      }
      if(n.kind==='stixGlyph')throw Error('A preserved STIX style requires one character');
      throw Error(`Accent \\${n.command??embellishmentMacro(n.embellishment)} requires one character; use a wide accent for a group`);
    }
    if(c.binding)return stixCharRecord(c.node.value,ctx,c.binding,c.embellishments);
    if(c.node.kind==='text'&&!isSelectionStyle(c.style)){
      const value=c.node.value,typeface=ctx.textTypeface(value);
      return charRecord(value,{typeface,embellishments:c.embellishments});
    }
    return authoredCharRecord(c.node.value,ctx,c.style,c.embellishments);
  }
  throw Error(`Unsupported node ${n.kind}`);
}

function formulaOffset({records}){
  const first=records.findIndex(n=>n.type===1||n.type===4);
  if(first>=0){
    const preceding=records.slice(0,first).findLast(n=>n.type!==COMMENT_RECORD);
    return isSizeRecord(preceding?.type)?preceding.start:records[first].start;
  }
  const size=records.find(n=>isSizeRecord(n.type));
  if(!size)throw Error('Cannot identify the source formula container; original data remains unchanged');
  return size.start;
}

function rebuildPrefix(data,records,start,legacyAutomaticStix){
  const prefix=records.filter(n=>n.start<start),prefs=prefix.findLast(n=>n.type===18);
  const fonts=prefix.filter(n=>n.type===17);
  // Older Equation Lab output appended automatically selected STIX faces
  // after EQN_PREFS, for the very body being replaced. Fonts selected in
  // EQN_PREFS or used by an opaque prefix remain source data.
  const removable=font=>legacyAutomaticStix&&prefs&&font.start>=prefs.end&&font.name==='STIX Two Math';
  if(!fonts.some(removable)||prefix.some(n=>!isDefinition(n.type)&&n.type!==COMMENT_RECORD))return {prefix,bytes:data.subarray(0,start)};
  const newFontIndices=new Map();let fontIndex=0;
  for(const [i,font] of fonts.entries())if(!removable(font))newFontIndices.set(i+1,++fontIndex);
  if(prefs.styles.some(s=>s.font&&newFontIndices.get(s.font)!==s.font)||prefix.some(n=>n.type===8&&!fonts[n.font-1]))return {prefix,bytes:data.subarray(0,start)};
  const kept=[],bytes=[data.subarray(0,prefix[0].start)];
  for(const node of prefix){
    if(node.type===17&&removable(node))continue;
    if(node.type===8){
      const font=newFontIndices.get(node.font);
      if(font===undefined)continue;
      if(font!==node.font){kept.push({...node,font});bytes.push(cat([8],uintRecord(font),[node.style]));continue;}
    }
    kept.push(node);bytes.push(data.subarray(node.start,node.end));
  }
  return {prefix:kept,bytes:cat(...bytes)};
}

function rebuildNative(sourceNative,latex,provenLegacy){
  const {data,parsed,header}=parseNative(sourceNative),ast=latexAst(latex),start=formulaOffset(parsed);
  nativeLatex(parsed);
  const legacyAutomaticStix=provenLegacy||parsed.legacyAutomaticStix;
  const {prefix,bytes}=rebuildPrefix(data,parsed.records,start,legacyAutomaticStix);
  const implicitStixBindings=!legacyAutomaticStix&&!latex.includes('\\mtstix')?sourceStixBindings(parsed):undefined;
  const ctx=sourceContext({records:prefix},implicitStixBindings,sourceOperatorBindings(parsed),parsed),body=slot(ast,ctx);
  // Whole-equation comments can appear before or after the root. Keep their
  // bytes and relative order. Comments nested inside the replaced expression
  // may describe its old contents, so only exact edits retain those comments.
  const rootStart=parsed.records.find(n=>n.type===1||n.type===4)?.start??Infinity;
  const comments=parsed.records.filter(n=>n.type===COMMENT_RECORD&&n.start>=start);
  const preceding=comments.filter(n=>n.start<rootStart);
  const following=comments.filter(n=>n.start>=rootStart);
  const rawComments=nodes=>nodes.map(n=>data.subarray(n.start,n.end));
  const sizeLength=isSizeRecord(body[0])?1:0;
  const mtef=cat(bytes,...ctx.extras,body.subarray(0,sizeLength),...rawComments(preceding),body.subarray(sizeLength),...rawComments(following),[0]);
  const h=Buffer.from(header);h.writeUInt32LE(mtef.length,8);return {native:cat(h,mtef),matrixSpacing:ast.matrixSpacing};
}
/** RULER record7 uses count then (type:uint8,position:uint16) entries.
 * Positions retain original 1/32 pt wire coordinates, not view pixels. */
export function nativeRuler(parsed){
 const owner=parsed.records.find(n=>n.type===1||n.type===4);
 return (owner?.ruler?.tabs||[]).map(({position,type})=>({position,type}));
}
export function readRuler(ole){return nativeRuler(inspectOle(ole).parsed);}
// null is a no-op. An empty array can still mean clearing an existing ruler.
export function rulerChange(parsed,tabs){
 if(!Array.isArray(tabs)||tabs.length>255)throw Error('Invalid ruler tab list');
 const values=tabs.map(t=>{if(!Number.isInteger(t.position)||t.position<0||t.position>32767||!Number.isInteger(t.type)||t.type<0||t.type>4)throw Error('Invalid ruler tab position or type');return {position:t.position,type:t.type};}).sort((a,b)=>a.position-b.position);
 if(values.some((t,i)=>i&&t.position===values[i-1].position))throw Error('Ruler tab positions must be unique');
 return JSON.stringify(nativeRuler(parsed))===JSON.stringify(values)?null:values;
}
export function patchRuler(ole,tabs){
 const {data,header,parsed}=inspectOle(ole),owner=parsed.records.find(n=>n.type===1||n.type===4);
 const values=rulerChange(parsed,tabs);
 if(!owner)throw Error('Formula has no root line or pile for a ruler');
 if(values===null)return Buffer.from(ole);
 nativeLatex(parsed);
 const ruler=values.length?cat([7,values.length],...values.map(t=>cat([t.type],u16(t.position)))):Buffer.alloc(0);
 // Keep every unrelated native byte, including SIZE, local font, color,
 // nudge and all companion streams. Locate the ruler after those options.
 let at=owner.start+2;
 if(owner.options&8){const a=data[at],b=data[at+1];at+=a===128&&b===128?6:2;}
 if(owner.type===1&&owner.options&4)at+=2;
 if(owner.type===4)at+=2;
 const end=owner.ruler?.end??at,next=Buffer.from(data.subarray(0,at));
 next[owner.start+1]=values.length?owner.options|2:owner.options&~2;
 const edited=cat(next,ruler,data.subarray(end)),h=Buffer.from(header);h.writeUInt32LE(edited.length,8);
 const result=wrapNative(cat(h,edited),ole);parseNative(inspectOle(result).native);return result;
}
function wrapRebuilt({native,matrixSpacing},sourceOle){
 let result=wrapNative(native,sourceOle);
 const {parsed}=parseNative(native);
 if(matrixSpacing){
  const {columns,gap}=matrixSpacing;
  const spaces={2:{unit:'pt',value:columns/32}};
  if(gap){
   // G1 stores the line pitch, not the extra TeX gap. Anchor to the
   // factory 150% pitch so that pasting the same input twice is stable.
   const {sizes,spaces:current}=readTypography(result);
   const pitch=Math.round(Number(sizes[0].value)*48)+gap;
   if(sizes[0].unit!=='pt'||pitch<=0||pitch>32767)throw Error('Matrix row spacing exceeds the MTEF range');
   const row=current[1];
   if(!(row?.unit==='%'&&Number(row.value)===150||row?.unit==='pt'&&Number(row.value)===pitch/32))
    throw Error('Explicit matrix row spacing conflicts with custom native spacing');
   spaces[1]={unit:'pt',value:pitch/32};
  }
  result=patchTypography(result,{spaces});
 }
 // In the factory seed the East Asian slot is unused. Fixed double bars
 // need the Windows Text FE style even when Symbol has been customized.
 if(!parsed.records.find(r=>r.type===18)?.styles[11]?.font){
  for(const c of characterRecords(parsed.records))if(c.typeface===12&&c.code===0x2016)
   return patchTypography(result,{styles:{12:{font:'SimSun'}}});
 }
 return result;
}
export function makeOle(latex,sourceNative=b64(template.streams['Equation Native'])){const result=wrapRebuilt(rebuildNative(sourceNative,latex));oleLatex(result);return result;}
/** Exact recovered template constructor, separate from a normalized LaTeX
 * expression. Only original table pairs and populated, documented slots may be
 * authored. New expanded integrals use the original-runtime-stable option 1. */
export function makeTemplateOle(token,slotLatexes=[]){
 const catalog=JSON.parse(readFileSync(new URL('./template-catalog.json',import.meta.url))),entry=catalog.items.find(x=>x.originalToken===token&&x.nativeDefinition),d=entry?.nativeDefinition;
 if(!d)throw Error('Unknown original template token');
 if(d.variation>=0x100)integralMacroName(d.variation);
 if(!Array.isArray(slotLatexes)||slotLatexes.length>d.slots.length)throw Error('Invalid original template slot list');
 const sourceNative=inspectOle(makeOle('x')).native,{data,parsed,header}=parseNative(sourceNative),ctx=sourceContext(parsed),start=parsed.records.find(n=>[1,4].includes(n.type)).start;
 const slots=d.slots.map((s,i)=>{const text=slotLatexes[i]??'';if(s.lineNull&&text.trim())throw Error('Hidden original template slot cannot contain data');return slot(s.lineNull?undefined:latexAst(text),ctx,10+s.logicalSize);});
 const glyphs=d.glyphs.map(g=>cat(g.logicalSize?[10+g.logicalSize]:[],charRecord(String.fromCharCode(g.code),{typeface:g.typeface})));
 const body=cat([10,1,0],tmpl(d.selector,slots.concat(glyphs),d.variation,d.variation>=0x100?1:0),[0]),mtef=cat(data.subarray(0,start),...ctx.extras,body,[0]),h=Buffer.from(header);h.writeUInt32LE(mtef.length,8);
 const result=wrapNative(cat(h,mtef));oleLatex(result);return result;
}
export function makeEmbellishmentOle(id,latex){
 if(!Number.isInteger(id)||id<2||id>37)throw Error('Unknown original embellishment');
 const ast=latexAst(latex),c=onlyChar(ast);if(!c)throw Error('Character embellishments require exactly one character');
 const original=makeOle(latex),{data,parsed,header}=inspectOle(original),node=parsed.records.find(n=>n.type===1),character=node.children.find(n=>n.type===2);
 const raw=charRecord(String.fromCharCode(character.code),{typeface:character.typeface,fontPosition:character.fontPosition,embellishments:[id]}),mtef=cat(data.subarray(0,character.start),raw,data.subarray(character.end)),h=Buffer.from(header);h.writeUInt32LE(mtef.length,8);
 const result=wrapNative(cat(h,mtef),original);oleLatex(result);return result;
}
/** Structural replacement, not lossless editing: preserve source Equation Native
 * header, preference bytes, CFB CLSID and all companion streams; regenerate the
 * formula's records. Original per-character fonts, size overrides and positioning
 * can change. editCharacters is the separate exact-native-byte edit path. */
export function replaceOleLatex(sourceOle,latex,prepareSource){
  // Opening and closing the structure editor must not normalize original MTEF
  // records, local styles, nudges or opaque extensions when nothing changed.
  const original=inspectOle(sourceOle);let current;
  try {current=nativeLatex(original.parsed);}
  catch(error){
    // The recognized text of a protected formula can be submitted unchanged.
    // Any requested typography adjustment still validates its own write.
    let recognized;try{recognized=nativePreviewLatex(original.parsed);}catch{}
    if(!recognized||latex!==recognized)throw error;
    if(prepareSource&&!Buffer.from(prepareSource(Buffer.from(sourceOle),{inspected:original})).equals(sourceOle))throw error;
    return Buffer.from(sourceOle);
  }
  // Compare with the original preferences. MathLive normalizes whitespace
  // around & and dimensions even when the user only changes typography.
  if(latex!==current)latex=normalizeLatex(latex);
  const comparison=latex!==current&&compareFormulaBodies(original.parsed,current,latex);
  if(latex===current||comparison?.equivalent){
    return prepareSource?prepareSource(sourceOle,{inspected:original}):Buffer.from(sourceOle);
  }
  if(comparison&&!prepareSource&&!original.parsed.legacyAutomaticStix){
    const exact=preserveCharacterEdits(sourceOle,original.parsed,comparison,latex,current);
    if(exact)return exact;
  }
  if(prepareSource)sourceOle=prepareSource(sourceOle,{inspected:original,rebuildFrom:formulaOffset(original.parsed)});
  const {native}=prepareSource?inspectOle(sourceOle):original,result=wrapRebuilt(rebuildNative(native,latex,original.parsed.legacyAutomaticStix),sourceOle);
  const ruler=nativeRuler(original.parsed),updated=ruler.length?patchRuler(result,ruler):result;oleLatex(updated);return updated;
}

function* characterRecords(records){
  for(const n of records){
    if(n.type===2&&n.codeOffset!==undefined)yield n;
    if(n.children)yield* characterRecords(n.children);
  }
}

function hasNestedComments(records){
  return records.some(n=>n.children?.some(child=>child.type===COMMENT_RECORD&&!child.selectionTag)||n.children&&hasNestedComments(n.children));
}

function encodeFormulaBody(parsed,text,compareInk=false){
  const ctx=sourceContext(parsed,text.includes('\\mtstix')?undefined:sourceStixBindings(parsed));
  const body=slot(parseLatex(text,compareInk),ctx);
  return {body,definitions:cat(...ctx.extras)};
}

// MathLive merges adjacent color runs and repeats a color inside a template.
// Separate the switches from the body, keeping effective colors at each glyph
// and each template that draws ink. Script containers have no ink of their own.
function colorLayout({body,definitions}){
  const parts=[],glyphs=[],templates=[];
  let start=0,color=0;
  function visit(nodes){
    for(const n of nodes){
      if(n.type===15){
        parts.push(body.subarray(start,n.start));start=n.end;color=n.color;
      }else if(n.type===2)glyphs.push(color);
      else if(n.type===5||n.type===3&&![27,28,29].includes(n.selector))templates.push(color);
      if(n.children)visit(n.children);
    }
  }
  visit(new MtefReader(cat(body,[0])).list());
  parts.push(body.subarray(start));
  return {body:Buffer.concat(parts),definitions,glyphs,templates:templates.join(',')};
}

function compareFormulaBodies(parsed,current,latex){
  // The declaration affects EQN_PREFS even when no formula CHAR changes.
  if(latex.includes('\\setlength'))return;
  try{
    const before=encodeFormulaBody(parsed,current),after=encodeFormulaBody(parsed,latex);
    if(!before.definitions.equals(after.definitions))return;
    return {before,after,equivalent:before.body.equals(after.body)};
  }catch{
    // Some imported expressions cannot be re-encoded. The structural writer
    // validates the requested replacement against its final preferences.
  }
}

// A character substitution in the structure editor can use the original
// glyph map. Re-encoding every CHAR would also change punctuation and font
// aliases that have the same editable LaTeX but different advances.
function preserveCharacterEdits(sourceOle,parsed,comparison,latex,current){
  if(hasNestedComments(parsed.records))return;
  function characterLayout({body}){
    const skeleton=Buffer.from(body);
    const glyphs=[...characterRecords(new MtefReader(cat(body,[0])).list())];
    for(const n of glyphs){
      skeleton.fill(0,n.codeOffset,n.codeOffset+2);
      if(n.fontPositionOffset!==undefined)skeleton.fill(0,n.fontPositionOffset,n.fontPositionOffset+n.fontPositionSize);
    }
    return {glyphs,skeleton};
  }
  try{
    let before=characterLayout(comparison.before),after=characterLayout(comparison.after);
    let compareInk=false;
    if(!before.skeleton.equals(after.skeleton)&&current.includes('\\textcolor')&&latex.includes('\\textcolor')){
      const original=colorLayout(comparison.before),candidate=colorLayout(encodeFormulaBody(parsed,latex,true));
      if(original.templates!==candidate.templates||!original.definitions.equals(candidate.definitions))return;
      before=characterLayout(original);after=characterLayout(candidate);
      comparison={before:original,after:candidate};compareInk=true;
    }
    if(!before.skeleton.equals(after.skeleton))return;
    const source=[...characterRecords(parsed.records)];
    if(source.length!==before.glyphs.length)return;
    const replacements={};
    for(const [i,n] of before.glyphs.entries()){
      // Structural edits still upgrade legacy expanding fence decorations.
      if(source[i].typeface===22&&source[i].code!==n.code)return;
      const code=after.glyphs[i].code;
      // A newly typed glyph can lose its inherited color wrapper. A reset
      // on any untouched glyph or an explicit new color must be written.
      if(compareInk&&comparison.before.glyphs[i]!==comparison.after.glyphs[i]&&
         (n.code===code||comparison.after.glyphs[i]!==0))return;
      if(n.code===code)continue;
      if(source[i].code!==n.code)return;
      replacements[source[i].codeOffset]=String.fromCharCode(code);
    }
    if(!Object.keys(replacements).length)return compareInk?Buffer.from(sourceOle):undefined;
    const edited=editCharacters(sourceOle,replacements),decoded=oleLatex(edited);
    if(decoded===latex)return edited;
    // MathLive may serialize the same edit with different LaTeX grouping.
    const encoded=encodeFormulaBody(parsed,decoded),verified=compareInk?colorLayout(encoded):encoded;
    if(compareInk&&(verified.templates!==comparison.before.templates||verified.glyphs.join(',')!==comparison.before.glyphs.join(',')))return;
    if(verified.body.equals(comparison.after.body)&&verified.definitions.equals(comparison.after.definitions))return edited;
  }catch{
    // The normal structural writer remains responsible for unsupported edits.
  }
}

export function characters(parsed){
  // File inspection can report character offsets even when an unrelated
  // color or layout record makes that equation's preview unavailable.
  const ctx=decodedFonts(parsed);
  return Array.from(characterRecords(parsed.records),n=>({offset:n.codeOffset,code:n.code,char:String.fromCharCode(n.code),typeface:n.typeface,fontPosition:n.fontPosition,fontPositionOffset:n.fontPositionOffset,fontPositionSize:n.fontPositionSize,...characterEditing(n,ctx)}));
}

// Exact letter entries of the original Symbol encoder at 0x944a60, plus its
// ASCII digits. Full table SHA a959e5fa2c8cb4ff443225237af79c7985600bb176a08b9ef708e6c8dd89c655.
// A font-position is not Unicode: Symbol 0x61 is alpha, and 0x67 is gamma.
const symbolLetterPositions=new Map();
for(const [first,letters]of [[0x41,'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ'],[0x61,'αβχδεϕγηιφκλμνοπθρστυϖωξψζ'],[0x30,'0123456789']])
 for(const [i,char]of [...letters].entries())symbolLetterPositions.set(char.charCodeAt(0),first+i);
const greekLetters=new Set([...Object.values(glyphs),...Array.from(symbolLetterPositions.keys(),n=>String.fromCharCode(n))].filter(c=>/^[\u0370-\u03ff]$/.test(c)));
function characterCategory(char){return /^[0-9]$/.test(char)?'number':/^[A-Za-z]$/.test(char)?'letter':greekLetters.has(char)?'greek':null;}
function characterEncoding(n,ctx){
 const definition=n.typeface<0?ctx.styles[-n.typeface-1]:ctx.preferences[n.typeface-1],font=ctx.fonts[definition?.font-1];
 return font?.encoding===1?'MTCode':font?.encoding===2?'Unknown':font?.encoding===3?'Symbol':font?.encoding===4?'MTExtra':ctx.encodings[font?.encoding-5]?.name;
}
function supportedGreekCode(code,encoding){
 if(encoding==='Symbol')return symbolLetterPositions.has(code);
 if(encoding==='MTCode')return true;
 // Original WinAllBasicCodePages Greek block at0x94ea7c (first=0x380),
 // within table SHA2365bbca82bfb426da77995899a4e3166ec2cc10b780dcd1aa55ad8267d65488.
 if(encoding==='WinAllBasicCodePages'&&code>=0x380&&code<0x400){const delta=code-0x380;return !!([0xffffd770,0xfffffffb,0x00007fff,0][delta>>5]&(1<<(delta&31)));}
 return false;
}
function characterPosition(n,code,ctx){
 const encoding=characterEncoding(n,ctx);
 if((n.options&0x14)===0x14)throw Error('Character has conflicting 8-bit and 16-bit font positions');
 let position;
 if(encoding==='Symbol'){
  if(symbolLetterPositions.get(n.code)!==n.fontPosition)throw Error('Source Symbol font position does not match its MTCode');
  position=symbolLetterPositions.get(code);
 }else if(encoding==='MTCode'){
  if(n.fontPosition!==n.code)throw Error('Source MTCode font position does not match its character');
  position=code;
 }else if(['WinANSI','WinAllBasicCodePages'].includes(encoding)&&n.fontPosition===n.code&&((n.code>=32&&n.code<=126&&code>=32&&code<=126)||(supportedGreekCode(n.code,encoding)&&supportedGreekCode(code,encoding))))position=code;
 if(position===undefined)throw Error('This legacy font encoding requires a verified character mapping');
 if(n.fontPositionSize===1&&position>255)throw Error('Replacement exceeds the source 8-bit font position');
 return position;
}
function characterEditing(n,ctx){
 const editCategory=characterCategory(String.fromCharCode(n.code)),encoding=characterEncoding(n,ctx)??null;
 let editReason=editCategory?null:'This character is a structural symbol or has no supported letter/digit edit';
 if(n.options&0xc0)editReason='Unparsed/bad input character styling is unsupported';
 if(!editReason&&editCategory==='greek'&&!supportedGreekCode(n.code,encoding))editReason='Greek editing requires a verified native font encoding';
 if(!editReason&&n.fontPosition!==undefined)try{characterPosition(n,n.code,ctx);}catch(error){editReason=error.message;}
 return {editable:!editReason,editCategory,encoding,editReason};
}

function previewError(message,details){throw nativeError(message,'native-unsupported',details);}
function layoutError(message,recordType){throw nativeError(message,'native-layout',{recordType});}
const unknownExtension = type => type>=100&&type!==COMMENT_RECORD;
export function assertKnownNativeExtensions({records}){
  function check(nodes){for(const n of nodes){
    if(unknownExtension(n.type))throw nativeError(`Unsupported MTEF extension record ${n.type}`,'native-extension',{recordType:n.type});
    if(n.children)check(n.children);
  }}
  check(records);
}

// Some Windows TeX imports split a GBK Han character into two Latin-1
// Text CHARs. Only join exact runs corroborated by the original text
// argument and a GBK SimSun definition. Keep raw CHAR offsets untouched.
function windowsTextRuns(parsed){
 const runs=new Map(),tex=parsed.records.find(n=>n.texInput)?.texInput;
 if(!tex||!parsed.records.some(n=>n.sourceName==='宋体'))return runs;
 for(const [,value] of tex.matchAll(/\\text\{([^{}\\]*)\}/g)){
  for(const [bytes] of value.matchAll(/[\x80-\xff]{4,}/g)){
   const text=new TextDecoder('gbk').decode(Buffer.from(bytes,'latin1'));
   if(text.length*2===bytes.length&&/^\p{Script=Han}+$/u.test(text))runs.set(bytes,text);
  }
 }
 return runs;
}
const byteText=n=>n?.type===2&&n.typeface===1&&n.options===0&&n.code>=128&&n.code<256;

// Keep the full parse tree for the byte-preserving edit paths. Project out
// length-delimited comments (and, only for display/copy, unknown extensions)
// before checking slot counts, grouping text or interpreting embellishments.
function displayRecords(parsed,mode,{allowUnknownExtensions=false}={}){
  if(mode==='edit'||mode==='render'&&!allowUnknownExtensions)assertKnownNativeExtensions(parsed);
  if(parsed.options&~1)throw nativeError('Unknown MTEF equation header options','native-record');
  let sawPreferences=false;
  const errors=texErrorRuns(parsed),textRuns=windowsTextRuns(parsed);
  function visit(nodes,owner){
    const visible=[];
    for(let i=0;i<nodes.length;i++){
      const n=nodes[i],literal=errors.get(n.start);
      if(literal){
        visible.push(...nodes.slice(i,i+literal.length));
        i+=literal.length-1;
        continue;
      }
      if(textRuns.size&&byteText(n)){
        let end=i,bytes='';
        while(byteText(nodes[end]))bytes+=String.fromCharCode(nodes[end++].code);
        const text=textRuns.get(bytes);
        if(text){
          for(let j=0;j<text.length;j++)visible.push({...nodes[i+j*2],typeface:12,code:text.charCodeAt(j)});
        }else visible.push(...nodes.slice(i,end));
        i=end-1;
        continue;
      }
      if(n.type>=100)continue;
      if(mode==='edit'&&n.nudge?.some(Boolean))layoutError('Nudged positions cannot be faithfully represented',n.type);
      if(n.type===2){
        if((n.options&0x14)===0x14)previewError('Character has conflicting 8-bit and 16-bit font positions',{recordType:2});
        if(n.options&0xc0)previewError('Unparsed/bad input character styling is unsupported',{recordType:2});
      }
      if(n.type===7&&n.tabs.length){
        if(mode!=='copy')layoutError('Standalone ruler placement is unsupported',7);
        continue;
      }
      if(n.ruler?.tabs.some((t,i,tabs)=>t.type>4||t.position>32767||i>0&&t.position<=tabs[i-1].position))layoutError('Unsupported ruler tab positions or types',7);
      if(mode==='edit'&&n.type===1&&owner&&n.ruler?.tabs.length)layoutError('Local line rulers cannot be faithfully rewritten',7);
      if(n.type===1&&mode!=='copy'&&n.lineSpacing&&owner?.type!==4)layoutError('Custom line spacing outside an equation pile is unsupported',1);
      if(n.type===9){
        const validSize=n.pointSize===undefined?n.logicalSize<=6:n.pointSize>0&&n.pointSize<=32768;
        if(!validSize)layoutError('Invalid native SIZE',9);
        if(mode==='edit'&&(n.pointSize!==undefined||n.delta||n.logicalSize>4))layoutError('Explicit character-size overrides cannot be faithfully represented',9);
      }
      if(n.type===18){
        if(n.options)previewError('Unknown equation preference options',{recordType:18});
        if(owner||sawPreferences)previewError('Repeated or nested equation preferences are unsupported',{recordType:18});
        sawPreferences=true;
      }
      visible.push(n.children?{...n,children:visit(n.children,n)}:n);
    }
    return visible;
  }
  return visit(parsed.records);
}
const scriptByGlyph=new Map(Object.entries(scriptLetters).map(([letter,glyph])=>[glyph,letter]));
const bigOperatorGlyphs=new Set(Object.values(bigOperators).map(op=>op.value));
function glyphLatex(n,selected=false){
  if(n.code===undefined)previewError('Character has no MTCode mapping');const c=String.fromCharCode(n.code);
  if(selected){
    if(c==='*')return c;
    if(reverseSpaces[c]||c==='~'||c==="'")return preservedMacro('text',escapedText(c));
  }
  const legacy=legacyGlyph(n.code);if(legacy)return legacy.latex;
  // Older MathType CHAR records use these MTCode values for mathematical
  // angle brackets, including fixed-size brackets outside fence templates.
  if(n.code===0x2329)return '\\langle ';
  if(n.code===0x232a)return '\\rangle ';
  if(n.code===0x2016)return '\\Vert ';
  if(n.code===0x210f)return '\\hbar ';
  if(n.typeface===2&&n.code===0x2a)return '\\ast ';
  if(n.code===0x7e)return '\\sim ';
  if(n.code===0x27)return '\\prime ';
  if(c==='\t'&&n.typeface===23&&n.fontPosition===9)return '\\eltab ';
  if(reverseSpaces[c])return reverseSpaces[c];
  if(c==='−')return '-';
  if(c==='″')return c;
  if(reverseGlyphs[c])return reverseGlyphs[c];
  const script=scriptByGlyph.get(c);
  if(script)return `\\mathcal{${script}}`;
  if(bigOperatorGlyphs.has(c))return c;
  if(greekLetters.has(c))return c;
  if(/[{}%$#&_]/.test(c))return '\\'+c;
  if(/^[A-Za-z0-9+*\-=().,\[\]\/|:;<>!?]$/.test(c))return c;
  if(selected&&!/[\p{Cc}\p{Co}\p{Cs}]/u.test(c))return preservedMacro('text',escapedText(c));
  previewError(`Preview of MTCode U+${n.code.toString(16)} is unsupported`);
}
function decodedFonts(parsed){
  const fonts=[],styles=[],preferences=[],encodings=[];
  function walk(nodes){for(const n of nodes){if(n.type===17)fonts.push(n);else if(n.type===8)styles.push(n);else if(n.type===18)preferences.splice(0,preferences.length,...n.styles);else if(n.type===19)encodings.push(n);if(n.children)walk(n.children);}}
  walk(parsed.records);return {fonts,styles,preferences,encodings};
}
export function nativeRgbColor(n){
  if(n.options&~7)return nativeError('Unsupported native COLOR_DEF flags','native-unsupported',{recordType:16});
  const cmyk=n.options&1;
  if(n.components.length!==(cmyk?4:3)||n.components.some(v=>!Number.isInteger(v)||v<0||v>1000))return nativeError('Invalid native '+(cmyk?'CMYK':'RGB')+' color component','native-unsupported',{recordType:16});
  if(cmyk)return cmykToHex(n.components);
  return '#'+n.components.map(v=>Math.round(v*255/1000).toString(16).padStart(2,'0')).join('');
}
function decoderContext(parsed){
  // Native color index zero resets to automatic ink. An explicit black
  // COLOR_DEF must remain selectable and clearable after reopening.
  const fonts=decodedFonts(parsed),colors=[''],charColors=new Map(),recordColors=new Map();let color=colors[0];
  function colorWalk(nodes){for(const n of nodes){
    if(n.type===16){const rgb=nativeRgbColor(n);colors.push(n.options&1&&!(rgb instanceof Error)?n.components:rgb);}
    else if(n.type===15){
      color=colors[n.color];
      if(color instanceof Error)throw color;
      if(color===undefined)previewError('Missing native color definition',{recordType:15});
    }else {
      recordColors.set(n.start,color);
      if(n.type===2)charColors.set(n.start,color);
    }
    if(n.children)colorWalk(n.children);
  }}colorWalk(parsed.records);
  const fullPointSize=nativePointSize(parsed.records.find(n=>n.type===18)?.sizes?.[0])??12;
  return {...fonts,fullPointSize,charColors,recordColors,colors,inheritedColor:colors[0],legacyAutomaticStix:parsed.legacyAutomaticStix,operatorGlyphs:sourceOperatorBindings(parsed).bindings};
}
function stixBinding(node,ctx){
  if(ctx.legacyAutomaticStix||node.explicitSelection||node.typeface>=0||node.code===undefined||node.code===0xf700)return null;
  const style=ctx.styles[-node.typeface-1],font=ctx.fonts[style?.font-1];
  if(font?.name.toLowerCase()!=='stix two math'||style.style&~3)return null;
  const name=ctx.encodings[font.encoding-5]?.name;
  const encoding=font.encoding>=1&&font.encoding<=4?`b${font.encoding}`:name&&Buffer.byteLength(name)<=128?`u${Buffer.from(name).toString('hex')}`:null;
  if(!encoding)return null;
  const wire=node.code.toString(16)+(node.fontPosition===undefined?'':`-${node.fontPositionSize===2?'w':'s'}${node.fontPosition.toString(16)}`);
  return {encoding,bits:style.style,code:node.code,wire,position:node.fontPosition,widePosition:node.fontPositionSize===2};
}
function sourceStixBindings(parsed){
  const ctx=decodedFonts(parsed),bindings=new Map();
  if(!ctx.fonts.some(font=>font.name.toLowerCase()==='stix two math'))return bindings;
  function walk(nodes){for(const n of nodes){
    if(n.type===2&&n.code!==undefined){
      const code=n.code===0x2329?0x27e8:n.code===0x232a?0x27e9:n.code;
      const binding=stixBinding(n,ctx),previous=bindings.get(code);
      // Plain submitted LaTeX can inherit an unambiguous source binding.
      // Mixed occurrences use explicit markers in the editable LaTeX.
      if(!binding||previous===null||previous&&(previous.binding.encoding!==binding.encoding||previous.binding.bits!==binding.bits||previous.binding.wire!==binding.wire))bindings.set(code,null);
      else if(previous)previous.remaining++;
      else bindings.set(code,{binding,remaining:1});
    }
    if(n.children)walk(n.children);
  }}
  walk(parsed.records);return bindings;
}
function editableColor(text,color,ctx){
  if(ctx.fontToken||color===undefined||color===ctx.inheritedColor)return text;
  if(Array.isArray(color))return preservedMacro('mtcmyk',...color,text);
  return preservedMacro('textcolor',color||'#000000',text);
}
function structureColorContext(n,ctx){
  if(ctx.fontToken)return ctx;
  const color=ctx.recordColors.get(n.start)??ctx.inheritedColor;
  // An automatic-color reset around a table inside explicit black is
  // invisible and cannot be spelt as a second explicit black wrapper.
  // Its cells still carry their own COLOR records.
  if((n.type===4||n.type===5)&&color===''&&ctx.inheritedColor==='#000000')return ctx;
  return {...ctx,inheritedColor:color};
}
function fontCommand(family,bits){
  if(!validFamily(family))previewError('Invalid local font family');
  return 'mtfont{'+[...family].map(escapedText).join('')+'}{'+bits+'}';
}
function characterStyle(n,ctx){
  if(n.typeface===24&&spaceLatex.has(n.code))return null;
  if(n.typeface===23&&n.code===9&&n.fontPosition===9)return null;
  if(n.typeface===22)previewError('Expanding decoration appeared outside a supported template');
  let style,font,defaultBits=0;
  if(n.typeface<0){const s=ctx.styles[-n.typeface-1];if(!s)previewError(`Unknown explicit font style ${n.typeface}`);({style,font}=s);}
  else {
    const s=ctx.preferences[n.typeface-1];if(s){style=s.style;font=s.font;}
    if(![1,2,3,4,5,6,7,8,11,12].includes(n.typeface)&&!([9,10].includes(n.typeface)&&font))previewError(`Preview of typeface ${n.typeface} is unsupported`,{recordType:2});
    defaultBits=[3,4].includes(n.typeface)?2:n.typeface===7?1:0;
    if(style===undefined)style=defaultBits;
  }
  if(style&~3)previewError('Unknown character style bits');
  const family=font?ctx.fonts[font-1]?.name:undefined;
  if(font&&!family)previewError(`Missing font definition ${font}`);
  if(n.explicitSelection&&n.typeface<0)return fontCommand(family,style);
  if(selectionSlots.has(n.typeface)&&(n.explicitSelection||n.typeface===9||n.typeface===10)){
    return 'mtslot{'+selectionSlots.get(n.typeface)+'}';
  }
  if(legacyGlyph(n.code)&&style===0&&(n.code>=0xe000||/^(Euclid Math (One|Two)|MT Extra)$/i.test(family)))return null;
  const variantGreek=nativeGreekGlyphs.has(String.fromCharCode(n.code));
  if(family==='STIX Two Math'&&(style===0&&(n.code>=128||n.code===0x5b||n.code===0x5d)||style===2&&variantGreek))return null;
  if(n.typeface===12)return n.code===0x2016||nativeMathGlyphs.has(String.fromCharCode(n.code))?null:'text';
  if(n.typeface<0&&family&&usesBundledMathOutline(n.code,family,characterEncoding(n,ctx))&&style===(variantGreek?2:0))return null;
  if(n.typeface<0&&style===0&&family&&textFontFallbacks(family))return 'text';
  // Preserve imported Other fonts too. Keep existing command spellings for
  // built-in text styles, legacy encodings, automatic math glyphs, and
  // characters that inherit the equation's own preference family.
  const inheritedPref=(()=>{
    const ch=String.fromCharCode(n.code),symbolic=!/^[\x20-\x7e]$/.test(ch)&&!reverseSpaces[ch];
    const prefFont=(...ids)=>{for(const id of ids){const name=ctx.fonts[ctx.preferences[id-1]?.font-1]?.name;if(name)return name;}};
    if(!symbolic)return /^[0-9]$/.test(ch)?prefFont(8,3,1):prefFont(3,1);
    if(n.code>=0x03b1&&n.code<=0x03c9||n.code===0x03d5||n.code===0x03d6||n.code===0x03f1||n.code===0x03f5)return prefFont(4,6);
    if(n.code>=0x0391&&n.code<=0x03a9)return prefFont(5,6);
    return prefFont(6);
  })();
  if(n.typeface<0&&family&&family.toLowerCase()!==inheritedPref?.toLowerCase()&&
     !/^(Symbol|Arial|Courier New|MT Extra|Euclid Math (One|Two)|STIX Two Math)$/i.test(family)&&
     !(inheritedPref===undefined&&/^Times New Roman$/i.test(family))&&
     !usesBundledMathOutline(n.code,family,characterEncoding(n,ctx)))return fontCommand(family,style);
  if(n.typeface===2&&style===0)return 'function';
  if(n.typeface===1&&style===0)return 'text';
  if(n.typeface===7)return style===1?'mathbf':style===3?'boldsymbol':style===2?'mathit':'mathrm';
  if(n.typeface>0&&style===defaultBits)return null;
  // Bare Latin letters inherit both family and style from Variable EQN_PREFS.
  // A family or style command would pin them to a local FONT_STYLE_DEF on edit.
  if(!ctx.copying&&n.typeface===3&&/^[A-Za-z]$/.test(String.fromCharCode(n.code)))return null;
  if(/courier new|arial/i.test(family||'')){const familyStyle=/arial/i.test(family)?'mathsf':'mathtt';return style?[style===1?'mathbf':style===2?'mathit':'boldsymbol',familyStyle]:familyStyle;}
  return style===0?'mathrm':style===1?'mathbf':style===2?'mathit':'boldsymbol';
}
function escapedText(c){return /[{}%$#&_\\]/.test(c)?'\\'+c:c;}
function isSelectionCommand(style){return typeof style==='string'&&style.startsWith('mt');}
function zeroWidthBase(previous){
  // Use the preceding letter's advance for a following script. At the
  // start of a line or after another script retain a zero-area base.
  // The vector writer requires a path even for an otherwise empty line.
  if(previous?.type===2&&previous.typeface!==23&&previous.typeface!==24)return '';
  return '\\textcolor{#000000}{\\rule{0em}{0em}}';
}
function nudged(n,latex,ctx,mark=false){
  if(!ctx.fontToken||!n.nudge?.some(Boolean)||!latex)return latex;
  const [dx,dy]=n.nudge;
  return preservedMacro(mark?'elNudgeMark':'elNudge',dx,dy,latex);
}
function renderChar(n,ctx,previous){
  return nudged(n,renderCharContent(n,ctx,previous),ctx);
}
function renderCharContent(n,ctx,previous){
  // The prime renderer supplies a separate colored glyph. Other marks use
  // a wrapper around the whole accent and cannot represent independent ink.
  const baseColor=ctx.charColors.get(n.start);
  if(!ctx.copying&&n.children?.some(e=>e.type===6&&ctx.recordColors.get(e.start)!==baseColor&&!(primeCounts[e.embellishment]&&ctx.fontToken&&ctx.prime))){
    layoutError('An independently colored native embellishment cannot be faithfully represented',6);
  }
  if(n.typeface===23&&n.code===9&&n.fontPosition===9)return ctx.fontToken?'\\elTab{}':'\\eltab ';
  if(n.typeface===24){
    const space=spaceLatex.get(n.code);
    if(!space||(n.options&~8))previewError('Unsupported native space');
    if(ctx.nativeSpace)return ctx.nativeSpace(n);
    return ctx.fontToken&&n.code===0xef08?ctx.fontToken(n,space):space;
  }
  if(n.code===undefined)previewError('Character has no MTCode mapping');
  // A public copy of the Euclid atom has only the Unicode text left.
  if(ctx.fontToken&&n.code===0x200b&&!n.options)return zeroWidthBase(previous);
  // A saved replacement no longer identifies the lost symbol. Preserve
  // the exact MT Extra CHAR as a visible, replaceable missing-glyph atom.
  if(n.code===0xfffd&&n.typeface===11&&n.options===4&&n.fontPosition===0x6e&&characterEncoding(n,ctx)==='MTExtra'&&!ctx.fontToken)
    return editableColor('\\mtmissing{fffd}{110}{MT Extra}{MTExtra}{0}',baseColor,ctx);
  if(n.code===0xf700){
    const definition=n.typeface<0?ctx.styles[-n.typeface-1]:ctx.preferences[n.typeface-1],font=ctx.fonts[definition?.font-1]?.name,encoding=characterEncoding(n,ctx);
    if(isEuclidZeroWidth(n,{font,encoding})){
      if(ctx.fontToken)return zeroWidthBase(previous);
      // MathLive strips an isolated U+200B in math mode. Its text group
      // survives editing and preserves the font binding on a rebuild.
      const text=preservedMacro('text',euclidZeroWidth.unicode);
      return editableColor(preservedMacro('mtfont',font,definition.style,text),baseColor,ctx);
    }
    if(!ctx.fontToken){
      if(!font||!encoding||n.fontPosition===undefined)previewError('Missing glyph has no recoverable font position');
      return `\\mtmissing{f700}{${n.fontPosition}}{${font}}{${encoding}}{${definition.style}}`;
    }
  }
  const style=ctx.fontToken?null:characterStyle(n,ctx);
  const value=String.fromCharCode(n.code);
  let text;
  if(ctx.fontToken)text=ctx.fontToken(n,reverseSpaces[value]||'');
  else if(isSelectionCommand(style))text=preservedMacro(style,glyphLatex(n,true));
  else if(reverseSpaces[value])text=reverseSpaces[value];
  else if(style==='text')text=preservedMacro('text',escapedText(value));
  else {
    text=glyphLatex(n);
    if(style&&style!=='function'){
      for(const command of (Array.isArray(style)?[...style].reverse():[style]))text=preservedMacro(command,text);
    }
  }
  const stix=!ctx.fontToken&&stixBinding(n,ctx);
  if(stix)text=preservedMacro('mtstix',stix.encoding,stix.bits,stix.wire,glyphLatex(n));
  if(n.children){for(const e of n.children){
    if(isDefinition(e.type)||isSizeRecord(e.type)||e.type===7)continue;
    if(e.type!==6)previewError('Unknown character embellishment styling',{recordType:e.type});
    const primes=primeCounts[e.embellishment];
    if(primes){
      // MathLive normalizes apostrophes into superscript atoms. The preserved
      // macro keeps the original attachment distinct from an explicit script.
      text=ctx.fontToken?(ctx.prime?ctx.prime(n,e,text,primes):text+"'".repeat(primes)):preservedMacro(embellishmentMacro(e.embellishment),text);
      text=nudged(e,text,ctx,true);
      continue;
    }
    if(!ctx.fontToken&&[7,14,15,16,19,20,21,22,23,25,26,27,28,29,30,31,32,33,34,35,36,37].includes(e.embellishment)){text=preservedMacro(embellishmentMacro(e.embellishment),text);continue;}
    const command=accentCommands[e.embellishment];
    if([7,14,15,19,20,31,32,36,37].includes(e.embellishment)){
      const under=[31,32,36,37].includes(e.embellishment),mark={7:'\\backprime',14:'\\rightharpoonup',15:'\\leftharpoonup',19:'\\frown',20:'\\smile',31:'\\frown',32:'\\smile',36:'\\rightharpoondown',37:'\\leftharpoondown'}[e.embellishment];text=`\\${under?'underset':'overset'}{${mark}}{${text}}`;
    }else if(e.embellishment===16&&ctx.fontToken)text=`\\enclose{horizontalstrike}{${text}}`;
    else if([16,21,22,23,29].includes(e.embellishment))text=`\\${{16:'sout',21:'xcancel',22:'cancel',23:'bcancel',29:'underline'}[e.embellishment]}{${text}}`;
    else if(e.embellishment>=25&&e.embellishment<=28)text=`\\underset{${'\\cdot '.repeat(e.embellishment-24)}}{${text}}`;
    else if(e.embellishment===30)text=`\\underset{\\sim}{${text}}`;
    else if(command)text=`\\${command}{${text}}`;
    else previewError(`Unknown embellishment ${e.embellishment}`);
    if(ctx.embellishment)text=ctx.embellishment(e,text,ctx);
    text=nudged(e,text,ctx,true);
  }}
  return editableColor(text,baseColor,ctx);
}
function contentChildren(n){
  for(const c of n.children||[])if(![1,2,4,5,7].includes(c.type)&&!isSizeRecord(c.type)&&!isDefinition(c.type))previewError(`Unsupported template child record ${c.type}`,{recordType:c.type});
  return (n.children||[]).filter(c=>[1,2,4,5].includes(c.type));
}
function slotsFor(n,count,{chars=0,oldRoot=false}={}){
  const kids=contentChildren(n),slots=kids.filter(c=>[1,4,5].includes(c.type)),decor=kids.filter(c=>c.type===2);
  if(slots.length!==count&&!(oldRoot&&slots.length===1)||decor.length!==chars)previewError(`Unexpected slot/decoration count in template ${n.selector}`);
  return {slots,decor};
}
function matchesExpandingGlyphs(decor,codes){
  return decor.every((glyph,index)=>glyph.typeface===22&&glyph.code===codes[index]&&!glyph.children?.length);
}
const operatorSymbolPositions={0x220f:0xd5,0x2211:0xe5,0x2229:0xc7,0x222a:0xc8,0x222b:symbolOperatorPosition(0x222b)};
function standardOperatorPosition(glyph,ctx){
  if(glyph.fontPosition===undefined)return true;
  const encoding=characterEncoding(glyph,ctx);
  if(encoding==='MTExtra'&&glyph.typeface===11)return glyph.fontPositionSize===1&&glyph.fontPosition===integralLoopPosition(glyph.code);
  if(encoding==='Symbol')return glyph.fontPosition===operatorSymbolPositions[glyph.code];
  return encoding==='MTCode'&&glyph.fontPosition===glyph.code;
}
function standardOperatorFace(glyph,op,ctx){
  if(!nativeMathGlyphs.has(op.value))return glyph.typeface===6;
  if(glyph.typeface>=0)return false;
  const style=ctx.styles[-glyph.typeface-1],family=windowsMathFont(glyph.code).toLowerCase();
  const defaultFont=ctx.fonts.findIndex(font=>font.name.toLowerCase()===family)+1;
  return defaultFont!==0&&style?.font===defaultFont&&style.style===0;
}
function renderTemplate(n,ctx){
  try{
    if(!ctx.fontToken&&!ctx.copying&&n.children.some(c=>c.type===2&&ctx.charColors.get(c.start)!==ctx.recordColors.get(n.start))){
      layoutError('An independently colored native template glyph cannot be faithfully represented',2);
    }
    return renderTemplateContents(n,ctx);
  }
  catch(error){
    if(error.code==='native-unsupported'&&error.recordType===undefined)Object.assign(error,{recordType:3,templateSelector:n.selector,templateVariation:n.variation});
    throw error;
  }
}
function renderTemplateContents(n,ctx){
  const selector=n.selector,variation=n.variation;
  if(n.templateOptions&&!([0,1,2,3,4,5,6,7,8,9].includes(selector)&&[1,2].includes(n.templateOptions))&&!(selector===15&&n.templateOptions===1))previewError('Unknown template options');
  const value=(s,context=ctx)=>s?.type===1?renderLine(s,context):s?renderNodes([s],context):'';
  const scriptContext=ctx.fontToken||ctx.nonDisplayMath?ctx:{...ctx,nonDisplayMath:true};
  const scriptValue=s=>[27,28,29].includes(selector)?nudged(n,value(s,scriptContext),ctx):value(s,scriptContext);
  if(selector<=9){
    if(n.templateOptions&&!ctx.fontToken&&!ctx.copying&&!ctx.preserving)throw nativeError('Native fence alignment cannot be faithfully represented','native-layout',{recordType:3,templateSelector:selector,templateVariation:variation});
    let left,right;
    if(selector===9){if(variation&~0x33)previewError('Unknown interval variation');const d=['(',')','[',']'];left=d[variation&3];right=d[variation>>4&3];}
    else {if(variation&~3||!variation)previewError('Unknown fence variation');const pair=fencePairs[selector];if(!pair)previewError('White/open bracket template is unsupported');left=variation&1?pair[0]:'.';right=variation&2?pair[1]:'.';}
    const count=(left==='.'?0:1)+(right==='.'?0:1),{slots,decor}=slotsFor(n,1,{chars:count});let j=0;
    for(const [side,d]of [left,right].entries())if(d!=='.'){const c=decor[j++];if(![d.charCodeAt(0),fenceNativeCodes[selector]?.[side]].includes(c.code)||c.typeface!==22||c.children?.length)previewError('Custom fence glyph is unsupported');}
    if(selector===2&&variation===1&&!ctx.fontToken){const cases=renderCasePile(slots[0].children,ctx);if(cases)return cases;}
    const escape=d=>({'{':'\\{','}':'\\}','⟨':'\\langle ','⟩':'\\rangle ','‖':'\\|','⌊':'\\lfloor ','⌋':'\\rfloor ','⌈':'\\lceil ','⌉':'\\rceil '}[d]||d);
    return `\\left${escape(left)}${value(slots[0])}\\right${escape(right)}`;
  }
  if(selector===10){if(variation!==0&&variation!==1)previewError('Unknown root variation');const {slots}=slotsFor(n,2,{oldRoot:variation===0});if(variation===0&&slots[1]&&!(slots[1].options&1)&&value(slots[1]))previewError('Unexpected square-root index');return `\\sqrt${variation?`[${scriptValue(slots[1])}]`:''}{${value(slots[0])}}`;}
  if(selector===11){
    if(![0,1,2,3,6].includes(variation))previewError('Unknown fraction variation');
    const {slots}=slotsFor(n,2),inside=ctx.fontToken?ctx:{...ctx,nonDisplayMath:true};
    const a=value(slots[0],inside),b=value(slots[1],inside);
    if(variation===6&&ctx.fontToken&&ctx.inlineFraction)return ctx.inlineFraction(n,a,b);
    return variation&2?ctx.fontToken?`{${variation&1?'\\scriptstyle ':''}{}^{${a}}\\! /\\!{}_{${b}}}`:variation===2?preservedMacro('sfrac',a,b):preservedMacro('mtfrac',variation,a,b):`\\${variation?'tfrac':'frac'}{${a}}{${b}}`;
  }
  if([12,13].includes(selector)){if(variation&~1)previewError('Unknown bar variation');const {slots}=slotsFor(n,1),command=selector===12?'underline':'overline',body=value(slots[0]);return variation&&!ctx.fontToken?preservedMacro('mtdouble'+command,body):`\\${command}{${variation?`\\${command}{${body}}`:body}}`;}
  if(selector===14){
    if([5,9,13,21,25,29,37,41,45,6,10,14,22,26,30,38,42,46].includes(variation)){
      const {slots,decor}=slotsFor(n,2,{chars:2}),expected=(variation&3)===2?[0x21c0,0x21bd]:[0x2192,0x2190];
      if(decor.some((c,i)=>c.code!==expected[i]||c.typeface!==22))previewError('Unknown double-arrow decoration');
      const above=scriptValue(slots[0]),below=scriptValue(slots[1]);
      if(!(variation&4)&&above||!(variation&8)&&below)previewError('Hidden arrow annotation contains content');
      return ctx.fontToken?`\\elDoubleArrow{${variation}}{${above}}{${below}}`:preservedMacro('mtdoublearrow',variation,above,below);
    }
    if(![0x14,0x18,0x1c,0x24,0x28,0x2c,0x34,0x38,0x3c].includes(variation))previewError('Double/asymmetric arrows require exact native rendering');
    const {slots,decor}=slotsFor(n,2,{chars:1}),direction=variation&0x30,command=direction===0x10?'xleftarrow':direction===0x30?'xleftrightarrow':'xrightarrow';
    if(decor[0].code!==({0x10:0x2190,0x20:0x2192,0x30:0x2194}[direction]))previewError('Unknown arrow decoration');
    const above=scriptValue(slots[0]),below=scriptValue(slots[1]);
    if(!(variation&4)&&above||!(variation&8)&&below)previewError('Hidden arrow annotation contains content');
    return `\\${command}${variation&8?`[${below}]`:''}{${above}}`;
  }
  if(selector>=15&&selector<=20){
    if(variation&~0x17f||selector!==15&&variation&0x100)previewError('Unknown expanded/custom integral variation');
    const kids=contentChildren(n),slots=kids.filter(c=>c.type===1),decor=kids.filter(c=>c.type===2);if(slots.length!==3||kids.some(c=>![1,2].includes(c.type)))previewError('Invalid large-operator slots');
    let command;if(selector===15){command={1:'int',2:'iint',3:'iiint',5:'oint',6:'oiint',7:'oiiint',9:'varointclockwise',13:'ointctrclockwise'}[variation&15];if(!command)previewError('Unsupported integral variation');}
    else {if(variation&15)previewError('Unknown big-operator variation');command={16:'sum',17:'prod',18:'coprod',19:'bigcup',20:'bigcap'}[selector];}
    const op=bigOperators[command],legacy=decor.length===1&&decor[0].code===op.value.charCodeAt(0)&&!decor[0].children?.length;
    const low=variation&15,expected=selector===15?integralGlyphs(variation):[{code:op.value.charCodeAt(0),typeface:selector>=18?11:6}];
    const original=decor.length===expected.length&&decor.every((c,i)=>c.code===expected[i].code&&c.typeface===expected[i].typeface&&!c.children?.length);
    // A 7.8 resave can replace the old single U+222C by the MT Extra
    // replacement character. Only the intact tmINTEG variation identifies it.
    const lostDouble=selector===15&&low===2&&!(variation&0x100)&&decor.length===1&&decor[0].options===4&&
      decor[0].typeface===11&&decor[0].code===0xfffd&&decor[0].fontPosition===0x6e&&characterEncoding(decor[0],ctx)==='MTExtra';
    if(!legacy&&!original&&!lostDouble)previewError('Custom large-operator glyph is unsupported');
    if(!lostDouble&&!ctx.fontToken&&!ctx.copying&&(ctx.operatorGlyphs.get(operatorKey(selector,low))===null||!original&&!standardOperatorFace(decor[0],op,ctx)||decor.some(c=>c.options&2||!standardOperatorPosition(c,ctx)))){
      layoutError('A native large-operator glyph override cannot be faithfully represented',2);
    }
    const body=value(slots[0]),lower=scriptValue(slots[1]),upper=scriptValue(slots[2]);
    if(!(variation&0x10)&&lower||!(variation&0x20)&&upper)previewError('Hidden operator limits contain unrepresented content');
    const sum=!!(variation&0x40),defaultSum=!!op.sum;
    // In fractions and scripts the editor defaults movable limits to side scripts.
    // MathType records their placement explicitly regardless of math style.
    const forceStacked=ctx.nonDisplayMath&&sum&&!!(variation&0x30);
    const placement=sum===defaultSum&&!forceStacked?'':sum?'\\limits':'\\nolimits';
    const useStrokes=selector===15&&(low===2||low===3)&&(legacy||lostDouble)&&ctx.compoundIntegral?.(decor[0],lostDouble);
    if(ctx.fontToken&&(variation&0x100||original&&!legacy||useStrokes))return `\\elStretchIntegral{${variation}}{${body}}{${lower}}{${upper}}`;
    if(variation&0x100)return preservedMacro(integralMacroName(variation),n.templateOptions,body,lower,upper);
    // Original multi-glyph MathType integrals are already handled by
    // \elStretchIntegral above when rendering with font tokens. Legacy
    // single-char double/triple integrals (\iint/\iiint) carry their own
    // Unicode codepoint and can use the bundled STIX upright integral glyphs.
    const compound=lostDouble||selector===15&&(!ctx.fontToken&&['iint','iiint'].includes(command)||original&&!legacy);
    const operator=ctx.fontToken&&!compound?`\\mathop{${renderChar(decor[0],ctx)}}${sum?'\\limits':'\\nolimits'}`:`\\${command}${placement}`;
    return `${operator}${variation&0x10?`_{${lower}}`:''}${variation&0x20?`^{${upper}}`:''}{${body}}`;
  }
  if(selector===23){
    if(variation&~0x30)previewError('Unknown limit variation');const {slots}=slotsFor(n,3);
    const base=value(slots[0]),lower=scriptValue(slots[1]),upper=scriptValue(slots[2]);
    if(!(variation&0x10)&&lower||!(variation&0x20)&&upper)previewError('Hidden named limits contain content');
    const scripts=`${variation&0x10?`_{${lower}}`:''}${variation&0x20?`^{${upper}}`:''}`;
    if(ctx.fontToken)return variation?`\\mathop{${base}}\\limits${scripts}`:base;
    const name=/^\\(lim|limsup|liminf|sup|inf|max|min)(?:\\nolimits)? $/.exec(base)?.[1];
    if(name){
      // In MathLive \limsup and \liminf are macros whose serialization
      // drops attached limits. A starred named operator retains those slots.
      const operator=name==='limsup'||name==='liminf'?`\\operatorname*{${name}}`:`\\${name}`;
      return `${operator}${variation||name==='min'||name==='max'?'\\limits':''} ${scripts}`;
    }
    if(/^\\operatorname\{[A-Za-z ]+\}$/.test(base))return `${base.replace('\\operatorname','\\operatorname*')}${variation?'\\limits':''}${scripts}`;
    if(variation===0x10)return `\\underset{${lower}}{${base}}`;
    if(variation===0x20)return `\\overset{${upper}}{${base}}`;
    return `\\mathop{${base}}\\limits${scripts}`;
  }
  if(selector===21||selector===22){
    const allowed=selector===21?[0x10,0x20,0x30]:[0x50,0x60,0x70];if(!allowed.includes(variation))previewError('Unknown custom large-operator variation');const {slots}=slotsFor(n,4);
    const body=value(slots[0]),sub=scriptValue(slots[1]),sup=scriptValue(slots[2]),operator=value(slots[3]);
    if(!(variation&16)&&sub||!(variation&32)&&sup)previewError('Hidden custom-operator limit contains data');
    return ctx.fontToken?`\\mathop{${operator}}${selector===22?'\\limits':'\\nolimits'}${variation&16?`_{${sub}}`:''}${variation&32?`^{${sup}}`:''}{${body}}`:preservedMacro('mtbigop',selector,variation,operator,body,sub,sup);
  }
  if(selector===24||selector===25){
    if(variation&~1)previewError('Unknown horizontal fence variation');
    const {slots,decor}=slotsFor(n,2,{chars:1});
    const code=selector===24?(variation?0xfe37:0xfe38):(variation?0xec0d:0xec0c);
    if(!matchesExpandingGlyphs(decor,[code]))previewError('Custom horizontal fence decoration is unsupported');
    const command=(variation?'over':'under')+(selector===24?'brace':'bracket');
    const annotation=scriptValue(slots[1]);
    return `\\${command}{${value(slots[0])}}${annotation?`${variation?'^':'_'}{${annotation}}`:''}`;
  }
  if(selector===26){
    if(variation&~1)previewError('Unknown long-division variation');
    const {slots}=slotsFor(n,2),body=`\\enclose{longdiv}{${value(slots[0])}}`,quotient=scriptValue(slots[1]);
    if(!variation&&quotient)previewError('Hidden long-division quotient contains content');
    return variation?`\\overset{${quotient}}{${body}}`:body;
  }
  if([27,28,29].includes(selector)){
    if(variation&~1)previewError('Unknown script variation');const {slots}=slotsFor(n,2);
    if(selector===28&&value(slots[0])||selector===27&&value(slots[1]))previewError('Hidden script slot contains content');
    return (variation?'{}':'')+(selector!==28?`_{${scriptValue(slots[0])}}`:'')+(selector!==27?`^{${scriptValue(slots[1])}}`:'');
  }
  if(selector===31){
    if(![1,2,3,5,6,7,10,14].includes(variation))previewError('Unknown vector variation');const {slots,decor}=slotsFor(n,1,{chars:1});
    const marks={1:0x20d6,2:0x20d7,3:0x20e1,5:0x20d6,6:0x20d7,7:0x20e1,10:0x20d1,14:0xeb19};
    if(!matchesExpandingGlyphs(decor,[marks[variation]]))previewError('Custom vector decoration is unsupported');
    const command=(variation&4?'under':'over')+(variation&8?'rightharpoon':(variation&3)===1?'leftarrow':(variation&3)===3?'leftrightarrow':'rightarrow');
    return `\\${command}{${value(slots[0])}}`;
  }
  if(selector===30){
    if(![1,2,3].includes(variation))previewError('Unknown Dirac-bracket variation');
    const {slots,decor}=slotsFor(n,2,{chars:variation===3?3:2});
    const codes=[...(variation&1?[0x2329]:[]),0xec07,...(variation&2?[0x232a]:[])];
    if(!matchesExpandingGlyphs(decor,codes))previewError('Custom Dirac-bracket decoration is unsupported');
    const left=value(slots[0]),right=value(slots[1]);
    if(!(variation&1)&&left||!(variation&2)&&right)previewError('Hidden Dirac-bracket slot contains content');
    return variation===1?`\\bra{${left}}`:variation===2?`\\ket{${right}}`:`\\braket{${left}|${right}}`;
  }
  if(selector===32||selector===33){if(variation)previewError('Unknown wide-accent variation');const {slots,decor}=slotsFor(n,1,{chars:1});if(decor[0].code!==(selector===33?0x302:0x303))previewError('Unknown accent decoration');return `\\${selector===33?'widehat':'widetilde'}{${value(slots[0])}}`;}
  if(selector===34){
    if(variation)previewError('Unknown arc variation');
    const {slots,decor}=slotsFor(n,1,{chars:1});
    if(!matchesExpandingGlyphs(decor,[0x2322]))previewError('Custom arc decoration is unsupported');
    return `\\overparen{${value(slots[0])}}`;
  }
  if(selector===35){if(variation)previewError('Unknown joint-status variation');const {slots,decor}=slotsFor(n,1,{chars:1});if(decor[0].code!==0xee0d||decor[0].typeface!==22)previewError('Unknown joint-status decoration');return preservedMacro(ctx.fontToken?'elJstat':'mtjstat',value(slots[0]));}
  if(selector===36){if(![1,2,4,6].includes(variation))previewError('Unknown strike variation');const {slots}=slotsFor(n,1);return variation===1&&ctx.fontToken?`\\enclose{horizontalstrike}{${value(slots[0])}}`:`\\${{1:'sout',2:'cancel',4:'bcancel',6:'xcancel'}[variation]}{${value(slots[0])}}`;}
  if(selector===37){if(!variation||variation>31||(variation&1)&&variation!==31)previewError('Unknown box variation');const {slots}=slotsFor(n,1),notation=variation===0x1e?'box':variation===0x1f?'roundedbox':[[2,'left'],[4,'right'],[8,'top'],[16,'bottom']].filter(([bit])=>variation&bit).map(([,name])=>name).join(' ');return variation===0x1e?`\\boxed{${value(slots[0])}}`:`\\enclose{${notation}}{${value(slots[0])}}`;}
  previewError(`Preview of template ${selector}/${variation} is not supported`);
}
function rulerParts(latex,ctx){return latex.split(ctx.fontToken?'\\elTab{}':'\\eltab ');}
function nativeRowGap(value){
  if(!value)return '';
  const points=Math.abs(value)/32,decimal=points.toFixed(5).replace(/0+$/,'').replace(/\.$/,'');
  return `[${value<0?'-':''}${decimal}bp]`;
}
function nativeRowBreak(lineRecords,index){return `\\\\${nativeRowGap(lineRecords[index+1]?.lineSpacing??0)}`;}
function renderCasePile(slotNodes,ctx){
  const content=slotNodes.filter(n=>!isSizeRecord(n.type)&&!isDefinition(n.type)&&n.type!==7);
  const pile=content.length===1&&content[0].type===4?content[0]:null;
  if(!pile||pile.halign!==2||pile.valign!==1)return null;
  // Accept the old automatic 2-em stop as well as default stops. Do not
  // silently discard an unrelated, explicitly authored ruler on editing.
  if(pile.ruler){
    const expected=Math.min(32767,Math.max(1,Math.round((ctx.fullPointSize??12)*2*32))),[tab]=pile.ruler.tabs;
    if(pile.ruler.tabs.length!==1||tab.position!==expected||tab.type!==0)return null;
  }
  const lines=pile.children.filter(child=>child.type===1);
  if(lines[0]?.lineSpacing||!lines.slice(1).some(line=>line.lineSpacing))return null;
  const rows=[];for(const line of lines){const local={...ctx,currentRuler:line.ruler||pile.ruler},latex=renderNodes(line.children,local),parts=rulerParts(latex,ctx);if(parts.length!==2)return null;rows.push(parts.join('&'));}
  return `\\begin{cases}${rows.map((row,index)=>row+(index<rows.length-1?nativeRowBreak(lines,index):'')).join('')}\\end{cases}`;
}
function rulerLatex(latex,ctx){
  const parts=rulerParts(latex,ctx);if(parts.length===1)return latex;
  if(!ctx.fontToken)return latex;
  const tabs=ctx.currentRuler?.tabs??[];return `\\elruler{${tabs.map(t=>t.position).join(',')}}{${tabs.map(t=>t.type).join(',')}}{${parts.length}}${parts.map(part=>`{${part}}`).join('')}`;
}
function renderLine(n,ctx,top=false){
  const local={...ctx,currentRuler:n.ruler??ctx.currentRuler};
  const latex=renderNodes(n.children,local,{top});
  return nudged(n,ctx.line?ctx.line(n,latex,local):rulerLatex(latex,local),ctx);
}
function trailingFunctionPrimes(node,ctx){
  if(!node.children?.length)return null;
  const primes=[];
  for(const e of node.children){
    if(isDefinition(e.type)||isSizeRecord(e.type)||e.type===7)continue;
    if(e.type!==6||!primeCounts[e.embellishment])return null;
    if(!ctx.fontToken&&!ctx.copying&&ctx.recordColors.get(e.start)!==ctx.charColors.get(node.start))return null;
    primes.push(e);
  }
  return primes.length?primes:null;
}
function markedFunction(node){
  return node?.styleRole==='function'||node?.styleRole==='operator';
}
function styledStringAt(nodes,i,ctx){
  const first=nodes[i],color=ctx.charColors.get(first.start),fn=markedFunction(first);
  let end=i+1;
  while(end<nodes.length&&!nodes[end-1].children?.length){
    const next=nodes[end];
    if(next.type!==2||next.styleRole!==first.styleRole||next.typeface!==first.typeface||
       next.options&2||ctx.charColors.get(next.start)!==color)break;
    end++;
  }
  const run=nodes.slice(i,end),last=run.at(-1);
  const primes=fn&&trailingFunctionPrimes(last,ctx);
  if(last.children?.length&&!primes)previewError('Unsupported styled text embellishment');
  if(ctx.fontToken)return {end,body:'\\mathop{'+run.map(c=>renderChar(c,ctx)).join('')+'}\\nolimits'};
  const value=run.map(c=>String.fromCharCode(c.code)).join('');
  if(!fn)return {end,body:preservedMacro('text',[...value].map(escapedText).join(''))};
  if(!/^[A-Za-z ]+$/.test(value))previewError('Invalid styled function');
  const known=first.styleRole==='function'&&(functions.has(value)||value==='max'||value==='min');
  let body=ctx.styledFunction?ctx.styledFunction(value):known?'\\'+value:preservedMacro('operatorname',value);
  if(primes)for(const e of primes)body=preservedMacro(embellishmentMacro(e.embellishment),body);
  return {end,body,word:known&&!primes&&!ctx.styledFunction};
}
function renderNodes(nodes,ctx,{top=false}={}){
  // Our encoder brackets explicit \displaystyle with native Full-size records.
  // Decode only a paired scope, so ordinary MathType size changes stay native
  // metadata and do not leak into user-authored LaTeX.
  if(!ctx.fontToken&&nodes.length>=3&&nodes[0].type===10&&isSizeRecord(nodes.at(-1).type)){
    const body=renderNodes(nodes.slice(1,-1),ctx);return `{\\displaystyle ${body}}`;
  }
  // A local text face can represent literal Unicode spacing inside \text.
  // The corresponding positive style records can be TeX math spacing.
  const textCharacter=c=>c?.type===2&&c.code!==undefined&&c.code!==0xf700&&!(c.options&0xc1)&&
    (c.typeface<0||c.code===0x20||!reverseSpaces[String.fromCharCode(c.code)])&&characterStyle(c,ctx)==='text';
  const eastAsianTypeface=c=>eastAsianTextFont(String.fromCharCode(c.code))?c.typeface:null;
  const localCommand=c=>{
    if(c?.type!==2||c.children&&!markedFunction(c)||c.options&0xc0||c.code===undefined||c.code===0xf700||
       !(c.explicitSelection||c.typeface===9||c.typeface===10||c.typeface<0))return;
    const style=characterStyle(c,ctx);
    if(isSelectionCommand(style))return style;
  };
  const out=[];let lastScriptCombined=false,lastVisible;
  for(let i=0;i<nodes.length;i++){
    const n=nodes[i],previous=lastVisible;
    if(n.type>=1&&n.type<=5)lastVisible=n;
    // Preserve a contiguous CMYK run as one native COLOR/reset pair.
    // A switch that spans slots is still resolved per glyph below.
    if(!ctx.fontToken&&n.type===15&&Array.isArray(ctx.colors[n.color])){
      let end=i+1,first,last;
      while(end<nodes.length&&nodes[end].type!==15){
        const item=nodes[end++];
        if(item.type>=1&&item.type<=5){first??=item;last=item;}
      }
      if(first&&!(first.type===3&&[27,28,29].includes(first.selector))&&ctx.colors[nodes[end]?.color]===ctx.inheritedColor){
        const color=ctx.colors[n.color],body=renderNodes(nodes.slice(i+1,end),{...ctx,inheritedColor:color});
        out.push(editableColor(body,color,ctx));lastVisible=last;lastScriptCombined=false;i=end;
        continue;
      }
    }
    if(n.type===1)out.push(renderLine(n,ctx,top));
    else if(n.type===2){
      const command=!ctx.fontToken&&localCommand(n);
      if(ctx.fontToken&&markedFunction(n)){
        const run=styledStringAt(nodes,i,ctx);
        out.push(run.body);i=run.end-1;
      }else if(!ctx.fontToken&&n.styleRole==='familyText'){
        const run=styledStringAt(nodes,i,ctx),style=characterStyle(n,ctx);
        let text=run.body;
        for(const cmd of (Array.isArray(style)?[...style].reverse():[style]))text=preservedMacro(cmd,text);
        out.push(editableColor(text,ctx.charColors.get(n.start),ctx));i=run.end-1;
      }else if(command){
        const color=ctx.charColors.get(n.start);
        let body='',word=false;
        do{
          const piece=nodes[i].styleRole?styledStringAt(nodes,i,ctx):{body:glyphLatex(nodes[i],true),end:i+1};
          if(word&&/^[A-Za-z]/.test(piece.body))body+=' ';
          body+=piece.body;word=piece.word;i=piece.end;
        }while(localCommand(nodes[i])===command&&ctx.charColors.get(nodes[i].start)===color);
        i--;
        out.push(editableColor(preservedMacro(command,body),color,ctx));
      }else if(!ctx.fontToken&&n.options===0x80){
        let literal=escapedText(String.fromCharCode(n.code));
        while(nodes[i+1]?.type===2&&nodes[i+1].options===0x80)literal+=escapedText(String.fromCharCode(nodes[++i].code));
        out.push(editableColor('\\text{'+literal+'}',ctx.charColors.get(n.start),ctx));
      }else if(!ctx.fontToken&&textCharacter(n)){
        const color=ctx.charColors.get(n.start);
        let typeface=eastAsianTypeface(n),end=i+1;
        while(textCharacter(nodes[end])&&ctx.charColors.get(nodes[end].start)===color){
          const nextTypeface=eastAsianTypeface(nodes[end]);
          // Adjacent local CJK runs can carry different scripts across Han.
          // Preserve that boundary while allowing intervening Latin or space.
          if(typeface!==null&&nextTypeface!==null&&nextTypeface!==typeface)break;
          typeface??=nextTypeface;
          end++;
        }
        const run=nodes.slice(i,end);
        if(typeface!==null||run.some(c=>c.code===0x20)){
          const text=run.map(c=>escapedText(String.fromCharCode(c.code))).join('');
          out.push(editableColor(`\\text{${text}}`,color,ctx));
        }else{
          for(const c of run)out.push(renderChar(c,ctx));
        }
        i=end-1;
      }else if(n.typeface===2&&!n.explicitSelection&&/[A-Za-z]/.test(String.fromCharCode(n.code))&&(!(n.children?.length)||trailingFunctionPrimes(n,ctx))&&ctx.fontToken){
        const group=[n];let j=i+1;
        if(!n.children?.length){
          for(;j<nodes.length;j++){
            const c=nodes[j];
            if(c.type!==2||c.typeface!==2||c.explicitSelection||c.options&2||!/[A-Za-z]/.test(String.fromCharCode(c.code)))break;
            if(!c.children?.length){group.push(c);continue;}
            if(trailingFunctionPrimes(c,ctx)){group.push(c);j++;}
            break;
          }
        }
        out.push(`\\mathop{${group.map(c=>renderChar(c,ctx)).join('')}}\\nolimits`);i=j-1;
      }else if(n.typeface===2&&(!(n.children?.length)||trailingFunctionPrimes(n,ctx)&&/[A-Za-z]/.test(String.fromCharCode(n.code)))&&!ctx.fontToken){
        if(characterStyle(n,ctx)!=='function'){out.push(renderChar(n,ctx));continue;}
        let name=String.fromCharCode(n.code),j=i+1,primes=n.children?.length?trailingFunctionPrimes(n,ctx):null;
        if(!primes){
          for(;j<nodes.length;j++){
            const c=nodes[j];
            if(c.type!==2||c.typeface!==2||c.options&0xc2||!/[A-Za-z]/.test(String.fromCharCode(c.code))||characterStyle(c,ctx)!=='function'||ctx.charColors.get(c.start)!==ctx.charColors.get(n.start))break;
            if(!c.children?.length){name+=String.fromCharCode(c.code);continue;}
            const tailPrimes=trailingFunctionPrimes(c,ctx);
            if(tailPrimes){name+=String.fromCharCode(c.code);primes=tailPrimes;j++;}
            break;
          }
        }
        characterStyle(n,ctx);
        if(/^[A-Za-z]+$/.test(name)){
          let expression=['min','max','lim','limsup','liminf','sup','inf'].includes(name)?`\\${name}\\nolimits `:functions.has(name)?`\\${name} `:`\\operatorname{${name}}`;
          if(primes)for(const e of primes)expression=preservedMacro(embellishmentMacro(e.embellishment),expression);
          const color=ctx.charColors?.get(n.start);
          out.push(editableColor(expression,color,ctx));i=j-1;
        }else out.push(renderChar(n,ctx));
      }else out.push(renderChar(n,ctx,previous));
    }
    else if(n.type===3){
      const isScript=[27,28,29].includes(n.selector),script=isScript&&!n.variation;
      const local=script?ctx:structureColorContext(n,ctx),latex=renderTemplate(n,local);
      // A shifted script still attaches to the preceding atom. Its offset
      // belongs to the individual slots, never around the postfix syntax.
      const template=ctx.template?ctx.template(n,latex,local):script?latex:editableColor(latex,local.inheritedColor,ctx);
      const rendered=isScript?template:nudged(n,template,ctx);
      const previousScript=previous?.type===3&&[27,28,29].includes(previous.selector)&&!previous.variation;
      if(script&&!previous)out.push('{}');
      if(script&&previousScript){let base=out.pop()??'';if(!lastScriptCombined)base=(out.pop()??'{}')+base;out.push(`{${base}}${rendered}`);lastScriptCombined=true;}
      else if(script&&!ctx.fontToken&&previous?.type===3&&previous.selector>=15&&previous.selector<=20){out.push(`{${out.pop()}}${rendered}`);}
      else {out.push(rendered);lastScriptCombined=false;}
    }
    else if(n.type===5){
      const hjust=n.hjust&0x7f,vjust=n.vjust&0x7f;
      if(!n.rows||!n.cols||n.rows>31||n.cols>31||!([0,1,2].includes(hjust))||vjust>2||![0,1,2,3,4].includes(n.valign))previewError('Custom matrix alignment is unsupported',{recordType:5});
      const cells=n.children.filter(c=>c.type===1);if(cells.length!==n.rows*n.cols||n.children.some(c=>c.type!==1&&c.type!==7&&!isSizeRecord(c.type)&&!isDefinition(c.type)))previewError('Matrix cell count/structure is invalid',{recordType:5});
      const unpack=(bytes,count)=>Array.from({length:count+1},(_,i)=>(bytes[i>>2]>>((i&3)*2))&3),rowRules=unpack(n.rowPartitions,n.rows),colRules=unpack(n.colPartitions,n.cols);
      const custom=[...rowRules,...colRules].some(x=>x>1);
      const local=structureColorContext(n,ctx),cellContext=ctx.fontToken?local:{...local,nonDisplayMath:true};
      // The editor gets ordinary solid rules plus the lossless native values.
      // The renderer draws custom rules itself, including all four borders.
      const drawRules=custom&&ctx.matrix;
      const rowRule=i=>!drawRules&&rowRules[i]?'\\hline ':'',colRule=i=>!drawRules&&colRules[i]?'|':'';
      const rows=[];
      for(let r=0;r<n.rows;r++)rows.push(rowRule(r)+cells.slice(r*n.cols,(r+1)*n.cols).map(c=>renderLine(c,cellContext)).join('&'));
      const env=hjust===1&&!rowRules.some(Boolean)&&!colRules.some(Boolean)?'matrix':'array',align=['l','c','r'][hjust];
      const columns=env==='matrix'?'':'{'+Array.from({length:n.cols},(_,c)=>colRule(c)+align).join('')+colRule(n.cols)+'}';
      const latex='\\begin{'+env+'}'+columns+rows.join('\\\\')+(rowRule(n.rows)?'\\\\\\hline ':'')+'\\end{'+env+'}';
      if(ctx.matrix){
        let rendered=ctx.matrix(n,latex,local);
        if(custom||vjust!==1)rendered=preservedMacro('elMatrixRules',vjust,rowRules.join(''),colRules.join(''),rendered);
        out.push(nudged(n,rendered,ctx));
      }else{
        const body=custom?preservedMacro('mtpartition',rowRules.join(''),colRules.join(''),latex):latex;
        const rendered=custom||n.hjust&0x80||n.vjust!==1||n.valign!==1?preservedMacro('mtmatrix',n.hjust,n.vjust,n.valign,body):body;
        out.push(editableColor(rendered,local.inheritedColor,ctx));
      }
    }
    else if(n.type===4){
      if(![1,2,3,4].includes(n.halign)||![0,1,2,3,4].includes(n.valign)||n.children.some(c=>c.type!==1&&c.type!==7&&!isSizeRecord(c.type)&&!isDefinition(c.type)))previewError('Custom equation pile is unsupported',{recordType:4});
      const local={...structureColorContext(n,ctx),currentRuler:n.ruler||ctx.currentRuler};
      const lineRecords=n.children.filter(c=>c.type===1);
      const editing=!ctx.fontToken&&!ctx.copying&&!ctx.preserving;
      if(editing&&n.ruler?.tabs.length)layoutError('A local pile ruler cannot be faithfully represented',7);
      if(editing&&lineRecords[0]?.lineSpacing)layoutError('Spacing before the first pile row cannot be faithfully represented',1);
      if(!lineRecords.length)continue;
      let hasAlignment=false;const rows=lineRecords.map(c=>{
        if(n.halign!==4){const latex=renderLine(c,local);if(ctx.fontToken)return latex;const parts=rulerParts(latex,local);if(editing&&parts.length>1)layoutError('Tab alignment in a local pile cannot be faithfully represented',7);hasAlignment||=parts.length>1;return parts.join('&');}
        const at=c.children.findIndex(isPileRelation);
        if(at<0)previewError('Relationally aligned pile has no supported relation');
        return nudged(c,renderNodes(c.children.slice(0,at),local),ctx)+'&'+nudged(c,renderNodes(c.children.slice(at),local),ctx);
      });
      // A standalone left pile can use ordinary aligned syntax on the
      // canvas and clipboard. Nested piles keep their original metadata.
      const leftAligned=top&&!ctx.fontToken&&!hasAlignment&&n.halign===1&&n.valign===1&&
        lineRecords.some(c=>!isPileRelation(c.children[0]??{}));
      if(leftAligned){
        const content=rows.map((row,i)=>(i?nativeRowBreak(lineRecords,i-1):'')+'&'+row).join('');
        out.push(editableColor(`\\begin{aligned}${content}\\end{aligned}`,local.inheritedColor,ctx));
        continue;
      }
      const env=n.halign===4||hasAlignment?'aligned':'gathered';
      // The renderer consumes exact native units. MathLive and clipboard
      // readers get ordinary row breaks with lossless bp dimensions.
      const gaps=lineRecords.slice(1).map(line=>line.lineSpacing??0);
      const content=ctx.fontToken?rows.join('\\\\'):rows.map((row,i)=>i?nativeRowBreak(lineRecords,i-1)+row:row).join('');
      const body=`\\begin{${env}}${content}\\end{${env}}`;
      const latex=ctx.fontToken&&gaps.some(Boolean)?`\\elrows{${gaps.join(',')}}{${body}}`:body;
      const rendered=n.halign===1||n.halign===3||n.valign!==1?`\\mtpile{${n.halign}}{${n.valign}}{${latex}}`:latex;
      out.push(ctx.pile?nudged(n,ctx.pile(n,latex,local),ctx):editableColor(rendered,local.inheritedColor,ctx));
    }
    else if(isSizeRecord(n.type)||isDefinition(n.type)||n.type===7){}
    else previewError(`Preview of record ${n.type} is not supported`,{recordType:n.type});
  }
  return out.join('');
}
function sizeEffects(nodes){
  let logical=0,recordType=10,hasLocalSizes=false;
  // SIZE changes are stream state, including across slot boundaries. Compare
  // the state at each visible item within its own slot.
  function walk(records,owner){
    const items=[],decorations=[],template=owner?.type===3,table=owner?.type===4||owner?.type===5;
    for(const n of records){
      if(isSizeRecord(n.type)){
        logical=n.type===9?n.logicalSize:n.type-10;
        recordType=n.type;
        hasLocalSizes||=!!owner||n.type!==10;
        continue;
      }
      const size={logical,recordType};
      const children=n.children?walk(n.children,n):[];
      if(template&&[1,4,5].includes(n.type)||table&&n.type===1){
        // A template can hold a pile or matrix directly or in one LINE.
        items.push({type:1,children:n.type===1?children:[{type:n.type,...size,children}]});
      }else if(n.type===1){
        items.push(...children);
      }else if(n.type===2&&template){
        // An ordinary compound integral can use one glyph or several pieces.
        // Separate sizes on those pieces remain significant.
        const ordinaryIntegral=owner.selector===15&&!(owner.variation&0x100);
        if(!ordinaryIntegral||decorations.at(-1)?.logical!==size.logical)decorations.push({type:2,...size,children:[]});
      }else if([3,4,5].includes(n.type)||n.type===2&&!(n.typeface===23&&n.code===9&&n.fontPosition===9)){
        items.push({type:n.type,...size,children});
      }
    }
    if(template&&owner.selector===10&&owner.variation===0&&items.length===1)items.push({type:1,children:[]});
    return decorations.length?items.concat(decorations):items;
  }
  const items=walk(nodes);
  return {items,hasLocalSizes};
}
function firstSizeChange(before,after){
  for(let i=0;i<before.length;i++){
    const item=before[i],other=after[i];
    if(item.type!==other?.type||item.logical!==other.logical)return item.recordType??9;
    const changed=firstSizeChange(item.children,other.children);
    if(changed!==undefined)return changed;
  }
  if(before.length!==after.length)return 9;
}
function validateStructuralSizes(parsed,nodes,latex){
  const before=sizeEffects(nodes);
  if(!before.hasLocalSizes||!before.items.length)return;
  let after;
  try{
    const ctx=sourceContext(parsed,sourceStixBindings(parsed),sourceOperatorBindings(parsed,true)),body=slot(parseLatex(latex),ctx);
    after=sizeEffects(new MtefReader(cat(body,[0])).list()).items;
  }catch{
    layoutError('Local logical sizes cannot be faithfully represented',9);
  }
  const changed=firstSizeChange(before.items,after);
  if(changed!==undefined)layoutError('Local logical sizes cannot be faithfully represented',changed);
}
export function nativeLatex(parsed){
  const nodes=displayRecords(parsed,'edit'),latex=renderNodes(nodes,decoderContext(parsed),{top:true});
  validateStructuralSizes(parsed,nodes,latex);
  return latex;
}
/** For byte-preserving changes only. The display text need not encode native
 * offsets, local sizes or alignment. Continue to validate extensions, hidden
 * slots, glyph bindings and ink. Rebuilding always requires nativeLatex. */
export function nativePreservingLatex(parsed){
  try{return nativeLatex(parsed);}
  catch(error){
    if(error.code!=='native-layout')throw error;
    const nodes=displayRecords(parsed,'render');
    return renderNodes(nodes,{...decoderContext(parsed),preserving:true},{top:true});
  }
}
/** Recognized editor text for a protected formula. Public clipboard text
 * passes through publicEquationLatex at the export boundary. */
export function nativePreviewLatex(parsed,{styledFunction}={}){return renderNodes(displayRecords(parsed,'copy'),{...decoderContext(parsed),copying:true,styledFunction},{top:true});}
export function oleLatex(ole){return nativeLatex(inspectOle(ole).parsed);}
/** Render-only glyph callback, separate from editable LaTeX. Font and size
 * metadata is consumed by the native-font renderer rather than discarded. */
export function oleRenderLatex(ole,fontToken,options={}){
  return nativeRenderLatex(inspectOle(ole).parsed,fontToken,options);
}
export function nativeRenderLatex(parsed,fontToken,options={}){
  const nodes=displayRecords(parsed,'render',options),ctx={...decoderContext(parsed),...options,fontToken};
  return renderNodes(nodes,ctx,{top:true});
}

export function editCharacters(ole,replacements){
  const {native,parsed}=inspectOle(ole),ctx=decodedFonts(parsed),allowed=new Map();
  for(const n of characterRecords(parsed.records))allowed.set(n.codeOffset,n);
  const edited=Buffer.from(native);let changed=false;
  for(const [offsetText,value]of Object.entries(replacements)){
    const offset=Number(offsetText),old=allowed.get(offset);
    if(!old||typeof value!=='string'||[...value].length!==1||value.codePointAt(0)>65535)throw Error('Invalid character replacement');
    if(value.charCodeAt(0)===old.code)continue;
    if(old.options&0xc0)previewError('Unparsed/bad input character styling is unsupported',{recordType:2});
    if(!changed)nativePreservingLatex(parsed);
    const category=characterCategory(value);
    if(!category||category!==characterCategory(String.fromCharCode(old.code)))throw Error('Preserve font styles: replace a digit with a digit, a Latin letter with a Latin letter, or a Greek letter with a Greek letter');
    if(category==='greek'&&(!supportedGreekCode(old.code,characterEncoding(old,ctx))||!supportedGreekCode(value.charCodeAt(0),characterEncoding(old,ctx))))throw Error('Greek editing requires a verified native font encoding');
    const position=old.fontPosition===undefined?undefined:characterPosition(old,value.charCodeAt(0),ctx);
    edited.writeUInt16LE(value.charCodeAt(0),28+offset);
    if(old.fontPositionOffset!==undefined){if(old.fontPositionSize===1)edited.writeUInt8(position,28+old.fontPositionOffset);else edited.writeUInt16LE(position,28+old.fontPositionOffset);}changed=true;
  }
  if(!changed)return Buffer.from(ole);
  const result=wrapNative(edited,ole);inspectOle(result);return result;
}
