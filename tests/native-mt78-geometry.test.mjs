import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {copyFile,mkdir,mkdtemp,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {MtefReader,characters} from '../src/native.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {renderNative} from '../src/font-renderer.mjs';
import {parseVectorSvg,vectorInkBounds} from '../src/vector-pdf.mjs';
import {windowsSymbol} from './helpers/math-font-profile.mjs';
import {localLegacyOptions} from './helpers/local-legacy-evidence.mjs';

const read=path=>JSON.parse(readFileSync(new URL('../'+path,import.meta.url)));
const render=(latex,patch)=>renderNative(makeNewOle(latex,patch),{raster:false});
const geometry=p=>[p.width,p.height,p.height-p.depth];
const items=p=>parseVectorSvg(p.svg).vector;
const ink=item=>vectorInkBounds({vector:[item]});
const percent=value=>({unit:'%',value});

test('Rebuilding rendering resources reproduces the shipped spacing tables byte for byte',async t=>{
 // Give the real generator an isolated output tree so a regression cannot rewrite the reference.
 const root=await mkdtemp(join(tmpdir(),'equationlab-spacing-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const script='scripts/build/build-rendering-resources.mjs',spacing='src/native-spacing-tables.json';
 await mkdir(join(root,'scripts/build'),{recursive:true});
 await mkdir(join(root,'src'));
 await copyFile(new URL('../'+script,import.meta.url),join(root,script));
 for(const dir of ['assets','node_modules','.build']){
  await symlink(new URL('../'+dir,import.meta.url),join(root,dir),'dir');
 }
 execFileSync(process.execPath,[script],{cwd:root});
 assert.equal(readFileSync(join(root,spacing),'utf8'),readFileSync(new URL('../'+spacing,import.meta.url),'utf8'));
});

test('Both spacing tables use the operator class for unary signs and EF07 in scripts',()=>{
 const {tables:[full,script]}=read('src/native-spacing-tables.json');
 for(const table of [full,script]){
  assert.equal(table.length,10);
  assert.deepEqual(table[3],table[2]);
  for(const row of table){
   assert.equal(row.length,10);
   assert.equal(row[3],row[2]);
  }
 }
 for(const operand of [0,1])for(const op of [4,5]){
  assert.equal(full[operand][op],op===4?3:4);
  assert.equal(script[operand][op],7);
  assert.equal(script[op][operand],7);
 }
});

test('Script and limit operators respond on both sides to G16 even at 100% Script size',async()=>{
 for(const [latex,first] of [['x_{ij}^{k+1}',1],['x_{i=1}',1],['\\sum_{i=1}^n i^2',1]]){
  for(const [size,expected] of [[58,17/32],[100,30/32]]){
   const gaps=async amount=>{
    const p=await render(latex,{sizes:{1:percent(size)},spaces:{16:percent(amount)}});
    const [a,b,c]=items(p).slice(first,first+3).map(g=>g.matrix[4]*p.fullSize/1000);
    return [b-a,c-b];
   };
   const base=await gaps(100),wide=await gaps(200);
   for(let i=0;i<2;i++)assert.ok(Math.abs(wide[i]-base[i]-expected)<.005,latex+' side '+i+' at '+size+'%');
  }
 }
});

test('Postfix primes share the letter with the subscript and clear tall script ink',async()=>{
 for(const latex of ['x_i',"x'_i","x_i'"]){
  const p=await render(latex);
  assert.deepEqual(geometry(p),[12,18,12],latex);
  const [base,...marks]=items(p).map(ink),sub=marks.pop();
  assert.ok(base[2]<sub[0]);
  for(const mark of marks)assert.ok(mark[3]<sub[1]&&mark[0]<sub[2],latex);
 }
 const tall=items(await render("x'_{\\frac{a}{b}}")).map(ink);
 assert.ok(tall.slice(2).every(box=>box[0]>tall[1][2]));
});

test('Assembled brackets add their own ink and G29 to the same fraction body',async()=>{
 const body=String.raw`\frac{1}{1+\frac{1}{x}}`;
 const [bare,bracketed,identity]=await Promise.all([
  render(body),render('\\left['+body+'\\right]'),
  render('\\begin{bmatrix}1&0&0\\\\0&1&0\\\\0&0&1\\end{bmatrix}')
 ]);
 assert.deepEqual(geometry(bare),[29,47,19]);
 assert.deepEqual(geometry(bracketed),[40,62,34]);
 assert.deepEqual(geometry(identity),[54,56,31]);
});

test('Binary operators before a rule count both facing bearings once',async()=>{
 for(const op of ['+','\\times ']){
  const p=await render('2'+op+'\\frac{r}{s}');
  const [digit,sign,...fraction]=items(p).map(ink);
  const rule=fraction.at(-1);
  for(const gap of [sign[0]-digit[2],rule[0]-sign[2]]){
   assert.ok(Math.abs(gap*p.fullSize/1000-84/32)<1/64,op+' gap '+gap);
  }
 }
});

test('A zero native rule still occupies the minimum vector grid unit',async()=>{
 const p=await render('\\frac{r}{s}',{spaces:{12:percent(0)}});
 const rule=ink(items(p).at(-1));
 assert.ok(Math.abs((rule[3]-rule[1])*p.fullSize/1000-1/32)<1/64);
});

test('Script fractions use the subordinate rule and clear the base letter',async()=>{
 const latex='x^{\\frac{a}{b}}',p=await render(latex);
 assert.deepEqual(geometry(p),[15,25,22]);
 const [,num,den,bar]=items(p).map(ink);
 assert.ok(num[3]<bar[1]&&bar[3]<den[1]&&den[3]<0);
 const rule=async index=>{
  const box=ink(items(await render(latex,{spaces:{[index]:percent(10)}})).at(-1));
  return box[3]-box[1];
 };
 assert.ok((await rule(13))>2*(await rule(12)));
});

test('Fixed bars preserve relation gaps and a binary plus between absolute values',async()=>{
 for(const [latex,target] of [['|x|+|y|',[49,16,11]],['P(y^*|x)',[46,18,13]],
  [String.raw`\mid x\mid+\mid y\mid`,[49,16,11]],[String.raw`P(y^*\mid x)`,[46,18,13]]]){
  const p=await render(latex);
  assert.deepEqual(geometry(p),target);
  assert.ok((await render(latex,{spaces:{16:percent(150)}})).width>p.width);
 }
});

test('Side and stacked integral limits use the line axis and native point space',async()=>{
 // The old pass A stream lost EF08. These are the native pass C measurements.
 for(const [style,target] of [['nolimits',[37,26,17]],['limits',[windowsSymbol?33:34,37,21]]]){
  const p=await render('\\int\\'+style+'_0^1 x^2\\,dx');
  assert.deepEqual(geometry(p),target);
  const [op,a,b,x]=items(p).map(ink);
  if(style==='limits')assert.ok(b[3]<op[1]&&op[3]<a[1]);
  assert.ok(Math.max(op[2],a[2],b[2])<x[0]);
 }
});

function distribution(values){
 const sorted=values.toSorted((a,b)=>a-b);
 return [.5,.9,1].map(q=>{
  const point=q*(sorted.length-1),index=Math.floor(point);
  return +(sorted[index]+(point-index)*(sorted[Math.ceil(point)]-sorted[index])).toFixed(2);
 });
}

// Match the original comparison's absolute percentages, relative to each
// Mac picture. Replay frozen OLE bytes so writer changes cannot move the sample.
function summarize(rows,key){
 const errors=rows.map(row=>{
  const [width,height,baseline]=row[key],[w,h,b]=row.win;
  const dw=Math.abs(width-w),dh=Math.abs(height-h);
  return [dw,100*dw/width,dh,100*dh/height,Math.abs(baseline-b)];
 });
 return errors[0].map((_,i)=>distribution(errors.map(row=>row[i])));
}

test('Windows 7.8 pass A geometry by category on the 66 intact pairs',localLegacyOptions,async t=>{
 assert.deepEqual(read('src/native-spacing-tables.json').tables,read('research/reference-rendering/native-spacing-tables.json').tables);
 const corpus=read('.local/mt78-parity/mac-corpus.json');
 const {passA}=read('.local/mt78-parity/win-from-windows.json');
 const windows=new Map(passA.map(row=>[row.id,row]));
 assert.equal(windows.size,80);
 const rows=[];
 for(const mac of corpus){
  const win=windows.get(mac.id);
  assert.ok(win,mac.id);
  if(!win.ok)continue;
  const parsed=new MtefReader(Buffer.from(win.mtefBase64,'base64')).read();
  if(characters(parsed).some(c=>c.code===0xfffd))continue;
  const p=await renderNative(Buffer.from(mac.oleBase64,'base64'),{raster:false,compactInline:false});
  assert.deepEqual(p.warnings,[],mac.id);
  assert.equal(win.baselineFromTopPt+win.baselineFromBottomPt,win.heightPt);
  rows.push({id:mac.id,before:[mac.widthPt,mac.heightPt,mac.baselinePt],after:geometry(p),
   win:[win.widthPt,win.heightPt,win.baselineFromTopPt]});
 }
 assert.equal(rows.length,66);
 const groups=Object.groupBy(rows,r=>r.id.split('-')[0]);
 assert.equal(Object.keys(groups).length,10);
 for(const [name,group] of Object.entries({all:rows,...groups})){
  const before=summarize(group,'before'),after=summarize(group,'after');
  t.diagnostic(JSON.stringify({name,n:group.length,before,after}));
  if(name==='all')for(let i=0;i<before.length;i++)assert.ok(after[i][1]<before[i][1],name+' P90 metric '+i);
 }
});
