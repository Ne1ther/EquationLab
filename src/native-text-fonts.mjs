import {constants,existsSync} from 'node:fs';
import {access} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

// Standalone distributions can omit local font management. Their existing
// render commands still work, and the native helper reads its own config.
export function userFontManager(){
 return existsSync(new URL('./user-fonts.mjs',import.meta.url))?import('./user-fonts.mjs'):null;
}

export async function fontMetricsBinary(){
 for(const dir of ['../bin','../.build/release','../.build/out/Products/Release','../.build/debug']){
  const path=fileURLToPath(new URL(dir+'/EquationFontMetrics',import.meta.url));
  if(await access(path,constants.X_OK).then(()=>true,()=>false))return path;
 }
 throw Error('原生字体工具尚未构建，请运行项目构建脚本');
}

const eastAsianFonts=new Set(['SimSun','Yu Gothic','Malgun Gothic','Hiragino Sans','Apple SD Gothic Neo']);
const legacyTextFont='Arial Unicode MS';
const fallbackFonts=new Map([
 ['SimSun',['Songti SC','PingFang SC']],
 ['Yu Gothic',['Hiragino Sans']],
 ['Malgun Gothic',['Apple SD Gothic Neo']],
 ['Segoe UI',['Helvetica Neue','Arial']],
 ['Segoe UI Symbol',['Apple Symbols','Zapf Dingbats','STIX Two Math']],
 [legacyTextFont,['Arial']]
].map(([font,fallback])=>[font.toLowerCase(),{font,fallback}]));

const kana=/[\p{Script=Hiragana}\p{Script=Katakana}\uff66-\uff9f]/u;
const hangul=/\p{Script=Hangul}/u;
const eastAsian=/[\p{Script=Han}\u3000-\u30ff\u31f0-\u31ff\uff01-\uffef]/u;

export const portableTextFonts=[...fallbackFonts.values()].map(({font})=>font);
export function textFontFallbacks(font){return fallbackFonts.get(font.toLowerCase())?.fallback;}
export function isLegacyTextFont(font){return font?.toLowerCase()===legacyTextFont.toLowerCase();}

// FONT_DEF stores a NUL-terminated UTF-8 family name. Reject malformed UTF-16
// too, before Buffer.from can silently replace an unpaired surrogate.
export function validTypographyFontName(name){
 return typeof name==='string'&&name.length<=128&&!!name.trim()&&
  !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(name)&&Buffer.byteLength(name,'utf8')<=128;
}

export function defaultTextEncoding(font){
 const cjk=eastAsianFonts.has(font)||/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|\b(?:CJK|Hiragino|PingFang|Songti|Heiti|Kaiti|SC|TC|HK|JP|KR)\b/iu.test(font);
 return cjk||isLegacyTextFont(font)?'WinAllCodePages':'WinAllBasicCodePages';
}

export function eastAsianRunFont(text){
 const japanese=kana.test(text),korean=hangul.test(text);
 return japanese===korean?'SimSun':japanese?'Yu Gothic':'Malgun Gothic';
}

export function eastAsianTextFont(character,runFont='SimSun'){
 if(kana.test(character))return 'Yu Gothic';
 if(hangul.test(character))return 'Malgun Gothic';
 if(eastAsian.test(character))return runFont;
}

export function extendedTextFont(character){
 if(character.codePointAt(0)<=0xff)return;
 return /[\p{Sm}\p{So}]/u.test(character)?'Segoe UI Symbol':'Segoe UI';
}
