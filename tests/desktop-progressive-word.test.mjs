import {editorDependencies} from './helpers/editor-dependencies.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFile} from 'node:fs/promises';
import {setImmediate as settle} from 'node:timers/promises';
const app=await readFile(new URL('../desktop/app.js',import.meta.url),'utf8'),loader=app.slice(app.indexOf('async function loadWordDocument('),app.indexOf('async function loadWordThumbnails('));
const thumbnailLoader=app.slice(app.indexOf('async function loadWordThumbnails('),app.indexOf('async function bindSelectedWordFormula('));
function editor(reply){
 const initial={documentLoading:true,documentPosition:25,documentTotal:30,documentIdentity:'word:42',documentSnapshot:100,path:'partial.docx'},old={index:0,nativeSha256:'f'.repeat(64),editorBaseline:'original',ruler:[{position:50,type:1}]};
 const field={value:'live draft',selection:{ranges:[[2,4]]}},ruler=[{position:70,type:2}],history=['original','live draft'],calls=[];
 const full={wordTicket:'a'.repeat(64),activeIndex:25,documentIdentity:'word:42',documentSnapshot:101,path:'full.docx',documentContext:{count:30},objects:Array.from({length:30},(_,index)=>({index,nativeSha256:index===25?'f'.repeat(64):String(index),latex:'original'}))};
 const context=vm.createContext({window:{wordSessionGeneration:0,wordDocumentWorkspace:{remember:r=>calls.push(['remember',r])}},wordTicket:'a'.repeat(64),source:initial,selected:old,mf:field,editingRuler:ruler,mode:'characters',history,busy:false,wordSaveQueued:false,wordOutcomeUnknown:false,wordCommitRunning:null,wordNavigating:false,validationRunning:null,validationPending:false,valid:true,validatedFormulaKey:'old',formulaKey:()=>context.source.path,calls,Date,setTimeout:(fn)=>{fn();},native:async()=>reply?reply(context,full):{state:'available',document:full},renderObjects:async()=>calls.push(['render']),controls:()=>{},requestWorkbenchSync:()=>{},loadWordThumbnails:()=>calls.push(['thumbnails']),$:()=>({textContent:'keep current message'}),message:()=>{}});
 vm.runInContext(loader,context);return {context,initial,old,field,ruler,history,full,calls};
}
test('Hydrating the full list preserves the live formula, selection, undo, character mode and ruler patch',async()=>{
 const e=editor();await e.context.loadWordDocument(e.context.wordTicket,e.initial);
 assert.equal(e.context.source,e.full);assert.equal(e.context.selected,e.old);assert.equal(e.old.index,25);assert.equal(e.old.editorBaseline,'original');
 assert.equal(e.context.mf,e.field);assert.equal(e.field.value,'live draft');assert.deepEqual(e.field.selection.ranges,[[2,4]]);assert.equal(e.context.editingRuler,e.ruler);assert.equal(e.context.history,e.history);assert.equal(e.context.mode,'characters');assert.equal(e.context.validatedFormulaKey,'full.docx');assert.equal(e.calls.filter(c=>c[0]==='render').length,1);
});
test('A cancelled or superseded ticket cannot apply a late full list',async()=>{
 const e=editor((ctx,full)=>{ctx.wordTicket='b'.repeat(64);return {state:'available',document:full};});
 await e.context.loadWordDocument('a'.repeat(64),e.initial);assert.equal(e.context.source,e.initial);assert.equal(e.old.index,0);assert.equal(e.calls.length,0);
});
test('An unavailable current Word document blocks both starting and applying a full list',async()=>{
 for(const alreadyUnavailable of [true,false]){
  let reads=0;
  const e=editor((ctx,full)=>{
   reads++;
   ctx.window.wordDocumentWorkspace.wordDocumentUnavailable=true;
   return {state:'available',document:full};
  });
  e.context.window.wordDocumentWorkspace.wordDocumentUnavailable=alreadyUnavailable;
  await e.context.loadWordDocument(e.context.wordTicket,e.initial);
  assert.equal(reads,alreadyUnavailable?0:1);
  assert.equal(e.context.source,e.initial);
  assert.equal(e.calls.length,0);
 }
});
test('A foreign or failed list preserves the partial owner and live draft',async()=>{
 for(const mode of ['foreign','failed']){
  const e=editor((ctx,full)=>mode==='failed'?{state:'failed'}:{state:'available',document:{...full,documentIdentity:'other:42'}});
  await e.context.loadWordDocument(e.context.wordTicket,e.initial);assert.equal(e.context.source,e.initial);assert.equal(e.initial.documentLoadFailed,true);assert.equal(e.context.mf.value,'live draft');assert.equal(e.old.index,0);assert.equal(e.calls.length,0);
 }
});
test('A source without a cached document renders selected and visible rows on demand',async()=>{
 const source={objects:Array.from({length:112},(_,index)=>({index})),activeIndex:14,documentIdentity:'word:42',documentSnapshot:101},batches=[];
 const context=vm.createContext({window:{},source,selected:source.objects[14],wordTicket:'a'.repeat(64),wordNavigating:false,busy:false,wordCommitRunning:null,validationRunning:null,validationPending:false,Set,Number,setTimeout:fn=>queueMicrotask(fn),requestWorkbenchSync(){},native:async(action,payload)=>{batches.push(payload);return {images:payload.indices.map(index=>({index,image:'image-'+index}))};}});
 vm.runInContext(thumbnailLoader,context);
 await context.loadWordThumbnails(context.wordTicket,source);
 assert.deepEqual(batches.flatMap(b=>Array.from(b.indices)),[14]);
 assert.equal(source.objects[80].image,undefined);assert.ok(batches.every(b=>b.indices.length===1&&b.documentIdentity==='word:42'&&b.documentSnapshot===101));
 await context.loadWordThumbnails(context.wordTicket,source,[80]);assert.equal(source.objects[80].image,'image-80');
 const count=batches.length;await context.loadWordThumbnails(context.wordTicket,source,[80]);assert.equal(batches.length,count);
 const loading=context.loadWordThumbnails(context.wordTicket,source,[70,81]);context.window.nativeReleaseWordThumbnail(70);await loading;
 assert.equal(source.objects[70].image,undefined);assert.equal(source.objects[81].image,'image-81');
});

function cachedThumbnailEditor({count=8,backgroundReply}={}){
 const makeDocument=(identity='word:42')=>({hasDocumentContext:true,path:identity+'.docx',documentIdentity:identity,documentSnapshot:101,
  documentNumberingRevision:7,sourceSha256:'b'.repeat(64),objects:Array.from({length:count},(_,index)=>({index,nativeSha256:index.toString(16).padStart(64,'0')}))});
 const source=makeDocument(),requests=[],cancellations=[],ticket='a'.repeat(64);
 const workspace={visibleSource:document=>document};
 const context=vm.createContext({window:{wordDocumentWorkspace:workspace},source,selected:source.objects[2],wordTicket:ticket,
  wordNavigating:false,busy:false,wordCommitRunning:null,validationRunning:null,validationPending:false,
  setTimeout:fn=>setImmediate(fn),requestWorkbenchSync(){},native:async(action,payload)=>{
   if(action==='wordDocumentThumbnailCancel'){cancellations.push(payload.requestId);return {};}
   if(action==='wordSessionThumbnails'){
    requests.push({kind:'visible',indices:Array.from(payload.indices)});
    return {images:payload.indices.map(index=>({index,image:'visible-'+index}))};
   }
   assert.equal(action,'wordDocumentThumbnail');
   requests.push({kind:payload.visible?'cached-visible':'background',index:payload.index,requestId:payload.requestId});
   return backgroundReply?.(payload)??{image:(payload.visible?'visible-':'idle-')+payload.index};
  }});
 vm.runInContext(thumbnailLoader,context);
 return {context,source,requests,cancellations,workspace,ticket,makeDocument};
}

test('A 112-row Word list fills offscreen thumbnails on its own from one cached snapshot',async()=>{
 const e=cachedThumbnailEditor({count:112});
 await e.context.loadWordThumbnails(e.ticket,e.source);
 assert.deepEqual(e.requests[0],{kind:'visible',indices:[2]});
 assert.deepEqual(e.requests.slice(1).map(row=>row.index),Array.from({length:112},(_,i)=>i).filter(i=>i!==2));
 assert.equal(e.source.objects[111].image,'idle-111');
 assert.ok(e.source.objects.every(row=>row.image));
});

test('Large Word documents only fetch the selection window and newly visible rows',async()=>{
 const e=cachedThumbnailEditor({count:2000});
 await e.context.loadWordThumbnails(e.ticket,e.source);
 assert.equal(e.requests.length,8);
 assert.deepEqual(e.requests[0],{kind:'visible',indices:[2]});
 assert.equal(e.source.objects[1999].image,undefined);
 e.source.visibleThumbnailIndices=new Set([1999]);
 await e.context.loadWordThumbnails(e.ticket,e.source,[1999]);
 assert.deepEqual(e.requests[8],{kind:'visible',indices:[1999]});
 assert.equal(e.requests.length,9);
 assert.ok(e.source.objects[1999].image);
 e.context.selected=e.source.objects[1400];
 await e.context.loadWordThumbnails(e.ticket,e.source);
 assert.deepEqual(e.requests[9],{kind:'visible',indices:[1400]});
 assert.equal(e.requests.length,17);
});

test('A deferred original remains eligible for idle loading when its equation has no native digest',async()=>{
 const editor=cachedThumbnailEditor({backgroundReply:payload=>{
  if(payload.index===4)assert.equal(payload.nativeSha256,null);
 }});
 const deferred=editor.source.objects[4];
 Object.assign(deferred,{error:'unreadable',nativeSha256:null,imageDeferred:true});
 await editor.context.loadWordThumbnails(editor.ticket,editor.source);
 assert.equal(deferred.image,'idle-4');
 assert.equal(deferred.imageDeferred,undefined);
});

test('A detached revision change retires the old preload and prioritizes still-visible cached rows',async()=>{
 let started,respond;
 const began=new Promise(resolve=>{started=resolve;});
 const pending=new Promise(resolve=>{respond=resolve;});
 const e=cachedThumbnailEditor({backgroundReply:payload=>{if(payload.requestId===1){started();return pending;}}});
 const cached=e.source;
 e.context.source=null;e.context.wordTicket=null;e.context.selected=null;
 e.workspace.visibleSource=()=>cached;
 const oldJob=e.context.loadWordThumbnails(null,cached,[]);await began;
 // Swift visibility does not need to emit another event for the same row.
 e.context.window.nativeRequestWordThumbnail(7);
 cached.liveNumberingRevision=8;
 e.context.window.updateWordThumbnails();
 respond({image:'stale'});
 await oldJob;
 assert.deepEqual(e.cancellations,[1]);
 await settle();await settle();
 assert.deepEqual(e.requests[1],{kind:'cached-visible',index:7,requestId:2});
 assert.equal(cached.objects[7].image,'visible-7');
 assert.notEqual(cached.objects[0].image,'stale');
 e.context.window.nativeStopWordThumbnails();
});

test('Switching document, changing revision, cancelling or closing invalidates in-flight idle thumbnails',async()=>{
 for(const reason of ['document','revision','cancel','close']){
  let started,respond;
  const began=new Promise(resolve=>{started=resolve;});
  const pending=new Promise(resolve=>{respond=resolve;});
  const e=cachedThumbnailEditor({backgroundReply:payload=>{if(payload.requestId===1){started();return pending;}}});
  const oldJob=e.context.loadWordThumbnails(e.ticket,e.source);await began;
  if(reason==='document')e.context.source=e.makeDocument('word:43');
  if(reason==='revision')e.source.liveNumberingRevision=8;
  if(reason==='cancel')e.context.window.wordSessionGeneration=1;
  if(reason==='close')e.context.window.nativeStopWordThumbnails();
  e.context.window.updateWordThumbnails();
  assert.deepEqual(e.cancellations,[1],reason);
  respond({image:'late-image'});await oldJob;
  assert.notEqual(e.source.objects[0].image,'late-image',reason);
  assert.notEqual(e.context.source.objects[0].image,'late-image',reason);
  e.context.window.nativeStopWordThumbnails();
 }
});

test('Visible rows, editing and locating yield no work to the idle queue until they finish',async()=>{
 let started,respond;
 const began=new Promise(resolve=>{started=resolve;});
 const pending=new Promise(resolve=>{respond=resolve;});
 const e=cachedThumbnailEditor({backgroundReply:payload=>{if(payload.requestId===1){started();return pending;}}});
 const loading=e.context.loadWordThumbnails(e.ticket,e.source);await began;
 e.context.window.nativeRequestWordThumbnail(7);
 e.context.validationPending=true;e.workspace.revealing=true;
 assert.deepEqual(e.cancellations,[1]);
 respond({cancelled:true});await settle();
 assert.equal(e.requests.length,2);
 e.context.validationPending=false;await settle();
 assert.equal(e.requests.length,2,'a pending reveal also holds idle work');
 e.workspace.revealing=false;await loading;
 assert.deepEqual(e.requests[2],{kind:'visible',indices:[7]});
 assert.equal(e.source.objects[7].image,'visible-7');
 assert.equal(e.source.objects[0].image,'idle-0');
});

function thumbnailVisibilityTest(reply) {
 const source={objects:Array.from({length:112},(_,index)=>({index})),path:'full.docx',activeIndex:0,documentIdentity:'word:42',documentSnapshot:101};
 const requests=[];
 const context=vm.createContext({
  window:{},source,selected:source.objects[0],wordTicket:'a'.repeat(64),wordNavigating:false,busy:false,
  wordCommitRunning:null,validationRunning:null,validationPending:false,setTimeout:queueMicrotask,
  requestWorkbenchSync(){},
  async native(action,payload){
   assert.equal(action,'wordSessionThumbnails');
   assert.equal(payload.documentSnapshot,101);
   assert.equal(payload.documentIdentity,'word:42');
   const indices=Array.from(payload.indices);
   requests.push(...indices);
   await reply(indices);
   return {images:indices.map(index=>({index,image:'image-'+index}))};
  }
 });
 vm.runInContext(thumbnailLoader,context);
 const show=(index,visible=true)=>context.window.nativeWordThumbnailVisibility(JSON.stringify({index,visible,path:source.path}));
 return {show,source,requests,showBatch:items=>context.window.nativeWordThumbnailVisibility(JSON.stringify(items))};
}

test('One native visibility frame queues one deduplicated batch without another frame delay',async()=>{
 const batches=[];
 const e=thumbnailVisibilityTest(async indices=>{batches.push(indices);});
 const row=(index,visible=true)=>({index,visible,path:e.source.path,documentIdentity:e.source.documentIdentity});
 e.showBatch([row(7),row(8),row(8),row(9),row(7,false)]);
 assert.deepEqual(batches,[[8,9]]);
 await settle();
 assert.equal(e.source.objects[8].image,'image-8');
 assert.equal(e.source.objects[7].image,undefined);
});

test('A source reopened at the same path ignores stale visibility events and delayed images',async()=>{
 const makeSource=generation=>({
  path:'copy.docx',sourceSha256:String(generation).repeat(64),fileCopyGeneration:generation,
  objects:[{index:0},{index:1}]
 });
 const old=makeSource(1),next=makeSource(2),requests=[];
 let started,finish;
 const began=new Promise(resolve=>{started=resolve;});
 const pending=new Promise(resolve=>{finish=resolve;});
 const context=vm.createContext({
  window:{},source:old,selected:old.objects[0],wordTicket:null,wordNavigating:false,busy:false,
  wordCommitRunning:null,validationRunning:null,validationPending:false,setTimeout:queueMicrotask,requestWorkbenchSync(){},
  async native(action,payload){
   assert.equal(action,'fileCopyThumbnails');
   assert.equal(payload.path,'copy.docx');
   requests.push(payload.sourceSha256);
   if(payload.sourceSha256===old.sourceSha256){started();await pending;}
   return {images:[{index:1,image:payload.sourceSha256}]};
  }
 });
 vm.runInContext(thumbnailLoader,context);
 const show=generation=>context.window.nativeWordThumbnailVisibility(JSON.stringify({index:1,visible:true,path:old.path,fileCopyGeneration:generation}));
 show(1);await began;
 context.source=next;context.selected=next.objects[0];
 show(1);
 finish();await settle();
 assert.equal(next.objects[1].image,undefined);
 assert.equal(old.objects[1].image,undefined);
 show(2);await settle();
 assert.deepEqual(requests,[old.sourceSha256,next.sourceSha256]);
 assert.equal(next.objects[1].image,next.sourceSha256);
});

test('Opening a cancelled, empty or unreadable DOCX keeps the current source and selected formula',async()=>{
 const old={path:'current.docx',objects:[{index:0,latex:'x+1'}]},selected=old.objects[0],messages=[];
 let response=null,dirty=false,discard=false;
 const operations=[];
 const context=vm.createContext({
  window:{hasRecoverableDraft:()=>dirty,draftOutcomeUnknown:true,clearSavedDrafts:async()=>operations.push('clear')},wordTicket:null,source:old,selected,
  perform:async operation=>{try{return await operation()!==false;}catch(error){messages.push(error.message);return false;}},
  native(action,payload){
   if(action==='confirmWordSessionSwitch'){assert.equal(payload.fileCopy,true);operations.push('confirm');return {discard};}
   assert.equal(action,'open');assert.equal(payload.thumbnails,false);if(response instanceof Error)throw response;return response;
  },
  message(text){messages.push(text);},
  $(){return {};},
  selectObject(index){context.selected=context.source.objects[index];operations.push('select');},
  loadWordThumbnails(ticket,document){assert.equal(ticket,null);assert.equal(document,response);operations.push('queue');}
 });
 vm.runInContext(app.slice(app.indexOf('function retireStandaloneDraft('),app.indexOf('function renderObjects(')),context);
 dirty=true;
 for(response of [null,{path:'empty.docx',objects:[]},Error('Cannot read this file')]){
  assert.equal(await context.window.nativeOpen(),false);
  assert.equal(context.source,old);
  assert.equal(context.selected,selected);
 }
 assert.deepEqual(operations,[]);
 assert.match(messages[1],/当前编辑已保留/);
 response={path:'reopened.docx',objects:[{index:0,latex:'y+1'}],sourceSha256:'4'.repeat(64)};
 assert.equal(await context.window.nativeOpen(),false);
 assert.equal(context.source,old);assert.equal(context.selected,selected);
 assert.equal(context.window.draftOutcomeUnknown,true);
 discard=true;
 assert.equal(await context.window.nativeOpen(),true);
 assert.equal(context.source,response);
 assert.equal(context.source.fileCopyGeneration,1);
 assert.equal(context.selected,response.objects[0]);
 assert.equal(context.window.draftOutcomeUnknown,false);
 assert.deepEqual(operations,['confirm','confirm','clear','select','queue']);
});

test('A thumbnail request remains deduplicated when its row leaves and re-enters while the RPC is pending',async()=>{
 let notifyStarted,deliver;
 const started=new Promise(resolve=>{notifyStarted=resolve;});
 const pending=new Promise(resolve=>{deliver=resolve;});
 const {show,source,requests}=thumbnailVisibilityTest(async()=>{notifyStarted();await pending;});
 show(80);
 await started;
 show(80,false);
 show(80);
 deliver();
 await settle();
 assert.deepEqual(requests,[80]);
 assert.equal(source.objects[80].image,'image-80');
});

test('A transient thumbnail failure retries once without stranding another visible row',async()=>{
 let failed=false;
 const {show,source,requests}=thumbnailVisibilityTest(async indices=>{
  if(indices.includes(70)&&!failed){failed=true;throw Error('Temporarily unavailable');}
 });
 show(70);
 show(71);
 await settle();
 assert.equal(requests.filter(index=>index===70).length,2);
 assert.equal(requests.filter(index=>index===71).length,2);
 assert.equal(source.objects[70].image,'image-70');
 assert.equal(source.objects[71].image,'image-71');
});

test('Rapid scrolling coalesces surviving visible rows into bounded thumbnail batches',async()=>{
 const batches=[];
 const {show,source}=thumbnailVisibilityTest(async indices=>batches.push(indices));
 for(const index of [4,5,6,7,8])show(index);
 for(const index of [4,5,6,7,8])show(index,false);
 for(const index of [71,72,73,74,75,76,77,78,79,80])show(index);
 await settle();
 assert.deepEqual(batches,[[71,72,73,74,75,76,77,78],[79,80]]);
 assert.equal(source.objects[4].image,undefined);
 assert.equal(source.objects[80].image,'image-80');
});

test('Favorite thumbnails discard late results for an evicted entry and schedule the new list',async()=>{
 let start,finish,syncs=0;
 const started=new Promise(resolve=>{start=resolve;}),result=new Promise(resolve=>{finish=resolve;});
 const images=new Map(),requests=[];
 const context=vm.createContext({
  favorites:['old'],workbenchFavoriteImages:images,workbenchFavoriteRenderRunning:false,validationPending:false,
  validationRunning:false,setTimeout:queueMicrotask,requestWorkbenchSync(){syncs++;},
  async native(action,payload){requests.push({action,latex:payload.latex,background:payload.favoriteThumbnail});start();return result;}
 });
 vm.runInContext(app.slice(app.indexOf('async function refreshFavoriteThumbnails('),app.indexOf('function workbenchField(')),context);
 const rendering=context.refreshFavoriteThumbnails(null);
 await started;context.favorites=['new'];finish({png:'stale-preview'});
 await rendering;
 assert.deepEqual(requests,[{action:'preview',latex:'old',background:true}]);
 assert.equal(images.size,0);
 assert.equal(syncs,1);
});

test('Favorites reuse an available preview when an earlier document row has the same LaTeX without an image',async()=>{
 const image='data:image/png;base64,preview',source={objects:[{index:0,latex:'x'},{index:1,latex:'x',image}]};
 const messages=[],nativeCalls=[];
 const element={value:'',options:[],children:[],textContent:'',disabled:false,hidden:false,classList:{contains:()=>false,toggle(){}}};
 const context=vm.createContext({
  window:{sidebarPublisher:{snapshot:()=>({objects:source.objects,delta:null})},webkit:{messageHandlers:{native:{postMessage:message=>messages.push(message)}}}},
  document:{body:element},$(){return element;},source,selected:null,mf:{value:''},favorites:['x'],groups:{},
  wordTicket:'a'.repeat(64),wordNavigating:false,busy:false,wordOutcomeUnknown:false,valid:true,mode:'rebuild',
  workbenchFavoriteImages:new Map(),workbenchFavoriteRenderRunning:false,workbenchLastFields:new Map(),workbenchZoom:0,
  editorViewport:{effectiveZoom:100},editingRuler:null,validationPending:false,validationRunning:false,
  workbenchFields:()=>[],matrixContext:()=>null,canMoveEditorHistory:()=>false,exportAvailable:()=>true,setTimeout:queueMicrotask,
  native:async(...args)=>{nativeCalls.push(args);return {};},requestWorkbenchSync(){}
 });
 vm.runInContext(editorDependencies(app),context);
 vm.runInContext(app.slice(app.indexOf('function documentSidebarState('),app.indexOf('function workbenchField(')),context);
 context.publishWorkbenchState();
 await settle();
 assert.equal(messages[0].payload.favorites[0].image,image);
 assert.deepEqual(nativeCalls,[]);

 assert.ok(Object.hasOwn(messages[0].payload,'templates'));
 assert.ok(Object.hasOwn(messages[0].payload,'categories'));
 context.mf.value='x+1';
 context.publishWorkbenchState();
 assert.deepEqual(Object.keys(messages[1].payload),['latex']);
 context.workbenchFavoriteImages.set('x','updated-image');
 context.publishWorkbenchState();
 assert.equal(messages[2].payload.favorites[0].image,'updated-image');
 assert.equal(Object.hasOwn(messages[2].payload,'templates'),false);
 context.favorites=['y','x'];
 context.publishWorkbenchState();
 assert.deepEqual(messages[3].payload.favorites.map(item=>item.latex),['y','x']);
 context.favorites=[];
 context.publishWorkbenchState();
 assert.equal(messages[4].payload.favorites.length,0);
 assert.equal(context.workbenchFavoriteImages.size,0);
 // Simulated WebKit reload starts with an empty last-field cache and resends static templates/categories.
 context.workbenchLastFields.clear();
 context.publishWorkbenchState();
 assert.ok(Object.hasOwn(messages[5].payload,'templates'));
 assert.ok(Object.hasOwn(messages[5].payload,'categories'));
 assert.ok(Object.hasOwn(messages[5].payload,'favorites'));
});

test('P0-2: transient enrichment RPC errors retry inside the loop, preserve validated catalogue rows, while mismatches still abort and clear',async()=>{
 const rowA={latex:'x+1',numberText:'(1)',nativeSha256:'1'.repeat(64)};
 const rowB={latex:'y+2',numberText:'(2)',nativeSha256:'2'.repeat(64)};

 // 1. Single transient RPC error after receiving catalogue rows retries and succeeds without clearing rows.
 {
  let step=0;
  const e=editor((ctx,full)=>{
   step++;
   if(step===1)return {state:'pending',catalogue:{start:0,rows:[rowA]}};
   if(step===2)throw Error('transient socket reset');
   if(step===3)return {state:'pending',catalogue:{start:1,rows:[rowB]}};
   return {state:'available',document:full};
  });
  e.initial.cataloguePreviewAvailable=true;
  await e.context.loadWordDocument(e.context.wordTicket,e.initial);
  assert.equal(step,4);
  assert.equal(e.context.source,e.full);
  assert.equal(e.initial.catalogueRows.length,2);
  assert.equal(e.initial.documentLoadFailed,undefined);
 }

 // 2. Exhausted transient RPC errors preserve already validated catalogueRows and mark retryable in place.
 {
  let step=0;
  const e=editor(()=>{
   step++;
   if(step===1)return {state:'pending',catalogue:{start:0,rows:[rowA,rowB]}};
   throw Error('worker temporarily unreachable');
  });
  e.initial.cataloguePreviewAvailable=true;
  await e.context.loadWordDocument(e.context.wordTicket,e.initial);
  assert.equal(step,5,'1 preview + 4 bounded retries');
  assert.equal(e.initial.documentLoadFailed,true);
  assert.equal(e.initial.documentLoading,false);
  assert.equal(e.initial.documentLoadRetryInPlace,true);
  assert.deepEqual(Array.from(e.initial.catalogueRows),[rowA,rowB],'validated catalogue rows must be preserved on transient error');
 }

 // 3. Identity or SHA mismatch terminates immediately and clears untrusted catalogue rows.
 for(const mismatch of ['identity','sha']){
  let step=0;
  const e=editor((ctx,full)=>{
   step++;
   if(step===1)return {state:'pending',catalogue:{start:0,rows:[rowA]}};
   const tampered=mismatch==='identity'
    ?{...full,documentIdentity:'word:foreign'}
    :{...full,objects:full.objects.map((o,i)=>i===25?{...o,nativeSha256:'0'.repeat(64)}:o)};
   return {state:'available',document:tampered};
  });
  e.initial.cataloguePreviewAvailable=true;
  await e.context.loadWordDocument(e.context.wordTicket,e.initial);
  assert.equal(step,2,mismatch);
  assert.equal(e.initial.documentLoadFailed,true,mismatch);
  assert.equal(e.initial.catalogueRows,undefined,`mismatched catalogue rows must be cleared (${mismatch})`);
 }
});

test('P0-2 (host supplement): rebindWordDocument preserves active draft across mismatch failure and upgrades into enrichment on verified rebind',async()=>{
 const rebindAndLoader=app.slice(app.indexOf('async function rebindWordDocument('),app.indexOf('async function loadWordThumbnails('));
 const ownerSha='f'.repeat(64);
 const makeHarness=rpcHandler=>{
  const initial={hasDocumentContext:false,path:'single.docx',activeIndex:0,objects:[{index:0,mainDocument:true,nativeSha256:ownerSha,editorBaseline:'original',layout:{mode:'unknown'}}]};
  const field={value:'user unsaved draft + 42'};
  const messages=[],calls=[];
  const context=vm.createContext({
   window:{workbenchEnglish:false,wordSessionGeneration:0,wordDocumentWorkspace:{accepted:doc=>calls.push(['accepted',doc]),remember:doc=>calls.push(['remember',doc])}},
   wordTicket:'a'.repeat(64),source:initial,selected:initial.objects[0],mf:field,editingRuler:[{position:50,type:1}],mode:'rebuild',
   busy:false,wordSaveQueued:false,wordOutcomeUnknown:false,wordCommitRunning:null,wordNavigating:false,validationRunning:null,validationPending:false,valid:true,validatedFormulaKey:'old',
   formulaKey:()=>context.source.path+':'+field.value,Date,setTimeout:fn=>{fn();},
   native:rpcHandler,
   loadObjectLayout:obj=>calls.push(['loadLayout',obj.layout?.mode]),
   wordLayout:()=>({mode:'display'}),
   renderObjects:async()=>calls.push(['render']),
   controls:()=>calls.push(['controls']),
   requestWorkbenchSync:()=>calls.push(['sync']),
   loadWordThumbnails:()=>calls.push(['thumbnails']),
   $:()=>({textContent:''}),
   message:(text,err)=>messages.push({text,err}),
  });
  vm.runInContext(rebindAndLoader,context);
  return {context,initial,field,messages,calls};
 };

 // 1. Mismatch keeps single-equation mode and preserves live user draft intact.
 {
  const h=makeHarness(async(action)=>{
   assert.equal(action,'wordSessionRebind');
   return {state:'failed',reason:'mismatch'};
  });
  const ok=await h.context.rebindWordDocument();
  assert.equal(ok,false);
  assert.equal(h.context.source,h.initial);
  assert.equal(h.context.source.hasDocumentContext,false);
  assert.equal(h.context.source.documentRebindFailed,true);
  assert.equal(h.field.value,'user unsaved draft + 42','draft must never be lost on rebind failure');
  assert.match(h.messages.at(-1).text,/保持单公式编辑模式并保留当前草稿/);
 }

 // 2. Verified rebind with partial selection snapshot preserves draft and triggers catalogue enrichment.
 {
  let rebindStep=0;
  const partialRebound={
   wordTicket:'a'.repeat(64),hasDocumentContext:true,documentLoading:true,documentIdentity:'word:88',documentSnapshot:300,
   documentPosition:4,documentTotal:10,activeIndex:0,path:'rebound-partial.docx',
   objects:[{index:0,mainDocument:true,nativeSha256:ownerSha,latex:'original',layout:{mode:'display'}}],
  };
  const fullDocument={
   wordTicket:'a'.repeat(64),hasDocumentContext:true,documentLoading:false,documentIdentity:'word:88',documentSnapshot:301,
   activeIndex:4,path:'rebound-full.docx',documentContext:{count:10},
   objects:Array.from({length:10},(_,index)=>({index,mainDocument:true,nativeSha256:index===4?ownerSha:String(index).padStart(64,'0'),latex:'original',layout:{mode:'display'}})),
  };
  const h=makeHarness(async(action,payload)=>{
   if(action==='wordSessionRebind'){
    rebindStep++;
    if(rebindStep===1){assert.equal(payload.start,true);return {state:'pending'};}
    return {state:'available',document:partialRebound};
   }
   assert.equal(action,'wordSessionDocument');
   return {state:'available',document:fullDocument};
  });
  const ok=await h.context.rebindWordDocument();
  assert.equal(ok,true);
  await h.context.source.documentReady;
  assert.equal(h.context.source,fullDocument,'partial rebind automatically enriched into full document');
  assert.equal(h.context.source.hasDocumentContext,true);
  assert.equal(h.context.selected.index,4);
  assert.equal(h.context.selected.editorBaseline,'original');
  assert.equal(h.field.value,'user unsaved draft + 42','user draft must survive both rebind and full enrichment untouched');
  assert.ok(h.calls.some(c=>c[0]==='accepted'&&c[1]===partialRebound));
 }
});

test('Word rebind failures provide actionable bilingual recovery without altering the draft',async()=>{
 const rebind=app.slice(app.indexOf('async function rebindWordDocument('),app.indexOf('async function loadWordDocument('));
 for(const [reason,zh,en] of [
  ['mismatch',/选中原公式/,/select the original equation/],
  ['missing-anchor',/从 Word 重新打开/,/reopening the equation from Word/],
  ['timeout',/等待 Word 响应/,/Wait for Word to respond/],
  ['capture-failed',/关闭 Word 对话框/,/dismiss any Word dialogs/],
  ['unrecognized',/关闭 Word 对话框/,/dismiss any Word dialogs/],
  ['exception',/关闭 Word 对话框/,/dismiss any Word dialogs/],
 ])for(const english of [false,true]){
  const e=editor(),c=e.context,messages=[];
  Object.assign(e.initial,{hasDocumentContext:false,documentRebindFailed:true,documentRebindFailureReason:'old'});
  c.window.workbenchEnglish=english;
  c.message=(text,error)=>messages.push({text,error});
  c.native=async()=>{
   assert.equal(e.initial.documentRebindFailureReason,null);
   assert.equal(e.initial.documentRebindFailed,false);
   if(reason==='exception')throw Error('offline');
   return {state:'failed',reason};
  };
  vm.runInContext(rebind,c);
  assert.equal(await c.rebindWordDocument(),false);
  assert.equal(e.initial.documentRebindFailureReason,['exception','unrecognized'].includes(reason)?'capture-failed':reason);
  assert.equal(e.initial.documentRebinding,false);
  assert.equal(e.initial.documentRebindFailed,true);
  assert.equal(messages.at(-1).error,true);
  assert.match(messages.at(-1).text,english?en:zh);
  assert.match(messages.at(-1).text,english?/draft is preserved/:/保留当前草稿/);
  assert.equal(c.source,e.initial);
  assert.equal(c.selected,e.old);
  assert.equal(c.mf.value,'live draft');
  assert.deepEqual(c.mf.selection.ranges,[[2,4]]);
  assert.equal(c.editingRuler,e.ruler);
  assert.deepEqual(c.history,['original','live draft']);
 }
});

test('A visibility frame ignores stale documents without dropping valid siblings',async()=>{
 const {showBatch,source,requests}=thumbnailVisibilityTest(async()=>{});
 showBatch([{index:2,path:'stale',visible:true},null,{index:4,path:source.path,visible:true},
  {index:5,path:source.path,visible:true},{index:4,path:source.path,visible:false}]);
 await settle();
 assert.deepEqual(requests,[5]);
 assert.equal(source.objects[5].image,'image-5');
});
