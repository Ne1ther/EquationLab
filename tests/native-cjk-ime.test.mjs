import test from 'node:test';
import assert from 'node:assert/strict';
import {makeNewOle} from '../src/new-formula.mjs';
import {oleLatex,replaceOleLatex,inspectOle,characters,wrapNative} from '../src/native.mjs';
import {renderNative,nativePdf} from '../src/font-renderer.mjs';
import {createDocx,inspectDocx,replaceDocxEquation} from '../src/document.mjs';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {patchTypography,readTypography} from '../src/typography-native.mjs';
import {windowsSymbol} from './helpers/math-font-profile.mjs';

function nativeFont(parsed,character){
 const definitions=parsed.records.filter(n=>n.type===17);
 const style=character.typeface<0
   ?parsed.records.filter(n=>n.type===8)[-character.typeface-1]
   :parsed.records.find(n=>n.type===18).styles[character.typeface-1];
 return definitions[style.font-1].name;
}

function assertOutline(svg,character){
 const code=character.charCodeAt(0).toString(16).toUpperCase();
 assert.match(svg,new RegExp(`<path[^>]+id="[^"]*-${code}"[^>]+d="[^"]+"`));
}

// Generated inputs only; supplementary-plane characters and emoji are outside this regression.
for(const [label,latex,chars] of [
 ['raw mixed','x中','中'],['raw Chinese','中文','中文'],
 ['fraction',String.raw`\frac{中文}{x中}`,'中文中'],
 ['text and symbols',String.raw`\text{中文}+x+\alpha+\sum`,'中文'],
 ['Chinese annotation and star',String.raw`\text{其中 } x^* > 0`,'其中']
]) test(`BMP Chinese ${label} validates, previews, and survives DOCX no-op and rebuild`,async()=>{
 const validation=await desktopRequest({action:'validate',payload:{previewOnly:true,latex}});
 assert.ok(validation.nativeBytes>0);assert.deepEqual(validation.warnings,[]);
 const ole=makeNewOle(latex),before=Buffer.from(ole),decoded=oleLatex(ole);
 assert.equal([...decoded].filter(c=>/\p{Script=Han}/u.test(c)).join(''),chars);
 const {parsed}=inspectOle(ole);
 assert.ok(!parsed.records.some(r=>r.type===17&&r.name==='Arial Unicode MS'));
 for(const char of characters(parsed).filter(c=>chars.includes(c.char))){
  assert.equal(nativeFont(parsed,char),'SimSun');
  assert.equal(char.encoding,'WinAllCodePages');
  assert.equal(char.fontPosition,undefined);
 }
 const preview=await renderNative(ole,{raster:false});assert.deepEqual(preview.warnings,[]);
 assert.ok(preview.faces.some(f=>f.font==='SimSun'&&!/LastResort/i.test(f.postscript)));
 assert.doesNotMatch(preview.svg,/<text\b/);
 for(const char of new Set(chars))assertOutline(preview.svg,char);
 assert.ok(preview.width>0&&preview.height>0);assert.ok((await nativePdf(ole)).pdf);
 if(label==='text and symbols'){
  assert.ok(preview.faces.some(f=>f.font==='Times New Roman'));
  assert.ok(preview.faces.some(f=>f.font==='Symbol'));
  assert.match(decoded,/\\alpha/);assert.match(decoded,/\\sum/);
 }
 assert.deepEqual(replaceOleLatex(ole,decoded),before);
 const doc=await createDocx([{ole}]),opened=await inspectDocx(doc);
 assert.equal(opened.objects.length,1);assert.equal(opened.objects[0].previewError,undefined);
 assert.deepEqual(opened.objects[0].ole,before);
 const noop=await inspectDocx(await replaceDocxEquation(doc,0,opened.objects[0].latex));
 assert.deepEqual(noop.objects[0].ole,before);
 const rebuilt=await inspectDocx(await replaceDocxEquation(doc,0,opened.objects[0].latex+String.raw`+\sqrt{z}`));
 assert.equal([...rebuilt.objects[0].latex].filter(c=>/\p{Script=Han}/u.test(c)).join(''),chars);
 assert.match(rebuilt.objects[0].latex,/\\sqrt\{z\}/);assert.notDeepEqual(rebuilt.objects[0].ole,before);
 assert.deepEqual((await renderNative(rebuilt.objects[0].ole,{raster:false})).warnings,[]);
 assert.deepEqual(ole,before);
});

for(const [latex,expected] of [
 [String.raw`\text{日本語の例}+`+'カナ',[['日本語の例カナ','Yu Gothic','WinAllCodePages']]],
 ['한글+\\text{한글漢字}',[['한글漢字','Malgun Gothic','WinAllCodePages']]],
 [String.raw`\text{Łḗ€☃}`,[['Łḗ€','Segoe UI','WinAllBasicCodePages'],['☃','Segoe UI Symbol','WinAllBasicCodePages']]]
])test(`Windows text fonts encode BMP characters and render actual Mac outlines for ${latex}`,async()=>{
 const before=makeNewOle(latex),canonical=oleLatex(before),rebuilt=replaceOleLatex(before,canonical+'+x');
 assert.deepEqual(replaceOleLatex(before,canonical),before);
 for(const ole of [before,rebuilt]){
  const {parsed}=inspectOle(ole),chars=characters(parsed);
  assert.equal(parsed.records.filter(r=>r.type===17&&r.name==='Arial Unicode MS').length,0);
  const preview=await renderNative(ole,{raster:false});
  assert.deepEqual(preview.warnings,[]);
  assert.doesNotMatch(preview.svg,/<text\b/);
  for(const [run,font,encoding] of expected){
   const matching=chars.filter(c=>run.includes(c.char));
   assert.ok(matching.length>=run.length);
   for(const c of matching){
    assert.equal(nativeFont(parsed,c),font);
    assert.equal(c.encoding,encoding);
    assert.equal(c.fontPosition,undefined);
    assertOutline(preview.svg,c.char);
   }
  }
 }
});

test('East Asian Text preferences can select Windows families or explicitly retain Arial Unicode MS',async()=>{
 const latex=String.raw`\text{中文}+x`,baseline=makeNewOle('x');
 for(const font of ['Arial Unicode MS','SimSun']){
  const newOle=makeNewOle(latex,{styles:{12:{font}}});
  const {parsed}=inspectOle(newOle),preference=readTypography(newOle).styles[11];
  assert.equal(preference.font,font);
  assert.equal(parsed.records.filter(r=>r.type===19)[preference.encoding-5].name,'WinAllCodePages');
  const cjk=characters(parsed).filter(c=>/[中文]/u.test(c.char));
  assert.equal(cjk.length,2);
  assert.ok(cjk.every(c=>c.typeface===12&&nativeFont(parsed,c)===font));
  assert.deepEqual((await renderNative(newOle,{raster:false})).warnings,[]);
  assert.deepEqual(replaceOleLatex(newOle,oleLatex(newOle)),newOle);
  assert.equal(readTypography(replaceOleLatex(newOle,oleLatex(newOle)+'+1')).styles[11].font,font);
 }
 const updated=patchTypography(baseline,{styles:{1:{font:'Arial Unicode MS'}}});
 const source=replaceOleLatex(updated,latex),{parsed}=inspectOle(source);
 assert.ok(characters(parsed).filter(c=>/[中文]/u.test(c.char)).every(c=>c.typeface===1&&nativeFont(parsed,c)==='Arial Unicode MS'));
});

for(const [font,bits] of [['Arial Unicode MS',1],['Yu Gothic',2],['Arial',0]])
 test(`East Asian Text with ${font} style ${bits} reopens, renders, and retains the document style`,async()=>{
  const ole=makeNewOle(String.raw`\text{中文}`,{styles:{12:{font,style:bits}}});
  const canonical=oleLatex(ole);
  assert.equal(canonical,String.raw`\text{中文}`);
  const saved=(await inspectDocx(await createDocx([{ole}]))).objects[0];
  assert.equal(saved.latex,canonical);
  assert.deepEqual(saved.ole,ole);
  assert.deepEqual(replaceOleLatex(saved.ole,canonical),ole);
  const rebuilt=replaceOleLatex(saved.ole,canonical+'+1');
  for(const source of [saved.ole,rebuilt]){
   const pref=readTypography(source).styles[11],{parsed}=inspectOle(source),chars=characters(parsed).slice(0,2);
   assert.equal(pref.font,font);
   assert.equal(pref.style,bits);
   assert.ok(chars.every(c=>c.typeface===12&&nativeFont(parsed,c)===font));
   const preview=await renderNative(source,{raster:false});
   assert.deepEqual(preview.warnings,[]);
   assertOutline(preview.svg,'中');assertOutline(preview.svg,'文');
  }
  if(font==='Arial'){
   // A cached East Asian fallback must not satisfy an explicit math-face
   // lookup of the same Arial glyph. Simulate that binding in imported bytes.
   const math=makeNewOle(String.raw`\mathsf{x}`),{parsed,native}=inspectOle(math);
   native.writeUInt16LE(0x4e2d,28+characters(parsed)[0].offset);
   await assert.rejects(renderNative(wrapNative(native,math),{raster:false}),/U\+4e2d/);
  }
 });

test('Dingbat text preserves Segoe UI Symbol and renders actual Mac outlines',async()=>{
 const ole=makeNewOle(String.raw`\text{✦❖}`),{parsed}=inspectOle(ole);
 const chars=characters(parsed);
 assert.equal(chars.map(c=>c.char).join(''),'✦❖');
 assert.ok(chars.every(c=>nativeFont(parsed,c)==='Segoe UI Symbol'&&c.fontPosition===undefined));
 const preview=await renderNative(ole,{raster:false});
 assert.deepEqual(preview.warnings,[]);
 assertOutline(preview.svg,'✦');assertOutline(preview.svg,'❖');
 assert.deepEqual(replaceOleLatex(ole,oleLatex(ole)),ole);
});

for(const [text,han,font] of [['日Aの','日','Yu Gothic'],['한 日','日','Malgun Gothic']])
 test(`Text run ${text} retains its Han font after structural editing`,async()=>{
  const latex=`\\text{${text}}`,original=makeNewOle(latex),canonical=oleLatex(original);
  assert.equal(canonical,latex);
  for(const ole of [original,replaceOleLatex(original,canonical+'+1')]){
   const {parsed}=inspectOle(ole),character=characters(parsed).find(c=>c.char===han);
   assert.equal(nativeFont(parsed,character),font);
   assert.equal(character.encoding,'WinAllCodePages');
   assertOutline((await renderNative(ole,{raster:false})).svg,han);
  }
 });

test('Adjacent Japanese and Korean text runs retain their distinct Han fonts after editing',async()=>{
 const latex=String.raw`\text{日本語の例}\text{한 日}`,original=makeNewOle(latex),canonical=oleLatex(original);
 assert.equal(canonical,latex);
 assert.deepEqual(replaceOleLatex(original,canonical),original);
 for(const ole of [original,replaceOleLatex(original,canonical+'+1')]){
  const {parsed}=inspectOle(ole),han=characters(parsed).filter(c=>c.char==='日');
  assert.deepEqual(han.map(c=>nativeFont(parsed,c)),['Yu Gothic','Malgun Gothic']);
  assert.deepEqual(han.map(c=>c.encoding),['WinAllCodePages','WinAllCodePages']);
  assertOutline((await renderNative(ole,{raster:false})).svg,'日');
 }
});

test('Literal thin space stays in Japanese text while TeX math spacing stays separate',async()=>{
 const text='日\u2009の',latex=`\\text{${text}}`,original=makeNewOle(latex),canonical=oleLatex(original);
 assert.equal(canonical,latex);
 assert.deepEqual(replaceOleLatex(original,canonical),original);
 for(const ole of [original,replaceOleLatex(original,canonical+'+1')]){
  const {parsed}=inspectOle(ole),chars=characters(parsed).slice(0,3);
  assert.equal(chars.map(c=>c.char).join(''),text);
  assert.deepEqual(chars.map(c=>nativeFont(parsed,c)),['Yu Gothic','Segoe UI','Yu Gothic']);
  assertOutline((await renderNative(ole,{raster:false})).svg,'日');
 }
 const mathSpacing=String.raw`\text{日}\,\text{の}`;
 assert.equal(oleLatex(makeNewOle(mathSpacing)),mathSpacing);
});

for(const latex of [String.raw`\text{✓}+\checkmark+x^*`,String.raw`\checkmark+\text{✓}+x^*`])
 test(`Text and math checkmarks remain distinct for ${latex}`,async()=>{
  const original=makeNewOle(latex),typography={styles:{6:{font:'Segoe UI Symbol'}}};
  for(const [source,symbolFont] of [[original,'Symbol'],[patchTypography(original,typography),'Segoe UI Symbol'],[makeNewOle(latex,typography),'Segoe UI Symbol']]){
   const canonical=oleLatex(source);
   assert.equal(canonical,latex.replace('\\checkmark','\\checkmark ').replace('x^*',String.raw`x^{\ast }`));
   assert.deepEqual(replaceOleLatex(source,canonical),source);
   for(const ole of [source,replaceOleLatex(source,canonical+'+1')]){
    const {parsed}=inspectOle(ole),chars=characters(parsed),marks=chars.filter(c=>c.code===0x2713);
    assert.deepEqual(marks.map(c=>c.encoding),latex.startsWith('\\text')
      ?['WinAllCodePages','WinAllBasicCodePages']:['WinAllBasicCodePages','WinAllCodePages']);
    assert.ok(marks.every(c=>nativeFont(parsed,c)==='Segoe UI Symbol'));
    const operators=chars.filter(c=>c.code===0x2217||c.char==='+');
    assert.ok(operators.every(c=>c.typeface===6&&nativeFont(parsed,c)===symbolFont));
    assert.equal(chars.find(c=>c.code===0x2217).fontPosition,symbolFont==='Symbol'?0x2a:undefined);
    assert.ok(operators.every(c=>c.encoding===(symbolFont==='Symbol'?'Symbol':'WinAllBasicCodePages')));
    const preview=await renderNative(ole,{raster:false});
    assert.deepEqual(preview.warnings,[]);
    assertOutline(preview.svg,'✓');assertOutline(preview.svg,'∗');
   }
  }
 });

test('Patching the Symbol slot when only the text checkmark face exists uses the math encoding',()=>{
 const original=makeNewOle(String.raw`\text{✓}+x^*`);
 const updated=patchTypography(original,{styles:{6:{font:'Segoe UI Symbol'}}});
 const {parsed}=inspectOle(updated),chars=characters(parsed);
 assert.equal(oleLatex(updated),String.raw`\text{✓}+x^{\ast }`);
 assert.equal(chars.find(c=>c.code===0x2713).encoding,'WinAllCodePages');
 const star=chars.find(c=>c.code===0x2217);
 assert.equal(star.encoding,'WinAllBasicCodePages');
 assert.equal(star.fontPosition,undefined);
});

test('No-op DOCX save preserves an imported local Arial Unicode MS FONT_DEF and preview',async()=>{
 const modern=makeNewOle(String.raw`\text{中文}+x`),{parsed,data,header}=inspectOle(modern);
 const definition=parsed.records.find(r=>r.type===17&&r.name==='SimSun');
 const legacy=Buffer.concat([data.subarray(0,definition.start),Buffer.from([17,5]),Buffer.from('Arial Unicode MS\0'),data.subarray(definition.end)]);
 const legacyHeader=Buffer.from(header);legacyHeader.writeUInt32LE(legacy.length,8);
 const ole=wrapNative(Buffer.concat([legacyHeader,legacy]),modern);
 assert.ok(characters(inspectOle(ole).parsed).filter(c=>/[中文]/u.test(c.char)).every(c=>c.typeface<0&&c.encoding==='WinAllBasicCodePages'));
 const preview=await renderNative(ole,{raster:false});
 assertOutline(preview.svg,'中');assertOutline(preview.svg,'文');
 const doc=await createDocx([{ole}]);
 const saved=await inspectDocx(await replaceDocxEquation(doc,0,oleLatex(ole)));
 assert.deepEqual(saved.objects[0].ole,ole);
});

test('ASCII text, variables, Greek and mathematical symbols retain their native faces',async()=>{
 const ole=makeNewOle(String.raw`\text{Hello}+x+\alpha+\sum`),preview=await renderNative(ole,{raster:false});
 assert.deepEqual(preview.warnings,[]);
 assert.ok(preview.faces.some(f=>f.font==='Times New Roman'&&f.style===0&&f.postscript==='TimesNewRomanPSMT'));
 assert.ok(preview.faces.some(f=>f.font==='Times New Roman'&&f.style===2&&f.postscript==='TimesNewRomanPS-ItalicMT'));
 for(const style of [0,2]){
  const face=preview.faces.find(f=>f.font==='Symbol'&&f.style===style);
  assert.equal(face?.postscript,windowsSymbol?'SymbolMT':'Symbol');
  assert.equal(face.syntheticItalic,style===2);
 }
 assert.ok(!preview.faces.some(f=>f.font==='Arial Unicode MS'));
 const decoded=oleLatex(ole);for(const char of 'Hello')assert.ok(decoded.includes(`\\text{${char}}`));
 assert.match(decoded,/\\alpha/);assert.match(decoded,/\\sum/);
});

// The selected faces have no Chinese glyph on this host. Keep the rejection
// explicit: silently changing the author's requested family is data loss.
for(const [command,family] of [['mathtt','Courier New'],['mathsf','Arial'],['mathrm','Times New Roman']])
 test(`explicit ${command} is retained on no-op and CJK rebuild fails safely when unsupported`,async()=>{
  const original=makeNewOle(`\\${command}{x}`),before=Buffer.from(original);
  const p=inspectOle(original).parsed,styles=p.records.filter(n=>n.type===8),fonts=p.records.filter(n=>n.type===17),x=characters(p).find(c=>c.char==='x');
  assert.equal(fonts[styles[-x.typeface-1].font-1].name,family);
  const doc=await createDocx([{ole:original}]),opened=await inspectDocx(doc);
  const saved=await inspectDocx(await replaceDocxEquation(doc,0,opened.objects[0].latex));
  assert.deepEqual(saved.objects[0].ole,before);
  const edited=`\\${command}{中x}`;
  assert.throws(()=>replaceOleLatex(original,edited),/U\+4e2d/);
  await assert.rejects(replaceDocxEquation(doc,0,edited),/U\+4e2d/);
  assert.deepEqual(original,before);assert.deepEqual((await inspectDocx(doc)).objects[0].ole,before);
 });
