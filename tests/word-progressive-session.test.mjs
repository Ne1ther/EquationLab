import test from 'node:test';
import assert from 'node:assert/strict';
import {access,readFile} from 'node:fs/promises';
import {deflateRawSync} from 'node:zlib';
import JSZip from 'jszip';
import {nativeSessionOperation as op} from '../src/word-native-session.mjs';
import {createDocx,flatOpc,inspectDocx,hash} from '../src/document.mjs';
import {inspectOle,makeOle} from '../src/native.mjs';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {MAX_COMPRESSED_CATALOGUE_PAGE_BYTES} from '../src/word-catalogue-limits.mjs';

const bytes=await readFile(new URL('../docs/examples/equation-lab-30-formulas.docx',import.meta.url));
const full=await flatOpc(bytes),doc=await inspectDocx(bytes),index=25,native=inspectOle(doc.objects[index].ole).native.toString('base64');
const fragment=await flatOpc(await createDocx([{ole:doc.objects[index].ole}]));
let seq=99100000n;
const context=(partial=true)=>({ooxml:partial?fragment:full,index,count:30,name:'Live thesis.docx',identity:'live:42',snapshot:partial?100:101,...partial?{scope:'selection'}:{}});
async function open(){return op('native-open',{session:String(seq++),native,document:context()});}
async function close(ticket){await op('native-cancel',{ticket}).catch(()=>{});await op('native-poll',{ticket}).catch(()=>{});}
async function local(fn,dispatch=op){
 const old=globalThis.fetch;
 globalThis.fetch=async(url,options)=>{
  try{
   const result=await dispatch(new URL(url).pathname.slice('/api/'.length),JSON.parse(options.body));
   return {ok:true,json:async()=>result};
  }catch(error){return {ok:false,status:error.statusCode??400,json:async()=>({error:error.message})};}
 };
 try{return await fn();}finally{globalThis.fetch=old;}
}

test('A partial owner write retains its display binding through concurrent full-document enrichment',async()=>{
 const owner=doc.objects[index];
 for(const enriched of [false,true]){
  const session=String(seq++);
  const {ticket}=await op('native-open',{session,native,acknowledgement:true,document:{...context(),numberingRevision:3}});
  try{
   const staged=await op('native-read',{ticket});
   if(enriched)await op('native-enrich',{ticket,session,initialSnapshot:100,document:{...context(false),numberingRevision:3}});
   await local(()=>desktopRequest({action:'wordSessionSave',payload:{ticket,input:staged.path,mode:'rebuild',latex:'y^8'}}));
   const status=()=>local(()=>desktopRequest({action:'wordSessionStatus',payload:{ticket}}));
   assert.deepEqual(await status(),{state:'queued'});
   const final=await op('native-poll',{ticket});
   assert.equal(final.target,undefined,'a partial binding conveys no save destination');
   assert.deepEqual(await status(),{state:'delivered'});
   await op('native-ack',{ticket,session,ok:true});
   const {thumbnail,...committed}=await status(),updatedHash=hash(Buffer.from(final.native,'base64'));
   assert.deepEqual(committed,{state:'committed',change:{
    documentIdentity:'live:42',documentSnapshot:enriched?101:100,index,previousNativeSha256:owner.nativeSha256,
    nativeSha256:updatedHash,numberingChanged:false,...enriched?{selectionSnapshot:100}:{displayOnly:true}
   }});
   assert.equal(thumbnail.nativeSha256,updatedHash);
   assert.match(thumbnail.image,/^data:image\/png;base64,iVBORw0KGgo/);
  }finally{await close(ticket);}
 }
});

async function inlineOwner(t,{anchored=false,compactInline=false}={}){
 const ole=makeOle('\\frac{a}{b}'),native=inspectOle(ole).native.toString('base64');
 const session=String(seq++),owner={ole,layout:{mode:'inline'}};
 const document={identity:'word-process-a:inline',index:0,count:2,name:'inline.docx'};
 async function capture(rows,position=-12){
  const zip=await JSZip.loadAsync(await createDocx(rows,{fragment:true}));
  const xml=(await zip.file('word/document.xml').async('string'))
   .replace(/<w:position w:val="[^"]*"\/>/,'<w:position w:val="'+(position*2)+'"/>')
   .replace(/width:[\d.]+pt;height:[\d.]+pt/,'width:30pt;height:30pt');
  zip.file('word/document.xml',xml);
  return flatOpc(await zip.generateAsync({type:'nodebuffer'}));
 }
 const anchor={identity:document.identity,index:document.index,snapshot:80};
 const {ticket}=await op('native-open',{session,native,acknowledgement:true,
  ...anchored?{ownerAnchor:anchor}:{document:{...document,snapshot:80,scope:'selection',ooxml:await capture([owner])}}});
 t.after(()=>close(ticket));
 const source=await op('native-read',{ticket});
 const upgrade=async position=>op(anchored?'native-rebind':'native-enrich',{ticket,session,...anchored?{anchor}:{initialSnapshot:80},
  document:{...document,snapshot:81,ooxml:await capture([owner,{latex:'y'}],position)}});
 const save=()=>desktopRequest({action:'wordSessionSave',payload:{ticket,input:source.path,mode:'rebuild',latex:'x',compactInline}});
 return {ticket,session,save,upgrade};
}

for(const [scope,compactInline,width,height] of [['selection',false,353,741],['none',false,353,741],['none',true,273,450]]){
 test('upgrade between native-read and native-complete delivers one full-layout PDF and matching receipt ('+scope+', compactInline='+compactInline+')',async t=>{
  const anchored=scope==='none',snapshot=anchored?undefined:80;
  const {ticket,session,save,upgrade}=await inlineOwner(t,{anchored,compactInline}),attempts=[];
  let reads=0;
  await local(save,async(operation,body)=>{
   if(operation==='native-complete')attempts.push(body);
   const result=await op(operation,body);
   if(operation==='native-read'){
    if(++reads===1){
     assert.equal(result.document?.scope??'none',scope);
     assert.equal(result.document?.snapshot,snapshot);
     await upgrade();
    }else{
     assert.equal(result.document.snapshot,81);
     assert.deepEqual(await op('native-poll',{ticket}),{state:'editing'});
     await assert.rejects(op('native-status',{ticket}),/Unknown or expired native receipt/);
    }
   }
   return result;
  });
  assert.deepEqual(await op('native-status',{ticket}),{state:'queued'});
  const delivery=await op('native-poll',{ticket});
  assert.deepEqual([delivery.width,delivery.height],[width,height]);
  const box=/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(Buffer.from(delivery.pdf,'base64').toString('latin1'));
  assert.deepEqual(box?.slice(1).map(Number),compactInline?[7.75,12.75]:[10,21]);
  assert.equal(reads,2);
  assert.deepEqual(attempts.map(b=>[b.renderedDocumentScope,b.renderedDocumentSnapshot,b.width,b.height]),
   [[scope,snapshot,353,494],['full',81,width,height]]);
  assert.equal(attempts[0].native,attempts[1].native);
  assert.equal(delivery.pdf,attempts[1].pdf);
  await assert.rejects(op('native-poll',{ticket}),/Unknown or expired/);
  await op('native-ack',{ticket,session,ok:true});
  const {state,change}=await op('native-status',{ticket});
  assert.equal(state,'committed');
  assert.equal(change.documentSnapshot,81);
  assert.equal(change.selectionSnapshot,snapshot);
  assert.equal(change.displayOnly,undefined);
  assert.equal(change.nativeSha256,hash(Buffer.from(delivery.native,'base64')));
 });
}

for(const scope of ['selection','none']){
 test('the retry reads the full baseline and a second rejection cannot trigger a third submission ('+scope+')',async t=>{
  const {ticket,save,upgrade}=await inlineOwner(t,{anchored:scope==='none'}),calls=[];
  await assert.rejects(local(save,async(operation,body)=>{
   calls.push(operation);
   if(operation==='native-complete'){
    if(body.renderedDocumentScope===scope)await upgrade(-8);
    else{
     assert.equal(body.height,670,'the full paragraph retains -8 pt');
     throw Object.assign(Error('SNAPSHOT_UPGRADED'),{statusCode:409});
    }
   }
   return op(operation,body);
  }),{submissionState:'rejected',code:'SNAPSHOT_UPGRADED'});
  assert.deepEqual(calls,['native-read','native-complete','native-read','native-complete']);
  assert.deepEqual(await op('native-poll',{ticket}),{state:'editing'});
  await assert.rejects(op('native-status',{ticket}),/Unknown or expired native receipt/);
 });
}

for(const scenario of ['selection','none','rebind']){
 test('a lost native-complete reply never triggers a retry, even with a matching error code ('+scenario+')',async t=>{
  const {ticket,session,save,upgrade}=await inlineOwner(t,{anchored:scenario!=='selection'}),calls=[];
  const rebind=scenario==='rebind';
  t.mock.method(globalThis,'fetch',async(url,options)=>{
   const operation=new URL(url).pathname.slice('/api/'.length);
   calls.push(operation);
   if(rebind&&calls.length===2)await upgrade();
   let result;
   try{result=await op(operation,JSON.parse(options.body));}
   catch(error){return {ok:false,status:error.statusCode,json:async()=>({error:error.message})};}
   if(operation==='native-complete')throw Object.assign(Error('SNAPSHOT_UPGRADED'),{code:'SNAPSHOT_UPGRADED'});
   return {ok:true,json:async()=>result};
  });
  await assert.rejects(save(),{submissionState:'unknown'});
  const attempt=['native-read','native-complete'];
  assert.deepEqual(calls,rebind?[...attempt,...attempt]:attempt);
  assert.deepEqual(await op('native-status',{ticket}),{state:'queued'});
  assert.equal((await op('native-poll',{ticket})).height,rebind?741:494);
  await op('native-ack',{ticket,session,ok:true});
 });
}

test('an anchored owner without rebind explicitly saves with no document layout',async t=>{
 const {ticket,session,save}=await inlineOwner(t,{anchored:true}),attempts=[];
 await local(save,(operation,body)=>{
  if(operation==='native-complete')attempts.push(body);
  return op(operation,body);
 });
 assert.deepEqual(attempts.map(b=>[b.renderedDocumentScope,b.renderedDocumentSnapshot]),[['none',undefined]]);
 const delivery=await op('native-poll',{ticket});
 assert.deepEqual([delivery.width,delivery.height],[353,494]);
 await op('native-ack',{ticket,session,ok:true});
 assert.deepEqual(await op('native-status',{ticket}),{state:'committed'});
});

test('a rebind retry refuses a changed owner or incomplete document before resubmitting',async t=>{
 for(const change of [read=>read.session='0',read=>read.path+='x',read=>read.native=native,
  read=>read.document.path='',read=>read.document.scope='selection',read=>read.document.index=1]){
  const {ticket,save,upgrade}=await inlineOwner(t,{anchored:true}),calls=[];
  await assert.rejects(local(save,async(operation,body)=>{
   calls.push(operation);
   if(calls.length===2)await upgrade();
   const result=await op(operation,body);
   if(calls.length===3)change(result);
   return result;
  }),/保存目标已变化/);
  assert.deepEqual(calls,['native-read','native-complete','native-read']);
  assert.deepEqual(await op('native-poll',{ticket}),{state:'editing'});
  await assert.rejects(op('native-status',{ticket}),/Unknown or expired native receipt/);
 }
});

test('native-complete rejects stale render bindings before removing the stage or creating any receipt',async()=>{
 const session=String(seq++),{ticket}=await op('native-open',{session,native,acknowledgement:true,document:context()});
 try{
  const staged=await op('native-read',{ticket});
  const complete={ticket,session,native,pdf:Buffer.from('%PDF-1.7\n').toString('base64'),width:353,height:494,
   renderedDocumentScope:'selection',renderedDocumentSnapshot:100};
  await assert.rejects(op('native-complete',{...complete,renderedDocumentSnapshot:99}),/rendered document/i);
  await op('native-enrich',{ticket,session,initialSnapshot:100,document:context(false)});
  const full=await op('native-read',{ticket});
  await assert.rejects(op('native-complete',complete),{code:'SNAPSHOT_UPGRADED',statusCode:409});
  await assert.rejects(op('native-complete',{...complete,renderedDocumentScope:'full'}),/rendered document/i);
  assert.deepEqual(await op('native-poll',{ticket}),{state:'editing'});
  await assert.rejects(op('native-status',{ticket}),/Unknown or expired native receipt/);
  assert.deepEqual(await op('native-read',{ticket}),full);
  await access(staged.path);
  await access(full.document.path);
 }finally{await close(ticket);}
});

test('The exact current owner is editable before the full list; enrichment retains its ticket and all native bytes',async()=>{
 const opened=await open(),ticket=opened.ticket;
 try{
  const read=await op('native-read',{ticket});assert.equal(read.document.index,0);assert.equal(read.document.position,index);assert.equal(read.document.count,30);
  const current=await local(()=>desktopRequest({action:'wordSessionRead',payload:{ticket}}));
  assert.match(read.catalogProof,/^\d{13}\.[0-9a-f]{64}$/);
  assert.equal(current.catalogProof,read.catalogProof);
  assert.equal(current.documentLoading,true);assert.equal(current.activeIndex,0);assert.equal(current.documentPosition,index);assert.equal(current.objects.length,1);assert.equal(current.objects[0].nativeSha256,doc.objects[index].nativeSha256);
  await assert.rejects(op('native-navigate',{ticket,index:1}),/navigation/);
  assert.deepEqual(await op('native-enrich-request',{ticket}),{state:'pending'});
  assert.equal((await op('native-poll',{ticket})).loadDocument,true);
  await op('native-enrich',{ticket,session:read.session,initialSnapshot:100,document:context(false)});
  const loaded=await local(()=>desktopRequest({action:'wordSessionDocument',payload:{ticket}}));
  assert.equal(loaded.document.catalogProof,undefined);
  assert.equal(loaded.state,'available');assert.equal(loaded.document.activeIndex,index);assert.equal(loaded.document.wordTicket,ticket);
  assert.deepEqual(loaded.document.objects.map(o=>o.nativeSha256),doc.objects.map(o=>o.nativeSha256));
  await assert.rejects(local(()=>desktopRequest({action:'wordSessionThumbnails',payload:{ticket,indices:[0],documentIdentity:'live:42',documentSnapshot:100}})),/snapshot is no longer current/);
  // The old preview file is immutable while the editor switches source paths.
  assert.equal((await inspectDocx(await readFile(read.document.path))).objects.length,1);
  assert.equal((await op('native-poll',{ticket})).loadDocument,undefined);
 }finally{await close(ticket);}
});
test('Bound catalogue pages publish early searchable text while numbering and non-owner writes still require the full snapshot',async()=>{
 const {ticket}=await open();
 try{
  const read=await op('native-read',{ticket}),session=read.session;
  assert.equal(read.cataloguePreviewAvailable,true);
  const numbered=({ole,index})=>({ole,layout:{mode:'numbered-right',equation:index+1,numberFormat:'(#E1)'}});
  const first=await flatOpc(await createDocx(doc.objects.slice(0,8).map(numbered),{numberingFamily:'equationlab'}));
  const second=await flatOpc(await createDocx(doc.objects.slice(8,16).map(numbered),{numberingFamily:'mathtype'}));
  const part={ticket,session,initialSnapshot:100,snapshot:101,ordinal:0,ooxml:first};
  await assert.rejects(op('native-catalogue-part',part),/no longer matches/);
  await op('native-enrich-request',{ticket,catalogueCount:0});
  assert.equal((await op('native-poll',{ticket})).cataloguePreview,true);
  await assert.rejects(op('native-catalogue-part',{...part,ordinal:1}),/out of order/);
  assert.deepEqual(await op('native-catalogue-part',part),{ok:true,more:true});
  assert.deepEqual(await op('native-catalogue-part',{...part,ordinal:1,ooxml:second}),{ok:true,more:true});
  const {state,catalogue}=await local(()=>desktopRequest({action:'wordSessionDocument',payload:{ticket,catalogueCount:0}}));
  assert.equal(state,'pending');
  assert.deepEqual(catalogue,{start:0,rows:doc.objects.slice(0,16).map(({latex,nativeSha256,index})=>({latex,nativeSha256,numberText:'('+(index+1)+')'}))});
  assert.deepEqual(await op('native-enrich-request',{ticket,catalogueCount:16}),{state:'pending'});
  await assert.rejects(op('native-navigate',{ticket,index:7}),/navigation/);
  assert.equal((await op('native-read',{ticket})).document.scope,'selection');
  await op('native-enrich',{ticket,session,initialSnapshot:100,document:context(false)});
  const final=await local(()=>desktopRequest({action:'wordSessionDocument',payload:{ticket,catalogueCount:8}}));
  assert.equal(final.state,'available');
  assert.equal(final.catalogue,undefined);
  assert.deepEqual(final.document.objects.map(o=>o.nativeSha256),doc.objects.map(o=>o.nativeSha256));
  await assert.rejects(op('native-catalogue-part',{...part,ordinal:1}),/no longer matches/);
 }finally{await close(ticket);}
});
test('A preview whose retained owner moved cannot become catalogue metadata or grant write access',async()=>{
 const {ticket}=await open();
 try{
  const {session}=await op('native-read',{ticket});
  const shifted=doc.objects.map(({ole})=>({ole}));
  [shifted[index],shifted[index-1]]=[shifted[index-1],shifted[index]];
  const body={ticket,session,initialSnapshot:100,snapshot:101,ordinal:0,ooxml:await flatOpc(await createDocx(shifted))};
  await op('native-enrich-request',{ticket,catalogueCount:0});
  await assert.rejects(op('native-catalogue-part',body),/does not match the captured equation/);
  assert.deepEqual(await op('native-enrich-request',{ticket,catalogueCount:0}),{state:'pending'});
  await op('native-enrich',{ticket,session,initialSnapshot:100,failed:true});
  assert.deepEqual(await op('native-enrich-request',{ticket,catalogueCount:0}),{state:'failed'});
  await assert.rejects(op('native-catalogue-part',body),/no longer matches/);
  assert.equal((await op('native-read',{ticket})).native,native);
 }finally{await close(ticket);}
});
test('A large Word page still returns early searchable formulas and preserves them during the full build',async()=>{
 const {ticket}=await open();
 try{
  const {session}=await op('native-read',{ticket});
  const numbered=({ole,index})=>({ole,layout:{mode:'numbered-right',equation:index+1,numberFormat:'(#E1)'}});
  const first=await flatOpc(await createDocx(doc.objects.slice(0,8).map(numbered),{numberingFamily:'mathtype'}));
  // Word's range export can include megabytes of auxiliary data even when it
  // contains only a handful of useful equations for the sidebar.
  const large=first.replace('</pkg:package>',`<pkg:part pkg:name="/word/auxiliary.xml" pkg:contentType="application/xml"><pkg:xmlData><aux>${'a'.repeat(1_600_000)}</aux></pkg:xmlData></pkg:part></pkg:package>`);
  const part={ticket,session,initialSnapshot:100,snapshot:101,ordinal:0,ooxml:large};
  await op('native-enrich-request',{ticket,catalogueCount:0});
  assert.equal((await op('native-poll',{ticket})).catalogueEncoding,'deflate-base64');
  await assert.rejects(op('native-catalogue-part',part),/Invalid Word catalogue part/);
  const compressed={...part,encoding:'deflate-base64',ooxml:deflateRawSync(large).toString('base64')};
  assert.deepEqual(await op('native-catalogue-part',compressed),{ok:true,more:true});
  const finalXml=full.replace('</pkg:package>','<!-- large catalogue regression --></pkg:package>');
  const pending=op('native-enrich',{ticket,session,initialSnapshot:100,
   document:{...context(false),encoding:'parts-deflate-base64',ooxml:deflateRawSync(JSON.stringify([finalXml])).toString('base64')}});
  try{
   const {state,catalogue}=await op('native-enrich-request',{ticket,catalogueCount:0});
   assert.equal(state,'pending');
   assert.equal(catalogue.start,0);
   assert.equal(catalogue.rows.length,8);
   assert.equal(catalogue.rows[6].numberText,'(7)');
   assert.equal(catalogue.rows[6].nativeSha256,doc.objects[6].nativeSha256);
  }finally{await pending;}
  assert.equal((await op('native-enrich-request',{ticket,catalogueCount:0})).state,'available');
 }finally{await close(ticket);}
});
test('An oversized expanded page keeps the already published prefix without allowing a positional gap',async()=>{
 const {ticket}=await open();
 try{
  const {session}=await op('native-read',{ticket});
  const first=await flatOpc(await createDocx([{ole:doc.objects[0].ole}]));
  const part={ticket,session,initialSnapshot:100,snapshot:101,ordinal:0,encoding:'deflate-base64',ooxml:deflateRawSync(first).toString('base64')};
  await op('native-enrich-request',{ticket,catalogueCount:0});
  await op('native-catalogue-part',part);
  const inflated=Buffer.alloc(MAX_COMPRESSED_CATALOGUE_PAGE_BYTES+1,65);
  await assert.rejects(op('native-catalogue-part',{...part,ordinal:1,ooxml:deflateRawSync(inflated).toString('base64')}),/oversized compressed/);
  const {catalogue}=await op('native-enrich-request',{ticket,catalogueCount:0});
  assert.equal(catalogue.rows.length,1);
  await assert.rejects(op('native-catalogue-part',{...part,ordinal:2}),/out of order/);
 }finally{await close(ticket);}
});
test('Wrong document/index/count/native and stale/terminal loads never grant full-document authority',async()=>{
 const opened=await open(),ticket=opened.ticket,read=await op('native-read',{ticket});
 try{
  for(const change of [{identity:'other:42'},{index:24},{snapshot:100},{count:29}])await assert.rejects(op('native-enrich',{ticket,session:read.session,initialSnapshot:100,document:{...context(false),...change}}));
  await assert.rejects(op('native-enrich',{ticket,session:'1',initialSnapshot:100,document:context(false)}));
  await assert.rejects(op('native-enrich',{ticket,session:read.session,initialSnapshot:99,document:context(false)}));
  assert.equal((await op('native-read',{ticket})).document.scope,'selection');
  await close(ticket);await assert.rejects(op('native-enrich',{ticket,session:read.session,initialSnapshot:100,document:context(false)}),/Unknown or expired/);
 }finally{await close(ticket);}
});
test('List failure leaves the current owner and native data available for a direct save',async()=>{
 const opened=await open(),ticket=opened.ticket;try{
  const read=await op('native-read',{ticket});await op('native-enrich-request',{ticket});
  await op('native-enrich',{ticket,session:read.session,initialSnapshot:100,failed:true});
  assert.deepEqual(await op('native-enrich-request',{ticket}),{state:'failed'});
  assert.equal((await op('native-read',{ticket})).native,native);
  assert.equal((await op('native-poll',{ticket})).state,'editing');
 }finally{await close(ticket);}
});
test('A partial capture must contain exactly the activated equation, not another formula or a full list',async()=>{
 await assert.rejects(op('native-open',{session:String(seq++),native,document:{...context(),ooxml:full}}),/equation count/);
 await assert.rejects(op('native-open',{session:String(seq++),native:inspectOle(doc.objects[0].ole).native.toString('base64'),document:context()}),/activated equation/);
});

test('An active segmented load cannot hold up a save or install a snapshot after the session ends',async()=>{
 const opened=await open(),ticket=opened.ticket;
 try{
  const partial=await op('native-read',{ticket});
  const document={...context(false),encoding:'parts-deflate-base64',ooxml:deflateRawSync(JSON.stringify([full])).toString('base64')};
  const loading=op('native-enrich',{ticket,session:partial.session,initialSnapshot:100,document});
  const rejected=assert.rejects(loading,/no longer current|expired/);
  const read=await op('native-read',{ticket});
  assert.equal(read.document.scope,'selection','an independent read can still access the validated current equation');
  await op('native-complete',{ticket,native,pdf:Buffer.from('%PDF-1.7\n').toString('base64'),width:12,height:14});
  const final=await op('native-poll',{ticket});
  assert.equal(final.state,'complete');assert.equal(final.native,native);
  await rejected;
  await assert.rejects(access(partial.path));
  await assert.rejects(op('native-read',{ticket}),/expired/);
 }finally{await close(ticket);}
});

test('An acknowledged numbering-only save uses the live owner before or after enrichment',async()=>{
 for(const enriched of [false,true]){
  const revision=7,session=String(seq++);
  const opened=await op('native-open',{session,native,acknowledgement:true,numberingSupport:true,numberingExistingSupport:true,document:{...context(),numberingRevision:revision}});
  const ticket=opened.ticket,object=doc.objects[index];
  try{
   const staged=await op('native-read',{ticket});
   assert.equal(staged.numberingExistingSupport,true);
   const partial=await local(()=>desktopRequest({action:'wordSessionRead',payload:{ticket}}));
   assert.equal(partial.wordNumberingExistingSupported,true);
   assert.equal(partial.documentLoading,true);
   assert.equal(partial.activeIndex,0);
   assert.equal(partial.documentPosition,index);
   if(enriched)await op('native-enrich',{ticket,session,initialSnapshot:100,document:{...context(false),numberingRevision:revision}});
   const target={index,expectedNativeSha256:object.nativeSha256,documentIdentity:partial.documentIdentity};
   const numbering={format:'(#C1-#E1)',side:'right',existingRevision:revision};
   const payload={ticket,input:partial.activePath,mode:'characters',replacements:{},target,numbering};
   const save=(patch={})=>local(()=>desktopRequest({action:'wordSessionSave',payload:{...payload,...patch}}));
   await assert.rejects(save({numbering:{...numbering,existingRevision:revision-1}}),/revision changed/);
   await assert.rejects(save({target:{...target,index:0}}),/target or revision changed/);
   await assert.rejects(save({target:{...target,documentIdentity:'other:42'}}),/不属于当前文档/);
   await assert.rejects(save({mode:'rebuild',latex:'w+7'}),/仅改编号时不能修改公式内容/);
   if(!enriched)await assert.rejects(save({numbering:{format:numbering.format,side:numbering.side}}),/尚未载入完整/);
   const complete={ticket,session,native,pdf:Buffer.from('%PDF-1.7\n').toString('base64'),width:12,height:14,target,numbering};
   await assert.rejects(op('native-complete',{...complete,target:{...target,expectedNativeSha256:'1'.repeat(64)}}),/equation does not match/);
   await assert.rejects(op('native-complete',{...complete,native:inspectOle(doc.objects[0].ole).native.toString('base64')}),/cannot change the native equation/);
   await assert.rejects(op('native-complete',{...complete,numbering:{...numbering,context:{chapter:1,section:1,expectedChapter:1,expectedSection:1}}}),/Invalid existing Word numbering revision/);
   assert.equal((await op('native-poll',{ticket})).state,'editing');
   assert.equal((await save()).acknowledgement,true);
   assert.deepEqual(await op('native-status',{ticket}),{state:'queued'});
   const delivered=await op('native-poll',{ticket});
   assert.deepEqual(delivered.target,target);
   assert.deepEqual(delivered.numbering,numbering);
   assert.equal(delivered.native,native);
   await assert.rejects(op('native-ack',{ticket,session,ok:false,numberingLocal:true}),/Invalid native numbering acknowledgement/);
   await op('native-ack',{ticket,session,ok:true,...enriched?{}:{numberingLocal:true}});
   // Repeated acknowledgements cannot upgrade or erase the first scope.
   await op('native-ack',{ticket,session,ok:true,...enriched?{numberingLocal:true}:{}});
   assert.deepEqual(await op('native-status',{ticket}),{state:'committed',change:{
    documentIdentity:target.documentIdentity,documentSnapshot:enriched?101:100,index,
    previousNativeSha256:object.nativeSha256,nativeSha256:object.nativeSha256,numberingChanged:true,
    ...enriched?{}:{numberingLocal:true}
   }});
   const receipt=await local(()=>desktopRequest({action:'wordSessionStatus',payload:{ticket}}));
   assert.equal(receipt.thumbnail?.nativeSha256,object.nativeSha256,'a cold number-only save prepares the unchanged owner thumbnail');
   assert.match(receipt.thumbnail?.image??'',/^data:image\/png;base64,iVBORw0KGgo/);
  }finally{await close(ticket);}
 }
});

test('Guarded numbering rejects older and non-acknowledging hosts and uncaptured revisions',async()=>{
 const base={native,numberingSupport:true,acknowledgement:true,document:{...context(),numberingRevision:0}};
 await assert.rejects(op('native-open',{...base,session:String(seq++),numberingSupport:undefined,numberingExistingSupport:true}),/Invalid native existing numbering capability/);
 for(const patch of [{},{numberingExistingSupport:true,acknowledgement:undefined},{numberingExistingSupport:true,document:context()}]){
  const {ticket}=await op('native-open',{...base,...patch,session:String(seq++)});
  try{
   const target={index,expectedNativeSha256:doc.objects[index].nativeSha256,documentIdentity:'live:42'};
   const numbering={format:'(#C1-#E1)',side:'right',existingRevision:0};
   const payload={ticket,native,pdf:Buffer.from('%PDF-1.7\n').toString('base64'),width:12,height:14,target,numbering};
   await assert.rejects(op('native-complete',payload),/Invalid existing Word numbering revision|target or revision changed/);
   assert.equal((await op('native-poll',{ticket})).state,'editing');
  }finally{await close(ticket);}
 }
});
