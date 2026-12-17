import test from 'node:test';
import assert from 'node:assert/strict';
import {makeNewOle} from '../src/new-formula.mjs';
import {renderNative} from '../src/font-renderer.mjs';
import {vectorInkBounds,vectorPdfRequest} from '../src/vector-pdf.mjs';

const tex=String.raw;
const pmatrix=tex`\begin{pmatrix}a&b\\c&d\end{pmatrix}`;
const identity=tex`\begin{bmatrix}1&0&0\\0&1&0\\0&0&1\end{bmatrix}`;
const divided=tex`\begin{array}{c|c}a&b\\\hline c&d\end{array}`;
const render=(latex,patch)=>renderNative(makeNewOle(latex,patch),{raster:false});
const pct=value=>({unit:'%',value});

test('Full-size matrices and nested fences track Windows MathType 7.8 geometry',async()=>{
 // passA, Times+Symbol 12 pt. Allow one point of font and grid variation.
 for(const [latex,width,height,baseline] of [
  [pmatrix,40,36,21],[identity,54,56,31],[divided,29,38,22],
  [tex`\begin{vmatrix}x_1&x_2\\y_1&y_2\end{vmatrix}`,41,38,22],
  [tex`f(x)=\begin{cases}x^2&x\ge 0\\-x&x<0\end{cases}`,96,38,22],
  [tex`\left[\frac{1}{1+\frac{1}{x}}\right]`,40,62,34],
  [tex`\left\{\left\|\frac{x}{y}\right\|\right\}`,32,38,22],
  [tex`\begin{aligned}x&=a+b\\[6pt]y&=c-d\end{aligned}`,48,40,23]
 ]){
  const p=await render(latex);
  assert.ok(Math.abs(p.width-width)<=1,latex+' width '+p.width);
  assert.ok(Math.abs(p.height-height)<=1,latex+' height '+p.height);
  assert.ok(Math.abs(p.height-p.depth-baseline)<=1,latex+' baseline '+(p.height-p.depth));
 }
});

test('Matrix row and column preferences affect only the corresponding axis',async()=>{
 for(const [latex,columns] of [[pmatrix,2],[identity,3],[divided,2]]){
  const base=await render(latex),wide=await render(latex,{spaces:{2:pct(150)}});
  assert.equal(wide.width-base.width,(columns-1)*6,latex);
  assert.equal(wide.height,base.height,latex);
 }
 const normal=await render(pmatrix),both=await render(pmatrix,{spaces:{1:pct(200),2:pct(150)}});
 assert.equal(both.width-normal.width,6);
 assert.equal(both.height-normal.height,6);
 const thick=await render(divided,{spaces:{27:pct(12)}});
 assert.equal(thick.width,(await render(divided)).width,'divider shares the existing column gap');
});

test('G29 moves the fence away from the body without changing stroke thickness',async()=>{
 for(const latex of [tex`\left|f^2\right|`,tex`\begin{Vmatrix}a&b\\f&g\end{Vmatrix}`]){
  const clearances=[];
  for(const percent of [10,50]){
   const p=await render(latex,{spaces:{29:pct(percent)}});
   const {vector}=vectorPdfRequest(p.svg,p.width,p.height);
   const [left,,right]=vectorInkBounds({vector:vector.slice(1,-1)});
   const start=vectorInkBounds({vector:[vector[0]]}),end=vectorInkBounds({vector:vector.slice(-1)});
   assert.ok(left>start[2]&&right<end[0],latex+' must clear the italic strokes');
   clearances.push([left-start[2],end[0]-right,start[2]-start[0]]);
  }
  const [a,b]=clearances;
  assert.ok(b[0]>a[0]+200&&b[1]>a[1]+200);
  assert.ok(Math.abs(a[2]-b[2])<.1);
 }
});

test('Script fences scale once with the line size, including around a larger Subsymbol',async()=>{
 for(const latex of [tex`x^{\left|\frac{x}{y}\right|}`,tex`x^{\left|\sum_i^n x_i\right|}`]){
  for(const percent of [58,100]){
   const p=await render(latex,{sizes:{1:pct(percent)}});
   const {vector}=vectorPdfRequest(p.svg,p.width,p.height);
   // Full 12 pt is 384 native units, Script 58% truncates to 222.
   const ratio=Math.trunc(384*percent/100)/384;
   for(const fence of [vector[1],vector.at(-1)]){
    assert.ok(Math.abs(fence.matrix[0]-ratio)<.001,latex+' at '+percent+'%');
   }
  }
 }
});

test('A single vector rule has caps but no miter join, including under unequal scaling',()=>{
 for(const [cap,expected] of [
  ['butt',[-8,-9,14,21]],['round',[-10,-15,16,27]],['square',[-14,-21,20,33]]
 ]){
  const svg='<svg viewBox="-20 -30 60 80"><line x1="0" y1="0" x2="3" y2="4" transform="scale(2,3)" stroke="black" stroke-width="10" stroke-linecap="'+cap+'"/></svg>';
  assert.deepEqual(vectorInkBounds(vectorPdfRequest(svg,60,80)),expected,cap);
 }
});
