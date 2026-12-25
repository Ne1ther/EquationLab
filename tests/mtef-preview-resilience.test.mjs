import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MtefReader,characters,editCharacters,inspectOle,makeOle,nativePreviewLatex,
  oleLatex,oleRenderLatex,patchRuler,replaceOleLatex,wrapNative,
} from '../src/native.mjs';
import {renderNative} from '../src/font-renderer.mjs';
import {createDocx,editDocx,editDocxBatch,inspectDocx,replaceDocxEquation} from '../src/document.mjs';
import {applyTypography,preflightTypography} from '../src/document-typography.mjs';
import {patchTypography} from '../src/typography-native.mjs';

const tex=String.raw;
const bytes=(...parts)=>Buffer.concat(parts.map(part=>Buffer.from(part)));
const comment=text=>{
  const payload=Buffer.from('Equation note\0'+text+'\0');
  const length=payload.length<255?[payload.length]:[255,payload.length&255,payload.length>>8];
  return bytes([102,...length],payload);
};
const charToken=n=>String.fromCharCode(n.code);
function records(nodes){return nodes.flatMap(n=>[n,...records(n.children??[])]);}
function change(ole,edits){
  const source=inspectOle(ole),data=edits.toSorted((a,b)=>b.at-a.at).reduce(
    (body,{at,end=at,raw})=>bytes(body.subarray(0,at),raw,body.subarray(end)),source.data,
  );
  const header=Buffer.from(source.header);header.writeUInt32LE(data.length,8);
  return wrapNative(bytes(header,data),ole);
}
function insert(ole,at,raw){return change(ole,[{at,raw}]);}
function all(ole){return records(inspectOle(ole).parsed.records);}
function rootChildren(ole){return inspectOle(ole).parsed.records.find(n=>n.type===1).children;}
function slots(node){return node.children.filter(n=>n.type===1);}
function visible(nodes){return nodes.filter(n=>n.type>=1&&n.type<=5);}
function renamed(ole,nodes,name){
  return change(ole,nodes.map((n,index)=>({at:n.codeOffset,end:n.codeOffset+2,raw:[name.charCodeAt(index),0]})));
}
async function rebuildLastLetter(ole){
  const canonical=oleLatex(ole);
  assert.deepEqual(replaceOleLatex(ole,canonical),ole);
  const exact=editCharacters(ole,{[all(ole).find(n=>n.code===122).codeOffset]:'w'});
  const changed=canonical.replace(/z(?=[^z]*$)/,'w');
  const edited=replaceOleLatex(ole,changed);
  const visual=async value=>{
    const {width,height,depth,svg}=await renderNative(value,{raster:false});
    return {width,height,depth,svg};
  };
  const preview=await visual(edited);
  assert.deepEqual(preview,await visual(exact));
  assert.equal(oleLatex(edited),oleLatex(exact));
  const rebuilt=replaceOleLatex(ole,changed+'+q');
  const nodes=visible(rootChildren(rebuilt));
  assert.equal(nodes.at(-1).code,113);
  return {nodes:nodes.slice(0,-2),svg:preview.svg};
}
function comments(ole){
  const {parsed,data}=inspectOle(ole);
  return records(parsed.records).filter(n=>n.type===102).map(n=>data.subarray(n.start,n.end));
}
const diagnostic=(code,recordType)=>({code,recordType});

for(const [formula,changed] of [
  ['z_0','q_0'],[tex`\mathbf{z}_0`,tex`\mathbf{q}_0`],[tex`\vec{z}_0`,tex`\vec{q}_0`],
]){
  test(`equation comments preserve preview and both edit modes for ${formula}`,async()=>{
    const clean=makeOle(formula),nodes=all(clean),source=inspectOle(clean);
    const root=source.parsed.records.find(n=>n.type===1);
    const base=nodes.find(n=>n.code===122),subscript=nodes.find(n=>n.type===3&&n.selector===27);
    const before=comment('document note'),beforeRoot=comment('after initial size');
    const nested=comment('z'.repeat(280)),slot=comment('slot comment'),afterRoot=comment('after root');
    const allComments=[before,beforeRoot,nested,slot,afterRoot];
    const ole=change(clean,[
      {at:source.parsed.headerEnd,raw:before},
      {at:root.start,raw:beforeRoot},
      {at:base.children?.[0]?.start??base.start,raw:nested},
      {at:subscript.children[0].start,raw:slot},
      {at:root.end,raw:afterRoot},
    ]);
    assert.deepEqual(comments(ole),allComments);
    assert.equal(oleLatex(ole),oleLatex(clean));
    assert.equal(nativePreviewLatex(inspectOle(ole).parsed),oleLatex(clean));
    assert.deepEqual(replaceOleLatex(ole,oleLatex(ole)),ole);
    assert.deepEqual((await renderNative(ole,{raster:false})).svg,(await renderNative(clean,{raster:false})).svg);

    const z=characters(inspectOle(ole).parsed).find(n=>n.char==='z');
    const exact=editCharacters(ole,{[z.offset]:'q'});
    assert.equal(oleLatex(exact),oleLatex(makeOle(changed)));
    assert.deepEqual(comments(exact),allComments);
    const native=inspectOle(ole).native,expected=Buffer.from(native);
    expected.writeUInt16LE(113,28+z.offset);
    assert.deepEqual(inspectOle(exact).native,expected);

    const rebuilt=replaceOleLatex(ole,changed);
    assert.equal(oleLatex(rebuilt),oleLatex(makeOle(changed)));
    assert.deepEqual(comments(rebuilt),[before,beforeRoot,afterRoot],'only nested annotations of the replaced expression are invalidated');
    const rebuiltRoot=inspectOle(rebuilt).parsed.records.filter(n=>n.type===1||n.type===10||n.type===102);
    assert.deepEqual(rebuiltRoot.map(n=>n.type),[102,10,102,1,102]);
    assert.deepEqual(comments(patchTypography(ole,{fullSize:14})),allComments);
  });
}

test('extension 100 and 199 are copyable when the math is complete and blocked on every write path',async()=>{
  const clean=makeOle('z_0'),slot=all(clean).find(n=>n.type===3);
  for(const type of [100,199]){
    const ole=insert(clean,slot.children[0].start,[type,4,0,255,6,12]);
    const parsed=inspectOle(ole).parsed,expected=diagnostic('native-extension',type),before=Buffer.from(ole);
    const z=characters(parsed).find(n=>n.char==='z');
    assert.throws(()=>oleLatex(ole),expected);
    assert.throws(()=>oleRenderLatex(ole,charToken),expected);
    assert.equal(nativePreviewLatex(parsed),'z_{0}');
    assert.equal(oleRenderLatex(ole,charToken,{allowUnknownExtensions:true}),'z_{0}');
    await assert.rejects(renderNative(ole,{raster:false}),expected);
    const preview=await renderNative(ole,{allowUnknownExtensions:true});
    assert.ok(preview.width>1&&preview.height>1&&preview.png.length>100);
    assert.throws(()=>replaceOleLatex(ole,'q_0'),expected);
    assert.throws(()=>editCharacters(ole,{[z.offset]:'q'}),expected);
    assert.throws(()=>patchTypography(ole,{fullSize:18}),expected);
    assert.throws(()=>patchRuler(ole,[{position:200,type:0}]),expected);
    assert.deepEqual(editCharacters(ole,{[z.offset]:'z'}),before);
    assert.deepEqual(patchTypography(ole,{fullSize:12}),before);
    assert.deepEqual(patchRuler(ole,[]),before);
    assert.deepEqual(ole,before);
  }
});

test('length framing protects unknown payloads from structural interpretation',()=>{
  assert.throws(()=>new MtefReader([102,255,1,1,65]).record(),/MTEF length/);
  for(const type of [20,21,22,99]){
    assert.throws(()=>new MtefReader([type,0,0]).record(),diagnostic('native-record',type));
  }
  const ole=makeOle('z_0'),root=all(ole).find(n=>n.type===1);
  const invalidRuler=change(ole,[{at:root.start+1,end:root.start+2,raw:[2,102,0]}]);
  assert.throws(()=>inspectOle(invalidRuler),diagnostic('native-record',7));
});

test('zero nudge options on structures and embellishments preserve math and canonical edits',async()=>{
  const clean=makeOle(tex`\begin{gathered}\vec{z}_0\\\begin{matrix}\frac{a}{b}\end{matrix}\end{gathered}`);
  const nodes=all(clean),types=new Set();
  const edits=nodes.filter(n=>{
    if(n.type<1||n.type>6||types.has(n.type))return false;
    types.add(n.type);
    return true;
  }).map(n=>({at:n.start+1,end:n.start+2,raw:[n.options|8,128,128,0,0,0,0]}));
  assert.equal(types.size,6);
  const ole=change(clean,edits);
  assert.deepEqual(all(ole).filter(n=>n.nudge).map(n=>n.nudge),Array.from({length:6},()=>[0,0]));
  assert.equal(oleLatex(ole),oleLatex(clean));
  assert.deepEqual(replaceOleLatex(ole,oleLatex(ole)),ole);
  assert.equal(oleLatex(replaceOleLatex(ole,'q_0')),'q_{0}');
  assert.equal((await renderNative(ole,{raster:false})).svg,(await renderNative(clean,{raster:false})).svg);
});

test('real nudges and size changes are copyable but structural rewrites remain protected',async()=>{
  const clean=makeOle('z_0'),nodes=all(clean);
  for(const n of [nodes.find(n=>n.type===1),nodes.find(n=>n.type===3),nodes.find(n=>n.code===122)]){
    const nudge=change(clean,[{at:n.start+1,end:n.start+2,raw:[n.options|8,127,130]}]);
    assert.deepEqual(all(nudge).find(n=>n.nudge).nudge,[-1,2]);
    assert.throws(()=>replaceOleLatex(nudge,'q_0'),diagnostic('native-layout',n.type));
    assert.equal(nativePreviewLatex(inspectOle(nudge).parsed),'z_{0}');
    const preview=await renderNative(nudge,{raster:false});
    assert.match(preview.svg,/data-equation-nudge="-1,2"/);
  }
  const z=nodes.find(n=>n.code===122);
  const size=insert(clean,z.start,[9,101,0,2]);
  assert.throws(()=>replaceOleLatex(size,'q_0'),diagnostic('native-layout',9));
  assert.equal(nativePreviewLatex(inspectOle(size).parsed),'z_{0}');
  assert.ok((await renderNative(size,{raster:false})).width>0);
});

test('no-op SIZE, SUB2, SUBSYM and empty ruler records do not block valid slots',async()=>{
  const clean=makeOle('z_0'),nodes=all(clean);
  const z=nodes.find(n=>n.code===122),subscript=nodes.find(n=>n.type===3);
  const ole=change(clean,[
    {at:z.start,raw:[7,0,12,14,9,0,128]},
    {at:subscript.children[0].start,raw:[7,0,9,1,128]},
  ]);
  assert.equal(oleLatex(ole),'z_{0}');
  assert.deepEqual(replaceOleLatex(ole,'z_{0}'),ole);
  assert.equal((await renderNative(ole,{raster:false})).svg,(await renderNative(clean,{raster:false})).svg);

  const standalone=insert(clean,z.start,[7,1,0,32,0]);
  assert.throws(()=>oleLatex(standalone),diagnostic('native-layout',7));
  assert.equal(nativePreviewLatex(inspectOle(standalone).parsed),'z_{0}');
  assert.throws(()=>oleRenderLatex(standalone,charToken),diagnostic('native-layout',7));
});

test('matrix cells and pile rows accept intervening size, font and RGB records',async()=>{
  for(const [formula,type] of [
    [tex`\begin{matrix}a&b\end{matrix}`,5],
    [tex`\begin{gathered}a\\b\end{gathered}`,4],
  ]){
    const clean=makeOle(formula),owner=all(clean).find(n=>n.type===type);
    const raw=[8,1,0,12,14,16,0,232,3,0,0,0,0,15,1];
    const ole=insert(clean,owner.children[0].start,raw);
    assert.match(oleLatex(ole),/\\textcolor\{#ff0000\}\{a\}/);
    assert.match((await renderNative(ole,{raster:false})).svg,/#ff0000/i);
    assert.deepEqual(replaceOleLatex(ole,oleLatex(ole)),ole);
  }
});

test('unused color definitions preserve their index and do not poison preview',async()=>{
  const clean=makeOle('z'),z=all(clean).find(n=>n.code===122);
  const cmyk=[16,1,232,3,0,0,0,0,0,0],rgb=[16,4,232,3,0,0,0,0,82,101,100,0];
  const ole=insert(clean,z.start,bytes(cmyk,rgb,[15,2]));
  assert.equal(oleLatex(ole),tex`\textcolor{#ff0000}{z}`);
  assert.match((await renderNative(ole,{raster:false})).svg,/#ff0000/i);
  const used=insert(clean,z.start,bytes(cmyk,[15,1]));
  assert.equal(oleLatex(used),tex`\mtcmyk{1000}{0}{0}{0}{z}`);
  assert.match((await renderNative(used,{raster:false})).svg,/#00ffff/i);
  const invalid=insert(clean,z.start,bytes([16,1,233,3,0,0,0,0,0,0],[15,1]));
  assert.throws(()=>oleLatex(invalid),diagnostic('native-unsupported',16));
  await assert.rejects(renderNative(invalid,{raster:false}),diagnostic('native-unsupported',16));
});

test('a damaged color reference or unsupported layout leaves neighboring DOCX formulas readable',async()=>{
  const {zip,objects:[colorRow,layoutRow,normalRow]}=await inspectDocx(await createDocx([
    {latex:'q'},{latex:'n'},{latex:'z_0'},
  ]));
  const q=all(colorRow.ole).find(n=>n.code===113),n=all(layoutRow.ole).find(n=>n.code===110);
  const badColor=insert(colorRow.ole,q.start,[15,200]);
  const nudge=change(layoutRow.ole,[{at:n.start+1,end:n.start+2,raw:[n.options|8,129,128]}]);
  zip.file(colorRow.path,badColor);
  zip.file(layoutRow.path,nudge);
  const original=await zip.file(colorRow.imagePath).async('nodebuffer');
  const source=await zip.generateAsync({type:'nodebuffer'});

  const result=await inspectDocx(source);
  const [color,layout,normal]=result.objects;
  assert.deepEqual(color.previewIssue,diagnostic('native-unsupported',15));
  assert.equal(color.latex,undefined);
  assert.equal(color.previewLatex,undefined);
  assert.equal(color.characters[0].char,'q');
  assert.deepEqual(color.ole,badColor);
  assert.deepEqual(await result.zip.file(color.imagePath).async('nodebuffer'),original);
  await assert.rejects(replaceDocxEquation(source,color.index,'r'),diagnostic('native-unsupported',15));

  assert.deepEqual(layout.previewIssue,diagnostic('native-layout',2));
  assert.equal(layout.previewLatex,'n');
  assert.equal(layout.characters[0].char,'n');
  assert.equal(normal.latex,'z_{0}');
  assert.equal(normal.nativeSha256,normalRow.nativeSha256);
});

test('empty lines and empty piles stay visually empty',()=>{
  const clean=makeOle('z'),root=all(clean).find(n=>n.type===1);
  for(const raw of [[1,0,0],[1,1],[4,0,2,1,0],[4,0,2,1,...comment('empty'),0]]){
    const ole=change(clean,[{at:root.start,end:root.end,raw}]);
    assert.equal(oleLatex(ole),'');
    assert.equal(oleRenderLatex(ole,charToken),'');
    assert.deepEqual(replaceOleLatex(ole,''),ole);
  }
});

test('unexpected data in hidden arrow, division and Dirac slots blocks structural edits',()=>{
  for(const [formula,selector] of [
    [tex`\xrightarrow{z}`,14],[tex`\mtdoublearrow{5}{z}{}`,14],
    [tex`\enclose{longdiv}{z}`,26],[tex`\bra{z}`,30],
  ]){
    const clean=makeOle(formula),template=all(clean).find(n=>n.type===3&&n.selector===selector);
    const hidden=template.children.find(n=>n.type===1&&(n.options&1));
    const ole=change(clean,[{at:hidden.start,end:hidden.end,raw:[1,0,2,0,131,120,0,0]}]);
    const expected={...diagnostic('native-unsupported',3),templateSelector:selector,templateVariation:template.variation};
    assert.throws(()=>replaceOleLatex(ole,'q'),expected);
    assert.throws(()=>nativePreviewLatex(inspectOle(ole).parsed),expected);
    assert.throws(()=>oleRenderLatex(ole,charToken),expected);
  }
});

test('horizontal fence, arc and Dirac templates protect custom decoration glyphs',()=>{
  const fixtures=[
    [tex`\underbrace{x}_{n}`,24,[0xfe38]],[tex`\overbrace{x}^{n}`,24,[0xfe37]],
    [tex`\underbracket{x}_{n}`,25,[0xec0c]],[tex`\overbracket{x}^{n}`,25,[0xec0d]],
    [tex`\bra{x}`,30,[0x2329,0xec07]],[tex`\ket{y}`,30,[0xec07,0x232a]],
    [tex`\braket{x|y}`,30,[0x2329,0xec07,0x232a]],[tex`\overparen{x}`,34,[0x2322]],
  ];
  for(const [latex,selector,codes] of fixtures){
    const clean=makeOle(latex),n=all(clean).find(n=>n.type===3&&n.selector===selector);
    const glyphs=n.children.filter(n=>n.type===2);
    assert.deepEqual(glyphs.map(n=>n.code),codes);
    const canonical=oleLatex(clean);
    assert.deepEqual(replaceOleLatex(clean,canonical),clean);
    assert.equal(oleLatex(replaceOleLatex(clean,latex.replace(/[xy]/,'z'))),oleLatex(makeOle(latex.replace(/[xy]/,'z'))));
    for(const glyph of glyphs){
      const custom=change(clean,[{at:glyph.codeOffset,end:glyph.codeOffset+2,raw:[0x92,0x21]}]);
      const expected={...diagnostic('native-unsupported',3),templateSelector:selector,templateVariation:n.variation};
      assert.throws(()=>replaceOleLatex(custom,'z'),expected);
      assert.throws(()=>oleRenderLatex(custom,charToken),expected);
      assert.deepEqual(inspectOle(custom).data.subarray(glyph.codeOffset,glyph.codeOffset+2),Buffer.from([0x92,0x21]));
    }
  }
});

test('vector templates protect a custom decoration face with an otherwise known MTCode',()=>{
  const clean=makeOle(tex`\vec{z+w}`),vector=all(clean).find(n=>n.type===3&&n.selector===31);
  const mark=vector.children.find(n=>n.type===2);
  assert.equal(mark.code,0x20d7);
  assert.equal(mark.typeface,22);
  const custom=change(clean,[{at:mark.codeOffset-1,end:mark.codeOffset,raw:[128+3]}]);
  const expected={...diagnostic('native-unsupported',3),templateSelector:31,templateVariation:2};
  assert.throws(()=>replaceOleLatex(custom,tex`\vec{z+x}`),expected);
  assert.throws(()=>oleRenderLatex(custom,charToken),expected);
  assert.equal(all(custom).find(n=>n.type===2&&n.code===0x20d7).typeface,3);
  assert.equal(all(replaceOleLatex(clean,tex`\vec{z+x}`)).find(n=>n.type===2&&n.code===0x20d7).typeface,22);
});

test('explicit native fence alignment stays copyable but is not reset by an edit',async()=>{
  const clean=makeOle(tex`\left(\frac{z}{w}\right)`),fence=all(clean).find(n=>n.type===3&&n.selector===1);
  for(const mode of [1,2]){
    const fixed=change(clean,[{at:fence.start+4,end:fence.start+5,raw:[mode]}]);
    const expected={...diagnostic('native-layout',3),templateSelector:1,templateVariation:3};
    assert.throws(()=>replaceOleLatex(fixed,tex`\left(\frac{y}{w}\right)`),expected);
    const copy=nativePreviewLatex(inspectOle(fixed).parsed);
    assert.equal(copy,oleLatex(clean));
    assert.deepEqual(replaceOleLatex(fixed,copy),fixed);
    assert.ok((await renderNative(fixed,{raster:false})).width>1);
  }
});

test('effective local logical sizes are protected while equivalent states stay editable',async()=>{
  const clean=makeOle('z_0'),nodes=all(clean);
  for(const [target,wire,type] of [
    [nodes.find(n=>n.code===122),[12],12],
    [nodes.find(n=>n.code===122),[9,2,128],9],
    [nodes.find(n=>n.code===48),[12],12],
  ]){
    const scaled=insert(clean,target.start,wire),expected=diagnostic('native-layout',type);
    assert.throws(()=>oleLatex(scaled),expected);
    assert.equal(nativePreviewLatex(inspectOle(scaled).parsed),'z_{0}');
    assert.deepEqual(replaceOleLatex(scaled,'z_{0}'),scaled);
    assert.throws(()=>replaceOleLatex(scaled,'w_0'),expected);
    assert.notEqual((await renderNative(scaled,{raster:false})).svg,(await renderNative(clean,{raster:false})).svg);
  }
  const ordinary=makeOle('z_{a_1}'),subsubscript=all(ordinary).find(n=>n.code===49);
  const equivalent=insert(ordinary,subsubscript.start,[9,2,128]);
  assert.equal(oleLatex(equivalent),oleLatex(ordinary));
  assert.equal(oleLatex(replaceOleLatex(equivalent,'r_{a_1}')),'r_{a_{1}}');
});

test('summation and product rebuilds preserve the main slot and its following siblings',async()=>{
  const fixtures=[
    [tex`\sum\nolimits_{i_0}^{n}`,16,48],
    [tex`\sum`,16,64],
    [tex`\sum_{i_0}`,16,80],
    [tex`\sum_{i_0}^{n}`,16,112],
    [tex`\prod_{i_0}^{n}`,17,112],
  ];
  for(const [head,selector,variation] of fixtures){
    const seed=makeOle(head+' x+z_1'),[op,plus]=visible(rootChildren(seed));
    const [main]=slots(op);
    for(const empty of [true,false]){
      const edits=[{at:plus.start,end:plus.end,raw:[]}];
      if(empty)edits.push({at:main.start,end:main.end,raw:[1,1]});
      const ole=change(seed,edits);
      const {nodes:[rebuilt,following,script]}=await rebuildLastLetter(ole);
      assert.equal(rebuilt.selector,selector);
      assert.equal(rebuilt.variation,variation);
      assert.deepEqual(slots(rebuilt)[0].children.filter(n=>n.type===2).map(charToken),empty?[]:['x']);
      assert.equal(following.code,119,'the edited letter stays outside the large operator');
      assert.equal(script.selector,27,'the edited letter keeps its sibling subscript');
    }
  }
  const power=makeOle(tex`{\sum{x}}^2+z`);
  const {nodes:[op,sup]}=await rebuildLastLetter(power);
  assert.equal(op.selector,16);
  assert.equal(sup.selector,28,'the power on a completed operator stays outside its main slot');
});

test('ordinary min and max keep function characters and right scripts while native limits stay stacked',async()=>{
  for(const name of ['min','max']){
    for(const script of ['', '_{i_0}']){
      const seed=makeOle(tex`\sin`+script+' z');
      const ole=renamed(seed,visible(rootChildren(seed)).slice(0,3),name);
      const {nodes:rebuilt,svg}=await rebuildLastLetter(ole);
      assert.equal(rebuilt.slice(0,3).map(charToken).join(''),name);
      assert.ok(rebuilt.slice(0,3).every(n=>n.type===2&&n.typeface===2));
      assert.deepEqual(rebuilt.slice(3).map(n=>n.selector??n.code),script?[27,119]:[119]);
      assert.doesNotMatch(svg,/data-mml-node="munder"/);
      if(script)assert.match(svg,/data-mml-node="msub"/);
    }

    const seed=makeOle(tex`\lim_{i_0}z`),[limit]=visible(rootChildren(seed));
    const ole=renamed(seed,slots(limit)[0].children,name);
    const {nodes:[rebuilt,following],svg}=await rebuildLastLetter(ole);
    assert.equal(rebuilt.selector,23);
    assert.equal(rebuilt.variation,16);
    assert.equal(slots(rebuilt)[0].children.filter(n=>n.type===2).map(charToken).join(''),name);
    assert.equal(following.code,119);
    assert.match(svg,/data-mml-node="munder"/);
  }
});

test('local size overrides survive byte edits and still lock structural changes',async()=>{
  const seed=makeOle(tex`\sum_{i_0}^{n}x+z_1`),[op,plus,z]=visible(rootChildren(seed));
  const [,lower]=slots(op);
  const [nested]=lower.children.filter(n=>n.type===3),[subsub]=slots(nested);
  const glyph=op.children.find(n=>n.type===2);
  const ordinary=change(seed,[
    {at:plus.start,end:plus.end,raw:[13,10,10]},
    {at:lower.start,raw:[10,13,11,11]},
    {at:subsub.start,raw:[11,12,12]},
    {at:glyph.start,raw:[10,11,14,13,9,3,128]},
  ]);
  const {nodes}=await rebuildLastLetter(ordinary);
  assert.equal(nodes[1].code,119);

  const ordinaryNodes=all(ordinary);
  for(const [code,raw] of [
    [z.code,[12]],
    [glyph.code,[12]],
    [glyph.code,[9,2,128]],
    [z.code,[9,101,32,3]],
    [z.code,[9,0,160]],
  ]){
    const target=ordinaryNodes.find(n=>n.code===code);
    const overridden=insert(ordinary,target.start,raw);
    const expected=diagnostic('native-layout',raw[0]);
    assert.throws(()=>oleLatex(overridden),expected);
    const offset=all(overridden).find(n=>n.code===122).codeOffset;
    const changed=editCharacters(overridden,{[offset]:'w'}),targetBytes=Buffer.from(inspectOle(overridden).native);
    targetBytes.writeUInt16LE(119,28+offset);
    assert.deepEqual(inspectOle(changed).native,targetBytes);
    assert.throws(()=>replaceOleLatex(overridden,oleLatex(ordinary).replace(/z(?=[^z]*$)/,'w')),expected);
  }
});

test('logical sizes follow operator slots even when the direct glyph is written first',()=>{
  const clean=makeOle(tex`\sum_{i_0}^{n}{x}z_1`),[op]=visible(rootChildren(clean));
  const [main]=slots(op),glyph=op.children.at(-1),mark=op.children.at(-2);
  const glyphBytes=inspectOle(clean).data.subarray(glyph.start,glyph.end);
  const withGlyphSize=size=>change(clean,[
    {at:main.start,raw:bytes([size],glyphBytes,[10])},
    {at:mark.start,end:glyph.end,raw:[]},
  ]);
  const equivalent=withGlyphSize(13),latex=oleLatex(clean);
  assert.equal(oleLatex(equivalent),latex);
  assert.equal(oleLatex(replaceOleLatex(equivalent,latex+'+q')),latex+'+q');
  assert.throws(()=>oleLatex(withGlyphSize(12)),diagnostic('native-layout',12));
});

test('independent ink and native character overrides on large-operator glyphs block editing',async()=>{
  const red=[16,0,232,3,0,0,0,0,15,1],expected=diagnostic('native-layout',2);
  for(const [command,selector] of [['int',15],['sum',16],['prod',17]]){
    const clean=makeOle(`\\${command}_{i}{x}`),[op]=visible(rootChildren(clean));
    const [main]=slots(op),glyph=op.children.at(-1),mark=op.children.at(-2);
    const wire=inspectOle(clean).data.subarray(glyph.start,glyph.end);
    const colored=change(clean,[
      {at:main.start,raw:bytes(red,[13],wire,[15,0,10])},
      {at:mark.start,end:glyph.end,raw:[]},
    ]);
    const fontOverride=change(clean,[{at:glyph.start+2,end:glyph.start+3,raw:[128+7]}]);
    const positionOverride=change(clean,[{at:glyph.start,end:glyph.end,raw:bytes([2,4],wire.subarray(2,5),[0x41])}]);
    assert.equal(op.selector,selector);
    assert.match((await renderNative(colored,{raster:false})).svg,/#ff0000/);
    for(const protectedOle of [colored,fontOverride,positionOverride]){
      const copy=nativePreviewLatex(inspectOle(protectedOle).parsed);
      assert.throws(()=>oleLatex(protectedOle),expected);
      assert.deepEqual(replaceOleLatex(protectedOle,copy),protectedOle);
      assert.throws(()=>replaceOleLatex(protectedOle,copy.replace('{x}','{w}')),expected);
      const x=all(protectedOle).find(n=>n.code===120);
      assert.throws(()=>editCharacters(protectedOle,{[x.codeOffset]:'w'}),expected);
    }
    const whole=makeOle(`\\textcolor{#ff0000}{\\${command}_{i}{x}}`);
    const edited=replaceOleLatex(whole,oleLatex(whole).replace('{x}','{w}')+'+z');
    assert.match((await renderNative(edited,{raster:false})).svg,/#ff0000/);
  }
});

test('large-operator constructors complete upper-only variants with a legal empty lower slot',()=>{
  for(const [command,selector,low] of [['int',15,1],['sum',16,0],['prod',17,0],['coprod',18,0],['bigcup',19,0],['bigcap',20,0]]){
    for(const [placement,limitBits] of [['limits',0x70],['nolimits',0x30]]){
      const ole=makeOle(`\\${command}\\${placement}^{n}{x}`),[operator]=visible(rootChildren(ole));
      assert.equal(operator.selector,selector);
      assert.equal(operator.variation,low|limitBits,`${command}/${placement}`);
      const [main,lower,upper]=slots(operator);
      assert.equal(main.children.find(n=>n.type===2).code,120);
      assert.ok(lower.options&1,'the wire representation has an empty lower slot');
      assert.equal(upper.children.find(n=>n.type===2).code,110);
    }
    const bare=makeOle(`\\${command}\\limits{x}`),[operator]=visible(rootChildren(bare));
    assert.equal(operator.variation,selector===16?0x40:low,`unbounded ${command}`);
  }
});

test('nested operator glyphs follow the native symbol size mask at SUB and SUB2',()=>{
  for(const [command,selector] of [['int',15],['sum',16],['prod',17]]){
    for(const [wrap,expected] of [[body=>`a_{${body}}+z`,14],[body=>`a_{b_{${body}}}+z`,12]]){
      const clean=makeOle(wrap(`\\${command}_{i}{x}`));
      const operator=all(clean).find(n=>n.type===3&&n.selector===selector),marker=operator.children.at(-2);
      const original=change(clean,[{at:marker.start,end:marker.end,raw:[expected]}]);
      const latex=oleLatex(original);
      assert.deepEqual(replaceOleLatex(original,latex),original);
      assert.equal(marker.type,expected,`native ${command} constructor`);
      const edited=replaceOleLatex(original,latex.replace('x','w')+'+q');
      const saved=all(edited).find(n=>n.type===3&&n.selector===selector);
      assert.equal(saved.children.at(-2).type,expected,`rebuilt ${command} glyph`);
      assert.equal(slots(saved)[0].children.find(n=>n.type===2).code,119);
      const overridden=change(original,[{at:marker.start,end:marker.end,raw:[9,3,128]}]);
      assert.throws(()=>oleLatex(overridden),diagnostic('native-layout',9));
    }
  }
});

test('the 0.7.12 nested sum remains editable and uses current sizes on structural rebuild',()=>{
  const seed=makeOle('z'),root=inspectOle(seed).parsed.records.find(n=>n.type===1);
  // Formula LINE from ba29f4c makeOle('a_{\\sum_i{x}}+z'), excluding the
  // unchanged preference prefix and following stream terminator.
  const wire=Buffer.from('0100020083610003001b00000b010003001050000b01000200837800000c010002008369000001010d0200861122000b000101000a0200862b000200837a0000','hex');
  const source=change(seed,[{at:root.start,end:root.end,raw:wire}]);
  const latex=oleLatex(source);
  assert.equal(latex,tex`a_{\sum\limits_{i}{x}}+z`);
  assert.deepEqual(replaceOleLatex(source,latex),source);
  const markers=ole=>all(ole).filter(n=>n.type===3&&n.selector===16).map(n=>n.children.at(-2).type);
  assert.deepEqual(markers(source),[13]);
  const z=all(source).find(n=>n.code===122);
  const exact=editCharacters(source,{[z.codeOffset]:'w'});
  assert.deepEqual(markers(exact),[13]);
  assert.deepEqual(replaceOleLatex(source,latex.replace('+z','+w')),exact);
  const rebuilt=replaceOleLatex(source,tex`b_{\sum_i{y}}+`+latex);
  assert.deepEqual(markers(rebuilt),[14,14],'all rebuilt glyphs use the contextual SUBSYM default');
  assert.equal(oleLatex(rebuilt),tex`b_{\sum\limits_{i}{y}}+a_{\sum\limits_{i}{x}}+z`);
});

test('an explicit SYM override after a nested operator default keeps the equation read-only',async()=>{
  const clean=makeOle(tex`a_{\sum_i{x}}+z`);
  const operator=all(clean).find(n=>n.type===3&&n.selector===16);
  const [defaultSize,glyph]=operator.children.slice(-2);
  assert.deepEqual([defaultSize.type,glyph.type],[14,2]);
  const overridden=insert(clean,glyph.start,[13]);
  const latex=nativePreviewLatex(inspectOle(overridden).parsed),preview=await renderNative(overridden,{raster:false});
  const locked=diagnostic('native-layout',13);
  assert.ok(preview.width>(await renderNative(clean,{raster:false})).width);
  assert.throws(()=>oleLatex(overridden),locked);
  assert.throws(()=>replaceOleLatex(overridden,latex.replace('+z','+{z}')),locked);
  const saved=replaceOleLatex(overridden,latex);
  assert.deepEqual(saved,overridden);
  assert.equal((await renderNative(saved,{raster:false})).width,preview.width);
});

test('a native Symbol-positioned sum cannot use the legacy nested SYM allowance',()=>{
  const clean=makeOle(tex`a_{\sum_i{x}}+z`);
  const operator=all(clean).find(n=>n.type===3&&n.selector===16);
  const [defaultSize,glyph]=operator.children.slice(-2);
  const symbolGlyph=[2,4,0x86,0x11,0x22,0xe5];
  const positioned=change(clean,[{at:glyph.start,end:glyph.end,raw:symbolGlyph}]);
  assert.equal(oleLatex(positioned),oleLatex(clean));

  const overridden=change(clean,[{at:defaultSize.start,end:glyph.end,raw:[13,...symbolGlyph]}]);
  const latex=nativePreviewLatex(inspectOle(overridden).parsed),locked=diagnostic('native-layout',13);
  assert.throws(()=>oleLatex(overridden),locked);
  assert.throws(()=>replaceOleLatex(overridden,latex.replace('+z','+{z}')),locked);
  assert.deepEqual(replaceOleLatex(overridden,latex),overridden);
});

test('a glyph-only edit through LaTeX preserves the source punctuation outline and spacing',async()=>{
  const clean=makeOle('f(x,z_1)'),punctuation=all(clean).filter(n=>[40,41,44].includes(n.code));
  const original=change(clean,punctuation.map(n=>({at:n.start+2,end:n.start+3,raw:[130]})));
  const exact=editCharacters(original,{[all(original).find(n=>n.code===122).codeOffset]:'w'});
  const edited=replaceOleLatex(original,'f(x,w_1)');
  assert.deepEqual(edited,exact,'the native edit retains the function-face punctuation');
  const preview=await renderNative(edited,{raster:false});
  assert.equal(preview.width,(await renderNative(exact,{raster:false})).width);
});

test('effective sizes of integral and summation glyphs cannot disappear during rebuild',async()=>{
  for(const [fn,selector,code] of [['int',15,0x222b],['sum',16,0x2211]]){
    const latex='\\'+fn+'_0^1 z',clean=makeOle(latex);
    const op=all(clean).find(n=>n.type===3&&n.selector===selector),mark=op.children.find(n=>n.code===code);
    const scaled=insert(clean,mark.start,[12]),expected=diagnostic('native-layout',12);
    const copy=nativePreviewLatex(inspectOle(scaled).parsed);
    assert.equal(copy,oleLatex(clean));
    assert.throws(()=>replaceOleLatex(scaled,latex.replace('z','w')),expected);
    assert.deepEqual(replaceOleLatex(scaled,copy),scaled);
    assert.notEqual((await renderNative(scaled,{raster:false})).svg,(await renderNative(clean,{raster:false})).svg);
  }

  const original=makeOle(tex`\iint z`),n=all(original).find(n=>n.type===3&&n.selector===15);
  const [first,second]=n.children.filter(n=>n.code===0x222b);
  const legacy=change(original,[
    {at:all(original).find(c=>c.type===10).start,raw:[17,5,...Buffer.from('Cambria Math\0'),8,5,0]},
    {at:first.start,end:second.end,raw:[2,0,127,0x2c,0x22]},
  ]);
  assert.equal(oleLatex(original),oleLatex(legacy),'the two equal-size native integral pieces match the legacy compound glyph');
  assert.deepEqual(replaceOleLatex(legacy,oleLatex(legacy)),legacy);
  assert.deepEqual(all(replaceOleLatex(legacy,oleLatex(legacy)+'+1')).filter(n=>n.selector===15)[0].children.filter(n=>n.type===2).map(n=>n.code),[0x222b,0x222b]);
  assert.equal(oleLatex(replaceOleLatex(original,tex`\iint w`)),oleLatex(makeOle(tex`\iint w`)));
  const differing=insert(original,second.start,[12]);
  assert.throws(()=>oleLatex(differing),diagnostic('native-layout',12));
});

test('a size record before the second matrix cell cannot disappear when the first cell changes',async()=>{
  const latex=tex`\begin{matrix}a&b\end{matrix}`,clean=makeOle(latex);
  const matrix=all(clean).find(record=>record.type===5);
  const second=matrix.children.filter(record=>record.type===1)[1];
  for(const size of [[12],[9,2,128]]){
    const scaled=insert(clean,second.start,size);
    assert.throws(()=>replaceOleLatex(scaled,tex`\begin{matrix}c&b\end{matrix}`),diagnostic('native-layout',size[0]));
    assert.notEqual((await renderNative(scaled,{raster:false})).svg,(await renderNative(clean,{raster:false})).svg);
  }
});

test('a local pile ruler stays in native layout while explicit aligned row spacing round-trips cleanly',async()=>{
  const clean=makeOle(tex`\frac{\begin{gathered}ab\\cd\end{gathered}}{z}`),pile=all(clean).find(n=>n.type===4);
  const afterA=all(clean).find(n=>n.code===97).end,afterC=all(clean).find(n=>n.code===99).end;
  const tab=[2,4,151,9,0,9],ruler=[7,1,0,0,3];
  const ruled=change(clean,[{at:pile.start+1,end:pile.start+2,raw:[2]},{at:pile.start+4,raw:ruler},{at:afterA,raw:tab},{at:afterC,raw:tab}]);
  const ruledDiagnostic=diagnostic('native-layout',7);
  assert.throws(()=>replaceOleLatex(ruled,'z'),ruledDiagnostic);
  assert.match(nativePreviewLatex(inspectOle(ruled).parsed),/a&b/);
  assert.ok((await renderNative(ruled,{raster:false})).width>1);
  const unruled=change(clean,[{at:afterA,raw:tab},{at:afterC,raw:tab}]);
  assert.throws(()=>replaceOleLatex(unruled,'z'),ruledDiagnostic);

  const aligned=makeOle(tex`\begin{aligned}a&=b\\c&=d\end{aligned}`),secondLine=all(aligned).find(n=>n.type===4).children.filter(n=>n.type===1)[1];
  const spaced=change(aligned,[{at:secondLine.start+1,end:secondLine.start+2,raw:[4,64,0]}]);
  assert.equal(oleLatex(spaced),tex`\begin{aligned}a&=b\\[2bp]c&=d\end{aligned}`);
  assert.deepEqual(inspectOle(replaceOleLatex(spaced,oleLatex(spaced))).native,inspectOle(spaced).native);
  assert.ok((await renderNative(spaced,{raster:false})).height>1);
});

test('a native prime with its own color keeps its native preview in read-only mode',async()=>{
  const clean=makeOle("z'"),prime=all(clean).find(n=>n.type===6);
  const colored=change(clean,[{at:prime.start,raw:[16,0,232,3,0,0,0,0,15,1]},{at:prime.end,raw:[15,0]}]);
  assert.throws(()=>replaceOleLatex(colored,'z'),diagnostic('native-layout',6));
  const copy=nativePreviewLatex(inspectOle(colored).parsed);
  assert.equal(copy,oleLatex(clean));
  assert.deepEqual(replaceOleLatex(colored,copy),colored);
  assert.match((await renderNative(colored,{raster:false})).svg,/#ff0000/);
  const whole=makeOle(tex`\textcolor{#ff0000}{z'}`);
  assert.equal(oleLatex(replaceOleLatex(whole,tex`\textcolor{#ff0000}{w'}`)),oleLatex(makeOle(tex`\textcolor{#ff0000}{w'}`)));
});

test('a red native hat on a black letter is protected without fabricating a preview',async()=>{
  const clean=makeOle(tex`\hat{z}`),hat=all(clean).find(n=>n.type===6);
  assert.equal(hat.embellishment,9);
  const colored=change(clean,[{at:hat.start,raw:[16,0,232,3,0,0,0,0,15,1]},{at:hat.end,raw:[15,0]}]);
  const expected=diagnostic('native-layout',6),copy=nativePreviewLatex(inspectOle(colored).parsed);
  assert.equal(copy,oleLatex(clean));
  assert.deepEqual(replaceOleLatex(colored,copy),colored);
  assert.throws(()=>replaceOleLatex(colored,tex`\hat{w}`),expected);
  await assert.rejects(renderNative(colored,{raster:false}),expected);
  assert.equal(oleLatex(makeOle(tex`\textcolor{#ff0000}{\hat{z}}`)),tex`\textcolor{#ff0000}{\hat{z}}`);
});

test('nudged formulas allow byte edits and typography but reject rebuilds and ruler changes',async()=>{
  const {zip,objects:[ordinary,source]}=await inspectDocx(await createDocx([{latex:'q'},{latex:'z'}]));
  const z=all(source.ole).find(n=>n.code===122);
  const protectedOle=change(source.ole,[{at:z.start+1,end:z.start+2,raw:[8,129,128]}]);
  const offset=characters(inspectOle(protectedOle).parsed)[0].offset;
  const expected=diagnostic('native-layout',2);
  const tabs=[{position:320,type:0}];
  const preserved=editCharacters(protectedOle,{[offset]:'v'});
  assert.deepEqual(all(preserved).find(n=>n.code===118).nudge,[1,0]);
  assert.throws(()=>patchRuler(protectedOle,tabs),expected);
  const styled=patchTypography(protectedOle,{fullSize:18});
  assert.deepEqual(all(styled).find(n=>n.code===122).nudge,[1,0]);
  assert.deepEqual(editCharacters(protectedOle,{[offset]:'z'}),protectedOle);
  assert.deepEqual(patchRuler(protectedOle,[]),protectedOle);
  assert.deepEqual(patchTypography(protectedOle,{fullSize:12}),protectedOle);
  assert.deepEqual(replaceOleLatex(protectedOle,'z'),protectedOle);
  assert.throws(()=>replaceOleLatex(protectedOle,'z',()=>makeOle('v')),expected);
  zip.file(source.path,protectedOle);
  const input=await zip.generateAsync({type:'nodebuffer'});
  const {objects:[,protectedObject]}=await inspectDocx(input);

  const edited=await inspectDocx(await editDocx(input,source.index,{[offset]:'v'}));
  assert.deepEqual(edited.objects[1].ole,preserved);
  assert.deepEqual(await editDocx(input,source.index,{[offset]:'z'}),input);
  assert.deepEqual(await replaceDocxEquation(input,source.index,'z'),input);
  const normalEdit={index:ordinary.index,expectedNativeSha256:ordinary.nativeSha256,latex:'w'};
  const protectedEdit={index:source.index,expectedNativeSha256:protectedObject.nativeSha256};
  for(const [edit,output] of [[{replacements:{[offset]:'v'}},preserved],[{typography:{fullSize:18}},styled]]){
    const batch=await editDocxBatch(input,[normalEdit,{...protectedEdit,...edit}]);
    assert.deepEqual((await inspectDocx(batch.bytes)).objects[1].ole,output);
  }
  for(const edit of [{latex:'v'},{ruler:tabs}]){
    await assert.rejects(editDocxBatch(input,[normalEdit,{...protectedEdit,...edit}]),expected);
  }
  const noOp=await editDocxBatch(input,[{...protectedEdit,latex:'z'}]);
  assert.deepEqual(noOp.bytes,input);
  assert.equal(noOp.results[0].status,'unchanged');
  assert.equal((await inspectDocx(input)).objects[0].latex,'q');

  const plan=await preflightTypography(input,{typography:{fullSize:18}});
  assert.deepEqual(plan.targets.map(row=>row.status),['ready','ready']);
  const changed=await inspectDocx((await applyTypography(input,plan)).buffer);
  assert.deepEqual(changed.objects[1].ole,styled);
  assert.equal(changed.objects[0].typography.sizes[0].value,'18');
});
