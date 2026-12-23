import test from 'node:test';
import assert from 'node:assert/strict';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {createDocx,inspectDocx,replaceDocxEquation} from '../src/document.mjs';
import {applyTypography,preflightTypography,normalizeTypographyPatch} from '../src/document-typography.mjs';
import {availableSystemFonts,nativeRendererStats,renderNative} from '../src/font-renderer.mjs';
import {characters,inspectOle,oleLatex,wrapNative} from '../src/native.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {patchTypography,prepareTypographyFonts,readTypography,setSystemTypographyFonts,TYPOGRAPHY_FONTS} from '../src/typography-native.mjs';

const patch=(font,id=3)=>({styles:{[id]:{font}}});
function definition(ole,id){
 const {parsed:{records}}=inspectOle(ole),pref=records.find(r=>r.type===18);
 const font=records.filter(r=>r.type===17)[pref.styles[id-1].font-1];
 assert.ok(font.start<pref.start);
 if(font.encoding<5)return [font.name,font.encoding];
 const encoding=records.filter(r=>r.type===19)[font.encoding-5];
 assert.ok(encoding.start<font.start);
 return [font.name,encoding.name];
}

test('factory preferences, portable fonts and malformed font names never launch a helper',async()=>{
 const baseline=nativeRendererStats();
 const {profile}=await desktopRequest({action:'typography-default'});
 assert.equal(profile.styles.length,12);
 for(const name of TYPOGRAPHY_FONTS)await prepareTypographyFonts(patch(name));
 const source=makeNewOle('x'),copy=Buffer.from(source);
 for(const name of ['','   ','A\nB','Georgia\0','A\u007fB','A\u0085B','A\u202eB','A\ud800','a'.repeat(129),'宋'.repeat(43)]){
  assert.throws(()=>normalizeTypographyPatch(patch(name)),/font/);
  assert.throws(()=>patchTypography(source,patch(name)),/font/);
  await assert.rejects(prepareTypographyFonts(patch(name)),/font/);
 }
 assert.deepEqual(source,copy);
 assert.equal(nativeRendererStats().helperStarts,baseline.helperStarts);
 assert.equal(nativeRendererStats().helperRequests,baseline.helperRequests);
});

test('CoreText discovery is lazy, shared across concurrent callers and cached',async()=>{
 const baseline=nativeRendererStats();
 const [fonts,again]=await Promise.all([availableSystemFonts(),availableSystemFonts(),prepareTypographyFonts(patch('Georgia'))]);
 assert.ok(fonts.includes('Georgia'));
 assert.equal(again,fonts);
 assert.ok(Object.isFrozen(fonts));
 assert.equal(new Set(fonts).size,fonts.length);
 assert.ok(fonts.every(name=>name.trim()&&Buffer.byteLength(name)<=128&&!/[\p{Cc}\p{Cf}]/u.test(name)));
 await assert.rejects(prepareTypographyFonts(patch('Unverified Font')),/mapping/);
 assert.equal(await availableSystemFonts(),fonts);
 assert.equal(nativeRendererStats().helperRequests,baseline.helperRequests+1);
});

test('a verified local family can occupy all twelve slots and reuses encoding-compatible FONT_DEF records',async()=>{
 const typography={styles:Object.fromEntries(Array.from({length:12},(_,i)=>[i+1,{font:'avenir next'}]))};
 await prepareTypographyFonts(typography);
 const ole=makeNewOle('x+5',typography);
 const styles=readTypography(ole).styles;
 assert.ok(styles.every(s=>s.font==='Avenir Next'));
 assert.equal(new Set(styles.slice(0,11).map(s=>s.fontIndex)).size,1);
 assert.deepEqual(definition(ole,3),['Avenir Next','WinAllBasicCodePages']);
 assert.deepEqual(definition(ole,12),['Avenir Next','WinAllCodePages']);
 assert.deepEqual(patchTypography(ole,typography),ole);
 const {native,header,parsed}=inspectOle(ole);
 const declared=parsed.records.filter(r=>r.type===17)[styles[2].fontIndex-1];
 const bad=Buffer.from(native);bad[header.length+declared.start+1]=2;
 assert.throws(()=>patchTypography(wrapNative(bad,ole),typography),/unknown native encoding/);
 const preview=await renderNative(ole,{raster:false});
 assert.deepEqual(preview.warnings,[]);
 assert.ok(preview.faces.some(f=>f.font==='Avenir Next'&&/AvenirNext/i.test(f.postscript)));
 const validation=await desktopRequest({action:'validate',payload:{latex:'x+5',typography,previewOnly:true}});
 assert.ok(validation.nativeBytes>0);
});

test('new DOCX, structural edit and batch copy keep installed Latin and Chinese fonts and outlines',async()=>{
 for(const [font,id] of [['PingFang SC',12],['Songti SC',1]]){
  const typography={styles:{3:{font:'Georgia'},[id]:{font}}};
  const input=await createDocx([{latex:'x+\\text{中文}',typography}]);
  const initial=(await inspectDocx(input)).objects[0];
  const rebuilt=await replaceDocxEquation(input,0,initial.latex+'+z',{typography});
  const plan=await preflightTypography(rebuilt,{typography:patch('Avenir Next')});
  assert.equal(plan.summary.ready,1);
  const applied=await applyTypography(rebuilt,structuredClone(plan));
  for(const [bytes,latin] of [[input,'Georgia'],[rebuilt,'Georgia'],[applied.buffer,'Avenir Next']]){
   const {ole,previewError}=(await inspectDocx(bytes)).objects[0];
   assert.equal(previewError,undefined);
   assert.deepEqual(definition(ole,3),[latin,'WinAllBasicCodePages']);
   assert.deepEqual(definition(ole,id),[font,'WinAllCodePages']);
   const han=characters(inspectOle(ole).parsed).filter(c=>/[中文]/u.test(c.char));
   assert.deepEqual(han.map(c=>c.typeface),[id,id]);
   assert.ok(han.every(c=>c.encoding==='WinAllCodePages'&&c.fontPosition===undefined));
   const preview=await renderNative(ole,{raster:false});
   assert.deepEqual(preview.warnings,[]);
   assert.ok(preview.faces.some(f=>f.font===font&&!/LastResort/i.test(f.postscript)));
   assert.match(preview.svg,/<path[^>]*-4E2D"/);
   assert.match(preview.svg,/<path[^>]*-6587"/);
   assert.doesNotMatch(preview.svg,/<text\b/);
  }
 }
});

test('an untrusted document cannot register an uninstalled font through its FONT_DEF',async()=>{
 const original=makeNewOle('x'),{header,data,parsed}=inspectOle(original);
 const at=parsed.records.find(r=>r.type===18).start;
 const bytes=Buffer.concat([data.subarray(0,at),Buffer.from([17,5]),Buffer.from('Unverified Font\0'),data.subarray(at)]);
 const h=Buffer.from(header);h.writeUInt32LE(bytes.length,8);
 const source=wrapNative(Buffer.concat([h,bytes]),original);
 assert.throws(()=>patchTypography(source,patch('Unverified Font')),/mapping/);
 await assert.rejects(preflightTypography(await createDocx([{ole:source}]),{typography:patch('Unverified Font')}),/mapping/);
});

test('Euclid byte fonts keep their verified encodings, including when the local math fonts are optional',async()=>{
 const fonts=await availableSystemFonts();
 // Simulate catalog membership only. Inspect actual MTEF without presuming
 // that this Mac has a third-party MathType installation.
 setSystemTypographyFonts([...fonts,'Euclid','Euclid Symbol','Euclid Extra','Euclid Math One','Euclid Math Two']);
 try{
  const typography={styles:{3:{font:'Euclid'},6:{font:'Euclid Symbol'},9:{font:'Euclid Math One'},10:{font:'Euclid Math Two'},11:{font:'Euclid Extra'}}};
  const ole=makeNewOle('x^*+\\cdots',typography);
  assert.deepEqual(definition(ole,3),['Euclid','WinAllBasicCodePages']);
  assert.deepEqual(definition(ole,6),['Euclid Symbol',3]);
  assert.deepEqual(definition(ole,9),['Euclid Math One','EuclidMath1']);
  assert.deepEqual(definition(ole,10),['Euclid Math Two','EuclidMath2']);
  assert.deepEqual(definition(ole,11),['Euclid Extra',4]);
  assert.deepEqual(patchTypography(ole,typography),ole);
  const chars=characters(inspectOle(ole).parsed);
  assert.equal(chars.find(c=>c.code===0x2217).fontPosition,0x2a);
  assert.equal(chars.find(c=>c.code===0x22ef).fontPosition,0x4c);
  assert.throws(()=>patchTypography(ole,patch('Euclid Math One',6)),/mapping/);
 }finally{setSystemTypographyFonts(fonts);}
});

test('a local Unicode Symbol replacement remaps known operator bytes and rejects a corrupt position',async()=>{
 const typography=patch('Georgia',6);
 await prepareTypographyFonts(typography);
 const source=makeNewOle('x^*'),{native,header,parsed}=inspectOle(source);
 const updated=patchTypography(source,typography);
 assert.equal(oleLatex(updated),oleLatex(source));
 assert.equal(characters(inspectOle(updated).parsed).find(c=>c.code===0x2217).fontPosition,undefined);
 const restored=patchTypography(updated,patch('Symbol',6));
 assert.equal(characters(inspectOle(restored).parsed).find(c=>c.code===0x2217).fontPosition,0x2a);
 const star=characters(parsed).find(c=>c.code===0x2217);
 const bad=Buffer.from(native);bad[header.length+star.fontPositionOffset]=0xa8;
 assert.throws(()=>patchTypography(wrapNative(bad,source),typography),/encoded character position/);
});

test('local bold/roman/italic style overrides inherit the equation’s own global font family',async()=>{
 const typography={styles:{1:{font:'Georgia',style:0},2:{font:'Georgia',style:0},3:{font:'Georgia',style:2},8:{font:'Georgia',style:0}}};
 await prepareTypographyFonts(typography);
 const ole=makeNewOle('\\mathbf{x}+\\mathrm{y}+\\mathbf{2}',typography);
 const parsed=inspectOle(ole).parsed;
 const fonts=parsed.records.filter(r=>r.type===17).map(r=>r.name);
 const explicit=parsed.records.filter(r=>r.type===8).map(r=>fonts[r.font-1]);
 assert.ok(explicit.length>0&&explicit.every(name=>name==='Georgia'),`expected Georgia explicit styles, got ${JSON.stringify(explicit)}`);
 assert.equal(oleLatex(ole),'\\mathbf{x}+\\mathrm{y}+\\mathbf{2}');
});
