import {editCharacters,inspectOle,nativePreservingLatex,replaceOleLatex,symbolOperatorPosition,wrapNative} from './native.mjs';
import {EQP_SPACING_KEYS,EQP_SIZE_KEYS,eqpDimensionIndex} from './eqp.mjs';
import {defaultTextEncoding,portableTextFonts,validTypographyFontName} from './native-text-fonts.mjs';

const UNIT_NAMES=Object.freeze(['in','cm','pt','pc','%']);
const STYLE_LABELS=['Text','Function','Variable','L.C. Greek','U.C. Greek','Symbol','Vector-Matrix','Number','User 1','User 2','MT Extra','East Asian Text'];
const SPACE_LABELS=['行距','矩阵行距','矩阵列距','上标高度','下标深度','上下标间隔','上限高度','下限深度','上下限行距','分子高度','分母深度','分数线伸出量','分数线粗细','嵌套分数线粗细','斜式分数间隔','围栏伸出量','运算符间距（正常值百分比）','非运算符间距（正常值百分比）','字符宽度调整','最小间隔','根号垂直间隔','根号水平间隔','根号宽度（正常值百分比）','修饰符间隔','撇号高度','方框线粗细','删除线粗细','矩阵分隔线粗细','根号线粗细','水平围栏间隔'];
// The three percent-only fields are explicit in the published MTEF ordering
// and the vendor's Define Spacing help. Other per-field numeric limits were
// not published; no guessed factory min/max is attached to these descriptors.
export const TYPOGRAPHY_SPACES=Object.freeze(EQP_SPACING_KEYS.map((key,id)=>Object.freeze({id,key,label:SPACE_LABELS[id],units:Object.freeze([16,17,22].includes(id)?['%']:[...UNIT_NAMES]),range:null,rendering:'preserved-native-preference; exact layout not implemented'})));
export const TYPOGRAPHY_EXTRA_SIZES=Object.freeze(EQP_SIZE_KEYS.slice(5).map((key,id)=>Object.freeze({id,key,label:['用户字号 1','用户字号 2','缩小/放大增量'][id],units:UNIT_NAMES,range:id<2?'absolute: 2–127 pt; relative: positive':'positive increment; vendor maximum unknown'})));
// Keep the published, portable catalog independent of the current Mac.
export const TYPOGRAPHY_FONTS=Object.freeze(['Times New Roman','Arial','Calibri','Courier New','Cambria','Cambria Math','Symbol','MT Extra',...portableTextFonts]);
const fontKey=name=>name.normalize('NFC').toLowerCase();
const builtins=new Map(TYPOGRAPHY_FONTS.map(name=>[fontKey(name),name]));
// These are byte-encoded fonts even when CoreText lists them beside Unicode
// families. EuclidMath1/2 are ENCODING_DEF names, not predefined indices.
const mathEncodings=new Map([
 ['symbol',3],['euclid symbol',3],['mt extra',4],['euclid extra',4],
 ['euclid math one','EuclidMath1'],['euclid math two','EuclidMath2']
]);
let systemFonts;
export function resetSystemTypographyFonts(){systemFonts=undefined;}
export function setSystemTypographyFonts(names){
 const fonts=new Map();
 for(const name of names)if(validTypographyFontName(name))fonts.set(fontKey(name),name);
 systemFonts=fonts;
}
function checkedFontKey(name){
 if(!validTypographyFontName(name))throw Error('Invalid font name');
 return fontKey(name);
}
function verifiedFont(name,key){
 const canonical=builtins.get(key)??systemFonts?.get(key);
 if(!canonical)throw Error(`Font ${name} has no verified native encoding mapping; source unchanged`);
 return canonical;
}
// Never import MathJax/CoreText for a factory, size-only or portable patch.
// Keep the writer synchronous and independent of renderer startup order.
export async function prepareTypographyFonts(patch){
 if(!patch?.styles||typeof patch.styles!=='object')return;
 for(const edit of Object.values(patch.styles)){
  if(edit?.font===undefined)continue;
  const key=checkedFontKey(edit.font);
  if(builtins.has(key))continue;
  if(!systemFonts){
   const {availableSystemFonts}=await import('./font-renderer.mjs');
   if(availableSystemFonts){
    const names=await availableSystemFonts();
    if(!systemFonts)setSystemTypographyFonts(names);
   }
  }
  verifiedFont(edit.font,key);
 }
}
const MAX_OLE_BYTES=16*1024*1024;
const cat=(...parts)=>Buffer.concat(parts.map(p=>Buffer.isBuffer(p)?p:Buffer.from(p)));
const uint=n=>{if(!Number.isInteger(n)||n<0||n>65535)throw Error('Invalid native font index');if(n<255)return Buffer.from([n]);const b=Buffer.alloc(3);b[0]=255;b.writeUInt16LE(n,1);return b;};
function object(value,label){if(!value||typeof value!=='object'||Array.isArray(value))throw Error(`Invalid ${label}`);return value;}
// MtefReader has already decoded each dimension up to its 0xf terminator.
// Recover the original byte ranges for edits, including the unused nibble.
function dimensions(bytes,start,values){
 let nibbles=0;
 for(const digits of values){
  if(!digits.length)throw Error('Empty typography dimension');
  nibbles+=digits.length+1;
 }
 const end=start+1+Math.ceil(nibbles/2);
 if(end>bytes.length||bytes[start]!==values.length)throw Error('Truncated typography dimension array');
 return {start,end,values,padding:nibbles%2?bytes[end-1]&15:undefined};
}
function valueOf(d){
 const unit=UNIT_NAMES[d[0]];if(!unit)throw Error(`Unknown native dimension unit ${d[0]}`);
 let value='';
 for(let i=1;i<d.length;i++){
  if(d[i]>11)throw Error('Unknown native dimension value');
  value+='0123456789.-'[d[i]];
 }
 if(!/^\-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value))throw Error('Unknown native dimension value');
 return {unit,value};
}
function preservedDimension(d){
 try{return valueOf(d);}catch{return {unit:UNIT_NAMES[d[0]]??null,value:null,unsupported:true,rawNibbles:[...d]};}
}
function encodeDimensions(values,source){
 if(source?.padding)throw Error('Cannot re-encode unknown native dimension padding; source unchanged');
 if(values.length>255)throw Error('Too many typography dimensions');
 const nibble=[];for(const d of values)nibble.push(...d,15);if(nibble.length%2)nibble.push(0);
 return cat([values.length],nibble.reduce((out,n,i)=>{if(!(i%2))out.push(n<<4|nibble[i+1]);return out;},[]));
}
function encodingName(index,encodings){return index===1?'MTCode':index===2?'Unknown':index===3?'Symbol':index===4?'MTExtra':encodings[index-5]?.name;}
function knownEncoding(index,encodings){return ['MTCode','Symbol','MTExtra','WinAllBasicCodePages','WinAllCodePages','WinANSI'].includes(encodingName(index,encodings));}
function state(ole,inspected){
 if(!Buffer.isBuffer(ole)&&!(ole instanceof Uint8Array))throw Error('Typography requires an OLE byte buffer');
 if(ole.length>MAX_OLE_BYTES)throw Error('OLE typography input exceeds 16 MiB');
 const source=inspected??inspectOle(ole),prefs=source.parsed.records.filter(n=>n.type===18);
 if(prefs.length!==1)throw Error('Typography requires exactly one top-level EQN_PREFS record');
 const pref=prefs[0];if(pref.options!==0)throw Error('Unknown EQN_PREFS options; source unchanged');
 const fonts=[],encodings=[],characters=[],explicitStyles=[];
 let localSizeCount=0;
 function index(nodes){
  for(const node of nodes){
   switch(node.type){
    case 2: characters.push(node);break;
    case 8: explicitStyles.push(node);break;
    case 9: localSizeCount++;break;
    case 17: fonts.push(node);break;
    case 18: if(node!==pref)throw Error('Nested equation preference overrides are not supported');break;
    case 19: encodings.push(node);break;
   }
   if(node.children)index(node.children);
  }
 }
 index(source.parsed.records);
 if(pref.styles.length>255)throw Error('Invalid style definition count');
 for(const s of pref.styles){if(s.style&~3)throw Error('Unknown native character style bits');if(s.font>fonts.length)throw Error('Missing native font definition');}
 const raw=source.data.subarray(pref.start,pref.end),sizes=dimensions(raw,2,pref.sizes),spaces=dimensions(raw,sizes.end,pref.spaces);
 if(sizes.values.length<5)throw Error('Equation preferences do not define all five standard sizes');
 // Standard sizes must be understood. Extra/future sizes and spacing retain
 // unknown dimensions as opaque values; only understood source slots may be
 // edited, and untouched raw nibbles are never normalized or repaired.
 const standardSizes=sizes.values.slice(0,5).map(valueOf);
 return {...source,pref,raw,sizes,standardSizes,spaces,fonts,encodings,characters,explicitStyles,localSizeCount};
}

function formattingSummary(s,spaces,extraSizes){
 return {
  warnings:[...(spaces.some(d=>d.unsupported)?['Unknown spacing dimensions are preserved as opaque raw nibbles; they are not interpreted or repaired.']:[]),...(extraSizes.some(d=>d.unsupported)?['Unknown extra size dimensions are preserved as opaque raw nibbles; they are not interpreted or repaired.']:[]),...(s.sizes.padding?['Unknown size-array padding is preserved; that array cannot be edited safely.']:[]),...(s.spaces.padding?['Unknown spacing-array padding is preserved; that array cannot be edited safely.']:[])],
  explicitStyleCount:s.explicitStyles.length,
  localSizeCount:s.localSizeCount
 };
}

/** Native preferences only. Positive typefaces use these style definitions;
 * negative typefaces, local SIZE/NUDGE and formula records remain independent. */
export function readTypography(ole,inspected){
 const s=state(ole,inspected),spaces=s.spaces.values.map(preservedDimension),extraSizes=s.sizes.values.slice(5).map(preservedDimension);
 return {
  styles:STYLE_LABELS.map((label,i)=>{const style=s.pref.styles[i]||{font:0,style:0},font=s.fonts[style.font-1];return {id:i+1,label,font:font?.name||'',style:style.style,fontIndex:style.font,encoding:font?.encoding??null};}),
  sizes:s.standardSizes,spaces,extraSizes,...formattingSummary(s,spaces,extraSizes),
  units:[...UNIT_NAMES],
  sourceApplication:s.parsed.application,
  scope:'equation-preferences; explicit per-character styles and local sizes are preserved'
 };
}
function sizePatch(value,id){
 object(value,'size patch');for(const k of Object.keys(value))if(!['unit','value'].includes(k))throw Error(`Unknown size option ${k}`);
 if(!['pt','%'].includes(value.unit)||id===0&&value.unit!=='pt')throw Error('Sizes support pt/%; Full size must be pt');
 const raw=typeof value.value==='number'?String(value.value):value.value;
 if(typeof raw!=='string'||raw.length>24||!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)||!Number.isFinite(Number(raw)))throw Error('Size value must be a finite positive decimal');
 const number=Number(raw),max=value.unit==='%'?1000:127,min=value.unit==='%'?1:2;
 if(number<min||number>max)throw Error(value.unit==='pt'?'Absolute size must be between 2 and 127 pt':'Relative size must be between 1 and 1000 percent');
 return [UNIT_NAMES.indexOf(value.unit),...[...raw].map(c=>c==='.'?10:Number(c))];
}
function extendedDimensionPatch(value,kind,id){
 object(value,'native dimension patch');for(const key of Object.keys(value))if(!['unit','value'].includes(key))throw Error(`Unknown native dimension option ${key}`);
 if(!UNIT_NAMES.includes(value.unit))throw Error('Unknown native dimension unit');
 const raw=typeof value.value==='number'?String(value.value):value.value;
 if(typeof raw!=='string'||raw.length>24||!/^\-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)||!Number.isFinite(Number(raw)))throw Error('Native dimension must be a finite decimal without units or exponent notation');
 const number=Number(raw);
 if(kind==='space'&&[16,17,22].includes(id)&&value.unit!=='%')throw Error('Normal-spacing factors must use percent');
 if(kind==='extra'){
  if(number<=0)throw Error('User sizes and the Small/Large increment must be positive');
  if(id<2&&value.unit!=='%'){
   const points=number*({in:72,cm:72/2.54,pt:1,pc:12}[value.unit]);
   if(points<2||points>127)throw Error('Absolute user size must be between 2 and 127 pt');
  }
 }
 return [UNIT_NAMES.indexOf(value.unit),...[...raw].map(c=>c==='.'?10:c==='-'?11:Number(c))];
}
function applyDimensions(edits,values,{offset=0,count,kind}){
 object(edits,kind+' dimension patches');let changed=false;const seen=new Set();
 for(const [key,edit]of Object.entries(edits)){
  const id=eqpDimensionIndex(key,kind),index=id+offset;
  if(id<0||id>=count||seen.has(id))throw Error('Invalid native dimension index');
  seen.add(id);
  if(!values[index])throw Error('Source does not define this native dimension; no defaults were inserted');
  const current=preservedDimension(values[index]);if(current.unsupported)throw Error('Cannot edit an opaque native dimension; source unchanged');
  const next=extendedDimensionPatch(edit,kind,id);
  if(typeof edit.value==='number'&&current.unit===edit.unit&&Number(current.value)===edit.value)continue;
  if(!Buffer.from(next).equals(Buffer.from(values[index]))){values[index]=next;changed=true;}
 }
 return changed;
}
function chooseFont(s,name,newFonts,styleId,currentIndex){
 const family=checkedFontKey(name),canonical=verifiedFont(name,family);
 const mathEncoding=mathEncodings.get(family);
 // Segoe UI Symbol also carries local text glyphs with WinAllCodePages.
 // The Symbol preference needs the Unicode operator mapping regardless of
 // which same-name FONT_DEF was encountered first in the equation.
 const system=!builtins.has(family);
 if(system&&styleId===6&&mathEncoding&&mathEncoding!==3)throw Error('This font has no verified Symbol operator mapping');
 const requiredEncoding=mathEncoding??(styleId===6&&(family==='segoe ui symbol'||system)?'WinAllBasicCodePages':
  system?(styleId===12?'WinAllCodePages':defaultTextEncoding(canonical)):null);
 const matches=f=>fontKey(f.name)===family&&(typeof requiredEncoding==='number'
  ?f.encoding===requiredEncoding:!requiredEncoding||encodingName(f.encoding,s.encodings)===requiredEncoding);
 const current=s.fonts[currentIndex-1];
 if(current&&fontKey(current.name)===family&&!matches(current)){
  if(mathEncoding)throw Error('This font uses an incompatible native math encoding');
  if(!knownEncoding(current.encoding,s.encodings))throw Error('This font uses an unknown native encoding');
 }
 const index=current&&matches(current)?currentIndex:s.fonts.findIndex(matches)+1;
 if(index){
  const font=s.fonts[index-1];
  if(!mathEncoding&&!knownEncoding(font.encoding,s.encodings))throw Error('This font uses an unknown native encoding');
  return {index,encoding:font.encoding,name:font.name};
 }
 let encoding;
 if(typeof mathEncoding==='number')encoding=mathEncoding;
 else {
  const encodingLabel=requiredEncoding??defaultTextEncoding(canonical);
  let at=s.encodings.findIndex(e=>e.name===encodingLabel);
  if(at<0&&(requiredEncoding||encodingLabel==='WinAllCodePages')){
   at=s.encodings.length;
   s.encodings.push({name:encodingLabel});
  }
  if(at<0)at=s.encodings.findIndex(e=>e.name==='WinANSI');
  if(at<0)throw Error('A declared Windows basic-codepage encoding is required for this new font');
  encoding=at+5;
 }
 const existing=newFonts.findIndex(f=>f.name===canonical&&f.encoding===encoding);
 if(existing>=0)return {index:s.fonts.length+existing+1,encoding,name:canonical};
 newFonts.push({name:canonical,encoding});return {index:s.fonts.length+newFonts.length,encoding,name:canonical};
}
const unicodeOperatorEncodings=new Set(['MTCode','WinAllBasicCodePages']);
function fontChangeEdits(s,id,before,after,edits){
 if(!before.font||before.font===after.index)return;
 const old=s.fonts[before.font-1],from=encodingName(old.encoding,s.encodings),to=encodingName(after.encoding,s.encodings);
 const toSymbol=to==='Symbol'&&unicodeOperatorEncodings.has(from),fromSymbol=from==='Symbol'&&unicodeOperatorEncodings.has(to);
 for(const c of s.characters.filter(n=>n.typeface===id)){
  if(c.code===undefined)throw Error('Changing this font requires an unknown font-position mapping');
  if(c.code>=0xe000&&c.code<=0xf8ff)throw Error('Changing fonts for private MTCode glyphs requires an explicit mapping');
  const code=id===6&&c.code===0x002a?0x2217:c.code,position=symbolOperatorPosition(code);
  if(position!==undefined&&(toSymbol||fromSymbol)){
   const expectedPosition=fromSymbol?position:c.code,positionFlags=c.options&0x14;
   if(positionFlags===0x14||c.fontPosition!==undefined&&c.fontPosition!==expectedPosition||c.start<s.pref.end)throw Error('Changing native encodings would invalidate an existing encoded character position');
   if(!toSymbol&&c.fontPosition===undefined&&code===c.code)continue;
   const options=(c.options&~0x14)|(toSymbol?4:0);
   const char=toSymbol?[code&255,code>>8,position]:[code&255,code>>8];
   edits.push({start:c.start+1,end:c.start+2,bytes:[options]},
    {start:c.codeOffset,end:c.codeOffset+2+(c.fontPositionSize??0),bytes:char});
   continue;
  }
  if(c.fontPosition!==undefined&&c.fontPosition!==c.code&&old.encoding!==after.encoding)throw Error('Changing native encodings would invalidate an existing encoded character position');
 }
}
function editedRange(data,start,end,edits){
 const parts=[];let offset=start;
 for(const {start,end,bytes} of edits.sort((a,b)=>a.start-b.start)){
  if(start<offset)throw Error('Overlapping native font or character records');
  parts.push(data.subarray(offset,start),Buffer.from(bytes));offset=end;
 }
 return Buffer.concat([...parts,data.subarray(offset,end)]);
}

/** Insert font dependencies before EQN_PREFS. Font and encoding definitions
 * are ordinal. Update their known references when a late definition moves
 * or a new one is inserted. FSTYLE_DEF remains in place, so negative CHAR
 * typefaces keep their original style ordinal. */
function migrateFontDefinitions(s,styles,newFonts,edits){
 const fontCount=s.fonts.length,prefStart=s.pref.start;
 const indices=(items,base)=>items.map((node,index)=>({node,index:index+base}));
 const fontEntries=indices(s.fonts,1),encodingEntries=indices(s.encodings,5);
 const requiredFonts=new Set(styles.map(({font})=>font));
 const lateFonts=fontEntries.filter(({node,index})=>node.start>prefStart&&requiredFonts.has(index));
 if(!lateFonts.length&&!newFonts.length)return Buffer.alloc(0);
 const requiredEncodings=new Set([...lateFonts.map(({node})=>node.encoding),...newFonts.map(({encoding})=>encoding)]);
 const lateEncodings=encodingEntries.filter(({node,index})=>node.start>prefStart&&requiredEncodings.has(index));
 const newEncodings=encodingEntries.filter(({node,index})=>node.start===undefined&&requiredEncodings.has(index));
 const {data}=s;
 const order=(entries,moved,inserted=[])=>[
  ...entries.filter(({node})=>node.start<prefStart),...moved,...inserted,
  ...entries.filter(entry=>entry.node.start>prefStart&&!moved.includes(entry))
 ];
 const reindex=(entries,base)=>new Map(entries.map(({index},at)=>[index,at+base]));
 const encodings=reindex(order(encodingEntries,lateEncodings,newEncodings),5);
 const addedFonts=newFonts.map(({encoding,name},i)=>({index:fontCount+i+1,node:{encoding,name}}));
 const fonts=reindex(order(fontEntries,lateFonts,addedFonts),1);
 const remapFont=index=>index===0?0:fonts.get(index);
 const remapEncoding=index=>index<5?index:encodings.get(index);
 const erase=({node})=>edits.push({start:node.start,end:node.end,bytes:[]});
 const indexEnd=node=>node.start+(data[node.start+1]===255?4:2);
 const replaceIndex=(node,index)=>edits.push({start:node.start+1,end:indexEnd(node),bytes:uint(index)});
 const fontRecord=node=>{
  const encoding=remapEncoding(node.encoding);
  if(encoding===undefined)throw Error('Missing native font encoding definition');
  const name=node.start===undefined?Buffer.from(node.name+'\0','utf8'):data.subarray(indexEnd(node),node.end);
  return cat([17],uint(encoding),name);
 };
 for(const entry of lateEncodings)erase(entry);
 for(const entry of fontEntries){
  const {node}=entry;
  if(lateFonts.includes(entry))erase(entry);
  else if(remapEncoding(node.encoding)!==undefined&&remapEncoding(node.encoding)!==node.encoding)replaceIndex(node,remapEncoding(node.encoding));
 }
 for(const style of s.explicitStyles){
  const next=remapFont(style.font);
  if(next!==undefined&&next!==style.font)replaceIndex(style,next);
 }
 for(const style of styles)style.font=remapFont(style.font);
 return cat(...lateEncodings.map(({node})=>data.subarray(node.start,node.end)),
  ...newEncodings.map(({node})=>cat([19],Buffer.from(node.name+'\0','utf8'))),
  ...[...lateFonts,...addedFonts].map(({node})=>fontRecord(node)));
}

/** Patch top-level EQN_PREFS and append only necessary FONT_DEF records before
 * it. Only verified CHAR font positions can change in the formula suffix.
 * Local formatting, companions, CLSID and the original native header (except
 * its data length) are preserved.
 * patch: {styles:{1..12:{font?:string,style?:0|1|2|3}},fullSize?:number,
 *         sizes:{0..4:{unit:'pt'|'%',value:number|decimalString}},
 *         spaces:{0..29:{unit:'in'|'cm'|'pt'|'pc'|'%',value:number|decimalString}},
 *         extraSizes:{0..2:{unit:'in'|'cm'|'pt'|'pc'|'%',value:number|decimalString}}}.
 * Spacing fields 16/17/22 accept percent only. Spacing's original numeric
 * bounds are not established; finite signed decimals (at most 24 characters)
 * are structurally writable, not a claim of original-dialog validation or
 * exact rendering. Unknown/missing source slots cannot be edited or filled.
 */
export function patchTypography(ole,patch){return patchPreferences(ole,patch).ole;}

// The copy planner needs the exact stream verified by the writer. Keep the
// CFB and parsed records local, returning only the stream and source counts.
export function patchTypographyForPlan(ole,patch){
 const source=state(ole);
 const before=formattingSummary(source,source.spaces.values.map(preservedDimension),source.sizes.values.slice(5).map(preservedDimension));
 return {...patchPreferences(ole,patch,{source}),before};
}

/** Resolve style preferences against the final formula. Character replacements
 * still use their original offsets, then remap positions for the new font. */
export function editFormulaOle(ole,{latex,replacements,typography}={}){
 if(latex!==undefined)return replaceOleLatex(ole,latex,typography?(source,context)=>patchPreferences(source,typography,context).ole:undefined);
 const edited=replacements===undefined?ole:editCharacters(ole,replacements);
 return typography?patchTypography(edited,typography):edited;
}

function patchPreferences(ole,patch,{inspected,rebuildFrom,source}={}){
 object(patch,'typography patch');for(const k of Object.keys(patch))if(!['styles','fullSize','sizes','spaces','extraSizes'].includes(k))throw Error(`Unknown typography option ${k}`);
 const s=source??state(ole,inspected),styles=s.pref.styles.map(x=>({...x})),sizes=s.sizes.values.map(x=>[...x]),spaces=s.spaces.values.map(x=>[...x]),newFonts=[],fontEdits=[];
 let styleChanged=false,sizeChanged=false,spaceChanged=false;
 if(patch.styles!==undefined){object(patch.styles,'styles patch');
  for(const [key,edit]of Object.entries(patch.styles)){
   if(!/^(?:[1-9]|1[0-2])$/.test(key))throw Error('Style ids must be integers from 1 through 12');
   const id=Number(key);object(edit,'style patch');for(const k of Object.keys(edit))if(!['font','style'].includes(k))throw Error(`Unknown style option ${k}`);
   if(!Object.keys(edit).length)throw Error('Style patch is empty');
   const old=styles[id-1]||{font:0,style:0};let next={...old};
   if(edit.font!==undefined){const font=chooseFont(s,edit.font,newFonts,id,old.font);if(rebuildFrom===undefined)fontChangeEdits(s,id,old,font,fontEdits);next.font=font.index;}
   if(edit.style!==undefined){if(!Number.isInteger(edit.style)||edit.style<0||edit.style>3)throw Error('Character style must be 0, 1, 2 or 3');if(!next.font)throw Error('Assign a font before formatting an unused style');next.style=edit.style;}
   if(next.font!==old.font||next.style!==old.style){while(styles.length<id)styles.push({font:0,style:0});styles[id-1]=next;styleChanged=true;}
  }
 }
 const edits={};
 if(patch.sizes!==undefined){object(patch.sizes,'sizes patch');for(const [key,edit]of Object.entries(patch.sizes)){if(!/^[0-4]$/.test(key))throw Error('Size ids must be integers from 0 through 4');edits[key]=edit;}}
 if(patch.fullSize!==undefined){if(typeof patch.fullSize!=='number')throw Error('fullSize must be a number in points');if(edits[0]!==undefined)throw Error('Specify Full size using either fullSize or sizes[0], not both');edits[0]={unit:'pt',value:patch.fullSize};}
 for(const [key,edit]of Object.entries(edits)){
  const id=Number(key),next=sizePatch(edit,id),current=s.standardSizes[id];
  if(typeof edit.value==='number'&&current.unit===edit.unit&&Number(current.value)===edit.value)continue;
  if(!Buffer.from(next).equals(Buffer.from(sizes[id]))){sizes[id]=next;sizeChanged=true;}
 }
 if(patch.extraSizes!==undefined)sizeChanged=applyDimensions(patch.extraSizes,sizes,{offset:5,count:3,kind:'extra'})||sizeChanged;
 if(patch.spaces!==undefined)spaceChanged=applyDimensions(patch.spaces,spaces,{count:30,kind:'space'});
 if(!styleChanged&&!sizeChanged&&!spaceChanged)return {ole:Buffer.from(ole),native:s.native};
 nativePreservingLatex(s.parsed);
 const fonts=migrateFontDefinitions(s,styles,newFonts,fontEdits);
 const sizeBytes=sizeChanged?encodeDimensions(sizes,s.sizes):s.raw.subarray(s.sizes.start,s.sizes.end);
 const spaceBytes=spaceChanged?encodeDimensions(spaces,s.spaces):s.raw.subarray(s.spaces.start,s.spaces.end);
 const styleBytes=styleChanged||fonts.length?cat([styles.length],...styles.map(x=>cat(uint(x.font),...(x.font?[[x.style]]:[])))):s.raw.subarray(s.spaces.end);
 const pref=cat([18,s.pref.options],sizeBytes,spaceBytes,styleBytes);
 const prefix=editedRange(s.data,0,s.pref.start,fontEdits.filter(e=>e.start<s.pref.start));
 const suffix=editedRange(s.data,s.pref.end,s.data.length,fontEdits.filter(e=>e.start>=s.pref.end)),data=cat(prefix,fonts,pref,suffix);
 const header=Buffer.from(s.header);header.writeUInt32LE(data.length,8);
 const result=wrapNative(cat(header,data),ole),check=state(result);
 if(!check.data.subarray(check.pref.end).equals(suffix))throw Error('Typography validation failed: formula bytes changed');
 if(!check.header.subarray(0,8).equals(s.header.subarray(0,8))||!check.header.subarray(12).equals(s.header.subarray(12)))throw Error('Typography validation failed: native header changed');
 if(check.cfb.FileIndex[0].clsid!==s.cfb.FileIndex[0].clsid)throw Error('Typography validation failed: OLE class changed');
 for(const old of s.cfb.FileIndex.filter(e=>e.type===2&&e.name!=='Equation Native')){
  const index=s.cfb.FileIndex.indexOf(old),path=s.cfb.FullPaths[index],current=check.cfb.FileIndex[check.cfb.FullPaths.indexOf(path)];
  if(!current||!Buffer.from(current.content).equals(Buffer.from(old.content)))throw Error('Typography validation failed: companion stream changed');
 }
 return {ole:result,native:check.native};
}
