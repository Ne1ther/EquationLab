import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cp,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {buildMathLiveEditor} from '../packaging/mathlive-editor.mjs';
import {applyRuler,characters,inspectOle,makeNewOle,readTypography} from '../src/desktop-formula.mjs';
import {desktopRequest} from '../src/desktop-rpc.mjs';

const run=promisify(execFile),root=fileURLToPath(new URL('../',import.meta.url));

// The offscreen WebKit runner hosts the actual desktop page. Only the replies
// from the native bridge are simulated. Each ticket binds one immutable snapshot.
function wordHost(defaults,samples){
 const reply=window.nativeReply,identity='word:41:12',name='Tests.docx',index=1;
 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const ticket=n=>n.toString(16).padStart(64,'0');
 const trace={errors:[],saves:[],opens:[],receipts:[],drafts:[]};
 const check=(condition,detail)=>{if(!condition)throw Error(detail);};
 const until=async(test,label)=>{
  const deadline=performance.now()+4000;
  while(!test()){
   if(trace.errors.length||performance.now()>deadline)throw Error(label+' '+$('message').textContent);
   await wait(15);
  }
 };
 const state=key=>workbenchLastFields.get(key);
 const frames=()=>imeRequests.filter(r=>r.action==='workbenchState').map(r=>r.payload);
 const savedObject=latex=>{
  const {nativeBase64,...data}=samples[latex];
  return structuredClone({...data,latex});
 };
 const obj=(latex,id=index)=>({...savedObject(latex),index:id,mainDocument:true,progId:'Equation.DSMT4',
  image:images[latex],layout:{mode:'inline',numberFormat:'(#E1)',chapter:1,section:1}});
 const images={};
 for(const [i,key] of Object.keys(samples).entries()){
  const canvas=document.createElement('canvas');canvas.width=canvas.height=2;
  const ctx=canvas.getContext('2d');ctx.fillStyle='rgb('+i*23+',0,0)';ctx.fillRect(0,0,2,2);
  images[key]=canvas.toDataURL();
 }
 const metadata={identity,name,readOnly:false,numberingRevision:2};
 let next=10,current='x+0',owner,stage=null;
 const undo=new Map();
 function bind(kind='word'){
  const snapshot=++next,t=ticket(snapshot);
  owner={wordTicket:t,path:'/fixture/'+snapshot+'.docx',activePath:'/fixture/'+snapshot+'-owner.docx',
   documentName:name,documentIdentity:identity,documentSnapshot:snapshot,documentNumberingRevision:2,
   documentContext:{count:2},hasDocumentContext:true,acknowledgement:true,wordNumberingSupported:true,
   activeIndex:index,objects:[obj('x+9',0),obj(current)]};
  if(kind==='insert')Object.assign(owner,{insertion:true,activeIndex:null,objects:[],insertionLayout:{mode:'inline',chapter:1,section:1}});
  if(kind==='error')owner.objects[index].error='Read only';
  if(kind==='protected')owner.objects[index].charactersOnly=true;
  if(kind==='powerpoint')Object.assign(owner,{host:'powerpoint',documentIdentity:'ppt:1:2',hasDocumentContext:false});
  return t;
 }
 const host={wait,until,check,trace,state,frames,images,samples,
  hold:false,fail:false,invalid:false,conflict:false,
  async open(kind){
   const t=bind(kind);
   await nativeOpenWordSession(t);
   check(wordTicket===t,'open '+kind+': '+$('message').textContent);
  },
  type(value){
   mf.focus();mf.value=value;
   mf.dispatchEvent(new InputEvent('input',{inputType:'insertText',bubbles:true,composed:true}));
  }
 };
 async function handle({action,payload:p}){
  switch(action){
   case 'typography-default':return defaults;
   case 'userPresetsList':return {style:[],layout:[]};
   case 'draftStatus':return {available:false};
   case 'draftSave':trace.drafts.push(p.draft.latex);return {saved:true};
   case 'confirmWordSessionSwitch':return {discard:true};
   case 'wordWorkspaceStatus':return {connected:true,documents:[metadata],active:metadata,revision:1};
   case 'wordSessionRead':
    check(p.ticket===owner?.wordTicket,'read reused an expired ticket');
    return p.verifyOnly?{ok:true,verified:true}:structuredClone(owner);
   case 'wordDocumentOpen':{
    const {target}=p,requestId=ticket(100+next);
    check(!stage&&target.identity===identity&&target.index===index&&target.nativeSha256===samples[current].nativeSha256,'incorrect reopen target');
    trace.opens.push(target);trace.lastOpenAt=performance.now();
    if(host.conflict)current='x+8';
    const t=bind();
    setTimeout(()=>nativeOpenWordSession(t,requestId).catch(error=>trace.errors.push(String(error))),5);
    return {requestId,state:'queued'};
   }
   case 'wordDocumentStatus':return {requestId:p.requestId,state:'opened'};
   case 'wordSessionCancel':return {state:'cancelled'};
   case 'validate':
   case 'editPreview':{
    if(host.invalid)return null;
    if(p.savedNativeBase64!==undefined)check(!p.input&&p.sourceSha256===samples[current].nativeSha256&&
     p.savedNativeBase64===samples[current].nativeBase64,'stale preview source after confirmation');
    const latex=p.mode==='characters'&&Object.values(p.replacements??{}).includes('3')?'x+3':p.latex;
    return {svg:'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><text y="9">x</text></svg>',
     warnings:[],nativeBytes:50,latex,nativeSha256:samples[latex]?.nativeSha256};
   }
   case 'wordSessionInsert':throw Error('unexpected insert');
   case 'wordSessionSave':{
    check(!stage&&p.ticket===owner?.wordTicket&&p.input===owner.activePath,'save reused an expired ticket or overlapped');
    const before=samples[current],after=p.undoId?undo.get(p.undoId):p.latex;
    check(samples[after]&&!p.numbering,'invalid saved content');
    if(p.undoId||p.target)check(p.target?.expectedNativeSha256===before.nativeSha256&&p.target.index===index&&p.target.documentIdentity===identity,'incorrect save target');
    const saved=samples[after],undoId=ticket(200+next);
    trace.saves.push(after);
    if(p.undoId){
     check(!['latex','replacements','typography','ruler','savedNativeBase64'].some(k=>Object.hasOwn(p,k)),'undo attempted to rebuild');
     trace.undone=saved.nativeBase64;
    }
    else if(p.captureUndo)undo.set(undoId,current);
    const change={documentIdentity:identity,documentSnapshot:owner.documentSnapshot,index,
     previousNativeSha256:before.nativeSha256,nativeSha256:saved.nativeSha256,numberingChanged:false};
    const thumbnail={image:images[after],nativeSha256:saved.nativeSha256};
    stage={ticket:p.ticket,change,thumbnail,after};owner=null;
    return {acknowledgement:true,savedNativeSha256:saved.nativeSha256,savedNativeBase64:saved.nativeBase64,
     savedObject:savedObject(after),thumbnail,saveCacheHit:true,...p.captureUndo?{undoId,beforeNativeBase64:before.nativeBase64,beforeNativeSha256:before.nativeSha256}:{}};
   }
   case 'wordSessionStatus':{
    check(stage?.ticket===p.ticket,'unexpected receipt');
    trace.receipts.push(stage.after);
    await until(()=>!host.hold,'receipt blocked');
    const {after,change,thumbnail}=stage;stage=null;
    if(host.fail)return {state:host.fail};
    current=after;
    return {state:'committed',change,thumbnail};
   }
   default:return {};
  }
 }
 window.nativeReply=async({id})=>{
  const request=imeRequests.at(-1);
  try{
   check(request.id===id,'unmatched bridge reply');
   const data=await handle(request);
   reply({id,result:data?{ok:true,data}:{ok:false,error:'Invalid preview'}});
  }catch(e){
   trace.errors.push(String(e));
   reply({id,result:{ok:false,error:e.message,submissionState:'not-submitted'}});
  }
 };
 window.readout=()=>trace;
 window.addEventListener('error',event=>trace.errors.push(event.message));
 window.addEventListener('unhandledrejection',event=>trace.errors.push(String(event.reason)));
 return host;
}

async function continuous(host){
 const {check,wait,until,type,state,trace,frames,samples,images}=host;
 await host.open();
 type('x+1');await wait(1050);
 check(valid&&trace.saves.length===0,'auto-sync must default off');
 check(state('canUpdateWordKeepingEditor'),'update command was disabled');
 host.hold=true;
 const submitted=nativeUpdateWordKeepingEditor();
 await until(()=>trace.receipts.length===1,'first receipt');
 check(!mf.readOnly&&!$('latex').readOnly&&!mf.closest('.editor-card').inert&&document.activeElement===mf,'locked or blurred awaiting receipt');
 check(trace.drafts.includes('x+1')&&!state('canUndoWordUpdate'),'missing backup or speculative undo');
 type('x+2');type('x+3');type('x+4');
 const size=$('desktop-sizes').querySelector('input');
 size.value='18';size.dispatchEvent(new Event('input'));
 await workbenchAction('ruler',{tabs:samples['x+4'].ruler});
 mf.focus();mf.selection={ranges:[[0,1]],direction:'forward'};
 const caret=JSON.stringify(mf.selection),history=editorHistory.map(e=>e.latex).join();
 await until(()=>valid&&state('wordLiveUpdating'),'valid preview during save');
 check(trace.saves.length===1&&trace.opens.length===0,'unconfirmed save was superseded');
 host.hold=false;await submitted;
 await until(()=>trace.receipts.length===2&&state('canUndoWordUpdate')&&!state('wordLiveUpdating'),'coalesced save');
 check(trace.saves.join()==='x+1,x+4'&&trace.opens.length===1,'in-flight edits were not coalesced');
 check(imeRequests.some(r=>r.action==='state'&&r.payload.wordSessionEnded&&r.payload.keepEditing),'missing keep-editing bridge state');
 check(!wordTicket&&mf.value==='x+4'&&document.activeElement===mf&&JSON.stringify(mf.selection)===caret,'lost caret, canvas or focus');
 check(history===editorHistory.map(e=>e.latex).join(),'history was reset');
 const key=shiftKey=>mf.dispatchEvent(new KeyboardEvent('keydown',{key:'z',code:'KeyZ',metaKey:true,shiftKey,bubbles:true,cancelable:true}));
 check(!key(false)&&!editingRuler?.length,'canvas undo lost the ruler edit');
 check(!key(true)&&editingRuler?.[0]?.position===768,'canvas redo failed');
 await until(()=>valid,'redo validation');
 await nativeUndoLastWordUpdate();
 await until(()=>mf.value==='x+1'&&!state('wordLiveUpdating'),'restore previous update');
 check(trace.undone===samples['x+1'].nativeBase64&&trace.opens.length===2,'undo lacked checked owner or original bytes');
 check(!editingRuler?.length&&$('desktop-sizes').querySelector('input').value!=='18','undo lost original style or ruler');
 const row=wordDocumentWorkspace.visibleSource(source).objects[1];
 check(row.nativeSha256===samples['x+1'].nativeSha256&&row.image===images['x+1'],'stale sidebar');
 await until(()=>frames().some(frame=>{
  const changes=frame.objectsDelta??JSON.parse(frame.collectionJSON?.objectsDelta??'null');
  return changes?.upserts?.length===1&&changes.upserts[0].id===1&&changes.upserts[0].image===images['x+4'];
 }),'expected single-row thumbnail update');
 host.conflict=true;
 await nativeUndoLastWordUpdate();
 await wait(120);
 check(trace.saves.length===3&&trace.opens.length===3&&mf.value==='x+1'&&$('message').classList.contains('error'),'Word-side change was not blocked');
}

async function ordinary(host){
 const {check,until,type,state,trace}=host;
 await host.open();
 type('x+1');await until(()=>valid,'ordinary preview');
 const length=editorHistory.length;
 $('word-session-save').click();
 await until(()=>state('canUndoWordUpdate')&&!wordTicket&&!busy,'ordinary save confirmation');
 check(!selected&&editorHistory.length===length&&canMoveEditorHistory(),'ordinary update discarded retained history');
 check(imeRequests.some(r=>r.action==='state'&&r.payload.wordSessionEnded&&!r.payload.keepEditing),'ordinary finish must return to Word');
 await nativeUndoLastWordUpdate();
 await until(()=>mf.value==='x+0','ordinary undo');
 check(trace.saves.join()==='x+1,x+0'&&trace.opens.length===1,'ordinary undo did not reopen and restore');
 type('x+2');await until(()=>valid,'new preview');
 await nativeUpdateWordKeepingEditor();
 await until(()=>state('canUndoWordUpdate')&&!state('wordLiveUpdating'),'new update');
 await nativeNew();
 await until(()=>!state('canUndoWordUpdate')&&!mf.value,'reset kept stale undo');
 await nativeUndoLastWordUpdate();
 check(trace.saves.length===3&&trace.opens.length===2,'reset left a writable target');
}

async function failed(host){
 const {check,wait,until,type,trace}=host;
 await host.open();
 host.hold=true;host.fail='failed';type('x+1');
 const submitted=nativeUpdateWordKeepingEditor();
 await until(()=>trace.receipts.length===1,'first receipt');
 type('x+2');host.hold=false;
 await submitted;await wait(1000);
 check(!wordOutcomeUnknown&&hasRecoverableDraft()&&mf.value==='x+2','rejection lost the draft');
 check(trace.saves.length===1&&!trace.opens.length,'retried a failed save');
 check(trace.drafts.at(-1)==='x+2','latest draft was not backed up after the rejected save');
 const draft=imeRequests.filter(r=>r.action==='draftSave').at(-1);
 check(!draft.payload.source,'draft referenced a consumed staging file');
}

async function finishAfterLive(host){
 const {check,until,type,state,trace}=host;
 await host.open();
 type('x+1');await nativeUpdateWordKeepingEditor();
 await until(()=>state('canUndoWordUpdate')&&!state('wordLiveUpdating'),'first live update');
 type('x+2');await until(()=>valid,'finish preview');
 $('word-session-save').click();
 await until(()=>trace.receipts.length===2&&!selected&&!wordTicket&&!busy&&state('canUndoWordUpdate'),'finish from live edit');
 const ended=imeRequests.filter(r=>r.action==='state'&&r.payload.wordSessionEnded);
 check(ended.length===2&&ended[0].payload.keepEditing&&!ended[1].payload.keepEditing,'finish after live edit did not return to Word');
 await nativeUndoLastWordUpdate();
 await until(()=>mf.value==='x+1'&&selected?.nativeSha256===host.samples['x+1'].nativeSha256,'undo after finish');
 check(trace.saves.join()==='x+1,x+2,x+1'&&trace.opens.length===2,'wrong undo target after finish');
}

async function characterBinding(host){
 const {check,until,type,trace}=host;
 await host.open();
 type('x+1');await nativeUpdateWordKeepingEditor();
 check(!wordTicket&&source.liveContent,'expected consumed ticket');
 await switchEditMode('characters');
 await until(()=>valid&&mode==='characters','character switch could not bind');
 check(wordTicket&&source.wordTicket===wordTicket&&!source.liveContent,'character edit requires a verified source');
 check(trace.saves.length===1&&trace.opens.length===1,'switching modes wrote the formula');
}

async function editBack(host){
 const {check,until,wait,type,state,trace}=host;
 await host.open();
 host.hold=true;
 type('x+1');const first=nativeUpdateWordKeepingEditor();
 await until(()=>trace.receipts.length===1,'first receipt');
 // Return to the *old* baseline. Once the first reply arrives, x+0 is an edit.
 type('x+2');type('x+0');host.hold=false;
 await first;
 await until(()=>trace.receipts.length===2&&!state('wordLiveUpdating'),'edit back to old baseline');
 check(trace.saves.join()==='x+1,x+0'&&mf.value==='x+0','old baseline was not pushed');
 host.hold=true;
 type('x+3');const second=nativeUpdateWordKeepingEditor();
 await until(()=>trace.receipts.length===3,'next receipt');
 // Return to the just-submitted value. No new owner or write is needed.
 type('x+5');type('x+3');host.hold=false;
 await second;await wait(950);
 check(valid&&!wordSessionChanged()&&trace.saves.join()==='x+1,x+0,x+3'&&trace.opens.length===2,'repeated the submitted value');
}

async function receiptDuringComposition(host){
 const {check,until,wait,type,state,trace}=host;
 await host.open();
 host.hold=true;
 type('x+1');const first=nativeUpdateWordKeepingEditor();
 await until(()=>trace.receipts.length===1,'first receipt');
 const field=$('latex');
 const input=isComposing=>field.dispatchEvent(new InputEvent('input',{isComposing,inputType:'insertCompositionText',bubbles:true}));
 field.focus();
 field.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
 field.value='x+z';input(true);host.hold=false;
 await until(()=>!wordTicket,'receipt during composition');
 await wait(950);
 check(editorIsComposing()&&trace.opens.length===0&&field.value==='x+z'&&document.activeElement===field,'interrupted marked text');
 field.value='x+2';field.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'2'}));input(false);
 await first;
 await until(()=>trace.receipts.length===2&&!state('wordLiveUpdating'),'no follow-up after composition ended');
 check(trace.saves.join()==='x+1,x+2'&&trace.opens.length===1&&valid,'did not push the committed text');
 check(imeRequests.some(r=>r.action==='editPreview'&&r.payload.latex==='x+2'),'final composition skipped validation');
}

async function automatic(host){
 const {check,wait,until,type,state,trace}=host;
 await host.open();
 nativeSetWordAutoSync(true);
 type('x+1');
 const sink=mf.shadowRoot.querySelector('.ML__keyboard-sink');
 const composition=type=>sink.dispatchEvent(new CompositionEvent(type,{bubbles:true,composed:true}));
 composition('compositionstart');await wait(1000);
 check(editorIsComposing()&&trace.saves.length===0,'saved marked text');
 composition('compositionend');
 await until(()=>!editorIsComposing(),'composition end');
 type('x+2');await wait(420);type('x+3');
 host.hold=true;
 await wait(500);check(trace.saves.length===0,'debounce ignored latest input');
 await until(()=>trace.receipts.length===1&&state('wordSyncState')==='syncing','auto-sync did not run');
 host.hold=false;
 await until(()=>state('wordSyncState')==='synced','missing success state');
 check(trace.saves.join()==='x+3','wrong auto-sync batch');
 type('x+3');await wait(1050);
 check(trace.opens.length===0&&trace.saves.length===1,'unchanged input triggered a new write');
 host.invalid=true;type('x+4');await wait(1050);
 check(!valid&&trace.opens.length===0&&trace.saves.length===1,'invalid preview submitted');
 host.invalid=false;host.hold=true;host.fail='unconfirmed';type('x+5');
 await until(()=>trace.receipts.length===2,'missing next auto-sync');
 type('x+6');host.hold=false;await wait(1050);
 check(wordOutcomeUnknown&&trace.saves.length===2&&trace.opens.length===1&&mf.value==='x+6'&&hasRecoverableDraft(),'ambiguous result retried or lost draft');
}

async function automaticWhileTyping(host){
 const {check,wait,until,type,state,trace}=host;
 await host.open();nativeSetWordAutoSync(true);
 host.hold=true;type('x+1');
 await until(()=>trace.receipts.length===1,'first automatic save');
 const lastInput=performance.now();
 type('x+2');type('x+3');host.hold=false;
 await until(()=>trace.receipts.length===2&&state('wordSyncState')==='synced','follow-up auto-sync');
 // Offscreen WebKit can coalesce timers. Measure the actual request,
 // independently of when the test resumes.
 trace.delay=trace.lastOpenAt-lastInput;
 check(trace.delay>=740,'continued typing bypassed debounce');
 check(trace.saves.join()==='x+1,x+3'&&trace.opens.length===1,'automatic follow-up was not coalesced');
 type('x+6');nativeSetWordAutoSync(false);await wait(950);
 check(trace.saves.length===2&&trace.opens.length===1,'disabling sync left a pending write');
}

async function boundedHistory(host){
 const {check,type,trace}=host;
 await host.open();
 for(let n=1;n<=21;n++){
  type('x+'+(n%2+1));
  check(await nativeUpdateWordKeepingEditor(),'save '+n);
 }
 for(let n=20;n>=1;n--){
  check(await nativeUndoLastWordUpdate(),'undo '+n);
  check(mf.value==='x+'+(n%2+1),'undo order '+n);
 }
 check(!wordLive.state().canUndoWordUpdate,'more than twenty undo entries');
 check(!await nativeUndoLastWordUpdate()&&trace.saves.length===41,'evicted entry still writable');
}

async function excluded(host){
 const {check,wait,trace,type}=host;
 nativeSetWordAutoSync(true);
 for(const kind of ['word','insert','powerpoint','protected','error']){
  await host.open(kind);
  if(kind==='word'){
   check(!$('layout-format').disabled,'numbering disabled by fixture');
   $('layout-format').value='[#E1]';$('layout-format').dispatchEvent(new Event('input'));
  }
  if(kind==='protected'||kind==='error')check(mf.readOnly,'expected restricted canvas');
  else type('x+2');
  if(kind==='protected'){
   const field=$('character-editor').querySelector('label:last-child input');
   field.value='3';field.dispatchEvent(new Event('input'));
  }
  await wait(1050);
  if(kind==='protected')check(mf.value==='x+3','protected character preview was not exercised');
  check(trace.saves.length===0&&!imeRequests.some(x=>x.action==='wordSessionInsert'||x.action==='wordDocumentOpen'),kind+' triggered auto-sync');
 }
}

test('Word live updates in WKWebView with packaged MathLive',{skip:process.platform!=='darwin',timeout:95000,concurrency:2},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'el-word-live-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 await cp(join(root,'desktop'),dir,{recursive:true});await mkdir(join(dir,'vendor'),{recursive:true});
 await buildMathLiveEditor({root,mathliveDirectory:join(root,'node_modules/mathlive'),output:join(dir,'vendor/mathlive.min.js')});
 await cp(join(root,'node_modules/mathlive/fonts'),join(dir,'vendor/fonts'),{recursive:true});
 const binary=join(dir,'webkit');
 await run('/usr/bin/swiftc',[join(root,'tests/fixtures/ime-webkit.swift'),'-o',binary],{timeout:25000});
 const defaults=await desktopRequest({action:'typography-default'}),samples={};
 for(let i=0;i<10;i++){
  const latex='x+'+i,ruler=i===4?[{position:768,type:2}]:[];
  const ole=applyRuler(makeNewOle(latex,i===4?{sizes:{0:{unit:'pt',value:'18'}}}:undefined),{ruler});
  const inspected=inspectOle(ole),bytes=inspected.native;
  samples[latex]={nativeBase64:bytes.toString('base64'),nativeSha256:createHash('sha256').update(bytes).digest('hex'),
   ruler,typography:readTypography(ole,inspected),characters:characters(inspected.parsed)};
 }
 const data=JSON.stringify([defaults,samples]).replaceAll('<','\\u003c');
 const html=(await readFile(join(dir,'index.html'),'utf8'))
  .replace('<script src="app.js">','<script>window.imeRequests=[];window.equationLabWorkbenchVersion=2;window.requestAnimationFrame=fn=>setTimeout(()=>fn(performance.now()),16);window.cancelAnimationFrame=clearTimeout;</script><script src="app.js">')
  .replace('<script src="preferences.js">',()=>'<script>window.liveHost=('+wordHost+')(...'+data+');</script><script src="preferences.js">');
 const scenarios=[continuous,automatic,excluded,ordinary,failed,finishAfterLive,editBack,receiptDuringComposition,characterBinding,automaticWhileTyping,boundedHistory];
 await Promise.all(scenarios.map(scenario=>t.test(scenario.name,async()=>{
  const page=join(dir,scenario.name+'.html'),report=join(dir,scenario.name+'.json');
  const script='<script>window.ready=Promise.all([desktopTypographyReady,document.fonts.ready]).then(()=>('+scenario+')(liveHost)).catch(e=>liveHost.trace.errors.push(e.message+" "+e.stack));</script>';
  await writeFile(page,html.replace('</body>',()=>script+'</body>'));
  await run(binary,[page,report],{timeout:35000});
  const result=JSON.parse(await readFile(report,'utf8'));
  if(result.delay!=null)t.diagnostic('automatic follow-up requested '+result.delay+' ms after the last edit');
  assert.deepEqual(result.errors,[],JSON.stringify(result,null,2));
 })));
});
