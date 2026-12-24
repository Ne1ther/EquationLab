import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {existsSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {renderNative,nativePdf} from '../src/font-renderer.mjs';
import {characters,inspectOle} from '../src/native.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {parseVectorSvg,vectorInkBounds} from '../src/vector-pdf.mjs';

const helper=['../bin','../.build/release','../.build/out/Products/Release','../.build/debug']
 .map(dir=>fileURLToPath(new URL(dir+'/EquationFontMetrics',import.meta.url))).find(existsSync);
const {mathFonts}=JSON.parse(childProcess.execFileSync(helper,{input:JSON.stringify({probeMathFonts:true,faces:[]})}));
const draw=ole=>renderNative(ole,{raster:false});
const ink=preview=>parseVectorSvg(preview.svg).vector.map(item=>vectorInkBounds({vector:[item]}));
const width=box=>box[2]-box[0],axis=box=>-(box[1]+box[3])/2;
const near=(a,b)=>assert.ok(Math.abs(a-b)<.01,a+' vs '+b);
const operators='<>≤≥≠≈±×÷≡';

test('Regular Apple Symbol signs use thin outlines on the WMF rule axis without changing the OLE or explicit Times glyphs',
 {skip:mathFonts.includes('Symbol')||!mathFonts.includes('Times New Roman')},async()=>{
 const ole=makeNewOle('+-='),before=Buffer.from(ole);
 const preview=await draw(ole),signs=ink(preview);
 assert.ok(characters(inspectOle(ole).parsed).every(c=>c.typeface===6&&c.encoding==='Symbol'));
 assert.deepEqual(preview.faces.map(face=>face.font),['Symbol']);
 const times=ink(await draw(makeNewOle('+-=',{styles:{6:{font:'Times New Roman',style:0}}})));
 assert.equal(signs.length,3);
 for(const [i,box] of signs.entries()){
  near(width(box),width(times[i]));
  assert.ok(width(box)>510&&width(box)<540);
  near(axis(box),250);
  assert.ok(axis(times[i])>325,'the original Times outline must stay unshifted in the cache');
 }
 const minus=signs[1];
 assert.ok(minus[3]-minus[1]<45,'use the thin mathematical minus');
 const [,,rule,plus]=ink(await draw(makeNewOle('\\frac{x}{1}+4')));
 assert.ok(Math.abs(axis(rule)-axis(plus))<1000/384,'fraction rule and sign differ by less than 1/32 pt');
 // A TrueType text run would put the unshifted glyph back into the Word PDF.
 const pdf=Buffer.from((await nativePdf(ole)).pdf,'base64').toString('latin1');
 assert.doesNotMatch(pdf,/\/Type\s*\/Font\b|\/Subtype\s*\/Image\b/);
 assert.deepEqual(ole,before);
});

test('Regular Apple relations and products fit Monotype Symbol cells in SVG and Word PDF',
 {skip:mathFonts.includes('Symbol')||!mathFonts.includes('Times New Roman')},async()=>{
 const ole=makeNewOle(operators),before=Buffer.from(ole);
 const preview=await draw(ole),boxes=ink(preview);
 assert.deepEqual(preview.faces.map(f=>f.font),['Symbol']);
 assert.ok(characters(inspectOle(ole).parsed).every(c=>c.typeface===6&&c.encoding==='Symbol'));
 // Windows F0xx reference bounds in thousandths of an em. The lower
 // rules in ≤, ≥ and ± sit on the baseline, not on a centered line.
 const reference=[[491,513],[491,513],[491,621],[491,621],[513,513],
  [499,350],[513,620],[431,430],[513,421],[514,336]];
 assert.equal(boxes.length,reference.length);
 for(const [i,box] of boxes.entries()){
  assert.ok(Math.abs(width(box)-reference[i][0])<2,operators[i]+' width');
  assert.ok(Math.abs(box[3]-box[1]-reference[i][1])<2,operators[i]+' height');
  if('≤≥±'.includes(operators[i]))near(box[3],0);
  else near(axis(box),250);
 }
 // With no intervening token space every relation shares a .549 em cell.
 const {vector}=parseVectorSvg(preview.svg);
 for(let i=1;i<6;i++)assert.ok(Math.abs(vector[i].matrix[4]-vector[i-1].matrix[4]-549)<1);
 const times=ink(await draw(makeNewOle('<≥',{styles:{6:{font:'Times New Roman',style:0}}})));
 assert.ok(width(times[0])>520&&times[1][3]>70,'leave the real Times face intact');
 const pdf=Buffer.from((await nativePdf(ole,{forWord:true})).pdf,'base64').toString('latin1');
 assert.doesNotMatch(pdf,/\/Type\s*\/Font\b|\/Subtype\s*\/Image\b/);
 assert.deepEqual(ole,before);
});

test('Repeated products keep the Symbol bearings and the enclosing template axis',
 {skip:mathFonts.includes('Symbol')},async()=>{
 const chain=String.raw`\left(1\times 3\right)\rightarrow \left(3\times 256\right)\rightarrow \left(256\times 256\right)\rightarrow \left(256\times 256\right)\rightarrow \left(256\times 3\right)`;
 const p=await draw(makeNewOle(chain));
 assert.deepEqual([p.width,p.height,p.depth],[292,20,7]);
 const {vector,viewBox}=parseVectorSvg(p.svg);
 for(const i of [1,2,3,37])near((vector[i].matrix[5]-viewBox[1])*.384,416);
});

test('Logical operators sit on the baseline and partial and infinity retain native Times geometry',
 {skip:mathFonts.includes('Symbol')||!mathFonts.includes('Times New Roman')},async()=>{
 const [and,or,neg,partial,infinity]=ink(await draw(makeNewOle('∧∨¬∂∞')));
 for(const box of [and,or,neg])near(box[3],0);
 near(width(and),557);
 near(width(or),557);
 near(width(neg),644);
 const times=ink(await draw(makeNewOle('∂∞',{styles:{6:{font:'Times New Roman',style:0}}})));
 for(const [i,box] of [partial,infinity].entries()){
  near(width(box),width(times[i]));
  near(axis(box),axis(times[i]));
 }
});

test('Standalone Apple < and ≥ have thin oblique strokes even without a literal equals sign',
 {skip:mathFonts.includes('Symbol')||!mathFonts.includes('Times New Roman')},async()=>{
 for(const op of '<≥'){
  const p=await draw(makeNewOle(op));
  const [item]=parseVectorSvg(p.svg).vector;
  // Cut the straight-sided glyph halfway across. Project each vertical
  // intersection span onto the stroke normal to exclude its slope.
  const x=275,intersections=[];
  let start,prev;
  for(const {op,values} of item.commands){
   if(op==='M')start=prev=values;
   const end=op==='Z'?start:values;
   if((prev[0]<x)!==(end[0]<x)){
    const slope=(end[1]-prev[1])/(end[0]-prev[0]);
    intersections.push({y:prev[1]+slope*(x-prev[0]),slope});
   }
   prev=end;
  }
  intersections.sort((a,b)=>a.y-b.y);
  assert.equal(intersections.length,op==='<'?4:6);
  for(let i=0;i<intersections.length;i+=2){
   const {y,slope}=intersections[i],stroke=(intersections[i+1].y-y)/Math.hypot(1,slope);
   assert.ok(stroke>37&&stroke<53,op+' stroke '+stroke+' (Apple ~66, Monotype ~47)');
  }
 }
});

test('Styled Symbol signs retain their original weight, slant and axis',async()=>{
 for(const style of [1,2,3]){
  const p=await draw(makeNewOle('+-=<≥×',{styles:{6:{font:'Symbol',style}}}));
  assert.equal(p.faces[0].style,style);
  if(!mathFonts.includes('Symbol')){
   for(const box of ink(p).slice(0,4))near(axis(box),236.084);
   near(axis(ink(p)[4]),238.037);
  }
 }
});

test('The Windows Symbol probe wins even when an Apple Symbol is also available',async t=>{
 // Simulate only discovery. CoreText still draws the host's own font.
 const spawn=childProcess.spawn;
 let positions;
 const mock=t.mock.method(childProcess,'spawn',(...args)=>{
  const child=spawn(...args),write=child.stdin.write.bind(child.stdin);
  child.stdin.write=(line,...rest)=>{
   const request=JSON.parse(line);
   if(request.probeMathFonts){
    const response={faces:[],mathFonts:['Symbol','Times New Roman']};
    queueMicrotask(()=>child.stdout.emit('data',JSON.stringify(response)+'\n'));
    return true;
   }
   for(const f of request.faces??[])if(f.font==='Symbol'&&f.fontPositions)positions=f.fontPositions;
   return write(line,...rest);
  };
  return child;
 });
 syncBuiltinESMExports();
 try{
  const windows=await import('../src/font-renderer.mjs?windows-symbol');
  const p=await windows.renderNative(makeNewOle('+-='+operators),{raster:false});
  assert.deepEqual(positions,{[0x2b]:0x2b,[0x2212]:0x2d,[0x3d]:0x3d,[0x3c]:0x3c,[0x3e]:0x3e,
   [0x2264]:0xa3,[0x2265]:0xb3,[0x2260]:0xb9,[0x2248]:0xbb,[0xb1]:0xb1,[0xd7]:0xb4,[0xf7]:0xb8,[0x2261]:0xba});
  if(!mathFonts.includes('Symbol')){
   for(const box of ink(p).slice(0,5))near(axis(box),236.084);
   near(axis(ink(p)[6]),238.037);
   near(width(ink(p)[10]),442.871);
  }
 }finally{mock.mock.restore();syncBuiltinESMExports();}
});
