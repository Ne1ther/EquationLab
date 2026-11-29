import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {performance} from 'node:perf_hooks';
import {readFile} from 'node:fs/promises';

const code=await readFile(new URL('../desktop/app.js',import.meta.url),'utf8');
const slice=(from,to)=>code.slice(code.indexOf(from),code.indexOf(to));
function editor(){
 const calls=[],messages=[],elements=new Map();let confirm=false,failRead=false;
 const context=vm.createContext({window:{},performance,busy:false,wordNavigating:false,wordNavigationTimer:null,wordTicket:null,wordSaveQueued:false,wordOutcomeUnknown:false,wordCommitRunning:null,timer:null,revision:0,validationRequested:false,validationPending:false,valid:true,idleWaiters:new Set(),source:null,selected:null,editingRuler:undefined,
  mf:{value:'',readOnly:false},$:id=>{if(!elements.has(id))elements.set(id,{hidden:false,value:'',querySelectorAll:()=>[]});return elements.get(id);},
  setTimeout,clearTimeout,controls(){},message:text=>messages.push(text),requestWorkbenchSync(){},renderObjects(){},loadWordThumbnails(){},resetNewFormula(){context.mf.value='';context.source=null;context.selected=null;},
  syncSidebar:async()=>{},validate:async()=>{},
  selectObject(index){context.selected=context.source.objects[index];context.mf.value=context.selected.latex;context.selected.editorBaseline=context.mf.value;},
  wordSessionChanged:()=>context.mf.value!==context.selected?.editorBaseline,
  native:async(action,payload)=>{calls.push({action,payload});if(action==='confirmWordSessionSwitch')return {discard:confirm};if(action==='wordSessionRead'){if(failRead)throw Error('read failed');return {hasDocumentContext:true,activeIndex:1,objects:[{index:0,latex:'other'},{index:1,latex:payload.ticket.slice(0,8)}]};}return {};}
 });
 context.window.hasRecoverableDraft=()=>context.selected?context.wordSessionChanged():!!context.mf.value.trim();
 vm.runInContext(code.split('\n').find(l=>l.startsWith('async function perform('))+'\n'+slice('async function waitForEditorIdle(','function resetNewFormula()')+'\n'+slice('window.nativeOpenWordSession=async','async function loadWordThumbnails'),context);
 return {context,calls,messages,discard:value=>confirm=value,failRead:()=>failRead=true};
}
function installCommit(context){
 const bind=slice('async function bindSelectedWordFormula()','window.nativeCommitWordSession=()=>{');
 const lifecycle=slice('window.nativeCommitWordSession=()=>{',"$('word-session-save').onclick");
 vm.runInContext(code.split('\n').find(line=>line.startsWith('function wordSourceUnavailable()'))+'\n'+bind+'\n'+lifecycle,context);
}
function deferred(){
 let resolve;
 const promise=new Promise(done=>{resolve=done;});
 return {promise,resolve};
}
test('Thirty direct Word activations replace clean sessions, release every old ticket and bind the selected equation',async()=>{
 const {context,calls,messages}=editor();
 for(let i=1;i<=30;i++){
  const ticket=i.toString(16).padStart(64,'0');
  assert.equal(await context.window.nativeOpenWordSession(ticket),true,messages.join(' | '));
  assert.equal(context.wordTicket,ticket);assert.equal(context.selected.index,1);assert.equal(context.mf.value,ticket.slice(0,8));assert.equal(context.busy,false);
  assert.equal(await context.window.nativeOpenWordSession(ticket),true,'duplicate reopen keeps the same editor');
 }
 assert.equal(calls.filter(c=>c.action==='wordSessionRead').length,60,'each activation reads once and each duplicate verifies the live ticket');
 const cancelled=calls.filter(c=>c.action==='wordSessionCancel').map(c=>c.payload.ticket);
 assert.deepEqual(cancelled,Array.from({length:29},(_,i)=>(i+1).toString(16).padStart(64,'0')));
});
for(const standalone of [false,true])test(`A dirty ${standalone?'standalone draft':'Word formula'} rejects a new ticket without overwriting text`,async()=>{
 const p=editor(),a='a'.repeat(64),b='b'.repeat(64);
 if(!standalone)assert.equal(await p.context.window.nativeOpenWordSession(a),true);
 p.context.mf.value='important unsaved draft';
 assert.equal(await p.context.window.nativeOpenWordSession(b),false);
 assert.equal(p.context.mf.value,'important unsaved draft');assert.equal(p.context.wordTicket,standalone?null:a);
 assert.deepEqual(p.calls.filter(c=>c.action==='wordSessionCancel').map(c=>c.payload.ticket),[b]);
 p.discard(true);assert.equal(await p.context.window.nativeOpenWordSession('c'.repeat(64)),true);assert.equal(p.context.wordTicket,'c'.repeat(64));
});
test('A failed replacement read preserves the old source binding and cancels only the incoming ticket',async()=>{
 const p=editor(),a='a'.repeat(64),b='b'.repeat(64);await p.context.window.nativeOpenWordSession(a);const original=p.context.source;p.failRead();
 assert.equal(await p.context.window.nativeOpenWordSession(b),false);assert.equal(p.context.wordTicket,a);assert.equal(p.context.source,original);
 assert.deepEqual(p.calls.filter(c=>c.action==='wordSessionCancel').map(c=>c.payload.ticket),[b]);assert.equal(p.context.busy,false);
});

test('Selecting a writable row from a read-only Word activation submits the selected row hash',async()=>{
 const p=editor(),c=p.context,ticket='f'.repeat(64),identity='protected-owner';
 const first={index:0,latex:'z_{0}',error:'Read-only',formulaIssue:{code:'native-extension',recordType:199},nativeSha256:'a'.repeat(64)};
 const second={index:1,latex:'y_{1}',nativeSha256:'b'.repeat(64),editorDetailsLoaded:false};
 const document={path:'/temporary/document.docx',activePath:'/temporary/owner.docx',activeIndex:0,hasDocumentContext:true,documentIdentity:identity,documentSnapshot:4,objects:[first,second]};
 c.native=async(action,payload)=>{
  p.calls.push({action,payload});
  if(action==='wordSessionRead')return document;
  if(action==='wordSessionObject')return {characters:[],ruler:[]};
  if(action==='wordSessionSave')return {acknowledgement:false};
  return {};
 };
 c.ensureValid=async()=>{};c.sourceEditMode=()=> 'rebuild';c.rulerPatch=()=>({});
 installCommit(c);
 vm.runInContext(slice('window.nativeSelectObject=async index=>','window.nativeFavorite=index=>'),c);
 assert.equal(await c.window.nativeOpenWordSession(ticket),true);
 assert.equal(c.selected,first);
 assert.equal(await c.window.nativeSelectObject(1),true);
 assert.equal(c.selected,second);
 c.mf.value='y_{2}';
 assert.equal(await c.window.nativeCommitWordSession(),true);
 const call=p.calls.find(entry=>entry.action==='wordSessionSave');
 assert.equal(call.payload.input,document.activePath);
 assert.equal(call.payload.latex,'y_{2}');
 assert.equal(call.payload.target.index,1);
 assert.equal(call.payload.target.expectedNativeSha256,second.nativeSha256);
 assert.equal(call.payload.target.documentIdentity,identity);
});

test('Save and window-close share one commit, keep App in front while waiting, and clear only after acknowledgement',async()=>{
 const p=editor(),c=p.context,order=[];await c.window.nativeOpenWordSession('a'.repeat(64));c.mf.value='changed';
 c.ensureValid=async()=>{};c.sourceEditMode=()=> 'rebuild';c.rulerPatch=()=>({});
 c.native=async action=>{order.push(action);if(action==='wordSessionSave')return {acknowledgement:true};if(action==='wordSessionStatus')return {state:'committed'};return {};};
 c.syncSidebar=async()=>{order.push('hide');assert.equal(c.mf.value,'changed','do not flash a blank editor while saving');};
 installCommit(c);
 const saved=c.window.nativeCommitWordSession(),closed=c.window.nativePrepareToClose();
 assert.equal(await saved,true);assert.equal(await closed,true);
 assert.deepEqual(order,['wordSessionSave','wordSessionStatus','hide']);assert.equal(c.wordTicket,null);assert.equal(c.busy,false);assert.equal(c.wordSaveQueued,false);
});

test('Rejecting or failing an incoming Word request never poisons the previous document list',async()=>{
 for(const failure of ['reject','read']){
  const p=editor(),c=p.context;await c.window.nativeOpenWordSession('a'.repeat(64));const original=c.source;
  if(failure==='reject')c.mf.value='keep this draft';else p.failRead();
  assert.equal(await c.window.nativeOpenWordSession('b'.repeat(64)),false);
  assert.equal(c.source,original);assert.equal(c.source.navigationUnavailable,undefined);assert.equal(c.wordTicket,'a'.repeat(64));
 }
});

test('Explicit cancel works during an incoming read and a late response cannot reopen the cancelled editor',async()=>{
 const p=editor(),c=p.context;await c.window.nativeOpenWordSession('a'.repeat(64));installCommit(c);
 let startRead,finishRead;const started=new Promise(resolve=>{startRead=resolve;}),gate=new Promise(resolve=>{finishRead=resolve;});
 const originalNative=c.native;c.native=async(action,payload)=>{if(action==='wordSessionRead'){startRead();await gate;return {hasDocumentContext:true,activeIndex:0,objects:[{index:0,latex:'late response'}]};}return originalNative(action,payload);};
 const opening=c.window.nativeOpenWordSession('b'.repeat(64));await started;
 assert.equal(c.busy,true);assert.equal(await c.window.nativeCancelWordSession(),true);assert.equal(c.wordTicket,null);assert.equal(c.mf.value,'');
 finishRead();assert.equal(await opening,false);assert.equal(c.wordTicket,null);assert.equal(c.source,null);assert.equal(c.mf.value,'');assert.equal(c.busy,false);
});

test('A delayed cancel acknowledgement cannot clear a newer Word activation',async()=>{
 const p=editor(),c=p.context;installCommit(c);
 const a='a'.repeat(64),b='b'.repeat(64);
 assert.equal(await c.window.nativeOpenWordSession(a),true);
 let finishCancel,startedCancel;const endedTickets=[],cancelledTickets=[];const originalNative=c.native;
 const cancelStarted=new Promise(resolve=>{startedCancel=resolve;});
 const cancelAck=new Promise(resolve=>{finishCancel=resolve;});
 c.native=async(action,payload)=>{if(action==='wordSessionCancel'){cancelledTickets.push(payload.ticket);return {};}return originalNative(action,payload);};
 c.syncSidebar=async(ended,_navigating,_switching,endedWordTicket)=>{if(ended){endedTickets.push(endedWordTicket);assert.deepEqual(cancelledTickets,[a],'cancel the captured native ticket before waiting for the ended-state acknowledgement');startedCancel();await cancelAck;}};
 const cancelling=c.window.nativeCancelWordSession();await cancelStarted;
 assert.deepEqual(cancelledTickets,[a]);
 assert.equal(c.wordTicket,null);
 assert.equal(await c.window.nativeOpenWordSession(b),true);
 const newerSource=c.source,newerSelection=c.selected;
 finishCancel();assert.equal(await cancelling,true);
 assert.equal(c.wordTicket,b,'the newer ticket must remain active');
 assert.strictEqual(c.source,newerSource,'the cancelled activation must not clear the newer document');
 assert.strictEqual(c.selected,newerSelection,'the cancelled activation must not clear the newer selection');
 assert.equal(c.mf.value,b.slice(0,8),'the cancelled activation must not clear the newer formula');
 assert.deepEqual(endedTickets,[a],'the ended state must identify the ticket it closes');
 assert.deepEqual(cancelledTickets,[a],'a late cancel acknowledgement must not cancel the newer ticket');
});

test('Cancel during an actual Word save keeps the draft until the bounded acknowledgement finishes',async()=>{
 const p=editor(),c=p.context;await c.window.nativeOpenWordSession('a'.repeat(64));installCommit(c);c.mf.value='changed';
 c.ensureValid=async()=>{};c.sourceEditMode=()=> 'rebuild';c.rulerPatch=()=>({});
 let startSave,finishSave;const started=new Promise(resolve=>{startSave=resolve;}),gate=new Promise(resolve=>{finishSave=resolve;});
 const originalNative=c.native;c.native=async(action,payload)=>{if(action==='wordSessionSave'){startSave();await gate;return {acknowledgement:false};}return originalNative(action,payload);};
 const saving=c.window.nativeCommitWordSession();await started;
 assert.equal(await c.window.nativeCancelWordSession(),false);assert.equal(c.wordTicket,'a'.repeat(64));assert.equal(c.mf.value,'changed');
 finishSave();assert.equal(await saving,true);assert.equal(c.wordTicket,null);assert.equal(c.mf.value,'');assert.ok(p.messages.includes('已保存回 Word 原生公式。'));
 assert.equal(await c.window.nativeOpenWordSession('c'.repeat(64)),true);assert.equal(c.wordTicket,'c'.repeat(64));
});

test('Closing a valid formula with an expired save binding offers recovery instead of locking the window',async()=>{
 const p=editor(),c=p.context;await c.window.nativeOpenWordSession('a'.repeat(64));installCommit(c);c.mf.value='important draft';
 c.ensureValid=async()=>{};c.sourceEditMode=()=> 'rebuild';c.rulerPatch=()=>({});
 const originalNative=c.native;c.native=async(action,payload)=>{if(action==='wordSessionSave')throw Object.assign(Error('Native session is no longer editing'),{submissionState:'not-submitted'});return originalNative(action,payload);};
 assert.equal(await c.window.nativePrepareToClose(),false);assert.equal(c.mf.value,'important draft');assert.equal(c.wordTicket,'a'.repeat(64));assert.equal(c.busy,false);
 assert.ok(p.calls.some(call=>call.action==='confirmWordSessionSwitch'&&call.payload.closing));
 p.discard(true);assert.equal(await c.window.nativePrepareToClose(),true);assert.equal(c.wordTicket,null);assert.equal(c.mf.value,'');
});

test('A Word quit that expires during draft backup never starts a save or asks to discard',async()=>{
 const p=editor(),c=p.context,ticket='a'.repeat(64);
 await c.window.nativeOpenWordSession(ticket);installCommit(c);c.mf.value='recoverable Word edit';
 c.ensureValid=async()=>{};c.sourceEditMode=()=> 'rebuild';c.rulerPatch=()=>({});
 let clock=0;c.Date={now:()=>clock};
 const backupStarted=deferred(),backup=deferred(),wordActions=[];
 c.window.nativeFlushDraft=()=>{backupStarted.resolve();return backup.promise;};
 c.native=async(action,payload)=>{wordActions.push({action,payload});return {acknowledgement:false};};

 const expired=c.window.nativePrepareToClose(1,6000);
 await backupStarted.promise;
 // WebKit wakes before it has handled Swift's invalidation message.
 clock=6000;backup.resolve(true);
 assert.equal(await expired,false);
 assert.deepEqual(wordActions,[]);
 assert.equal(c.wordTicket,ticket);assert.equal(c.mf.value,'recoverable Word edit');
 assert.equal(c.window.wordSaveInFlight,false);

 const retryBackupStarted=deferred(),retryBackup=deferred();
 c.window.nativeFlushDraft=()=>{retryBackupStarted.resolve();return retryBackup.promise;};
 const retry=c.window.nativePrepareToClose(2,12000);
 await retryBackupStarted.promise;
 c.window.nativeInvalidateQuitPreparation(1);
 retryBackup.resolve(true);
 assert.equal(await retry,true);
 assert.deepEqual(wordActions.map(({action,payload})=>[action,payload.quitToken]),[['wordSessionSave',2]]);
});

test('An expired Word quit ignores a late discard answer and preserves the draft',async()=>{
 const p=editor(),c=p.context,ticket='a'.repeat(64);
 await c.window.nativeOpenWordSession(ticket);installCommit(c);c.mf.value='keep this draft';
 c.ensureValid=async()=>{};c.sourceEditMode=()=> 'rebuild';c.rulerPatch=()=>({});
 let clock=0;c.Date={now:()=>clock};
 const confirmationStarted=deferred(),confirmation=deferred(),wordActions=[];
 c.native=async(action,payload)=>{
  wordActions.push({action,payload});
  if(action==='wordSessionSave')throw Object.assign(Error('save refused'),{submissionState:'not-submitted'});
  if(action==='confirmWordSessionSwitch'){confirmationStarted.resolve();return confirmation.promise;}
  assert.fail('The abandoned quit cannot cancel the session');
 };

 const quit=c.window.nativePrepareToClose(3,6000);
 await confirmationStarted.promise;
 clock=6000;c.window.nativeInvalidateQuitPreparation(3);confirmation.resolve({discard:true});
 assert.equal(await quit,false);
 assert.deepEqual(wordActions.map(({action,payload})=>[action,payload.quitToken]),[['wordSessionSave',3],['confirmWordSessionSwitch',3]]);
 assert.equal(wordActions[1].payload.closing,true);
 assert.equal(c.wordTicket,ticket);assert.equal(c.mf.value,'keep this draft');
});

test('A discard rejected by the native quit deadline leaves the editor draft intact',async()=>{
 const p=editor(),c=p.context,ticket='a'.repeat(64);
 await c.window.nativeOpenWordSession(ticket);installCommit(c);c.mf.value='retain until native cancellation';
 c.ensureValid=async()=>{};c.sourceEditMode=()=> 'rebuild';c.rulerPatch=()=>({});
 let clock=0;c.Date={now:()=>clock};
 const cancellationStarted=deferred(),cancel=deferred();
 c.native=async(action,payload)=>{
  if(action==='wordSessionSave')throw Object.assign(Error('save refused'),{submissionState:'not-submitted'});
  if(action==='confirmWordSessionSwitch')return {discard:true};
  if(action==='wordSessionCancel'){cancellationStarted.resolve(payload);return cancel.promise;}
  assert.fail('Unexpected native action '+action);
 };
 c.syncSidebar=async()=>assert.fail('A cancelled discard must not end the local session');

 const quit=c.window.nativePrepareToClose(4,6000);
 const payload=await cancellationStarted.promise;
 assert.equal(payload.quitToken,4);
 assert.equal(c.wordTicket,ticket);assert.equal(c.mf.value,'retain until native cancellation');
 clock=6000;c.window.nativeInvalidateQuitPreparation(4);cancel.resolve(null);
 assert.equal(await quit,false);
 assert.equal(c.wordTicket,ticket);assert.equal(c.mf.value,'retain until native cancellation');

 c.native=async action=>{
  if(action==='wordSessionSave')throw Object.assign(Error('save refused'),{submissionState:'not-submitted'});
  if(action==='confirmWordSessionSwitch')return {discard:true};
  if(action==='wordSessionCancel')return {state:'cancelled'};
  assert.fail('Unexpected native action '+action);
 };
 c.syncSidebar=async()=>{};
 assert.equal(await c.window.nativePrepareToClose(5,12000),true);
 assert.equal(c.wordTicket,null);assert.equal(c.mf.value,'');
});

test('A superseded deferred numbering save cannot submit or ask to discard',async()=>{
 const p=editor(),c=p.context,ticket='a'.repeat(64);
 await c.window.nativeOpenWordSession(ticket);installCommit(c);c.mode='rebuild';c.mf.value='numbering draft';
 c.ensureValid=async()=>{};c.sourceEditMode=()=> 'rebuild';c.rulerPatch=()=>({});
 c.Date={now:()=>0};
 const ready=deferred();
 c.source.documentReady=ready.promise;c.source.documentLoading=true;
 c.source.savedNumberingLayout={mode:'numbered-right',numberFormat:'(#E1)'};
 c.selected.editorNumberFormatBaseline='(#E1)';
 c.$('layout-format').value='[#E1]';
 const wordActions=[];c.native=async action=>{wordActions.push(action);};

 const oldQuit=c.window.nativePrepareToClose(7,6000);
 await Promise.resolve();
 assert.ok(c.window.wordNumberingSaveWaiting);
 // Invalidation can run before the newer prepare call reaches the page.
 c.window.nativeInvalidateQuitPreparation(8);
 assert.equal(await c.window.nativePrepareToClose(8,6000),false);
 ready.resolve();
 assert.equal(await oldQuit,false);
 assert.deepEqual(wordActions,[]);
 assert.equal(c.window.wordNumberingSaveWaiting,null);
 assert.equal(c.wordTicket,ticket);assert.equal(c.mf.value,'numbering draft');
});

test('Reopening the same live document object on a fresh ticket restores its existing draft automatically',async()=>{
 const p=editor(),c=p.context;installCommit(c);c.mode='rebuild';c.renderModes=()=>{};
 c.window.syncEquationMacros=()=>{};c.loadObjectLayout=()=>{};c.document={};c.mf.focus=()=>{};c.$('original-preview').replaceChildren=()=>{};
 vm.runInContext('let editorHistory=[],editorHistoryIndex=-1,restoringHistory=false;\n'+slice('function historySnapshot()','window.nativeReply=')+'\n'+code.split('\n').find(line=>line.startsWith('function selectObject('))+'\nfunction changed(){recordEditorHistory();}',c);
 let counter=0;c.native=async(action)=>{if(action==='wordSessionRead')return {documentIdentity:'live-doc-1',documentSnapshot:'snapshot-1',hasDocumentContext:true,activeIndex:1,objects:[{index:0,latex:'other',nativeSha256:'0'.repeat(64)},{index:1,latex:'original',nativeSha256:'1'.repeat(64)}]};if(action==='confirmWordSessionSwitch'){counter++;return {discard:false};}return {};};
 await c.window.nativeOpenWordSession('a'.repeat(64));c.mf.value='important retained draft';c.changed();c.editingRuler=[{position:100,type:1}];c.changed();
 assert.equal(await c.window.nativeOpenWordSession('b'.repeat(64)),true);assert.equal(c.mf.value,'important retained draft');assert.equal(c.wordTicket,'b'.repeat(64));assert.equal(c.source.documentIdentity,'live-doc-1');assert.equal(counter,0);
 assert.equal(c.editorUndo(),true);assert.equal(c.editingRuler,undefined);assert.equal(c.mf.value,'important retained draft');
 assert.equal(c.editorUndo(),true);assert.equal(c.mf.value,'original');
 assert.equal(c.editorUndo(true),true);assert.equal(c.mf.value,'important retained draft');assert.equal(c.editorUndo(true),true);assert.equal(c.editingRuler[0].position,100);
});

test('A different snapshot with the same formula bytes and position cannot silently adopt an existing draft',async()=>{
 const p=editor(),c=p.context;installCommit(c);let version=0,confirmations=0;
 c.native=async action=>{if(action==='wordSessionRead')return {documentIdentity:'live-doc-1',documentSnapshot:++version===1?'snapshot-1':'snapshot-2',hasDocumentContext:true,activeIndex:0,objects:[{index:0,latex:'same formula bytes',nativeSha256:'1'.repeat(64)}]};if(action==='confirmWordSessionSwitch'){confirmations++;return {discard:false};}return {};};
 assert.equal(await c.window.nativeOpenWordSession('a'.repeat(64)),true);c.mf.value='original object draft';
 assert.equal(await c.window.nativeOpenWordSession('b'.repeat(64)),false);assert.equal(confirmations,1);assert.equal(c.mf.value,'original object draft');assert.equal(c.wordTicket,'a'.repeat(64));
});

test('A failed native acknowledgement unlocks editing and can be ended without leaving a stuck queued save',async()=>{
 const p=editor(),c=p.context;await c.window.nativeOpenWordSession('a'.repeat(64));installCommit(c);c.mode='rebuild';c.mf.value='retained failed draft';
 c.ensureValid=async()=>{};c.sourceEditMode=()=> 'rebuild';c.rulerPatch=()=>({});c.renderModes=()=>assert.fail('failed acknowledgement must not rebuild and overwrite the editor draft');
 const originalNative=c.native;c.native=async(action,payload)=>{if(action==='wordSessionSave')return {acknowledgement:true};if(action==='wordSessionStatus')return {state:'failed'};return originalNative(action,payload);};
 assert.equal(await c.window.nativeCommitWordSession(),false);assert.equal(c.mf.value,'retained failed draft');assert.equal(c.mf.readOnly,false);assert.equal(c.wordSaveQueued,false);assert.equal(c.window.wordSaveInFlight,false);
 assert.equal(await c.window.nativeCancelWordSession(),true);assert.equal(c.wordTicket,null);
});

test('An accepted save stays locked past 20 seconds and closes only after Word confirms it',async()=>{
 const p=editor(),c=p.context;await c.window.nativeOpenWordSession('a'.repeat(64));installCommit(c);c.mf.value='retained delayed draft';
 c.ensureValid=async()=>{};c.sourceEditMode=()=> 'rebuild';c.rulerPatch=()=>({});let clock=0,cancelResult,close,waiting;
 const deadlineTimers=new Map();let deadlineTimerId=0;c.Date={now:()=>clock};c.setTimeout=(callback,delay=0)=>{if(delay>=60000){const id=++deadlineTimerId;deadlineTimers.set(id,callback);return id;}clock+=delay;queueMicrotask(callback);return 1;};c.clearTimeout=id=>deadlineTimers.delete(id);
 c.native=async action=>{
  if(action==='wordSessionSave')return {acknowledgement:true};
  if(action==='wordSessionStatus'){
   if(clock<21000)return {state:'delivered'};
   cancelResult=await c.window.nativeCancelWordSession();close=c.window.nativePrepareToClose();waiting=true;return {state:'committed'};
  }
  return {};
 };
 const saving=c.window.nativeCommitWordSession();
 assert.equal(await saving,true);assert.equal(await close,true);
 assert.ok(clock>20000);assert.equal(waiting,true);assert.equal(cancelResult,false);
 assert.equal(c.wordTicket,null);assert.equal(c.mf.value,'');assert.equal(c.wordSaveQueued,false);
 assert.ok(p.messages.includes('已保存回 Word 原生公式。'));
});

test('Closing during a short open operation waits for idle and then cancels an unchanged formula',async()=>{
 const p=editor(),c=p.context;await c.window.nativeOpenWordSession('a'.repeat(64));
 installCommit(c);
 c.busy=true;const closed=c.window.nativePrepareToClose();
 assert.equal(c.wordTicket,'a'.repeat(64));c.busy=false;for(const wake of c.idleWaiters)wake();
 assert.equal(await closed,true);assert.equal(c.wordTicket,null);assert.equal(c.busy,false);
 assert.equal(p.calls.filter(r=>r.action==='wordSessionCancel').length,1);
});
