import test from 'node:test';
import assert from 'node:assert/strict';
import {makeNewOle} from '../src/new-formula.mjs';
import {renderNative} from '../src/font-renderer.mjs';
import {parseVectorSvg,vectorInkBounds} from '../src/vector-pdf.mjs';

const preview=(latex,patch)=>renderNative(makeNewOle(latex,patch),{raster:false});
const size=p=>[p.width,p.height,p.height-p.depth];
const outlines=p=>parseVectorSvg(p.svg).vector;
const ink=vector=>vectorInkBounds({vector});
const spacing=(id,value)=>({spaces:{[id]:{unit:'%',value}}});

test('Times + Symbol 12 pt accents follow measured MathType 7.8 picture boxes and baselines',async()=>{
 // Windows pass A. Dimensions are integral pt, baseline measured from top.
 for(const [latex,target] of [
  ['\\hat{x}+\\bar{y}+\\tilde{z}',[46,16,11]],
  ['\\vec{v}=\\dot{x}+\\ddot{y}',[48,16,11]],
  ['\\overline{a+b}+\\underline{c-d}',[63,19,14]],
  ['\\widehat{ABC}',[28,18,15]],
  ['\\overrightarrow{AB}',[20,16,14]],
  ["\\hat{x}_i^2+\\dot{y}'",[36,19,13]]
 ]){
  const actual=size(await preview(latex));
  assert.deepEqual(actual.slice(1),target.slice(1),latex);
  if(latex.startsWith('\\vec'))assert.ok(Math.abs(actual[0]-target[0])<=1,latex);
  else assert.equal(actual[0],target[0],latex);
 }
});

test('Vector accent shafts follow body width and MinGap without resizing the arrowhead',async()=>{
 for(const side of ['over','under'])for(const direction of ['left','right','leftright']){
  const command='\\'+side+direction+'arrow';
  function measure(p){
   const parts=outlines(p),arrow=ink(parts.slice(-1)),body=ink(parts.slice(0,-1));
   const gap=side==='over'?body[1]-arrow[3]:arrow[1]-body[3];
   return {gap,width:arrow[2]-arrow[0],height:arrow[3]-arrow[1]};
  }
  const short=measure(await preview(command+'{AB}')),long=measure(await preview(command+'{ABCDEF}'));
  const spaced=measure(await preview(command+'{AB}',spacing(19,30)));
  assert.ok(short.gap>0&&long.gap>0&&spaced.gap>short.gap+180,command);
  assert.ok(long.width>2*short.width&&Math.abs(short.height-long.height)<1,command);
  assert.ok(short.height>150&&short.height<250,command);
 }
 assert.match((await preview('\\vec{v}')).svg,/data-c="20D7"/);
 assert.match((await preview('\\xrightarrow{AB}')).svg,/data-c="2192"/);
});

test('Stretchy hats and tildes use MinGap while single-character marks use EmbellGap',async()=>{
 for(const latex of ['\\widehat{ABC}','\\widetilde{ABC}','\\hat{x}']){
  const base=await preview(latex),wide=latex.startsWith('\\wide');
  const changed=await preview(latex,spacing(wide?19:23,50));
  const unrelated=await preview(latex,spacing(wide?23:19,50));
  assert.ok(changed.height>base.height,latex);
  assert.deepEqual(size(unrelated),size(base),latex);
 }
});

test('Horizontal braces fit short bodies and leave visible clearance on both sides of the annotation',async()=>{
 for(const over of [true,false]){
  const expression=over?'\\overbrace{AB}^{n}':'\\underbrace{AB}_{n}';
  const p=await preview(expression),parts=outlines(p),body=ink(parts.slice(0,2)),brace=ink(parts.slice(2,-1)),label=ink(parts.slice(-1));
  assert.ok(over?label[3]<brace[1]&&brace[3]<body[1]:body[3]<brace[1]&&brace[3]<label[1]);
  assert.ok(Math.abs((brace[2]-brace[0])-(body[2]-body[0]))<100);
  assert.ok((await preview(expression,spacing(29,30))).height>p.height);
 }
 const p=await preview('\\underbrace{x_1+\\cdots+x_n}_{n}');
 // The original Windows pass A decoded the ellipsis differently from
 // pass C. Only its vertical dimensions are used as a layout reference.
 assert.deepEqual(size(p).slice(1),[28,12]);
});

test('The fraction denominator exports the native radical on the original 12 pt picture grid',async()=>{
 const p=await preview('\\frac{a+c}{\\sqrt{x^2+y^2}}');
 assert.deepEqual(size(p),[49,37,19]);
 const {vector,viewBox}=parseVectorSvg(p.svg);
 const {commands,matrix:[a,b,c,d,e,f]}=vector[3];
 assert.equal(commands.map(c=>c.op).join(''),'M'+'L'.repeat(10)+'Z');
 // Native WMF image1. Include the placement of the parent fraction and
 // the width of the radicand when measuring the final exported contour.
 const ref=[[94,922],[147,884],[229,1052],[324,560],[1464,560],[1464,579],[339,579],[239,1099],[220,1099],[126,912],[101,932]];
 for(const [i,[x,y]] of ref.entries()){
  const [u,v]=commands[i].values;
  const dx=(a*u+c*v+e-viewBox[0])*.384-x,dy=(b*u+d*v+f-viewBox[1])*.384-y;
  assert.ok(Math.max(Math.abs(dx),Math.abs(dy))<=8,'radical vertex '+i+' differs by more than a quarter point');
 }
});

test('Indexed roots reserve a native line, retain degree clearance and honour radical spacing',async()=>{
 const expr='\\sqrt[n]{1+x}',p=await preview(expr);
 assert.deepEqual(size(p),[34,18,14]);
 assert.ok((await preview(expr,spacing(20,40))).height>p.height);
 assert.ok((await preview(expr,spacing(21,40))).width>p.width);
 for(const fullSize of [6,10.5,12,24]){
  const parts=outlines(await preview(expr,{fullSize}));
  const root=ink(parts.slice(0,1)),body=ink(parts.slice(1,-1)),degree=ink(parts.slice(-1));
  assert.ok(degree[2]<body[0]&&body[2]<root[2]&&root[1]<body[1]&&root[3]>body[3]);
 }
});
