// MathType 7.8's shipped MathJax-LaTeX / Texvc translator rules identify
// these MTCode private characters. Preview outlines are resolved separately
// so the original MTCode/font/position remain intact on a read or no-op save.
const doubleStruckExceptions={2:0x2102,7:0x210d,13:0x2115,15:0x2119,16:0x211a,17:0x211d,25:0x2124};
const scriptExceptions={1:0x212c,4:0x2130,5:0x2131,7:0x210b,8:0x2110,11:0x2112,12:0x2133,17:0x211b};
// Windows 7.8 normalizes the Unicode Letterlike capitals on save. Its
// TeX importer uses MT Extra for five sets and Euclid for the other letters.
const bmpCapitals=new Map();
for(const [base,exceptions] of [[0xf080,doubleStruckExceptions],[0xf100,scriptExceptions]]){
 for(const [offset,code] of Object.entries(exceptions))bmpCapitals.set(code,base+Number(offset));
}
// MathType 7.8 byte encoders at 944A60 and 944C20. These are character
// positions, never glyph IDs. In particular Symbol 0x61 denotes alpha.
const symbolSlots=new Map(),extraSlots=new Map();
function slots(table,start,characters){
 for(const [i,ch] of [...characters].entries())table.set(ch.codePointAt(0),start+i);
}
slots(symbolSlots,0x20,' !∀#∃%&∍()∗+,−./0123456789:;<=>?');
slots(symbolSlots,0x40,'≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_');
slots(symbolSlots,0x61,'αβχδεϕγηιφκλμνοπθρστυϖωξψζ{|}∼');
slots(symbolSlots,0xa1,'ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…');
slots(symbolSlots,0xbf,'↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓⋄〈');
slots(symbolSlots,0xe5,'∑');
slots(symbolSlots,0xf1,'〉∫⌠');
slots(symbolSlots,0xf5,'⌡');
slots(extraSlots,0x3a,'∼≃⊲≪⊳≫≜≙≐∐ƛ');
slots(extraSlots,0x49,'∩℧…⋯⋮⋰⋱∥∵∡∢');
slots(extraSlots,0x55,'∪△□▭▱↗↙');
slots(extraSlots,0x60,'‵↦↕⇕○⊙≻\ue98fℏ');
slots(extraSlots,0x6c,'ℓ∓');
slots(extraSlots,0x6f,'∘≺');
slots(extraSlots,0xa7,'〚〛');
slots(extraSlots,0xa1,'ℝℤℂℚℕ');
export const mathFontPosition=(family,code)=>(family==='Symbol'?symbolSlots:family==='MT Extra'?extraSlots:null)?.get(code);
// Author only symbols with an unambiguous MT Extra binding. Other slots
// (for example the set operators) also occur in user-selected Symbol.
const authoredExtra=new Set([...'ℝℤℂℚℕ…⋯⋮⋱⋰∡∢○≙ℏℓ∓≃≪≫⊙∘∥△□∵↦↕'].map(c=>c.codePointAt(0)));
export const mtExtraPosition=code=>authoredExtra.has(code)?extraSlots.get(code):undefined;
export function legacyGlyph(code){
 code=bmpCapitals.get(code)??code;
 if(code===0xe98f)return {unicode:0x22c5,latex:'\\centerdot ',font:'MT Extra',encoding:'MTExtra',position:103};
 if(code>=0xf080&&code<=0xf099){const i=code-0xf080;return {unicode:doubleStruckExceptions[i]??0x1d538+i,latex:`\\mathbb{${String.fromCharCode(65+i)}}`,font:'Euclid Math Two',encoding:'EuclidMath2',position:65+i};}
 if(code>=0xf100&&code<=0xf119){const i=code-0xf100;return {unicode:scriptExceptions[i]??0x1d49c+i,latex:`\\mathcal{${String.fromCharCode(65+i)}}`,font:'Euclid Math One',encoding:'EuclidMath1',position:65+i};}
 return null;
}
// Euclid Math One has no 6C/F06C cmap entry. Windows 7.8 emits the
// unencoded CHAR at the previous advance and starts its script at that
// same edge plus the script gap. MT Extra's 6C (script l) is unrelated.
export const euclidZeroWidth=Object.freeze({font:'Euclid Math One',encoding:'EuclidMath1',position:0x6c,unicode:'\u200b'});
export function isEuclidZeroWidth(node,state){
 return node.code===0xf700&&node.options===4&&node.fontPosition===euclidZeroWidth.position&&
  state?.font===euclidZeroWidth.font&&state.encoding===euclidZeroWidth.encoding;
}
export function legacyOutline(code,font){
 const legacyFont=/^(Euclid Math (One|Two)|MT Extra)$/i.test(font);
 if(bmpCapitals.has(code))return legacyFont?code:null;
 const privateGlyph=legacyGlyph(code);if(privateGlyph)return privateGlyph.unicode;
 if(legacyFont&&(authoredExtra.has(code)||[0x223c,0x2299].includes(code)))return code;
 if(/^Symbol$/i.test(font)&&[0x2285,0x22f0,0x2221,0x2222,0x25cb,0x2259].includes(code))return code;
 if(legacyFont&&[0x2284,0x2285,0x2033,0x2666,0x2665].includes(code))return code;
 if(code===0x2016&&/^SimSun$/i.test(font))return code;
 if(code===0xfffd&&/^MT Extra$/i.test(font))return 0x25a1;
 return null;
}
