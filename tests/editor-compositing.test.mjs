import test from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {buildMathLiveEditor} from '../packaging/mathlive-editor.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const view=name=>readFile(join(root,'macos','Views',name+'.swift'),'utf8');

test('Workbench surfaces use native fills and strokes without live material or shadow modifiers',async()=>{
 const names=['WorkbenchChrome','TemplateShelf','FormatInspector','WorkbenchView','FormulaSidebar','WorkbenchIdentity'];
 const views=Object.fromEntries(await Promise.all(names.map(async name=>[name,await view(name)])));
 for(const [name,source] of Object.entries(views)){
  assert.doesNotMatch(source,/\.shadow\s*\(|\.(?:ultraThin|thin|regular|thick|ultraThick)Material\b|\.background\(\s*\.bar\b/,name);
 }
 for(const name of names.slice(0,4)){
  assert.match(views[name],/\.background\(Color\(nsColor: \.windowBackgroundColor\)/,name);
 }
 assert.match(views.WorkbenchView,/NavigationSplitView/);
 assert.match(views.WorkbenchChrome,/\.strokeBorder\(/);
 assert.match(views.WorkbenchChrome,/WorkbenchSurface\.topSpecular/);
 assert.doesNotMatch(await view('ExportGraphicSheet'),/\.shadow\(\s*color:[^\n]*\.clear\b/);
 assert.doesNotMatch(views.FormatInspector,/mountedTabs\.contains\(\.spacing\)/);
 assert.match(views.FormatInspector,/\.allowsHitTesting\(isSelected\)[\s\S]*\.accessibilityHidden\(!isSelected\)[\s\S]*\.disabled\(!isSelected\)/);
});

test('The opaque WebKit canvas observes key and active changes without forcing window or layer opacity',async()=>{
 const canvas=await view('EquationCanvas'),lifecycle=await view('EditorWindowLifecycle');
 assert.doesNotMatch(canvas,/setValue\(false,\s*forKey:\s*"drawsBackground"\)/);
 assert.match(canvas,/web\.prepareSurface\([\s\S]*web\.loadFileURL/);
 assert.match(canvas,/NSWindow\.didResignKeyNotification/);
 assert.match(canvas,/NSApplication\.didResignActiveNotification/);
 assert.match(canvas,/\.isKeyWindow && .*\.isVisible && !.*\.isMiniaturized/);
 assert.match(lifecycle,/window\.animationBehavior = \.none/);
 assert.doesNotMatch(canvas+lifecycle,/\.(?:isOpaque|shouldRasterize|wantsLayer)\s*=/);
 const css=await readFile(join(root,'desktop','native.css'),'utf8');
 assert.doesNotMatch(css,/corner-shape|superellipse|will-change|backdrop-filter/);
 for(const [,selector,properties] of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)){
  if(/(?:\.math-viewport|#word-preview|#latex-details)(?::focus-within)?$/.test(selector.trim())){
   assert.doesNotMatch(properties,/box-shadow/);
  }
 }
 assert.match(css,/\.math-viewport:focus-within[^{]*\{[^}]*outline:2px solid/);
 assert.match(css,/data-dock-mode="focus"\] \.workbench-previews\{display:none/);
});

test('Packaged MathLive stops idle caret animation and only scrolls during an out-of-bounds drag',{
 skip:process.platform!=='darwin',timeout:45000
},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'equationlab-caret-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const mathliveDirectory=join(root,'node_modules','mathlive');
 await cp(join(mathliveDirectory,'fonts'),join(dir,'fonts'),{recursive:true});
 await buildMathLiveEditor({root,mathliveDirectory,output:join(dir,'mathlive.js')});
 for(const name of ['editor-viewport.js','native.css'])await cp(join(root,'desktop',name),join(dir,name));
 const input=join(dir,'fixture.html'),output=join(dir,'caret'),binary=join(dir,'webkit');
 await writeFile(input,`<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="native.css">
 <script src="mathlive.js"></script><script>
 MathfieldElement.fontsDirectory='fonts';MathfieldElement.soundsDirectory=null;
 // The test WKWebView has no NSWindow. Simulate its visibility and activation
 // notifications while retaining a real focused MathLive keyboard sink.
 let hidden=false;
 Object.defineProperty(document,'hidden',{get:()=>hidden});
 document.hasFocus=()=>true;
 window.requestAnimationFrame=callback=>setTimeout(()=>callback(performance.now()),16);
 window.cancelAnimationFrame=clearTimeout;
 </script><body class="native-layout">
 <div class="math-viewport"><div class="math-wrap"><math-field id="formula">x+1</math-field></div>
 <div class="equation-scrollbar" hidden><div></div></div></div>
 <script src="editor-viewport.js"></script><script>
 const field=document.getElementById('formula');
 field.mathVirtualKeyboardPolicy='manual';
 createEquationViewport(field,{getZoom:()=>100,onScaleChange(){}});
 const result={};
 globalThis.ready=(async()=>{
  await document.fonts.ready;
  field.focus();field.selection=1;
  await new Promise(resolve=>setTimeout(resolve,100));
  const selection=JSON.stringify(field.selection),value=field.value;
  const shadow=field.shadowRoot,caret=shadow.querySelector('.ML__caret');
  const carets=[caret,...['ML__text-caret','ML__latex-caret'].map(name=>{
   const node=document.createElement('span');node.className=name;shadow.append(node);return node;
  })];
  const moving=matchMedia('(prefers-reduced-motion:no-preference)').matches;
  function matches(active){
   return carets.every(node=>{
    const style=getComputedStyle(node,'::after');
    return active&&moving ? style.animationName==='ML__caret-blink' &&
     style.animationIterationCount==='6' && style.animationFillMode==='none' : style.animationName==='none';
   });
  }
  nativeSetEditorActive(true);result.active=matches(true);
  nativeSetEditorActive(false);result.inactive=matches(false);
  window.dispatchEvent(new Event('focus'));result.stillInactive=matches(false);
  nativeSetEditorActive(true);result.restored=matches(true);
  hidden=true;document.dispatchEvent(new Event('visibilitychange'));result.hidden=matches(false);
  hidden=false;document.dispatchEvent(new Event('visibilitychange'));result.visible=matches(true);
  window.dispatchEvent(new Event('blur'));result.blurred=matches(false);
  window.dispatchEvent(new Event('focus'));result.refocused=matches(true);
  result.preserved=field.value===value&&JSON.stringify(field.selection)===selection&&document.activeElement===field;
  const source=document.body.appendChild(document.createElement('textarea'));
  // A windowless view changes activeElement but omits native focus events.
  const sink=shadow.querySelector('[part=keyboard-sink]');
  source.focus();
  sink.dispatchEvent(new FocusEvent('blur',{composed:true,relatedTarget:source}));
  result.leftField=document.activeElement===source&&!field.hasAttribute('data-caret-active');
  sink.focus();
  sink.dispatchEvent(new FocusEvent('focus',{composed:true,relatedTarget:source}));
  result.enteredField=document.activeElement===field&&field.hasAttribute('data-caret-active');
  const content=shadow.querySelector('[part=content]'),box=content.getBoundingClientRect();
  content.setPointerCapture=content.releasePointerCapture=()=>{};
  const timers=new Set(),start=window.setInterval,stop=window.clearInterval;
  let starts=0;
  window.setInterval=(fn,delay)=>{const id=start(fn,delay);if(delay===32){timers.add(id);starts++;}return id;};
  window.clearInterval=id=>{timers.delete(id);stop(id);};
  function pointer(type,x){
   content.dispatchEvent(new PointerEvent(type,{bubbles:true,composed:true,cancelable:true,
    clientX:x,clientY:box.top+box.height/2,button:0,buttons:type==='pointerup'?0:1,isPrimary:true,pointerId:7}));
  }
  pointer('pointerdown',box.left-100);pointer('pointerup',box.left-100);
  pointer('pointerdown',box.left+12);pointer('pointerup',box.left+12);
  result.click=starts===0;
  pointer('pointerdown',box.left+50);pointer('pointermove',box.right+40);
  result.drag=timers.size===1;
  pointer('pointermove',box.left+90);result.returned=timers.size===0;
  pointer('pointermove',box.right+40);pointer('lostpointercapture',box.right+40);
  result.interrupted=starts===2&&timers.size===0;
  pointer('pointerup',box.right+40);
 })();
 globalThis.readout=()=>result;
 </script>`);
 const run=promisify(execFile);
 await run('/usr/bin/swiftc',[join(root,'tests','fixtures','radical-webkit.swift'),'-o',binary],{timeout:20000});
 await run(binary,[input,output,'--readout-only'],{timeout:20000});
 assert.deepEqual(JSON.parse(await readFile(output+'.json','utf8')),{
  active:true,inactive:true,stillInactive:true,restored:true,hidden:true,visible:true,blurred:true,refocused:true,
  preserved:true,leftField:true,enteredField:true,click:true,drag:true,returned:true,interrupted:true
 });
});
