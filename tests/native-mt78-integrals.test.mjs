import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {characters,inspectOle,nativeLatex,oleLatex,parseNative,wrapNative} from '../src/native.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {editFormulaOle,patchTypography} from '../src/typography-native.mjs';
import {publicEquationLatex} from '../src/public-latex.mjs';
import {localLegacyOptions} from './helpers/local-legacy-evidence.mjs';

function integral(ole){
  const {parsed}=inspectOle(ole);
  return parsed.records.find(n=>n.type===1).children.find(n=>n.selector===15);
}
function decoration(ole){
  const t=integral(ole),glyphs=t.children.filter(n=>n.type===2);
  return [t.variation,t.templateOptions,...glyphs.map(n=>[n.typeface,n.code,n.fontPosition,n.fontPositionSize])];
}
function roundTrip(ole){
  const latex=nativeLatex(parseNative(inspectOle(ole).native).parsed);
  const edited=editFormulaOle(ole,{latex:latex+'+1'});
  assert.equal(oleLatex(edited),latex+'+1');
  const restored=editFormulaOle(edited,{latex});
  assert.equal(oleLatex(restored),latex);
  return [edited,restored];
}

test('MathType 7.8 OP-06 and OP-07 use the native Symbol and MT Extra decoration bytes',()=>{
  const stroke='0204862b22f2';
  for(const [command,low,wire] of [
    ['iint',2,stroke.repeat(2)],['iiint',3,stroke.repeat(3)],['oint',5,'02048b11eed1'+stroke],
    ['oiint',6,'02048b12eed2'+stroke.repeat(2)],['oiiint',7,'02048b13eed3'+stroke.repeat(3)],
    ['varointclockwise',9,'02048b01ee6a'+stroke],['ointctrclockwise',13,'02048b00ee69'+stroke],
  ]){
    const latex='\\'+command+'_{C}{\\vec{F}\\cdot d\\vec{r}}',ole=makeNewOle(latex);
    assert.equal(oleLatex(ole),latex);
    for(const item of [ole,...roundTrip(ole)]){
      const t=integral(item),first=t.children.find(c=>c.type===13);
      assert.deepEqual([t.variation,t.templateOptions],[16+low,0]);
      assert.equal(inspectOle(item).data.subarray(first.start,t.end).toString('hex'),'0d'+wire+'00');
    }
  }
});

test('Double and triple integral bounds survive native and public TeX without U+222C/U+222D',()=>{
  for(const [command,count,literal] of [['iint',2,'∬'],['iiint',3,'∭']]){
    for(const [placement,limits] of [['','_{D}'],['\\limits','_{D}^{E}'],['\\nolimits','_{D}^{E}']]){
      const latex='\\'+command+placement+limits+'{x}',ole=makeNewOle(latex);
      assert.deepEqual(makeNewOle(literal+placement+limits+'{x}'),ole);
      assert.equal(publicEquationLatex(oleLatex(ole)),latex);
      for(const item of [ole,...roundTrip(ole)]){
        const chars=characters(inspectOle(item).parsed).filter(c=>[0x222b,0x222c,0x222d].includes(c.code));
        assert.deepEqual(chars.map(c=>[c.code,c.fontPosition]),Array(count).fill([0x222b,0xf2]));
      }
    }
  }
});

test('Symbol position F2 follows the active encoding of the integral stroke',()=>{
  const ole=makeNewOle('\\oint_C x');
  const changed=patchTypography(ole,{styles:{6:{font:'Times New Roman'}}});
  assert.deepEqual(decoration(changed).slice(2),[[11,0xee11,0xd1,1],[6,0x222b,undefined,undefined]]);
  assert.deepEqual(decoration(patchTypography(changed,{styles:{6:{font:'Symbol'}}})),decoration(ole));
});

test('The tmINTEG variation recovers a 7.8 replacement glyph only at the verified MT Extra position',()=>{
  const original=makeNewOle('\\iint_D x'),t=integral(original),glyphs=t.children.filter(n=>n.type===2);
  const {data,header}=inspectOle(original);
  function damaged(position){
    const body=Buffer.concat([data.subarray(0,glyphs[0].start),Buffer.from([2,4,139,0xfd,0xff,position]),data.subarray(glyphs[1].end)]);
    header.writeUInt32LE(body.length,8);
    return wrapNative(Buffer.concat([header,body]));
  }
  const source=damaged(0x6e),latex=oleLatex(source);
  assert.equal(latex,oleLatex(original));
  assert.deepEqual(editFormulaOle(source,{latex}),source);
  for(const result of roundTrip(source))assert.deepEqual(decoration(result),decoration(original));
  assert.throws(()=>oleLatex(damaged(0x6f)),/Custom large-operator glyph/);
});

test('Expanded integral overlays retain their exact MT Extra positions and reject mismatches',()=>{
  for(const [letter,code,position] of [['N',0xee11,0xd1],['Q',0xee12,0xd2],['T',0xee13,0xd3],['W',0xee00,0x69],['Z',0xee01,0x6a]]){
    const ole=makeNewOle('\\mtint'+letter+'{1}{x}{C}{}');
    for(const item of [ole,...roundTrip(ole)])assert.deepEqual(decoration(item)[2],[11,code,position,1]);
    const {native}=inspectOle(ole),overlay=integral(ole).children.find(n=>n.typeface===11);
    native[28+overlay.fontPositionOffset]^=1;
    assert.throws(()=>oleLatex(wrapNative(native)),{code:'native-layout',recordType:2});
  }
});

test('All 27 archived Windows API integral streams retain their variation, options and positioned glyphs',localLegacyOptions,()=>{
  const base=new URL('../output/integral-runtime-20261016/api-full-reopen-render/',import.meta.url);
  const {cases}=JSON.parse(readFileSync(new URL('result.json',base)));
  assert.equal(cases.length,27);
  const {header}=inspectOle(makeNewOle('x'));
  for(const item of cases){
    const data=readFileSync(new URL(item.outputFile,base));
    assert.equal(createHash('sha256').update(data).digest('hex'),item.outputSHA256);
    header.writeUInt32LE(data.length,8);
    const original=wrapNative(Buffer.concat([header,data]));
    for(const rebuilt of roundTrip(original))assert.deepEqual(decoration(rebuilt),decoration(original),item.id);
  }
});
