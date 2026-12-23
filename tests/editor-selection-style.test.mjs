import assert from 'node:assert/strict';
import test from 'node:test';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {buildMathLiveEditor} from '../packaging/mathlive-editor.mjs';
import {makeOle, oleLatex} from '../src/native.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const run=promisify(execFile);
const source=String.raw`S_{\mathrm{COS}}=\frac{1}{2}\times\frac{\beta S_t}{FC_0}\times\frac{S_{\mathrm{c,gasification}}M_{w,\mathrm{COS}}}{M_{w,\mathrm{S}}V_{\mathrm{c}}}`;

// The production editor, including its shared history and incremental
// workbench publisher, runs in WKWebView. Only the native RPC reply is stubbed.
const fixture=String.raw`
const f=document.getElementById('formula'),bar=document.querySelector('.editor-selection-style');
const button=style=>bar.querySelector('[data-selection-style="'+style+'"]');
const out={changes:[],errors:window.errors};
const check=(ok,message)=>{if(!ok)throw Error(message+' ('+f.value+')');};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const bridge=()=>Object.assign({},...imeRequests.filter(x=>x.action==='workbenchState').map(x=>x.payload));
const until=async condition=>{
 for(let i=0;i<100;i++){if(condition())return;await sleep(20);}
 throw Error('Timeout: '+condition+' '+f.value);
};
function load(latex){
 f.value=latex;f.focus();changed(false,{typing:false});resetEditorHistory();
}
function selectLast(value,length=1){
 const model=f._mathfield.model,end=model.offsetOf(model.atoms.findLast(a=>a.value===value));
 check(end>=length,'missing '+value);
 f.selection={ranges:[[end-length,end]],direction:'backward'};
}
async function dragLastW(){
 await sleep(100);
 const model=f._mathfield.model,w=model.atoms.findLast(a=>a.value==='w');
 const bounds=f.getElementInfo(model.offsetOf(w)).bounds;
 const content=f.shadowRoot.querySelector('[part=content]');
 // Synthetic pointer streams in offscreen WKWebView have no OS capture.
 content.setPointerCapture=content.releasePointerCapture=()=>{};
 const point=(type,clientX)=>content.dispatchEvent(new PointerEvent(type,{
  clientX,clientY:(bounds.top+bounds.bottom)/2,bubbles:true,composed:true,cancelable:true,
  button:0,buttons:type==='pointerup'?0:1,isPrimary:true,pointerId:1
 }));
 point('pointerdown',bounds.left+1);
 await sleep(50);
 point('pointermove',bounds.right-1);
 await sleep(50);
 check(f.getElementInfo(model.offsetOf(w)).bounds.top===bounds.top,'stable drag target while toolbar appears');
 point('pointermove',bounds.right-2);
 point('pointerup',bounds.right-1);
 check(f.getValue(f.selection,'latex')==='w','drag the denominator subscript');
}
const command=style=>workbenchAction('applySelectionStyle',{style});
const current=()=>equationEditorContext(f).selectionStyle;
globalThis.ready=(async()=>{
 await document.fonts.ready;await sleep(400);
 check(MathfieldElement.version==='0.111.1','unexpected MathLive');
 document.querySelector('main').style.width='840px';
 load(window.example);
 check(bar.hidden&&!await command('mathbf'),'collapsed selection');
 await dragLastW();
 await until(()=>bridge().hasSelection&&!bar.hidden);
 check(bridge().selectionStyle==='default'&&button('default').getAttribute('aria-pressed')==='true','initial selection');
 const range=JSON.stringify(f.selection);
 for(const [i,style] of ['mathrm','mathbf','mathit','boldsymbol','default'].entries()){
  const n=editorHistory.length;
  if(i%2)check(await command(style),'native action');else button(style).click();
  check(editorHistory.length===n+1,'exactly one undo step');
  check(current()===style&&button(style).getAttribute('aria-pressed')==='true','active segment '+style);
  check(JSON.stringify(f.selection)===range,'selection direction and offsets');
  check(document.getElementById('latex').value===f.value,'source refresh');
  await until(()=>bridge().selectionStyle===style&&bridge().latex===f.value&&imeRequests.some(x=>x.action==='validate'&&x.payload.latex===f.value));
  out.changes.push({style,latex:f.value,fragment:f.getValue(f.selection,'latex')});
 }
 f.dispatchEvent(new KeyboardEvent('keydown',{key:'z',metaKey:true,bubbles:true,cancelable:true}));
 check(f.value===out.changes[3].latex&&current()==='boldsymbol','one Cmd-Z');
 check(await workbenchAction('editorCommand',{command:'redo'})&&f.value===window.example,'redo');
 check(JSON.stringify(f.selection)===range,'selection after redo');
 const shortcut=(code,modifiers={})=>f.dispatchEvent(new KeyboardEvent('keydown',{
  code,metaKey:true,bubbles:true,cancelable:true,...modifiers
 }));
 check(!shortcut('KeyR',{altKey:true})&&current()==='mathrm','Option Command R');
 check(!shortcut('KeyB')&&current()==='mathbf','Command B');
 check(!shortcut('KeyI')&&current()==='mathit','Command I');
 check(!shortcut('KeyB',{shiftKey:true})&&current()==='boldsymbol','Shift Command B');
 check(shortcut('KeyR',{shiftKey:true})&&shortcut('KeyI',{altKey:true}),'leave ruler and inspector shortcuts alone');

 load('M_{w,\\mathrm{S}}');selectLast('S',3);
 check(current()==='mixed'&&!bar.querySelector('[aria-pressed="true"]'),'mixed selection');
 button('mathrm').click();
 check(f.value==='M_{\\mathrm{w,S}}','combine mixed selection');
 button('mathbf').click();out.multi=f.value;
 button('default').click();
 check(f.value==='M_{w,S}','restore multi-character selection');
 for(const wrapper of ['mathrm','mathbf','mathit','boldsymbol','text']){
  load('M_{\\'+wrapper+'{awz}}');selectLast('w');
  check(current()===(wrapper==='text'?'mathrm':wrapper),'loaded '+wrapper);
  check(await command('default'),'reset '+wrapper);
  check(f.value==='M_{\\'+wrapper+'{a}w\\'+wrapper+'{z}}','keep siblings in '+wrapper);
 }
 load('x+\\mathrm{\\mathit{\\mathrm{w}}}');selectLast('w');
 button('boldsymbol').click();
 check(f.value==='x+\\boldsymbol{w}','flatten nested input');
 load('\\boldsymbol{\\frac{x}{y}}+w');selectLast('w');
 check(await command('mathrm')&&f.value==='\\frac{\\boldsymbol{x}}{\\boldsymbol{y}}+\\mathrm{w}','preserve bold siblings');

 out.greek=[];
 load('M_{\\beta,\\mathrm{S}}');selectLast('β');
 for(const style of ['boldsymbol','mathbf','mathrm','mathit','default']){
  check(await command(style),'style beta');out.greek.push(f.value);
 }
 load('\\boldsymbol{w}+\\mathbf{\\beta}+y');selectLast('y');
 check(await command('mathrm')&&f.value==='\\boldsymbol{w}+\\mathbf{\\beta}+\\mathrm{y}','other bold leaves survive');
 const before=f.value;
 check(!await command('mixed')&&!await command('invalid'),'reject unknown edits');
 f.readOnly=true;editorStructure.refresh();
 check(button('mathit').disabled&&!await command('mathit')&&shortcut('KeyI'),'read-only');
 f.readOnly=false;selectLast('y');
 f.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
 check(!await command('mathit'),'IME');
 f.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));await sleep(50);
 document.getElementById('latex').focus();
 await until(()=>!bridge().hasSelection&&bar.hidden);
 check(!await command('mathit')&&f.value===before,'ignore stale canvas range');
 f.focus();f.selection=0;await sleep(50);
 check(bar.hidden&&!bridge().hasSelection,'hidden when collapsed');

 const slot=slot=>workbenchAction('applySelectionSlot',{slot});
 const font=(family,bits)=>workbenchAction('applySelectionFont',{family,bits});
 const color=color=>workbenchAction('applySelectionColor',{color});
 const wrap=command=>workbenchAction('wrapSelection',{command});
 const history=command=>workbenchAction('editorCommand',{command});
 check(!await slot(7)&&!await font('Arial',1)&&!await color('#334455')&&!await wrap('boxed'),'no range');
 load('x'.repeat(512));
 const live=f._mathfield.model,flat=live.atoms;
 let searches=0;
 flat.indexOf=function(...args){searches++;return Array.prototype.indexOf.apply(this,args);};
 try{
  f.selection={ranges:[[7,499]]};
  flushEquationMathfieldRender(f);
  check(live.getAtoms(f.selection,{includeChildren:true}).length===492,'long partial selection');
  check(searches<16,'avoid a whole-array indexOf for each selected glyph');
  check(live.offsetOf(flat[17])===17&&live.offsetOf(live.root)===-1,'offset and missing atom semantics');
 }finally{delete flat.indexOf;}
 load('y'.repeat(512));f.select();
 check(live.offsetOf(flat[17])===-1&&live.offsetOf(live.atoms[17])===17,'long selection index follows replacement');
 document.getElementById('latex').blur();
 // The native typography RPC is stubbed. Supply its Vector-Matrix row and
 // drive the same field and fontStyle actions that the inspector sends.
 const row=document.createElement('label');
 row.className='preference-font';row.dataset.id='7';
 row.innerHTML='<input value="Times New Roman"><select><option value="3">BI</option><option value="0">R</option></select>';
 row.querySelector('input').onchange=row.querySelector('select').onchange=()=>changed(false,{typing:false});
 document.getElementById('desktop-fonts').append(row);
 function glyphMatches(family,weight,style){
  flushEquationMathfieldRender(f);
  const glyph=[...f.shadowRoot.querySelectorAll('[data-equationlab-owner] span')].find(x=>x.textContent==='w'&&!x.children.length);
  if(!glyph)return false;
  const ink=getComputedStyle(glyph);
  return ink.fontFamily.includes(family)&&ink.fontWeight===weight&&ink.fontStyle===style;
 }
 load('M_{awSz}');selectLast('S',2);
 out.slots=[];
 for(const id of [7,1,2,3,10,11]){
  const steps=editorHistory.length;
  check(await slot(id)&&editorHistory.length===steps+1,'one slot edit');
  check(f.value==='M_{a\\mtslot{'+id+'}{wS}z}'&&f.selection.direction==='backward','rebind the same letters');
  check(equationSelectionState(f).selectionSlot===id,'active slot');
  if(id===7){
   await until(()=>bridge().selectionSlot===id&&bridge().latex===f.value);
   await until(()=>glyphMatches('Times New Roman','700','italic'));
   await workbenchAction('field',{id:'font-7',value:'Helvetica Neue'});
   await workbenchAction('fontStyle',{id:'font-7',value:'0'});
   await until(()=>glyphMatches('Helvetica Neue','400','normal'));
   check(editorHistory.length===steps+1,'changing global face does not edit local text');
  }
  out.slots.push(f.value);
 }
 row.remove();
 check(await font('Times New Roman',3),'custom typeface');
 await until(()=>bridge().selectionFontFamily==='Times New Roman'&&bridge().selectionFontBits===3&&bridge().selectionSlot===null);
 await until(()=>glyphMatches('Times New Roman','700','italic'));
 check(await command('mathit')&&f.value==='M_{a\\mtfont{Times New Roman}{2}{wS}z}','adjust Other style bits');
 check(await color('#1133AA'),'color local font');
 await until(()=>bridge().selectionColor==='#1133aa'&&bridge().latex===f.value);
 check(f.value==='M_{a\\textcolor{#1133aa}{\\mtfont{Times New Roman}{2}{wS}}z}','preserve metadata');
 check(await history('undo')&&!equationSelectionState(f).selectionColor&&equationSelectionState(f).selectionFontBits===2,'undo color');
 check(await history('redo')&&equationSelectionState(f).selectionColor==='#1133aa','redo color');
 check(await slot(null)&&f.value==='M_{a\\textcolor{#1133aa}{wS}z}','automatic math keeps color');
 check(await color(null)&&f.value==='M_{awSz}','clear color');
 for(const style of ['mathsf','mathtt']){
  check(await command(style)&&current()===style&&f.value==='M_{a\\'+style+'{wS}z}','select '+style);
 }
 const unchanged=f.value;
 check(!await slot(9)&&!await slot('7')&&!await font('',2)&&!await font('x\n',0)&&!await font('x'.repeat(129),3)&&
  !await font('Arial',4)&&!await color('#123')&&!await color('red')&&!await wrap('sqrt')&&f.value===unchanged,'invalid commands');
 f.readOnly=true;
 check(!await slot(7)&&!await font('Arial',0)&&!await color(null)&&!await wrap('vec'),'read-only commands');
 f.readOnly=false;
 load('\\mtfrac{3}{\\mtslot{7}{awz}}{x}');selectLast('w');
 check(await font('A&B',1)&&f.value==='\\mtfrac{3}{\\mtslot{7}{a}\\mtfont{A\\&B}{1}{w}\\mtslot{7}{z}}{x}','split nested slot');
 selectLast('w');f.insert('b',{selectionMode:'after'});changed(false,{typing:false});
 check(f.value==='\\mtfrac{3}{\\mtslot{7}{a}\\mtfont{A\\&B}{1}{b}\\mtslot{7}{z}}{x}','edit visible font body');
 selectLast('b');check(await command('default')&&f.value==='\\mtfrac{3}{\\mtslot{7}{a}b\\mtslot{7}{z}}{x}','keep siblings');
 load('\\textcolor{#123456}{\\frac{ab}{cd}}');selectLast('b');
 check(await color(null)&&f.value==='\\frac{\\textcolor{#123456}{a}b}{\\textcolor{#123456}{cd}}','partial inherited color');
 // Coloring or wrapping an entire superscript/subscript must keep ^ and _ attached
 // to their base instead of emitting invalid e\textcolor{#...}{^{-2x}} or e\boxed{^{-2x}}.
 load('1+e^{-2x}');
 const supAtom=f._mathfield.model.atoms.find(a=>a.type==='subsup');
 const supLast=f._mathfield.model.offsetOf(supAtom);
 const supFirst=supLast-supAtom.children.length;
 f.selection={ranges:[[supFirst,supLast]],direction:'forward'};
 check(await color('#cf2a30')&&f.value==='1+e^{\\textcolor{#cf2a30}{-2x}}'&&equationSelectionState(f).selectionColor==='#cf2a30','color full superscript without splitting base');
 out.scriptColor=f.value;
 // Verify the superscript structure boundary tightly hugs -2x visually on BOTH
 // collapsed click and real pointer drag-select (when the selection bar appears
 // and shifts .math-viewport, making MathLive's cached getElementInfo stale).
 load('\\left(\\frac{2}{1+e^{\\textcolor{#cf2a30}{-2x}}}\\right)^2');
 f.selection=0;editorStructure.refresh();await sleep(80);
 const mSup=f._mathfield.model;
 const minusAtom=mSup.atoms.findLast(a=>a.value==='−');
 const xAtom=mSup.atoms.findLast(a=>a.value==='x');
 const twoAtom=mSup.atoms.findLast(a=>a.value==='2'&&a.parent===xAtom.parent);
 const eAtom=mSup.atoms.findLast(a=>a.value==='e');
 const mRect=f.shadowRoot.querySelector('[data-atom-id="'+minusAtom.id+'"]').getBoundingClientRect();
 const xStartRect=f.shadowRoot.querySelector('[data-atom-id="'+xAtom.id+'"]').getBoundingClientRect();
 const dragTarget=f.shadowRoot.querySelector('[part=content]');
 dragTarget.setPointerCapture=dragTarget.releasePointerCapture=()=>{};
 const dragPt=(type,cx,cy)=>dragTarget.dispatchEvent(new PointerEvent(type,{
  clientX:cx,clientY:cy,bubbles:true,composed:true,cancelable:true,
  button:0,buttons:type==='pointerup'?0:1,isPrimary:true,pointerId:7
 }));
 const dragY=(xStartRect.top+xStartRect.bottom)/2;
 dragPt('pointerdown',mRect.left+1,dragY);await sleep(40);
 dragPt('pointermove',xStartRect.right-1,dragY);await sleep(40);
 dragPt('pointerup',xStartRect.right-1,dragY);
 await sleep(100);
 const boundary=document.querySelector('.editor-structure-boundary');
 const baseBounds=f.shadowRoot.querySelector('[data-atom-id="'+eAtom.id+'"]').getBoundingClientRect();
 const twoBounds=f.shadowRoot.querySelector('[data-atom-id="'+twoAtom.id+'"]').getBoundingClientRect();
 const xBounds=f.shadowRoot.querySelector('[data-atom-id="'+xAtom.id+'"]').getBoundingClientRect();
 const bRect=boundary&&!boundary.hidden?boundary.getBoundingClientRect():null;
 check(!!bRect&&!bar.hidden&&bRect.height>=15&&bRect.height<=24&&
  Math.abs(bRect.top-twoBounds.top)<=6&&bRect.bottom<=baseBounds.bottom-6&&Math.abs(bRect.bottom-xBounds.bottom)<=6,
  'tight live superscript dashed boundary after drag ('+JSON.stringify({bRect:bRect&&{t:bRect.top,b:bRect.bottom,h:bRect.height},twoBounds:{t:twoBounds.top,b:twoBounds.bottom},xBounds:{t:xBounds.top,b:xBounds.bottom},baseBounds:{t:baseBounds.top,b:baseBounds.bottom}})+')');
 load('1+e^{\\textcolor{#cf2a30}{-2x}}');
 const supAtom2=f._mathfield.model.atoms.find(a=>a.type==='subsup');
 const supLast2=f._mathfield.model.offsetOf(supAtom2);
 const supFirst2=supLast2-supAtom2.children.length;
 f.selection={ranges:[[supFirst2,supLast2]],direction:'forward'};
 check(await wrap('boxed')&&f.value==='1+e^{\\boxed{\\textcolor{#cf2a30}{-2x}}}','wrap full superscript without splitting base');
 out.scriptWrap=f.value;
 load('\\textcolor{#cf2a30}{1+e^{-2x}}');
 selectLast('e');
 check(await color(null)&&!f.value.includes('\\textcolor{#cf2a30}{^')&&f.value.includes('e^{\\textcolor{#cf2a30}{-2x}}'),'clear base color keeps superscript valid');
 out.scriptBaseClear=f.value;
 load('a\\placeholder{}b');selectLast('a');
 check(await wrap('boxed')&&f.value==='\\boxed{a}\\placeholder{}b','keep neighbouring placeholder');
 out.annotations=[];
 for(const name of ['boxed','cancel','vec','overline','underline']){
  load('\\frac{\\boldsymbol{\\beta}+x}{\\mtslot{7}{y}}');f.select();
  check(current()==='mixed'&&await color('#001188'),'mixed expression color');
  const body=f.value,steps=editorHistory.length;
  check(await wrap(name)&&editorHistory.length===steps+1,'single annotation undo');
  check(f.value==='\\'+name+'{'+body+'}'&&f.value.includes('\\boldsymbol{\\beta}')&&f.value.includes('#001188'),'wrap '+name);
  check(!/\\bm\b|htmlData|equationlab-|\\placeholder/.test(f.value),'no stale argument or color placeholder');
  out.annotations.push(f.value);
  check(await history('undo')&&f.value===body,'unwrap via undo');
  check(await history('redo')&&f.value===out.annotations.at(-1)&&equationSelectionState(f).selectionColor==='#001188','restore wrapper');
  check(await color(null)&&!f.value.includes('textcolor')&&f.value.includes('\\boldsymbol{\\beta}'),'clear after wrap');
 }
 load('\\sum');f.select();editorStructure.refresh();
 const sum=equationSelectionState(f);
 check(sum.hasSelection&&!sum.canStyleFont&&sum.canStyleColor&&sum.canWrapSelection,'operator capabilities');
 check(button('mathbf').disabled&&!await command('mathbf'),'do not offer a font action for a bare operator');
 await until(()=>bridge().hasSelection&&bridge().canStyleFont===false&&bridge().canWrapSelection);

 // The pinned MathLive setter ignores an identical value. Leave both a
 // selected range and redo history in A before selecting another object.
 const pair=[0,1].map(index=>({index,latex:'x+w',progId:'Equation.DSMT4',characters:[{offset:4,char:'x',editable:true}]}));
 source={path:'selection-fixture.docx',objects:pair};
 await selectObject(0,{scheduleValidation:false});
 f.focus();selectLast('w');
 check(await command('mathbf')&&await history('undo'),'prepare prior formula undo state');
 clearTimeout(timer);
 await until(()=>!validationRunning);
 check(f.value===pair[1].latex&&!f.selectionIsCollapsed&&canMoveEditorHistory(true),'restored A selection');
 const previous=equationSelectionState(f).selectionRevision;
 await selectObject(1,{scheduleValidation:false});
 check(f.selectionIsCollapsed&&!equationSelectionState(f).hasSelection&&bar.hidden,'same LaTeX resets selection');
 check(!canMoveEditorHistory()&&!canMoveEditorHistory(true)&&!f._mathfield.canUndo()&&!f._mathfield.canRedo(),'both editor histories reset');
 check(!await command('mathbf')&&equationSelectionState(f).selectionRevision!==previous,'no inherited formatting target');
 await until(()=>!bridge().hasSelection&&bridge().selectionRevision!==previous);

 // Inject only the decoded native reply. validateEditor still publishes the
 // character changes and paints real macro glyphs in the production field.
 row.querySelector('input').value='Times New Roman';
 row.querySelector('select').value='3';
 document.getElementById('desktop-fonts').append(row);
 mode='characters';renderModes();
 for(const [latex,family,weight,style] of [
  ['\\mtfont{Helvetica Neue}{1}{w}','Helvetica Neue','700','normal'],
  ['\\mtslot{7}{w}','Times New Roman','700','italic']
 ]){
  document.querySelector('#character-editor input').value='w';
  await validateEditor({result:{latex,nativeBytes:1},displayed:true});
  check(valid&&f.value===latex&&document.getElementById('latex').value===latex,'publish decoded character replacement');
  await until(()=>glyphMatches(family,weight,style));
 }
 row.remove();
})().catch(e=>{out.error=String(e);out.stack=e.stack;});
globalThis.readout=()=>out;`;

test('Selected characters in the real editor retain selection, history, preview requests and Native styles',
 {skip:process.platform!=='darwin',timeout:65000},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'equationlab-selection-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 await cp(join(root,'desktop'),dir,{recursive:true});
 const vendor=join(dir,'vendor'),mathliveDirectory=join(root,'node_modules/mathlive');
 await mkdir(vendor,{recursive:true});
 await buildMathLiveEditor({root,mathliveDirectory,output:join(vendor,'mathlive.min.js')});
 await cp(join(mathliveDirectory,'fonts'),join(vendor,'fonts'),{recursive:true});
 const file=join(dir,'index.html'),binary=join(dir,'webkit'),output=join(dir,'result.json');
 const prelude=`<script>window.requestAnimationFrame=cb=>setTimeout(()=>cb(performance.now()),16);
 window.cancelAnimationFrame=clearTimeout;window.imeRequests=[];window.errors=[];
 window.equationLabWorkbenchVersion=2;window.example=${JSON.stringify(source)};
 window.addEventListener('error',e=>errors.push(e.message));</script>`;
 const html=await readFile(file,'utf8');
 await writeFile(file,html.replace('<script src="vendor/mathlive.min.js">',prelude+'<script src="vendor/mathlive.min.js">')
  .replace('</body>',`<script>${fixture}</script></body>`));
 await run('/usr/bin/swiftc',[join(root,'tests/fixtures/ime-webkit.swift'),'-o',binary],{timeout:25000});
 await run(binary,[file,output],{timeout:35000});
 const result=JSON.parse(await readFile(output,'utf8'));
 assert.equal(result.error,undefined,result.error+'\n'+result.stack);
 assert.deepEqual(result.errors,[]);
 assert.equal(result.changes.length,5);
 for(const {style,fragment,latex} of result.changes){
  const expected=style==='default'?'w':'\\'+style+'{w}';
  assert.equal(fragment,expected);
  assert.equal(latex,source.replace('M_{w,\\mathrm{S}}','M_{'+expected+',\\mathrm{S}}'));
  assert.equal(oleLatex(makeOle(latex)),oleLatex(makeOle(source)).replace('M_{w,\\mathrm{S}}','M_{'+expected+',\\mathrm{S}}'));
 }
 assert.equal(oleLatex(makeOle(result.multi)),oleLatex(makeOle('M_{\\mathbf{w,S}}')));
 const beta=['boldsymbol','mathbf','mathrm','mathit','default'].map(style=>
  'M_{'+(style==='default'?'\\beta':'\\'+style+'{\\beta}')+',\\mathrm{S}}');
 assert.deepEqual(result.greek,beta);
 for(const latex of result.greek)assert.equal(oleLatex(makeOle(latex)).replace(/\\beta\s*/g,'\\beta'),latex);
 await t.test('Slot bindings and annotations emitted by MathLive remain editable in native data',()=>{
  assert.equal(result.slots.length,6);
  for(const latex of result.slots)assert.equal(oleLatex(makeOle(latex)),latex);
  assert.equal(result.annotations.length,5);
  for(const latex of result.annotations){
   const decoded=oleLatex(makeOle(latex));
   assert.match(decoded,/\\mtslot\{7\}\{y\}/);
   assert.match(decoded,/\\textcolor\{#001188\}/);
   assert.match(decoded,/\\boldsymbol\{\\beta\s*\}/);
  }
  for(const latex of [result.scriptColor,result.scriptWrap,result.scriptBaseClear]){
   assert.doesNotMatch(latex,/\\(?:textcolor\{[^}]+\}|boxed)\{\^/);
   assert.ok(makeOle(latex).length>0);
  }
 });
});
