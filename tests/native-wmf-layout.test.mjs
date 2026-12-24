import test from 'node:test';
import assert from 'node:assert/strict';
import {makeNewOle} from '../src/new-formula.mjs';
import {inspectOle,oleLatex,replaceOleLatex} from '../src/native.mjs';
import {renderNative} from '../src/font-renderer.mjs';
import {parseVectorSvg,vectorInkBounds} from '../src/vector-pdf.mjs';

const tex=String.raw;
// Regenerate the structures locally. No thesis, WMF, or font files are
// required. Expected anchors are GDI ExtTextOut positions in 1/32 pt.
async function geometry(ole){
 const p=await renderNative(ole,{raster:false});
 const {vector,viewBox}=parseVectorSvg(p.svg);
 const unit=p.fullSize*32/1000;
 // One item per delimiter for layout checks. Retain the individual
 // glyph origins to compare against each ExtTextOut record.
 const groups=[];
 const tags=[...p.svg.slice(p.svg.indexOf('</defs>')+7).matchAll(/<(?:use|rect|path|line|polygon)\b[^>]*>/g)].filter(m=>!/data-c="206[1-4]"/.test(m[0]));
 assert.equal(tags.length,vector.length);
 for(const [i,v] of vector.entries()){
  const slot=tags[i][0].match(/-F0([EF][6-9A-F])"/)?.[1];
  if(slot&&!/[69C]$/.test(slot))groups.at(-1).push(v);
  else groups.push([v]);
 }
 const items=groups.map(parts=>{
  const [v]=parts;
  const [l,t,r,b]=vectorInkBounds({vector:parts});
  return {x:(v.matrix[4]-viewBox[0])*unit,y:(v.matrix[5]-viewBox[1])*unit,
   left:(l-viewBox[0])*unit,right:(r-viewBox[0])*unit,top:(t-viewBox[1])*unit,bottom:(b-viewBox[1])*unit,
   width:(r-l)*unit,height:(b-t)*unit,pen:v.strokeWidth*unit,
   origins:parts.map(g=>[(g.matrix[4]-viewBox[0])*unit,(g.matrix[5]-viewBox[1])*unit])};
 });
 return {box:[p.width,p.height,p.depth],items};
}
function near(actual,expected,tolerance){
 assert.ok(Math.abs(actual-expected)<=tolerance,`${actual} outside ${expected} ± ${tolerance}`);
}

test('Short round templates retain the arguments and relation anchors after three scripted terms',async()=>{
 const ole=makeNewOle(tex`A^\pi\left(s,a\right)=Q^\pi\left(s,a\right)-V^\pi\left(s\right)`);
 const {box,items}=await geometry(ole);
 assert.deepEqual(box,[138,20,7]);
 for(const [i,x] of [[3,711],[4,867],[5,1011],[7,1446],[11,2417],[13,2717],[15,3128],[19,4057]]){
  near(items[i].x,x,18);
  near(items[i].y,416,2);
 }
 for(const i of [2,6,10,14,18,20])near(items[i].width,102,2);
});

test('Both fraction slots keep the same logical delimiter size as the main line',async()=>{
 const {items}=await geometry(makeNewOle(tex`\frac{\left(x\right)}{\left(y\right)}`));
 const normal=await geometry(makeNewOle(tex`\left(x\right)`));
 for(const i of [0,2,3,5]){
  near(items[i].width,normal.items[0].width,1);
  near(items[i].height,normal.items[0].height,1);
 }
 const script=await geometry(makeNewOle(tex`x^{\left(y\right)}`));
 near(script.items[1].width,normal.items[0].width*222/384,1);
});

test('A primed function in the second matrix cell clears both the prime and its argument',async()=>{
 const ole=makeNewOle(tex`\begin{matrix}\tanh(x)=\frac{e^x-e^{-x}}{e^x+e^{-x}}&\mtembD{\tanh}\left(x\right)=1-\left(\frac{2}{1+e^{-2x}}\right)^2\end{matrix}`);
 const {box,items}=await geometry(ole);
 near(box[0],219,1);
 assert.deepEqual(box.slice(1),[37,14]);
 for(const [i,x] of [[21,3151],[25,3823],[27,4126],[29,4537]])near(items[i].x,x,20);
 near(items[26].width,102,2);
 near(items[32].width,152,1);
});

test('Two ordinary cases rows keep their native baselines, cap positions and independent preferences',async()=>{
 for(const latex of [
  tex`\begin{cases}0&x<0\\x&x\geq 0\end{cases}`,
  tex`\left\{\begin{matrix}0&x<0\\x&x\geq 0\end{matrix}\right.`
 ]){
  const {box,items}=await geometry(makeNewOle(latex));
  assert.deepEqual(box.slice(1),[36,15]);
  // ExtTextOut origins of Symbol EC/ED/EE are 420, 738 and 1056.
  // Combining those with the cap bearings gives ~32 pt of ink inside
  // the 36 pt picture. Padding must not turn into extra line spacing.
  near(items[0].top,64.31,1);
  near(items[0].bottom,1087.31,1);
  near(items[0].width,165.38,2);
  for(const i of [1,2,3,4])near(items[i].y,390,1);
  for(const i of [5,6,7,8])near(items[i].y,966,1);
  const spaced=async(id,value)=>(await geometry(makeNewOle(latex,{spaces:{[id]:{unit:'%',value}}}))).items;
  const rows=await spaced(1,200),over=await spaced(15,16),gap=await spaced(29,25);
  near(rows[5].y-rows[1].y,768,1);
  near(rows[0].height-items[0].height,192,1);
  near(over[0].height-items[0].height,62,1);
  near(over[5].y-over[1].y,576,1);
  near(gap[1].x-items[1].x,58,1);
  near(gap[0].width,items[0].width,.1);
 }
});

test('An italic native prime clears the opening ink without shifting either cases row on a digit edit',async()=>{
 const original=makeNewOle(tex`\begin{matrix}relu(x)=\left\{\begin{matrix}0&x<0\\x&x\geq 0\end{matrix}\right.&rel\mtembD{u}\left(x\right)=\left\{\begin{matrix}0&x<0\\1&x\geq 0\end{matrix}\right.\end{matrix}`);
 const edited=replaceOleLatex(original,oleLatex(original).replace(tex`x<0\\1&x\geq 0`,tex`x<02\\1&x\geq 01`));
 for(const ole of [original,edited]){
  const {box,items}=await geometry(ole);
  assert.deepEqual(box,[ole===original?207:213,36,15]);
  for(const [i,x] of [[9,1746],[10,2322],[11,2580],[12,2874],[17,3426],[20,3852],[21,4056],[23,4359],[25,4770],[27,5264],[28,5834],[29,6092],[30,6386]])
   near(items[i].x,x,18);
  // The WMF opening has a left bearing. The STIX preview starts at
  // the ink edge, so compare visible bounds instead of glyph origins.
  near(items[22].left-items[21].right,69,3);
  near(items[21].y,650,1);
  near(items[26].height,1023,1);
  near(items[30].y,390,1);
  near(items.at(-1).y,966,1);
  if(ole===edited){
   near(items[31].x-items[30].x,192,1);
   near(items[36].x-items[35].x,192,1);
  }
 }
});

test('Tall matrix rows reserve leading between fractions and respect the row preference',async()=>{
 const body=tex`\left\{\begin{matrix}\frac{a}{b}\\\frac{c}{d}\\\frac{e}{f}\end{matrix}\right.`;
 const {items,box}=await geometry(makeNewOle(body));
 const wider=await geometry(makeNewOle(body,{spaces:{1:{unit:'%',value:200}}}));
 near(items[4].y-items[1].y,1030,5);
 near(items[7].y-items[4].y,1030,5);
 near(wider.box[1]-box[1],12,1);
 assert.equal(wider.box[0],box[0]);
});

test('Slash variation 6 uses one baseline and one vector pen through a native edit',async()=>{
 const ole=makeNewOle(tex`\left\{\mtpile{1}{1}{\begin{gathered}w_j=\mtfrac{6}{\left(N\times P\left(j\right)\right)^{-\beta}}{\max\nolimits_i w_i}\\w_i=\left(N\times P\left(i\right)\right)^{-\beta}\end{gathered}}\right.`);
 const original=Buffer.from(inspectOle(ole).native);
 const edited=replaceOleLatex(ole,oleLatex(ole).replace('N','M'));
 const after=inspectOle(edited).native;
 assert.equal(after.length,original.length);
 assert.equal(after.filter((byte,i)=>byte!==original[i]).length,1);
 for(const item of [ole,edited]){
  const {box,items}=await geometry(item);
  if(item===ole)assert.deepEqual(box,[142,50,22]);
  assert.deepEqual(box.slice(1),[50,22]);
  for(const i of [1,3,5,7,9,14,18])near(items[i].y,544,10);
  near(items[21].y,1324,10);
  near(items[20].pen,19,.1);
  near(items[8].height,items[28].height,1);
 }
});

test('Symbol square caps, centred columns and row origins follow WMF independently of G2',async()=>{
 const matrix=tex`\left[\begin{matrix}a&b\\c&d\end{matrix}\right]`;
 const {box,items}=await geometry(makeNewOle(matrix));
 assert.deepEqual(box,[39,36,15]);
 const [left,a,b,c,d,right]=items;
 for(const [bracket,x] of [[left,64],[right,1040]]){
  near(bracket.width,132,1);
  assert.equal(bracket.origins.length,3);
  for(const [i,[u,v]] of bracket.origins.entries()){
   near(u,x,5);
   near(v,[420,788,1056][i],1);
  }
 }
 for(const [cell,x,y] of [[a,228,390],[b,804,390],[c,237,966],[d,792,966]]){
  near(cell.x,x,5);
  near(cell.y,y,1);
 }
 const wider=await geometry(makeNewOle(matrix,{spaces:{2:{unit:'%',value:125}}}));
 for(const i of [0,1,2,3,4,5])near(wider.items[i].x-items[i].x,[2,4,5].includes(i)?96:0,1);
});

test('The full embellishment and an explicit prime retain different lifts on a function name',async()=>{
 for(const [latex,x,y] of [[tex`\tanh'(x)`,204,-22],[tex`\tanh^{\prime}(x)`,209,-172]]){
  const {items}=await geometry(makeNewOle(latex));
  near(items[4].x-items[3].x,x,1);
  near(items[4].y-items[3].y,y,1);
  near(items[5].x-items[3].x,300,7);
 }
});

test('Display sum and integral limits keep the same WMF origins on substitute faces',async()=>{
 for(const [formula,ref] of [
  [tex`\sum_{i=1}^{n}x_i`,[[55,728],[108,1004],[195,1004],[314,1004],[204,250],[527,640],[687,739]]],
  [tex`\int_0^1 x^2`,[[64,682],[254,253],[218,753],[413,544],[602,372]]]
 ]){
  const {items}=await geometry(makeNewOle(formula));
  assert.equal(items.length,ref.length);
  for(const [i,[x,y]] of ref.entries()){
   near(items[i].x,x,16);
   near(items[i].y,y,5);
  }
 }
});

test('Mirrored tall braces share fixed-size ends, a middle and overlapping extenders',async()=>{
 const {items}=await geometry(makeNewOle(tex`\left\{\begin{matrix}a\\b\\c\\d\end{matrix}\right\}`));
 for(const side of [items[0],items.at(-1)]){
  near(side.width,165.38,1);
  const offsets=side.origins.map(([,v])=>v);
  assert.ok(offsets.length>=5);
  for(let i=1;i<offsets.length;i++)assert.ok(offsets[i]>offsets[i-1]&&offsets[i]-offsets[i-1]<=368.1);
  assert.ok(offsets.some(v=>Math.abs(v-(offsets[0]+offsets.at(-1))/2)<.1));
 }
});
