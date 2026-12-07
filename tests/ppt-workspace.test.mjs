import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import JSZip from 'jszip';
import {createPptWorkspace} from '../src/ppt-workspace.mjs';
import {makeNewOle} from '../src/new-formula.mjs';

const hostA='a'.repeat(64);
const hostB='b'.repeat(64);

async function makePptx(latex){
 const ole=makeNewOle(latex);
 const zip=new JSZip();
 zip.file('ppt/presentation.xml','<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>');
 zip.file('ppt/_rels/presentation.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>');
 zip.file('ppt/slides/slide1.xml','<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="Eq 9"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData><p:oleObj progId="Equation.DSMT4" r:id="rIdOle1"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>');
 zip.file('ppt/slides/_rels/slide1.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdOle1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="../embeddings/oleObject1.bin"/></Relationships>');
 zip.file('ppt/embeddings/oleObject1.bin',ole);
 return zip.generateAsync({type:'nodebuffer'});
}

test('createPptWorkspace tracks presentations, TTL expiration, capture, thumbnails, activate, and LRU eviction',async()=>{
 let clock=10_000;
 let renderCalls=0;
 const ws=createPptWorkspace({
  now:()=>clock,
  heartbeatMs:45_000,
  maxCacheEntries:2,
  render:async()=>{renderCalls++;return {png:Buffer.from('89504e470d0a1a0a','hex')};},
 });

 assert.equal(ws.status().connected,false);

 const updated=ws.update({
  hostId:hostA,
  active:{identity:'ppt:/decks/a.pptx',name:'a.pptx'},
  presentations:[
   {identity:'ppt:/decks/a.pptx',name:'a.pptx',readOnly:false,slideCount:4},
   {identity:'ppt:/decks/b.pptx',name:'b.pptx',readOnly:false,slideCount:2},
   {identity:'ppt:/decks/c.pptx',name:'c.pptx',readOnly:false,slideCount:1},
  ],
 });
 assert.equal(updated.connected,true);
 assert.equal(updated.presentations.length,3);
 assert.equal(updated.active.name,'a.pptx');

 // Start long poll; duplicate poll for same host must be rejected with 429.
 const pollPromise=ws.poll({hostId:hostA,waitMs:5000});
 assert.throws(()=>ws.poll({hostId:hostA,waitMs:100}),err=>err.statusCode===429);

 // Queue capture command -> delivered immediately to waiting poll.
 const openPromise=ws.openDocument({identity:'ppt:/decks/a.pptx'});
 const cmd=await pollPromise;
 assert.equal(cmd.state,'command');
 assert.equal(cmd.kind,'capture-presentation');
 assert.equal(cmd.identity,'ppt:/decks/a.pptx');

 const pptxA=await makePptx('x^{2}+1');
 await ws.result({hostId:hostA,requestId:cmd.requestId,ok:true,pptxBase64:pptxA.toString('base64')});
 const opened=await openPromise;
 assert.equal(opened.ok,true);
 assert.equal(opened.name,'a.pptx');
 assert.equal(opened.objects.length,1);
 assert.equal(opened.objects[0].shapeId,9);
 assert.equal(opened.objects[0].latex,'x^{2}+1');
 assert.equal(opened.objects[0].oleBytes,undefined,'raw oleBytes must never leak over RPC JSON');
 assert.equal(ws.cacheSize(),1);

 // Render thumbnail once, then hit cache on second request.
 const t1=await ws.thumbnails({identity:'ppt:/decks/a.pptx',snapshotRevision:opened.snapshotRevision,indices:[0]});
 assert.equal(t1.images.length,1);
 assert.match(t1.images[0].image,/^data:image\/png;base64,/);
 assert.equal(renderCalls,1);
 const t2=await ws.thumbnails({identity:'ppt:/decks/a.pptx',snapshotRevision:opened.snapshotRevision,indices:[0]});
 assert.equal(t2.images[0].image,t1.images[0].image);
 assert.equal(renderCalls,1);

 // Activate equation round-trip.
 const actPoll=ws.poll({hostId:hostA,waitMs:5000});
 const actPromise=ws.activateEquation({identity:'ppt:/decks/a.pptx',slideIndex:1,shapeId:9,shapeName:'Eq 9',nativeSha256:opened.objects[0].nativeSha256});
 const actCmd=await actPoll;
 assert.equal(actCmd.kind,'activate-equation');
 assert.equal(actCmd.slideIndex,1);
 assert.equal(actCmd.shapeId,9);
 await ws.result({hostId:hostA,requestId:actCmd.requestId,ok:true});
 assert.deepEqual(await actPromise,{ok:true,requestId:actCmd.requestId});

 // LRU max 2 presentations evicts oldest.
 for(const [id,latex] of [['ppt:/decks/b.pptx','y+2'],['ppt:/decks/c.pptx','z+3']]){
  const p=ws.poll({hostId:hostA,waitMs:5000});
  const o=ws.openDocument({identity:id});
  const c=await p;
  await ws.result({hostId:hostA,requestId:c.requestId,ok:true,pptxBase64:(await makePptx(latex)).toString('base64')});
  await o;
 }
 assert.equal(ws.cacheSize(),2);
 const evicted=await ws.thumbnails({identity:'ppt:/decks/a.pptx',indices:[0]});
 assert.equal(evicted.unavailable,true);

 // Host restart retires old waiter and clears cache.
 const oldWaiter=ws.poll({hostId:hostA,waitMs:5000});
 ws.update({hostId:hostB,active:null,presentations:[]});
 assert.deepEqual(await oldWaiter,{state:'empty',reason:'host-restarted'});
 assert.equal(ws.cacheSize(),0);

 // TTL expiration after 45s disconnects workspace.
 clock+=46_000;
 assert.equal(ws.status().connected,false);
 assert.deepEqual(ws.status().presentations,[]);
});

test('desktop createPowerPointWorkspace opens presentation, loads thumbnails, activates rows, and updates cached row after save',async()=>{
 const wsCode=await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8');
 const context=vm.createContext({window:{workbenchEnglish:false}});
 vm.runInContext(wsCode,context);

 const calls=[],messages=[],invalidated=[];
 let shownDeck=null;
 const state={source:null,wordTicket:null,busy:false,outcomeUnknown:false,draftChanged:false};
 const sha1='1'.repeat(64),sha2='2'.repeat(64);
 const thumb1='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
 const thumb2='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAAC';

 const ppt=context.window.createPowerPointWorkspace({
  now:()=>1000,
  state:()=>state,
  changed(){},
  message:(text,error)=>messages.push({text,error}),
  invalidateSidebar:(deck,indices)=>invalidated.push({deck,indices}),
  showDeck:deck=>{shownDeck=deck;state.source=deck;},
  detach:async()=>{state.wordTicket=null;state.source=null;return true;},
  native:async(action,payload)=>{
   calls.push({action,payload});
   if(action==='pptWorkspaceStatus'){
    return {connected:true,active:{identity:'ppt:/tmp/deck.pptx',name:'deck.pptx'},presentations:[{identity:'ppt:/tmp/deck.pptx',name:'deck.pptx',readOnly:false,slideCount:2}]};
   }
   if(action==='pptDocumentOpen'){
    return {
     ok:true,identity:'ppt:/tmp/deck.pptx',name:'deck.pptx',readOnly:false,slideCount:2,snapshotRevision:1,
     objects:[{index:0,slideIndex:1,slideOrdinal:1,slideEquationCount:1,shapeId:5,shapeName:'Eq 5',nativeSha256:sha1,latex:'a+b',readOnly:false,numberText:'幻灯片 1'}],
    };
   }
   if(action==='pptDocumentThumbnails'){
    return {ok:true,images:[{index:0,image:thumb1}]};
   }
   if(action==='pptEquationActivate'){
    return {ok:true};
   }
   return {};
  },
 });

 assert.equal(await ppt.refreshList(),true);
 assert.equal(ppt.presentations.length,1);
 assert.equal(await ppt.openPresentation('ppt:/tmp/deck.pptx'),true);
 assert.equal(shownDeck.documentName,'deck.pptx');
 assert.equal(ppt.activeDeckIdentity,'ppt:/tmp/deck.pptx');

 // Wait a microtask tick for async thumbnail loading.
 await new Promise(r=>setTimeout(r,10));
 assert.equal(shownDeck.objects[0].image,thumb1);
 assert.equal(invalidated.length,1);

 // Activate row 0 and attach incoming live PowerPoint edit session.
 assert.equal(await ppt.activateRow(0),true);
 const activateCall=calls.find(c=>c.action==='pptEquationActivate');
 assert.equal(activateCall.payload.slideIndex,1);
 assert.equal(activateCall.payload.shapeId,5);

 const liveSession={host:'powerpoint',documentName:'deck.pptx',activeIndex:0,objects:[{index:0,nativeSha256:sha1,latex:'a+b'}]};
 ppt.attachLiveSession(liveSession);
 assert.equal(liveSession.pptDeckIdentity,'ppt:/tmp/deck.pptx');
 assert.equal(liveSession.pptDeckIndex,0);
 assert.equal(ppt.visibleDeck(liveSession),shownDeck);

 // Saving updates cached deck row LaTeX, nativeSha256, and thumbnail immediately.
 const updated=ppt.rememberAfterSave(liveSession,'a+b+c',sha2,{nativeSha256:sha2,image:thumb2});
 assert.equal(updated,shownDeck);
 assert.equal(shownDeck.objects[0].latex,'a+b+c');
 assert.equal(shownDeck.objects[0].nativeSha256,sha2);
 assert.equal(shownDeck.objects[0].image,thumb2);
});

test('createPptWorkspace falls back to readLocalFile when SaveCopyAs fails on a saved presentation',async()=>{
 const readPaths=[];
 const pptxBytes=await makePptx('E=mc^{2}');
 let returnedCopy=null;
 let renderCalls=0;
 const ws=createPptWorkspace({
  render:async()=>{renderCalls++;return {png:Buffer.from('89504e470d0a1a0a','hex')};},
  readLocalFile:async localPath=>{
   readPaths.push(localPath);
   returnedCopy=Buffer.from(pptxBytes);
   return returnedCopy;
  },
 });

 ws.update({
  hostId:hostA,
  active:{identity:'ppt:/decks/saved.pptx',name:'saved.pptx'},
  presentations:[{identity:'ppt:/decks/saved.pptx',name:'saved.pptx',readOnly:false,slideCount:1}],
 });

 const pollPromise=ws.poll({hostId:hostA,waitMs:5000});
 const openPromise=ws.openDocument({identity:'ppt:/decks/saved.pptx'});
 const cmd=await pollPromise;
 assert.equal(cmd.kind,'capture-presentation');

 await ws.result({
  hostId:hostA,
  requestId:cmd.requestId,
  ok:false,
  error:'PowerPoint failed to save presentation snapshot',
 });

 const opened=await openPromise;
 assert.equal(opened.ok,true);
 assert.equal(opened.identity,'ppt:/decks/saved.pptx');
 assert.equal(opened.name,'saved.pptx');
 assert.equal(opened.slideCount,1);
 assert.equal(opened.objects.length,1);
 assert.equal(opened.objects[0].latex,'E=mc^{2}');
 assert.deepEqual(readPaths,['/decks/saved.pptx']);
 assert.equal(ws.cacheSize(),1);
 assert.equal(returnedCopy.every(b=>b===0),true,'disk fallback buffer must be zeroed after inspection');

 const thumbs=await ws.thumbnails({
  identity:'ppt:/decks/saved.pptx',
  snapshotRevision:opened.snapshotRevision,
  indices:[0],
 });
 assert.equal(thumbs.ok,true);
 assert.equal(thumbs.images.length,1);
 assert.match(thumbs.images[0].image,/^data:image\/png;base64,/);
 assert.equal(renderCalls,1);
});

test('createPptWorkspace does not attempt local disk fallback for unsaved presentations',async()=>{
 let readCalls=0;
 const ws=createPptWorkspace({
  readLocalFile:async()=>{readCalls++;return makePptx('x+1');},
 });

 ws.update({
  hostId:hostA,
  active:{identity:'ppt:unsaved:Presentation1',name:'Presentation1'},
  presentations:[{identity:'ppt:unsaved:Presentation1',name:'Presentation1',readOnly:false,slideCount:1}],
 });

 const pollPromise=ws.poll({hostId:hostA,waitMs:5000});
 const openPromise=ws.openDocument({identity:'ppt:unsaved:Presentation1'});
 const cmd=await pollPromise;
 await ws.result({
  hostId:hostA,
  requestId:cmd.requestId,
  ok:false,
  error:'PowerPoint failed to save presentation snapshot',
 });

 await assert.rejects(
  openPromise,
  err=>err.statusCode===502&&/PowerPoint failed to save presentation snapshot/.test(err.message),
 );
 assert.equal(readCalls,0);
 assert.equal(ws.cacheSize(),0);
});

test('createPptWorkspace rejects non-pptx, oversized, symlink, and unreadable local fallbacks cleanly',async()=>{
 const tmpDir=await mkdtemp(path.join(os.tmpdir(),'el-ppt-fallback-'));
 try{
  const realPptxPath=path.join(tmpDir,'deck.pptx');
  const symlinkPptxPath=path.join(tmpDir,'link.pptx');
  const txtPath=path.join(tmpDir,'notes.txt');
  const missingPptxPath=path.join(tmpDir,'missing.pptx');
  await writeFile(realPptxPath,await makePptx('a+b'));
  await symlink(realPptxPath,symlinkPptxPath);
  await writeFile(txtPath,'not a pptx');

  // 1. Default fs-backed reader: succeeds on real .pptx, rejects symlink, non-pptx, and missing file.
  const defaultWs=createPptWorkspace();
  defaultWs.update({
   hostId:hostA,
   active:{identity:`ppt:${realPptxPath}`,name:'deck.pptx'},
   presentations:[
    {identity:`ppt:${realPptxPath}`,name:'deck.pptx',readOnly:false,slideCount:1},
    {identity:`ppt:${symlinkPptxPath}`,name:'link.pptx',readOnly:false,slideCount:1},
    {identity:`ppt:${txtPath}`,name:'notes.txt',readOnly:false,slideCount:1},
    {identity:`ppt:${missingPptxPath}`,name:'missing.pptx',readOnly:false,slideCount:1},
   ],
  });

  const failCapture=async(ws,identity)=>{
   const p=ws.poll({hostId:hostA,waitMs:5000});
   const o=ws.openDocument({identity});
   const c=await p;
   await ws.result({hostId:hostA,requestId:c.requestId,ok:false,error:'PowerPoint failed to save presentation snapshot'});
   return o;
  };

  const realOpened=await failCapture(defaultWs,`ppt:${realPptxPath}`);
  assert.equal(realOpened.ok,true);
  assert.equal(realOpened.objects[0].latex,'a+b');

  for(const badId of [`ppt:${symlinkPptxPath}`,`ppt:${txtPath}`,`ppt:${missingPptxPath}`]){
   await assert.rejects(
    failCapture(defaultWs,badId),
    err=>err.statusCode===502&&/PowerPoint failed to save presentation snapshot/.test(err.message),
   );
  }

  // 2. Oversized or unreadable injected fallback fails cleanly without caching.
  let txtReadCalls=0;
  const oversizedWs=createPptWorkspace({
   readLocalFile:async localPath=>{
    if(localPath.endsWith('.txt'))txtReadCalls++;
    if(localPath.endsWith('huge.pptx'))return Buffer.alloc(64*1024*1024+1);
    throw new Error('EACCES');
   },
  });
  oversizedWs.update({
   hostId:hostA,
   active:{identity:'ppt:/decks/huge.pptx',name:'huge.pptx'},
   presentations:[
    {identity:'ppt:/decks/huge.pptx',name:'huge.pptx',readOnly:false,slideCount:1},
    {identity:'ppt:/decks/unreadable.pptx',name:'unreadable.pptx',readOnly:false,slideCount:1},
    {identity:'ppt:/decks/not-ppt.txt',name:'not-ppt.txt',readOnly:false,slideCount:1},
   ],
  });

  for(const badId of ['ppt:/decks/huge.pptx','ppt:/decks/unreadable.pptx','ppt:/decks/not-ppt.txt']){
   await assert.rejects(
    failCapture(oversizedWs,badId),
    err=>err.statusCode===502&&/PowerPoint failed to save presentation snapshot/.test(err.message),
   );
  }
  assert.equal(txtReadCalls,0,'non-PowerPoint extension must be rejected before readLocalFile is called');
  assert.equal(oversizedWs.cacheSize(),0);
 }finally{
  await rm(tmpDir,{recursive:true,force:true});
 }
});

test('PowerPoint fetches the first page and visible rows and retires thumbnails replaced by a save',async()=>{
 const context=vm.createContext({window:{}});
 vm.runInContext(await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8'),context);
 const identity='ppt:/tmp/many.pptx',requests=[];
 let deck,resolveBatch;
 const ppt=context.window.createPowerPointWorkspace({
  now:Date.now,state:()=>({source:deck}),changed(){},message(){},showDeck:value=>{deck=value;},
  async native(action,payload){
   if(action==='pptWorkspaceStatus')return {connected:true,presentations:[{identity,name:'many.pptx'}]};
   if(action==='pptDocumentOpen')return {identity,objects:Array.from({length:100},(_,index)=>({index,nativeSha256:index.toString(16).padStart(64,'0')}))};
   assert.equal(action,'pptDocumentThumbnails');
   requests.push([...payload.indices]);
   return new Promise(resolve=>{resolveBatch=()=>resolve({images:payload.indices.map(index=>({index,image:'old-'+index}))});});
  },
 });
 await ppt.openPresentation(identity);
 assert.deepEqual(requests,[[0,1,2,3,4,5,6,7]]);
 const source={host:'powerpoint',pptDeckIdentity:identity,pptDeckIndex:1};
 ppt.rememberAfterSave(source,'x+3','f'.repeat(64),null);
 ppt.thumbnailVisibility(deck,88,true);
 ppt.thumbnailVisibility(deck,77,true);
 ppt.thumbnailVisibility(deck,77,false);
 resolveBatch();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(deck.objects[0].image,'old-0');
 assert.equal(deck.objects[1].image,null);
 assert.deepEqual(requests,[[0,1,2,3,4,5,6,7],[88]]);
 ppt.thumbnailVisibility(deck,1,true);
 resolveBatch();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(deck.objects[88].image,'old-88');
 assert.equal(requests.length,2);
});

test('refreshing the same PowerPoint deck accepts only visibility events and thumbnails for its new snapshot',async()=>{
 const context=vm.createContext({window:{},source:null});
 const workspaceCode=await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8');
 const app=await readFile(new URL('../desktop/app.js',import.meta.url),'utf8');
 vm.runInContext(workspaceCode,context);
 vm.runInContext(app.slice(app.indexOf('window.nativeWordThumbnailVisibility='),app.indexOf('window.nativeResetSidebar=')),context);
 const identity='ppt:/tmp/refresh.pptx',requests=[];
 let revision=0;
 const ppt=context.window.pptWorkspace=context.window.createPowerPointWorkspace({
  now:Date.now,state:()=>({source:context.source}),changed(){},message(){},showDeck:deck=>{context.source=deck;},
  async native(action,payload){
   if(action==='pptWorkspaceStatus')return {connected:true,presentations:[{identity,name:'refresh.pptx'}]};
   if(action==='pptDocumentOpen')return {identity,snapshotRevision:++revision,objects:Array.from({length:100},(_,index)=>({index,nativeSha256:index.toString(16).padStart(64,'0')}))};
   assert.equal(action,'pptDocumentThumbnails');
   const {snapshotRevision,indices}=payload;
   return new Promise(resolve=>requests.push({snapshotRevision,indices:[...indices],finish:()=>resolve({images:indices.map(index=>({index,image:'snapshot-'+snapshotRevision}))})}));
  },
 });
 const show=(index,visible,revision)=>context.window.nativeWordThumbnailVisibility(JSON.stringify({documentIdentity:identity,path:'',index,visible,powerPointSnapshotRevision:revision}));
 await ppt.openPresentation(identity);
 const previous=context.source;
 show(90,true,1);
 await ppt.refreshCurrentPresentation();
 show(90,true,2);
 show(90,false,1);
 show(89,true,1);
 requests[0].finish();
 requests[1].finish();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(previous.objects[0].image,null);
 assert.deepEqual(requests.map(r=>[r.snapshotRevision,r.indices]),[[1,[0,1,2,3,4,5,6,7]],[2,[0,1,2,3,4,5,6,7]],[2,[90]]]);
 requests[2].finish();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(context.source.objects[90].image,'snapshot-2');
});

test('P0-4: PowerPoint live session attachment validates identity, requestId, and SHA and avoids ambiguous overwrite',async()=>{
 const wsCode=await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8');
 const context=vm.createContext({window:{workbenchEnglish:false}});
 vm.runInContext(wsCode,context);

 const shaA='a'.repeat(64),shaB='b'.repeat(64),shaDup='c'.repeat(64),shaNew='d'.repeat(64);
 const reqA='1'.repeat(64),reqOther='2'.repeat(64);
 let shownDeck=null;
 const state={source:null,wordTicket:null,busy:false,outcomeUnknown:false,draftChanged:false};
 const ppt=context.window.createPowerPointWorkspace({
  now:()=>1000,
  state:()=>state,
  changed(){},
  message(){},
  invalidateSidebar(){},
  showDeck:deck=>{shownDeck=deck;state.source=deck;},
  detach:async()=>true,
  native:async(action)=>{
   if(action==='pptWorkspaceStatus')return {connected:true,active:{identity:'ppt:/tmp/deck.pptx',name:'deck.pptx'},presentations:[{identity:'ppt:/tmp/deck.pptx',name:'deck.pptx',readOnly:false,slideCount:3}]};
   if(action==='pptDocumentOpen')return {
    ok:true,identity:'ppt:/tmp/deck.pptx',name:'deck.pptx',readOnly:false,slideCount:3,snapshotRevision:1,snapshotSource:'disk-fallback',captureFallback:true,
    objects:[
     {index:0,slideIndex:1,shapeId:1,shapeName:'Eq 1',nativeSha256:shaA,latex:'A',readOnly:false,numberText:'幻灯片 1'},
     {index:1,slideIndex:2,shapeId:2,shapeName:'Eq 2',nativeSha256:shaB,latex:'B',readOnly:false,numberText:'幻灯片 2'},
     {index:2,slideIndex:3,shapeId:3,shapeName:'Eq 3',nativeSha256:shaDup,latex:'D',readOnly:false,numberText:'幻灯片 3 · #1'},
     {index:3,slideIndex:3,shapeId:4,shapeName:'Eq 4',nativeSha256:shaDup,latex:'D',readOnly:false,numberText:'幻灯片 3 · #2'},
    ],
   };
   if(action==='pptDocumentThumbnails')return {ok:true,images:[]};
   if(action==='pptEquationActivate')return {ok:true,requestId:reqA};
   return {};
  },
 });

 await ppt.refreshList();
 await ppt.openPresentation('ppt:/tmp/deck.pptx');
 assert.equal(shownDeck.snapshotSource,'disk-fallback');
 assert.equal(shownDeck.captureFallback,true);

 // 1. Waiting for row 0 (shaA) but receiving row 1 (shaB) must NOT bind row 0!
 await ppt.activateRow(0);
 const sessionB={host:'powerpoint',documentIdentity:'ppt:/tmp/deck.pptx',documentName:'deck.pptx',requestId:reqOther,activeIndex:0,objects:[{index:0,nativeSha256:shaB,latex:'B'}]};
 ppt.attachLiveSession(sessionB);
 assert.equal(sessionB.pptDeckIndex,1,'unique SHA fallback binds actual row 1, never pending row 0');
 assert.equal(shownDeck.objects[0].latex,'A');

 // 2. Foreign deck identity must NOT bind to cachedDeck at all, and rememberAfterSave returns null.
 await ppt.activateRow(0);
 const foreign={host:'powerpoint',documentIdentity:'ppt:/tmp/other.pptx',documentName:'other.pptx',activeIndex:0,objects:[{index:0,nativeSha256:shaA,latex:'A'}]};
 ppt.attachLiveSession(foreign);
 assert.equal(foreign.pptDeckIndex,undefined);
 assert.equal(ppt.rememberAfterSave(foreign,'HACKED',shaNew),null);
 assert.equal(shownDeck.objects[0].latex,'A');

 // 3. Duplicate identical formulas (shaDup on rows 2 & 3) without matching pendingActivation stay unbound & request post-save refresh.
 const ambiguous={host:'powerpoint',documentIdentity:'ppt:/tmp/deck.pptx',documentName:'deck.pptx',activeIndex:0,objects:[{index:0,nativeSha256:shaDup,latex:'D'}]};
 ppt.attachLiveSession(ambiguous);
 assert.equal(ambiguous.pptDeckIndex,undefined,'ambiguous duplicate SHA must not guess a row');
 assert.equal(ambiguous.pptRefreshAfterSave,true);
 assert.equal(ppt.rememberAfterSave(ambiguous,'D2',shaNew),null);
 assert.equal(shownDeck.objects[2].latex,'D');
 assert.equal(shownDeck.objects[3].latex,'D');
});

test('P1-7: PowerPoint thumbnails retry failed visible batches without halting the queue and enforce frontend LRU cache limits',async()=>{
 const wsCode=await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8');
 const context=vm.createContext({window:{workbenchEnglish:false}});
 vm.runInContext(wsCode,context);

 let failFirstBatch=true;
 const batchLog=[];
 let deck=null;
 const identity='ppt:/tmp/large.pptx';
 const makeObjects=count=>Array.from({length:count},(_,index)=>({
  index,slideIndex:index+1,shapeId:index+1,shapeName:`Eq ${index}`,
  nativeSha256:index.toString(16).padStart(64,'0'),latex:`x_{${index}}`,readOnly:false,
 }));
 const ppt=context.window.createPowerPointWorkspace({
  now:Date.now,
  state:()=>({source:deck}),
  changed(){},
  message(){},
  invalidateSidebar(){},
  showDeck:d=>{deck=d;},
  async native(action,payload){
   if(action==='pptWorkspaceStatus')return {connected:true,presentations:[{identity,name:'large.pptx'}]};
   if(action==='pptDocumentOpen')return {ok:true,identity,name:'large.pptx',snapshotRevision:1,objects:makeObjects(270)};
   if(action==='pptDocumentThumbnails'){
    const indices=[...payload.indices];
    batchLog.push(indices);
    if(failFirstBatch&&indices[0]===0){
     failFirstBatch=false;
     throw Error('transient rpc error');
    }
    return {ok:true,images:indices.map(index=>({index,image:`data:image/png;base64,img-${index}`}))};
   }
   return {};
  },
 });

 await ppt.refreshList();
 await ppt.openPresentation(identity);
 // Queue a second visible batch right away so we verify batch 1 error does not stop batch 2.
 ppt.thumbnailVisibility(deck,20,true);
 await new Promise(r=>setTimeout(r,30));
 assert.equal(deck.objects[20].image,'data:image/png;base64,img-20','second batch must still succeed after batch 1 RPC failure');
 assert.equal(deck.objects[0].image,'data:image/png;base64,img-0','still-visible rows from failed batch 1 must retry and recover');
 assert.ok(batchLog.length>=3);

 // Populate >256 distinct thumbnails and confirm frontend LRU cache caps at 256 entries.
 for(let i=8;i<270;i++)ppt.thumbnailVisibility(deck,i,true);
 await new Promise(r=>setTimeout(r,80));
 assert.ok(ppt.thumbnailCacheSize<=256,`frontend thumbnailCacheSize=${ppt.thumbnailCacheSize} must stay <= 256`);
 assert.equal(ppt.thumbnailCacheSize,256);
});

test('P0-4 (host side): workspace command carries slideId + expectedNativeSha256 and degrades cleanly on fuzzy or sha-mismatch',async()=>{
 const ws=createPptWorkspace({
  inspect:async()=>({
   slideCount:2,
   objects:[
    {index:0,slideIndex:1,slideId:256,slideOrdinal:1,slideEquationCount:1,shapeId:42,shapeName:'Eq 1',part:'ppt/embeddings/ole1.bin',progId:'Equation.DSMT4',nativeSha256:'a'.repeat(64),oleBytes:null,latex:'a+b',publicLatex:'a+b',readOnly:false,error:null,numberText:'幻灯片 1',application:'MathType'},
   ],
  }),
 });
 const hostId='f'.repeat(64);
 ws.update({hostId,active:{identity:'ppt:/tmp/slides.pptx',name:'slides.pptx'},presentations:[{identity:'ppt:/tmp/slides.pptx',name:'slides.pptx',readOnly:false,slideCount:2}]});
 const pollPromise=ws.poll({hostId,waitMs:5000});
 const activatePromise=ws.activateEquation({
  identity:'ppt:/tmp/slides.pptx',
  slideId:256,
  slideIndex:1,
  shapeId:42,
  shapeName:'Eq 1',
  expectedNativeSha256:'a'.repeat(64),
 });
 const command=await pollPromise;
 assert.equal(command.kind,'activate-equation');
 assert.equal(command.slideId,256);
 assert.equal(command.shapeId,42);
 assert.equal(command.expectedNativeSha256,'a'.repeat(64));
 assert.equal(command.nativeSha256,'a'.repeat(64));
 await ws.result({hostId,requestId:command.requestId,ok:true});
 const activated=await activatePromise;
 assert.equal(activated.ok,true);
 assert.equal(activated.requestId,command.requestId);

 // Frontend attachLiveSession: host fuzzy/sha-mismatch degrades to single-formula mode & marks refresh after save.
 const wsCode=await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8');
 const context=vm.createContext({window:{workbenchEnglish:false}});
 vm.runInContext(wsCode,context);
 const shaA='a'.repeat(64),reqId='1'.repeat(64);
 const activatePayloads=[];
 const state={source:null,wordTicket:null,busy:false,outcomeUnknown:false,draftChanged:false};
 const ppt=context.window.createPowerPointWorkspace({
  now:()=>1000,
  state:()=>state,
  changed(){},message(){},invalidateSidebar(){},
  showDeck:deck=>{state.source=deck;},
  detach:async()=>true,
  native:async(action,payload)=>{
   if(action==='pptWorkspaceStatus')return {connected:true,active:{identity:'ppt:/tmp/slides.pptx',name:'slides.pptx'},presentations:[{identity:'ppt:/tmp/slides.pptx',name:'slides.pptx',readOnly:false,slideCount:2}]};
   if(action==='pptDocumentOpen')return {
    ok:true,identity:'ppt:/tmp/slides.pptx',name:'slides.pptx',readOnly:false,slideCount:2,snapshotRevision:1,
    objects:[{index:0,slideIndex:1,slideId:256,shapeId:42,shapeName:'Eq 1',nativeSha256:shaA,latex:'a+b',readOnly:false,numberText:'幻灯片 1'}],
   };
   if(action==='pptDocumentThumbnails')return {ok:true,images:[]};
   if(action==='pptEquationActivate'){activatePayloads.push(payload);return {ok:true,requestId:reqId};}
   return {};
  },
 });
 await ppt.refreshList();
 await ppt.openPresentation('ppt:/tmp/slides.pptx');
 await ppt.activateRow(0);
 assert.equal(activatePayloads[0].slideId,256);
 assert.equal(activatePayloads[0].expectedNativeSha256,shaA);

 const shaMismatchSession={host:'powerpoint',documentIdentity:'ppt:/tmp/slides.pptx',documentName:'slides.pptx',requestId:reqId,slideId:256,shapeId:42,activationMatch:'sha-mismatch',activeIndex:0,objects:[{index:0,nativeSha256:shaA,latex:'a+b'}]};
 ppt.attachLiveSession(shaMismatchSession);
 assert.equal(shaMismatchSession.pptDeckIndex,undefined,'sha-mismatch must not bind catalog row');
 assert.equal(shaMismatchSession.pptRefreshAfterSave,true);
 assert.equal(shaMismatchSession.pptCatalogDegraded,true);

 await ppt.activateRow(0);
 const fuzzySession={host:'powerpoint',documentIdentity:'ppt:/tmp/slides.pptx',documentName:'slides.pptx',requestId:reqId,slideId:256,shapeId:42,activationMatch:'fuzzy',activeIndex:0,objects:[{index:0,nativeSha256:shaA,latex:'a+b'}]};
 ppt.attachLiveSession(fuzzySession);
 assert.equal(fuzzySession.pptDeckIndex,undefined,'fuzzy host match must degrade to single-formula editing');
 assert.equal(fuzzySession.pptRefreshAfterSave,true);
 assert.equal(fuzzySession.pptCatalogDegraded,true);

 await ppt.activateRow(0);
 const verifiedSession={host:'powerpoint',documentIdentity:'ppt:/tmp/slides.pptx',documentName:'slides.pptx',requestId:reqId,slideId:256,shapeId:42,activationMatch:'verified',activeIndex:0,objects:[{index:0,nativeSha256:shaA,latex:'a+b'}]};
 ppt.attachLiveSession(verifiedSession);
 assert.equal(verifiedSession.pptDeckIndex,0,'verified SlideID + shapeId + requestId + SHA binds exact catalog row');
});

test('P0-3 & P0-4 VBA invariants: EquationLabPptRibbon.bas binds Presentation+SlideID, uses SlideID lookup, and obeys VBA.Val red line',async()=>{
 const bas=await readFile(new URL('../native-ppt-bridge/loader/EquationLabPptRibbon.bas',import.meta.url),'utf8');
 assert.equal([...bas].filter(c=>c.charCodeAt(0)>127).length,0,'VBA module must stay pure ASCII');
 assert.equal(/\b(?:Dim|ByVal|ByRef)\s+val\b/i.test(bas),false,'VBA must never declare a variable named val');
 assert.equal(/(?<!VBA\.)\bVal\s*\(/i.test(bas),false,'VBA must always qualify VBA.Val(...)');
 assert.match(bas,/insert-target\.txt/);
 assert.match(bas,/pending-insert\.txt/);
 assert.match(bas,/FindBySlideID/);
 assert.match(bas,/ELPptMarkActivationMatch/);
 assert.match(bas,/ELPptIsEquationShape/);
 const completeBody=bas.match(/Public Sub ELPptCompletePendingInsert\(\)[\s\S]*?End Sub/)?.[0]??'';
 assert.ok(completeBody.length>0);
 assert.equal(/RequireEditableSlide|ActiveWindow\.View\.Slide|ActivePresentation\.PageSetup/.test(completeBody),false,'ELPptCompletePendingInsert must resolve bound Presentation+SlideID instead of ActiveWindow.View.Slide or ActivePresentation');
});
