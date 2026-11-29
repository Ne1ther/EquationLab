import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,cp,readFile,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {buildMathLiveEditor} from '../packaging/mathlive-editor.mjs';
import {makeOle,oleLatex,inspectOle} from '../src/native.mjs';
import {renderNative} from '../src/font-renderer.mjs';
import {validateLatex} from 'mathlive/ssr';

const execute=promisify(execFile),root=resolve(new URL('..',import.meta.url).pathname);
test('Actual MathLive edits nested structure and integral limits with Native round trips',{skip:process.platform!=='darwin',timeout:60000},async t=>{
 const directory=await mkdtemp(join(tmpdir(),'equationlab-editor-structure-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 await cp(join(root,'node_modules/mathlive/fonts'),join(directory,'fonts'),{recursive:true});
 await buildMathLiveEditor({root,mathliveDirectory:join(root,'node_modules/mathlive'),output:join(directory,'editor.js')});
 for(const file of ['editor-structure.js','editable-macros.js','catalog-macros.js','native.css','style.css'])await cp(join(root,'desktop',file),join(directory,file));
 const index=await readFile(join(root,'desktop/index.html'),'utf8'),panel=index.split('\n').find(line=>line.includes('id="editor-structure"'));
 assert.ok(panel,'the native-layout editor includes visible structure controls');
 const script=String.raw`
 const field=document.getElementById('formula');field.mathVirtualKeyboardPolicy='manual';
 field.macros={...field.macros,...prepareEquationMacros({
  ...window.equationCatalogMacros,mtpile:{args:3,def:'#3'},
  overbracket:{args:1,def:'\\overset{\\unicode{"23B4}}{#1}'},
  sout:{args:1,def:'\\enclose{horizontalstrike}{#1}'},
 })};installEquationMacroEditing(field);
 const controls=installEquationStructureControls(field),picker=document.querySelector('#editor-structure select'),exit=document.querySelector('[data-structure="exit"]'),select=document.querySelector('[data-structure="select"]');
 const settle=()=>new Promise(r=>setTimeout(r,80));
 const check=(condition,message)=>{if(!condition)throw Error(message)};
 const at=value=>field._mathfield.model.atoms.find(a=>a.value===value&&a.type!=='first');
 const place=atom=>{field.selection=field._mathfield.model.offsetOf(atom);controls.refresh();};
 const context=()=>equationEditorContext(field);
 const snapshots={integrals:[],reopened:[],reopenedEdited:[]};
 globalThis.ready=(async()=>{
  await document.fonts.ready;await new Promise(r=>setTimeout(r,1000));
  check(MathfieldElement.version==='0.111.1','the adapter must run against its pinned MathLive version');
  const copyAndReimport=latex=>{
   field.value=latex;field.select();syncEquationMacros(field);
   const formats={},internal=field.value;
   const copy=new Event('copy',{bubbles:true,composed:true,cancelable:true});
   Object.defineProperty(copy,'clipboardData',{value:{setData:(type,value)=>{formats[type]=value;}}});
   field.shadowRoot.querySelector('.ML__keyboard-sink').dispatchEvent(copy);
   field.value='';field.insert(formats['application/x-latex']);syncEquationMacros(field);
   return {formats,internal,pasted:field.value};
  };
  snapshots.publicClipboard=[
   '\\left\\{\\mtpile{1}{1}{\\begin{gathered}y=\\min\\nolimits_i Q_i\\\\y=Q_i\\end{gathered}}\\right.',
   '\\left\\{\\mtpile{1}{1}{\\begin{gathered}w_j=\\mtfrac{6}{N_j}{w_i}\\\\w_i=N_i\\end{gathered}}\\right.',
  ].map(copyAndReimport);
  snapshots.packageClipboard=copyAndReimport('x+\\overbracket{AB}^{n}+\\sout{yz}');
  field.value='\\frac{a+\\sqrt{b+c}+d}{e}';field.focus();place(at('b'));await settle();
  check(context().path.join('/').includes('分子/根号内'),'the path distinguishes a root inside a numerator');
  check(document.querySelector('.editor-structure-hint').textContent.includes('根号内'),'inside-root instruction is visible');
  const boundary=document.querySelector('.editor-structure-boundary');check(!boundary.hidden&&parseFloat(boundary.style.width)>0,'the active radicand has a painted boundary');
  check(getComputedStyle(document.getElementById('editor-structure')).display!=='none','native layout keeps the controls visible');
  snapshots.inside=context();
  select.click();check(/^\\sqrt/.test(field.getValue(field.selection,'latex')),'select root selects the root, not its containing fraction');
  place(at('b'));field.insert('q',{selectionMode:'after'});check(field.value.includes('\\sqrt{bq+c}'),'typing stays inside the active root');
  exit.click();check(context().rootScope==='outside'&&context().path.includes('分子'),'exit root stays in the numerator');
  field.insert('z',{selectionMode:'after'});check(field.value.includes('\\sqrt{bq+c}z'),'typing after exit cannot enlarge the radicand');snapshots.root=field.value;
  const matrix='\\begin{matrix}Identity=x&Identity^{\\prime}=1\\end{matrix}';
  field.value=matrix;await settle();
  const glyph=field.getElementInfo(field._mathfield.model.offsetOf(at('1'))).bounds;
  const y=(glyph.top+glyph.bottom)/2,x=glyph.right+4;
  const point=(type,clientX,clientY)=>{
   const content=field.shadowRoot.querySelector('[part=content]');
   // Synthetic pointer streams lack a native capture target in offscreen WK.
   content.setPointerCapture=()=>{};content.releasePointerCapture=()=>{};
   content.dispatchEvent(new PointerEvent(type,{bubbles:true,composed:true,cancelable:true,clientX,clientY,button:0,buttons:type==='pointerup'?0:1,isPrimary:true,pointerId:1}));
  };
  const tap=(x,y)=>{point('pointerdown',x,y);point('pointerup',x,y);};
  check(field._mathfield.model.at(field.getOffsetFromPoint(x,y)).type==='array','the unadjusted pointer hit lands outside the last cell');
  tap(x,y);await settle();
  check(context().matrixScope==='last-cell'&&context().path.includes('单元格 1, 2'),'a tap at the right edge lands in the last cell');
  check(!boundary.hidden&&boundary.classList.contains('editor-matrix-cell'),'the active cell has a visible end boundary');
  const hint=document.querySelector('.editor-structure-hint');
  check(hint.textContent.includes('矩阵末格'),'inside-cell hint is visible');
  window.workbenchEnglish=true;controls.refresh();check(hint.textContent.includes('last cell')&&exit.textContent==='Exit Matrix','inside hint and exit label are localized');
  field.insert('0',{selectionMode:'after'});snapshots.matrixInside=field.value;
  check(/=10\s*\\end\{matrix\}$/.test(field.value),'typing zero extends the last cell');
  exit.click();await settle();
  check(context().matrixScope==='outside'&&boundary.hidden&&hint.textContent.includes('outside the matrix'),'explicit exit shows the outside state');
  field.insert('0',{selectionMode:'after'});snapshots.matrixOutside=field.value;
  check(/\\end\{matrix\}0$/.test(field.value),'typing outside can append an expression after the matrix');
  window.workbenchEnglish=false;
  field.value=matrix;await settle();tap(glyph.right+22,y);await settle();
  check(context().matrixScope==='outside','a click farther right still lands outside the matrix');
  const outsideOffset=field.getOffsetFromPoint(x,y);
  point('pointerdown',x,y);
  check(field._mathfield.model.anchor===outsideOffset,'mouse down keeps the original outside anchor');
  point('pointermove',glyph.left-35,y);point('pointerup',glyph.left-35,y);await settle();
  check(field._mathfield.model.anchor===outsideOffset&&!field._mathfield.model.selectionIsCollapsed,'drag selection preserves the outside anchor');
  field.value='\\left('+matrix+'\\right)';await settle();
  const fence=field._mathfield.model.atoms.find(a=>a.type==='leftright');
  const closer=field.shadowRoot.querySelector('.ML__close[data-atom-id="'+fence.id+'"]').getBoundingClientRect();
  tap((closer.left+closer.right)/2,(closer.top+closer.bottom)/2);await settle();
  check(context().matrixScope!=='last-cell'&&context().matrixScope!=='cell','a closing delimiter does not become a last-cell hit');
  const fencedOne=field.getElementInfo(field._mathfield.model.offsetOf(at('1'))).bounds;
  tap(fencedOne.right-2,(fencedOne.top+fencedOne.bottom)/2);await settle();
  check(context().matrixScope==='last-cell','the actual cell remains reachable inside the fence');
  field.value='\\mtembD{x}+\\mtembE{y}_{i}+\\mtembQ{N}_{j}^{*}';field.focus();field.executeCommand('selectAll');await settle();
  const clipboard=new Map(),sink=field.shadowRoot.querySelector('.ML__keyboard-sink');
  const copy=new Event('copy',{bubbles:true,composed:true,cancelable:true});
  Object.defineProperty(copy,'clipboardData',{value:{setData:(type,value)=>clipboard.set(type,value)}});
  sink.dispatchEvent(copy);
  check(clipboard.get('application/x-latex')==="x'+y''_{i}+N_{j}^{\\prime \\prime \\prime *}",'MathLive exposes portable LaTeX for clipboard export: '+clipboard.get('application/x-latex'));
  check(!clipboard.get('text/plain').includes('mtemb')&&clipboard.get('text/plain').includes("x'"),'plain clipboard avoids private prime commands');
  check(clipboard.get('application/json+mathlive').includes('mtembD')&&field.value.includes('mtembD'),'the internal MathLive payload and editor preserve the Native mapping');
  field.value='\\frac{\\sqrt{\\placeholder{}}+c}{d}';
  const placeholder=field._mathfield.model.atoms.find(a=>a.type==='placeholder'),offset=field._mathfield.model.offsetOf(placeholder);field.selection={ranges:[[offset-1,offset]]};controls.refresh();
  check(context().placeholder,'selected placeholder is identified');check(document.querySelector('.editor-structure-hint').textContent.includes('占位框'),'placeholder replacement range is explained');
  field.insert('x+y',{selectionMode:'after'});check(field.value.includes('\\sqrt{x+y}'),'placeholder replacement retains the root scope');snapshots.placeholder=field.value;
  field.value='\\sum_{i=1}^{n}a_i+\\sum_{j=1}^{m}b_j';place(at('j'));
  const saved=JSON.stringify(field.selection);check(context().operator?.command==='\\sum','a lower-limit caret targets its owning sum');
  check(picker.value===''&&!/\\(?:no)?limits/.test(field.value),'an existing implicit formula stays untouched until a position is chosen');
  check([...picker.options].filter(option=>!option.disabled).map(option=>option.value).join(',')==='above-below,adjacent','only the two explicit placements are selectable');
  picker.value='adjacent';picker.dispatchEvent(new Event('change',{bubbles:true}));
  check(JSON.stringify(field.selection)===saved,'changing placement keeps the limit caret');
  check((field.value.match(/\\nolimits/g)||[]).length===1&&field.value.includes('+\\sum\\nolimits'),'only the second sum moves to the right');snapshots.adjacent=field.value;
  await settle();let symbol=field.shadowRoot.querySelectorAll('.ML__op-symbol')[1].getBoundingClientRect(),upper=field.getElementInfo(field._mathfield.model.offsetOf(at('m'))).bounds;
  check(upper.left>=symbol.right-2,'right-side upper limit is actually painted to the right of the sum');
  picker.value='above-below';picker.dispatchEvent(new Event('change',{bubbles:true}));
  check(field.value.includes('+\\sum\\limits'),'the same sum can move above and below');snapshots.stacked=field.value;
  await settle();symbol=field.shadowRoot.querySelectorAll('.ML__op-symbol')[1].getBoundingClientRect();upper=field.getElementInfo(field._mathfield.model.offsetOf(at('m'))).bounds;
  check(upper.bottom<=symbol.top+2,'stacked upper limit is actually painted above the sum');
  field.value='\\frac{\\sum_{k=1}^{p}x_k}{r}';place(at('k'));
  picker.value='above-below';picker.dispatchEvent(new Event('change',{bubbles:true}));check(field.value.includes('\\sum\\limits'),'a sum inside the numerator can force stacked limits');snapshots.fractionStacked=field.value;
  picker.value='adjacent';picker.dispatchEvent(new Event('change',{bubbles:true}));check(field.value.includes('\\sum\\nolimits'),'a sum inside the numerator can force right-side limits');snapshots.fractionAdjacent=field.value;
  for(const [placement,input] of Object.entries(window.nativeReopenedSums)){
   field.value=input;place(at('k'));await settle();
   const operator=field.shadowRoot.querySelector('.ML__op-symbol')?.getBoundingClientRect();
   const limit=field.getElementInfo(field._mathfield.model.offsetOf(at('p')))?.bounds;
   check(!!operator&&!!limit,'reopened numerator has a painted summation and limit');
   if(placement==='stacked')check((limit.top+limit.bottom)/2<operator.top+operator.height/4&&Math.abs((limit.left+limit.right)/2-(operator.left+operator.right)/2)<operator.width/2,'reopened sum in a numerator keeps its upper limit above the symbol');
   else check(limit.left>=operator.right-2,'reopened sum in a numerator keeps its upper limit at the right');
  }
  field.readOnly=true;controls.refresh();check(picker.disabled&&exit.disabled,'read-only formulas cannot change structure');
  check(setEquationOperatorLimits(field,'adjacent')===false,'the programmatic command also respects read-only mode');
  field.readOnly=false;window.workbenchEnglish=true;controls.refresh();check(picker.options[2].textContent==='Right side','control labels follow the workbench language');
  const originalKeybindings=JSON.stringify(field.keybindings);
  for(const command of ['int','iint','iiint','oint','oiint','oiiint','varointclockwise','ointctrclockwise']){
   field.value='\\frac{x+\\'+command+'_{a}^{b}y}{r}+\\sum_{j=1}^{n}z';place(at('a'));
   check(context().operator?.command==='\\'+command,command+': actual MathLive exposes the owning operator');
   check(context().path.includes('下限'),command+': integral limits are labelled as limits');
   const selection=JSON.stringify(field.selection);
   check(setEquationOperatorLimits(field,'above-below'),command+': stacked placement is supported');
   check(field.value.includes('\\'+command+'\\limits'),command+': only the selected integral is stacked');
   check(!field.value.includes('\\sum\\limits'),command+': other operators retain their placement');
   check(JSON.stringify(field.selection)===selection,command+': limit selection is retained');snapshots.integrals.push(field.value);
   check(setEquationOperatorLimits(field,'adjacent'),command+': right-side placement is supported');snapshots.integrals.push(field.value);
   check(field.value.includes('\\'+command+'\\nolimits'),command+': right-side placement is serialized');
   const before=field.value;window.editorIsComposing=()=>true;controls.refresh();
   check(picker.disabled&&!setEquationOperatorLimits(field,'above-below')&&!navigateEquationStructure(field,'exit'),command+': composing input cannot be changed or moved');
   check(field.value===before&&JSON.stringify(field.selection)===selection,command+': composition preserves content and selection');window.editorIsComposing=()=>false;
   controls.refresh();field.executeCommand('moveToNextGroup');check(field.value===before,command+': existing Tab navigation retains content');
   field.executeCommand('moveToNextChar');check(field.value===before,command+': existing arrow navigation retains content');
  }
  check(JSON.stringify(field.keybindings)===originalKeybindings,'structure controls do not replace MathLive keybindings');
  for(const [index,input] of window.nativeReopenedIntegrals.entries()){
   field.value=safeEquationMacroLatex(input);place(at('a'));syncEquationMacros(field);snapshots.reopened.push(field.value);
   await settle();const symbols=[...field.shadowRoot.querySelectorAll('.ML__op-symbol, [data-equationlab-owner="mtbigop"][data-equationlab-arg="3"]')].map(symbol=>symbol.getBoundingClientRect()),upper=field.shadowRoot.querySelector('[data-equationlab-owner="mtbigop"][data-equationlab-arg="6"]')?.getBoundingClientRect()??field.getElementInfo(field._mathfield.model.offsetOf(at('b')))?.bounds;
   check(symbols.length>0,'reopened integral '+index+' has painted operator glyphs');
   check(!!upper,'reopened integral '+index+' has a painted upper limit');
   const glyph={left:Math.min(...symbols.map(rect=>rect.left)),right:Math.max(...symbols.map(rect=>rect.right)),top:Math.min(...symbols.map(rect=>rect.top)),bottom:Math.max(...symbols.map(rect=>rect.bottom))};
   check(index%2===0?(upper.top+upper.bottom)/2<(glyph.top+glyph.bottom)/2-(glyph.bottom-glyph.top)/4:upper.left>=glyph.right-2,'reopened integral '+index+' paints its native limits placement: '+JSON.stringify({upper:upper.toJSON?upper.toJSON():upper,glyph}));
   const lower=field._mathfield.model.offsetOf(at('a'));field.selection={ranges:[[lower-1,lower]]};field.insert('q',{selectionMode:'after'});syncEquationMacros(field);snapshots.reopenedEdited.push(field.value);
  }
  field.value='\\mtintB{1}{x}{a}{b}';place(at('a'));const preserved=field.value;
  check(picker.disabled&&!setEquationOperatorLimits(field,'adjacent'),'a native integral template does not offer a placement edit that would be lost');
  syncEquationMacros(field);snapshots.preservedIntegral=field.value;check(field.value===preserved,'a disabled placement action retains all original native fields');
  field.value='\\int_{a}^{b}x';place(at('a'));field.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
  check(!setEquationOperatorLimits(field,'above-below')&&!navigateEquationStructure(field,'select'),'local composition events also block structural changes');
  field.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));field.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));await settle();
  check(!setEquationOperatorLimits(field,'above-below'),'a previous composition commit cannot unlock a newly started composition');
  field.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));await settle();check(setEquationOperatorLimits(field,'above-below'),'controls resume after composition commits');
  field.value=snapshots.root;place(at('q'));await settle();snapshots.finalContext=context();
 })().catch(error=>{snapshots.error=error.message;snapshots.stack=error.stack;});
 globalThis.readout=()=>snapshots;`;
 const reopened=['int','iint','iiint','oint','oiint','oiiint','varointclockwise','ointctrclockwise'].flatMap(command=>['limits','nolimits'].map(placement=>oleLatex(makeOle('\\'+command+'\\'+placement+'_{a}^{b}x'))));
 const sums=Object.fromEntries([['stacked','limits'],['adjacent','nolimits']].map(([placement,command])=>[placement,oleLatex(makeOle(`\\frac{\\sum\\${command}_{k=1}^{p}x_k}{r}`))]));
 const html=`<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="native.css"><script>window.requestAnimationFrame=cb=>setTimeout(()=>cb(performance.now()),16);window.cancelAnimationFrame=clearTimeout;window.nativeReopenedIntegrals=${JSON.stringify(reopened)};window.nativeReopenedSums=${JSON.stringify(sums)};</script><script src="editor.js"></script><script>MathfieldElement.fontsDirectory='fonts';MathfieldElement.soundsDirectory=null;</script><script src="catalog-macros.js"></script><script src="editable-macros.js"></script><body class="native-layout"><main><section class="editor-card"><div class="math-viewport"><div class="math-wrap"><math-field id="formula"></math-field></div></div>${panel}</section></main><script src="editor-structure.js"></script><script>${script}</script>`;
 await writeFile(join(directory,'fixture.html'),html);
 const binary=join(directory,'webkit');await execute('/usr/bin/swiftc',[join(root,'tests/fixtures/radical-webkit.swift'),'-o',binary],{timeout:25000});
 await execute(binary,[join(directory,'fixture.html'),join(directory,'rendered'),'--readout-only'],{timeout:40000});
 const result=JSON.parse(await readFile(join(directory,'rendered.json'),'utf8'));
 assert.equal(result.error,undefined,result.error+'\n'+result.stack);
 for(const {formats,internal,pasted} of result.publicClipboard){
  assert.match(internal,/\\mtpile/);
  for(const type of ['text/plain','application/x-latex']){
   assert.match(formats[type],/\\begin\{gathered\}/);
   assert.doesNotMatch(formats[type],/\\(?:mt[A-Za-z]+|htmlData|!)/);
   assert.deepEqual(validateLatex(formats[type]),[]);
  }
  assert.match(formats['application/json+mathlive'],/mtpile/);
  assert.match(oleLatex(makeOle(pasted)),/\\begin\{gathered\}/);
 }
 for(const type of ['text/plain','application/x-latex']){
  assert.match(result.packageClipboard.formats[type],/\\overbracket.*\\sout/);
  assert.doesNotMatch(result.packageClipboard.formats[type],/\\(?:overbrace|enclose)/);
 }
 assert.match(oleLatex(makeOle(result.packageClipboard.pasted)),/\\overbracket.*\\sout/);
 assert.equal(result.inside.rootScope,'inside');
 for(const key of ['root','placeholder','adjacent','stacked','fractionStacked','fractionAdjacent']){
  const ole=makeOle(result[key]),latex=oleLatex(ole);assert.deepEqual(makeOle(latex),ole,`${key}: Equation Native round trip retains edited structure and placement`);
 }
 const variations=latex=>{const found=[];const walk=nodes=>{for(const node of nodes){if(node.type===3&&node.selector===16)found.push(node.variation);if(node.children)walk(node.children);}};walk(inspectOle(makeOle(latex)).parsed.records);return found;};
 assert.deepEqual(variations(result.adjacent),[0x70,0x30],'the native record stores right-side placement on the second sum only');
 assert.deepEqual(variations(result.stacked),[0x70,0x70],'the native record stores above/below placement');
 assert.deepEqual(variations(result.fractionAdjacent),[0x30],'right-side placement survives inside a numerator');
 assert.deepEqual(variations(result.fractionStacked),[0x70],'stacked placement survives inside a numerator');
 assert.equal(result.integrals.length,16);
 for(const latex of result.integrals){const ole=makeOle(latex);assert.deepEqual(makeOle(oleLatex(ole)),ole);assert.ok((await renderNative(ole,{raster:false})).svg.includes('<svg'),'edited integral has a native preview');}
 assert.equal(result.reopened.length,reopened.length);
 for(let index=0;index<reopened.length;index++)assert.deepEqual(makeOle(result.reopened[index]),makeOle(reopened[index]),`actual MathLive reopen preserves the integral Native record ${index}: ${reopened[index]} -> ${result.reopened[index]}`);
 for(let index=0;index<reopened.length;index++)assert.deepEqual(makeOle(result.reopenedEdited[index]),makeOle(reopened[index].replace('{a}','{q}')),'editing a reopened lower limit preserves the original integral glyph/template');
 assert.deepEqual(makeOle(result.preservedIntegral),makeOle('\\mtintB{1}{x}{a}{b}'));
});
