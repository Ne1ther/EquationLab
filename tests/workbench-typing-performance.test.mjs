import {editorDependencies} from './helpers/editor-dependencies.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const appSource = await readFile(new URL('../desktop/app.js', import.meta.url), 'utf8');
const sidebarStateSource = await readFile(new URL('../desktop/sidebar-state.js', import.meta.url), 'utf8');
const workspaceSource = await readFile(new URL('../desktop/word-document-workspace.js', import.meta.url), 'utf8');

function createTypingWorkbenchHarness({ equationCount = 150 } = {}) {
 let now = 10_000;
 let nextTimerId = 0;
 const timers = new Map();
 const messages = [];
 const nativeCalls = [];
 const workbenchFieldCalls = [];
 let layoutOptionReads = 0;

 const objects = Array.from({ length: equationCount }, (_, index) => ({
  index,
  latex: `x_${index} + ${index}`,
  application: 'MathType',
  progId: 'Equation.DSMT4',
  nativeSha256: String(index).padStart(64, 'a'),
  image: index < 5 ? `data:image/png;base64,img${index}` : null,
  layout: { mode: 'numbered-right', numberText: `(${index + 1})`, numberFormat: '(#E1)', chapter: 1, section: 1, equation: index + 1 },
  editorBaseline: `x_${index} + ${index}`
 }));

 const docSource = {
  path: '/tmp/large-thesis.docx',
  documentName: 'large-thesis.docx',
  documentIdentity: 'word:large-150',
  documentSnapshot: 1,
  documentNumberingRevision: 1,
  liveNumberingRevision: 1,
  sourceSha256: 'b'.repeat(64),
  hasDocumentContext: true,
  documentLoading: false,
  documentLoadFailed: false,
  documentTotal: equationCount,
  activeIndex: 0,
  objects
 };

 function makeRow(kind, id, value, unitOrStyle) {
  const input = { value, disabled: false, tagName: 'INPUT', dispatchEvent() {} };
  const optionList = kind === 'font'
   ? [{ value: '0', textContent: '正体' }, { value: '2', textContent: '斜体' }]
   : [{ value: 'pt', textContent: 'pt' }, { value: '%', textContent: '%' }];
  const select = { value: unitOrStyle, disabled: false, tagName: 'SELECT', options: optionList, dispatchEvent() {} };
  const label = { textContent: `${kind} ${id}` };
  return {
   dataset: { kind, id: String(id) },
   input,
   select,
   querySelector(sel) {
    if (sel === 'input') return input;
    if (sel === 'select') return select;
    if (sel === 'span') return label;
    return null;
   }
  };
 }

 const fontRows = Array.from({ length: 12 }, (_, i) => makeRow('font', i + 1, 'Times New Roman', i === 2 ? '2' : '0'));
 const sizeRows = Array.from({ length: 5 }, (_, i) => makeRow('sizes', i, i === 0 ? '12' : '58', i === 0 ? 'pt' : '%'));
 const extraSizeRows = Array.from({ length: 6 }, (_, i) => makeRow('extraSizes', i, '10', 'pt'));
 const spaceRows = Array.from({ length: 30 }, (_, i) => makeRow('spaces', i, '100', '%'));

 const elements = new Map();
 const makeEl = (id, overrides = {}) => ({
  id,
  value: '',
  textContent: '',
  disabled: false,
  hidden: false,
  checked: false,
  children: [],
  options: [],
  tagName: 'DIV',
  classList: { contains: () => false, toggle() {} },
  setAttribute() {},
  addEventListener() {},
  dispatchEvent() {},
  querySelectorAll: () => [],
  ...overrides
 });

 elements.set('desktop-fonts', makeEl('desktop-fonts', { children: fontRows }));
 elements.set('desktop-sizes', makeEl('desktop-sizes', { children: sizeRows }));
 elements.set('desktop-extra-sizes', makeEl('desktop-extra-sizes', { children: extraSizeRows }));
 elements.set('desktop-spaces', makeEl('desktop-spaces', { children: spaceRows }));
 elements.set('categories', makeEl('categories', { children: [{ textContent: '常用结构', classList: { contains: c => c === 'selected' } }] }));
 const layoutModeEl = makeEl('layout-mode', { tagName: 'SELECT', value: 'numbered-right' });
 Object.defineProperty(layoutModeEl, 'options', {
  get() { layoutOptionReads++; return [{ value: 'inline', textContent: '行内' }, { value: 'numbered-right', textContent: '右侧编号' }]; }
 });
 elements.set('layout-mode', layoutModeEl);
 elements.set('layout-format', makeEl('layout-format', { tagName: 'INPUT', value: '(#E1)' }));
 elements.set('layout-chapter', makeEl('layout-chapter', { tagName: 'INPUT', value: '1' }));
 elements.set('layout-section', makeEl('layout-section', { tagName: 'INPUT', value: '1' }));
 elements.set('status-title', makeEl('status-title', { textContent: '原生 MathType 数据检查通过' }));
 elements.set('status-detail', makeEl('status-detail', { textContent: '' }));
 elements.set('native-status', makeEl('native-status'));
 elements.set('native-bytes', makeEl('native-bytes'));
 elements.set('message', makeEl('message'));
 elements.set('save-edit', makeEl('save-edit', { hidden: true }));
 elements.set('arrange-source', makeEl('arrange-source', { hidden: true }));
 elements.set('desktop-factory-fonts', makeEl('desktop-factory-fonts', { disabled: true }));
 elements.set('arrange-all', makeEl('arrange-all', { checked: false }));
 elements.set('latex', makeEl('latex', { value: objects[0].latex }));
 elements.set('character-editor', makeEl('character-editor'));
 elements.set('editor-card', makeEl('editor-card'));
 elements.set('export', makeEl('export'));
 elements.set('copy-png', makeEl('copy-png'));
 elements.set('copy-latex', makeEl('copy-latex'));
 elements.set('word-session-save', makeEl('word-session-save'));
 elements.set('word-session-cancel', makeEl('word-session-cancel'));
 elements.set('word-session-actions', makeEl('word-session-actions'));
 elements.set('source-panel', makeEl('source-panel'));
 elements.set('mode-rebuild', makeEl('mode-rebuild'));
 elements.set('mode-characters', makeEl('mode-characters'));

 let selectionReads = 0;
 const mf = {
  value: objects[0].latex,
  readOnly: false,
  get selection() { selectionReads++; return { ranges: [[0, 0]] }; },
  set selection(_) {},
  focus() {},
  insert() {},
  addEventListener() {}
 };
 elements.set('formula', mf);

 const $ = id => {
  if (!elements.has(id)) elements.set(id, makeEl(id));
  return elements.get(id);
 };

 const FakeDate = Object.assign(function FakeDate() { return new Date(now); }, {
  now: () => now
 });

 const win = {
  wordSessionGeneration: 0,
  syncEquationMacros() {},
  webkit: {
   messageHandlers: {
    native: {
     postMessage(msg) { messages.push(msg); }
    }
   }
  }
 };

 const context = vm.createContext({
  window: win,
  globalThis: win,
  Date: FakeDate,
  Set,
  Map,
  Number,
  Math,
  Array,
  Object,
  JSON,
  Promise,
  Error,
  Event: class Event { constructor(type, opts) { this.type = type; this.bubbles = !!opts?.bubbles; } },
  document: {
   body: { classList: { toggle() {} }, dataset: {} },
   getElementById: $,
   querySelector(sel) {
    if (sel === '.editor-card') return $('editor-card');
    const fontMatch = /^\.preference-font\[data-id="(\d+)"\]$/.exec(sel);
    if (fontMatch) return fontRows.find(r => r.dataset.id === fontMatch[1]) ?? null;
    const dimMatch = /^\.preference-dimension\[data-kind="(\w+)"\]\[data-id="(\d+)"\]$/.exec(sel);
    if (dimMatch) {
     const map = { sizes: sizeRows, extraSizes: extraSizeRows, spaces: spaceRows };
     return map[dimMatch[1]]?.find(r => r.dataset.id === dimMatch[2]) ?? null;
    }
    return null;
   }
  },
  $,
  mf,
  source: docSource,
  selected: objects[0],
  wordTicket: 'a'.repeat(64),
  wordNavigating: false,
  wordOutcomeUnknown: false,
  wordCommitRunning: null,
  busy: false,
  valid: true,
  mode: 'rebuild',
  editingRuler: undefined,
  editorHistory: [],
  editorHistoryIndex: -1,
  restoringHistory: false,
  timer: undefined,
  revision: 0,
  validationRunning: null,
  validationRequested: false,
  validationPending: false,
  validatedFormulaKey: null,
  favorites: [],
  groups: { '常用结构': [['a/b', '\\frac{#0}{#?}', '分式']] },
  workbenchScheduled: false,
  workbenchZoom: 0,
  workbenchLastFields: new Map(),
  workbenchFavoriteImages: new Map(),
  workbenchFavoriteRenderRunning: false,
  editorViewport: { effectiveZoom: 100, refresh() {} },
  matrixContext: () => null,
  rulerPatch: () => ({}),
  wordCounterContextRestarts: () => false,
  editorCompositions: new Set(),
  compositionCommitTimer: undefined,
  compositionCommitPending: false,
  setTimeout(fn, delay = 0) {
   const id = ++nextTimerId;
   timers.set(id, { fn, at: now + Math.max(0, Number(delay) || 0) });
   return id;
  },
  clearTimeout(id) { timers.delete(id); },
  native: async (action, payload) => {
   nativeCalls.push({ at: now, action, payload });
   if (action === 'wordDocumentThumbnail') return { image: `data:image/png;base64,thumb-${payload.index}` };
   if (action === 'wordSessionThumbnails') return { images: payload.indices.map(index => ({ index, image: `data:image/png;base64,thumb-${index}` })) };
   if (action === 'editPreview' || action === 'validate') return { svg: '<svg/>', nativeBytes: 42 };
   return {};
  }
 });

 // Load sidebar-state.js into the context and spy on snapshot() calls.
 vm.runInContext(sidebarStateSource, context);
 const publisher = context.window.createSidebarPublisher();
 let sidebarSnapshotCalls = 0;
 const origSnapshot = publisher.snapshot.bind(publisher);
 publisher.snapshot = doc => { sidebarSnapshotCalls++; return origSnapshot(doc); };
 context.window.sidebarPublisher = publisher;

 // Load typing cooldown, history, controls/validate/changed, thumbnails, and workbench sync slices from desktop/app.js.
 const slice = (from, to) => {
  const start = appSource.indexOf(from);
  const end = to ? appSource.indexOf(to, start) : appSource.length;
  assert.ok(start >= 0 && end > start, `slice failed: ${from} -> ${to}`);
  return appSource.slice(start, end);
 };
 const line = prefix => {
  const found = appSource.split('\n').find(l => l.startsWith(prefix));
  assert.ok(found, `line not found: ${prefix}`);
  return found;
 };

 vm.runInContext([
  editorDependencies(appSource),
  slice('window.editorIsComposing=', 'var editorViewport;'),
  slice('function historySnapshot(', 'function handleEditorHistoryKey('),
  line('function sourceEditMode('),
  line('function wordSourceUnavailable('),
  line('function message('),
  line('function status('),
  line('function formulaKey('),
  line('function exportAvailable('),
  line('function controls('),
  slice('async function validate(){', 'for(const target of [mf,'),
  slice('async function loadWordThumbnails(', 'async function bindSelectedWordFormula('),
  slice('function requestWorkbenchSync(){', "document.body.classList.add('workbench-canvas');")
 ].join('\n'), context);

 // Wrap workbenchFields to count DOM scans.
 const origWorkbenchFields = context.workbenchFields;
 context.workbenchFields = (container, kind) => {
  workbenchFieldCalls.push({ container, kind });
  return origWorkbenchFields(container, kind);
 };

 // Initialize history baseline.
 context.window.resetEditorHistory();

 async function flushMicrotasks() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
 }

 async function advance(ms) {
  const end = now + ms;
  while (true) {
   const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
   if (!due) break;
   now = due[1].at;
   timers.delete(due[0]);
   due[1].fn();
   await flushMicrotasks();
  }
  now = end;
  await flushMicrotasks();
 }

 return {
  context,
  win,
  mf,
  docSource,
  objects,
  fontRows,
  sizeRows,
  spaceRows,
  messages,
  nativeCalls,
  workbenchFieldCalls,
  get layoutOptionReads() { return layoutOptionReads; },
  get sidebarSnapshotCalls() { return sidebarSnapshotCalls; },
  get selectionReads() { return selectionReads; },
  advance,
  flushMicrotasks,
  now: () => now,
  $
 };
}

test('Initial empty typography validation and programmatic selection do not start a typing cooldown',async()=>{
 const h=createTypingWorkbenchHarness(),c=h.context;
 c.source=null;c.selected=null;c.wordTicket=null;c.mf.value='';
 await c.validate();
 c.changed();
 assert.equal(h.win.isEditorTypingActive(),false);
 await h.advance(1);
 c.source=h.docSource;c.selected=h.objects[4];c.mf.value=c.selected.latex;
 c.changed(false,{typing:false});
 assert.equal(h.win.isEditorTypingActive(),false);
 c.mf.value='';c.commitEditorInput(c.mf);
 assert.equal(h.win.isEditorTypingActive(),true,'deleting the entire formula is still user input');
 h.win.nativeStopWordThumbnails();
});

test('Clipped rows and a changed selection precede the nearby window and the idle pass',async()=>{
 const h=createTypingWorkbenchHarness(),c=h.context;
 c.selected=h.objects[80];h.docSource.activeIndex=80;
 const visible=(index,shown)=>h.win.nativeWordThumbnailVisibility(JSON.stringify({
  path:h.docSource.path,documentIdentity:h.docSource.documentIdentity,index,visible:shown
 }));
 h.win.updateWordThumbnails();
 visible(100,true);visible(101,true);visible(100,false);
 c.selected=h.objects[120];h.win.updateWordThumbnails();
 visible(103,true);
 await h.advance(16);
 await new Promise(resolve=>setImmediate(resolve));
 const batches=h.nativeCalls.filter(call=>call.action==='wordSessionThumbnails');
 assert.deepEqual([...batches[0].payload.indices],[120,101,103]);
 const idle=h.nativeCalls.filter(call=>call.action==='wordDocumentThumbnail');
 assert.equal(idle[0].payload.index,117);
 assert.deepEqual(idle.slice(0,7).map(call=>call.payload.index),[117,118,119,121,122,123,124]);
 assert.ok(idle.findIndex(call=>call.payload.index===5)>=7);
 h.win.nativeStopWordThumbnails();
});

test('A new viewport bypasses an unresolved old batch with at most two batches in flight',async()=>{
 const h=createTypingWorkbenchHarness(),c=h.context,requests=[];
 c.native=async(action,payload)=>{
  if(action!=='wordSessionThumbnails')return {};
  return new Promise(resolve=>requests.push({indices:[...payload.indices],finish:()=>resolve({
   images:payload.indices.map(index=>({index,image:'image-'+index}))
  })}));
 };
 const move=(from,to)=>{
  if(from!=null)h.win.nativeReleaseWordThumbnail(from);
  h.win.nativeRequestWordThumbnail(to);
 };
 move(null,10);await h.advance(16);
 move(10,70);await h.advance(1);
 assert.deepEqual(requests.map(r=>r.indices),[[10],[70]]);
 move(70,90);move(90,101);await h.advance(1);
 assert.equal(requests.length,2);
 requests[1].finish();await h.advance(1);
 assert.deepEqual(requests[2].indices,[101]);
 requests[2].finish();await h.advance(1);
 assert.equal(h.objects[101].image,'image-101');
 assert.equal(h.objects[10].image,null);
 h.win.nativeStopWordThumbnails();
 requests[0].finish();await h.advance(1);
 assert.equal(h.objects[10].image,null);
});

test('Visible, file-copy and idle thumbnails stay bound to the row hash through deferred publication',async()=>{
 for(const route of ['wordSessionThumbnails','fileCopyThumbnails','wordDocumentThumbnail']){
  const h=createTypingWorkbenchHarness(),c=h.context;
  if(route==='fileCopyThumbnails'){c.wordTicket=null;h.docSource.fileCopyGeneration=1;}
  const idle=route==='wordDocumentThumbnail',index=idle?5:71;
  if(!idle)h.docSource.sourceSha256=null;
  let finish;
  c.native=async(action,payload)=>{
   if(action!==route)return {};
   return new Promise(resolve=>{
    assert.equal(idle?payload.index:payload.indices[0],index);
    finish=()=>resolve(idle?{image:'old'}:{images:[{index,image:'old'},{index:72,image:'unchanged'}]});
   });
  };
  if(idle)h.win.updateWordThumbnails();
  else{h.win.nativeRequestWordThumbnail(index);h.win.nativeRequestWordThumbnail(72);}
  await h.advance(36);
  assert.equal(typeof finish,'function',route);
  c.validationPending=true;
  if(route==='wordSessionThumbnails')h.objects[index].nativeSha256='c'.repeat(64);
  finish();await h.flushMicrotasks();
  assert.equal(h.objects[index].image,null);
  h.objects[index].nativeSha256='d'.repeat(64);
  c.validationPending=false;await h.advance(61);
  assert.equal(h.objects[index].image,null,route);
  if(!idle)assert.equal(h.objects[72].image,'unchanged','valid rows in the batch still publish');
  h.win.nativeStopWordThumbnails();
 }
});

test('Input between image delivery and the next bridge frame defers thumbnail-only deltas',async()=>{
 const h=createTypingWorkbenchHarness(),c=h.context;
 c.publishWorkbenchState();
 h.objects[64].image='reply';
 h.win.sidebarPublisher.invalidate(h.docSource,[64],{thumbnail:true});
 c.requestWorkbenchSync();
 c.mf.value='x+1';c.changed();
 await h.advance(200);
 assert.equal(h.sidebarSnapshotCalls,1);
 assert.equal(h.messages.slice(1).some(message=>message.payload?.objectsDelta),false);
 await h.advance(417);
 assert.equal(h.messages.at(-1).payload.objectsDelta.upserts[0].id,64);
 h.win.nativeStopWordThumbnails();
});

test('An in-flight visible thumbnail cannot publish during 25 rapid inputs',async()=>{
 const h=createTypingWorkbenchHarness(),c=h.context,original=c.native;
 let finish;
 c.native=async(action,payload)=>{
  if(action!=='wordSessionThumbnails')return original(action,payload);
  return new Promise(resolve=>{finish=()=>resolve({images:[{index:71,image:'late'}]});});
 };
 c.publishWorkbenchState();
 h.win.nativeRequestWordThumbnail(71);
 await h.advance(16);
 for(let i=0;i<25;i++){
  c.mf.value='x+'+i;c.changed();
  if(!i)finish();
  await h.advance(60);
 }
 assert.equal(h.objects[71].image,null);
 assert.equal(h.sidebarSnapshotCalls,1);
 assert.equal(h.messages.slice(1).some(message=>message.payload?.objectsDelta),false);
 await h.advance(680);
 assert.equal(h.objects[71].image,'late');
 h.win.nativeStopWordThumbnails();
});

test('Rapid typing suppresses background thumbnail restarts during 16ms syncs and resumes only after cooldown', async () => {
 const h = createTypingWorkbenchHarness({ equationCount: 120 });

 // Initial publish establishes baseline without starting thumbnails during active typing.
 h.context.publishWorkbenchState();
 assert.equal(h.messages.length, 1);

 // Simulate rapid typing: 10 keystrokes spaced 70ms apart (total ~700ms of active typing).
 for (let i = 0; i < 10; i++) {
  h.mf.value = `x_0 + ${i}`;
  h.context.changed();
  // Advance 70ms: passes the 16ms requestWorkbenchSync timer, stays below 140ms validate debounce.
  await h.advance(70);
 }

 // During the entire rapid typing burst:
 // 1. Zero background thumbnail RPCs were issued (requestWorkbenchSync did NOT restart updateWordThumbnails!).
 const thumbsDuringTyping = h.nativeCalls.filter(c => c.action === 'wordDocumentThumbnail' || c.action === 'wordSessionThumbnails');
 assert.deepEqual(thumbsDuringTyping, [], 'background thumbnails must not start while user is actively typing');

 // 2. Debounced validation did not fire prematurely between 70ms keystrokes.
 const validationsDuringTyping = h.nativeCalls.filter(c => c.action === 'editPreview' || c.action === 'validate');
 assert.equal(validationsDuringTyping.length, 0, 'rapid 70ms keystrokes should coalesce under 140ms validation debounce');

 // Advance 140ms after the last keystroke -> single validation runs, still inside 600ms thumbnail cooldown!
 await h.advance(140);
 const validationsAfterBurst = h.nativeCalls.filter(c => c.action === 'editPreview' || c.action === 'validate');
 assert.equal(validationsAfterBurst.length, 1, 'exactly one validation should run after typing pauses');
 const thumbsBeforeCooldown = h.nativeCalls.filter(c => c.action === 'wordDocumentThumbnail' || c.action === 'wordSessionThumbnails');
 assert.deepEqual(thumbsBeforeCooldown, [], 'thumbnails must remain paused until typing cooldown completes');

 // Advance past the 600ms cooldown -> background thumbnails automatically resume!
 await h.advance(600);
 const thumbsAfterCooldown = h.nativeCalls.filter(c => c.action === 'wordDocumentThumbnail' || c.action === 'wordSessionThumbnails');
 assert.ok(thumbsAfterCooldown.length > 0, 'background thumbnails should resume automatically after cooldown');

 // Stop background loop cleanly.
 h.win.nativeStopWordThumbnails();
});

async function delayedFavoriteThumbnail() {
 const h = createTypingWorkbenchHarness();
 const c = h.context;
 h.win.updateWordThumbnails = () => {};
 c.favorites = Array.from({ length: 50 }, (_, index) => ({ latex: 'f_' + index }));
 for (const { latex } of c.favorites.slice(1)) c.workbenchFavoriteImages.set(latex, 'img-' + latex);
 const native = c.native;
 let finish, requests = 0;
 c.native = (action, payload) => {
  if (action !== 'preview') return native(action, payload);
  assert.equal(payload.favoriteThumbnail, true);
  assert.equal(payload.latex, 'f_0');
  requests++;
  return new Promise(resolve => { finish = resolve; });
 };
 c.publishWorkbenchState();
 assert.equal(h.messages[0].payload.favorites.length, 50);
 h.messages.length = 0;
 await h.advance(24);
 assert.equal(requests, 1);
 const cards = () => h.messages.filter(m => Object.hasOwn(m.payload, 'favorites'));
 return {
  ...h, cards,
  async resolvePreview() {
   finish({ png: 'cached' });
   await h.flushMicrotasks();
   assert.equal(c.workbenchFavoriteImages.get('f_0'), 'data:image/png;base64,cached');
  },
  assertFlushedOnce() {
   assert.equal(requests, 1);
   assert.equal(cards().length, 1);
   assert.equal(cards()[0].payload.favorites.length, 50);
   assert.equal(cards()[0].payload.favorites[0].image, 'data:image/png;base64,cached');
  }
 };
}

test('An in-flight favorite thumbnail stays cached through typing frames and publishes once after the last 600 ms cooldown', async () => {
 const h = await delayedFavoriteThumbnail();
 h.mf.value = 'a';
 h.context.changed();
 await h.advance(16);
 await h.resolvePreview();
 assert.equal(h.context.workbenchScheduled, false, 'thumbnail completion must not schedule a frame');
 for (const value of ['ab', 'abc', 'abcd']) {
  h.mf.value = value;
  h.context.changed();
  await h.advance(70);
 }
 await h.advance(529);
 assert.equal(h.win.isEditorTypingActive(), true);
 assert.equal(h.cards().length, 0, 'typing and validation frames must not pick up the new image count');
 await h.advance(1 + 16);
 h.assertFlushedOnce();
 await h.advance(600);
 h.assertFlushedOnce();
});

test('Validation alone holds a completed favorite thumbnail until the preview finishes', async () => {
 const h = await delayedFavoriteThumbnail();
 let finishValidation;
 h.context.native = () => new Promise(resolve => { finishValidation = resolve; });
 const pending = h.context.validate();
 await h.advance(16);
 assert.equal(h.win.isEditorTypingActive(), false);
 await h.resolvePreview();
 assert.equal(h.context.workbenchScheduled, false);
 h.context.publishWorkbenchState();
 await h.advance(700);
 assert.equal(h.cards().length, 0);
 finishValidation({ svg: '<svg/>', nativeBytes: 42 });
 await pending;
 await h.advance(32);
 h.assertFlushedOnce();
});

test('Typing that starts after the image reply but before the scheduled frame also defers favorite cards', async () => {
 const h = await delayedFavoriteThumbnail();
 await h.resolvePreview();
 assert.equal(h.context.workbenchScheduled, true);
 h.mf.value = 'a';
 h.context.changed();
 await h.advance(599);
 assert.equal(h.cards().length, 0);
 await h.advance(17);
 h.assertFlushedOnce();
});

test('Pure typing publishWorkbenchState skips 50+ typography DOM scans and 150-row sidebar scans, while edits mark dirty immediately', async () => {
 const h = createTypingWorkbenchHarness({ equationCount: 150 });
 let factoryChecks = 0;
 h.win.desktopTypographyMatchesFactory = () => {
  factoryChecks++;
  return h.$('desktop-sizes').children[0].input.value === '12';
 };

 // Initial full publish scans typography (4 containers), layout options, and sidebar snapshot once.
 h.context.publishWorkbenchState();
 assert.equal(h.workbenchFieldCalls.length, 4);
 assert.equal(h.messages[0].payload.matchesMathTypeFactory, true);
 assert.equal(h.layoutOptionReads, 1);
 assert.equal(h.sidebarSnapshotCalls, 1);

 // Simulate 20 pure typing updates (only latex / status / valid / canExport change).
 for (let i = 1; i <= 20; i++) {
  h.mf.value = `\\sum_{k=1}^{${i}} k^2`;
  h.$('status-title').textContent = i % 2 ? '正在检查原生数据…' : '原生 MathType 数据检查通过';
  h.context.valid = i % 2 === 0;
  h.context.publishWorkbenchState();
 }

 assert.equal(h.workbenchFieldCalls.length, 4, 'pure typing must not re-scan typography DOM rows');
 assert.equal(factoryChecks, 1, 'pure typing must not request another factory comparison');
 assert.equal(h.layoutOptionReads, 1, 'pure typing must not re-scan layout <option> elements');
 assert.equal(h.sidebarSnapshotCalls, 1, 'pure typing must not re-scan 150 sidebar rows');

 // Every typing delta payload must contain only typing-relevant keys, never typography/layout/objects.
 const typingPayloads = h.messages.slice(1).map(m => m.payload);
 assert.equal(typingPayloads.length, 20);
 for (const payload of typingPayloads) {
  for (const heavyKey of ['matchesMathTypeFactory', 'fonts', 'sizes', 'extraSizes', 'spaces', 'layout', 'objects', 'objectsDelta', 'favorites']) {
   assert.equal(Object.hasOwn(payload, heavyKey), false, `typing delta must not resend ${heavyKey}`);
  }
 }

 // Now edit a size via workbenchAction -> must mark typography dirty and publish updated sizes!
 await h.win.workbenchAction('field', { id: 'sizes-0', value: '20' });
 h.context.publishWorkbenchState();
 assert.equal(h.workbenchFieldCalls.length, 8, 'editing a size field must re-scan typography');
 const sizeDelta = h.messages.at(-1).payload;
 assert.equal(factoryChecks, 2);
 assert.equal(sizeDelta.matchesMathTypeFactory, false);
 assert.ok(Array.isArray(sizeDelta.sizes), 'sizes change must be published immediately');
 assert.equal(sizeDelta.sizes[0].value, '20');

 // Edit a layout field via workbenchAction -> must mark layout dirty and publish updated layout!
 await h.win.workbenchAction('field', { id: 'layout-format', value: '(#C1.#E1)' });
 h.context.publishWorkbenchState();
 assert.equal(h.layoutOptionReads, 2, 'editing a layout field must re-scan layout');
 const layoutDelta = h.messages.at(-1).payload;
 assert.ok(Array.isArray(layoutDelta.layout), 'layout change must be published immediately');
 assert.equal(layoutDelta.layout.find(f => f.id === 'layout-format').value, '(#C1.#E1)');

 // Invalidate a single sidebar row thumbnail -> must re-scan sidebar and emit compact objectsDelta!
 h.objects[42].image = 'data:image/png;base64,new-thumb-42';
 h.win.sidebarPublisher.invalidate(h.docSource, [42]);
 h.context.publishWorkbenchState();
 assert.equal(h.sidebarSnapshotCalls, 2, 'sidebar invalidation must trigger sidebar snapshot');
 const sidebarDelta = h.messages.at(-1).payload;
 assert.equal(sidebarDelta.objectsDelta.upserts.length, 1);
 assert.equal(sidebarDelta.objectsDelta.upserts[0].id, 42);
});

test('Empty formula and immediate paste validate at 0ms without waiting for the 140ms typing debounce', async () => {
 const h = createTypingWorkbenchHarness({ equationCount: 20 });

 // Empty formula clears immediately (0ms).
 h.mf.value = '';
 h.context.changed();
 await h.advance(0);
 assert.equal(h.$('status-title').textContent, '公式为空');

 // Immediate paste validates at 0ms without waiting 140ms.
 h.mf.value = '\\frac{a}{b}';
 h.context.changed('immediate');
 await h.advance(0);
 const pasteValidations = h.nativeCalls.filter(c => c.action === 'editPreview' || c.action === 'validate');
 assert.equal(pasteValidations.length, 1);
 assert.equal(pasteValidations[0].payload.latex, '\\frac{a}{b}');

 h.win.nativeStopWordThumbnails();
});

test('recordEditorHistory skips reading mf.selection when latex and ruler are unchanged', () => {
 const h = createTypingWorkbenchHarness({ equationCount: 10 });
 const readsBefore = h.selectionReads;
 h.context.recordEditorHistory();
 h.context.recordEditorHistory();
 assert.equal(h.selectionReads, readsBefore, 'unchanged latex and ruler must not read mf.selection');

 h.mf.value = 'y = mx + b';
 h.context.recordEditorHistory();
 assert.equal(h.selectionReads, readsBefore + 1, 'changed latex records one snapshot');
});

test('PowerPoint workspace thumbnails yield during active typing and resume after cooldown', async () => {
 let typingActive = true;
 const nativeCalls = [];
 const context = vm.createContext({ window: {}, Map, Set, Number, Array, Object, Promise });
 vm.runInContext(workspaceSource, context);

 const ppt = context.window.createPowerPointWorkspace({
  isTypingActive: () => typingActive,
  now: () => 1000,
  message() {},
  changed() {},
  invalidateSidebar() {},
  showDeck() {},
  state: () => ({ source: null, wordTicket: null, busy: false, outcomeUnknown: false, draftChanged: false }),
  native: async (action, payload) => {
   nativeCalls.push({ action, payload });
   if (action === 'pptWorkspaceStatus') {
    return { connected: true, presentations: [{ identity: 'ppt:1', name: 'deck.pptx', readOnly: false, slideCount: 10 }] };
   }
   if (action === 'pptDocumentOpen') {
    return {
     name: 'deck.pptx',
     identity: 'ppt:1',
     snapshotRevision: 1,
     objects: Array.from({ length: 10 }, (_, index) => ({
      index,
      latex: `p_${index}`,
      nativeSha256: String(index).padStart(64, 'c'),
      image: null
     }))
    };
   }
   if (action === 'pptDocumentThumbnails') {
    return { images: payload.indices.map(index => ({ index, image: `data:image/png;base64,ppt-${index}` })) };
   }
   return {};
  }
 });

 await ppt.openPresentation('ppt:1');
 const deck = ppt.cachedDeck;
 assert.ok(deck);
 // Initial visible rows queued while typing is active -> must not invoke pptDocumentThumbnails yet.
 ppt.thumbnailVisibility(deck, 0, true);
 ppt.thumbnailVisibility(deck, 1, true);
 await Promise.resolve();
 assert.equal(nativeCalls.filter(c => c.action === 'pptDocumentThumbnails').length, 0);

 // Once typing cooldown finishes, resumeThumbnails drains the queued visible rows.
 typingActive = false;
 ppt.resumeThumbnails();
 for (let i = 0; i < 6; i++) await Promise.resolve();
 const thumbCalls = nativeCalls.filter(c => c.action === 'pptDocumentThumbnails');
 assert.equal(thumbCalls.length, 1);
 assert.ok(thumbCalls[0].payload.indices.includes(0) && thumbCalls[0].payload.indices.includes(1));
});

test('Workbench frames coalesce, survive backgrounding and ignore a late animation callback',()=>{
 const timers=new Map(),frames=[],document={hidden:false};let published=0;
 const context=vm.createContext({document,workbenchScheduled:false,
  setTimeout(fn){timers.set(fn,fn);return fn;},clearTimeout(fn){timers.delete(fn);},
  window:{workbenchAction:true,requestAnimationFrame(fn){frames.push(fn);return frames.length;}},
  publishWorkbenchState(){published++;}
 });
 vm.runInContext(appSource.slice(appSource.indexOf('function requestWorkbenchSync()'),appSource.indexOf('function workbenchFields(')),context);
 for(let i=0;i<20;i++)context.requestWorkbenchSync();
 assert.equal(frames.length,1);assert.equal(timers.size,1);
 frames[0]();assert.equal(timers.size,0);assert.equal(published,1);
 context.requestWorkbenchSync();document.hidden=true;
 [...timers.values()][0]();assert.equal(published,2);
 context.requestWorkbenchSync();frames[1]();
 assert.equal(frames.length,2);assert.equal(published,2);
 [...timers.values()][0]();assert.equal(published,3);
});
