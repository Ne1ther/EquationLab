import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import JSZip from 'jszip';
import {createPptWorkspace} from '../src/ppt-workspace.mjs';
import {desktopRequest} from '../src/desktop-rpc.mjs';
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
 const actPromise=ws.activateEquation({identity:'ppt:/decks/a.pptx',openGeneration:opened.openGeneration,slideIndex:1,shapeId:9,shapeName:'Eq 9',nativeSha256:opened.objects[0].nativeSha256});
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
 const sha1='1'.repeat(64),sha2='2'.repeat(64),req1='a'.repeat(64);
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
     objects:[{index:0,slideId:256,slideIndex:1,slideOrdinal:1,slideEquationCount:1,shapeId:5,shapeName:'Eq 5',nativeSha256:sha1,latex:'a+b',readOnly:false,numberText:'幻灯片 1'}],
    };
   }
   if(action==='pptDocumentThumbnails'){
    return {ok:true,images:[{index:0,image:thumb1}]};
   }
   if(action==='pptEquationActivate'){
    return {ok:true,requestId:req1};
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
 assert.equal(activateCall.payload.slideId,256);
 assert.equal(activateCall.payload.slideIndex,1);
 assert.equal(activateCall.payload.shapeId,5);

 const liveSession={
  host:'powerpoint',
  documentIdentity:'ppt:/tmp/deck.pptx',
  documentName:'deck.pptx',
  requestId:req1,
  slideId:256,
  shapeId:5,
  activationMatch:'verified',
  activeIndex:0,
  objects:[{index:0,nativeSha256:sha1,latex:'a+b'}],
 };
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
 assert.equal(opened.snapshotSource,'disk-fallback');
 assert.equal(opened.captureFallback,true);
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

test('PowerPoint prioritizes the current viewport and defers late thumbnail publication while typing',async()=>{
 const context=vm.createContext({window:{}});
 vm.runInContext(await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8'),context);
 const identity='ppt:/tmp/scroll.pptx',requests=[],updates=[];
 let deck,typing=false;
 const ppt=context.window.createPowerPointWorkspace({
  now:Date.now,state:()=>({source:deck}),changed(){},message(){},showDeck:value=>{deck=value;},
  isTypingActive:()=>typing,invalidateSidebar:(_,rows)=>updates.push([...rows]),
  async native(action,payload){
   if(action==='pptWorkspaceStatus')return {connected:true,presentations:[{identity,name:'scroll.pptx'}]};
   if(action==='pptDocumentOpen')return {identity,objects:Array.from({length:100},(_,index)=>({index,nativeSha256:index.toString(16).padStart(64,'0')}))};
   assert.equal(action,'pptDocumentThumbnails');
   return new Promise(resolve=>requests.push({indices:[...payload.indices],finish:()=>resolve({
    images:payload.indices.map(index=>({index,image:'img-'+index}))
   })}));
  }
 });
 await ppt.openPresentation(identity);
 ppt.thumbnailVisibility(deck,50,true);ppt.thumbnailVisibility(deck,50,false);
 ppt.thumbnailVisibility(deck,90,true);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(requests.map(r=>r.indices),[[0,1,2,3,4,5,6,7],[90]]);
 typing=true;
 requests[1].finish();await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(updates,[]);
 typing=false;ppt.resumeThumbnails();
 assert.deepEqual(updates,[[90]]);
 requests[0].finish();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(deck.objects[90].image,'img-90');assert.equal(requests.length,2);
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
     {index:0,slideId:256,slideIndex:1,shapeId:1,shapeName:'Eq 1',nativeSha256:shaA,latex:'A',readOnly:false,numberText:'幻灯片 1'},
     {index:1,slideId:257,slideIndex:2,shapeId:2,shapeName:'Eq 2',nativeSha256:shaB,latex:'B',readOnly:false,numberText:'幻灯片 2'},
     {index:2,slideId:258,slideIndex:3,shapeId:3,shapeName:'Eq 3',nativeSha256:shaDup,latex:'D',readOnly:false,numberText:'幻灯片 3 · #1'},
     {index:3,slideId:258,slideIndex:3,shapeId:4,shapeName:'Eq 4',nativeSha256:shaDup,latex:'D',readOnly:false,numberText:'幻灯片 3 · #2'},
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

 // 1. Fix #5: Waiting for row 0 (reqA/shaA) but receiving row 1 (reqOther/shaB) must NOT bind row 0 OR fall back by unique SHA to row 1.
 await ppt.activateRow(0);
 const sessionB={host:'powerpoint',documentIdentity:'ppt:/tmp/deck.pptx',documentName:'deck.pptx',requestId:reqOther,slideId:257,shapeId:2,activationMatch:'verified',activeIndex:0,objects:[{index:0,nativeSha256:shaB,latex:'B'}]};
 ppt.attachLiveSession(sessionB);
 assert.equal(sessionB.pptDeckIndex,undefined,'mismatched requestId must never backfill a row by unique SHA');
 assert.equal(sessionB.pptRefreshAfterSave,true);
 assert.equal(sessionB.pptCatalogDegraded,true);
 assert.equal(shownDeck.objects[0].latex,'A');

 // 2. Foreign deck identity must NOT bind to cachedDeck at all, and rememberAfterSave returns null.
 await ppt.activateRow(0);
 const foreign={host:'powerpoint',documentIdentity:'ppt:/tmp/other.pptx',documentName:'other.pptx',requestId:reqA,slideId:256,shapeId:1,activationMatch:'verified',activeIndex:0,objects:[{index:0,nativeSha256:shaA,latex:'A'}]};
 ppt.attachLiveSession(foreign);
 assert.equal(foreign.pptDeckIndex,undefined);
 assert.equal(ppt.rememberAfterSave(foreign,'HACKED',shaNew),null);
 assert.equal(shownDeck.objects[0].latex,'A');

 // 3. Missing fields, legacy macro (no activationMatch/requestId/slideId/shapeId), or fuzzy/sha-mismatch NEVER bind.
 for(const [label,doc] of [
  ['missing requestId',{host:'powerpoint',documentIdentity:'ppt:/tmp/deck.pptx',documentName:'deck.pptx',slideId:256,shapeId:1,activationMatch:'verified',activeIndex:0,objects:[{index:0,nativeSha256:shaA,latex:'A'}]}],
  ['missing slideId',{host:'powerpoint',documentIdentity:'ppt:/tmp/deck.pptx',documentName:'deck.pptx',requestId:reqA,shapeId:1,activationMatch:'verified',activeIndex:0,objects:[{index:0,nativeSha256:shaA,latex:'A'}]}],
  ['missing shapeId',{host:'powerpoint',documentIdentity:'ppt:/tmp/deck.pptx',documentName:'deck.pptx',requestId:reqA,slideId:256,activationMatch:'verified',activeIndex:0,objects:[{index:0,nativeSha256:shaA,latex:'A'}]}],
  ['legacy unverified macro',{host:'powerpoint',documentIdentity:'ppt:/tmp/deck.pptx',documentName:'deck.pptx',activeIndex:0,objects:[{index:0,nativeSha256:shaA,latex:'A'}]}],
  ['fuzzy match',{host:'powerpoint',documentIdentity:'ppt:/tmp/deck.pptx',documentName:'deck.pptx',requestId:reqA,slideId:256,shapeId:1,activationMatch:'fuzzy',activeIndex:0,objects:[{index:0,nativeSha256:shaA,latex:'A'}]}],
  ['sha-mismatch',{host:'powerpoint',documentIdentity:'ppt:/tmp/deck.pptx',documentName:'deck.pptx',requestId:reqA,slideId:256,shapeId:1,activationMatch:'sha-mismatch',activeIndex:0,objects:[{index:0,nativeSha256:shaA,latex:'A'}]}],
 ]){
  await ppt.activateRow(0);
  ppt.attachLiveSession(doc);
  assert.equal(doc.pptDeckIndex,undefined,label);
  assert.equal(doc.pptRefreshAfterSave,true,label);
  assert.equal(ppt.rememberAfterSave(doc,'MUTATED',shaNew),null,label);
 }

 // 4. Duplicate identical formulas (shaDup on rows 2 & 3) without matching pendingActivation stay unbound & request post-save refresh.
 const ambiguous={host:'powerpoint',documentIdentity:'ppt:/tmp/deck.pptx',documentName:'deck.pptx',activeIndex:0,objects:[{index:0,nativeSha256:shaDup,latex:'D'}]};
 ppt.attachLiveSession(ambiguous);
 assert.equal(ambiguous.pptDeckIndex,undefined,'ambiguous duplicate SHA must not guess a row');
 assert.equal(ambiguous.pptRefreshAfterSave,true);
 assert.equal(ppt.rememberAfterSave(ambiguous,'D2',shaNew),null);
 assert.equal(shownDeck.objects[2].latex,'D');
 assert.equal(shownDeck.objects[3].latex,'D');

 // 5. Exact verified match (identity + slideId + shapeId + confirmed requestId + SHA) binds strictly even among duplicate formulas.
 await ppt.activateRow(3);
 const verifiedDup={host:'powerpoint',documentIdentity:'ppt:/tmp/deck.pptx',documentName:'deck.pptx',requestId:reqA,slideId:258,shapeId:4,activationMatch:'verified',activeIndex:0,objects:[{index:0,nativeSha256:shaDup,latex:'D'}]};
 ppt.attachLiveSession(verifiedDup);
 assert.equal(verifiedDup.pptDeckIndex,3);
 assert.equal(verifiedDup.pptRefreshAfterSave,false);
});

test('Fix #5: PowerPoint attachLiveSession waits for requestId confirmation before binding an in-flight activation',async()=>{
 const wsCode=await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8');
 const context=vm.createContext({window:{workbenchEnglish:false}});
 vm.runInContext(wsCode,context);

 const shaA='a'.repeat(64),reqConfirmed='9'.repeat(64),reqForeign='8'.repeat(64);
 let resolveActivate=null;
 const state={source:null,wordTicket:null,busy:false,outcomeUnknown:false,draftChanged:false};
 const ppt=context.window.createPowerPointWorkspace({
  now:()=>1000,
  state:()=>state,
  changed(){},
  message(){},
  invalidateSidebar(){},
  showDeck:deck=>{state.source=deck;},
  detach:async()=>true,
  native:async action=>{
   if(action==='pptWorkspaceStatus')return {connected:true,active:{identity:'ppt:/tmp/deck.pptx',name:'deck.pptx'},presentations:[{identity:'ppt:/tmp/deck.pptx',name:'deck.pptx',readOnly:false,slideCount:1}]};
   if(action==='pptDocumentOpen')return {ok:true,identity:'ppt:/tmp/deck.pptx',name:'deck.pptx',readOnly:false,slideCount:1,snapshotRevision:1,objects:[{index:0,slideId:256,slideIndex:1,shapeId:7,shapeName:'Eq 7',nativeSha256:shaA,latex:'A',readOnly:false}]};
   if(action==='pptDocumentThumbnails')return {ok:true,images:[]};
   if(action==='pptEquationActivate')return new Promise(resolve=>{resolveActivate=resolve;});
   return {};
  },
 });
 await ppt.refreshList();
 await ppt.openPresentation('ppt:/tmp/deck.pptx');

 // Case A: Live session with matching requestId arrives BEFORE pptEquationActivate resolves -> stays unbound until confirmed, then binds.
 const pendingCall=ppt.activateRow(0);
 await new Promise(r=>setImmediate(r));
 const earlySession={host:'powerpoint',documentIdentity:'ppt:/tmp/deck.pptx',documentName:'deck.pptx',requestId:reqConfirmed,slideId:256,shapeId:7,activationMatch:'verified',activeIndex:0,objects:[{index:0,nativeSha256:shaA,latex:'A'}]};
 state.source=earlySession;
 ppt.attachLiveSession(earlySession);
 assert.equal(earlySession.pptDeckIndex,undefined,'must NOT bind before pptEquationActivate confirms requestId');
 resolveActivate({ok:true,requestId:reqConfirmed});
 await pendingCall;
 assert.equal(earlySession.pptDeckIndex,0,'binds strictly once confirmed requestId matches');

 // Case B: Foreign session arriving before pptEquationActivate resolves remains unbound after confirmation.
 const pendingCall2=ppt.activateRow(0);
 await new Promise(r=>setImmediate(r));
 const foreignEarly={host:'powerpoint',documentIdentity:'ppt:/tmp/deck.pptx',documentName:'deck.pptx',requestId:reqForeign,slideId:256,shapeId:7,activationMatch:'verified',activeIndex:0,objects:[{index:0,nativeSha256:shaA,latex:'A'}]};
 state.source=foreignEarly;
 ppt.attachLiveSession(foreignEarly);
 assert.equal(foreignEarly.pptDeckIndex,undefined);
 resolveActivate({ok:true,requestId:reqConfirmed});
 await pendingCall2;
 assert.equal(foreignEarly.pptDeckIndex,undefined,'foreign requestId never binds even after activation resolves');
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
  openGeneration:ws.status().presentations[0].openGeneration,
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
 assert.match(bas,/instanceToken=/);
 assert.match(bas,/ELPptInstanceToken/);
 assert.match(bas,/ELPptFindPresentationInstance/);
 assert.match(bas,/FindBySlideID/);
 assert.match(bas,/activation-context\.txt/);
 assert.match(bas,/ELPptBeginActivation/);
 assert.match(bas,/ELPptEndActivation/);
 assert.match(bas,/ELPptIsEquationShape/);
 const completeBody=bas.match(/Public Sub ELPptCompletePendingInsert\(\)[\s\S]*?End Sub/)?.[0]??'';
 assert.ok(completeBody.length>0);
 assert.match(completeBody,/ELPptFindPresentationInstance/);
 assert.equal(/RequireEditableSlide|ActiveWindow\.View\.Slide|ActivePresentation\.PageSetup/.test(completeBody),false,'ELPptCompletePendingInsert must resolve bound Presentation instance+SlideID instead of ActiveWindow.View.Slide or ActivePresentation');
});

test('Fix #10: createPptWorkspace rejects >64 MiB base64 snapshot before decoding',async()=>{
 let inspectCalled=0;
 const ws=createPptWorkspace({
  inspect:async()=>{inspectCalled++;throw Error('should not inspect oversized snapshot');},
 });
 ws.update({
  hostId:hostA,
  active:{identity:'ppt:/decks/huge.pptx',name:'huge.pptx'},
  presentations:[{identity:'ppt:/decks/huge.pptx',name:'huge.pptx',readOnly:false,slideCount:1}],
 });
 const pollPromise=ws.poll({hostId:hostA,waitMs:5000});
 const openPromise=ws.openDocument({identity:'ppt:/decks/huge.pptx'});
 const cmd=await pollPromise;
 // 64 MiB + 3 bytes -> (64*1024*1024 + 3) / 3 * 4 = 89,478,488 base64 chars (exact decoded > 64 MiB).
 const over64MiBBase64='A'.repeat(Math.ceil((64*1024*1024+3)/3)*4);
 await ws.result({hostId:hostA,requestId:cmd.requestId,ok:true,pptxBase64:over64MiBBase64});
 await assert.rejects(openPromise,err=>err.statusCode===413&&/size limit/i.test(err.message));
 assert.equal(inspectCalled,0);
});

test('Fix #11: STORE-compressed PPTX cached oleBytes survive snapshot buffer zeroing and render thumbnails',async()=>{
 const ole=makeNewOle('x^{2}+y^{2}');
 const zip=new JSZip();
 zip.file('ppt/presentation.xml','<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>');
 zip.file('ppt/_rels/presentation.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>');
 zip.file('ppt/slides/slide1.xml','<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="Eq 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData><p:oleObj progId="Equation.DSMT4" r:id="rIdOle1"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>');
 zip.file('ppt/slides/_rels/slide1.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdOle1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="../embeddings/ole1.bin"/></Relationships>');
 zip.file('ppt/embeddings/ole1.bin',ole);
 const storedBytes=await zip.generateAsync({type:'nodebuffer',compression:'STORE'});

 let renderedHeader='';
 const ws=createPptWorkspace({
  render:async oleBytes=>{
   renderedHeader=Buffer.from(oleBytes).subarray(0,8).toString('hex');
   return {png:Buffer.from('89504e470d0a1a0a','hex')};
  },
 });
 ws.update({
  hostId:hostA,
  active:{identity:'ppt:/decks/store.pptx',name:'store.pptx'},
  presentations:[{identity:'ppt:/decks/store.pptx',name:'store.pptx',readOnly:false,slideCount:1}],
 });
 const pollPromise=ws.poll({hostId:hostA,waitMs:5000});
 const openPromise=ws.openDocument({identity:'ppt:/decks/store.pptx'});
 const cmd=await pollPromise;
 await ws.result({hostId:hostA,requestId:cmd.requestId,ok:true,pptxBase64:storedBytes.toString('base64')});
 const opened=await openPromise;
 assert.equal(opened.objects.length,1);
 const thumbs=await ws.thumbnails({identity:'ppt:/decks/store.pptx',snapshotRevision:opened.snapshotRevision,indices:[0]});
 assert.equal(renderedHeader,'d0cf11e0a1b11ae1','cached STORE oleBytes must retain CFB header after snapshot buffer zeroing');
 assert.match(thumbs.images[0].image,/^data:image\/png;base64,/);
});

test('Fix #12: single thumbnail render failure returns retryable:true and frontend retries boundedly until recovery or cap',async()=>{
 // 1. Server side: transient throw returns {index, image:null, retryable:true} while succeeding sibling returns image.
 let row0Fails=1;
 const pptxBytes=await makePptx('x+1');
 const ws=createPptWorkspace({
  render:async()=>{
   if(row0Fails-->0)throw Error('transient CoreText timeout');
   return {png:Buffer.from('89504e470d0a1a0a','hex')};
  },
 });
 ws.update({
  hostId:hostA,
  active:{identity:'ppt:/decks/retry.pptx',name:'retry.pptx'},
  presentations:[{identity:'ppt:/decks/retry.pptx',name:'retry.pptx',readOnly:false,slideCount:1}],
 });
 const pollPromise=ws.poll({hostId:hostA,waitMs:5000});
 const openPromise=ws.openDocument({identity:'ppt:/decks/retry.pptx'});
 const cmd=await pollPromise;
 await ws.result({hostId:hostA,requestId:cmd.requestId,ok:true,pptxBase64:pptxBytes.toString('base64')});
 const opened=await openPromise;
 const first=await ws.thumbnails({identity:'ppt:/decks/retry.pptx',snapshotRevision:opened.snapshotRevision,indices:[0]});
 assert.deepEqual(first.images,[{index:0,image:null,retryable:true}]);
 const second=await ws.thumbnails({identity:'ppt:/decks/retry.pptx',snapshotRevision:opened.snapshotRevision,indices:[0]});
 assert.match(second.images[0].image,/^data:image\/png;base64,/);
 assert.equal(second.images[0].retryable,undefined);

 // 2. Frontend side: single-item retryable:true failure retries row 0 (recovers) and caps permanent failure on row 1.
 const wsCode=await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8');
 const context=vm.createContext({window:{workbenchEnglish:false}});
 vm.runInContext(wsCode,context);
 const attempts=new Map();
 let deck=null;
 const identity='ppt:/tmp/retry-ui.pptx';
 const ppt=context.window.createPowerPointWorkspace({
  now:Date.now,
  pause:async()=>{},
  state:()=>({source:deck}),
  changed(){},message(){},invalidateSidebar(){},
  showDeck:d=>{deck=d;},
  async native(action,payload){
   if(action==='pptWorkspaceStatus')return {connected:true,presentations:[{identity,name:'retry-ui.pptx'}]};
   if(action==='pptDocumentOpen')return {
    ok:true,identity,name:'retry-ui.pptx',snapshotRevision:1,
    objects:[
     {index:0,slideId:256,slideIndex:1,shapeId:1,shapeName:'Eq 0',nativeSha256:'1'.repeat(64),latex:'a',readOnly:false},
     {index:1,slideId:256,slideIndex:1,shapeId:2,shapeName:'Eq 1',nativeSha256:'2'.repeat(64),latex:'b',readOnly:false},
     {index:2,slideId:256,slideIndex:1,shapeId:3,shapeName:'Eq 2',nativeSha256:'3'.repeat(64),latex:'c',readOnly:false},
    ],
   };
   if(action==='pptDocumentThumbnails'){
    return {
     ok:true,
     images:payload.indices.map(index=>{
      const n=(attempts.get(index)??0)+1;
      attempts.set(index,n);
      if(index===0&&n===1)return {index,image:null,retryable:true}; // transient failure -> recovers on retry 1
      if(index===1)return {index,image:null,retryable:true};        // permanent failure -> bounded to 1 + MAX_THUMBNAIL_RETRIES (3 total)
      return {index,image:`data:image/png;base64,ok-${index}`};
     }),
    };
   }
   return {};
  },
 });
 await ppt.refreshList();
 await ppt.openPresentation(identity);
 await new Promise(r=>setTimeout(r,20));
 assert.equal(deck.objects[0].image,'data:image/png;base64,ok-0','transient single-item failure recovered via retry queue');
 assert.equal(deck.objects[1].image,null,'permanent failure stays null');
 assert.equal(deck.objects[2].image,'data:image/png;base64,ok-2');
 assert.equal(attempts.get(0),2);
 assert.equal(attempts.get(1),3,'permanent retryable failure bounded to initial + 2 retries');
 assert.equal(attempts.get(2),1);
});

async function delayedDeck(){
 const context=vm.createContext({window:{}});
 vm.runInContext(await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8'),context);
 const identity='ppt:/tmp/report.pptx',metadata={identity,name:'Report.pptx',slideCount:2};
 const status={hostGeneration:1,connected:true,presentations:[metadata]};
 const state={source:null,wordTicket:null,selectedIndex:null,draftChanged:false,draftRevision:1,busy:false};
 const requests=[],shown=[],messages=[];
 let now=0,typing=false;
 const api={
  state:()=>state,now:()=>now,changed(){},isTypingActive:()=>typing,message:text=>messages.push(text),
  showDeck(deck){shown.push(deck);state.source=deck;state.selectedIndex=null;},
  native:async action=>{
   if(action==='pptWorkspaceStatus')return status;
   if(action==='confirmWordSessionSwitch')return {discard:true};
   if(action==='pptDocumentOpen')return new Promise((resolve,reject)=>requests.push(fields=>fields instanceof Error?reject(fields):resolve({
    identity,snapshotRevision:requests.length,objects:[],slideCount:metadata.slideCount,...fields,
   })));
   throw Error(action);
  }
 };
 const ppt=context.window.pptWorkspace=context.window.createPowerPointWorkspace(api);
 const word=context.window.createWordDocumentWorkspace(api);
 await ppt.refreshList();
 return {ppt,word,context,state,identity,metadata,status,requests,shown,messages,
  setTyping(flag){typing=flag;},advance(ms=11000){now+=ms;}};
}

test('Late deck captures cannot replace a ticket, a new source, an edited draft or a cleared workspace',async()=>{
 for(const reason of ['word','powerpoint','ticket-only','source-only','selection','draft','confirmed-then-edited','clear','standalone']){
  const {ppt,word,state,identity,requests,shown,context}=await delayedDeck();
  if(reason==='confirmed-then-edited')state.draftChanged=true;
  const opening=ppt.openPresentation(identity);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests.length,1);
  if(reason==='word'){
   state.source={hasDocumentContext:true,documentIdentity:'word:A',objects:[]};state.wordTicket=hostA;state.selectedIndex=4;
   word.accepted(state.source);
  }
  if(reason==='powerpoint'){
   state.source={host:'powerpoint',documentIdentity:identity};state.wordTicket=hostB;state.selectedIndex=0;
   ppt.attachLiveSession(state.source);
  }
  if(reason==='ticket-only')state.wordTicket=hostB;
  if(reason==='source-only')state.source={fileCopyGeneration:1};
  if(reason==='selection')state.selectedIndex=5;
  if(reason==='draft')state.draftChanged=true;
  if(reason==='confirmed-then-edited')state.draftRevision++;
  if(reason==='clear')ppt.clearActiveDeck();
  if(reason==='standalone'){
   const app=await readFile(new URL('../desktop/app.js',import.meta.url),'utf8');
   Object.assign(context,{wordTicket:null,syncLatexSource(){},retireStandaloneDraft(){},loadObjectLayout(){},renderModes(){},renderObjects(){},changed(){},mf:{value:'x'},$:()=>({})});
   vm.runInContext(app.split('\n').find(l=>l.startsWith('function resetNewFormula('))+'\nresetNewFormula();',context);
  }
  const before={...state};
  requests[0]();
  assert.equal(await opening,false,reason);
  assert.deepEqual(state,before);assert.equal(shown.length,0);assert.equal(ppt.pending,false);
 }
});

test('An invalidated request cannot release a newer capture, including a delayed disk fallback',async()=>{
 const {ppt,identity,requests,shown,messages}=await delayedDeck();
 const old=ppt.openPresentation(identity);
 ppt.clearActiveDeck();
 const fresh=ppt.openPresentation(identity);
 requests[0]();assert.equal(await old,false);
 assert.equal(ppt.pending,true);assert.equal(shown.length,0);
 requests[1]({snapshotSource:'disk-fallback'});
 assert.equal(await fresh,true);
 assert.equal(shown[0].captureFallback,true);assert.match(messages.at(-1),/当前显示上次保存版本/);
});

test('Slide count and host changes refresh at idle once per change even if the saved version has fewer slides',async()=>{
 const {ppt,state,identity,requests,metadata,status,shown,setTyping,advance,context,messages}=await delayedDeck();
 context.window.workbenchEnglish=true;
 const open=ppt.openPresentation(identity);requests[0]({slideCount:1,snapshotSource:'disk-fallback'});
 assert.equal(await open,true);assert.match(messages.at(-1),/last saved version/);
 for(let i=0;i<3;i++)await ppt.refreshList();
 assert.equal(requests.length,1);
 setTyping(true);metadata.slideCount++;await ppt.refreshList();
 assert.equal(shown[0].stale,true);
 setTyping(false);state.draftChanged=true;await ppt.refreshList();
 state.draftChanged=false;state.wordTicket=hostA;await ppt.refreshList();
 assert.equal(requests.length,1);
 state.wordTicket=null;await ppt.refreshList();await ppt.refreshList();
 assert.equal(requests.length,2);
 requests[1]();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(shown.length,2);assert.equal(shown[1].stale,false);
 status.connected=false;await ppt.refreshList();status.connected=true;await ppt.refreshList();
 assert.equal(requests.length,2,'cooldown coalesces repeated host changes');
 advance();await ppt.refreshList();assert.equal(requests.length,3);
 requests[2]();await new Promise(resolve=>setImmediate(resolve));
 advance();await ppt.refreshList();assert.equal(requests.length,3);
 status.hostGeneration++;await ppt.refreshList();assert.equal(requests.length,4);
 requests[3]();await new Promise(resolve=>setImmediate(resolve));assert.equal(shown.length,4);
});

test('A superseded native capture or disk inspection cannot write over a newer cached deck',async()=>{
 for(const fallback of [false,true]){
  const identity='ppt:/tmp/same.pptx';let release;
  const oldOle=Buffer.from('old');
  const ws=createPptWorkspace({
   readLocalFile:async()=>Buffer.from('old'),
   inspect:async bytes=>bytes.toString()==='old'?new Promise(resolve=>{release=()=>resolve({slideCount:1,objects:[{oleBytes:oldOle}]});}):{slideCount:2,objects:[]}
  });
  ws.update({hostId:hostA,active:null,presentations:[{identity,name:'same.pptx',slideCount:2}]});
  const open=ws.openDocument({identity}),first=await ws.poll({hostId:hostA,waitMs:0});
  const inspection=ws.result({hostId:hostA,requestId:first.requestId,ok:!fallback,pptxBase64:Buffer.from('old').toString('base64')});
  const rejected=assert.rejects(open);
  await new Promise(resolve=>setImmediate(resolve));
  const fresh=ws.openDocument({identity}),second=await ws.poll({hostId:hostA,waitMs:0});
  await ws.result({hostId:hostA,requestId:second.requestId,ok:true,pptxBase64:Buffer.from('new').toString('base64')});
  const result=await fresh;
  release();await inspection;await rejected;
  assert.ok(oldOle.every(byte=>byte===0));
  const proof=await ws.thumbnails({identity,snapshotRevision:result.snapshotRevision,indices:[0]});
  assert.equal(proof.stale,undefined);assert.equal(proof.unavailable,undefined);
 }
});

for(const fallback of [false,true]){
 test(`Closing and reopening the same path retires a delayed ${fallback?'disk':'live'} snapshot without a newer command`,async()=>{
  const identity='ppt:/tmp/report.pptx',other={identity:'ppt:/tmp/other.pptx',name:'other.pptx'};
  const metadata={identity,name:'report.pptx',slideCount:2};
  const inspection=Promise.withResolvers(),started=Promise.withResolvers(),oleBytes=Buffer.from('OLD');
  let diskReads=0;
  const ws=createPptWorkspace({
   readLocalFile:async()=>{diskReads++;return Buffer.from('old');},
   inspect:async()=>{started.resolve();return inspection.promise;}
  });
  const publish=presentations=>ws.update({hostId:hostA,active:null,presentations});
  const initial=publish([metadata,other]);
  const open=ws.openDocument({identity});
  const rejected=assert.rejects(open);
  const command=await ws.poll({hostId:hostA,waitMs:0});
  const receiving=ws.result({hostId:hostA,requestId:command.requestId,ok:!fallback,pptxBase64:'b2xk'});
  await started.promise;
  publish([other]);
  const reopened=publish([metadata,other]);
  inspection.resolve({slideCount:2,objects:[{index:0,latex:'OLD',oleBytes}]});
  await receiving;await rejected;
  assert.equal(ws.cacheSize(),0);
  assert.ok(oleBytes.every(byte=>byte===0));
  assert.equal(diskReads,Number(fallback));
  assert.equal(reopened.hostGeneration,initial.hostGeneration);
  assert.ok(reopened.presentations[0].openGeneration>initial.presentations[0].openGeneration);
  assert.equal(reopened.presentations[1].openGeneration,initial.presentations[1].openGeneration);
  await assert.rejects(ws.openDocument({identity,openGeneration:initial.presentations[0].openGeneration}),{statusCode:409});
 });

 test(`A delayed ${fallback?'disk':'live'} reply cannot display OLD after a same-path reopen`,async()=>{
  const {ppt,identity,metadata,status,requests,shown}=await delayedDeck();
  metadata.openGeneration=1;
  await ppt.refreshList();
  const opening=ppt.openPresentation(identity);
  status.presentations=[];await ppt.refreshList();
  metadata.openGeneration=2;status.presentations=[metadata];await ppt.refreshList();
  requests[0]({hostGeneration:1,openGeneration:1,captureFallback:fallback,objects:[{latex:'OLD'}]});
  assert.equal(await opening,false);
  assert.equal(shown.length,0);assert.equal(ppt.cachedDeck,null);
  const newOpen=ppt.openPresentation(identity);
  requests[1]({hostGeneration:1,openGeneration:2,objects:[{latex:'NEW'}]});
  assert.equal(await newOpen,true);assert.equal(ppt.cachedDeck.objects[0].latex,'NEW');
 });
}

test('A generation change between desktop polls is detected before presenting an already parsed snapshot',async()=>{
 const {ppt,identity,metadata,requests,shown}=await delayedDeck();
 metadata.openGeneration=7;await ppt.refreshList();
 const opening=ppt.openPresentation(identity);
 metadata.openGeneration=8; // The UI did not poll while the presentation was closed.
 requests[0]({openGeneration:7,objects:[{latex:'OLD'}]});
 assert.equal(await opening,false);assert.equal(shown.length,0);
 const current=ppt.openPresentation(identity);
 requests[1]({openGeneration:8,objects:[]});assert.equal(await current,true);
 assert.equal(ppt.cachedDeck.openGeneration,8);
});

test('a stale PowerPoint row cannot activate a reopened presentation between desktop polls',async t=>{
 const context=vm.createContext({window:{}});
 vm.runInContext(await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8'),context);
 const ws=createPptWorkspace(),identity='ppt:/tmp/report.pptx',metadata={identity,name:'report.pptx',slideCount:1};
 const publish=presentations=>ws.update({hostId:hostA,active:null,presentations});
 const pptxBase64=(await makePptx('x')).toString('base64');
 const requests=[],commands=[],rejected=[],messages=[];
 // Use the desktop RPC JSON boundary, with an isolated service and a host
 // which returns identical shape IDs and native bytes on both openings.
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const action=new URL(url).pathname.slice('/api/'.length),body=JSON.parse(options.body);
  if(action==='ppt-equation-activate')requests.push(body);
  try{
   const answer=ws.handle(action,body);
   if(action==='ppt-document-open'||action==='ppt-equation-activate'){
    const cmd=await ws.poll({hostId:hostA,waitMs:0});
    if(cmd.state==='command'){
     commands.push(cmd);
     await ws.result({hostId:hostA,requestId:cmd.requestId,ok:true,pptxBase64});
    }
   }
   const data=await answer;
   return {ok:true,json:async()=>data};
  }catch(error){
   rejected.push(error.statusCode);
   return {ok:false,status:error.statusCode,json:async()=>({error:error.message})};
  }
 });
 const state={source:null,wordTicket:null,draftChanged:false,busy:false};
 const ppt=context.window.createPowerPointWorkspace({
  state:()=>state,changed(){},now:Date.now,message:text=>messages.push(text),
  showDeck(deck){state.source=deck;},retireDeck(deck){if(state.source===deck)state.source=null;},
  native:(action,payload)=>desktopRequest({action,payload}),
 });
 const initial=publish([metadata]);
 assert.equal(await ppt.openPresentation(identity),true);
 const old=ppt.cachedDeck;
 assert.equal(old.openGeneration,1);
 publish([]);
 const latest=publish([metadata]);
 assert.equal(latest.hostGeneration,initial.hostGeneration);
 assert.equal(latest.presentations[0].openGeneration,2);
 assert.equal(ppt.presentations[0].openGeneration,1);
 const accepted=await ppt.activateRow(0);
 assert.equal(requests[0].openGeneration,1);
 assert.equal(accepted,false);
 assert.deepEqual(rejected,[409]);
 assert.equal(commands.some(cmd=>cmd.kind==='activate-equation'),false);
 assert.equal(old.stale,true);assert.match(messages.at(-1),/刷新/);
 assert.equal(ppt.cachedDeck.openGeneration,2);
 assert.notEqual(state.source,old);
 assert.equal(ppt.switching,false);
 for(const openGeneration of [undefined,null,'2',1]){
  await assert.rejects(ws.activateEquation({...requests[0],openGeneration}),{statusCode:409});
 }
 assert.deepEqual(await ws.poll({hostId:hostA,waitMs:0}),{state:'empty'});
 for(const openGeneration of [1,2]){
  assert.equal(await ppt.activateRow(0),true);
  assert.equal(requests.at(-1).openGeneration,2);
  const cmd=commands.at(-1);
  assert.equal(cmd.kind,'activate-equation');
  const session={host:'powerpoint',documentIdentity:identity,openGeneration,requestId:cmd.requestId,
   slideId:cmd.slideId,shapeId:cmd.shapeId,activationMatch:'verified',objects:[{nativeSha256:cmd.nativeSha256}]};
  ppt.attachLiveSession(session);
  assert.equal(session.pptDeckIndex,openGeneration===2?0:undefined);
  assert.equal(session.pptDeckSource,openGeneration===2?ppt.cachedDeck:undefined);
 }
});

test('Closing a queued presentation cancels its command immediately and cannot trigger a disk read',async()=>{
 const identity='ppt:/tmp/report.pptx',metadata={identity,name:'report.pptx'};
 let reads=0;
 const ws=createPptWorkspace({readLocalFile:async()=>{reads++;return Buffer.from('old');}});
 const publish=presentations=>ws.update({hostId:hostA,active:null,presentations});
 const initial=publish([metadata]);
 const rejected=assert.rejects(ws.openDocument({identity}),{statusCode:409});
 publish([]);publish([metadata]);
 assert.deepEqual(await ws.poll({hostId:hostA,waitMs:0}),{state:'empty'});
 await rejected;
 assert.equal(reads,0);
 assert.equal(ws.status().hostGeneration,initial.hostGeneration);
});

test('PowerPoint keeps stale rows, retries after 10/20/40s, stops, and resets on manual refresh, count change or reconnect',async()=>{
 for(const reset of ['manual','slides','reconnect']){
  const {ppt,identity,metadata,status,requests,shown,messages,advance}=await delayedDeck();
  const first=ppt.openPresentation(identity);requests[0]({objects:[{index:0,latex:'keep'}]});await first;
  const original=ppt.cachedDeck;
  const fail=async()=>{
   requests.at(-1)(new Error('no capture'));
   await new Promise(resolve=>setImmediate(resolve));
  };
  metadata.slideCount++;await ppt.refreshList();
  assert.equal(requests.length,2);await fail();
  for(const delay of [10000,20000,40000]){
   const count=requests.length;
   advance(delay-1);await ppt.refreshList();assert.equal(requests.length,count);
   advance(1);await ppt.refreshList();assert.equal(requests.length,count+1);
   await fail();
  }
  for(let n=0;n<8;n++){advance(120000);await ppt.refreshList();}
  assert.equal(requests.length,5);assert.equal(shown.length,1);
  assert.equal(ppt.cachedDeck,original);assert.equal(original.objects[0].latex,'keep');
  assert.equal(original.stale,true);assert.equal(original.refreshFailed,true);
  assert.match(messages.at(-1),/手动刷新/);
  if(reset==='manual')void ppt.refreshCurrentPresentation();
  if(reset==='slides'){metadata.slideCount++;await ppt.refreshList();}
  if(reset==='reconnect'){status.connected=false;await ppt.refreshList();status.connected=true;await ppt.refreshList();}
  assert.equal(requests.length,6,reset);
  assert.equal(original.refreshFailed,false);
  await fail();advance(10000);await ppt.refreshList();
  assert.equal(requests.length,7,reset);
  requests.at(-1)();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(shown.length,2);assert.equal(ppt.cachedDeck.stale,false);
  assert.equal(ppt.cachedDeck.refreshFailed,false);
 }
});

test('PowerPoint never recovers a directory from a name alone, including insertions and degraded activations',async()=>{
 for(const duplicate of [false,true]){
  const {ppt,identity,metadata,status,requests,shown}=await delayedDeck();
  const other='ppt:/other/report.pptx';
  if(duplicate){status.presentations.push({...metadata,identity:other});await ppt.refreshList();}
  const opening=ppt.openPresentation(identity);requests[0]();await opening;
  for(const fields of [{},{insertion:true},{activationMatch:'fuzzy'},{documentIdentity:other},{documentIdentity:''}]){
   const session={host:'powerpoint',documentName:metadata.name,...fields};
   ppt.attachLiveSession(session);
   assert.ok(!session.pptRefreshAfterSave);
   assert.equal(ppt.activeDeckIdentity,null);
   assert.equal(ppt.visibleDeck(session),null);
   assert.equal(ppt.rememberAfterSave(session,'B'),null);
   assert.equal(await ppt.refreshAfterSave(session),false);
   assert.equal(shown.length,1);assert.equal(requests.length,1);
  }
  const exact={host:'powerpoint',documentName:metadata.name,documentIdentity:identity};
  ppt.attachLiveSession(exact);
  assert.equal(exact.pptRefreshAfterSave,true);
  const refresh=ppt.refreshAfterSave(exact);requests[1]();assert.equal(await refresh,true);
  assert.equal(await ppt.refreshAfterSave(exact),false,'a different snapshot no longer belongs to the saved session');
 }
});

test('Reopening a PowerPoint deck between activation reply and ticket delivery retires the stale generation-1 catalog',async()=>{
 const context=vm.createContext({window:{}});
 vm.runInContext(await readFile(new URL('../desktop/word-document-workspace.js',import.meta.url),'utf8'),context);
 const identity='ppt:/tmp/reopen-race.pptx';
 const reqId='a'.repeat(64),sha='b'.repeat(64);
 let currentGen=1;
 let deck=null;
 const state={source:null,wordTicket:null,selectedIndex:null,draftChanged:false,draftRevision:1,busy:false};
 const ppt=context.window.createPowerPointWorkspace({
  state:()=>state,now:()=>1000,changed(){},message(){},
  showDeck(d){deck=d;state.source=d;},
  retireDeck(d){if(state.source===d)state.source=null;},
  async native(action){
   if(action==='pptWorkspaceStatus')return {connected:true,hostGeneration:1,presentations:[{identity,name:'reopen-race.pptx',slideCount:2,openGeneration:currentGen}]};
   if(action==='pptDocumentOpen')return {
    ok:true,identity,name:'reopen-race.pptx',snapshotRevision:currentGen,openGeneration:currentGen,slideCount:2,
    objects:[{index:0,slideId:256,slideIndex:1,shapeId:1,shapeName:'Eq 0',nativeSha256:sha,latex:'x',readOnly:false}],
   };
   if(action==='pptEquationActivate')return {ok:true,requestId:reqId,openGeneration:currentGen};
   throw Error(action);
  },
 });
 await ppt.refreshList();
 assert.equal(await ppt.openPresentation(identity),true);
 assert.equal(ppt.cachedDeck.openGeneration,1);
 assert.equal(await ppt.activateRow(0),true);
 // Host closes and reopens the same path before the delayed edit ticket arrives.
 currentGen=2;
 const delayedSession={
  host:'powerpoint',documentIdentity:identity,documentName:'reopen-race.pptx',
  activationMatch:'verified',requestId:reqId,slideId:256,shapeId:1,activeIndex:0,
  objects:[{index:0,nativeSha256:sha,latex:'x'}],
 };
 await ppt.prepareLiveSession(delayedSession);
 ppt.attachLiveSession(delayedSession);
 assert.equal(ppt.cachedDeck,null,'stale generation-1 catalog must be retired');
 assert.equal(delayedSession.pptDeckIdentity,undefined,'must not bind delayed ticket to generation-1 catalog');
 assert.equal(ppt.visibleDeck(delayedSession),null,'must not display generation-1 catalog rows');
});

test('PPT thumbnail batches retire cached siblings on reload even when rendering throws',async()=>{
 const identity='ppt:/decks/font-generation.pptx';
 let behavior='ok';
 const ws=createPptWorkspace({
  inspect:async()=>({objects:[0,1].map(index=>({index,slideIndex:1,nativeSha256:String(index).repeat(64),
    oleBytes:Buffer.from([index]),readOnly:true,formulaIssue:{code:'native-extension'}}))}),
  render:async(ole,options)=>{
   assert.equal(options.allowUnknownExtensions,true);
   if(behavior==='unsupported')throw Object.assign(Error('unsupported'),{code:'native-record'});
   if(behavior==='stale'){ws.clearThumbnails();throw Error('retired helper');}
   return {png:Buffer.from('89504e470d0a1a0a','hex')};
  },
 });
 ws.update({hostId:hostA,active:{identity,name:'font-generation.pptx'},presentations:[{identity,name:'font-generation.pptx',slideCount:1}]});
 const poll=ws.poll({hostId:hostA,waitMs:5000}),opening=ws.openDocument({identity});
 await ws.result({hostId:hostA,requestId:(await poll).requestId,ok:true,pptxBase64:(await makePptx('x')).toString('base64')});
 const {snapshotRevision}=await opening;
 const read=indices=>ws.thumbnails({identity,snapshotRevision,indices});
 assert.ok((await read([0])).images[0].image);
 behavior='unsupported';
 assert.deepEqual((await read([1])).images,[{index:1,image:null,retryable:false}]);
 behavior='stale';
 assert.deepEqual(await read([0,1]),{ok:true,stale:true,images:[]});
});
