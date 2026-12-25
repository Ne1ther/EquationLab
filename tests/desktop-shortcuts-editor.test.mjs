import test from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import vm from 'node:vm';
import {inspectOle, makeOle, oleLatex} from '../src/native.mjs';
import {buildMathLiveEditor} from '../packaging/mathlive-editor.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const run=promisify(execFile);
const source=name=>readFile(join(root,'desktop',name),'utf8');
const app=await source('app.js');
const controller=await source('draft-recovery.js');

test('Silent switch keeps its own recovery slot after clearing the active autosave',async()=>{
 const context=vm.createContext({clearTimeout,setTimeout});
 vm.runInContext(controller,context);
 const records=new Map();
 let current={draft:{latex:'first',mode:'rebuild'}},fail=false,afterSave;
 const recovery=context.createDraftRecovery({
  id:'live',capture:()=>current,native:async(action,payload)=>{
   const id=payload.clientId;
   if(action==='draftStatus')return {available:false};
   if(action==='draftSave'){
    if(fail)throw Error('disk full');
    records.set(id,payload.draft);afterSave?.();return {saved:true,updatedAt:123};
   }
   if(action==='draftClear'){records.delete(id);return {};}
   if(action==='draftRestore')return {draft:records.get(payload.id)};
   assert.fail(action);
  }
 });
 await recovery.initialize();
 await recovery.flush();
 current={draft:{latex:'last edit',mode:'rebuild'}};
 assert.equal(await recovery.archive('backup'),true);
 await recovery.clear();
 current=null;
 assert.equal(await recovery.flush(),true);
 assert.equal(records.get('backup').latex,'last edit');
 assert.equal(recovery.available.id,'backup');
 assert.equal(await recovery.restore(({draft})=>draft.latex==='last edit'),true);
 current={draft:{latex:'pending'}};
 fail=true;await assert.rejects(recovery.archive('backup'),/disk full/);
 assert.equal(records.get('backup').latex,'last edit');
 fail=false;afterSave=()=>{current={draft:{latex:'newer input'}};};
 assert.equal(await recovery.archive('backup'),false,'a late save cannot approve replacing newer input');
 await recovery.clear();
});

test('Bridge rejects all outstanding requests on loss and ignores late replies',async()=>{
 const w={addEventListener(){},webkit:{messageHandlers:{native:{postMessage(){}}}}};
 const c=vm.createContext({window:w,pending:new Map(),sequence:0});
 vm.runInContext(app.slice(app.indexOf('window.nativeReply='),app.indexOf('window.wordDocumentWorkspace=')),c);
 const first=c.native('validate');
 w.webkit.messageHandlers.native.postMessage=()=>{throw Error('lost bridge');};
 const results=await Promise.allSettled([first,c.native('draftSave')]);
 assert.ok(results.every(r=>r.status==='rejected'&&r.reason.message==='lost bridge'));
 assert.equal(c.pending.size,0);
 w.nativeReply({id:'1',result:{ok:true,data:123}});
 assert.equal(c.pending.size,0);
});

test('All silent confirmations await backup and a failed save vetoes replacement',async()=>{
 const w={addEventListener(){},webkit:{messageHandlers:{native:{postMessage({id}){
  w.nativeReply({id,result:{ok:true,data:{discard:true,backupRequired:true}}});
 }}}}};
 const c=vm.createContext({window:w,pending:new Map(),sequence:0});
 vm.runInContext(app.slice(app.indexOf('window.nativeReply='),app.indexOf('window.wordDocumentWorkspace=')),c);
 for(const options of [{newFormula:true},{document:true},{browsing:true},{characterMode:true},{closing:true}]){
  for(const ok of [false,true]){
   let saved=false;
   w.backupBeforeReplacement=async()=>{await Promise.resolve();saved=true;return ok;};
   const result=await c.native('confirmWordSessionSwitch',options);
   assert.equal(saved,true);assert.equal(result.discard,ok);
  }
 }
});

test('Greek prefix covers both cases, consumes exactly one letter and expires after three seconds',async()=>{
 let handler,callback,timeout,inserted=[];
 const field={inlineShortcuts:{},keybindings:[],focus(){},insert:value=>inserted.push(value.trim()),addEventListener(name,fn){if(name==='keydown')handler=fn;}};
 const w={addEventListener(){}};
 const c=vm.createContext({window:w,clearTimeout(){callback=null;},setTimeout(fn,ms){callback=fn;timeout=ms;return 1;}});
 vm.runInContext(await source('editor-shortcuts.js'),c);
 const keys=w.installClassicShortcuts(field,{groups:{'常用结构':[],'积分与求和':[]},canEdit:()=>true,changed(){},refresh(){}});
 const key=(k,options={})=>{
  const e={key:k,preventDefault(){this.prevented=true;},stopImmediatePropagation(){},...options};
  handler(e);return !!e.prevented;
 };
 const mapping={
  a:'alpha',b:'beta',g:'gamma',d:'delta',e:'varepsilon',z:'zeta',h:'eta',q:'theta',i:'iota',k:'kappa',l:'lambda',
  m:'mu',n:'nu',x:'xi',p:'pi',r:'rho',s:'sigma',t:'tau',u:'upsilon',f:'phi',j:'varphi',c:'chi',y:'psi',w:'omega',
  G:'Gamma',D:'Delta',Q:'Theta',L:'Lambda',X:'Xi',P:'Pi',S:'Sigma',U:'Upsilon',F:'Phi',Y:'Psi',W:'Omega'
 };
 for(const [k,name] of Object.entries(mapping)){
  assert.ok(key('g',{ctrlKey:true}));
  assert.equal(keys.status,'希腊字母前缀 (G)：等待按键…');
  assert.ok(key(k,{shiftKey:k===k.toUpperCase()}));
  assert.equal(inserted.pop(),'\\'+name);
  assert.equal(key(k),false);assert.equal(keys.status,'');
 }
 keys.run('greek');assert.ok(key('Escape'));assert.equal(key('a'),false);
 keys.run('greek');assert.equal(timeout,3000);callback();assert.equal(key('a'),false);
 assert.equal(key('g',{ctrlKey:true,isComposing:true}),false);
 assert.deepEqual(inserted,[]);
});

// Executed inside the project's offscreen WKWebView, with the packaged
// MathLive adapter. The native host is a timing stub and never opens Office.
async function exerciseCanvas(){
 const field=document.getElementById('formula'),latex=document.getElementById('latex');
 const result={errors:window.errors,checks:[]};
 const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const verify=(value,what)=>{if(!value)throw Error(what+' | '+field.value);};
 // WKWebView posts bridge replies asynchronously, especially under suite load.
 const waitForBridge=async(predicate,what)=>{
  const end=Date.now()+1000;
  while(!predicate()&&Date.now()<end)await sleep(15);
  verify(predicate(),what);
 };
 const lastState=()=>Object.assign({},...imeRequests.filter(x=>x.action==='workbenchState').map(x=>x.payload));
 const check=async(name,fn)=>{
  try{await fn();result.checks.push({name});}
  catch(e){result.checks.push({name,error:e.message+' '+e.stack});}
 };
 const load=(text,select=true)=>{
  field.focus();field.mode='math';field.value=text;
  field.selection=select?{ranges:[[0,field.lastOffset]],direction:'backward'}:field.lastOffset;
  changed(false,{typing:false});window.resetEditorHistory();
 };
 const key=(code,opts={},target=field)=>{
  const e=new KeyboardEvent('keydown',{code,key:code.replace('Key','').toLowerCase(),bubbles:true,cancelable:true,...opts});
  target.dispatchEvent(e);return e.defaultPrevented;
 };
 const cmd={metaKey:true},ctrl={ctrlKey:true},shift={metaKey:true,shiftKey:true};
 await window.desktopTypographyReady;
 await check('source input, asynchronous validation and native text undo',async()=>{
  load('x');latex.focus();latex.value='x  + y ';latex.setSelectionRange(2,2);
  latex.dispatchEvent(new Event('input',{bubbles:true}));
  await validateEditor();
  verify(latex.value==='x  + y '&&latex.selectionStart===2,'raw source and caret');
  verify(field.value.replaceAll(' ','')==='x+y','canvas preview');
  verify(!key('KeyZ',cmd,latex),'textarea must own undo');
  field.focus();verify(latex.value===field.value,'normalize on blur');
  const input=document.createElement('input');
  document.getElementById('character-editor').append(input);
  const container=input.parentElement;container.hidden=false;document.getElementById('source-panel').hidden=false;input.focus();
  verify(webTextFocused()&&!key('KeyZ',cmd,input),'character editor owns undo');
  input.remove();container.hidden=true;document.getElementById('source-panel').hidden=true;
 });
 await check('structure shortcuts and Emacs overrides',async()=>{
  for(const [code,flags,fragment] of [
   ['KeyF',cmd,'\\frac'],['KeyF',ctrl,'\\frac'],['Slash',cmd,'\\sfrac'],
   ['KeyR',cmd,'\\sqrt'],['KeyR',ctrl,'\\sqrt'],['KeyR',{...ctrl,altKey:true},'\\sqrt['],
   ['KeyL',cmd,'_'],['KeyE',cmd,'^'],['KeyH',ctrl,'^'],['KeyJ',cmd,'_'],
   ['KeyI',ctrl,'\\int'],['KeyI',shift,'\\int'],['Digit9',shift,'\\left('],
   ['BracketLeft',cmd,'\\left['],['BracketLeft',shift,'\\left\\{']
  ]){
   load('x');verify(key(code,flags),code+' not captured');
   verify(field.value.includes(fragment)&&field.value.includes('x'),code+' should keep x in '+fragment);
   if(code==='KeyJ')verify(field.value.includes('^'),'both script slots');
  }
  for(const code of ['KeyB','KeyL','KeyE']){load('x');verify(key(code,ctrl),'blocked default '+code);}
  verify(!key('KeyH',cmd),'leave system Hide intact');
  verify(!field.keybindings.some(b=>/^ctrl\+[fbhle]$/i.test(b.key)),'remove built-in bindings');
  verify(field.inlineShortcuts[':=']==='\\coloneqq'&&!['dx','ii','argmin','argmax'].some(k=>field.inlineShortcuts[k]),'unsupported substitutions');
  load('x');key('KeyM',shift);
  await waitForBridge(()=>imeRequests.some(r=>r.action==='showMatrixBuilder'),'matrix sheet');
  key('Digit0',cmd);key('Equal',shift);verify(workbenchZoom===125,'zoom in');key('Minus',cmd);verify(workbenchZoom===100,'zoom out');
 });
 await check('one-shot Greek prefix reaches the status bar',async()=>{
  load('',false);key('KeyG',ctrl);
  await waitForBridge(()=>lastState().message?.includes('(G)'),'status bar');
  key('KeyA');verify(field.value.trim()==='\\alpha','insert alpha');
  key('KeyG',ctrl);key('KeyQ',{shiftKey:true});verify(field.value.includes('\\Theta'),'insert Theta');
  key('KeyG',ctrl);verify(key('Escape',{key:'Escape'}),'cancel prefix');
  await waitForBridge(()=>!lastState().message.includes('(G)'),'clear status');
 });
 await check('typing faces and text mode',async()=>{
  for(const [code,flags,face] of [['KeyB',cmd,'mathbf'],['KeyI',cmd,'mathit'],['KeyR',{...cmd,altKey:true},'mathrm']]){
   load('',false);verify(key(code,flags),'typing face');
   field.executeCommand(['typedText','w']);changed(false);
   verify(field.value.includes('\\'+face),'applied '+face);
   field.executeCommand(['typedText','v']);changed(false);
   verify(field.value.includes('wv}'),'retain face for second letter '+face);
   key(code,flags);field.executeCommand(['typedText','t']);changed(false);
   verify(field.value.endsWith('}t'),'toggle off '+face);
  }
  load('',false);verify(key('KeyE',shift)&&field.mode==='text','empty text mode');
  field.executeCommand(['typedText','a b']);changed(false);
  verify(field.value.includes('\\text{'),'text slot');
  load('xy');await workbenchAction('classicShortcut',{command:'text'});
  verify(field.value.includes('\\text{')&&field.value.includes('xy'),'selection to text');
 });
 await check('typography, preset, history, and redo aliases',async()=>{
  load('x',false);
  const current=()=>window.desktopTypographySnapshot(),before=current();
  await workbenchAction('sceneSizePreset',{steps:[{action:'field',id:'sizes-0',value:'24'},{action:'field',id:'sizes-1',value:'60'}]});
  verify(current().sizes[0].value==='24','scene preset');
  key('KeyZ',cmd);verify(JSON.stringify(current())===JSON.stringify(before),'single undo for all size fields');
  key('KeyY',ctrl);verify(current().sizes[1].value==='60','ctrl Y');
  key('KeyZ',cmd);key('KeyY',shift);verify(current().sizes[0].value==='24','shift cmd Y');
  await workbenchAction('field',{id:'font-12',value:'PingFang SC'});
  await document.getElementById('desktop-factory-fonts').onclick();
  verify(current().styles[12].font==='PingFang SC'&&current().sizes[0].value==='12','keep East Asian font');
  key('KeyZ',cmd);verify(current().sizes[0].value==='24','undo factory');
  key('KeyZ',cmd);verify(current().styles[12].font===before.styles[12].font,'undo font');
  await workbenchAction('userPresetsLoad',{kind:'style',name:'Paper'});
  verify(current().sizes[0].value==='14','load saved preset');key('KeyZ',cmd);
  verify(current().sizes[0].value==='24','undo custom preset');key('KeyZ',shift);
  verify(window.desktopUserPresetsSnapshot().activeCustomPreset?.name==='Paper','redo active preset');
 });
 await check('MathLive undo boundary, styled clipboard and wrappers',async()=>{
  load('\\pi');
  const manager=field._mathfield.undoManager;
  manager.snapshot('insert-shortcut');
  verify(key('KeyB',cmd)&&manager.lastOp!=='insert-shortcut'&&!manager.canUndo(),'detach pi from MathLive undo');
  field.executeCommand('deleteBackward');changed(false);
  verify(!field.value.includes('pi'),'backspace did not resurrect the shortcut');
  key('KeyZ',cmd);verify(field.value.includes('\\mathbf'),'one undo restores styled pi');
  field.value='w';verify(manager.lastOp!=='insert-shortcut'&&!manager.canUndo(),'external value resets undo');
  for(const name of ['boldsymbol','mathbf']){
   load('w');await workbenchAction('applySelectionStyle',{style:name});
   const data=new Map(),event=new Event('copy',{bubbles:true,cancelable:true});
   Object.defineProperty(event,'clipboardData',{value:{setData:(k,v)=>data.set(k,v)}});
   field.dispatchEvent(event);
   verify(data.get('text/plain')==='\\'+name+'{w}'&&data.get('application/x-latex')===data.get('text/plain'),'copy '+name);
  }
  for(const command of ['boxed','overline','underline','vec','cancel']){
   load('xy');verify(await workbenchAction('wrapSelection',{command}),'wrap '+command);
   verify(field.value.includes('\\'+command),'missing '+command);
   verify(await workbenchAction('wrapSelection',{command}),'unwrap '+command);
   verify(field.value==='xy'&&field.selection.direction==='backward','restore '+command);
  }
 });
 await check('deleted macro anchors and User 1/2 families',async()=>{
  load('\\mtslot{10}{ab}',false);
  const macro=field._mathfield.model.atoms.find(a=>a.type==='macro'&&a.command==='\\mtslot');
  const marker=macro.body[1];
  marker.removeChild(marker.body[1]);
  macro.addChildrenAfter(marker.removeBranch('body'),marker);macro.removeChild(marker);
  window.syncEquationMacros(field);
  verify(field.value==='\\mtslot{10}{b}'&&macro.body[1].command==='\\htmlData','restore live remainder and marker');
  load('\\mtintB{7}{x}{ab}{c}',false);
  const integral=field._mathfield.model.atoms.find(a=>a.command==='\\mtintB');
  const lower=integral.body[1].subscript[1];
  lower.removeChild(lower.body[2]);
  const parent=lower.parent;
  parent.addChildrenAfter(lower.removeBranch('body'),lower);parent.removeChild(lower);
  window.syncEquationMacros(field);
  verify(field.value==='\\mtintB{7}{x}{a}{c}','recover only the edited lower limit');
  for(const [slot,family] of [[10,'Georgia'],[11,'Arial']]){
   await workbenchAction('field',{id:'font-'+(slot-1),value:family});
   load('x');verify(await workbenchAction('applySelectionSlot',{slot}),'set user slot');
   verify(key('KeyB',cmd),'apply bold to slot');
   verify(field.value.includes('\\mtfont')&&field.value.includes(family),'user family '+family);
  }
 });
 await check('matrix row and column cap via private keyboard commands',async()=>{
  for(const [axis,separator] of [['Row','\\\\'],['Column','&']]){
   load('\\begin{matrix}'+Array(31).fill('x').join(separator)+'\\end{matrix}',false);
   const editor=field._mathfield,model=editor.model;
   field.position=model.offsetOf(model.atoms.find(a=>a.value==='x'));
   const before=field.value;
   verify(matrixContext()?.[axis==='Row'?'rows':'columns']===31,axis+' fixture');
   editor.executeCommand('add'+axis+'After');editor.insert(separator);
   editor.executeCommand('performWithFeedback(add'+axis+'After)');
   verify(field.value===before,axis+' overflow');
  }
 });
 await check('zoomed caret follows the outer scroller and clips the outline',async()=>{
  const wrap=field.closest('.math-wrap');
  wrap.style.maxHeight='155px';
  try{
   await workbenchAction('zoom',{value:300});
   load('\\begin{matrix}'+Array(8).fill('x').join('\\\\')+'\\end{matrix}',false);
   const model=field._mathfield.model;
   field.position=model.offsetOf(model.atoms.findLast(a=>a.value==='x'));
   window.flushEquationMathfieldRender(field);
   wrap.scrollTop=0;field.onScrollIntoView(field._mathfield);
   await sleep(90);
   const clip=wrap.getBoundingClientRect();
   const caret=field.shadowRoot.querySelector('.ML__caret').getBoundingClientRect();
   verify(wrap.scrollTop>0&&caret.top>=clip.top-1&&caret.bottom<=clip.bottom+1,'scroll to last row');
   const outline=document.querySelector('.editor-structure-boundary');
   window.editorStructure.refresh();await sleep(65);
   const rect=outline.getBoundingClientRect();
   verify(!outline.hidden&&rect.top>=clip.top-1&&rect.bottom<=clip.bottom+1,'outline clipped to viewport');
   wrap.scrollTop=0;window.editorStructure.refresh();await sleep(65);
   verify(outline.hidden,'hide entirely offscreen outline');
  }finally{
   wrap.style.maxHeight='';await workbenchAction('zoom',{value:100});
  }
 });
 await check('the radical sign and its rule highlight together',async()=>{
  load('\\sqrt{x}',false);
  const model=field._mathfield.model;
  field.position=model.offsetOf(model.atoms.find(a=>a.value==='x'));
  window.flushEquationMathfieldRender(field);await sleep(65);
  const sign=field.shadowRoot.querySelector('.ML__contains-caret .ML__sqrt-sign');
  const rule=field.shadowRoot.querySelector('.ML__contains-caret .EL__radical-rule-layout');
  verify(sign&&rule&&getComputedStyle(sign).color===getComputedStyle(rule).color,'radical highlight');
 });
 await check('new and favorite protect the last edit, including a failed backup',async()=>{
  load('x+7',false);
  verify(await window.nativeNew(),'new draft');
  verify(!field.value&&window.draftRecoveryState.available,'recovery record offered');
  const slot=window.draftRecovery.available.id;
  await window.nativeFlushDraft();
  verify(window.testDrafts.get(slot)?.latex==='x+7','new draft retained the previous formula');
  favorites=[{latex:'y+2'}];load('x+9',false);
  verify(await window.nativeFavorite(0),'load favorite');
  verify(field.value==='y+2'&&window.testDrafts.get(slot)?.latex==='x+9','favorite preserved previous formula');
  window.rejectDraft=true;
  try{
   verify(!await window.nativeNew(),'failed backup blocks new');
   verify(field.value==='y+2'&&window.testDrafts.get(slot)?.latex==='x+9','failed backup retained both equations');
  }finally{window.rejectDraft=false;}
  verify(await window.nativeRestoreDraft()&&field.value==='x+9','read chosen backup');
  await window.nativeFlushDraft();
  const nextSlot=window.draftRecovery.available.id;
  verify(nextSlot!==slot&&window.testDrafts.get(nextSlot)?.latex==='y+2','autosaving after restore preserves replaced draft');
  verify(await window.nativeRestoreDraft()&&field.value==='y+2','recover the intervening edit');
  verify(window.draftRecovery.available.id===slot,'restore alternates two slots without accumulating files');
 });
 await check('MathLive hides native metadata and preserves edited macros and glyphs',async()=>{
  const glyphs='\\iddots+\\wedgeq+\\vardiamondsuit+\\varheartsuit+\\Digamma';
  const inspect=async()=>{
   await sleep(80);
   const content=field.shadowRoot.querySelector('[part=content] .ML__base');
   verify(content&&!content.querySelector('.ML__error')&&!field._mathfield.model.atoms.some(a=>a.type==='error'),'MathLive error');
   const text=content.textContent;
   verify(!/\d/.test(text)&&[...'abcd⋰≙♦♥Ϝ'].every(c=>text.includes(c)),'rendered content '+text);
  };
  load(window.nativeMacroSample,false);await inspect();
  const model=field._mathfield.model;
  for(const [from,to] of [['x','y'],['a','q']]){
   const pos=model.offsetOf(model.atoms.find(a=>a.value===from&&a.type!=='first'));
   field.selection={ranges:[[pos-1,pos]]};
   field.insert(to,{selectionMode:'after'});window.syncEquationMacros(field);
  }
  const edited=field.value;
  verify(edited.includes('\\mtcmyk{100}{320}{900}{253}{y}\\mtspace{7}')&&edited.includes('\\mtpartition{023}{320}')&&edited.includes('q'),'edited macro arguments');
  verify(edited.replaceAll(' ','').endsWith(glyphs)&&!edited.includes('htmlData'),'preserved glyph names');
  result.editedMacro=edited;
  load(edited,false);verify(field.value===edited,'reopening preserves macro fields');
 });
 await check('EQP comments stay with the imported formula',async()=>{
  const exported=async()=>{
   await window.desktopExportPreferences();
   return imeRequests.findLast(r=>r.action==='preferencesExport').payload.originalText;
  };
  await window.desktopImportPreferences();
  verify((await exported())==='; old comment\n[Unknown]','imported text is retained');
  window.desktopTypographyLoad(window.testProfile);
  verify((await exported())===null,'formula switch discards imported text');
  await window.desktopImportPreferences();
  window.desktopTypographyNew();
  verify((await exported())===null,'new draft discards imported text');
 });
 await check('empty file publishes native OMML count without replacing the active edit',async()=>{
  load('x+1',false);window.setWorkbenchLanguage('en');
  for(const count of [1,3]){
   window.testOMMLCount=count;await window.nativeOpen();
   verify(document.getElementById('message').textContent.endsWith(count===1?'1 native Word OMML equation.':'3 native Word OMML equations.'),'OMML plural');
  }
  await waitForBridge(()=>lastState().ommlCount===3,'OMML count');
  verify(lastState().wordDocumentTotal===0&&field.value==='x+1','OMML empty state');
 });
 await check('Character-only selection locks structure and ruler in both languages',async()=>{
  const formulaMessages={zh:'结构只读，可替换字符。',en:'Replace characters only.'};
  source={objects:[{index:0,latex:'x',charactersOnly:true,formulaMessages,ruler:[],characters:[{offset:12,char:'x',editable:true}],typography:window.testProfile}]};
  selectObject(0,{scheduleValidation:false});
  const input=document.querySelector('#character-editor input');
  verify(mode==='characters'&&field.readOnly&&latex.readOnly&&input&&!input.disabled&&!input.readOnly,'editable characters');
  verify(document.getElementById('mode-rebuild').disabled&&!switchEditMode('rebuild'),'structure disabled');
  verify(!await workbenchAction('ruler',{tabs:[{position:32,type:1}]})&&!await workbenchAction('restoreRuler'),'ruler disabled');
  for(const lang of ['zh','en']){
   window.setWorkbenchLanguage(lang);
   verify(document.getElementById('mode-note').textContent===formulaMessages[lang],'translated restriction');
  }
 });
 await check('recovered document cannot overwrite its source',async()=>{
  source={recoveredDraft:true,objects:[{index:0,latex:'x',characters:[],typography:window.testProfile}]};
  selectObject(0,{scheduleValidation:false});
  verify(!document.getElementById('mode-rebuild').disabled&&!field.readOnly,'structure enabled again');
  verify(document.getElementById('save-edit').hidden&&document.getElementById('arrange-source').hidden,'hide source actions');
  window.setWorkbenchLanguage('en');mode='characters';renderModes();
  verify(document.body.classList.contains('character-mode')&&document.getElementById('mode-note').textContent.match(/character/i),'translated mode');
 });
 return result;
}

test('Packaged MathLive editor in an isolated WKWebView', {skip:process.platform!=='darwin',timeout:65000}, async t=>{
 const dir=await mkdtemp(join(tmpdir(),'equationlab-shortcuts-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 await cp(join(root,'desktop'),dir,{recursive:true});
 const vendor=join(dir,'vendor'),mathliveDirectory=join(root,'node_modules/mathlive');
 await mkdir(vendor,{recursive:true});
 await buildMathLiveEditor({root,mathliveDirectory,output:join(vendor,'mathlive.min.js')});
 await cp(join(mathliveDirectory,'fonts'),join(vendor,'fonts'),{recursive:true});
 const file=join(dir,'index.html'),binary=join(dir,'webkit'),output=join(dir,'result.json');
 const prelude='<script>window.requestAnimationFrame=cb=>setTimeout(()=>cb(performance.now()),16);window.cancelAnimationFrame=clearTimeout;window.imeRequests=[];window.errors=[];window.equationLabWorkbenchVersion=2;window.addEventListener("error",e=>errors.push(e.message));</script>';
 const profile={styles:Array.from({length:12},(_,i)=>({id:i+1,font:i===11?'Songti SC':'Times New Roman',style:0})),
  sizes:[12,58,42,150,100].map((n,i)=>({value:String(n),unit:i?'%':'pt'})),extraSizes:[],spaces:[]};
 const sample='\\mtcmyk{100}{320}{900}{253}{x}\\mtspace{7}\\mtmatrix{1}{0}{1}{\\mtpartition{023}{320}{\\begin{array}{cc}a&b\\\\c&d\\end{array}}}'+'+\\iddots+\\wedgeq+\\vardiamondsuit+\\varheartsuit+\\Digamma';
 const mock='<script>window.nativeMacroSample='+JSON.stringify(oleLatex(makeOle(sample)))+';window.testProfile='+JSON.stringify(profile)+';('+function(){
  window.testDrafts=new Map();
  const original=window.nativeReply;
  window.nativeReply=({id,result})=>{
   const request=window.imeRequests.find(x=>x.id===id);
   if(request?.action==='open')result.data={objects:[],ommlCount:window.testOMMLCount};
   if(request?.action==='preferencesImport')result.data={profile:window.testProfile,originalText:'; old comment\n[Unknown]'};
   if(request?.action==='confirmWordSessionSwitch')result.data={discard:true,backupRequired:true};
   if(request?.action==='draftStatus')result.data={available:false};
   if(request?.action==='draftSave'){
    if(window.rejectDraft)result={ok:false,error:'disk unavailable'};
    else{
     window.testDrafts.set(request.payload.clientId,request.payload.draft);
     result.data={saved:true,updatedAt:Date.now()};
    }
   }
   if(request?.action==='draftClear')window.testDrafts.delete(request.payload.clientId);
   if(request?.action==='draftRestore')result.data={draft:window.testDrafts.get(request.payload.id)};
   if(request?.action==='typography-default')result.data={profile:window.testProfile,spaces:[],extraSizes:[]};
   if(request?.action==='userPresetsList')result.data={style:[{name:'Paper',typography:{sizes:{0:{value:'14',unit:'pt'}}}}],layout:[]};
   original({id,result});
  };
 }.toString()+')();</script>';
 const html=await readFile(file,'utf8');
 await writeFile(file,html.replace('<script src="vendor/mathlive.min.js">',prelude+'<script src="vendor/mathlive.min.js">')
  .replace('<script src="preferences.js">',mock+'<script src="preferences.js">')
  .replace('</body>','<script>window.ready=('+exerciseCanvas.toString()+')().then(data=>window.result=data).catch(error=>window.result={failure:String(error),errors:window.errors});window.readout=()=>window.result;</script></body>'));
 await run('/usr/bin/swiftc',[join(root,'tests/fixtures/ime-webkit.swift'),'-o',binary],{timeout:25000});
 await run(binary,[file,output],{timeout:35000});
 const result=JSON.parse(await readFile(output,'utf8'));
 assert.equal(result.failure,undefined,JSON.stringify(result));
 assert.deepEqual(result.errors,[],JSON.stringify(result));
 for(const {name,error} of result.checks)await t.test(name,()=>assert.equal(error,undefined));
 assert.equal(result.checks.length,16);
 assert.match(result.editedMacro,/\\\\\s*\\hline\s*\\end\{array\}/,'bottom border survives without a placeholder row');
 const expected=sample.replace('{x}','{y}').replace('{cc}a','{cc}q');
 assert.deepEqual(inspectOle(makeOle(result.editedMacro)).native,inspectOle(makeOle(expected)).native);
});

