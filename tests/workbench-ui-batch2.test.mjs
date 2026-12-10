import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

const html=await readFile(new URL('../desktop/index.html',import.meta.url),'utf8');
const css=await readFile(new URL('../desktop/native.css',import.meta.url),'utf8');
const app=await readFile(new URL('../desktop/app.js',import.meta.url),'utf8');
const localization=await readFile(new URL('../desktop/localization.js',import.meta.url),'utf8');

const slice=(from,to)=>{
 const start=app.indexOf(from);
 const end=to?app.indexOf(to,start):app.length;
 assert.ok(start>=0,`Missing start marker: ${from}`);
 assert.ok(end>start,`Missing end marker: ${to}`);
 return app.slice(start,end);
};

function createMockElement(id,extra={}){
 const classes=new Set();
 const attrs=new Map();
 const listeners=new Map();
 const styles=new Map();
 const el={
  id,
  textContent:'',
  title:'',
  dataset:{},
  classList:{
   toggle(name,force){const on=force===undefined?!classes.has(name):!!force;if(on)classes.add(name);else classes.delete(name);return on;},
   contains(name){return classes.has(name);},
  },
  style:{
   setProperty(k,v){styles.set(k,v);},
   getPropertyValue(k){return styles.get(k)??'';},
  },
  setAttribute(k,v){attrs.set(k,String(v));if(k==='title')this.title=String(v);},
  getAttribute(k){return attrs.get(k)??null;},
  addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push(fn);},
  dispatchEvent(ev){for(const fn of listeners.get(ev.type)??[])fn(ev);},
  click(){this.dispatchEvent({type:'click',target:this,stopPropagation(){}});},
  closest(sel){return sel==='[data-dock-mode]'&&this.dataset.dockMode?this:null;},
  querySelector(){return null;},
  querySelectorAll(){return [];},
  ...extra,
 };
 return el;
}

function createBatch2Harness({appearance,storage={}}={}){
 const store=new Map(Object.entries(storage));
 const messages=[];
 const inserted=[];
 let changedCount=0,viewportRefreshes=0,structureRefreshes=0;

 const backdropLabel={textContent:'自动'};
 const toggle=createMockElement('preview-backdrop-toggle',{
  querySelector(sel){return sel==='.preview-backdrop-label'?backdropLabel:null;},
 });
 const paper=createMockElement('desktop-font-preview');
 const zoom=createMockElement('word-preview-zoom');
 const dockButtons=['split','preview','latex','focus'].map(mode=>createMockElement(`dock-${mode}`,{
  dataset:{dockMode:mode},
 }));
 const dockGroup=createMockElement('workbench-dock-mode',{
  querySelectorAll(sel){return sel==='[data-dock-mode]'?dockButtons:[];},
 });
 const elements=new Map([
  ['desktop-font-preview',paper],
  ['preview-backdrop-toggle',toggle],
  ['word-preview-zoom',zoom],
  ['workbench-dock-mode',dockGroup],
 ]);
 const $=id=>{
  if(!elements.has(id))elements.set(id,createMockElement(id));
  return elements.get(id);
 };
 const body=createMockElement('body');
 const docEl={
  lang:'zh-Hans',
  dataset:appearance?{appearance}:{},
  style:{setProperty(){}},
 };
 const mfListeners=new Map();
 const mf={
  readOnly:false,
  insert(text,options){inserted.push({text,options});},
  addEventListener(type,fn){mfListeners.set(type,fn);},
 };

 const context=vm.createContext({
  window:{
   workbenchEnglish:false,
   editorIsComposing:()=>false,
   editorStructure:{refresh(){structureRefreshes++;}},
  },
  document:{
   documentElement:docEl,
   body,
   getElementById:id=>$(id),
   querySelector(){return null;},
   querySelectorAll(){return [];},
  },
  localStorage:{
   getItem(k){return store.has(k)?store.get(k):null;},
   setItem(k,v){store.set(k,String(v));},
  },
  MathfieldElement:{locale:'zh-cn'},
  $,
  mf,
  editorViewport:{refresh(){viewportRefreshes++;}},
  changed(){changedCount++;},
  message:(text,error=false)=>messages.push({text,error}),
 });

 const code=[
  slice('function syncPreviewBackdrop(',"$('mode-characters').textContent"),
  localization,
 ].join('\n');
 vm.runInContext(code,context);

 return {
  context,paper,toggle,backdropLabel,dockGroup,dockButtons,body,docEl,mf,store,
  messages,inserted,
  getStats:()=>({changedCount,viewportRefreshes,structureRefreshes}),
  clickDock(mode){
   const button=dockButtons.find(b=>b.dataset.dockMode===mode);
   assert.ok(button);
   dockGroup.dispatchEvent({type:'click',target:button,stopPropagation(){}});
  },
  pasteIntoCanvas({flavors={},readOnly=false,composing=false}={}){
   mf.readOnly=readOnly;
   context.window.editorIsComposing=()=>composing;
   let prevented=false,stopped=false;
   const handled=context.window.handleMathfieldPaste({
    clipboardData:{
     types:Object.keys(flavors),
     getData:type=>flavors[type]??'',
    },
    preventDefault(){prevented=true;},
    stopImmediatePropagation(){stopped=true;},
   });
   return {handled,prevented,stopped};
  },
 };
}

test('Preview backdrop defaults to auto and follows App light/dark appearance dynamically',()=>{
 // Starts in dark appearance -> auto selects soft dark paper (#1b1e24).
 const dark=createBatch2Harness({appearance:'dark'});
 assert.equal(dark.paper.dataset.backdropMode,'auto');
 assert.equal(dark.paper.dataset.backdrop,'dark');
 assert.equal(dark.paper.style.getPropertyValue('--word-preview-paper'),'#1b1e24');
 assert.equal(dark.toggle.getAttribute('aria-pressed'),'true');
 assert.equal(dark.backdropLabel.textContent,'自动');

 // Switching App to light appearance updates auto backdrop immediately (no residual black brick).
 dark.docEl.dataset.appearance='light';
 dark.context.window.syncPreviewBackdropControl();
 assert.equal(dark.paper.dataset.backdropMode,'auto');
 assert.equal(dark.paper.dataset.backdrop,'light');
 assert.equal(dark.paper.style.getPropertyValue('--word-preview-paper'),'#ffffff');
 assert.equal(dark.toggle.getAttribute('aria-pressed'),'false');
 assert.equal(dark.backdropLabel.textContent,'自动');

 // In English, auto label reads "Auto".
 dark.context.window.setWorkbenchLanguage('en');
 assert.equal(dark.backdropLabel.textContent,'Auto');

 // In light appearance, click cycle is auto -> dark -> light -> auto.
 dark.toggle.click();
 assert.equal(dark.paper.dataset.backdropMode,'dark');
 assert.equal(dark.paper.dataset.backdrop,'dark');
 assert.equal(dark.backdropLabel.textContent,'Dark');
 dark.toggle.click();
 assert.equal(dark.paper.dataset.backdropMode,'light');
 assert.equal(dark.paper.dataset.backdrop,'light');
 assert.equal(dark.backdropLabel.textContent,'Light');
 dark.toggle.click();
 assert.equal(dark.paper.dataset.backdropMode,'auto');
 assert.equal(dark.store.get('equationlab.preview-backdrop'),'auto');
 assert.equal(dark.backdropLabel.textContent,'Auto');

 // In dark appearance, click cycle flips immediately: auto -> light -> dark -> auto.
 dark.docEl.dataset.appearance='dark';
 dark.context.window.syncPreviewBackdropControl();
 assert.equal(dark.paper.dataset.backdrop,'dark');
 dark.toggle.click();
 assert.equal(dark.paper.dataset.backdropMode,'light');
 assert.equal(dark.paper.dataset.backdrop,'light');
 dark.toggle.click();
 assert.equal(dark.paper.dataset.backdropMode,'dark');
 assert.equal(dark.paper.dataset.backdrop,'dark');
 dark.toggle.click();
 assert.equal(dark.paper.dataset.backdropMode,'auto');
 assert.equal(dark.paper.dataset.backdrop,'dark');
});

test('Bottom dock 4-mode switcher persists mode, updates ARIA/labels, and triggers viewport refresh',()=>{
 const h=createBatch2Harness({appearance:'light'});
 assert.equal(h.body.dataset.dockMode,'split');
 assert.equal(h.dockButtons[0].classList.contains('selected'),true);
 assert.equal(h.dockButtons[0].getAttribute('aria-pressed'),'true');
 assert.deepEqual(h.dockButtons.map(b=>b.textContent),['双栏','仅预览','仅源码','专注画布']);

 h.clickDock('focus');
 assert.equal(h.body.dataset.dockMode,'focus');
 assert.equal(h.store.get('equationlab.dock-mode'),'focus');
 assert.equal(h.dockButtons[3].classList.contains('selected'),true);
 assert.equal(h.dockButtons[3].getAttribute('aria-pressed'),'true');
 assert.equal(h.dockButtons[0].getAttribute('aria-pressed'),'false');
 assert.equal(h.getStats().viewportRefreshes,1);
 assert.equal(h.getStats().structureRefreshes,1);

 h.clickDock('preview');
 assert.equal(h.body.dataset.dockMode,'preview');
 assert.equal(h.store.get('equationlab.dock-mode'),'preview');

 h.clickDock('latex');
 assert.equal(h.body.dataset.dockMode,'latex');
 assert.equal(h.store.get('equationlab.dock-mode'),'latex');

 h.context.window.setWorkbenchLanguage('en');
 assert.deepEqual(h.dockButtons.map(b=>b.textContent),['Split','Preview','LaTeX','Focus']);
 assert.equal(h.dockGroup.getAttribute('aria-label'),'Bottom panels');

 // Restores valid persisted dock mode and falls back to split on invalid value.
 const restored=createBatch2Harness({storage:{'equationlab.dock-mode':'focus'}});
 assert.equal(restored.body.dataset.dockMode,'focus');
 const invalid=createBatch2Harness({storage:{'equationlab.dock-mode':'invalid-mode'}});
 assert.equal(invalid.body.dataset.dockMode,'split');
});

test('normalizePastedLatex strips valid single-equation delimiters and preserves ordinary or multi-formula text',()=>{
 const h=createBatch2Harness();
 const norm=input=>JSON.parse(JSON.stringify(h.context.window.normalizePastedLatex(input)));

 // Valid single-formula outer delimiters are stripped cleanly.
 assert.deepEqual(norm('$$\\frac{a}{b}$$'),{text:'\\frac{a}{b}',stripped:true,delimiter:'$$'});
 assert.deepEqual(norm('  $$\r\n  E = mc^2 \r\n$$  '),{text:'E = mc^2',stripped:true,delimiter:'$$'});
 assert.deepEqual(norm('\\[ \\int_0^1 x^2 \\, dx \\]'),{text:'\\int_0^1 x^2 \\, dx',stripped:true,delimiter:'\\[\\]'});
 assert.deepEqual(norm('\\( \\alpha + \\beta \\)'),{text:'\\alpha + \\beta',stripped:true,delimiter:'\\(\\)'});
 assert.deepEqual(norm('$a^2 + b^2 = c^2$'),{text:'a^2 + b^2 = c^2',stripped:true,delimiter:'$'});
 assert.deepEqual(norm('$a + \\$5$'),{text:'a + \\$5',stripped:true,delimiter:'$'});
 assert.deepEqual(norm('\\begin{equation}\n\\sum_{i=1}^n i\n\\end{equation}'),{text:'\\sum_{i=1}^n i',stripped:true,delimiter:'equation'});
 assert.deepEqual(norm('\\begin{equation*} x = y \\end{equation*}'),{text:'x = y',stripped:true,delimiter:'equation*'});

 // Non-matching, multi-formula, empty, or ordinary math environments stay untouched.
 for(const unchanged of [
  '',
  '   ',
  'a + b',
  '\\frac{1}{2}',
  '$$   $$',
  '$$a+b$$ and $$c+d$$',
  '\\[a\\] + \\[b\\]',
  '\\(x\\) and \\(y\\)',
  '$a$ and $b$',
  '$a\n+ b$',
  '$5 to $10',
  '$a\\$',
  '\\begin{gathered}\na=b\\\\\nc=d\n\\end{gathered}',
  '\\begin{equation}a\\end{equation}\\begin{equation}b\\end{equation}',
 ]){
  const result=norm(unchanged);
  assert.equal(result.stripped,false,`Should not strip: ${JSON.stringify(unchanged)}`);
  assert.equal(result.text,unchanged.replace(/\r\n?/g,'\n'));
 }
});

test('Canvas smart paste inserts stripped LaTeX with bilingual notice and skips internal MathLive or plain text',()=>{
 const h=createBatch2Harness();

 // Pasting $$...$$ strips delimiters, inserts into math-field, and posts Chinese status message.
 const res1=h.pasteIntoCanvas({flavors:{'text/plain':'$$\\sqrt{x^2+1}$$'}});
 assert.deepEqual(res1,{handled:true,prevented:true,stopped:true});
 assert.deepEqual(JSON.parse(JSON.stringify(h.inserted.at(-1))),{text:'\\sqrt{x^2+1}',options:{format:'latex',selectionMode:'after'}});
 assert.equal(h.getStats().changedCount,1);
 assert.equal(h.messages.at(-1).text,'已自动去除首尾 LaTeX 定界符');

 // English status notice.
 h.context.window.setWorkbenchLanguage('en');
 const res2=h.pasteIntoCanvas({flavors:{'text/plain':'\\[x+y\\]'}});
 assert.deepEqual(res2,{handled:true,prevented:true,stopped:true});
 assert.equal(h.messages.at(-1).text,'Trimmed outer LaTeX delimiters on paste');

 // Plain LaTeX without outer delimiters is left untouched for MathLive default handling.
 const res3=h.pasteIntoCanvas({flavors:{'text/plain':'\\frac{1}{2}'}});
 assert.deepEqual(res3,{handled:false,prevented:false,stopped:false});

 // Internal MathLive clipboard is never intercepted.
 const res4=h.pasteIntoCanvas({flavors:{'application/json+mathlive':'{}','text/plain':'$$x$$'}});
 assert.deepEqual(res4,{handled:false,prevented:false,stopped:false});

 // Read-only and IME composing states never intercept.
 assert.equal(h.pasteIntoCanvas({flavors:{'text/plain':'$$x$$'},readOnly:true}).handled,false);
 assert.equal(h.pasteIntoCanvas({flavors:{'text/plain':'$$x$$'},composing:true}).handled,false);
});

test('Batch 2 markup and CSS include 4-mode dock controls, duotone panel SVG icons, and 12/9/7 radii',()=>{
 assert.match(html,/id="workbench-dock-mode"/);
 for(const mode of ['split','preview','latex','focus']){
  assert.match(html,new RegExp(`data-dock-mode="${mode}"`));
 }
 assert.match(css,/\.native-layout \.math-viewport\{[^}]*border-radius:12px/);
 assert.match(css,/\.native-layout #word-preview,\.native-layout #latex-details\{[^}]*border-radius:9px/);
 assert.match(css,/\.native-layout\[data-dock-mode="focus"\] \.workbench-previews\{[^}]*height:0/);
 assert.match(css,/\.native-layout #word-preview \.preview-panel-header:before\{background-image:url\("data:image\/svg\+xml,/);
 assert.match(css,/\.native-layout\[data-native-host="powerpoint"\] #word-preview \.preview-panel-header:before\{background-image:url\("data:image\/svg\+xml,/);
 assert.match(css,/\.native-layout #latex-details \.preview-panel-header:before\{background-image:url\("data:image\/svg\+xml,/);
});
