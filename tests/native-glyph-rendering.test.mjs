import test from 'node:test';
import assert from 'node:assert/strict';
import {DOMParser,XMLSerializer} from '@xmldom/xmldom';
import sharp from 'sharp';
import {inspectOle,makeTemplateOle,wrapNative} from '../src/native.mjs';
import {makeNewOle,MATHTYPE_FACTORY_TYPOGRAPHY} from '../src/new-formula.mjs';
import {patchTypography} from '../src/typography-native.mjs';
import {renderNative,nativePdf} from '../src/font-renderer.mjs';
import {vectorPdfRequest,vectorInkBounds} from '../src/vector-pdf.mjs';
import {euclidOne,euclidTwo,mtExtra,windowsSymbol} from './helpers/math-font-profile.mjs';

// Supply the wire records independently of the current LaTeX writer. A CHAR
// position is an index in the original font, not the Unicode to draw on Mac.
function nativeChars(ole,change){
 const {data,header,parsed}=inspectOle(ole),chunks=[];
 let offset=0;
 function visit(nodes){
  for(const n of nodes){
   const replacement=n.type===2&&change(n);
   if(replacement){
    const [face,code,position]=replacement;
    const record=[2,position===undefined?0:4,128+face,code&255,code>>8];
    if(position!==undefined)record.push(position);
    chunks.push(data.subarray(offset,n.start),Buffer.from(record));
    offset=n.end;
   }
   if(n.children)visit(n.children);
  }
 }
 visit(parsed.records);
 const payload=Buffer.concat([...chunks,data.subarray(offset)]),head=Buffer.from(header);
 head.writeUInt32LE(payload.length,8);
 return wrapNative(Buffer.concat([head,payload]),ole);
}

async function preview(ole){
 const before=Buffer.from(ole),result=await renderNative(ole,{raster:false});
 assert.deepEqual(ole,before);
 assert.deepEqual(result.warnings,[]);
 assert.doesNotMatch(result.svg,/<(?:text|image)\b|data-mjx-error/);
 const {vector}=vectorPdfRequest(result.svg,result.width,result.height);
 for(const item of vector){
  const [l,t,r,b]=vectorInkBounds({vector:[item]});
  assert.ok(l<r&&t<b,'empty outline');
 }
 return {...result,vector};
}

// Rasterize alternating glyphs on the same grid. A contour integral's
// overlaid loop intentionally crosses the stem, so omit that extra path.
async function separateStrokes(svg,label){
 const root=new DOMParser().parseFromString(svg,'image/svg+xml');
 for(const path of Array.from(root.getElementsByTagName('path'))){
  if(path.parentNode.nodeName!=='defs')path.parentNode.removeChild(path);
 }
 const mask=async parity=>{
  const clone=root.cloneNode(true);
  for(const [i,glyph] of Array.from(clone.getElementsByTagName('use')).entries()){
   if(i%2!==parity)glyph.parentNode.removeChild(glyph);
  }
  return sharp(Buffer.from(new XMLSerializer().serializeToString(clone))).resize(1600).ensureAlpha().extractChannel('alpha').raw().toBuffer();
 };
 const [a,b]=await Promise.all([mask(0),mask(1)]);
 assert.equal(a.length,b.length);
 assert.ok(a.some(v=>v>=128)&&b.some(v=>v>=128),label+' missing strokes');
 assert.ok(!a.some((v,i)=>v>=128&&b[i]>=128),label+' strokes touch');
}

test('Native EF08 adds exactly one point at Full, Script and ScriptScript without a font lookup',async()=>{
 for(const fullSize of [10.5,12,24])for(const source of ['xy','z^{xy}','p_{x^{xy}}']){
  const a=await preview(makeNewOle(source,{fullSize}));
  const ole=makeNewOle(source.replace('xy','xAy'),{fullSize});
  const b=await preview(nativeChars(ole,n=>n.code===65&&[24,0xef08]));
  const shift=(b.vector.at(-1).matrix[4]-a.vector.at(-1).matrix[4])*fullSize/1000;
  assert.ok(Math.abs(shift-1)<.005,source+' at '+fullSize+' pt shifted '+shift);
  assert.deepEqual(a.faces,b.faces);
  assert.equal(a.vector.length,b.vector.length);
 }
});

test('Other supported native spacing commands keep their advances and draw no glyphs',async()=>{
 const run=await preview(makeNewOle('xy'));
 let previous=run.vector[1].matrix[4];
 for(const command of [',',':',';','quad','qquad']){
  const current=await preview(makeNewOle('x\\'+command+' y'));
  assert.equal(current.vector.length,2);
  assert.deepEqual(current.faces,run.faces);
  const x=current.vector[1].matrix[4];
  assert.ok(x>previous,'missing or collapsed '+command);
  previous=x;
 }
});

test('MT Extra and fixed Symbol brackets use mathematical outlines for their native positions',async()=>{
 const records=[[6,0x2329,0xe1],[11,0x22ef,0x4c],[11,0x210f,0x68],[11,0x2113,0x6c],[6,0x232a,0xf1]];
 const ole=nativeChars(makeNewOle('ABCDE'),n=>records[n.code-65]);
 const p=await preview(ole);
 assert.deepEqual(Array.from(p.svg.matchAll(/data-c="(\w+)"/g),m=>m[1]),[windowsSymbol?'2329':'3008','22EF','210F','2113',windowsSymbol?'232A':'3009']);
 assert.deepEqual(p.faces.map(f=>f.font),['Symbol',mtExtra?'MT Extra':'STIX Two Math']);
 if(windowsSymbol)assert.equal(p.faces[0].postscript,'SymbolMT');
 if(mtExtra)assert.equal(p.faces[1].postscript,'MT-Extra');
 await separateStrokes(p.svg,'fixed angles and MT Extra');
 const norm=makeNewOle('\\|x\\|_2');
 for(const source of [norm,nativeChars(norm,n=>n.code===0x2016&&[6,n.code])]){
  const bars=await preview(source);
  assert.equal(bars.vector.length,4);
  assert.equal(bars.svg.match(/data-c="2016"/g)?.length,2);
  await separateStrokes(bars.svg,'fixed double bars');
 }
});

test('Euclid private A–Z, including the BMP exceptions, retain all 52 math outlines',async()=>{
 for(const [macro,base,family] of [['mathbb',0xf080,euclidTwo?'Euclid Math Two':'MathJax AMS'],['mathcal',0xf100,euclidOne?'Euclid Math One':'MathJax Calligraphic']]){
  let index=0;
  const seed=makeNewOle('\\'+macro+'{'+'A'.repeat(26)+'}');
  const privateOle=nativeChars(seed,n=>[n.typeface,base+index,65+index++]);
  const p=await preview(privateOle),regular=await preview(makeNewOle('\\'+macro+'{ABCDEFGHIJKLMNOPQRSTUVWXYZ}'));
  const sets=macro==='mathbb'&&mtExtra;
  assert.deepEqual(p.faces.map(f=>f.font),sets&&!euclidTwo?[family,'MT Extra']:[family]);
  assert.deepEqual(regular.faces.map(f=>f.font),sets?[family,'MT Extra']:[family]);
  assert.equal(p.vector.length,26);
  assert.equal(regular.vector.length,26);
  for(const [i,item] of p.vector.entries()){
   // Windows re-encodes five BMP sets as MT Extra. The two fonts
   // share their visible bounds but use different inner curves.
   if(sets&&euclidTwo&&'CNQRZ'.includes(String.fromCharCode(i+65)))
    assert.deepEqual(vectorInkBounds({vector:[item]}),vectorInkBounds({vector:[regular.vector[i]]}));
   else assert.deepEqual(item.commands,regular.vector[i].commands);
  }
  await separateStrokes(p.svg,macro);
  if(sets)await separateStrokes(regular.svg,macro+' with MT Extra');
 }
});

test('Non-stretching EE11 + 222B and tvINT_2 retain the loop and clear the italic integrand',async()=>{
 for(const [token,body,lower] of [['TMPL-int/c','f(z)','C'],['TMPL-int/2','f(x,y)','D'],['TMPL-int/2','f','j']]){
  const source=patchTypography(makeTemplateOle(token,[body,lower]),MATHTYPE_FACTORY_TYPOGRAPHY);
  const ole=nativeChars(source,n=>n.code===0xee11?[11,n.code,0xd1]:n.code===0x222b?[6,n.code,0xf2]:null);
  const p=await preview(ole),loop=token==='TMPL-int/c';
  assert.match(p.svg,/data-equation-integral="true"/);
  assert.equal(p.svg.match(/data-c="222B"/g)?.length,loop?1:2);
  assert.equal(p.vector.length,p.svg.match(/<use\b/g).length+Number(loop));
  await separateStrokes(p.svg,token+' '+lower);
  const pdf=Buffer.from((await nativePdf(ole,{forWord:true})).pdf,'base64').toString('latin1');
  assert.match(pdf,/^%PDF-/);
  assert.doesNotMatch(pdf,/\/Subtype\s*\/Image/);
 }
});
