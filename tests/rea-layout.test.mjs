import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {characters, inspectOle, oleLatex, replaceOleLatex, wrapNative} from '../src/native.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {mathFontPosition} from '../src/legacy-glyphs.mjs';
import {renderNative} from '../src/font-renderer.mjs';
import {parseVectorSvg, vectorInkBounds} from '../src/vector-pdf.mjs';
import {localLegacyOptions} from './helpers/local-legacy-evidence.mjs';

const draw = (latex, patch) => renderNative(makeNewOle(latex,patch), {raster:false});
const pct = value => ({unit:'%',value});
const items = preview => parseVectorSvg(preview.svg).vector;
// Nested SVG scale matrices serialize to three decimal places. Allow
// less than half a native unit, including on a doubled two-em space.
const near = (a,b) => assert.ok(Math.abs(a-b)<1/64, a+' vs '+b);

test('Explicit EF spaces use the Function probe and G17 once, even in a subordinate line', async()=>{
  for(const [prefix,suffix,advance] of [['','',96],['z^{','}',55],['z_{j^{','}}',40]]){
    const offset = async (space,value) => {
      const preview = await draw(prefix+'p'+space+' q'+suffix,{spaces:{17:pct(value)}});
      const [p,q] = items(preview).slice(-2);
      return (q.matrix[4]-p.matrix[4])*preview.fullSize/1000;
    };
    const origin = await offset('',100);
    for(const [name,coefficient] of [['thinspace',16],[':',22],[';',27],['quad',100],['qquad',200]]){
      const a = Math.trunc(advance*coefficient*4/100)/32;
      near(await offset('\\'+name,100)-origin,a);
      near(await offset('\\'+name,200)-origin,2*a);
    }
    near(await offset('\\,',200)-origin,1);
  }
  const relative = async value=>{
    const [,plus,q]=items(await draw('p+\\,q',{spaces:{16:pct(value)}}));
    return (q.matrix[4]-plus.matrix[4])*12/1000;
  };
  near(await relative(100),await relative(200));
});

test('The native rule uses integral halves and a separate subordinate thickness',async()=>{
  const p = await draw('\\frac{\\frac{r}{s}}{t}',{spaces:{12:{unit:'pt',value:19/32},13:{unit:'pt',value:9/32}}});
  const rules=items(p).filter(g=>g.commands.length<=6).map(g=>vectorInkBounds({vector:[g]}));
  assert.equal(rules.length,2);
  for(const [i,n] of [9,19].entries())near((rules[i][3]-rules[i][1])*p.fullSize/1000,n/32);
  const even = await draw('\\frac{r}{s}',{spaces:{12:{unit:'pt',value:18/32}}});
  const other=vectorInkBounds({vector:[items(even).at(-1)]});
  near(rules[1][1]*p.fullSize/1000,other[1]*even.fullSize/1000);
});

test('MT Extra extended positions survive independent structural edits',async()=>{
  const ole=makeNewOle(String.raw`\mp\simeq\ll\gg\odot\circ\parallel\triangle\square\because\mapsto\updownarrow`);
  const expected=[0x6d,0x3b,0x3d,0x3f,0x65,0x6f,0x50,0x56,0x57,0x51,0x61,0x62];
  for(const source of [ole, replaceOleLatex(ole,oleLatex(ole)+'+r')]){
    const chars=characters(inspectOle(source).parsed).filter(c=>c.typeface===11);
    assert.deepEqual(chars.map(c=>c.fontPosition),expected);
    assert.deepEqual((await renderNative(source,{raster:false})).warnings,[]);
  }
});

test('Reconstruct multiple integral strokes from the template with no limits or a single limit',async()=>{
  for(const [name,count] of [['iint',2],['iiint',3]])for(const suffix of ['','_{B}','^{T}']){
    const source=makeNewOle('\\'+name+suffix+'{g(t)}');
    const {parsed,header,data}=inspectOle(source);
    const template=parsed.records.find(n=>n.type===1).children.find(n=>n.selector===15);
    const normal=await renderNative(source,{raster:false});
    assert.equal(normal.svg.match(/data-c="222B"/g)?.length,count);
    if(suffix==='^{T}'){
      // An upper limit uses the four-slot custom operator, with no
      // selector-15 variation from which to recover a lost count.
      assert.ok(parsed.records.find(n=>n.type===1).children.some(n=>n.selector===21));
      continue;
    }
    const decor=template.children.filter(n=>n.type===2);
    const legacy=Buffer.concat([data.subarray(0,decor[0].start),Buffer.from([2,0,134,0x2a+count,0x22]),data.subarray(decor.at(-1).end)]);
    header.writeUInt32LE(legacy.length,8);
    const input=wrapNative(Buffer.concat([header,legacy])),before=Buffer.from(input);
    const p=await renderNative(input,{raster:false});
    assert.deepEqual(input,before);
    assert.deepEqual(p.warnings,[]);
    assert.ok(p.width>0&&p.height>p.depth);
    assert.equal(p.svg.match(/data-c="222B"/g)?.length,count);
    assert.deepEqual([p.width,p.height,p.depth],[normal.width,normal.height,normal.depth]);
  }
});

test('The installed PE agrees with both spacing tables and all declared legacy slots',localLegacyOptions,()=>{
  const pe=readFileSync(new URL('../.local/vendor-artifacts/7.8.0.0/mathtype.ex_',import.meta.url));
  assert.equal(createHash('sha256').update(pe).digest('hex'),'184106e41d84699ef2c5409621d1b4a4633e4e5f9c26a12bcf0659f876adfeb6');
  const {tables}=JSON.parse(readFileSync(new URL('../src/native-spacing-tables.json',import.meta.url)));
  for(const [index,offset] of [0x53e674,0x53e6f4].entries()){
    for(let i=1;i<=10;i++)for(let j=1;j<=10;j++)assert.equal(pe[offset+11*i+j]+1,tables[index][i-1][j-1]);
  }
  for(const [font,offset] of [['Symbol',0x543860],['MT Extra',0x543a20]]){
    for(let code=0;code<65536;code++){
      const position=mathFontPosition(font,code);
      if(position!==undefined)assert.equal(pe.readUInt16LE(offset+(position-32)*2),code,font+' '+position);
    }
  }
});
