const $=id=>document.getElementById(id),mf=$('formula');mf.mathVirtualKeyboardPolicy='manual';mf.smartFence=true;mf.maxMatrixCols=31;mf.environmentPopoverPolicy='off';
function nativeSelectAllForKeyboard(){
 const active=document.activeElement;
 if(active===mf){mf.executeCommand('selectAll');return true;}
 if(active instanceof HTMLTextAreaElement||active instanceof HTMLInputElement){active.select();return true;}
 return false;
}
window.nativeSelectAllForKeyboard=nativeSelectAllForKeyboard;
const editorMacros={
 allowbreak:{def:'\\hspace{0em}',args:0,expand:false},
 dots:{def:'\\ldots',args:0,expand:false},
 // Keep both arguments for the native parser, which accepts only a
 // formula-wide \arraycolsep. MathLive does not execute TeX assignments.
 setlength:{def:'\\hspace{0em}',args:2,expand:false},
 mtcmyk:{def:'#5',args:5,expand:false},
 mtspace:{def:'\\hspace{0.16em}',args:1,expand:false},
 mtpartition:{def:'#3',args:3,expand:false},
 iddots:{def:'\\unicode{"22F0}',args:0,expand:false},
 wedgeq:{def:'\\unicode{"2259}',args:0,expand:false},
 vardiamondsuit:{def:'\\unicode{"2666}',args:0,expand:false},
 varheartsuit:{def:'\\unicode{"2665}',args:0,expand:false},
 Digamma:{def:'\\unicode{"03DC}',args:0,expand:false},
 eltab:{def:'\\hspace{1em}',args:0,expand:false,captureSelection:true},
 sfrac:{def:'{}^{#1}\\! /\\! {}_{#2}',args:2,expand:false},
 sout:{def:'\\enclose{horizontalstrike}{#1}',args:1,expand:false},
 underbracket:{def:'\\underset{\\unicode{"23B5}}{#1}',args:1,expand:false},
 overbracket:{def:'\\overset{\\unicode{"23B4}}{#1}',args:1,expand:false}
 ,bra:{def:'\\left\\langle#1\\right|',args:1,expand:false}
 ,ket:{def:'\\left|#1\\right\\rangle',args:1,expand:false}
 ,braket:{def:'\\left\\langle#1\\right\\rangle',args:1,expand:false}
 ,eqqcolon:{def:'\\unicode{"2255}',args:0,expand:false}
 ,mtdoublearrow:{def:'\\overset{#2}{\\underset{#3}{\\rightleftarrows}}',args:3,expand:false}
 ,mtmatrix:{def:'#4',args:4,expand:false}
 ,mtpile:{def:'#3',args:3,expand:false}
 ,mtmissing:{def:'\\square',args:5,expand:false}
 ,mtstix:{def:'#4',args:4,expand:false}
 ,mtslot:{def:'#2',args:2,expand:false}
 ,mtfont:{def:'#3',args:3,expand:false}
 ,underrightharpoon:{def:'\\underset{\\rightharpoonup}{#1}',args:1,expand:false}
 ,hline:{def:'\\hspace{0em}',args:0,expand:false}
};
mf.macros={...mf.macros,...window.prepareEquationMacros({...editorMacros,...window.equationCatalogMacros})};
window.resetMathLiveHistory=field=>{
 const mathfield=field._mathfield;
 if(!mathfield?.undoManager)return;
 mathfield.flushInlineShortcutBuffer?.();
 mathfield.stopCoalescingUndo?.();
 mathfield.undoManager.reset();
 mathfield.undoManager.snapshot();
};
window.installEquationMacroEditing(mf);
const pending=new Map();let sequence=0,revision=0,timer,valid=false,busy=false,source=null,selected=null,mode='rebuild';
const editorCompositions=new Set();let compositionCommitTimer,compositionCommitPending=false;
window.editorIsComposing=()=>editorCompositions.size>0||compositionCommitPending;
const EDITOR_TYPING_COOLDOWN_MS=600;
let lastEditorInputAt=-Infinity,typingThumbnailResumeTimer=null;
window.isEditorTypingActive=()=>!!window.editorIsComposing?.()||(Date.now()-lastEditorInputAt)<EDITOR_TYPING_COOLDOWN_MS;
window.scheduleWordThumbnailsAfterCooldown=()=>{
 clearTimeout(typingThumbnailResumeTimer);
 if(window.wordThumbnailsSuspended)return;
 const isBusy=(typeof validationRunning!=='undefined'&&!!validationRunning)||(typeof validationPending!=='undefined'&&!!validationPending)||(typeof busy!=='undefined'&&!!busy);
 const elapsed=Date.now()-lastEditorInputAt;
 const remaining=elapsed<EDITOR_TYPING_COOLDOWN_MS?EDITOR_TYPING_COOLDOWN_MS-elapsed:0;
 const delay=remaining>0?remaining:(isBusy?80:0);
 typingThumbnailResumeTimer=setTimeout(()=>{
  typingThumbnailResumeTimer=null;
  if(window.wordThumbnailsSuspended)return;
  const stillBusy=(typeof validationRunning!=='undefined'&&!!validationRunning)||(typeof validationPending!=='undefined'&&!!validationPending)||(typeof busy!=='undefined'&&!!busy);
  if(window.isEditorTypingActive?.()||stillBusy){
   window.scheduleWordThumbnailsAfterCooldown?.();
   return;
  }
  window.updateWordThumbnails?.();
  window.pptWorkspace?.resumeThumbnails?.();
  window.resumeFavoriteThumbnails?.();
 },delay);
};
window.resumeThumbnailsAfterValidation=()=>{
 if(window.isEditorTypingActive?.())return;
 window.wordThumbnailJob?.wake?.();
 if(typingThumbnailResumeTimer){
  clearTimeout(typingThumbnailResumeTimer);
  typingThumbnailResumeTimer=null;
  window.updateWordThumbnails?.();
  window.pptWorkspace?.resumeThumbnails?.();
 }
 window.resumeFavoriteThumbnails?.();
};
window.noteEditorTypingActivity=()=>{lastEditorInputAt=Date.now();if(window.updateWordThumbnails||window.pptWorkspace?.resumeThumbnails||window.resumeFavoriteThumbnails)window.scheduleWordThumbnailsAfterCooldown?.();};
var editorViewport;
window.sidebarPublisher=window.createSidebarPublisher?.((document,index)=>window.wordDocumentWorkspace?.revealBinding(document,index)??null);
let wordTicket=null,wordSaveQueued=false,wordOutcomeUnknown=false,wordNavigating=false,wordNavigationTimer;const idleWaiters=new Set();
let wordCommitRunning=null;
let editingRuler,editorHistory=[],editorHistoryIndex=-1,restoringHistory=false;
function rulerPatch(){return selected?.charactersOnly===true||editingRuler===undefined?{}:{ruler:editingRuler};}
// MathLive 0.111.1 adapter: same matrix model used by its own context menu.
function matrixContext(){const env=mf._mathfield?.model?.parentEnvironment;if(!env||!['array','matrix','pmatrix','bmatrix','Bmatrix','vmatrix','Vmatrix','cases'].includes(env.environmentName))return null;return {rows:env.rows.length,columns:env.rows.reduce((n,row)=>Math.max(n,row.length),0)};}
function historySnapshot(latex=mf.value,typography=window.desktopTypographyHistory?.()??null){return {latex,typography,ruler:editingRuler===undefined?null:editingRuler.map(t=>({...t})),selection:mf.selection};}
function rulersEqual(a,b){if(a===b)return true;if(!a||!b||a.length!==b.length)return false;for(let i=0;i<a.length;i++)if(a[i].position!==b[i].position||a[i].type!==b[i].type)return false;return true;}
function recordEditorHistory(latex=mf.value){
 if(restoringHistory)return;const old=editorHistory[editorHistoryIndex],ruler=editingRuler===undefined?null:editingRuler;
 const typography=window.desktopTypographyHistory?.()??null;
 if(old&&old.latex===latex&&rulersEqual(old.ruler,ruler)&&
    (old.typography===typography||JSON.stringify(old.typography)===JSON.stringify(typography)))return;
 const next=historySnapshot(latex,typography);
 editorHistory.splice(editorHistoryIndex+1);editorHistory.push(next);if(editorHistory.length>150)editorHistory.shift();editorHistoryIndex=editorHistory.length-1;
}
window.initializeTypographyHistory=()=>{
 const typography=window.desktopTypographyHistory?.();
 if(typography)for(const entry of editorHistory)entry.typography??=typography;
};
window.resetEditorHistory=()=>{window.canvasShortcuts?.cancel();window.noteLatexPasteEdit?.();window.resetMathLiveHistory?.(mf);editorHistory=[];editorHistoryIndex=-1;recordEditorHistory();};
function canMoveEditorHistory(redo=false){
 if(mf.readOnly||window.editorIsComposing?.())return false;
 const index=editorHistoryIndex+(redo?1:-1);
 return index>=0&&index<editorHistory.length;
}
function editorUndo(redo=false){
 if(!canMoveEditorHistory(redo))return false;
 editorHistoryIndex+=redo?1:-1;
 const saved=editorHistory[editorHistoryIndex];
 restoringHistory=true;
 try{
  editingRuler=saved.ruler===null?undefined:saved.ruler.map(t=>({...t}));
  window.resetEquationTypingStyle?.();
  if(mf.value!==saved.latex)mf.value=saved.latex;
  if(saved.selection)mf.selection=saved.selection;
  window.restoreTypographyHistory?.(saved.typography);
  window.resetMathLiveHistory?.(mf);
  changed();
 }finally{restoringHistory=false;}
 if(document.activeElement!==$('latex'))mf.focus();
 return true;
}
function webTextFocused(){
 const active=document.activeElement;
 return active===$('latex')||!!active?.matches?.('#character-editor input');
}
function handleEditorHistoryKey(event){
 if(!(event.metaKey||event.ctrlKey)||event.altKey||event.isComposing||window.editorIsComposing?.()||webTextFocused())return;
 const key=event.code||event.key.toLowerCase();
 const redoY=(key==='KeyY'||key==='y')&&(event.ctrlKey||event.shiftKey);
 if(!redoY&&key!=='KeyZ'&&key!=='z')return;
 event.preventDefault();event.stopImmediatePropagation();editorUndo(redoY||event.shiftKey);
}
function editSelection(edit,...args){
 if(busy||wordNavigating||selected?.error||mode==='characters'||mf.closest('.editor-card')?.inert)return false;
 const selection=mf.selection;
 // insert() can dispatch input synchronously, advancing the shared index.
 const previous=editorHistory[editorHistoryIndex];
 if(!edit(mf,...args))return false;
 window.resetMathLiveHistory(mf);
 // A drag alone doesn't create a history entry. Restore that precise range
 // on Undo, including when it was selected after the last keystroke.
 if(previous)previous.selection=selection;
 mf.focus();
 changed('immediate',{typing:false});
 return true;
}
function applySelectionStyle(style){return editSelection(window.applyEquationSelectionStyle,style);}
function applySelectionColor(hexOrNull){return editSelection(window.applyEquationSelectionColor,hexOrNull);}
window.nativeReply=({id,result})=>{
 const request=pending.get(id);if(!request)return;
 pending.delete(id);
 if(!result)return request.reject(Error('Invalid editor bridge reply'));
 if(result.ok)return request.resolve(result.data);
 if(result.cancelled)return request.resolve(null);
 const detail=result.formulaMessages?.[window.workbenchEnglish?'en':'zh']??result.error;
 request.reject(Object.assign(Error(detail),{formulaIssue:result.formulaIssue,formulaMessages:result.formulaMessages,
  previewFailure:result.previewFailure===true,submissionState:result.submissionState}));
};
function rejectPendingNativeRequests(error){
 const outstanding=[...pending.values()];pending.clear();
 for(const request of outstanding)request.reject(error);
}
function postNativeMessage(body){
 try{window.webkit.messageHandlers.native.postMessage(body);}
 catch(error){
  if(error?.name==='DataCloneError'&&body.id){
   const request=pending.get(body.id);pending.delete(body.id);request?.reject(error);
  }else rejectPendingNativeRequests(error);
  throw error;
 }
}
window.addEventListener?.('pagehide',()=>rejectPendingNativeRequests(Error('Editor bridge closed')));
function native(action,payload={}){
 // The existing Save Copy button uses "edit". All three file-copy routes
 // and Word updates must use the preference at submission time.
 if(action==='edit'||action==='save'||action==='saveBatch'||action==='wordSessionSave'&&source?.host!=='powerpoint'){
  payload={...payload,compactInline:Boolean(window.getCompactInlineBox?.()??true)};
 }
 const request=new Promise((resolve,reject)=>{
  const id=String(++sequence);pending.set(id,{resolve,reject});postNativeMessage({id,action,payload});
 });
 if(action!=='confirmWordSessionSwitch'||payload.restore)return request;
 return request.then(async answer=>{
  if(!answer?.discard||!answer.backupRequired)return answer;
  return await window.backupBeforeReplacement?.()?answer:{discard:false,backupFailed:true};
 });
}
window.wordDocumentWorkspace=window.createWordDocumentWorkspace?.({
 native,now:()=>Date.now(),pause:ms=>new Promise(resolve=>setTimeout(resolve,ms)),message,
 numberingMetadata:documents=>{
  if(!source?.documentIdentity)return;
  const document=documents.find(item=>item.identity===source.documentIdentity);
  if(!document)return;
  if(Number.isSafeInteger(document.numberingRevision)&&document.numberingRevision!==source.liveNumberingRevision){
   source.liveNumberingRevision=document.numberingRevision;
   window.updateWordThumbnails?.();
  }
  if(Number.isSafeInteger(document.numberingRevision)&&Number.isSafeInteger(source.documentNumberingRevision)){
   const stale=!!source.numberingReadbackPending||document.numberingRevision!==source.documentNumberingRevision;
   if(stale!==!!source.numberingRefreshNeeded){
    source.numberingRefreshNeeded=stale;
    if(stale&&!source.insertion&&wordSessionChanged())message('Word 中的编号已更新；当前草稿已保留。结束当前编辑后会重新读取编号。');
    requestWorkbenchSync();
   }
  }
  if(typeof document.numberFormat!=='string'||document.numberFormat===source.documentNumberFormat)return;
  source.documentNumberFormat=document.numberFormat;
  // Existing equations keep their own format. A clean insertion inherits an
  // external default change, while a user-edited format remains a draft.
  if(source.insertion&&!source.insertionDraftFormat&&!busy&&!wordSaveQueued&&!wordOutcomeUnknown&&$('layout-format').value===source.insertionLayout.numberFormat){
   source.insertionLayout={...source.insertionLayout,numberFormat:document.numberFormat};$('layout-format').value=document.numberFormat;window.markWorkbenchDirty?.('layout');
  }
  requestWorkbenchSync();
 },
 empty:()=>{if(!wordTicket)resetNewFormula();},
 captureInsertionDraft:()=>{
  if(selected?.error)return null;
  const latex=mf.value,keepTypography=!!latex.trim()||window.desktopTypographyChanged?.();
  const layout=wordLayout(),baseline=standaloneLayoutBaseline();
  const numbering=Object.fromEntries(['numberFormat','chapter','section'].filter(key=>layout[key]!==baseline[key]).map(key=>[key,layout[key]]));
  if(!keepTypography&&!editingRuler?.length&&!Object.keys(numbering).length&&layout.mode===baseline.mode)return null;
  return {latex,ruler:editingRuler,typography:keepTypography?(window.desktopTypographySnapshot?.()??window.desktopTypographyPatch?.()):undefined,numbering};
 },
 state:()=>{
  return {source,wordTicket,selectedIndex:selected?.index,busy:busy||wordNavigating||!!window.pptWorkspace?.pending||!!wordCommitRunning||!!window.wordLive?.inFlight||!!window.wordNumberingSaveWaiting||!!window.wordSaveInFlight||!!window.editorIsComposing?.(),outcomeUnknown:wordOutcomeUnknown,draftChanged:wordTicket?wordSessionChanged():window.hasRecoverableDraft?.()===true};
 },
 changed:()=>{window.updateWordThumbnails?.();renderObjects(false);controls();},
 draftKey:editorDraftKey,
 detach:detachOfficeSession
});
window.pptWorkspace=window.createPowerPointWorkspace?.({
 native,now:()=>Date.now(),message,
 isTypingActive:()=>!!window.isEditorTypingActive?.()||(typeof validationRunning!=='undefined'&&!!validationRunning)||(typeof validationPending!=='undefined'&&!!validationPending),
 state:()=>{
  return {source,wordTicket,selectedIndex:selected?.index,draftRevision:editorDraftKey(),busy:busy||wordNavigating||!!window.wordDocumentWorkspace?.pending||!!wordCommitRunning||!!window.wordLive?.inFlight||!!window.wordNumberingSaveWaiting||!!window.wordSaveInFlight||!!window.editorIsComposing?.(),outcomeUnknown:wordOutcomeUnknown,draftChanged:wordTicket?wordSessionChanged():window.hasRecoverableDraft?.()===true};
 },
 changed:()=>{renderObjects(false);controls();},
 retireDeck:deck=>{if(source===deck&&!wordTicket)source=null;},
 invalidateSidebar:(deck,indices,options)=>{window.sidebarPublisher?.invalidate(deck,indices,options);if(!options?.thumbnail)window.markWorkbenchDirty?.('sidebar');requestWorkbenchSync();},
 showDeck:(deck,{refreshing=false}={})=>{
  if(refreshing){source=deck;renderObjects();controls();return;}
  retireStandaloneDraft();
  window.wordDocumentWorkspace?.clearUnavailable?.();
  source=deck;selected=null;mode='rebuild';editingRuler=undefined;
  mf.value='';$('latex').value='';window.desktopTypographyNew?.();window.resetEditorHistory?.();
  mf.readOnly=false;$('latex').readOnly=false;$('source-panel').hidden=true;$('save-edit').hidden=true;$('arrange-source').hidden=true;
  $('word-session-actions').hidden=true;$('export').hidden=false;
  $('title').textContent=window.workbenchEnglish?'PowerPoint Presentation':'PowerPoint 演示文稿';
  $('subtitle').textContent=window.workbenchEnglish?'Click an equation in the sidebar to edit it live in PowerPoint.':'点击左侧公式列表中的任意公式，即可在 PowerPoint 中实时编辑。';
  loadObjectLayout({});renderModes();renderObjects();changed(true,{typing:false});window.scheduleWordThumbnailsAfterCooldown?.();
 },
 detach:detachOfficeSession
});
async function detachOfficeSession({preserveDraft=false,current=()=>true}={}){
 const blocked=()=>busy||wordSaveQueued||wordOutcomeUnknown||window.wordSaveInFlight||window.editorIsComposing?.();
 if(blocked())return false;
 const ticket=wordTicket,owner=source;
 if(!ticket&&!owner)return true;
 const before=editorDraftKey();
 const endedHost=owner?.host==='powerpoint'?'powerpoint':'word';
 const wasClean=!preserveDraft&&!(ticket?wordSessionChanged():window.hasRecoverableDraft?.());
 const previousGeneration=window.wordSessionGeneration??0;
 // A character preview publishes decoded LaTeX. Let it finish before releasing
 // the old ticket, and check again for input already queued when we froze it.
 const unchanged=()=>previousGeneration===(window.wordSessionGeneration??0)&&source===owner&&wordTicket===ticket&&
  current()&&!blocked()&&before===editorDraftKey();
 if(mode==='characters'&&validationRunning)await validationRunning;
 if(!unchanged())return false;
 // Cancellation deletes both Word paths. Even a clean editor can receive
 // queued input while the reply is in flight. Pin just this OLE, at index 0.
 let base;
 if(ticket&&mode==='characters'){
  base=await window.draftRecovery?.stageCharacterDraft?.();
  if(!unchanged()||validationRunning)return false;
  if(!base?.recoveredDraft||!base.path||base.path===owner.path||base.path===owner.activePath||
     base.objects?.length!==1||base.objects[0].nativeSha256!==selected.nativeSha256)
   throw Error(window.workbenchEnglish?'Could not preserve the current equation.':'未能保留当前公式，已停止切换。');
  owner.characterDraft=base;
 }
 const generation=window.wordSessionGeneration=previousGeneration+1;
 if(endedHost!=='powerpoint')window.wordDocumentWorkspace?.remember(owner);
 if(ticket){
  try{await native('wordSessionCancel',{ticket});}
  catch(error){
   if(error.message!=='Unknown or expired native session'){
    if(base)delete owner.characterDraft;
    throw error;
   }
  }
 }
 if(generation!==window.wordSessionGeneration||wordTicket!==ticket)return false;
 wordTicket=null;window.wordDetachedCleanBaseline=null;
 await syncSidebar(true,false,true,ticket,endedHost);
 if(mode==='characters'&&validationRunning)await validationRunning;
 if(generation!==window.wordSessionGeneration||source!==owner||wordTicket)return false;
 const interrupted=!current()||blocked()||before!==editorDraftKey();
 if(interrupted&&base){
  source=base;selected=base.objects[0];selected.editorBaseline=selected.latex;
  // A live host can leave the placement unknown or the counters blank.
  // Keep usable layout values, and enable standalone controls for export.
  const layout=wordLayout();
  selected.layout={mode:layout.mode==='unknown'?'inline':layout.mode,numberFormat:layout.numberFormat||'(#E1)',
   chapter:layout.chapter||1,section:layout.section||1};
  loadObjectLayout(selected);
  window.wordDocumentWorkspace?.clearUnavailable();
  $('word-session-actions').hidden=true;$('export').hidden=false;
  $('title').textContent=window.workbenchEnglish?'Recovered equation':'恢复的公式草稿';
  $('subtitle').textContent=window.workbenchEnglish?'Edit or export this independent draft.':'可继续编辑或导出这条独立草稿。';
  await validate();
  if(generation!==window.wordSessionGeneration||source!==base||wordTicket)return false;
  await window.nativeFlushDraft();
  if(generation!==window.wordSessionGeneration||source!==base||wordTicket)return false;
  message(window.workbenchEnglish?'Switch stopped. Your draft was kept.':'已停止切换，当前草稿已保留。');
  renderObjects();controls();return false;
 }
 source=null;selected=null;mode='rebuild';if(!preserveDraft&&!interrupted)editingRuler=undefined;
 if(wasClean&&!interrupted)window.wordDetachedCleanBaseline={latex:mf.value,typography:JSON.stringify(window.desktopTypographyPatch?.()??null),ruler:JSON.stringify(editingRuler??[]),layout:wordLayout()};
 mf.readOnly=false;$('latex').readOnly=false;
 const keepSessionBar=!interrupted&&(window.wordDocumentWorkspace?.switching||window.pptWorkspace?.switching)&&!$('word-session-actions').hidden;
 if(!keepSessionBar){$('source-panel').hidden=true;$('word-session-actions').hidden=true;}
 $('save-edit').hidden=true;$('arrange-source').hidden=true;$('export').hidden=keepSessionBar;
 renderModes();changed(true,{typing:interrupted||preserveDraft});return !interrupted;
}
function formulaKey(){return JSON.stringify([mf.value,editingRuler,source?.path??null,selected?.index??null,selected?.nativeSha256??null,selected?.error??null,mode,mode==='characters'?[...$('character-editor').querySelectorAll('input')].map(e=>[e.dataset.offset,e.value]):[]]);}
// Validation also increments revision, even when the user hasn't edited.
function editorDraftKey(){
 return JSON.stringify([formulaKey(),wordLayout(),window.desktopTypographyPatch?.(),selected?.editorNumberingRequested]);
}
function standaloneLayoutBaseline(){
 if(!wordTicket&&selected&&!selected.error)return {
  mode:selected.layout?.mode||'inline',numberFormat:selected.editorNumberFormatBaseline??selected.layout?.numberFormat??'(#E1)',
  chapter:Number(selected.editorCounterBaseline?.chapter??selected.layout?.chapter??1),section:Number(selected.editorCounterBaseline?.section??selected.layout?.section??1)
 };
 return (!wordTicket&&!selected?window.wordDetachedCleanBaseline?.layout:null)??{mode:'inline',numberFormat:'(#E1)',chapter:1,section:1};
}
window.nativeResumeWordDocument=wordRunning=>window.wordDocumentWorkspace?.resume(wordRunning!==false);
window.nativeRecheckWordAutoFollow=()=>window.wordDocumentWorkspace?.recheckAutoFollow();
window.nativeSyncWordWorkspace=async()=>{
 void window.pptWorkspace?.refreshList?.();
 if(source?.host==='powerpoint')return false;
 if(window.wordWorkspaceSyncFlight)return window.wordWorkspaceSyncFlight;
 window.wordWorkspaceSyncFlight=(async()=>{
  const followed=await window.wordDocumentWorkspace?.syncCurrent();
  if((source?.numberingRefreshNeeded||source?.documentLoadFailed)&&wordTicket&&!source.insertion&&source.hasDocumentContext&&!source.documentLoading&&!busy&&!wordNavigating&&!wordOutcomeUnknown&&!wordCommitRunning&&!window.wordDocumentWorkspace?.pending&&!window.wordDocumentWorkspace?.revealing&&!wordSessionChanged()){
   const document=source,index=selected?.index;if(!Number.isInteger(index))return followed;
   // Preserve the old rows as stale until a verified replacement arrives.
   // Retry with bounded backoff instead of giving up permanently or polling Word every second.
   const position=document.documentPosition??index,revision=document.liveNumberingRevision??document.documentNumberingRevision;
   const now=Date.now(),attempted=window.numberingRefreshAttempt;
   const sameAttempt=attempted?.identity===document.documentIdentity&&attempted.revision===revision&&attempted.position===position;
   const count=sameAttempt?(attempted.count??1):0;
   if(sameAttempt&&(count>=3||now<(attempted.nextRetryAt??Infinity)))return followed;
   const nextCount=count+1,delays=[5000,15000];
   window.numberingRefreshAttempt={identity:document.documentIdentity,revision,position,count:nextCount,nextRetryAt:nextCount>=3?Infinity:now+delays[Math.min(nextCount-1,delays.length-1)]};
   const refreshed=await window.wordDocumentWorkspace.select(index,{reload:true,fallbackToDocument:true});
   return refreshed||followed;
  }
  return followed;
 })().finally(()=>{window.wordWorkspaceSyncFlight=null;});
 return window.wordWorkspaceSyncFlight;
};
window.nativeRefreshWordWorkspace=()=>{
 if(source?.host==='powerpoint')return false;
 window.numberingRefreshAttempt=null;
 const workspace=window.wordDocumentWorkspace;
 if(wordTicket&&source&&!source.insertion&&!source.hasDocumentContext){
  return window.nativeRebindWordDocument();
 }
 if(wordTicket&&source?.documentLoadFailed){
  if(source.documentLoadRetryInPlace){
   source.documentLoadFailed=false;source.documentLoadRetryInPlace=false;source.documentLoading=true;requestWorkbenchSync();
   source.documentReady=loadWordDocument(wordTicket,source);
   return true;
  }
  if(!source.insertion&&selected){
   if(wordSessionChanged()){message('当前公式有未保存的修改。更新或取消后可重新读取全文编号。',true);return false;}
   return workspace?.select(selected.index,{reload:true,fallbackToDocument:true});
  }
 }
 return workspace?.refreshCurrent();
};
window.nativeRebindWordDocument=()=>rebindWordDocument();
window.nativeRetryWordDocumentRead=()=>wordTicket&&source&&source.host!=='powerpoint'&&!source.insertion&&!source.hasDocumentContext?window.nativeRebindWordDocument():wordTicket&&source?.documentLoadFailed?window.nativeRefreshWordWorkspace():window.wordDocumentWorkspace?.retryRead();
window.nativeSwitchWordDocument=()=>window.wordDocumentWorkspace?.switchToCurrent();
window.nativeChooseWordDocument=identity=>{window.pptWorkspace?.invalidateCapture?.();return window.wordDocumentWorkspace?.chooseDocument(identity);};
window.nativeChoosePowerPointPresentation=identity=>window.pptWorkspace?.openPresentation(identity);
window.nativeRefreshPowerPointPresentation=()=>window.pptWorkspace?.refreshCurrentPresentation();
window.nativeRevealWordFormula=async (index,documentIdentity,revealToken)=>{
 window.cancelWordBackgroundThumbnail?.();
 return window.wordDocumentWorkspace?.reveal(index,documentIdentity,revealToken);
};
window.nativeRefreshWordDocumentList=async()=>{
 const [wordOk]=await Promise.all([window.wordDocumentWorkspace?.refreshList?.(),window.pptWorkspace?.refreshList?.()]);
 return wordOk??true;
};
function sourceEditMode(){return mode==='rebuild'&&selected&&mf.value===selected.editorBaseline?'characters':mode;}
function wordSourceUnavailable(){return source?.host!=='powerpoint'&&!!window.wordDocumentWorkspace?.wordDocumentUnavailable&&(!!source||!!wordTicket);}
function message(text,error=false){$('message').textContent=text;$('message').classList.toggle('error',error);requestWorkbenchSync();}
function status(title,detail,error=false,bytes='',warning=false){if($('status-title').textContent!==title)$('status-title').textContent=title;if($('status-detail').textContent!==detail)$('status-detail').textContent=detail;$('native-status').classList.toggle('error',error);$('native-status').classList.toggle('warning',warning);if($('native-bytes').textContent!==bytes)$('native-bytes').textContent=bytes;requestWorkbenchSync();}
// A typography-only check must not flash the export controls off and on. A
// click can wait for that check, but may never submit the previous preferences.
let validationRunning=null,validationRequested=false,validationPending=false,validatedFormulaKey=null;
function exportAvailable(){return !window.editorIsComposing?.()&&(valid||validationPending&&validatedFormulaKey!==null&&formulaKey()===validatedFormulaKey);}
function controls(){const fallback=window.editorPreviewFallback;if(fallback&&!fallback.current()){window.editorPreviewFallback=null;void window.desktopStoredPreview?.(null);}const pending=wordNavigating||!!window.wordDocumentWorkspace?.pending||!!window.pptWorkspace?.pending,blocked=busy||pending||wordSourceUnavailable()||!exportAvailable();const disable=(id,value)=>{const el=$(id);if(el.disabled!==value)el.disabled=value;};for(const id of ['export','save-edit','copy-png','arrange-source'])disable(id,blocked);disable('word-session-save',blocked||!!window.wordLive?.inFlight||wordOutcomeUnknown||!!window.wordNumberingSaveWaiting);disable('copy-latex',busy||pending||!(selected?.error?$('latex').value:mf.value).trim());const card=document.querySelector('.editor-card'),inert=busy&&!window.documentPreflightEditing||pending&&!window.wordDocumentWorkspace?.resumingEdit&&!window.pptWorkspace?.backgroundRefreshing;if(card.inert!==inert)card.inert=inert;window.syncWordEditorControls?.();window.editorStructure?.refresh();requestWorkbenchSync();}
// Keep the button's intrinsic label and width stable. The underline follows
// actual checkpoints, including receipt recovery after a transport failure.
window.setWordWriteStage=stage=>{
 const button=$('word-session-save');
 if(!button?.dataset)return;
 if(!stage){
  delete button.dataset.writeStage;
  button.removeAttribute?.('aria-busy');
  return;
 }
 button.dataset.writeStage=stage;
 button.setAttribute?.('aria-busy','true');
 if(stage==='check')message(window.workbenchEnglish?'Checking the equation…':'正在检查公式…');
 if(stage==='submit'){
  const host=source?.host==='powerpoint'?'PowerPoint':'Word';
  message(window.workbenchEnglish?`Sending to ${host}…`:`正在提交到 ${host}…`);
 }
};
window.syncWordEditorControls=()=>{
 const english=!!window.workbenchEnglish,blocked=busy||wordNavigating||!!window.wordDocumentWorkspace?.pending&&!window.wordDocumentWorkspace?.resumingEdit||!!window.pptWorkspace?.pending,unavailable=wordSourceUnavailable(),powerpoint=source?.host==='powerpoint';
 const preview=$('desktop-font-preview');
 const preparing=!!(typeof validationPending!=='undefined'&&validationPending||wordNavigating||window.wordDocumentWorkspace?.switching||window.pptWorkspace?.switching);
 if(preview?.getAttribute?.('aria-busy')!==String(preparing))preview?.setAttribute?.('aria-busy',String(preparing));
 const characters=$('character-editor');
 if(characters.inert!==blocked){
  characters.inert=blocked;
  if(selected?.characters)for(const input of characters.querySelectorAll('input'))input.readOnly=blocked;
 }
 const cancel=english?(wordOutcomeUnknown?'Close':'Cancel'):(wordOutcomeUnknown?'关闭':'取消');
 const save=english?(source?.insertion?(powerpoint?'Finish and Insert':'Finish and insert'):(powerpoint?'Update Equation':'Update equation')):(source?.insertion?'完成并插入':'更新公式');
 const switching=!!(window.wordDocumentWorkspace?.switching||window.pptWorkspace?.switching);
 const keepSessionBar=switching&&!$('word-session-actions').hidden;
 const set=(el,key,value)=>{if(el&&el[key]!==value)el[key]=value;};
 const aria=(el,label)=>{if(el&&el.getAttribute?.('aria-label')!==label)el.setAttribute('aria-label',label);};
 set($('source-panel'),'hidden',!selected&&!wordTicket&&!keepSessionBar);
 set($('word-session-actions'),'hidden',!wordTicket&&!source?.liveContent&&!keepSessionBar);
 set($('word-session-cancel'),'disabled',blocked||!!window.wordLive?.inFlight);
 for(const [id,label] of [['word-session-cancel',cancel],['word-session-save',save]]){
  const button=$(id);set(button,'textContent',label);aria(button,label);
 }
 for(const id of ['mode-rebuild','mode-characters'])set($(id),'disabled',blocked||unavailable||!selected||!!selected.error||wordOutcomeUnknown||(id==='mode-rebuild'&&selected.charactersOnly===true));
 set($('word-preview-title'),'textContent',powerpoint?(english?'PowerPoint preview':'PowerPoint 排版预览'):(english?'Word preview':'Word 排版预览'));
 if(typeof document!=='undefined')set(document.body?.dataset,'nativeHost',powerpoint?'powerpoint':'word');
 aria($('desktop-font-preview'),powerpoint?(english?'PowerPoint preview, scrollable when zoomed':'PowerPoint 排版预览，放大后可滚动'):(english?'Word preview, scrollable when zoomed':'Word 排版预览，放大后可滚动'));
 if(powerpoint&&wordTicket){
  set($('title'),'textContent',source?.insertion?(english?'New PowerPoint Equation':'新建 PowerPoint 公式'):(english?'Edit PowerPoint Equation':'编辑 PowerPoint 中的原生公式'));
  set($('subtitle'),'textContent',source?.insertion?(english?'Type or paste an equation to insert it into the current slide. Canceling leaves the presentation unchanged.':'输入或粘贴公式，完成后插入当前幻灯片；取消不会修改演示文稿。'):(english?'Edit and click Update Equation, or cancel to keep the original PowerPoint equation.':'编辑后点击更新公式；也可以取消并保留 PowerPoint 原公式。'));
 }
};
async function ensureValid(){if(window.editorIsComposing?.())throw Error('请先完成输入法组字');if(selected?.error)throw Error(window.readOnlyFormulaDetail(selected));clearTimeout(timer);if(!valid||validatedFormulaKey!==formulaKey())await validate();if(!valid||validatedFormulaKey!==formulaKey())throw Error('请先完成原生数据检查');}
window.readOnlyFormulaDetail=object=>window.workbenchEnglish
 ? object.formulaMessages?.en??'This equation is read-only to preserve its original MathType data.'
 : object.formulaMessages?.zh??'这条公式已设为只读，保留原始 MathType 数据。';
window.syncFormulaPreviewLanguage=()=>{
 const english=!!window.workbenchEnglish;
 if(selected?.error){
  status('当前公式只读',window.readOnlyFormulaDetail(selected),true);
  $('word-preview-placeholder').textContent=english?'Preview unavailable for this equation.':'这条公式暂无可用预览。';
 }else if(window.editorPreviewFallback?.displayed&&window.editorPreviewFallback.current()){
  status('未能预览',english?'Could not generate a new preview. Showing the available preview.':'无法生成新预览，当前显示已有预览。',true);
 }
};
window.refreshFallbackPreview=async object=>{
 if(object!==selected)return;
 if(object.error){await window.desktopStoredPreview?.(object.image,()=>selected===object&&!!object.error);return;}
 const fallback=window.editorPreviewFallback;
 if(fallback?.object!==object||!object.image||!fallback.current())return;
 const displayed=await window.desktopStoredPreview?.(object.image,fallback.current);
 if(displayed&&fallback.current()){
  fallback.displayed=true;
  window.syncFormulaPreviewLanguage();
 }
};
function showUnavailableFormula(){
 clearTimeout(timer);revision++;validationRequested=false;validationPending=false;validatedFormulaKey=null;valid=false;
 mf.readOnly=true;$('latex').value=selected.formulaIssue?selected.latex??'':'';$('latex').readOnly=true;
 if(window.desktopStoredPreview)void window.refreshFallbackPreview(selected);else window.desktopFontPreview?.(null);
 editorViewport?.refresh();window.syncFormulaPreviewLanguage();controls();
}
async function validate(){
 const incoming=arguments[0]?.incoming;
 if(!incoming)return validateEditor();
 // An automatic capture starts with the unchanged native owner. Keep the
 // editor, its draft and its sidebar untouched while checking that owner.
 const object=incoming.objects[incoming.activeIndex??0];
 if(!object||object.error||!object.latex?.trim())return {publish:()=>validateEditor()};
 const preview=await editPreview(incoming,object,'characters',object.latex,{},null,object.ruler)
  .then(result=>({result}),error=>({error}));
 // Detaching a clean editor can leave a debounced check of its old LaTeX.
 // Don't let it replace this preview or start a second check after binding.
 clearTimeout(timer);
 if(validationRunning)await validationRunning;
 const rev=revision;
 // Decode offscreen. Only the accepted foreground owner may publish it.
 const commit=!preview.error&&await window.desktopPrepareFontPreview?.(preview.result.svg);
 return {
  publish(){if(commit)preview.displayed=commit();return validateEditor(preview);},
  discard(){if(rev===revision&&validationPending)timer=setTimeout(validate,0);}
 };
}
function editPreview(document,object,editMode,latex,replacements,typography,ruler){
 const singlePath=document.characterDraft?.path??(document.savedCatalogue&&object.index===document.activeIndex?document.activePath:null);
 const binding=document.liveContent
  ?{savedNativeBase64:document.savedNativeBase64,sourceSha256:object.nativeSha256}
  :{input:singlePath??document.path,sourceSha256:document.fileCopyGeneration?document.sourceSha256:undefined};
 const word=document.hasDocumentContext&&document.host!=='powerpoint'&&document.fileCopyGeneration==null;
 return native('editPreview',{previewOnly:true,...binding,captureUndo:!!word,...word?{documentIdentity:document.documentIdentity,
  selection:document.documentLoading===true,compactInline:Boolean(window.getCompactInlineBox?.()??true)}:{},
  index:singlePath?0:object.index,mode:editMode,latex,replacements,typography,...ruler!=null?{ruler}:{}});
}
async function validateEditor(prepared=null){
 if(wordNavigating||window.editorIsComposing?.())return;
 if(selected?.error){showUnavailableFormula();return;}
 validationRequested=true;validationPending=true;
 if(validationRunning)return validationRunning;
 validationRunning=(async()=>{
  while(validationRequested){
   validationRequested=false;window.editorPreviewFallback=null;const rev=++revision,latex=mf.value,key=formulaKey();
   syncLatexSource(latex);
   valid=false;controls();
   if(!latex.trim()){validationPending=false;validatedFormulaKey=null;window.desktopFontPreview?.(null);controls();status('公式为空','先输入公式或选择模板。');continue;}
   const editSource=source&&selected&&!window.wordDocumentWorkspace?.wordDocumentUnavailable;
   const characterEdit=editSource&&mode==='characters';
   try{
    const first=prepared;prepared=null;
    if(first?.error)throw first.error;
    let r=first?.result;
    if(!first){
     const patch=window.desktopTypographyPatch?.();
     r=editSource?await editPreview(source,selected,sourceEditMode(),latex,Object.fromEntries([...$('character-editor').querySelectorAll('input')].map(e=>[e.dataset.offset,e.value])),patch,editingRuler)
      :await native('validate',{previewOnly:true,latex,typography:patch,...rulerPatch(),
       ...source?.insertion&&source.host!=='powerpoint'?{wordInsertion:true,input:source.activePath??source.path,
        layout:{...source.insertionLayout,...wordLayout()},compactInline:wordLayout().mode==='inline'&&(window.getCompactInlineBox?.()??true)===true}:{}});
    }
    if(rev!==revision)continue;
    // The previous image stays visible while the replacement decodes. Do not
    // let that older preview authorize insertion of the newly checked data.
    const displayed=first?first.displayed:await window.desktopFontPreview?.(r.svg,()=>rev===revision&&(!characterEdit||key===formulaKey()));
    if(rev!==revision)continue;
    if(characterEdit&&key!==formulaKey()){validationRequested=true;continue;}
    if(displayed===false)throw Object.assign(Error(window.workbenchEnglish?'The equation preview could not be displayed. Try again before saving.':'公式预览未能显示，请重试后再保存。'),{formulaIssue:{code:'native-preview'}});
    if(characterEdit){
     // The replacements are the input for this mode. Publish their decoded
     // LaTeX together with the preview, after confirming the source is current.
     mf.value=r.latex;
     (window.syncEquationEditorModel??window.syncEquationMacros)?.(mf);
     $('latex').value=mf.value;
     window.nativeRefreshEditorSurface?.();
    }
    valid=true;validationPending=false;validatedFormulaKey=characterEdit?formulaKey():key;window.wordLive?.validated(r.nativeSha256);
    const bytes=r.nativeBytes?r.nativeBytes+' B':'';
    if(r.warnings?.length)status('原公式含未映射字符',r.warnings.join(' '),false,bytes,true);
    else if(characterEdit)status('原生字符修改检查通过','保存时只替换对应字符字节，原公式结构和样式保留。');
    else status('原生 MathType 数据检查通过','可导出 Equation.DSMT4 对象，包含 Equation Native 数据。',false,bytes);
   }catch(e){
    if(rev!==revision)continue;
    validationPending=false;validatedFormulaKey=null;
    if(e.previewFailure||e.formulaIssue?.code==='native-preview'){
     status('未能预览',e.message,true);window.desktopFontPreview?.(null);
     const object=selected;
     if(editSource&&latex===object.editorBaseline&&!window.desktopTypographyPatch?.()&&
        JSON.stringify(editingRuler??[])===JSON.stringify(object.ruler??[])&&
        [...$('character-editor').querySelectorAll('input')].every(input=>
         input.value===object.characters?.find(character=>character.offset===Number(input.dataset.offset))?.char)){
      const current=()=>rev===revision&&selected===object&&key===formulaKey()&&!wordSourceUnavailable();
      window.editorPreviewFallback={object,current,displayed:false};
      void window.refreshFallbackPreview?.(object);
     }
    }else if(characterEdit)status('字符暂不能这样替换',e.message,true);
    else{status('此结构暂不能写入原生 MathType',e.formulaIssue?e.message:'可以继续编辑；导出已阻止。'+e.message,true);window.desktopFontPreview?.(null);}
   }
   controls();
  }
 })();
 try{await validationRunning;}finally{validationRunning=null;if(!validationPending)window.resumeThumbnailsAfterValidation?.();}
}
// While editing source, preserve spaces, the insertion point and the browser's
// native undo buffer even when a validation request finishes asynchronously.
function syncLatexSource(latex=mf.value,force=false){
 const sourceField=$('latex');
 if(!force&&typeof document!=='undefined'&&document.activeElement===sourceField)return;
 if(!window.editorIsComposing?.()&&sourceField.value!==latex)sourceField.value=latex;
}
// Initial typography setup must not start the typing cooldown.
function changed(scheduleValidation=true,{typing=!!(mf.value||selected||$('latex').value),modelSynced=false}={}){if(typing)window.noteEditorTypingActivity?.();window.cancelWordBackgroundThumbnail?.();if(window.editorIsComposing?.())return;if(selected?.error){showUnavailableFormula();return;}window.noteLatexPasteEdit?.();if(!modelSynced)(window.syncEquationEditorModel??window.syncEquationMacros)?.(mf);const latex=mf.value;recordEditorHistory(latex);window.wordLive?.edited();editorViewport?.refresh();clearTimeout(timer);revision++;if(document.activeElement!==$('latex')&&$('latex').value!==latex)$('latex').value=latex;valid=false;validationPending=true;controls();status('正在检查原生数据…','检查通过后即可导出 MathType 对象。');if(scheduleValidation){const delay=!latex.trim()||scheduleValidation==='immediate'?0:140;timer=setTimeout(validate,delay);}window.draftRecovery?.schedule();}
function beginEditorComposition(target){
 window.noteEditorTypingActivity?.();
 window.cancelWordBackgroundThumbnail?.();
 window.noteLatexPasteEdit?.();
 editorCompositions.add(target);window.wordLive?.composing();compositionCommitPending=false;clearTimeout(timer);clearTimeout(compositionCommitTimer);
 // Invalidate in-flight previews without rewriting either editor, macros,
 // selection, or history while the input method owns its marked text.
 revision++;validationRequested=false;validationPending=true;valid=false;controls();
}
function commitEditorInput(target,scheduleValidation=true){
 clearTimeout(compositionCommitTimer);compositionCommitPending=false;if(editorCompositions.size)return;
 if(target===$('latex'))mf.value=target.value;
 changed(scheduleValidation,{typing:true});
}
for(const target of [mf,$('latex')]){
 target.addEventListener('compositionstart',()=>beginEditorComposition(target));
 target.addEventListener('compositionend',()=>{
  editorCompositions.delete(target);
  // WebKit may deliver the final input after compositionend. Let that input
  // commit, or handle cancelled/unchanged compositions on the next task.
  clearTimeout(compositionCommitTimer);compositionCommitPending=true;compositionCommitTimer=setTimeout(()=>commitEditorInput(target),0);
 });
 target.addEventListener('input',(event={})=>{
  if(event.isComposing){if(!editorCompositions.has(target))beginEditorComposition(target);return;}
  if(editorCompositions.size)return;
  commitEditorInput(target);
 });
}
function clipboardHTMLText(html){
 const template=document.createElement('template');
 template.innerHTML=html;
 template.content.querySelectorAll('head,title,style,script').forEach(node=>node.remove());
 template.content.querySelectorAll('br,p,div,pre,li,tr').forEach(node=>node.after('\n'));
 return template.content.textContent.trim().replaceAll('\u00a0',' ');
}
const latexPasteTarget=$('latex');
let latexPasteEdits=0,latexPasteSelections=0,latexPasteNonce=0;
let latexPasteNotice;
window.noteLatexPasteEdit=()=>{latexPasteEdits++;};
const noteLatexPasteSelection=()=>{latexPasteSelections++;};
function showLatexPasteNotice(text){latexPasteNotice=text;message(text,true);}
// Selection events can be coalesced by the browser. Count the event even if
// the selection has already returned to the original range by delivery.
for(const event of ['select','selectionchange','blur','pointerdown'])latexPasteTarget.addEventListener(event,noteLatexPasteSelection);
latexPasteTarget.addEventListener('keydown',event=>{
 if(/^(?:Arrow\w+|Home|End|PageUp|PageDown)$/.test(event.key)||((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='a'))noteLatexPasteSelection();
});
async function pasteLatexSource(event){
 const target=event.currentTarget;
 if(!event.isTrusted||!event.cancelable||!window.webkit?.messageHandlers?.native)return;
 event.preventDefault();
 if(target.readOnly||window.editorIsComposing())return;
 // ClipboardEvent data is only valid during synchronous event dispatch.
 const fallback=event.clipboardData?.getData('text/plain')??'';
 const ticket=wordTicket,object=selected,generation=window.wordSessionGeneration??0;
 const nonce=++latexPasteNonce,edits=latexPasteEdits,selections=latexPasteSelections;
 const {value,selectionStart,selectionEnd,selectionDirection}=target;
 // Read the current system pasteboard on either Paste gesture. The web
 // process supplies its own representation, which can disagree with it.
 const snapshot=await native('readLatexPasteboard').catch(()=>null);
 if(nonce!==latexPasteNonce||edits!==latexPasteEdits||selections!==latexPasteSelections||
  target.readOnly||window.editorIsComposing()||document.activeElement!==target||
  wordTicket!==ticket||selected!==object||generation!==(window.wordSessionGeneration??0)||target.value!==value||
  target.selectionStart!==selectionStart||target.selectionEnd!==selectionEnd||target.selectionDirection!==selectionDirection)return;
 if(snapshot?.state==='ownerChanged'){
  showLatexPasteNotice(window.workbenchEnglish?'The clipboard changed while pasting. Paste again to use the latest copy.':'剪贴板在粘贴时发生变化，请重新粘贴。');
  return;
 }
 const clipboardText=snapshot?.state==='available'?(snapshot.text??(snapshot.html?clipboardHTMLText(snapshot.html):'')):'';
 const text=clipboardText||fallback;
 if(!text){
  showLatexPasteNotice(window.workbenchEnglish?'The clipboard contains no readable text.':'剪贴板没有可读取的文本。');
  return;
 }
 if(latexPasteNotice&&$('message').textContent===latexPasteNotice)message('');
 latexPasteNotice=null;
 target.setRangeText(text.replace(/\r\n?/g,'\n'),selectionStart,selectionEnd,'end');
 commitEditorInput(target,'immediate');
}
latexPasteTarget.addEventListener('paste',pasteLatexSource);
const groups={
'常用结构':[['a/b','\\frac{#0}{#?}','分式'],['xⁿ','#0^{#?}','上标'],['xᵢ','#0_{#?}','下标'],['√x','\\sqrt{#0}','根号'],['ⁿ√x','\\sqrt[#?]{#0}','n次根'],['(x)','\\left(#0\\right)','圆括号'],['[x]','\\left[#0\\right]','方括号'],['{x}','\\left\\{#0\\right\\}','花括号'],['|x|','\\left|#0\\right|','绝对值'],['a/b','\\tfrac{#0}{#?}','小分式'],['a/b','\\sfrac{#0}{#?}','斜分式'],['xᵢⁿ','#0_{#?}^{#?}','上下标'],['⟨x⟩','\\left\\langle #0\\right\\rangle','尖括号'],['‖x‖','\\left\\|#0\\right\\|','范数'],['⌊x⌋','\\left\\lfloor #0\\right\\rfloor','向下取整'],['⌈x⌉','\\left\\lceil #0\\right\\rceil','向上取整']],
'积分与求和':[['∫','\\int_{#?}^{#?}#0','积分'],['∬','\\iint_{#?}^{#?}#0','二重积分'],['∑','\\sum_{i=1}^{n}#0','求和'],['∏','\\prod_{i=1}^{n}#0','乘积'],['lim','\\lim_{x\\to 0}#0','极限'],['∫','\\int #0','不定积分'],['∭','\\iiint_{#?}^{#?}#0','三重积分'],['∮','\\oint_{#?}#0','围道积分'],['∐','\\coprod_{i=1}^{n}#0','余积'],['⋃','\\bigcup_{i=1}^{n}#0','大并集'],['⋂','\\bigcap_{i=1}^{n}#0','大交集'],['limsup','\\limsup_{n\\to\\infty}#0','上极限'],['∑','\\sum\\limits_{#?}^{#?}#0','求和 · 上下限'],['∑','\\sum\\nolimits_{#?}^{#?}#0','求和 · 右侧上下限']],
'矩阵':[['[aᵢⱼ]','\\begin{bmatrix}#?&#?\\\\#?&#?\\end{bmatrix}','2×2'],['(aᵢⱼ)','\\begin{pmatrix}#?&#?\\\\#?&#?\\end{pmatrix}','圆括号'],['|A|','\\begin{vmatrix}#?&#?\\\\#?&#?\\end{vmatrix}','行列式'],['{x','\\begin{cases}#?&#?\\\\#?&#?\\end{cases}','分段'],['a = b','\\begin{aligned}#?&=#?\\\\#?&=#?\\end{aligned}','对齐'],['[aᵢⱼ]','\\begin{bmatrix}#?&#?&#?\\\\#?&#?&#?\\\\#?&#?&#?\\end{bmatrix}','3×3'],['aᵢⱼ','\\begin{matrix}#?&#?\\\\#?&#?\\end{matrix}','无括号'],['{aᵢⱼ}','\\begin{Bmatrix}#?&#?\\\\#?&#?\\end{Bmatrix}','花括号'],['‖A‖','\\begin{Vmatrix}#?&#?\\\\#?&#?\\end{Vmatrix}','双竖线'],['[aᵢ]','\\begin{bmatrix}#?\\\\#?\\\\#?\\end{bmatrix}','列向量'],['[aⱼ]','\\begin{bmatrix}#?&#?&#?\\end{bmatrix}','行向量'],['[A|b]','\\left[\\begin{array}{cc|c}#?&#?&#?\\\\#?&#?&#?\\end{array}\\right]','增广矩阵']],
'希腊字母':[['α','\\alpha'],['β','\\beta'],['γ','\\gamma'],['δ','\\delta'],['θ','\\theta'],['λ','\\lambda'],['μ','\\mu'],['π','\\pi'],['ρ','\\rho'],['σ','\\sigma'],['φ','\\varphi'],['ω','\\omega'],['Δ','\\Delta'],['Ω','\\Omega']],
'运算与关系':[['±','\\pm'],['×','\\times'],['⋅','\\cdot'],['≤','\\leq'],['≥','\\geq'],['≠','\\neq'],['≈','\\approx'],['∈','\\in'],['∞','\\infty'],['∂','\\partial'],['∇','\\nabla'],['→','\\to'],['÷','\\div'],['⩽','\\leqslant'],['⩾','\\geqslant'],['∉','\\notin'],['⊆','\\subseteq'],['∩','\\cap'],['∪','\\cup'],['⇒','\\Rightarrow']],
'标记与函数':[['x̄','\\overline{#0}','上划线'],['x̂','\\hat{#0}','帽子'],['x⃗','\\vec{#0}','向量'],['ẋ','\\dot{#0}','点'],['sin','\\sin #0'],['cos','\\cos #0'],['log','\\log #0'],['ln','\\ln #0'],['abc','\\mathrm{#0}','正体'],['𝐱','\\mathbf{#0}','粗体'],['x̲','\\underline{#0}','下划线'],['ẍ','\\ddot{#0}','双点'],['x̂','\\widehat{#0}','宽帽符号'],['x̃','\\widetilde{#0}','宽波浪线'],['⏞','\\overbrace{#0}^{#?}','上花括注'],['⏟','\\underbrace{#0}_{#?}','下花括注'],['tan','\\tan #0'],['exp','\\exp #0']]
};
for(const name of Object.keys(groups)){const b=document.createElement('button');b.textContent=name;b.onclick=()=>palette(name);$('categories').append(b);}
function palette(name){window.workbenchCategory=name;if(document.body?.classList?.contains('native-layout'))return;[...$('categories').children].forEach(b=>b.classList.toggle('selected',b.textContent===name));$('palette').replaceChildren();for(const [label,latex,hint]of groups[name]){const b=document.createElement('button');b.textContent=label;b.title=hint||label;b.disabled=!!selected&&(mode==='characters'||!!selected.error);if(hint){const s=document.createElement('small');s.textContent=hint;b.append(s);}b.onclick=()=>{mf.focus();mf.insert(latex,{selectionMode:'placeholder'});changed();};$('palette').append(b);}}
palette('常用结构');$('undo').onclick=()=>editorUndo();$('redo').onclick=()=>editorUndo(true);$('keyboard').onclick=()=>{if(window.mathVirtualKeyboard.visible)window.mathVirtualKeyboard.hide();else{mf.focus();window.mathVirtualKeyboard.show();}};
async function perform(fn,acceptWordNavigation=false,{allowPreflightEditing=false}={}){if(busy||wordNavigating&&!acceptWordNavigation)return false;busy=true;window.cancelWordBackgroundThumbnail?.();window.documentPreflightEditing=allowPreflightEditing;controls();message('正在处理…');try{return await fn()!==false;}catch(e){message(e.message,true);return false;}finally{window.documentPreflightEditing=false;busy=false;controls();for(const wake of [...idleWaiters])wake();}}
async function waitForEditorIdle(timeoutMs=25000){
 while(busy)await new Promise((resolve,reject)=>{
  const wake=()=>{clearTimeout(timeout);idleWaiters.delete(wake);resolve();};
  const timeout=setTimeout(()=>{idleWaiters.delete(wake);reject(Error('编辑器仍在处理当前操作，请稍后重试。'));},timeoutMs);
  idleWaiters.add(wake);
 });
}
function retireStandaloneDraft(){window.wordDetachedCleanBaseline=null;if(!window.restoringRecoveryDraft){window.draftOutcomeUnknown=false;void window.clearSavedDrafts?.().catch(()=>{});}}
function resetNewFormula(){if(wordTicket){const host=source?.host==='powerpoint'?'PowerPoint':'Word';message(window.workbenchEnglish?`Save or cancel the current ${host} edit session first.`:`请先保存或取消当前 ${host} 编辑会话。`,true);return false;}window.wordLive?.reset();window.pptWorkspace?.invalidateCapture?.();retireStandaloneDraft();window.wordDocumentWorkspace?.clearUnavailable();window.wordDocumentWorkspace?.clearRetainedSelection?.();window.pptWorkspace?.clearRetainedSelection?.();source=null;selected=null;mode='rebuild';loadObjectLayout({});editingRuler=undefined;$('source-panel').hidden=true;$('save-edit').hidden=true;$('arrange-source').hidden=true;$('title').textContent='新建公式';$('eyebrow').textContent='FORMULA EDITOR';$('subtitle').textContent='点击模板、输入内容，再导出可编辑的 Word 公式。';mf.value='';renderModes();renderObjects(false);window.desktopTypographyNew?.();window.resetEditorHistory?.();$('latex').value='';changed();}
async function confirmDraftReplacement(options){
 const answer=await native('confirmWordSessionSwitch',options);
 if(answer?.discard)return true;
 if(!answer?.backupFailed)message('');return false;
}
function replaceStandaloneDraft(options,replace){
 if(window.wordLive?.inFlight||busy||wordNavigating||window.wordDocumentWorkspace?.pending||window.editorIsComposing?.())return false;
 if(!window.hasRecoverableDraft?.())return replace();
 return perform(async()=>await confirmDraftReplacement(options)?replace(true):false);
}
function startStandaloneFormula(latex){
 return replaceStandaloneDraft({newFormula:true},()=>{
  if(resetNewFormula()===false)return false;
  window.emptyFileOMML=0;
  void native('standaloneDraft').catch(()=>{});
  window.pptWorkspace?.clearActiveDeck?.();
  if(latex){mf.value=latex;changed();}
  return true;
 });
}
window.nativeNew=()=>busy||window.wordLive?.inFlight?false:wordTicket?window.wordDocumentWorkspace?.newFormula():startStandaloneFormula();
window.nativeInsertWord=mode=>window.wordDocumentWorkspace?.insert(mode);
let fileCopyGeneration=0;
window.nativeOpen=()=>perform(async()=>{
 if(wordTicket)throw Error(window.workbenchEnglish?`Save or cancel the current ${source?.host==='powerpoint'?'PowerPoint':'Word'} edit session first`:`请先保存或取消当前 ${source?.host==='powerpoint'?'PowerPoint':'Word'} 编辑会话`);
 if(window.editorIsComposing?.()||window.wordDocumentWorkspace?.pending){message('');return false;}
 const r=await native('open',{thumbnails:false});
 if(!r){message('');return false;}
 if(!r.objects.length){
  const count=r.ommlCount??r.documentContext?.ommlCount??0;
  if(!source&&!window.wordDocumentWorkspace?.documentIdentity)window.emptyFileOMML=count;
  if(count>0)message(window.workbenchEnglish?`Found 0 MathType equations and ${count} native Word OMML equation${count===1?'':'s'}.`:`检测到 0 个 MathType 公式，另有 ${count} 个 Word 原生 OMML 公式`);
  else message(window.workbenchEnglish?'No MathType equations in this file. The current editor is unchanged.':'这个文档未找到 MathType 公式，当前编辑已保留。',true);
  return false;
 }
 const dirty=window.hasRecoverableDraft?.();
 if(dirty&&!await confirmDraftReplacement({fileCopy:true}))return false;
 if(dirty||source?.recoveredDraft)retireStandaloneDraft();
 window.emptyFileOMML=0;
 r.fileCopyGeneration=++fileCopyGeneration;
 window.wordDocumentWorkspace?.clearUnavailable();
 window.wordDocumentWorkspace?.clearRetainedSelection?.();
 window.pptWorkspace?.clearActiveDeck?.();
 window.wordLive?.reset();source=r;
 $('subtitle').textContent=r.path;
 selectObject(0);
 window.nativeRefreshEditorSurface?.();
 const count=r.objects.length;
 message(window.workbenchEnglish?'Opened '+count+' MathType equation'+(count===1?'':'s')+'.':'已读取 '+count+' 个 MathType 对象');
 void loadWordThumbnails(null,r);
});
function renderObjects(invalidate=true){window.markWorkbenchDirty?.('sidebar');if(invalidate)window.sidebarPublisher?.invalidate(window.wordDocumentWorkspace?.visibleSource(source)??source);return syncSidebar();}
function selectObject(index,{scheduleValidation=true,restoringDraft=false}={}){const previous=selected;selected=source.objects[index];if(!selected)return;if(previous!==selected&&(previous?.error||window.editorPreviewFallback?.displayed))void window.desktopStoredPreview?.(null);loadObjectLayout(selected);mode=selected.charactersOnly===true?'characters':'rebuild';$('title').textContent='编辑文档中的公式';$('eyebrow').textContent='LEGACY MATHTYPE';$('source-panel').hidden=false;$('save-edit').hidden=source.recoveredDraft===true;$('arrange-source').hidden=source.recoveredDraft===true;$('source-class').textContent=selected.progId;mf.value=selected.error&&!selected.formulaIssue?'':selected.latex||'';if(previous!==selected)window.resetEquationSelection?.(mf);window.desktopTypographyLoad?.(selected.typography);(window.syncEquationEditorModel??window.syncEquationMacros)?.(mf);selected.editorBaseline=mf.value;editingRuler=selected.ruler??undefined;if(!restoringDraft)window.resetEditorHistory?.();renderModes();const sidebarSync=renderObjects(false);$('original-preview').replaceChildren();if(selected.image){const image=document.createElement('img');image.hidden=true;image.onload=()=>{image.hidden=!image.naturalWidth||!image.naturalHeight;};image.onerror=()=>{image.hidden=true;};image.src=selected.image;image.alt=window.workbenchEnglish?'Equation preview':'公式预览';$('original-preview').append(image);}if(scheduleValidation)window.updateWordThumbnails?.();if(selected.error)showUnavailableFormula();else if(!restoringDraft)changed(scheduleValidation===true?'immediate':scheduleValidation,{typing:false,modelSynced:true});return sidebarSync;}
function renderModes(){if(selected?.charactersOnly===true)mode='characters';document.body.classList.toggle('character-mode',mode==='characters');mf.readOnly=mode==='characters'||!!selected?.error;$('latex').readOnly=mode==='characters'||!!selected?.error;for(const b of $('palette').querySelectorAll('button'))b.disabled=mode==='characters'||!!selected?.error;$('mode-characters').classList.toggle('selected',mode==='characters');$('mode-rebuild').classList.toggle('selected',mode==='rebuild');$('character-editor').hidden=mode!=='characters';$('character-editor').replaceChildren();$('mode-note').textContent=selected?.charactersOnly===true&&selected.formulaMessages?selected.formulaMessages[window.workbenchEnglish?'en':'zh']:mode==='characters'?'只修改字符字节，保留原生结构、样式和伴随数据。支持数字、英文字母及已确认编码的希腊字母。':'可编辑分式、根式和上下标等结构；修改结构可能重新排布局部样式。只替换字符时可用“保留结构”。';if(mode==='characters')for(const c of (selected?.characters||[]).filter(c=>c.editable)){const label=document.createElement('label');label.textContent=c.char+' →';const input=document.createElement('input');input.value=c.char;input.maxLength=1;input.dataset.offset=c.offset;input.setAttribute('aria-label',`替换字符 ${c.char}，位置 ${c.offset}`);input.disabled=c.editable!==true||!!selected.error;input.readOnly=!!$('character-editor').inert;if(c.editReason)input.title=c.editReason;input.oninput=previewCharacterEdit;label.append(input);$('character-editor').append(label);}if(selected?.error){mf.readOnly=true;valid=false;}if(window.workbenchEnglish!==undefined)window.setWorkbenchLanguage?.(window.workbenchEnglish?'en':'zh-Hans');}
async function previewCharacterEdit(){
 window.noteEditorTypingActivity?.();
 window.cancelWordBackgroundThumbnail?.();
 if(window.wordDocumentWorkspace?.wordDocumentUnavailable){requestWorkbenchSync();return;}
 clearTimeout(timer);revision++;valid=false;validationPending=true;controls();
 window.draftRecovery?.schedule();
 return validate();
}
function switchEditMode(next){
 if(next==='rebuild'&&selected?.charactersOnly===true)return false;
 if(!selected||selected.error||mode===next||busy||window.wordLive?.inFlight||wordNavigating||wordOutcomeUnknown||window.wordDocumentWorkspace?.pending||window.pptWorkspace?.pending||window.editorIsComposing?.())return false;
 if(next==='characters'&&source?.liveContent){
  // Character drafts require a real source path with stable byte offsets.
  return window.wordLive.rebind().then(ok=>ok&&!!wordTicket&&switchEditMode(next));
 }
 const baseline=selected.editorBaseline??selected.latex??'';
 const switchMode=()=>{mode=next;renderModes();changed();return true;};
 if(next==='characters'&&mf.value!==baseline){
  return perform(async()=>{
   if(!await confirmDraftReplacement({characterMode:true}))return false;
   mf.value=baseline;
   return switchMode();
  });
 }
 if(next==='rebuild'){
  const inputs=[...$('character-editor').querySelectorAll('input')];
  const replaced=inputs.some(input=>input.value!==selected.characters?.find(c=>String(c.offset)===input.dataset.offset)?.char);
  if(replaced)return perform(async()=>{await ensureValid();return switchMode();});
  mf.value=baseline;
 }
 return switchMode();
}
$('mode-characters').onclick=()=>switchEditMode('characters');$('mode-rebuild').onclick=()=>switchEditMode('rebuild');
window.nativeExport=()=>perform(async()=>{if(wordTicket)throw Error(window.workbenchEnglish?`Save and return to ${source?.host==='powerpoint'?'PowerPoint':'Word'}`:`请使用保存并返回 ${source?.host==='powerpoint'?'PowerPoint':'Word'}`);await ensureValid();const exportSource=source&&selected&&!window.wordDocumentWorkspace?.wordDocumentUnavailable?{path:source.path,sourceSha256:source.fileCopyGeneration?source.sourceSha256:undefined,index:selected.index,mode:sourceEditMode(),replacements:Object.fromEntries([...$('character-editor').querySelectorAll('input')].map(e=>[e.dataset.offset,e.value]))}:undefined;const layout=wordLayout(),compactInline=layout.mode==='inline'&&(window.getCompactInlineBox?.()??true)===true;const r=await native('export',{equations:[{latex:mf.value,layout,typography:window.desktopTypographyPatch?.(),...rulerPatch(),compactInline}],fragment:true,compactInline,source:exportSource});if(r)message('已导出原生 MathType Word：'+r.path);else message('');});
$('export').onclick=window.nativeExport;
$('save-edit').onclick=()=>perform(async()=>{if(wordSourceUnavailable())throw Error('文档连接已结束，无法再访问原公式；草稿已保留。');if(!source||!selected)throw Error('请先选择可编辑的原生公式');await ensureValid();const replacements=Object.fromEntries([...$('character-editor').querySelectorAll('input')].map(e=>[e.dataset.offset,e.value]));const r=await native('edit',{input:source.path,sourceSha256:source.fileCopyGeneration?source.sourceSha256:undefined,index:selected.index,mode:sourceEditMode(),latex:mf.value,replacements,typography:window.desktopTypographyPatch?.(),...rulerPatch()});if(r)message('已另存副本，原始文档保留：'+r.path);else message('');});
window.nativeCopyEquationLatex=latex=>perform(async()=>{await native('copyLatex',{latex:window.publicEquationLatex(latex)});message('已复制 LaTeX');});
$('copy-latex').onclick=()=>window.nativeCopyEquationLatex(selected?.error?$('latex').value:mf.value);$('copy-png').onclick=()=>perform(async()=>{await ensureValid();const original=source&&selected&&!window.wordDocumentWorkspace?.wordDocumentUnavailable?{path:source.path,sourceSha256:source.fileCopyGeneration?source.sourceSha256:undefined,index:selected.index,mode:sourceEditMode(),replacements:Object.fromEntries([...$('character-editor').querySelectorAll('input')].map(e=>[e.dataset.offset,e.value]))}:undefined;await native('copyPNG',{latex:mf.value,typography:window.desktopTypographyPatch?.(),...rulerPatch(),source:original});message('已复制当前原生偏好的预览图片；提交可编辑公式请使用“导出 MathType Word”。');});
$('latex').addEventListener('copy',event=>{
 const editor=event.currentTarget,selection=editor.value.slice(editor.selectionStart,editor.selectionEnd),latex=window.publicEquationLatex(selection);
 if(!event.clipboardData||latex===selection)return;
 event.clipboardData.setData('text/plain',latex);event.preventDefault();
});
const favoriteStorageKey='equationlab.favorites',favoriteLimit=50,favoriteTitleLimit=128;
function favoriteTitle(value){
 if(typeof value!=='string')return '';
 let title='',count=0;
 // Iterate code points, matching FavoriteTitleField's Unicode scalar limit.
 for(const char of value.trim()){
  if(count++===favoriteTitleLimit)break;
  title+=char;
 }
 return title.trimEnd();
}
function readFavorites(){
 let raw,stored;
 try{raw=localStorage.getItem(favoriteStorageKey)||'[]';stored=JSON.parse(raw);}catch{return [];}
 if(!Array.isArray(stored))return [];
 const entries=new Map();
 for(const item of stored){
  const value=typeof item==='string'?item:item?.latex;
  if(typeof value!=='string')continue;
  const latex=value.trim();
  if(!latex)continue;
  if(!entries.has(latex)){
   if(entries.size>=favoriteLimit)continue;
   entries.set(latex,{latex});
  }
  const title=favoriteTitle(item?.title);
  if(title&&!entries.get(latex).title)entries.get(latex).title=title;
 }
 const list=[...entries.values()],normalized=JSON.stringify(list);
 if(raw!==normalized){
  try{localStorage.setItem(favoriteStorageKey,normalized);}catch{/* Keep readable entries even in read-only storage. */}
 }
 return list;
}
let favorites=readFavorites();
let favoriteLatexes=new Set(favorites.map(item=>item.latex));
const favoriteButtonExpectation={};
function favoriteMutationBlocked(){
 if(busy||wordNavigating||wordOutcomeUnknown||window.wordDocumentWorkspace?.pending||
    window.pptWorkspace?.pending||window.editorIsComposing?.())return true;
 // Character inputs own the draft until the matching preview has decoded.
 // In rebuild mode the math field already holds the new LaTeX while validating.
 return mode==='characters'&&(validationPending||!!validationRunning||!valid||
  !!window.wordDocumentWorkspace?.wordDocumentUnavailable||validatedFormulaKey!==formulaKey());
}
function favoriteActionDisabled(latex){
 return !latex||!!selected?.error||$('native-status').classList.contains('error')||favoriteMutationBlocked();
}
window.syncFavoriteButton=(value=mf.value)=>{
 const latex=value.trim(),favorited=!selected?.error&&favoriteLatexes.has(latex);
 const button=$('add-favorite'),disabled=favoriteActionDisabled(latex),english=window.workbenchEnglish;
 favoriteButtonExpectation.expectedLatex=latex;
 favoriteButtonExpectation.expectedFavorited=favorited;
 const title=favorited?(english?'Remove from favorites':'取消收藏当前公式'):(english?'Save current equation':'收藏当前公式');
 if(button.disabled!==disabled)button.disabled=disabled;
 if(button.title!==title){
  button.title=title;
  button.textContent=favorited?(english?'★ Saved':'★ 已收藏'):(english?'☆ Save favorite':'☆ 收藏公式');
  button.setAttribute('aria-label',title);
  button.setAttribute('aria-pressed',String(favorited));
 }
 return {currentEquationFavorited:favorited,canToggleFavorite:!disabled};
};
function renderFavorites(){window.syncFavoriteButton();window.markWorkbenchDirty?.('favorites');requestWorkbenchSync();}
function saveFavorites(list){
 try{localStorage.setItem(favoriteStorageKey,JSON.stringify(list));}
 catch{message(window.workbenchEnglish?'Could not save favorites.':'未能保存收藏夹。',true);return false;}
 favorites=list;
 favoriteLatexes=new Set(list.map(item=>item.latex));
 renderFavorites();
 return true;
}
function removeFavorite(latex){
 if(favoriteMutationBlocked()||typeof latex!=='string')return false;
 latex=latex.trim();
 if(!favoriteLatexes.has(latex)||!saveFavorites(favorites.filter(item=>item.latex!==latex)))return false;
 if(!selected?.error&&mf.value.trim()===latex)message(window.workbenchEnglish?'Removed current equation from favorites':'已取消收藏当前公式');
 return true;
}
function renameFavorite(latex,title){
 if(favoriteMutationBlocked()||typeof latex!=='string'||typeof title!=='string')return false;
 latex=latex.trim();
 if(!favoriteLatexes.has(latex))return false;
 const name=favoriteTitle(title);
 return saveFavorites(favorites.map(item=>item.latex!==latex?item:name?{latex,title:name}:{latex}));
}
function toggleFavorite(expected){
 const latex=mf.value.trim();
 if(favoriteActionDisabled(latex))return false;
 const favorited=favoriteLatexes.has(latex);
 // Both the web button and native controls can still show the previous frame.
 if(expected?.expectedLatex!==latex||expected.expectedFavorited!==favorited)return false;
 if(favorited)return removeFavorite(latex);
 if(!saveFavorites([{latex},...favorites].slice(0,favoriteLimit)))return false;
 message(window.workbenchEnglish?'Saved current equation to favorites':'已收藏当前公式');
 return true;
}
$('add-favorite').onclick=()=>toggleFavorite(favoriteButtonExpectation);
renderFavorites();validate();

function syncSidebar(ended=false,navigating=false,switching=false,endedWordTicket=null,hostOverride=null){window.markWorkbenchDirty?.('sidebar');const nativeHost=hostOverride??(source?.host==='powerpoint'?'powerpoint':'word');const acknowledgement=native('state',{wordSession:!!wordTicket&&!wordNavigating,wordSessionIsInsertion:source?.insertion===true,wordDocumentRequestPending:!!window.wordDocumentWorkspace?.pending,wordTicket,wordSessionEnded:ended,wordSessionNavigating:navigating,wordSessionSwitching:switching,...window.wordLive?.inFlight&&(!ended||switching)?{keepEditing:true}:{},...endedWordTicket?{endedWordTicket}:{},nativeHost}).catch(()=>{});requestWorkbenchSync();return acknowledgement;}
window.nativeSelectObject=async index=>{
 if(window.wordLive?.inFlight||busy||wordNavigating||window.wordDocumentWorkspace?.pending||window.pptWorkspace?.pending)return;
 if(source?.host==='powerpoint'&&(source.pptCatalog||source.pptDeckIdentity)&&window.pptWorkspace){
  if(wordTicket&&source.pptDeckIndex===index)return;
  window.cancelWordBackgroundThumbnail?.();
  return window.pptWorkspace.activateRow(index);
 }
 const catalogue=wordTicket&&(source?.catalogProof||source?.savedCatalogue);
 // A single-object owner may have local index 0 at any document position.
 if(!source?.insertion&&index===(catalogue?source.documentPosition??selected?.index??source.activeIndex:selected?.index))return;
 window.cancelWordBackgroundThumbnail?.();
 if(catalogue)return window.wordDocumentWorkspace?.select(index);
 if(source?.documentLoading||source?.documentLoadFailed)return;
 if(window.wordDocumentWorkspace?.wordDocumentUnavailable){message('文档连接已结束，无法再选择原文档公式。草稿已保留。',true);return;}
 if(!wordTicket&&(!source||source.liveContent)&&window.wordDocumentWorkspace?.hasDocument)return window.wordDocumentWorkspace.select(index);
 if(!source?.objects[index])return;
 if(!wordTicket)return replaceStandaloneDraft({browsing:true},discarded=>{
  if(discarded&&!source.recoveredDraft)retireStandaloneDraft();
  selectObject(index);window.nativeRefreshEditorSurface?.();return true;
 });
 const host=source.host==='powerpoint'?'PowerPoint':'Word';
 if(source.insertion){if(window.wordDocumentWorkspace&&source.host!=='powerpoint')return window.wordDocumentWorkspace.select(index);message(source.host==='powerpoint'?'请先完成或取消当前 PowerPoint 公式。':'请先完成或取消新公式，再切换文档中的公式。');return;}
 if(!source.hasDocumentContext){message(source.host==='powerpoint'?'当前 PowerPoint 会话仅编辑这一条公式。':'当前 Word 插件未提供文档列表，请更新插件后重新打开公式。',true);return;}
 if(wordSessionChanged()){message(`当前公式有修改，请先保存回 ${host}，再打开其他公式。`,true);return;}
 if(source.numberingRefreshNeeded)return window.wordDocumentWorkspace?.select(index,{reload:true});
 // Browse locally; bind to the selected object's Word client site on save.
 const show=async()=>{await selectObject(index);window.nativeRefreshEditorSurface?.();message('已打开文档中的第 '+(index+1)+' 个公式。');return true;};
 const object=source.objects[index];
 if(object.editorDetailsLoaded===false&&!object.error){
  return perform(async()=>{
   const document=source,ticket=wordTicket,generation=window.wordSessionGeneration??0;
   const details=await native('wordSessionObject',{ticket,index,documentIdentity:document.documentIdentity,documentSnapshot:document.documentSnapshot,nativeSha256:object.nativeSha256});
   if(generation!==(window.wordSessionGeneration??0)||source!==document||wordTicket!==ticket||selected?.index===index||wordSourceUnavailable()||wordSessionChanged())return false;
   Object.assign(object,details,{editorDetailsLoaded:true});
   return show();
  });
 }
 return show();
};window.nativeFavorite=index=>{
 const latex=favorites[index]?.latex??favorites[index];
 if(typeof latex!=='string'||!latex.trim()||busy||wordNavigating||wordOutcomeUnknown||window.wordDocumentWorkspace?.pending||window.editorIsComposing?.())return false;
 if(wordTicket||source?.liveContent){
  if(mf.readOnly||wordSourceUnavailable())return false;
  mf.focus();
  mf.insert(latex,{format:'latex',selectionMode:'after'});
 }else return startStandaloneFormula(latex);
 changed();return true;
};
syncSidebar();

function loadObjectLayout(object){
 const bound=!!wordTicket||!!source?.liveContent,layout=object.layout||{},powerpoint=bound&&source?.host==='powerpoint',unknown=bound&&!source?.hasDocumentContext||layout.mode==='unknown';
 for(const [id,key] of [['layout-mode','mode'],['layout-format','numberFormat'],['layout-chapter','chapter'],['layout-section','section']]){
  // Placement changes are available for a new Word insertion. Counter changes are
  // advertised only by the matching plugin and remain bound to this target.
  const canSetWordFormat=!powerpoint&&id==='layout-format'&&(source?.insertion||source?.wordNumberingSupported&&source?.hasDocumentContext&&(!source?.documentLoading||source.savedNumberingLayout)&&!source?.documentLoadFailed&&!object.error);
  const canSetContext=!powerpoint&&['layout-chapter','layout-section'].includes(id)&&source?.wordNumberingContextSupported&&source?.hasDocumentContext&&(source.insertion||!source.documentLoading&&!source.documentLoadFailed)&&!object.error;
  const el=$(id);el.disabled=!!object.error||powerpoint||bound&&!canSetWordFormat&&!canSetContext&&!(id==='layout-mode'&&source?.insertion);
  if(id==='layout-mode'){
   let option=[...el.options].find(o=>o.value==='unknown');
   if(unknown&&!option){option=document.createElement('option');option.value='unknown';option.textContent='未读取文档信息';el.append(option);}
   if(!unknown&&option)option.remove?.();
   el.value=unknown?'unknown':layout.mode||'inline';
  }else el.value=unknown&&el.disabled?'':layout[key]??(key==='numberFormat'?source?.documentNumberFormat??'(#E1)':canSetContext?'1':bound?'':'1');
 }
 object.editorNumberFormatBaseline=$('layout-format').value;object.editorNumberingRequested=false;
 object.editorCounterBaseline={chapter:$('layout-chapter').value,section:$('layout-section').value};
 window.markWorkbenchDirty?.('layout');
}
function wordLayout(){return {mode:$('layout-mode').value,numberFormat:$('layout-format').value,chapter:Number($('layout-chapter').value),section:Number($('layout-section').value)};}
window.nativeApplyNumberingFormat=()=>{if(selected&&(wordTicket||source?.liveContent)&&!source?.insertion&&!busy&&!$('layout-format').disabled){selected.editorNumberingRequested=true;requestWorkbenchSync();window.draftRecovery?.schedule();}};
window.nativeUseDocumentNumberFormat=()=>{if(source?.documentNumberFormat&&!busy&&!$('layout-format').disabled){
 $('layout-format').value=source.documentNumberFormat;
 if(source.insertion){source.insertionDraftFormat=false;source.insertionLayout={...source.insertionLayout,numberFormat:source.documentNumberFormat};}
 if(selected)selected.editorNumberingRequested=true;
 window.markWorkbenchDirty?.('layout');
 requestWorkbenchSync();window.draftRecovery?.schedule();
}};
$('arrange').onclick=()=>perform(async()=>{if(wordSourceUnavailable())throw Error('文档连接已结束，无法再访问原公式；草稿已保留。');if(!source||!selected)throw Error('请先打开 Word 并选择公式');const r=await native('arrange',{input:source.path,sourceSha256:source.fileCopyGeneration?source.sourceSha256:undefined,indices:$('arrange-all').checked?source.objects.map(o=>o.index):[selected.index],layout:wordLayout()});if(r)message('已另存编排后的副本，公式原生数据保留：'+r.path);else message('');});

window.nativeOpenWordSession=async (ticket,documentRequestId=null)=>{
 if(window.wordLive?.inFlight){
  if(window.wordDocumentWorkspace?.resumingEdit&&documentRequestId&&/^[a-f0-9]{64}$/.test(ticket))
   return window.wordDocumentWorkspace.receiveUpdateTicket(ticket,documentRequestId);
  if(ticket!==wordTicket)await native('wordSessionCancel',{ticket}).catch(()=>{});
  return false;
 }
 const follow=window.wordDocumentWorkspace?.trackAutomaticDelivery?.(documentRequestId);
 try{return await openWordSession(ticket,documentRequestId,follow);}
 finally{follow?.finish();}
};
async function openWordSession(ticket,documentRequestId,follow){
 const timingStart=performance.now();
 if(!/^[a-f0-9]{64}$/.test(ticket))throw Error('无效的 Word 编辑会话');
 if(wordTicket!==ticket)window.pptWorkspace?.invalidateCapture?.();
 const cancelledReadback=window.wordDocumentWorkspace?.cancelIncomingNumberingReadback?.(documentRequestId);
 if(cancelledReadback){
  await cancelledReadback;
  await native('wordSessionCancel',{ticket}).catch(()=>{});
  return false;
 }
 if(wordOutcomeUnknown){if(ticket!==wordTicket)await native('wordSessionCancel',{ticket}).catch(()=>{});const currentHost=source?.host==='powerpoint'?'PowerPoint':'Word';message(window.workbenchEnglish?`The previous ${currentHost} result is still unconfirmed. Close this session and check ${currentHost} before opening a new one.`:`上次 ${currentHost} 结果仍未确认。请先结束当前会话并检查 ${currentHost}，再打开新的编辑会话。`,true);return false;}
 const generation=window.wordSessionGeneration??0;
 try{await waitForEditorIdle();}catch(error){await native('wordSessionCancel',{ticket}).catch(()=>{});message(error.message,true);return false;}
 if(generation!==(window.wordSessionGeneration??0)){await native('wordSessionCancel',{ticket}).catch(()=>{});return false;}
 if(wordTicket===ticket&&!wordNavigating){
  try{
   // Older services ignore verifyOnly and return the full session. Never
   // replace an active draft with either form of the verification response.
   const live=await native('wordSessionRead',{ticket,verifyOnly:true});
   if(!live||generation!==(window.wordSessionGeneration??0)||wordTicket!==ticket||
      live.ok!==undefined&&live.ok!==true||live.verified!==undefined&&live.verified!==true||
      live.wordTicket!==undefined&&live.wordTicket!==ticket||live.ticket!==undefined&&live.ticket!==ticket||
      live.documentIdentity!==undefined&&live.documentIdentity!==source?.documentIdentity||
      live.documentSnapshot!==undefined&&live.documentSnapshot!==source?.documentSnapshot)return false;
   const owner=Array.isArray(live.objects)&&Number.isInteger(live.activeIndex)&&live.objects[live.activeIndex];
   return live.ok===true||live.wordTicket===ticket||live.ticket===ticket||
    live.hasDocumentContext===true&&owner?.index===live.activeIndex&&typeof owner?.latex==='string';
  }
  catch(error){if(generation===(window.wordSessionGeneration??0)){const currentHost=source?.host==='powerpoint'?'PowerPoint':'Word';message(window.workbenchEnglish?`This ${currentHost} edit session has ended. Reopen the equation to continue.`:`这个 ${currentHost} 编辑会话已经结束，请重新打开该公式。`,true);}return false;}
 }
 return perform(async()=>{
 try{
  if(wordSaveQueued){await native('wordSessionCancel',{ticket});const currentHost=source?.host==='powerpoint'?'PowerPoint':'Word';message(window.workbenchEnglish?`The previous save is still waiting for ${currentHost}. Finish saving before opening another equation.`:`上次保存仍在等待 ${currentHost} 确认，请先完成保存后再打开其他公式。`,true);return false;}
  // Read and validate the new binding before releasing the old one. A failed
  // open must leave both the displayed draft and its original ticket intact.
  const readStarted=performance.now();
  const r=await native('wordSessionRead',{ticket});
  const readFinished=performance.now();
  // A cold launch can finish loading typography after the Word snapshot.
  // Establish inherited preferences once, before evaluating or opening a draft.
  await window.desktopTypographyReady;
  // A cancelled window must not be resurrected by a delayed Word read.
  if(generation!==(window.wordSessionGeneration??0)){await native('wordSessionCancel',{ticket}).catch(()=>{});return false;}
  const workspaceDiscardApproved=await window.wordDocumentWorkspace?.prepareIncoming(r,documentRequestId,ticket);
  if(workspaceDiscardApproved===null){await native('wordSessionCancel',{ticket}).catch(()=>{});return false;}
  const insertionDraft=window.wordDocumentWorkspace?.takeInsertionDraft(documentRequestId);
  if(generation!==(window.wordSessionGeneration??0)){await native('wordSessionCancel',{ticket}).catch(()=>{});return false;}
  const changedDraft=!wordNavigating&&(wordTicket?wordSessionChanged():window.hasRecoverableDraft?.()===true);
  const sameDraftTarget=changedDraft&&wordTicket&&source?.documentIdentity&&r.documentIdentity===source.documentIdentity&&source.documentSnapshot&&r.documentSnapshot===source.documentSnapshot&&r.activeIndex===selected?.index&&/^[a-f0-9]{64}$/.test(selected?.nativeSha256??'')&&r.objects[r.activeIndex]?.nativeSha256===selected.nativeSha256;
  const draft=sameDraftTarget?{latex:mf.value,mode,ruler:editingRuler,numberFormat:$('layout-format').value,numberingRequested:selected.editorNumberingRequested,chapter:$('layout-chapter').value,section:$('layout-section').value,typography:window.desktopTypographyPatch?.(),replacements:Object.fromEntries([...$('character-editor').querySelectorAll('input')].map(e=>[e.dataset.offset,e.value]))}:null;
  if(changedDraft&&!sameDraftTarget&&!workspaceDiscardApproved&&!insertionDraft){const currentHost=source?.host==='powerpoint'?'powerpoint':'word',incomingHost=r.host==='powerpoint'?'powerpoint':'word';const answer=await native('confirmWordSessionSwitch',{...r.insertion?{newFormula:true}:{},currentHost,incomingHost});if(!answer.discard){await native('wordSessionCancel',{ticket});const incomingName=incomingHost==='powerpoint'?'PowerPoint':'Word';message(window.workbenchEnglish?`Kept your current edit; the opened ${incomingName} equation was unchanged.`:`已保留当前编辑；刚才打开的 ${incomingName} 公式未修改。`);return false;}}
  if(generation!==(window.wordSessionGeneration??0)){await native('wordSessionCancel',{ticket}).catch(()=>{});return false;}
  if(wordTicket&&wordTicket!==ticket&&!wordNavigating)await native('wordSessionCancel',{ticket:wordTicket}).catch(error=>{if(!/Unknown or expired native session/.test(error.message))throw error;});
  if(generation!==(window.wordSessionGeneration??0)){await native('wordSessionCancel',{ticket}).catch(()=>{});return false;}
  if(r.host==='powerpoint')await window.pptWorkspace?.prepareLiveSession?.(r);
  if(generation!==(window.wordSessionGeneration??0)){await native('wordSessionCancel',{ticket}).catch(()=>{});return false;}
  let firstFrame,validationStarted;
  if(follow){
   validationStarted=performance.now();
   firstFrame=await validate({incoming:r});
   // Read after validation, independently of any earlier metadata poll. The
   // final check and the editor binding must happen in the same JS turn.
   const live=follow.superseded?null:await native('wordWorkspaceStatus').catch(()=>null);
   if(generation!==(window.wordSessionGeneration??0)||!follow.canCommit(r,live)){
    await Promise.allSettled([native('wordSessionCancel',{ticket}),firstFrame?.discard?.()]);
    return false;
   }
  }
  clearTimeout(timer);revision++;validationRequested=false;clearTimeout(wordNavigationTimer);
  wordNavigating=false;wordSaveQueued=false;wordOutcomeUnknown=false;window.draftOutcomeUnknown=false;window.wordDetachedCleanBaseline=null;wordTicket=ticket;source=r;
  window.wordLive?.opened(r);
  if(follow)follow.bound(r);
  else window.wordDocumentWorkspace?.accepted(r);
  if(r.host==='powerpoint')window.pptWorkspace?.attachLiveSession?.(r);else window.pptWorkspace?.clearActiveDeck?.();
  if(!r.documentLoading&&!r.documentLoadFailed&&!r.numberingRefreshNeeded)window.numberingRefreshAttempt=null;
  if(changedDraft&&!sameDraftTarget&&!insertionDraft)void window.clearSavedDrafts?.().catch(()=>{});
  let sidebarSync;
  if(r.insertion){
   selected=null;mode='rebuild';editingRuler=undefined;mf.value='';mf.readOnly=false;$('latex').readOnly=false;
   loadObjectLayout({layout:r.insertionLayout});window.desktopTypographyNew?.(r.documentTypographyPreset?.typography);window.resetEditorHistory?.();renderModes();changed(false,{typing:false});sidebarSync=renderObjects();
   if(insertionDraft){
    mf.value=insertionDraft.latex;editingRuler=insertionDraft.ruler;
    if(insertionDraft.typography)window.desktopTypographyRestorePatch?.(insertionDraft.typography);
    const fields={numberFormat:'layout-format',chapter:'layout-chapter',section:'layout-section'};
    const numbering=insertionDraft.numbering??{};
    r.insertionDraftFormat=Object.hasOwn(numbering,'numberFormat');
    for(const [key,value] of Object.entries(numbering))$(fields[key]).value=String(value);
    window.markWorkbenchDirty?.('layout');
    window.resetEditorHistory?.();changed(false,{typing:false});
   }
  }else sidebarSync=r.objects.length?selectObject(r.activeIndex??0,{scheduleValidation:false,restoringDraft:!!draft}):renderObjects();
  if(draft){mf.value=draft.latex;mode=draft.mode;if(!selected.charactersOnly)editingRuler=draft.ruler;$('layout-format').value=draft.numberFormat;selected.editorNumberingRequested=draft.numberingRequested;$('layout-chapter').value=draft.chapter;$('layout-section').value=draft.section;window.markWorkbenchDirty?.('layout');renderModes();window.desktopTypographyRestorePatch?.(draft.typography);for(const input of $('character-editor').querySelectorAll('input'))if(Object.hasOwn(draft.replacements,input.dataset.offset))input.value=draft.replacements[input.dataset.offset];changed(false,{typing:false});}
 const isPowerPoint=r.host==='powerpoint',english=!!window.workbenchEnglish;
 $('word-session-actions').hidden=false;$('export').hidden=true;$('save-edit').hidden=true;$('arrange-source').hidden=true;
 $('title').textContent=r.insertion
  ?(isPowerPoint?(english?'New PowerPoint Equation':'新建 PowerPoint 公式'):'新建 Word 公式')
  :(isPowerPoint?(english?'Edit PowerPoint Equation':'编辑 PowerPoint 中的原生公式'):'编辑 Word 中的原生公式');
 $('subtitle').textContent=r.insertion
  ?(isPowerPoint?(english?'Type or paste an equation to insert it into the current slide. Canceling leaves the presentation unchanged.':'输入或粘贴公式，完成后插入当前幻灯片；取消不会修改演示文稿。'):'输入或粘贴公式，完成后插入 Word；取消不会修改文档。')
  :(isPowerPoint?(english?'Edit and click Update Equation, or cancel to keep the original PowerPoint equation.':'编辑后点击更新公式；也可以取消并保留 PowerPoint 原公式。'):'编辑后点击更新公式；也可以取消并保留 Word 原公式。');
 if(r.documentLoading)r.layoutBaseline=JSON.stringify(wordLayout());
 // Publishing the selected sidebar state and checking its preview are
 // independent. Keep delivery pending until both finish, without making the
 // first preview wait for the native sidebar acknowledgement.
 const prepareFinished=performance.now();let sidebarFinished,validatedAt;
 const delivery=Promise.allSettled([
  Promise.resolve(sidebarSync).finally(()=>{sidebarFinished=performance.now();}),
  Promise.resolve(follow?firstFrame?.publish():validate()).finally(()=>{validatedAt=performance.now();})
 ]);
 // The new owner and draft are accepted. Register enrichment with the host
 // now, but don't let a fast reply replace the source during first paint.
 if(!isPowerPoint&&r.documentLoading)r.documentReady=loadWordDocument(ticket,r,delivery);
 const [sidebarResult,validationResult]=await delivery;
 if(sidebarResult.status==='rejected')throw sidebarResult.reason;
 if(validationResult.status==='rejected')throw validationResult.reason;
 if(generation!==(window.wordSessionGeneration??0))return false;
 // Keep automatic requests pending through publication of the checked
 // frame. A later Word switch can now be followed without waiting for A.
 if(follow)window.wordDocumentWorkspace.accepted(r);
 // Word can deliver the first equation while this window is behind it. Flush
 // the MathLive paint before acknowledging readiness to the native host.
 window.nativeRefreshEditorSurface?.();
 try{postNativeMessage({action:'wordOpenTiming',payload:{readMs:readFinished-readStarted,prepareMs:(validationStarted??prepareFinished)-readFinished,sidebarMs:sidebarFinished-prepareFinished,validateMs:validatedAt-(validationStarted??prepareFinished),totalMs:performance.now()-timingStart}});}catch{}
 if(!isPowerPoint){
  if(!r.documentLoading)void loadWordThumbnails(ticket,r);
  if(!r.insertion&&!r.hasDocumentContext&&r.documentContext?.state==='missing'){
   // Let the initial editor delivery finish first. The native service keeps
   // the original owner anchor private and refuses unanchored requests.
   setTimeout(()=>{
    if(source===r&&wordTicket===ticket&&!r.documentRebindAttempted)void rebindWordDocument({automatic:true});
   },0);
  }else void window.wordDocumentWorkspace?.refreshList();
 }else if(!r.insertion&&r.objects.length){
  void loadWordThumbnails(ticket,r);
 }
 const notice=r.insertion
  ?(isPowerPoint?(english?'Type or paste an equation to insert it into the current slide.':'输入或粘贴公式，完成后插入当前幻灯片。'):(english?'Type or paste an equation to insert it into Word.':'输入或粘贴公式，完成后插入 Word。'))
  :isPowerPoint?(r.pptCatalogDegraded?(english?'Opened in single-equation mode (PowerPoint target changed); the catalog will refresh after saving.':'目标已变化，已降级为单公式安全编辑，保存后将自动刷新目录。'):(english?'Loaded the current PowerPoint equation.':'已载入当前 PowerPoint 公式。'))
  :r.documentLoading?(english?'Equation is ready. Loading the rest of the document…':'当前公式已就绪，正在加载文档中的其他公式…')
  :r.hasDocumentContext?(english?`Loaded ${r.objects.length} Word equations.`:'已载入 Word 文档中的 '+r.objects.length+' 个公式。')
  :(english?'Equation loaded in single-equation mode. Click Read Document to bind its Word document without losing your draft.':'已载入当前公式（单公式模式）；可点击“重新读取所属文档”补齐文档列表，且不会丢失当前草稿。');
 if(r.documentLoading)r.loadingNotice=notice;
 message(notice);
 }catch(e){await native('wordSessionCancel',{ticket}).catch(()=>{});throw e;}
 },true);
}
async function rebindWordDocument({automatic=false}={}){
 const initial=source,ticket=wordTicket,english=!!window.workbenchEnglish;
 if(!ticket||!initial||initial.host==='powerpoint'||initial.insertion||initial.hasDocumentContext||initial.documentRebinding||wordNavigating||wordOutcomeUnknown||wordSaveQueued||wordCommitRunning)return false;
 const generation=window.wordSessionGeneration??0,deadline=Date.now()+14000,original=selected;
 const current=()=>wordTicket===ticket&&source===initial&&selected===original&&generation===(window.wordSessionGeneration??0)&&!wordNavigating&&!wordOutcomeUnknown&&!window.wordDocumentWorkspace?.wordDocumentUnavailable;
 const interrupted=()=>automatic&&(busy||wordSaveQueued||wordCommitRunning||window.wordDocumentWorkspace?.pending||wordSessionChanged());
 if(automatic&&(initial.documentRebindAttempted||!original||original.error||!/^[a-f0-9]{64}$/.test(original.nativeSha256??'')||interrupted()))return false;
 initial.documentRebindAttempted=true;
 initial.documentRebinding=true;initial.documentRebindFailed=false;initial.documentRebindFailureReason=null;requestWorkbenchSync();
 if(!automatic)message(english?'Reading the Word document for this equation… Your current draft will be kept.':'正在重新读取此公式所属文档… 当前编辑草稿会全程保留。');
 let failureReason='timeout';
 try{
  if(automatic&&!await window.wordDocumentWorkspace?.refreshList({silent:true}))return false;
  let started=false,pollDelay=25;
  while(current()&&!interrupted()&&Date.now()<deadline){
   const result=await native('wordSessionRebind',{ticket,...!started?{start:true}:{}});
   started=true;
   if(!current()||interrupted())return false;
   if(result?.state==='failed'){
    failureReason=['mismatch','missing-anchor','timeout'].includes(result.reason)?result.reason:'capture-failed';
    break;
   }
   if(result?.state==='available'){
    const rebound=result.document,owner=rebound?.objects?.[rebound.activeIndex],old=selected;
    if(!old||!rebound||rebound.wordTicket!==ticket||rebound.host==='powerpoint'||rebound.insertion||!rebound.hasDocumentContext||!rebound.documentIdentity||
       !owner||owner.mainDocument!==true||!/^[a-f0-9]{64}$/.test(old.nativeSha256??'')||owner.nativeSha256!==old.nativeSha256){
     failureReason='mismatch';
     break;
    }
    while(current()&&!interrupted()&&Date.now()<deadline&&(busy||validationRunning||validationPending||wordCommitRunning||wordSaveQueued)){
     await new Promise(resolve=>setTimeout(resolve,40));
    }
    if(!current()||interrupted())return false;
    if(Date.now()>=deadline)break;
    if(automatic){
     const {documentIdentity:identity,documentSnapshot:snapshot,documentContext:context}=rebound;
     const index=rebound.documentPosition??rebound.activeIndex;
     if(!Number.isSafeInteger(index)||index<0||snapshot==null||owner.error||owner.index!==rebound.activeIndex||
        context?.identity!==identity||context.snapshot!==snapshot||context.index!==index)return false;
     const live=await native('wordWorkspaceStatus');
     if(!current()||interrupted()||Date.now()>=deadline||live?.connected!==true||live.retiredIdentities?.includes(identity)||
        !live.documents?.some(doc=>doc.identity===identity&&doc.readOnly===false))return false;
    }
    // Preserve the entire active user draft (MathLive model, character edits,
    // ruler, typography patch, undo history, and baseline) while upgrading
    // document metadata and enabling full catalogue enrichment.
    const baseline=old.editorBaseline,numberingRequested=old.editorNumberingRequested;
    Object.assign(old,owner,{editorBaseline:baseline,editorNumberingRequested:numberingRequested});
    rebound.objects[rebound.activeIndex]=old;
    source=rebound;selected=old;
    if(valid)validatedFormulaKey=formulaKey();
    loadObjectLayout(old);
    if(rebound.documentLoading)rebound.layoutBaseline=JSON.stringify(wordLayout());
    window.wordDocumentWorkspace?.accepted?.(rebound);
    await renderObjects(false);controls();
    if(rebound.documentLoading){
     const loadingNotice=english?'Bound to the Word document. Loading the rest of the equations…':'已重新绑定所属文档，正在加载文档中的其他公式…';
     rebound.loadingNotice=loadingNotice;
     message(loadingNotice);
     rebound.documentReady=loadWordDocument(ticket,rebound);
    }else{
     message(english?`Bound to the Word document (${rebound.objects.length} equations). Your current draft was kept.`:`已重新读取此公式所属文档（共 ${rebound.objects.length} 个公式），当前编辑草稿已保留。`);
     void loadWordThumbnails(ticket,rebound);
    }
    return true;
   }
   await new Promise(resolve=>setTimeout(resolve,pollDelay));
   pollDelay=Math.min(200,pollDelay*2);
  }
 }catch{
  failureReason='capture-failed';
 }finally{
  if(source===initial){initial.documentRebinding=false;requestWorkbenchSync();}
 }
 if(current()){
  initial.documentRebindFailureReason=failureReason;
  // A background retry records the reason without interrupting the editor.
  if(automatic)return false;
  initial.documentRebindFailed=true;requestWorkbenchSync();
  const guidance={
   mismatch:['当前文档或公式与打开时不一致。请切回原文档，选中原公式后重试。','The document or equation no longer matches. Return to the original document, select the original equation and retry.'],
   'missing-anchor':['缺少原公式的位置信息。请先保留改动，再从 Word 重新打开原公式。','The original equation’s location is unavailable. Save your changes before reopening the equation from Word.'],
   timeout:['读取 Word 文档超时。请等待 Word 响应后重试。','Reading the document timed out. Wait for Word to respond and retry.'],
   'capture-failed':['未能读取 Word 文档。请确认原文档仍打开，关闭 Word 对话框后重试。','The document could not be read. Check that it is still open and dismiss any Word dialogs before retrying.'],
  }[failureReason];
  message(english?guidance[1]+' Single-equation mode is active and your draft is preserved.':guidance[0]+'已保持单公式编辑模式并保留当前草稿。',true);
 }
 return false;
}
async function loadWordDocument(ticket,initial,delivery=null){
 const generation=window.wordSessionGeneration??0,deadline=Date.now()+65000;
 const current=()=>wordTicket===ticket&&source===initial&&generation===(window.wordSessionGeneration??0)&&!wordNavigating&&!window.wordDocumentWorkspace?.wordDocumentUnavailable;
 const MAX_CONSECUTIVE_RPC_ERRORS=4,RPC_RETRY_DELAYS=[180,400,800,1500];
 let consecutiveRpcErrors=0,mismatchError=false,transientRpcFailed=false,pollDelay=25;
 const editing=()=>wordCommitRunning||wordSaveQueued||window.isEditorTypingActive?.();
 const blocked=()=>busy||validationRunning||validationPending||editing();
 try{
  while(current()&&Date.now()<deadline){
   let receivedPreview=false;
   const started=Date.now();
   if(wordOutcomeUnknown)return;
   if(!editing()&&(delivery||!busy&&!validationRunning&&!validationPending)){
    const canPreview=initial.cataloguePreviewAvailable===true;
    const catalogueCount=initial.catalogueRows?.length??0;
    let result;
    try{
     const read=native('wordSessionDocument',{ticket,...canPreview?{catalogueCount}:{}});
     if(delivery){
      const [opening,first]=await Promise.allSettled([delivery,read]);
      delivery=null;
      if(opening.status==='rejected'||opening.value.some(item=>item.status==='rejected')||!current())return;
      if(busy)await waitForEditorIdle();
      if(!current())return;
      if(first.status==='rejected')throw first.reason;
      result=first.value;
     }else result=await read;
     consecutiveRpcErrors=0;
    }catch{
     if(!current())return;
     consecutiveRpcErrors++;
     if(consecutiveRpcErrors>=MAX_CONSECUTIVE_RPC_ERRORS){
      transientRpcFailed=true;
      break;
     }
     const delay=RPC_RETRY_DELAYS[Math.min(consecutiveRpcErrors-1,RPC_RETRY_DELAYS.length-1)];
     await new Promise(resolve=>setTimeout(resolve,delay));
     continue;
    }
    // A keystroke can arrive after an RPC was issued. Hold both catalogue
    // deltas and the final snapshot until the editor is quiet again.
    while(current()&&blocked()&&!wordOutcomeUnknown)await new Promise(resolve=>setTimeout(resolve,40));
    if(!current()||wordOutcomeUnknown)return;
    if(result.state==='failed')break;
    const preview=result.catalogue;
    if(canPreview&&preview?.start===catalogueCount&&Array.isArray(preview.rows)&&preview.rows.length&&
       catalogueCount+preview.rows.length<=Math.min(initial.documentTotal,256)&&preview.rows.every(row=>row&&
        (row.latex===null||typeof row.latex==='string'&&row.latex.length<=4096)&&
        (row.numberText===null||typeof row.numberText==='string'&&row.numberText.length<=128)&&
        (!row.formulaMessages||['zh','en'].every(key=>typeof row.formulaMessages[key]==='string'&&row.formulaMessages[key].length<=512))&&
        (row.nativeSha256===null||typeof row.nativeSha256==='string'&&/^[a-f0-9]{64}$/.test(row.nativeSha256)))){
     receivedPreview=true;
     initial.catalogueRows=(initial.catalogueRows??[]).concat(preview.rows);
     window.sidebarPublisher?.invalidateCatalogue(initial,catalogueCount,initial.catalogueRows.length);
     window.markWorkbenchDirty?.('sidebar');
     requestWorkbenchSync();
    }
    if(result.state==='available'){
     const full=result.document,owner=full?.objects?.[full.activeIndex],old=selected;
     if(initial.insertion){
      if(!full?.insertion||full.documentLoading||full.wordTicket!==ticket||full.documentIdentity!==initial.documentIdentity||full.activeIndex!==null||full.documentContext?.count!==initial.documentTotal||full.objects?.filter(object=>object.mainDocument===true).length!==initial.documentTotal){mismatchError=true;throw Error('Word 插入文档列表与当前会话不一致');}
      full.insertionLayout=initial.insertionLayout;full.insertionDraftFormat=initial.insertionDraftFormat;full.layoutBaseline=initial.layoutBaseline;
      if(full.documentTypographyPreset&&!initial.documentTypographyPreset&&!mf.value.trim()&&!window.desktopTypographyChanged?.()){window.desktopTypographyNew?.(full.documentTypographyPreset.typography);changed(true,{typing:false});}
      carryWordDocumentState(initial,full);source=full;if(valid)validatedFormulaKey=formulaKey();
      window.wordDocumentWorkspace?.remember(full);await renderObjects(false);controls();void loadWordThumbnails(ticket,full);return;
     }
     if(!old||full.documentLoading||full.wordTicket!==ticket||full.documentIdentity!==initial.documentIdentity||full.activeIndex!==initial.documentPosition||full.documentContext?.count!==initial.documentTotal||owner?.nativeSha256!==old.nativeSha256){mismatchError=true;throw Error('Word 文档列表与当前公式不一致');}
     // Wait for any edit started during the RPC. Replace metadata only: keep
     // MathLive's model/selection, undo history, font/ruler patch and inputs.
     const savedLayout=initial.savedNumberingLayout;
     const pendingFormat=savedLayout&&$('layout-format').value!==old.editorNumberFormatBaseline?$('layout-format').value:null;
     carryWordDocumentState(initial,full);
     window.wordDocumentWorkspace?.reconcileNumberingReadback?.(full);
     const baseline=old.editorBaseline;Object.assign(old,owner,{editorBaseline:baseline});full.objects[full.activeIndex]=old;
     source=full;selected=old;if(valid)validatedFormulaKey=formulaKey();
     if(old.error)showUnavailableFormula();
     if(savedLayout||initial.layoutBaseline!==undefined&&initial.layoutBaseline===JSON.stringify(wordLayout())){
      loadObjectLayout(old);
      if(pendingFormat!==null){$('layout-format').value=pendingFormat;window.markWorkbenchDirty?.('layout');}
     }
     if(!full.numberingRefreshNeeded)window.numberingRefreshAttempt=null;
     window.wordDocumentWorkspace?.remember(full);await renderObjects(false);controls();
     if($('message').textContent===initial.loadingNotice)message(window.workbenchEnglish?`Loaded ${full.objects.length} Word equations.`:'已载入 Word 文档中的 '+full.objects.length+' 个公式。');
     void loadWordThumbnails(ticket,full);return;
    }
   }
   if(receivedPreview)pollDelay=25;
   const delay=blocked()?60:Math.max(0,pollDelay-(Date.now()-started));
   if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
   if(!blocked())pollDelay=Math.min(200,pollDelay*2);
  }
 }catch{/* A list failure never discards or reloads the active draft. */}
 if(current()){
  // Only clear verified catalogue rows on identity/SHA mismatch. Retain already
  // validated rows across transient RPC errors or timeouts so the sidebar stays
  // populated alongside a visible retry action.
  if(mismatchError&&(initial.catalogueRows||initial.retainedCatalogueRows)){
   delete initial.catalogueRows;delete initial.retainedCatalogueRows;window.sidebarPublisher?.invalidate(initial);
  }
  initial.documentLoadFailed=true;initial.documentLoading=false;initial.documentLoadRetryInPlace=transientRpcFailed;requestWorkbenchSync();
  if($('message').textContent===initial.loadingNotice)message(window.workbenchEnglish
   ? 'Could not load the full document. The current equation is still available. Reload to access document numbering.'
   : '未能载入完整文档。当前公式仍可查看，请刷新文档后再设置编号。',true);
 }
}
function carryWordDocumentState(initial,full){
 if(initial.savedCatalogue&&initial.path===full.path&&initial.documentSnapshot===full.documentSnapshot&&initial.visibleThumbnailIndices){
  full.visibleThumbnailIndices=new Set(initial.visibleThumbnailIndices);
 }
 const observed=initial.liveNumberingRevision;
 // Only a divergence already observed against the opening snapshot is
 // evidence of an outstanding edit. Revision numbers can wrap.
 if(Number.isSafeInteger(observed)&&observed!==initial.documentNumberingRevision){
  full.liveNumberingRevision=observed;
  full.numberingRefreshNeeded=observed!==full.documentNumberingRevision;
 }
}
async function loadWordThumbnails(ticket,document,indices=[selected?.index??document.activeIndex],{batched=false}={}){
 const workspace=window.wordDocumentWorkspace;
 const visible=()=>workspace?workspace.visibleSource(source):source;
 const revision=()=>[document.documentSnapshot,document.documentNumberingRevision,document.liveNumberingRevision,document.sourceSha256].join(':');
 const canPreload=document.hasDocumentContext&&!document.documentLoading&&!document.documentLoadFailed&&!document.catalogProof&&/^[a-f0-9]{64}$/.test(document.sourceSha256??'');
 // Never turn a large document into thousands of background RPCs and
 // retained data URIs. The visible rows and the nearby window stay live.
 const scanOffscreen=canPreload&&document.objects.length<=256;
 if(window.wordThumbnailsSuspended||wordNavigating||document.documentLoading||document.catalogProof||(document?.host!=='powerpoint'&&workspace?.wordDocumentUnavailable)||wordTicket!==ticket||visible()!==document||
    !ticket&&!document.fileCopyGeneration&&!canPreload)return;
 const generation=window.wordSessionGeneration??0;
 let job=window.wordThumbnailJob;
 if(job&&(job.document!==document||job.ticket!==ticket||job.revision!==revision()||job.generation!==generation)){
  window.cancelWordBackgroundThumbnail();job=null;
 }
 if(!job){
  job={document,ticket,revision:revision(),generation,queue:new Set(document.visibleThumbnailIndices),inFlight:new Set(),near:new Set(),cursor:0,running:false,requestId:null,cancelling:null};
  window.wordThumbnailJob=job;
 }
 const current=()=>window.wordThumbnailJob===job&&!window.wordThumbnailsSuspended&&!wordNavigating&&
  (document.host==='powerpoint'||!workspace?.wordDocumentUnavailable)&&wordTicket===ticket&&visible()===document&&revision()===job.revision&&
  generation===(window.wordSessionGeneration??0);
 const needsThumbnail=index=>{
  const object=Number.isInteger(index)?document.objects[index]:null;
  return object&&!object.image&&(object.imageDeferred||!object.error||!!object.formulaIssue&&!!object.latex);
 };
 const publish=images=>{
  const updated=[];
  for(const {index,image,nativeSha256} of images){
   if(!image||!needsThumbnail(index)||document.objects[index].nativeSha256!==nativeSha256)continue;
   const object=document.objects[index];object.image=image;delete object.imageDeferred;updated.push(index);
   if(object===selected)void window.refreshFallbackPreview?.(object);
   if(!object.error&&object.latex&&document.favoriteThumbnailLookup&&!document.favoriteThumbnailLookup.has(object.latex)){
    document.favoriteThumbnailLookup.set(object.latex,image);
    if(favoriteLatexes.has(object.latex))window.markWorkbenchDirty?.('favorites');
   }
  }
  if(updated.length){window.sidebarPublisher?.invalidate(document,updated,{thumbnail:true});requestWorkbenchSync();}
 };
 if(!current())return;
 const focus=document===source?selected?.index??document.activeIndex:document.retainedSelectedIndex;
 if(job.focus!==focus){
  if(!document.visibleThumbnailIndices?.has(job.focus))job.queue.delete(job.focus);
  job.focus=focus;
  job.near.clear();
  // Swift reports the clipped rows, including search results. Warm only a
  // small window around the current selection before the linear idle pass.
  if(canPreload&&Number.isInteger(focus)){
   const start=Math.max(0,focus-3);
   for(let i=start;i<Math.min(start+8,document.objects.length);i++)job.near.add(i);
  }
 }
 for(const index of indices)if(needsThumbnail(index)&&!job.inFlight.has(index))job.queue.add(index);
 if(job.running){job.wake?.();return;}
 if(!job.queue.size&&!job.near.size&&(!scanOffscreen||job.cursor>=document.objects.length))return;
 job.running=true;
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms)),retried=new Set();
 const active=new Set(),ready=[];
 let idleRowsSincePause=0;
 const interactive=()=>busy||wordCommitRunning||validationPending||validationRunning||workspace?.pending||workspace?.revealing||window.editorIsComposing?.()||window.isEditorTypingActive?.();
 const eligible=index=>needsThumbnail(index)&&(document.objects[index].imageDeferred||/^[a-f0-9]{64}$/.test(document.objects[index].nativeSha256??''));
 const request=async(batch,idle)=>{
  active.add(batch);
  for(const index of batch)job.inFlight.add(index);
  let requestId;
  try{
   if(!idle&&(ticket||document.fileCopyGeneration)){
    // Rows can change in place during the RPC or while publication waits for typing.
    const hashes=new Map(batch.map(index=>[index,document.objects[index].nativeSha256]));
    const result=ticket
     ?await native('wordSessionThumbnails',{ticket,indices:batch,documentIdentity:document.documentIdentity,documentSnapshot:document.documentSnapshot})
     :await native('fileCopyThumbnails',{path:document.path,sourceSha256:document.sourceSha256,indices:batch});
    if(current())for(const {index,image} of result.images){
     if(hashes.has(index))ready.push({index,image,nativeSha256:hashes.get(index)});
    }
   }else{
    const index=batch[0],nativeSha256=document.objects[index].nativeSha256;
    requestId=window.wordThumbnailRequestId=(window.wordThumbnailRequestId??0)+1;
    if(idle)job.requestId=requestId;
    const result=await native('wordDocumentThumbnail',{requestId,index,sourceSha256:document.sourceSha256,nativeSha256,visible:!idle});
    if(!current())return;
    if(result?.cancelled){
     if(document.visibleThumbnailIndices?.has(index)||index===job.focus)job.queue.add(index);
     else job.cursor=Math.min(job.cursor,index);
    }else if(result?.unavailable){job.cursor=document.objects.length;job.near.clear();}
    else ready.push({index,image:result?.image,nativeSha256});
   }
  }catch{
   if(current()&&!idle)for(const index of batch){
    if(!retried.has(index)&&(job.focus===index||document.visibleThumbnailIndices?.has(index))){retried.add(index);job.queue.add(index);}
   }
  }finally{
   if(job.requestId===requestId)job.requestId=null;
   for(const index of batch)job.inFlight.delete(index);
   active.delete(batch);
   job.wake?.();
  }
 };
 try{
  // DesktopBridge has already collected a frame of clipped rows. Only
  // individual requests need a gathering interval on the WebKit side.
  if(!batched)await pause(16);
  while(current()){
   // Replies received during composition or typing must not dirty SwiftUI.
   if(interactive()){
    idleRowsSincePause=0;
    // Validation can finish in a few milliseconds. Wake on completion
    // instead of forcing visible rows to wait out a whole polling interval.
    await new Promise(resolve=>{
     const timer=setTimeout(resolve,60);
     job.wake=()=>{globalThis.clearTimeout?.(timer);resolve();};
    });
    job.wake=null;continue;
   }
   if(ready.length)publish(ready.splice(0));
   if(active.size){
    // The legacy batch RPC has no cancel operation. Allow one replacement
    // batch to pass a stale request, without building a backlog on scroll.
    const outstanding=active.values().next().value;
    const preempt=active.size===1&&job.queue.size&&(job.queue.has(job.focus)||
     !outstanding.some(index=>document.visibleThumbnailIndices?.has(index)));
    if(!preempt){
     await new Promise(resolve=>{job.wake=resolve;});
     job.wake=null;
     continue;
    }
   }
   if(job.queue.size){
    idleRowsSincePause=0;
    const batch=[],limit=ticket||document.fileCopyGeneration?8:1;
    if(job.queue.delete(job.focus)&&needsThumbnail(job.focus))batch.push(job.focus);
    for(const index of job.queue){
     if(batch.length===limit)break;
     job.queue.delete(index);
     if(needsThumbnail(index))batch.push(index);
    }
    if(batch.length)void request(batch,false);
    continue;
   }
   if(!canPreload)return;
   // A single cancellable cached row at a time. Idle work never captures Word.
   for(const candidate of job.near){
    if(eligible(candidate))break;
    job.near.delete(candidate);
   }
   if(!job.near.size){
    if(!scanOffscreen)return;
    while(job.cursor<document.objects.length&&!eligible(job.cursor))job.cursor++;
    if(job.cursor>=document.objects.length)return;
   }
   if(!job.near.size&&idleRowsSincePause===0){
    await pause(20);
    if(!current())return;
    if(job.queue.size||job.near.size||interactive())continue;
   }
   const index=job.near.size?job.near.values().next().value:job.cursor++;
   job.near.delete(index);
   void request([index],true);
   idleRowsSincePause=(idleRowsSincePause+1)%8;
  }
 }finally{job.running=false;job.wake=null;}
}
window.cancelWordBackgroundThumbnail=()=>{
 const job=window.wordThumbnailJob;
 if(job?.requestId&&job.cancelling!==job.requestId){
  job.cancelling=job.requestId;
  void native('wordDocumentThumbnailCancel',{requestId:job.requestId}).catch(()=>{});
 }
};
window.nativeStopWordThumbnails=()=>{
 window.wordThumbnailsSuspended=true;
 if(typeof typingThumbnailResumeTimer!=='undefined'){clearTimeout(typingThumbnailResumeTimer);typingThumbnailResumeTimer=null;}
 window.cancelWordBackgroundThumbnail();
 window.wordThumbnailJob=null;
 window.wordDocumentWorkspace?.cancelReveal?.();
};
window.nativeResumeWordThumbnails=()=>{
 window.wordThumbnailsSuspended=false;
 window.updateWordThumbnails();
 window.pptWorkspace?.resumeThumbnails?.();
 window.resumeFavoriteThumbnails?.();
};
window.updateWordThumbnails=()=>{
 const workspace=window.wordDocumentWorkspace;
 const document=workspace?workspace.visibleSource(source):source;
 const job=window.wordThumbnailJob;
 if(job&&(document!==job.document||wordTicket!==job.ticket||
  job.generation!==(window.wordSessionGeneration??0)||
  [document.documentSnapshot,document.documentNumberingRevision,document.liveNumberingRevision,document.sourceSha256].join(':')!==job.revision)){
  window.cancelWordBackgroundThumbnail();window.wordThumbnailJob=null;
 }
 if(window.isEditorTypingActive?.()||(typeof validationRunning!=='undefined'&&!!validationRunning)||(typeof validationPending!=='undefined'&&!!validationPending)){
  window.scheduleWordThumbnailsAfterCooldown?.();
  return;
 }
 if(window.sidebarPublisher?.pendingThumbnails)requestWorkbenchSync();
 if(!window.wordThumbnailsSuspended&&document?.host==='powerpoint'&&wordTicket&&!document.insertion&&document.objects?.some(o=>!o.image)){
  void loadWordThumbnails(wordTicket,document,[selected?.index??document.activeIndex??0]);
 }else if(!window.wordThumbnailsSuspended&&document?.host!=='powerpoint'&&document&&!document.documentLoading&&!document.documentLoadFailed&&(document.fileCopyGeneration||document.hasDocumentContext&&(wordTicket||/^[a-f0-9]{64}$/.test(document.sourceSha256??'')))){
  void loadWordThumbnails(wordTicket,document,document===source?[selected?.index]:[]);
 }
};
window.nativeRequestWordThumbnail=(index,batch)=>{
 const workspace=window.wordDocumentWorkspace;
 const document=workspace?workspace.visibleSource(source):source;
 if(!document||document.catalogProof)return;
 (document.visibleThumbnailIndices??=new Set()).add(index);
 if(document.objects[index]?.image)return;
 if(batch){batch.add(index);return;}
 window.cancelWordBackgroundThumbnail();
 void loadWordThumbnails(wordTicket,document,[index]);
};
window.nativeReleaseWordThumbnail=index=>{
 const job=window.wordThumbnailJob;
 const workspace=window.wordDocumentWorkspace,document=workspace?workspace.visibleSource(source):source;
 document?.visibleThumbnailIndices?.delete(index);
 if(job&&job.document===document&&index!==job.focus){job.queue.delete(index);job.wake?.();}
};
window.nativeWordThumbnailVisibility=value=>{try{
 const workspace=window.wordDocumentWorkspace,document=workspace?workspace.visibleSource(source):source;
 const batch=JSON.parse(value),deck=window.pptWorkspace?.visibleDeck?.(source),visible=new Set();
 for(const item of Array.isArray(batch)?batch:[batch]){
  if(!item||!Number.isInteger(item.index)||item.index<0||typeof item.visible!=='boolean')continue;
  if(deck){
   if(item.documentIdentity===deck.documentIdentity&&item.powerPointSnapshotRevision===deck.snapshotRevision&&item.path===(source?.path??'')){
    window.pptWorkspace.thumbnailVisibility(deck,item.index,item.visible);
   }
   continue;
  }
  if(!document||item.path!==(document.path??'')||item.documentIdentity&&item.documentIdentity!==document.documentIdentity||
     item.fileCopyGeneration!==document.fileCopyGeneration||!document.objects?.[item.index])continue;
  if(item.visible)window.nativeRequestWordThumbnail(item.index,visible);
  else{visible.delete(item.index);window.nativeReleaseWordThumbnail(item.index);}
 }
 if(visible.size){
  window.cancelWordBackgroundThumbnail();
  void loadWordThumbnails(wordTicket,document,visible,{batched:Array.isArray(batch)});
 }
}catch{}};
window.nativeResetSidebar=()=>{
 // Swift commits a patch atomically. Replay all fields after a rejected frame.
 window.sidebarPublisher?.reset();
 workbenchLastFields.clear();
 window.markWorkbenchDirty?.('all');
 requestWorkbenchSync();
};

async function bindSelectedWordFormula(){
 // Kept as a validation boundary for callers. The original Word owner now
 // applies an explicitly identified document target without reopening the App.
 const host=source?.host==='powerpoint'?'PowerPoint':'Word',english=!!window.workbenchEnglish;
 if(!wordTicket||!selected&&!source?.insertion)throw Error(english?`The ${host} edit session has ended. Your input was kept; reopen the target equation.`:`${host} 编辑会话已经结束，输入内容已保留。请重新打开目标公式。`);
 if(source?.insertion)return;
 if(selected.index!==(source.activeIndex??selected.index)&&(!source.hasDocumentContext||!source.documentIdentity))throw Error(english?`Could not read reliable ${host} document information. Your input was kept; reopen the equation from ${host}.`:`没有读取到可靠的 ${host} 文档信息。输入内容已保留，请从 ${host} 重新打开目标公式。`);
}
function changedWordCounterContext(){
 if(!source?.wordNumberingContextSupported||source.insertion||$('layout-chapter').disabled||$('layout-section').disabled)return null;
 const expectedChapter=selected?.layout?.chapter??0,expectedSection=selected?.layout?.section??0;
 const rawChapter=$('layout-chapter').value,rawSection=$('layout-section').value;
 const chapter=rawChapter===''?expectedChapter:Number(rawChapter),section=rawSection===''?expectedSection:Number(rawSection);
 if(chapter===expectedChapter&&section===expectedSection)return null;
 const baseline=selected?.editorCounterBaseline??{chapter:String(selected?.layout?.chapter??''),section:String(selected?.layout?.section??'')};
 const explicitlyChanged=rawChapter!==baseline.chapter||rawSection!==baseline.section;
 const format=$('layout-format').value,formatBaseline=selected?.editorNumberFormatBaseline??selected?.layout?.numberFormat??'';
 const needsInitialContext=(selected?.layout?.numberText||selected?.editorNumberingRequested||format!==formatBaseline)&&/#[CS]/.test(format)&&(expectedChapter<1||expectedSection<1);
 // Showing an editable 1/1 default must not restart an ordinary content edit.
 // A chapter format does need real fields, including for an existing (1).
 if(!explicitlyChanged&&!needsInitialContext)return null;
 if(!Number.isInteger(chapter)||chapter<1||chapter>32767||!Number.isInteger(section)||section<1||section>32767)throw Error('Set both Chapter and Section to integers from 1 to 32767.');
 return {chapter,section,expectedChapter,expectedSection};
}
function wordCounterContextRestarts(){try{return !!changedWordCounterContext();}catch{return false;}}
function guardedNumberingRevision(){
 const layout=source?.savedNumberingLayout,revision=source?.documentNumberingRevision;
 if(!wordTicket||!selected||selected.error||!(source?.documentLoading||source?.documentLoadFailed)||source.insertion||
  !source.hasDocumentContext||source.wordNumberingExistingSupported!==true||!source.wordNumberingSupported||
  !layout||!['numbered-left','numbered-right'].includes(layout.mode)||!layout.numberFormat||
  source.numberingRefreshNeeded||source.documentLoadFailed&&!source.savedNumberingLocal||!Number.isSafeInteger(revision)||revision<0||revision>2147483646||
  !source.documentIdentity||source.documentSnapshot==null||
  !Number.isInteger(source.documentPosition)||source.documentPosition<0||
  !Number.isInteger(source.documentTotal)||source.documentPosition>=source.documentTotal||
  selected!==source.objects?.[source.activeIndex]||!/^[a-f0-9]{64}$/.test(selected.nativeSha256??'')||
  selected.layout?.mode!==layout.mode||selected.editorNumberFormatBaseline!==layout.numberFormat||
  $('layout-format').disabled||$('layout-format').value===selected.editorNumberFormatBaseline||
  wordSessionChanged({ignoreNumberFormat:true}))return null;
 // Counter values can survive draft restoration even while their fields are
 // disabled. Never submit a request that would silently ignore such a change.
 if(['chapter','section'].some(key=>$('layout-'+key).value!==(selected.editorCounterBaseline?.[key]??String(layout[key]??''))))return null;
 const format=$('layout-format').value;
 if(format.includes('#C')&&!(layout.chapter>0)||format.includes('#S')&&!(layout.section>0))return null;
 return revision;
}
function deferWordNumberingSave(quitPreparation){
 const initial=source,ticket=wordTicket,target=selected,savedLayout=initial.savedNumberingLayout;
 const draft=()=>JSON.stringify([mf.value,editingRuler,mode,$('layout-format').value,window.desktopTypographyPatch?.(),
  [...$('character-editor').querySelectorAll('input')].map(e=>e.value)]);
 const requested=draft();
 const operation=initial.documentReady.then(()=>{
  if(quitPreparation?.isCurrent()===false||wordTicket!==ticket||selected!==target||window.wordNumberingSaveWaiting!==operation)return false;
  window.wordNumberingSaveWaiting=null;
  controls();
  if(source===initial||source.documentLoadFailed){
   message('未能读取 Word 编号。编号草稿已保留，未写回 Word。',true);return false;
  }
  if(requested!==draft()||source.documentNumberingRevision!==initial.documentNumberingRevision||target.layout?.numberFormat!==savedLayout.numberFormat||target.layout?.mode!==savedLayout.mode){
   message('Word 编号或当前草稿已变化。请核对后重新点击“更新公式”。',true);return false;
  }
  return commitWordSession(quitPreparation);
 }).finally(()=>{
  if(window.wordNumberingSaveWaiting===operation){window.wordNumberingSaveWaiting=null;controls();}
 });
 window.wordNumberingSaveWaiting=operation;
 message('已保留编号修改，正在校验 Word 文档，校验完成后会写回。');
 controls();
 return operation;
}
window.nativeCommitWordSession=()=>{
 if(window.wordLive?.inFlight)return window.wordLive.inFlight;
 if(source?.liveContent&&!wordTicket)return window.wordLive.finish();
 return commitWordSession();
};
function commitWordSession(quitPreparation){
 const canSubmit=()=>quitPreparation?.isCurrent()!==false;
 const quitPayload=quitPreparation?{quitToken:quitPreparation.token}:{};
 if(!canSubmit())return Promise.resolve(false);
 if(wordCommitRunning)return wordCommitRunning;
 if(window.wordNumberingSaveWaiting)return window.wordNumberingSaveWaiting;
 const host=source?.host==='powerpoint'?'PowerPoint':'Word',english=!!window.workbenchEnglish;
 if(wordSourceUnavailable()){message(english?'The document connection has ended and changes cannot be saved back. Your draft was kept.':'文档连接已结束，无法保存回原文档。草稿已保留。',true);return Promise.resolve(false);}
 if(wordOutcomeUnknown){message(source?.insertion?(english?`The ${host} insertion result could not be confirmed. Check ${host} and close this session before inserting again.`:`${host} 插入结果无法确认。请检查 ${host} 并结束当前会话后，再决定是否重新插入。`):(english?`The ${host} update result could not be confirmed. Check ${host} and close this session before continuing.`:`${host} 更新结果无法确认。请检查 ${host} 并结束当前会话后，再决定下一步。`),true);return Promise.resolve(false);}
 const existingRevision=guardedNumberingRevision();
 if(wordTicket&&source?.savedNumberingLayout&&$('layout-format').value!==selected?.editorNumberFormatBaseline){
  if(existingRevision===null&&source.documentLoading&&source.documentReady)return deferWordNumberingSave(quitPreparation);
  if(existingRevision===null&&source.documentLoadFailed){message('未能读取 Word 编号。编号草稿已保留，未写回 Word。',true);return Promise.resolve(false);}
 }
 const commitGeneration=window.wordSessionGeneration??0;
 const timing={started:performance.now(),kind:source?.insertion?'insert':'save',scoped:existingRevision!==null};
 wordCommitRunning=(async()=>{
 return perform(async()=>{
 const generation=window.wordSessionGeneration??0,ticket=wordTicket,target=selected;
 const current=()=>generation===(window.wordSessionGeneration??0)&&wordTicket===ticket&&selected===target;
 window.setWordWriteStage?.('check');
 let submitted=wordSaveQueued;
 try{
 const acceptReceipt=()=>{
  if(!current())return false;
  if(canSubmit())return true;
  markWordOutcomeUnknown(ticket,generation);return false;
 };
 if(wordSaveQueued){const outcome=await waitForWordSave();if(outcome==='unconfirmed'||!acceptReceipt())return false;await finishWordSave(timing,outcome);return;}
 await bindSelectedWordFormula();
 if(!current()||!canSubmit())return false;
 clearTimeout(timer);await ensureValid();
 if(!current()||!canSubmit())return false;
 if(!wordTicket||!valid||!source?.insertion&&(!selected||selected.error))throw Error(english?`This equation cannot be saved yet. Fix the highlighted issue or click Cancel to keep the original ${host} equation.`:`当前公式尚不能保存。请修正标出的内容，或点“取消”保留 ${host} 原公式。`);
 const replacements=Object.fromEntries([...$('character-editor').querySelectorAll('input')].map(e=>[e.dataset.offset,e.value]));
 const counterContext=existingRevision===null?changedWordCounterContext():null;
 const numberFormatChanged=!source.insertion&&source.wordNumberingSupported&&!$('layout-format').disabled&&($('layout-format').value!==(selected.editorNumberFormatBaseline??selected.layout?.numberFormat??'')||selected.editorNumberingRequested||!!counterContext);
 if(numberFormatChanged&&source.numberingRefreshNeeded)throw Error('Word 中的编号已变化。当前草稿已保留，请刷新后再修改编号。');
 const scoped=existingRevision!==null;
 const destination=source.insertion||!numberFormatChanged&&selected.index===(source.activeIndex??selected.index)?undefined:{index:scoped?source.documentPosition:selected.index,expectedNativeSha256:selected.nativeSha256,documentIdentity:source.documentIdentity};
 const numbering=numberFormatChanged?{format:$('layout-format').value,side:selected.layout?.mode==='numbered-left'?'left':'right',...counterContext?{context:counterContext}:{},...scoped?{existingRevision}:{}}:undefined;
 if(numbering&&!scoped&&source.wordHasLegacyNumbering){
  const numberingRevision=source.documentNumberingRevision;
  if(!canSubmit())return false;
  const answer=await native('confirmWordNumberingMigration',quitPayload);
  if(!current()||!canSubmit())return false;
  if(!answer?.confirmed){message(window.workbenchEnglish?'Kept your numbering draft. Word is unchanged.':'编号草稿已保留，Word 未改动。');return false;}
  if(source.numberingRefreshNeeded||source.documentNumberingRevision!==numberingRevision)throw Error('Word 中的编号已变化。当前草稿已保留，请刷新后再修改编号。');
 }
 const sidebarNumbering=numbering?{...numbering,verifiedStartRevision:source.documentNumberingRevision}:undefined;
 const layout=selected?.layout;
 if(scoped){
  if(!numbering||guardedNumberingRevision()!==existingRevision)throw Error('Word 编号或当前草稿已变化。请核对后重新点击“更新公式”。');
  const preview=await native('numberingPreview',{pattern:numbering.format,values:{chapter:layout.chapter||1,section:layout.section||1,equation:layout.equation||1}});
  if(!current()||!canSubmit())return false;
  if(typeof preview?.text!=='string')throw Error('未能检查 Word 编号格式。草稿已保留。');
  if(layout.equation>0)sidebarNumbering.previewText=preview.text;
 }else if(sidebarNumbering&&!counterContext&&layout?.numberText&&layout.equation>0){
  // Calculate the provisional label alongside the write. If the optional
  // preview is late, the new capture supplies the label.
  void native('numberingPreview',{pattern:numbering.format,values:{chapter:layout.chapter||1,section:layout.section||1,equation:layout.equation}})
   .then(({text})=>{sidebarNumbering.previewText=text;}).catch(()=>{});
 }
 window.wordSaveInFlight=true;
 const isRebuildCommit=!!source.insertion||(!scoped&&sourceEditMode()==='rebuild');
 const rawFlush=window.nativeFlushDraft
  ?await window.nativeFlushDraft({detailed:true,degradeToRebuild:isRebuildCommit})
  :{ok:true,status:'skipped'};
 const flushResult=rawFlush&&typeof rawFlush==='object'
  ?rawFlush
  :(rawFlush===false?{ok:false,status:'failed'}:{ok:true,status:'backed_up'});
 if(!current()||!canSubmit())return false;
 if(!flushResult?.ok){
  throw Error(english
   ?'Local draft backup failed. Your edit was kept and was not written back; please export or retry.'
   :'本地草稿备份失败，当前输入已保留且未写回原文档；请先导出备份或稍后重试。');
 }
 if(scoped&&(guardedNumberingRevision()!==existingRevision||$('layout-format').value!==numbering.format))throw Error('Word 编号或当前草稿已变化。请核对后重新点击“更新公式”。');
 const insertion=source.insertion,binding={ticket,input:source.activePath??source.path,...quitPayload};
 const insertionLayoutPayload=insertion&&source.host!=='powerpoint'?{...source.insertionLayout,...wordLayout()}:null;
 const insertionCompactInline=insertionLayoutPayload?.mode==='inline'?(window.getCompactInlineBox?.()??true)===true:undefined;
 const payload=insertion
  ?{...binding,latex:mf.value,...source.host==='powerpoint'?{}:{layout:insertionLayoutPayload,...insertionCompactInline!==undefined?{compactInline:insertionCompactInline}:{}},typography:window.desktopTypographyPatch?.(),...rulerPatch()}
  :{...binding,target:destination,numbering,...scoped?{mode:'characters',replacements:{}}:{mode:sourceEditMode(),latex:mf.value,replacements,typography:window.desktopTypographyPatch?.(),...rulerPatch()}};
 if(!canSubmit())return false;
 if(!insertion&&!numbering&&source.host!=='powerpoint'&&source.acknowledgement&&source.documentIdentity)payload.captureUndo=true;
 let result,confirmation;
 try{
  window.setWordWriteStage?.('submit');
  submitted=true;
  result=await native(insertion?'wordSessionInsert':'wordSessionSave',payload);
 }
 catch(error){
  if(!current())return false;
  if(['not-submitted','rejected'].includes(error.submissionState)){submitted=false;throw error;}
  // The worker or its transport may have disappeared after submission. Use
  // the original ticket's receipt; never turn a missing reply into a retry.
  wordSaveQueued=true;mf.readOnly=true;$('latex').readOnly=true;
  const outcome=await waitForWordSave(true);if(outcome==='unconfirmed')return false;
  if(acceptReceipt())await finishWordSave(timing,outcome,sidebarNumbering);return;
 }
 if(!current())return false;
 if(scoped||result.acknowledgement){wordSaveQueued=true;mf.readOnly=true;$('latex').readOnly=true;for(const input of $('character-editor').querySelectorAll('input'))input.disabled=true;confirmation=await waitForWordSave();if(confirmation==='unconfirmed')return false;}
 if(!acceptReceipt())return false;
 await finishWordSave(timing,confirmation,sidebarNumbering,result);
 }catch(error){
  if(submitted||canSubmit())throw error;
  return false;
 }
 });
 })().catch(error=>{if(commitGeneration===(window.wordSessionGeneration??0))message(error.message,true);return false;});
 return wordCommitRunning.finally(()=>{window.setWordWriteStage?.(null);window.wordSaveInFlight=false;wordCommitRunning=null;});
}
async function finishWordSave(timing,confirmation,numbering,saveResult=null){
 saveResult??=confirmation?.saveResult;
 const confirmed=wordSaveQueued?performance.now():null;
 window.setWordWriteStage?.('done');
 const host=source?.host==='powerpoint'?'PowerPoint':'Word',english=!!window.workbenchEnglish;
 const savedSource=source,savedLatex=mf.value,savedRuler=editingRuler;
 const workspace=window.wordDocumentWorkspace;
 window.wordLive?.record(source,selected,confirmation,saveResult,numbering);
 const contentSave=workspace?.rememberAfterSave?.(source,selected?.index,confirmation?.change,mf.value,numbering,confirmation?.thumbnail??saveResult?.thumbnail);
 if(contentSave)window.sidebarPublisher?.adoptContentSave?.(savedSource,contentSave);
 const savedNativeSha256=[confirmation?.savedNativeSha256,confirmation?.change?.afterNativeSha256,
  confirmation?.receipt?.change?.afterNativeSha256,saveResult?.savedNativeSha256,saveResult?.receipt?.change?.afterNativeSha256,
  confirmation?.change?.nativeSha256,saveResult?.nativeSha256].find(hash=>typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash));
 const updatedPptDeck=window.pptWorkspace?.rememberAfterSave?.(savedSource,savedLatex,savedNativeSha256,confirmation?.thumbnail??saveResult?.thumbnail)??null;
 const retainedWordIndex=!savedSource?.insertion&&savedSource?.host!=='powerpoint'&&workspace?.hasDocument&&Number.isInteger(workspace?.retainedSelectedIndex)?workspace.retainedSelectedIndex:null;
 const retainedPptIndex=updatedPptDeck&&!savedSource?.insertion&&Number.isInteger(updatedPptDeck.retainedSelectedIndex)?updatedPptDeck.retainedSelectedIndex:null;
 const endedTicket=wordTicket;wordTicket=null;wordSaveQueued=false;wordOutcomeUnknown=false;
 await syncSidebar(true,false,false,endedTicket);if(wordTicket)return;
 let draftCleared=true;try{await window.clearSavedDrafts?.();}catch{draftCleared=false;}if(wordTicket)return;
 if(retainedWordIndex!==null||retainedPptIndex!==null){
  window.draftOutcomeUnknown=false;
  source=retainedPptIndex!==null?updatedPptDeck:null;selected=null;mode='rebuild';editingRuler=savedRuler;
  window.desktopTypographyDetach?.();
  if(mf.value!==savedLatex)mf.value=savedLatex;
  mf.readOnly=false;$('latex').value=savedLatex;$('latex').readOnly=false;
  if(typeof loadObjectLayout==='function'){
   const layout=wordLayout(),counter=n=>Number.isSafeInteger(n)&&n>0&&n<=32767?n:1;
   loadObjectLayout({layout:{mode:layout.mode&&layout.mode!=='unknown'?layout.mode:'inline',
    numberFormat:layout.numberFormat?.trim()||'(#E1)',chapter:counter(layout.chapter),section:counter(layout.section)}});
  }
  window.wordDetachedCleanBaseline={latex:mf.value,typography:JSON.stringify(window.desktopTypographyPatch?.()??null),ruler:JSON.stringify(editingRuler??[]),layout:typeof wordLayout==='function'?wordLayout():null};
  $('source-panel').hidden=true;$('save-edit').hidden=true;$('arrange-source').hidden=true;
  $('word-session-actions').hidden=true;$('export').hidden=false;
  $('title').textContent=retainedPptIndex!==null?(english?'PowerPoint Presentation':'PowerPoint 演示文稿'):(english?'Saved to Word':'已保存回 Word');
  $('subtitle').textContent=retainedPptIndex!==null?(english?'Click an equation in the sidebar to edit it live in PowerPoint.':'点击左侧公式列表中的任意公式，即可在 PowerPoint 中实时编辑。'):(english?'Click any equation in the sidebar to continue editing, or start a new equation.':'点击左侧任意公式可继续编辑，或点击“新建”开始新公式。');
  if(retainedWordIndex===null)window.resetEditorHistory?.();renderModes();controls();
  if(contentSave)requestWorkbenchSync();
  else{renderObjects(false);window.updateWordThumbnails?.();}
 }else{
  resetNewFormula();$('word-session-actions').hidden=true;$('export').hidden=false;
  if(updatedPptDeck&&!wordTicket){
   source=updatedPptDeck;selected=null;renderObjects(false);controls();
  }else if(!updatedPptDeck&&!wordTicket&&savedSource?.host==='powerpoint'&&savedSource.pptRefreshAfterSave){
   // Wait for the save lock to clear, but never follow a new editor.
   setTimeout(()=>{
    if(!wordTicket&&!source&&!window.hasRecoverableDraft?.())void window.pptWorkspace?.refreshAfterSave?.(savedSource);
   },0);
  }
 }
 message(draftCleared?(english?`Saved to ${host} equation.`:`已保存回 ${host} 原生公式。`):(english?`Saved to ${host}; local draft cleanup will retry.`:`已保存回 ${host}；本地草稿清理尚未完成，会继续重试。`));
 if(confirmed!==null){
  try{postNativeMessage({action:'wordSaveTiming',payload:{kind:timing.kind,scoped:timing.scoped,confirmedMs:confirmed-timing.started,totalMs:performance.now()-timing.started}});}catch{}
 }
}
function releaseWordSaveLock(){wordSaveQueued=false;const readOnly=mode==='characters'||!!selected?.error;mf.readOnly=readOnly;$('latex').readOnly=readOnly;for(const input of $('character-editor').querySelectorAll('input'))input.disabled=!!selected?.error;}
function markWordOutcomeUnknown(ticket,generation){
 if(wordTicket!==ticket||generation!==(window.wordSessionGeneration??0))return;
 const host=source?.host==='powerpoint'?'PowerPoint':'Word',english=!!window.workbenchEnglish;
 wordSaveQueued=false;wordOutcomeUnknown=true;mf.readOnly=true;$('latex').readOnly=true;for(const input of $('character-editor').querySelectorAll('input'))input.disabled=true;controls();
 message(source?.insertion?(english?`Could not confirm whether ${host} inserted the equation. Your draft was kept; check ${host} before inserting again.`:`${host} 是否已插入无法确认。草稿已保留；请先检查 ${host}，结束此会话前不要再次插入。`):(english?`Could not confirm whether ${host} updated the equation. Your draft was kept; check ${host} before continuing.`:`${host} 是否已完成更新无法确认。草稿已保留；请先检查 ${host}，再决定下一步。`),true);
}
async function waitForWordSave(){
 const recoverSaveResult=arguments[0]===true;
 const silent=window.wordLive?.inFlight;
 if(!silent)window.setWordWriteStage?.('confirm');
 const host=source?.host==='powerpoint'?'PowerPoint':'Word',english=!!window.workbenchEnglish;
 if(!silent)message(english?`Saving to ${host}…`:`正在保存回 ${host}…`);const ticket=wordTicket,generation=window.wordSessionGeneration??0,deadline=Date.now()+60000;let nextNotice=Date.now()+20000,pollDelay=25,waitForAck=true,timeoutId;const timedOut={timeout:true};
 const deadlineReached=new Promise(resolve=>{timeoutId=setTimeout(()=>resolve(timedOut),Math.max(0,deadline-Date.now()));});
 while(true){
  if(wordTicket!==ticket||generation!==(window.wordSessionGeneration??0)){clearTimeout(timeoutId);throw Error(english?'This edit session has ended.':'本次编辑已结束。');}
  const pending=Promise.resolve().then(()=>native('wordSessionStatus',{ticket,...recoverSaveResult?{recoverSaveResult:true}:{},...waitForAck?{waitForAck:true}:{}})).then(result=>({result}),error=>({error}));
  const response=await Promise.race([pending,deadlineReached]);
  if(response===timedOut){markWordOutcomeUnknown(ticket,generation);return 'unconfirmed';}
  if(wordTicket!==ticket||generation!==(window.wordSessionGeneration??0)){clearTimeout(timeoutId);throw Error(english?'This edit session has ended.':'本次编辑已结束。');}
  if(response.result?.state==='committed'){clearTimeout(timeoutId);return response.result;}
  if(response.result?.state==='failed'){
   clearTimeout(timeoutId);releaseWordSaveLock();
   const reason=response.result?.reason;
   if(source?.insertion&&host==='PowerPoint'){
    const msg=reason==='target-presentation-closed'
     ?(english?'The target PowerPoint presentation was closed. Insertion was stopped and your draft was kept.':'目标 PowerPoint 演示文稿已关闭，已阻止错插并保留草稿。')
     :reason==='target-slide-missing'
     ?(english?'The target PowerPoint slide was deleted or is no longer available. Insertion was stopped and your draft was kept.':'目标 PowerPoint 幻灯片已删除或不可用，已阻止错插并保留草稿。')
     :reason==='target-readonly'
     ?(english?'The target PowerPoint presentation is read-only. Insertion was stopped and your draft was kept.':'目标 PowerPoint 演示文稿为只读，已阻止错插并保留草稿。')
     :(english?'PowerPoint could not insert into the bound slide. Your draft was kept; copy it and start a new insertion or cancel this edit.':'PowerPoint 未能插入到绑定的幻灯片，草稿已保留。可复制后重新发起插入，或取消当前编辑。');
    throw Error(msg);
   }
   throw Error(english?`${host} failed to save. Your input was kept; copy it and reopen the ${host} equation or cancel this edit.`:`${host} 未能完成保存，输入内容已保留。可复制后重新打开 ${host} 公式，或取消当前编辑。`);
  }
  if(response.result?.state==='unconfirmed'){clearTimeout(timeoutId);markWordOutcomeUnknown(ticket,generation);return 'unconfirmed';}
  if(Date.now()>=nextNotice){message(english?`Still waiting for ${host} to confirm the save; your edits are kept.`:`仍在等待 ${host} 确认保存；编辑内容会继续保留。`);nextNotice=Date.now()+20000;}
  const remaining=deadline-Date.now();if(remaining<=0){clearTimeout(timeoutId);markWordOutcomeUnknown(ticket,generation);return 'unconfirmed';}
  if(response.result?.waitForAck===true)continue;
  if(response.result)waitForAck=false;
  // Older services reply immediately while Word is committing. Probe early
  // on a healthy connection, but don't accelerate transport-error retries.
  if(response.error)pollDelay=Math.max(250,pollDelay);
  const pause=await Promise.race([new Promise(resolve=>setTimeout(resolve,Math.min(pollDelay,remaining))),deadlineReached]);
  if(pause===timedOut){markWordOutcomeUnknown(ticket,generation);return 'unconfirmed';}
  pollDelay=Math.min(1000,pollDelay<200?pollDelay*2:Math.ceil(pollDelay*1.5));
 }
}
function wordSessionChanged({ignoreNumberFormat=false}={}){
 if(window.editorIsComposing?.())return true;
 if(selected?.error&&!source?.insertion)return false;
 if(source?.insertion){
  if(source.host==='powerpoint')return !!mf.value.trim()||!!window.desktopTypographyChanged?.()||JSON.stringify(editingRuler??[])!=='[]';
  const initial=source.insertionLayout??{},layout=wordLayout();
  return !!mf.value.trim()||!!window.desktopTypographyChanged?.()||JSON.stringify(editingRuler??[])!=='[]'||
   layout.mode!==(initial.mode||'inline')||!ignoreNumberFormat&&(source.insertionDraftFormat||layout.numberFormat!==(initial.numberFormat??'(#E1)'))||
   layout.chapter!==(initial.chapter??1)||layout.section!==(initial.section??1);
 }
 return !selected||
  source?.wordNumberingContextSupported&&['chapter','section'].some(key=>!$('layout-'+key).disabled&&$('layout-'+key).value!==(selected.editorCounterBaseline?.[key]??String(selected.layout?.[key]??'')))||
  mf.value!==selected.editorBaseline||!!window.desktopTypographyChanged?.()||JSON.stringify(editingRuler??[])!==JSON.stringify(selected.ruler??[])||
  !ignoreNumberFormat&&source?.wordNumberingSupported&&!$('layout-format').disabled&&($('layout-format').value!==(selected.editorNumberFormatBaseline??selected.layout?.numberFormat??'')||selected.editorNumberingRequested)||
  [...$('character-editor').querySelectorAll('input')].some(input=>input.value!==(selected.characters.find(c=>String(c.offset)===input.dataset.offset)?.char));
}
let latestWordQuitPreparation={token:0};
window.nativeInvalidateQuitPreparation=token=>{
 if(Number.isSafeInteger(token)&&token>=latestWordQuitPreparation.token)latestWordQuitPreparation={token};
};
window.nativePrepareToClose=async(quitToken,deadlineMS)=>{
 let quitPreparation;
 if(quitToken!==undefined){
  if(!Number.isSafeInteger(quitToken)||quitToken<=latestWordQuitPreparation.token||!Number.isFinite(deadlineMS))return false;
  // The WebKit invalidation message can arrive after a delayed Promise wakes.
  const pageDeadline=performance.now()+Math.max(0,deadlineMS-Date.now());
  quitPreparation={token:quitToken,isCurrent:()=>latestWordQuitPreparation===quitPreparation&&Date.now()<deadlineMS&&performance.now()<pageDeadline};
  latestWordQuitPreparation=quitPreparation;
 }
 const isCurrent=()=>quitPreparation?.isCurrent()!==false;
 if(window.wordLive?.inFlight)return false;
 const confirmDiscard=async()=>{
  if(!isCurrent())return false;
  const answer=await native('confirmWordSessionSwitch',{closing:true,...quitPreparation?{quitToken}:{}});
  return answer?.discard&&isCurrent()?cancelWordSession(quitPreparation):false;
 };
 if(!isCurrent())return false;
 window.nativeStopWordThumbnails?.();
 if(window.wordDocumentWorkspace?.pending&&!wordTicket){window.wordSessionGeneration=(window.wordSessionGeneration??0)+1;await window.wordDocumentWorkspace.cancelPending();}
 if(!isCurrent())return false;
 if(wordOutcomeUnknown)return cancelWordSession(quitPreparation);
 if(wordCommitRunning){
  const saved=await wordCommitRunning;
  if(!isCurrent())return false;
  if(saved||!wordTicket)return saved;
  if(wordOutcomeUnknown)return cancelWordSession(quitPreparation);
  return confirmDiscard();
 }
 try{await waitForEditorIdle(3000);}catch{return confirmDiscard();}
 if(!isCurrent())return false;
 if(wordNavigating)return confirmDiscard();
 if(!wordTicket){
  // A pending Word request can be cancelled while a standalone draft is open.
  const saved=await window.nativeFlushDraft?.();
  return isCurrent()&&!wordTicket&&saved!==false;
 }
 if(!wordSaveQueued&&!wordSessionChanged())return cancelWordSession(quitPreparation);
 const saved=await commitWordSession(quitPreparation);
 if(!isCurrent())return false;
 return !saved&&wordTicket?confirmDiscard():saved;
};
window.nativeCancelWordSession=async()=>{
 return cancelWordSession();
};
async function cancelWordSession(quitPreparation){
 if(window.wordLive?.inFlight)return false;
 if(source?.liveContent&&!wordTicket&&window.hasRecoverableDraft?.()){
  if(!await confirmDraftReplacement({closing:true}))return false;
 }
 if(quitPreparation?.isCurrent()===false)return false;
 window.cancelWordBackgroundThumbnail?.();
 window.wordNumberingSaveWaiting=null;
 await window.wordDocumentWorkspace?.cancelPending();
 if(quitPreparation?.isCurrent()===false)return false;
 if(wordOutcomeUnknown){
  window.wordDocumentWorkspace?.remember(source);
  const isInsertion=source?.insertion===true,host=source?.host==='powerpoint'?'PowerPoint':'Word',english=!!window.workbenchEnglish,ticket=wordTicket,before=window.wordSessionGeneration??0,oldSource=source,oldSelection=selected,oldMode=mode;
  const recovered=await window.materializeUnknownDraft?.().catch(()=>null);
  if(quitPreparation?.isCurrent()===false||wordTicket!==ticket||before!==(window.wordSessionGeneration??0))return false;
  const generation=window.wordSessionGeneration=before+1;clearTimeout(wordNavigationTimer);wordNavigating=false;wordTicket=null;wordSaveQueued=false;wordOutcomeUnknown=false;window.draftOutcomeUnknown=true;
  source=oldMode==='characters'?oldSource:null;selected=oldMode==='characters'?oldSelection:null;mode=oldMode==='characters'?'characters':'rebuild';
  mf.readOnly=mode==='characters';$('latex').readOnly=mf.readOnly;$('source-panel').hidden=!selected;$('save-edit').hidden=true;$('arrange-source').hidden=true;$('title').textContent='新建公式';$('eyebrow').textContent='FORMULA EDITOR';$('subtitle').textContent=isInsertion?(english?`Check the insertion result in ${host} before starting a new insertion.`:`请先检查 ${host} 中的插入结果，再决定是否开始新的插入。`):(english?`Check the update result in ${host} before continuing.`:`请先检查 ${host} 中的更新结果，再决定下一步。`);$('word-session-actions').hidden=true;$('export').hidden=false;
  await syncSidebar(true,false,false,ticket,oldSource?.host==='powerpoint'?'powerpoint':'word');
  if(generation===(window.wordSessionGeneration??0)&&!wordTicket){if(recovered?.draft)await window.applyRecoveredDraft?.(recovered);else changed();message(isInsertion?(english?`Closed the unconfirmed ${host} session; your draft was kept. Check ${host} before inserting again.`:`已结束未确认的 ${host} 会话；公式草稿仍保留。请先检查 ${host}，再决定是否重新插入。`):(english?`Closed the unconfirmed ${host} session; your draft was kept. Check the update result in ${host}.`:`已结束未确认的 ${host} 会话；公式草稿仍保留。请先检查 ${host} 中的更新结果。`));controls();}
  return true;
 }
 const host=source?.host==='powerpoint'?'PowerPoint':'Word',english=!!window.workbenchEnglish;
 if(window.wordSaveInFlight||wordSaveQueued){message(english?`${host} is finishing the save. Your edits will be kept until confirmation.`:`${host} 正在完成保存，请稍候。确认结果前会保留编辑内容。`);return false;}
 const ticket=wordTicket,before=window.wordSessionGeneration??0;
 if(quitPreparation&&ticket){
  const acknowledgement=await native('wordSessionCancel',{ticket,quitToken:quitPreparation.token}).catch(()=>null);
  if(acknowledgement?.state!=='cancelled'||!quitPreparation.isCurrent()||wordTicket!==ticket||(window.wordSessionGeneration??0)!==before)return false;
 }
 window.wordDocumentWorkspace?.rememberAfterCancel?.(source);
 const generation=window.wordSessionGeneration=before+1;clearTimeout(wordNavigationTimer);wordNavigating=false;wordTicket=null;wordSaveQueued=false;
 if(ticket&&!quitPreparation)native('wordSessionCancel',{ticket}).catch(()=>{});
 await syncSidebar(true,false,false,ticket);if(generation===(window.wordSessionGeneration??0)&&!wordTicket){resetNewFormula();$('word-session-actions').hidden=true;$('export').hidden=false;message(english?'Edit session closed.':'已结束本次编辑。');controls();}return true;
}
$('word-session-save').onclick=window.nativeCommitWordSession;$('word-session-cancel').onclick=window.nativeCancelWordSession;

// The native workbench owns navigation, palettes and inspectors. The existing
// editor and preference controls remain the source of truth for every action.
var workbenchScheduled=false,workbenchZoom=0;
const canvasZoomLevels=[50,75,100,125,150,200,250,300];
editorViewport=window.createEquationViewport(mf,{getZoom:()=>workbenchZoom,onScaleChange:()=>requestWorkbenchSync()});
window.nativeFocusCanvas=()=>mf.focus();
window.nativeRefreshEditorSurface=()=>editorViewport.reveal();
const workbenchLastFields=new Map();
let workbenchFavoriteImages=new Map();
let workbenchFavoriteRenderRunning=false;
function requestWorkbenchSync(){
 if(!window.workbenchAction||workbenchScheduled)return;
 workbenchScheduled=true;
 // Coalesce sidebar and validation updates into the next paint. A window
 // hidden between scheduling and paint still needs a native state update.
 let frame,timeout,sent=false;
 const flush=()=>{
  if(sent)return;
  sent=true;workbenchScheduled=false;
  if(frame!=null)window.cancelAnimationFrame?.(frame);
  clearTimeout(timeout);
  try{publishWorkbenchState();}
  catch(error){try{postNativeMessage({action:'workbenchError',payload:{error:error.message}});}catch{}}
 };
 const paint=typeof window.requestAnimationFrame==='function'&&!document.hidden;
 timeout=setTimeout(flush,paint?32:16);
 if(paint)frame=window.requestAnimationFrame(flush);
}
function workbenchFields(container,kind,disable=busy){
 return [...$(container).children].map(row=>{
  const input=row.querySelector('input'),select=row.querySelector('select');
  if(!input)return null;
  return {id:kind+'-'+row.dataset.id,label:row.querySelector('span')?.textContent||'',value:input.value,options:[],disabled:input.disabled||disable,unit:kind==='font'?'':select?.value||'',units:kind==='font'?[]:[...select?.options||[]].map(o=>o.value),style:kind==='font'?select?.value||'0':'0'};
 }).filter(Boolean);
}
function documentSidebarState(){const pptDeck=window.pptWorkspace?.visibleDeck?.(source);const documentSource=pptDeck||(window.wordDocumentWorkspace?window.wordDocumentWorkspace.visibleSource(source):source);if(window.sidebarPublisher)return {documentSource,...window.sidebarPublisher.snapshot(documentSource)};return {documentSource,objects:(documentSource?.objects||[]).map(o=>({id:o.index,position:documentSource.documentPosition===undefined?o.index+1:documentSource.documentPosition+1,label:'公式 '+(o.index+1),detail:o.formulaMessages?.zh??(o.error?'这条公式已设为只读，保留原始 MathType 数据。':'原生 MathType · '+(o.application||'MathType')),...o.formulaMessages?{detailEnglish:o.formulaMessages.en}:{},latex:o.latex||'',image:o.image||null,readOnly:!!o.error||o.readOnly===true,numberText:(o.layout?.numberText??o.numberText)?.trim()||null,...Number.isInteger(o.slideIndex)?{slideIndex:o.slideIndex}:{},...Number.isInteger(o.slideOrdinal)?{slideOrdinal:o.slideOrdinal}:{},...Number.isInteger(o.slideEquationCount)?{slideEquationCount:o.slideEquationCount}:{},numberStatus:documentSource.numberingRefreshNeeded?"stale":!o.layout?.numberText&&documentSource.documentLoading?"pending":"snapshot"} ))};}
const COMPACT_INLINE_STORAGE_KEY='equationlab.compactInlineBox';
function readCompactInlineBoxPreference(){
 try{
  const stored=typeof localStorage!=='undefined'?localStorage.getItem(COMPACT_INLINE_STORAGE_KEY):null;
  if(stored==='false'||stored==='0')return false;
  if(stored==='true'||stored==='1')return true;
 }catch{}
 return true;
}
let compactInlineBox=readCompactInlineBoxPreference();
window.getCompactInlineBox=()=>compactInlineBox;
window.setCompactInlineBox=value=>{
 const next=value!==false&&value!=='false'&&value!==0;
 if(compactInlineBox===next)return compactInlineBox;
 compactInlineBox=next;
 try{if(typeof localStorage!=='undefined')localStorage.setItem(COMPACT_INLINE_STORAGE_KEY,next?'true':'false');}catch{}
 window.markWorkbenchDirty?.('layout');
 requestWorkbenchSync();
 return compactInlineBox;
};
const workbenchDirty={typography:true,layout:true,sidebar:true,favorites:true,presets:true};
let workbenchFavoriteCache={};
let workbenchCachedSidebar=null,workbenchCachedRawBusy=null,workbenchCachedRulerRef,workbenchCachedRulerSelected=null,workbenchCachedRulerChanged=false;
window.markWorkbenchDirty=(scope='all')=>{
 if(scope==='all'){for(const key of Object.keys(workbenchDirty))workbenchDirty[key]=true;return;}
 if(Array.isArray(scope)){for(const item of scope)if(Object.hasOwn(workbenchDirty,item))workbenchDirty[item]=true;return;}
 if(Object.hasOwn(workbenchDirty,scope))workbenchDirty[scope]=true;
};
const workbenchCollectionKeys=new Set(['fonts','sizes','extraSizes','spaces','layout','templates','objectsDelta','favorites','favoritesDelta']);
function publishWorkbenchState(){
 const fullRefresh=workbenchLastFields.size===0;
 const pptDeck=window.pptWorkspace?.visibleDeck?.(source);
 const visibleDocument=pptDeck||(window.wordDocumentWorkspace?window.wordDocumentWorkspace.visibleSource(source):source);
 const sidebarPublisherDirty=typeof window.sidebarPublisher?.isDirty==='function'?window.sidebarPublisher.isDirty(visibleDocument):null;
 const needSidebar=fullRefresh||workbenchDirty.sidebar||!workbenchCachedSidebar||workbenchCachedSidebar.documentSource!==visibleDocument||sidebarPublisherDirty===true;
 const sidebar=needSidebar?documentSidebarState():{documentSource:workbenchCachedSidebar.documentSource,objects:workbenchCachedSidebar.objects,delta:null};
 if(needSidebar){workbenchCachedSidebar={documentSource:sidebar.documentSource,objects:sidebar.objects};workbenchDirty.sidebar=false;}
 const documentSource=sidebar.documentSource;
 // A save temporarily disables all fields. Only legacy clients need this
 // transient flag merged into each individual field.
 const incremental=window.equationLabWorkbenchVersion>=2;
 const disable=!incremental&&busy;
 const needTypography=fullRefresh||workbenchDirty.typography||disable!==workbenchCachedRawBusy||!workbenchLastFields.has('fonts');
 const needLayout=fullRefresh||workbenchDirty.layout||disable!==workbenchCachedRawBusy||!workbenchLastFields.has('layout');
 workbenchCachedRawBusy=disable;
 const isPowerPointActive=source?.host==='powerpoint'||documentSource?.host==='powerpoint';
 if(window.emptyFileOMML&&(documentSource||window.wordDocumentWorkspace?.documentIdentity))window.emptyFileOMML=0;
 const rawRetained=!wordTicket&&!selected&&documentSource?(documentSource.retainedSelectedIndex??(isPowerPointActive?window.pptWorkspace?.retainedSelectedIndex:window.wordDocumentWorkspace?.retainedSelectedIndex)??null):null;
 const retainedSelected=Number.isInteger(rawRetained)&&rawRetained>=0&&rawRetained<sidebar.objects.length?rawRetained:null;
 const retainedNumberingObject=!selected&&retainedSelected!==null&&!isPowerPointActive&&!documentSource?.numberingRefreshNeeded?documentSource?.objects?.[retainedSelected]??null:null;
 const numberingOwner=selected??retainedNumberingObject;
 const numberingSource=selected?source:documentSource;
 if(fullRefresh||editingRuler!==workbenchCachedRulerRef||selected!==workbenchCachedRulerSelected){
  workbenchCachedRulerRef=editingRuler;
  workbenchCachedRulerSelected=selected;
  workbenchCachedRulerChanged=JSON.stringify(editingRuler??[])!==JSON.stringify(selected?.ruler??[]);
 }
 const state={
  ...window.equationSelectionState?.(mf),
  activeHost:isPowerPointActive?'powerpoint':(wordTicket||documentSource?.hasDocumentContext||source?.fileCopyGeneration!=null)?'word':'standalone',
  documentName:isPowerPointActive?(documentSource?.documentName||'PowerPoint 演示文稿'):(documentSource?.documentName||window.wordDocumentWorkspace?.documentName||window.wordDocumentWorkspace?.otherWordDocumentName||(wordTicket?'Word 中的公式':source?.path?.split(/[\\/]/).pop()||'新建公式')),otherWordDocumentName:window.wordDocumentWorkspace?.otherWordDocumentName||null,wordDocumentUnavailable:!isPowerPointActive&&!!window.wordDocumentWorkspace?.wordDocumentUnavailable,documentPath:source?.path||'',latex:selected?.error?$('latex').value:mf.value,
  openWordDocuments:window.wordDocumentWorkspace?.openDocuments||[],wordWorkspaceConnected:!!window.wordDocumentWorkspace?.connected,wordDocumentIdentity:window.wordDocumentWorkspace?.documentIdentity||null,
  openPowerPointPresentations:window.pptWorkspace?.presentations||[],powerPointWorkspaceConnected:!!window.pptWorkspace?.connected,powerPointDocumentIdentity:window.pptWorkspace?.activeDeckIdentity||null,powerPointSnapshotRevision:documentSource?.pptCatalog?documentSource.snapshotRevision:null,
  powerPointSnapshotSource:documentSource?.pptCatalog?documentSource.snapshotSource:null,
  powerPointRefreshFailed:!!pptDeck?.refreshFailed,
  wordAppInsertionSupported:!!window.wordDocumentWorkspace?.insertionSupported,
  selected:source?.host==='powerpoint'&&Number.isInteger(source?.pptDeckIndex)?source.pptDeckIndex:(source?.catalogProof||documentSource!==source&&source?.documentPosition!==undefined?source.documentPosition:selected?.index??retainedSelected),
  selectedCharactersOnly:selected?.charactersOnly===true,
  selectedFormulaMessages:selected?.charactersOnly===true?selected.formulaMessages??null:null,
  wordInsertionEquation:source?.insertion?source.insertionLayout?.equation??null:null,
  documentNumberFormat:source?.documentNumberFormat??null,wordNumberingMayMigrate:!!wordTicket&&!source?.insertion&&source?.wordHasLegacyNumbering===true,fileCopyGeneration:documentSource===source?source?.fileCopyGeneration??null:null,
  wordNumberingRestarts:!!source?.wordNumberingContextSupported&&(source.insertion&&(source.insertionLayout?.contextEstablished===false&&$('layout-mode').value.startsWith('numbered-')&&/#[CS]/.test($('layout-format').value)||['chapter','section'].some(key=>$('layout-'+key).value!==String(source.insertionLayout?.[key]??'')))||!source.insertion&&wordCounterContextRestarts()),
  wordDocumentLoading:!!documentSource?.documentLoading,wordDocumentLoadFailed:!!documentSource?.documentLoadFailed,wordDocumentTotal:documentSource?.documentTotal??sidebar.objects.length,
  ommlCount:isPowerPointActive?0:documentSource?(documentSource.ommlCount??documentSource.documentContext?.ommlCount??0):
   window.wordDocumentWorkspace?.documentIdentity?(window.wordDocumentWorkspace.ommlCount??0):(window.emptyFileOMML??0),
  wordDocumentContextMissing:!isPowerPointActive&&!!wordTicket&&!!source&&!source.insertion&&!source.hasDocumentContext,
  wordDocumentRebinding:!isPowerPointActive&&!!source?.documentRebinding,
  wordDocumentRebindFailed:!isPowerPointActive&&!!source?.documentRebindFailed,
  wordDocumentRebindFailureReason:isPowerPointActive?null:(source?.documentRebindFailureReason??null),
  wordDocumentReadState:isPowerPointActive?null:(window.wordDocumentWorkspace?.documentReadState??null),
  wordCatalogAvailable:!!(source?.catalogProof||source?.savedCatalogue),

  activeCategory:window.workbenchCategory||[...$('categories').children].find(b=>b.classList.contains('selected'))?.textContent||'常用结构',
  numbering:numberingOwner?{hasDocumentContext:!!numberingSource?.hasDocumentContext||!wordTicket,actualNumber:(numberingOwner.layout?.numberText??numberingOwner.numberText)||null,chapter:numberingOwner.layout?.chapter??null,section:numberingOwner.layout?.section??null,equation:numberingOwner.layout?.equation??null,bookmark:numberingOwner.layout?.bookmarkName??null,referenceCount:numberingOwner.layout?.referenceCount??null,position:(selected?source.documentPosition??selected.index:retainedSelected)+1,total:numberingSource?.documentTotal??numberingSource?.objects?.length??sidebar.objects.length,format:numberingOwner.layout?.numberFormat??null,mode:numberingOwner.layout?.mode??'unknown'}:null,
  statusTitle:$('status-title').textContent,statusDetail:$('status-detail').textContent,statusError:!!selected?.error||$('native-status').classList.contains('error'),statusWarning:$('native-status').classList.contains('warning'),matrix:matrixContext(),
  ...window.wordLive?.state(),
  draftRecovery:window.draftRecoveryState??{available:false},message:window.canvasShortcuts?.status||$('message').textContent,messageError:!window.canvasShortcuts?.status&&$('message').classList.contains('error'),valid,canExport:!wordNavigating&&!window.wordNumberingSaveWaiting&&exportAvailable(),wordOutcomeUnknown,busy:busy||wordNavigating||!!window.wordDocumentWorkspace?.pending&&!window.wordDocumentWorkspace?.resumingEdit||!!window.pptWorkspace?.pending,mode:selected?mode:'rebuild',readOnly:!!mf.readOnly||busy&&!window.documentPreflightEditing||wordNavigating,
  canSaveEdit:!$('save-edit').hidden,canArrange:!$('arrange-source').hidden,canFactoryReset:!$('desktop-factory-fonts').disabled,arrangeAll:$('arrange-all').checked,zoom:workbenchZoom,effectiveZoom:editorViewport.effectiveZoom,keyboardVisible:!!window.mathVirtualKeyboard?.visible,ruler:editingRuler??[],rulerChanged:workbenchCachedRulerChanged,canUndo:canMoveEditorHistory(),canRedo:canMoveEditorHistory(true)
 };
 Object.assign(state,window.syncFavoriteButton?.(state.latex));
 if(incremental)state.editorFieldsBusy=busy;
 if(fullRefresh||workbenchDirty.presets){
  Object.assign(state,window.desktopUserPresetsSnapshot?.());
  workbenchDirty.presets=false;
 }
 if(needTypography){
  state.matchesMathTypeFactory=!!window.desktopTypographyMatchesFactory?.();
  state.fonts=workbenchFields('desktop-fonts','font',disable);
  state.sizes=workbenchFields('desktop-sizes','sizes',disable);
  state.extraSizes=workbenchFields('desktop-extra-sizes','extraSizes',disable);
  state.spaces=workbenchFields('desktop-spaces','spaces',disable);
  workbenchDirty.typography=false;
 }
 if(needLayout){
  state.layout=['layout-mode','layout-format','layout-chapter','layout-section'].map(id=>{
   const el=$(id);return {id,label:{'layout-mode':'公式位置','layout-format':'编号格式','layout-chapter':'章','layout-section':'节'}[id],value:el.value,options:[...el.options||[]].map(o=>({value:o.value,label:o.textContent})),disabled:el.disabled||disable,unit:'',units:[],style:'0'};
  });
  state.compactInlineBox=compactInlineBox;
  workbenchDirty.layout=false;
 }
 const delta={};
 for(const key of Object.keys(state)){
  const value=state[key];
  // Scalar values (including the entire LaTeX string) already compare by
  // value. Only structured fields need a snapshot for in-place edits.
  const signature=value!==null&&typeof value==='object'?JSON.stringify(value):value;
  if(signature===workbenchLastFields.get(key))continue;
  workbenchLastFields.set(key,signature);
  delta[key]=value;
 }
 if(!workbenchLastFields.has('templates')){
  // Groups are built once per web editor load, including after a WebKit restart.
  delta.categories=Object.keys(groups);
  delta.templates=Object.entries(groups).flatMap(([category,items])=>items.map(([label,latex,hint],index)=>({id:category+':'+index,category,label,latex,hint:hint||''})));
  workbenchLastFields.set('templates',true);
 }
 // List edits are immediate. A typing sync must not pick up cached thumbnails
 // even if they arrived before this frame was scheduled.
 if(fullRefresh||workbenchFavoriteCache.list!==favorites){
  publishFavoriteCards(delta);
 }else if(workbenchDirty.favorites||workbenchFavoriteCache.objects!==source?.objects||
          workbenchFavoriteCache.imageCount!==workbenchFavoriteImages.size){
  if(favoriteThumbnailsPaused())workbenchDirty.favorites=true;
  else publishFavoriteCards(delta);
 }
 if(sidebar.delta)delta.objectsDelta=sidebar.delta;else if(!window.sidebarPublisher&&needSidebar)delta.objects=sidebar.objects;
 // Swift resets missing counts on document changes, even when both counts match.
 if(['wordDocumentIdentity','documentPath','wordDocumentTotal','objects'].some(key=>Object.hasOwn(delta,key)))delta.ommlCount=state.ommlCount;
 const keys=Object.keys(delta);
 if(keys.length){
  // The v2 receiver decodes these strings directly, avoiding a WebKit
  // dictionary tree followed by another JSONSerialization round trip.
  if(incremental)for(const key of keys){
   if(!workbenchCollectionKeys.has(key))continue;
   const cached=workbenchLastFields.get(key);
   (delta.collectionJSON??={})[key]=typeof cached==='string'?cached:JSON.stringify(delta[key]);
   delete delta[key];
  }
  try{postNativeMessage({action:'workbenchState',payload:delta});}
  catch(error){
   workbenchLastFields.clear();
   window.sidebarPublisher?.reset();
   throw error;
  }
 }
 document.body.classList.toggle('character-mode',!!selected&&mode==='characters');
 document.body.classList.toggle('source-mode',!!selected);
 window.resumeFavoriteThumbnails();
}
function publishFavoriteCards(delta){
 const previous=workbenchLastFields.get('favorites'),sourceImages=favoriteSourceImages();
 const keys=new Set(favorites.map(item=>item.latex??item));
 for(const latex of workbenchFavoriteImages.keys())if(!keys.has(latex))workbenchFavoriteImages.delete(latex);
 const imageFor=latex=>workbenchFavoriteImages.get(latex)||sourceImages?.get(latex)||null;
 let revision=workbenchFavoriteCache.revision??0;
 let reset=!previous||previous.length!==favorites.length;
 const upserts=[];
 for(let id=0;id<favorites.length;id++){
  const item=favorites[id],latex=item.latex??item,row=previous?.[id],image=imageFor(latex);
  if(row?.latex!==latex)reset=true;
  else if(row.title===item.title&&row.image===image)continue;
  upserts.push({id,label:'收藏 '+(id+1),...item.title?{title:item.title}:{},detail:'收藏公式',latex,image,readOnly:false});
 }
 if(reset||upserts.length){
  const rows=reset?favorites.map((_,id)=>previous?.[id]):previous.slice();
  for(const row of upserts)rows[row.id]=row;
  workbenchLastFields.set('favorites',rows);
  if(!reset&&window.equationLabWorkbenchVersion>=2){
   delta.favoritesDelta={baseRevision:revision,revision:++revision,count:rows.length,upserts};
  }else{
   revision=0;
   delta.favorites=rows;
  }
 }
 const missing=favorites.some(item=>!workbenchFavoriteImages.has(item.latex??item)&&!sourceImages?.has(item.latex??item));
 workbenchFavoriteCache={list:favorites,objects:source?.objects,imageCount:workbenchFavoriteImages.size,missing,revision};
 workbenchDirty.favorites=false;
}
window.resumeFavoriteThumbnails=()=>{
 if(favoriteThumbnailsPaused())return;
 if(workbenchDirty.favorites){requestWorkbenchSync();return;}
 if(workbenchFavoriteCache.missing)refreshFavoriteThumbnails(favoriteSourceImages());
};
function favoriteSourceImages(){
 if(!favorites.length||!source?.objects)return null;
 if(!source.favoriteThumbnailLookup){
  source.favoriteThumbnailLookup=new Map();
  for(const {latex,image,error} of source.objects)if(!error&&latex&&image&&!source.favoriteThumbnailLookup.has(latex))source.favoriteThumbnailLookup.set(latex,image);
 }
 return source.favoriteThumbnailLookup;
}
async function refreshFavoriteThumbnails(sourceImages){
 if(workbenchFavoriteRenderRunning)return;
 const images=workbenchFavoriteImages;
 const currentFavorites=favorites,missing=currentFavorites.map(item=>item.latex??item).filter(latex=>!workbenchFavoriteImages.has(latex)&&!sourceImages?.has(latex));
 if(!missing.length)return;
 workbenchFavoriteRenderRunning=true;
 try{
  for(const latex of missing){
   if(favoriteThumbnailsPaused())break;
   await new Promise(resolve=>setTimeout(resolve,24));
   if(favoriteThumbnailsPaused())break;
   if(favorites!==currentFavorites||images!==workbenchFavoriteImages)break;
   // One preview process at a time; unsupported favorites get a stable fallback.
   let image='';
   try{const result=await native('preview',{latex,favoriteThumbnail:true});if(result?.png)image='data:image/png;base64,'+result.png;}
   catch{}
   if(favorites!==currentFavorites||images!==workbenchFavoriteImages)break;
   workbenchFavoriteImages.set(latex,image);
   window.markWorkbenchDirty?.('favorites');
   if(favoriteThumbnailsPaused())break;
   requestWorkbenchSync();
  }
 }finally{workbenchFavoriteRenderRunning=false;if((favorites!==currentFavorites||images!==workbenchFavoriteImages)&&!favoriteThumbnailsPaused())requestWorkbenchSync();}
}
function favoriteThumbnailsPaused(){
 return validationPending||!!validationRunning||(typeof window!=='undefined'&&
  (window.workbenchTypingActive===true||window.isEditorTypingActive?.()));
}
function workbenchField(id){
 if(id.startsWith('layout-'))return $(id);
 const match=/^(font|sizes|extraSizes|spaces)-(\d+)$/.exec(id);if(!match)return null;
 const [_,kind,index]=match;
 return document.querySelector(kind==='font'?`.preference-font[data-id="${index}"]`:`.preference-dimension[data-kind="${kind}"][data-id="${index}"]`);
}
function refreshFontPreviews(){
 // Keep the current selection, unsaved patches and undo stack. A font
 // change invalidates rendered images, not the underlying Office snapshot.
 window.cancelWordBackgroundThumbnail?.();
 window.wordThumbnailJob=null;
 workbenchFavoriteImages=new Map();
 const workspace=window.wordDocumentWorkspace;
 for(const doc of new Set([source,workspace?.visibleSource(null),workspace?.visibleSource(source)])){
  if(!doc||doc.pptCatalog)continue;
  delete doc.favoriteThumbnailLookup;
  for(const row of doc.objects??[]){
   if(!row.error&&row.nativeSha256&&!row.savedAfterCapture)row.image=null;
  }
 }
 window.pptWorkspace?.clearThumbnails();
 window.sidebarPublisher?.reset();
 window.markWorkbenchDirty(['sidebar','favorites','typography']);
 requestWorkbenchSync();
 clearTimeout(timer);
 revision++;
 void validateEditor().finally(()=>{
  window.updateWordThumbnails?.();
  window.pptWorkspace?.resumeThumbnails();
 });
}
window.workbenchAction=async(action,payload={})=>{
 if(action==='userFontsStatus')return native(action);
 if(['userFontsImport','userFontsSetEnabled','userFontsClear'].includes(action)){
  if(wordNavigating||busy)return false;
  const result=await native(action,payload);
  if(result)refreshFontPreviews();
  return result;
 }
 if(action.startsWith('userPresets'))return window.desktopUserPresetAction(action,payload);
 const passive=['language','category','zoom'].includes(action),editing=window.documentPreflightEditing&&(['template','insertCatalog','matrixInsert','editorCommand','operatorLimits','editorStructure','insertLetter'].includes(action)||action==='click'&&['undo','redo','keyboard'].includes(payload.id));
 if((wordNavigating||busy&&!editing)&&!passive)return false;
 if(action==='toggleFavorite'||action==='click'&&payload.id==='add-favorite')return toggleFavorite(payload);
 if(action==='renameFavorite')return renameFavorite(payload.latex,payload.title);
 if(action==='removeFavorite')return removeFavorite(payload.latex);
 if(action==='click'){
  const el=$(payload.id);if(!el)throw Error('此命令尚不可用');if(el.disabled)return false;el.click();
 }else if(action==='category'){
  if(!groups[payload.name])throw Error('未知的模板分类');palette(payload.name);
 }else if(action==='template'){
  if(mf.readOnly)return false;
  const split=payload.id.lastIndexOf(':'),category=payload.id.slice(0,split),index=Number(payload.id.slice(split+1)),item=groups[category]?.[index];
  if(!item)throw Error('未知的公式模板');mf.focus();mf.insert(item[1],{selectionMode:'placeholder'});changed();
 }else if(action==='preferencesImport'){
  await perform(()=>window.desktopImportPreferences());
 }else if(action==='preferencesExport'){
  await perform(()=>window.desktopExportPreferences());
 }else if(action==='exportGraphic'||action==='exportGraphicPreview'){
  const graphicPayload=()=>({
   ...payload,compactInline:payload.compactInline===true,latex:mf.value,typography:window.desktopTypographyPatch?.(),...rulerPatch(),
   source:source&&selected?{path:source.path,sourceSha256:source.fileCopyGeneration?source.sourceSha256:undefined,
    index:selected.index,mode:sourceEditMode(),replacements:Object.fromEntries([...$('character-editor').querySelectorAll('input')].map(e=>[e.dataset.offset,e.value]))}:undefined
  });
  if(action==='exportGraphicPreview'){
   await native(action,graphicPayload());
   return true;
  }
  return perform(async()=>{
   await ensureValid();
   const result=await native(action,graphicPayload());
   if(!result){message('');return false;}
   message('已导出：'+result.path);
  });
 }else if(action==='insertCatalog'){
  if(mf.readOnly)return false;if(typeof payload.latex!=='string'||payload.latex.length>20000)throw Error('无效的模板');mf.insert(payload.latex,{selectionMode:'placeholder'});changed();
 }else if(action==='matrixInsert'){
  if(mf.readOnly)return false;const {rows,columns,environment,alignment,divider}=payload;
  if(!Number.isInteger(rows)||!Number.isInteger(columns)||rows<1||columns<1||rows>31||columns>31||!['matrix','pmatrix','bmatrix','Bmatrix','vmatrix','Vmatrix'].includes(environment)||!['l','c','r'].includes(alignment))throw Error('矩阵尺寸须为1至31，且使用有效的括号和对齐方式');
  const cells=Array.from({length:rows},()=>Array(columns).fill('#?').join('&')).join('\\\\');
  let latex;if(alignment==='c'&&!divider)latex='\\begin{'+environment+'}'+cells+'\\end{'+environment+'}';else{const spec=Array(columns).fill(alignment);if(divider&&columns>1)spec[columns-1]='|'+spec[columns-1];latex='\\begin{array}{'+spec.join('')+'}'+cells+'\\end{array}';const fences={pmatrix:['(',')'],bmatrix:['[',']'],Bmatrix:['\\{','\\}'],vmatrix:['|','|'],Vmatrix:['\\|','\\|']};if(fences[environment])latex='\\left'+fences[environment][0]+latex+'\\right'+fences[environment][1];}
  if(payload.equalColumns||payload.equalRows)latex='\\mtmatrix{'+(['l','c','r'].indexOf(alignment)+(payload.equalColumns?128:0))+'}{'+(1+(payload.equalRows?128:0))+'}{1}{'+latex+'}';
  mf.focus();mf.insert(latex,{selectionMode:'placeholder'});changed();
 }else if(action==='ruler'){
  if(selected?.charactersOnly===true||mf.readOnly||window.editorIsComposing?.())return false;if(!Array.isArray(payload.tabs)||payload.tabs.length>100||payload.tabs.some(t=>!Number.isInteger(t.position)||t.position<0||t.position>32767||!Number.isInteger(t.type)||t.type<0||t.type>4)||new Set(payload.tabs.map(t=>t.position)).size!==payload.tabs.length)throw Error('无效的制表位');editingRuler=payload.tabs.map(({position,type})=>({position,type})).sort((a,b)=>a.position-b.position);changed();
 }else if(action==='restoreRuler'){
  if(selected?.charactersOnly===true||mf.readOnly||window.editorIsComposing?.())return false;
  editingRuler=selected?.ruler??undefined;changed();
 }else if(action==='editorCommand'){
  if(payload.command==='undo'||payload.command==='redo')return webTextFocused()?document.execCommand(payload.command):editorUndo(payload.command==='redo');
  const allowed=['cutToClipboard','copyToClipboard','pasteFromClipboard','selectAll','addRowBefore','addRowAfter','addColumnBefore','addColumnAfter','removeRow','removeColumn','insertTab'];if(!allowed.includes(payload.command))throw Error('未知的编辑命令');if(mf.readOnly&&payload.command!=='copyToClipboard'&&payload.command!=='selectAll')return false;mf.focus();if(payload.command==='insertTab')mf.insert('\\eltab ',{selectionMode:'after'});else{const matrix=matrixContext();if(['addRowBefore','addRowAfter','addColumnBefore','addColumnAfter','removeRow','removeColumn'].includes(payload.command)){if(!matrix)throw Error('请先把光标放在矩阵单元格内');if(payload.command.startsWith('addRow')&&matrix.rows>=31||payload.command.startsWith('addColumn')&&matrix.columns>=31)throw Error('原版矩阵每维最多31');if(payload.command==='removeRow'&&matrix.rows<=1||payload.command==='removeColumn'&&matrix.columns<=1)throw Error('矩阵至少保留一行一列');}mf.executeCommand(payload.command);}if(!['copyToClipboard','selectAll'].includes(payload.command))changed();
 }else if(action==='sceneSizePreset'){
  return window.applySceneSizePreset(payload.steps);
 }else if(action==='classicShortcut'){
  return window.canvasShortcuts.run(payload.command);
 }else if(action==='applySelectionStyle'){
  return applySelectionStyle(payload.style);
 }else if(action==='applySelectionSlot'){
  return editSelection(window.applyEquationSelectionSlot,payload.slot);
 }else if(action==='applySelectionFont'){
  return editSelection(window.applyEquationSelectionFont,payload.family,payload.bits);
 }else if(action==='applySelectionColor'){
  return applySelectionColor(payload.color);
 }else if(action==='wrapSelection'){
  return editSelection(window.wrapEquationSelection,payload.command);
 }else if(action==='operatorLimits'){
  if(mf.readOnly)return false;if(!window.setEquationOperatorLimits(mf,payload.placement))return false;changed();
 }else if(action==='editorStructure'){
  if(!['exit','select'].includes(payload.command))throw Error('未知的结构命令');if(mf.readOnly&&payload.command==='exit')return false;window.navigateEquationStructure(mf,payload.command);
 }else if(action==='insertLetter'){
  if(mf.readOnly)return false;
  if(typeof payload.latex!=='string'||payload.latex.length>64)throw Error('无效的字母');
  if(payload.focus!==false)mf.focus();mf.insert(payload.latex,{selectionMode:'after'});changed();
 }else if(['field','unit','fontStyle'].includes(action)){
  if(selected?.error)return false;
  const row=workbenchField(payload.id);if(!row)throw Error('此原生设置尚未载入');
  const el=payload.id.startsWith('layout-')?row:row.querySelector(action==='field'?'input':'select');
  if(!el||el.disabled)return false;
  // A single-line input strips CR/LF. Reject invalid family names before
  // WebKit can turn them into a different, valid name.
  if(payload.id.startsWith('font-')&&action==='field'&&(typeof payload.value!=='string'||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(payload.value)||new TextEncoder().encode(payload.value).length>128)){
   workbenchLastFields.delete('fonts');
   message(window.workbenchEnglish?'Use a font name of at most 128 UTF-8 bytes without control characters.':'字体名不能包含控制字符，且不能超过 128 个 UTF-8 字节。',true);
   return false;
  }
  el.value=String(payload.value);
  window.markWorkbenchDirty?.(payload.id.startsWith('layout-')?'layout':'typography');
  el.dispatchEvent(new Event(el.tagName==='SELECT'||action==='fontStyle'?'change':'input',{bubbles:true}));
  if(payload.id.startsWith('font-')&&action==='field')el.dispatchEvent(new Event('change',{bubbles:true}));
 }else if(action==='arrangeAll'){
  $('arrange-all').checked=!!payload.value;
 }else if(action==='compactInlineBox'||action==='setCompactInlineBox'){
  window.setCompactInlineBox(!!payload.value);
 }else if(action==='language'){
  window.setWorkbenchLanguage?.(payload.value);window.editorStructure?.refresh();
 }else if(action==='zoom'){
  const value=Number(payload.value);if(value!==0&&!canvasZoomLevels.includes(value))throw Error('未知缩放比例');
  workbenchZoom=value;editorViewport.refresh();
 }else throw Error('未知工作台命令');
 requestWorkbenchSync();return true;
};
document.body.classList.add('workbench-canvas');
$('word-preview').append($('desktop-font-preview'));
document.querySelector('.editor-card').prepend($('source-panel'));
$('latex-details').querySelector('.preview-panel-header').append($('copy-latex'));
$('copy-latex').setAttribute('aria-label','复制 LaTeX');
function syncPreviewBackdrop(nextMode,persist=false){
 const paper=$('desktop-font-preview'),toggle=$('preview-backdrop-toggle');
 if(!paper||!toggle)return;
 if(nextMode==='dark'||nextMode==='light'||nextMode==='auto'){
  syncPreviewBackdrop.mode=nextMode;
  if(persist){try{localStorage.setItem('equationlab.preview-backdrop',nextMode);}catch{}}
 }
 const mode=syncPreviewBackdrop.mode==='dark'||syncPreviewBackdrop.mode==='light'||syncPreviewBackdrop.mode==='auto'?syncPreviewBackdrop.mode:'auto';
 paper.dataset.backdropMode=mode;
 const appearance=document.documentElement?.dataset?.appearance;
 if(mode==='dark'||mode==='light'){
  paper.dataset.backdrop=mode;
  paper.style.setProperty('--word-preview-paper',mode==='dark'?'#1b1e24':'#ffffff');
 }else if(appearance==='dark'){
  paper.dataset.backdrop='dark';
  paper.style.setProperty('--word-preview-paper','#1b1e24');
 }else if(appearance==='light'){
  paper.dataset.backdrop='light';
  paper.style.setProperty('--word-preview-paper','#ffffff');
 }else{
  delete paper.dataset.backdrop;
  paper.style.setProperty('--word-preview-paper','#fff');
 }
 const dark=paper.dataset.backdrop==='dark';
 toggle.setAttribute('aria-pressed',dark?'true':'false');
 toggle.dataset.backdropMode=mode;
 const english=!!window.workbenchEnglish;
 const label=toggle.querySelector('.preview-backdrop-label');
 if(label)label.textContent=mode==='auto'?(english?'Auto':'自动'):dark?(english?'Dark':'深底'):(english?'Light':'浅底');
 const tip=english
  ?'Toggle preview backdrop (preview only; dark ink auto-adapts on dark backdrop; exported equation keeps original colors and transparent background)'
  :'切换预览底色（仅用于预览对照，深底自动适配深色字显示；导出与写回仍保持公式原色和透明背景）';
 toggle.title=tip;
 toggle.setAttribute('aria-label',tip);
}
function nextPreviewBackdropMode(currentMode,effectiveDark){
 const mode=currentMode==='dark'||currentMode==='light'||currentMode==='auto'?currentMode:'auto';
 const darkAppearance=document.documentElement?.dataset?.appearance==='dark';
 if(mode==='auto')return effectiveDark?'light':'dark';
 if(darkAppearance)return mode==='light'?'dark':'auto';
 return mode==='dark'?'light':'auto';
}
window.syncPreviewBackdropControl=()=>syncPreviewBackdrop();
window.setPreviewBackdropMode=(mode,persist=false)=>syncPreviewBackdrop(mode,persist);
try{
 const savedBackdrop=localStorage.getItem('equationlab.preview-backdrop');
 if(savedBackdrop==='dark'||savedBackdrop==='light'||savedBackdrop==='auto')syncPreviewBackdrop(savedBackdrop);
 else syncPreviewBackdrop('auto');
}catch{syncPreviewBackdrop('auto');}
if(typeof MutationObserver==='function'&&document.documentElement&&typeof document.documentElement.nodeType==='number'){
 new MutationObserver(()=>{if((syncPreviewBackdrop.mode??'auto')==='auto')syncPreviewBackdrop();}).observe(document.documentElement,{attributes:true,attributeFilter:['data-appearance']});
}
$('preview-backdrop-toggle')?.addEventListener('click',event=>{
 event.stopPropagation();
 const paper=$('desktop-font-preview');
 syncPreviewBackdrop(nextPreviewBackdropMode(syncPreviewBackdrop.mode??'auto',paper?.dataset.backdrop==='dark'),true);
});
$('word-preview-zoom').addEventListener('click',event=>event.stopPropagation());
$('word-preview-zoom').addEventListener('change',event=>document.documentElement.style.setProperty('--word-preview-scale',event.target.value));
const workbenchDockModes=['split','preview','latex','focus'];
const workbenchDockLabels={split:['双栏','Split'],preview:['仅预览','Preview'],latex:['仅源码','LaTeX'],focus:['专注画布','Focus']};
function applyWorkbenchDockMode(nextMode,persist=false){
 const previousMode=applyWorkbenchDockMode.mode;
 if(workbenchDockModes.includes(nextMode)){
  applyWorkbenchDockMode.mode=nextMode;
  if(persist){try{localStorage.setItem('equationlab.dock-mode',nextMode);}catch{}}
 }
 const mode=workbenchDockModes.includes(applyWorkbenchDockMode.mode)?applyWorkbenchDockMode.mode:'split';
 if(typeof document!=='undefined'&&document.body?.dataset)document.body.dataset.dockMode=mode;
 const group=$('workbench-dock-mode');
 const english=!!window.workbenchEnglish;
 if(group){
  group.setAttribute('aria-label',english?'Bottom panels':'底栏视图');
  for(const button of group.querySelectorAll('[data-dock-mode]')){
   const value=button.dataset.dockMode;
   const active=value===mode;
   button.classList.toggle('selected',active);
   button.setAttribute('aria-pressed',active?'true':'false');
   if(workbenchDockLabels[value])button.textContent=workbenchDockLabels[value][english?1:0];
  }
 }
 if(nextMode&&previousMode!==undefined&&mode!==previousMode){
  editorViewport?.refresh?.();
  window.editorStructure?.refresh?.();
 }
 return mode;
}
window.syncWorkbenchDockMode=()=>applyWorkbenchDockMode();
window.setWorkbenchDockMode=(mode,persist=false)=>applyWorkbenchDockMode(mode,persist);
try{
 const savedDock=localStorage.getItem('equationlab.dock-mode');
 applyWorkbenchDockMode(workbenchDockModes.includes(savedDock)?savedDock:'split');
}catch{applyWorkbenchDockMode('split');}
$('workbench-dock-mode')?.addEventListener('click',event=>{
 const button=event.target?.closest?.('[data-dock-mode]');
 if(!button)return;
 event.stopPropagation();
 applyWorkbenchDockMode(button.dataset.dockMode,true);
});
function normalizePastedLatex(raw){
 if(typeof raw!=='string')return {text:'',stripped:false};
 const normalized=raw.replace(/\r\n?/g,'\n');
 const trimmed=normalized.trim();
 if(!trimmed)return {text:normalized,stripped:false};
 if(trimmed.length>4&&trimmed.startsWith('$$')&&trimmed.endsWith('$$')){
  const inner=trimmed.slice(2,-2);
  if(!inner.includes('$$')){
   const clean=inner.trim();
   if(clean)return {text:clean,stripped:true,delimiter:'$$'};
  }
 }
 if(trimmed.length>4&&trimmed.startsWith('\\[')&&trimmed.endsWith('\\]')){
  const inner=trimmed.slice(2,-2);
  if(!inner.includes('\\[')&&!inner.includes('\\]')){
   const clean=inner.trim();
   if(clean)return {text:clean,stripped:true,delimiter:'\\[\\]'};
  }
 }
 if(trimmed.length>4&&trimmed.startsWith('\\(')&&trimmed.endsWith('\\)')){
  const inner=trimmed.slice(2,-2);
  if(!inner.includes('\\(')&&!inner.includes('\\)')){
   const clean=inner.trim();
   if(clean)return {text:clean,stripped:true,delimiter:'\\(\\)'};
  }
 }
 if(trimmed.length>2&&trimmed.startsWith('$')&&!trimmed.startsWith('$$')&&trimmed.endsWith('$')&&!trimmed.includes('\n')){
  let trailingSlashes=0;
  for(let i=trimmed.length-2;i>=0&&trimmed[i]==='\\';i--)trailingSlashes++;
  if(trailingSlashes%2===0){
   const inner=trimmed.slice(1,-1);
   const unescaped=inner.replace(/\\\\/g,'');
   if(!/(?:^|[^\\])\$/.test(unescaped)){
    const clean=inner.trim();
    if(clean)return {text:clean,stripped:true,delimiter:'$'};
   }
  }
 }
 const eqMatch=/^\\begin\{(equation\*?)\}([\s\S]*)\\end\{\1\}$/.exec(trimmed);
 if(eqMatch){
  const inner=eqMatch[2];
  if(!/\\(?:begin|end)\{equation\*?\}/.test(inner)){
   const clean=inner.trim();
   if(clean)return {text:clean,stripped:true,delimiter:eqMatch[1]};
  }
 }
 return {text:normalized,stripped:false};
}
function handleMathfieldPaste(event){
 if(mf.readOnly||window.editorIsComposing?.())return false;
 const clipboard=event.clipboardData;
 if(!clipboard)return false;
 const types=clipboard.types?[...clipboard.types]:[];
 if(types.includes('application/json+mathlive'))return false;
 const raw=clipboard.getData('application/x-latex')||clipboard.getData('text/plain')||'';
 const result=normalizePastedLatex(raw);
 if(!result.stripped)return false;
 event.preventDefault();
 event.stopImmediatePropagation?.();
 mf.insert(result.text,{format:'latex',selectionMode:'after'});
 changed('immediate');
 message(window.workbenchEnglish?'Trimmed outer LaTeX delimiters on paste':'已自动去除首尾 LaTeX 定界符');
 return true;
}
window.normalizePastedLatex=normalizePastedLatex;
window.handleMathfieldPaste=handleMathfieldPaste;
mf.addEventListener('paste',handleMathfieldPaste,{capture:true});
$('mode-characters').textContent='保留结构 · 替换字符';
$('mode-rebuild').textContent='编辑公式结构';
for(const id of ['desktop-fonts','desktop-sizes','desktop-extra-sizes','desktop-spaces']){
 const el=$(id);
 el?.addEventListener?.('input',()=>window.markWorkbenchDirty?.('typography'));
 el?.addEventListener?.('change',()=>window.markWorkbenchDirty?.('typography'));
}
for(const id of ['layout-mode','layout-format','layout-chapter','layout-section']){
 const el=$(id);
 el?.addEventListener?.('input',()=>window.markWorkbenchDirty?.('layout'));
 el?.addEventListener?.('change',()=>window.markWorkbenchDirty?.('layout'));
}
requestWorkbenchSync();
window.mathVirtualKeyboard?.addEventListener('virtual-keyboard-toggle',requestWorkbenchSync);

// Both entry points share the native menu; no web-menu animation or label rendering.
mf.menuItems=[];mf.addEventListener('contextmenu',event=>{event.preventDefault();event.stopImmediatePropagation();postNativeMessage({action:'editorMenu',payload:{matrix:matrixContext(),x:event.clientX,y:event.clientY}});},{capture:true});
for(const target of [mf,$('latex')])target.addEventListener('keydown',handleEditorHistoryKey,true);
window.canvasShortcuts=window.installClassicShortcuts(mf,{
 groups,editSelection,applySelectionStyle,changed,refresh:requestWorkbenchSync,
 canEdit:()=>!busy&&!wordNavigating&&!wordOutcomeUnknown&&!selected?.error&&mode!=='characters'&&!mf.closest('.editor-card')?.inert,
 openMatrix:()=>native('showMatrixBuilder').catch(error=>message(error.message,true)),
 zoom:command=>{
  const current=workbenchZoom||editorViewport.effectiveZoom;
  const value=command==='zoomReset'?100:command==='zoomIn'?(canvasZoomLevels.find(n=>n>current)??300):(canvasZoomLevels.findLast(n=>n<current)??50);
  void window.workbenchAction('zoom',{value});
 }
});
mf.addEventListener('copy',event=>window.copyEquationSelection(mf,event),true);
window.installEquationMatrixGuard(mf);
$('latex').addEventListener('blur',()=>syncLatexSource(mf.value,true));
let textFocusReported=false;
function reportTextFocus(){
 const focused=webTextFocused();
 if(focused===textFocusReported)return;
 textFocusReported=focused;
 void native('webTextFocus',{focused}).catch(()=>{textFocusReported=!focused;});
}
document.addEventListener('focusin',reportTextFocus);
document.addEventListener('focusout',()=>queueMicrotask(reportTextFocus));
window.resetEditorHistory();

mf.addEventListener('selection-change',requestWorkbenchSync);
window.editorStructure=window.installEquationStructureControls(mf,{onChange:changed,onSelection:requestWorkbenchSync,applySelectionStyle});
for(const target of [mf,$('latex')])target.addEventListener('focus',()=>{
 window.editorStructure?.refresh();
 requestWorkbenchSync();
});
window.mountFormulaOcr?.(native,()=>{
 const target=selected,ticket=wordTicket,value=mf.value,generation=window.wordSessionGeneration;
 return latex=>{
  if(busy||wordNavigating||wordOutcomeUnknown||mf.readOnly||$('latex').readOnly||window.editorIsComposing?.()||
   mf.closest('.editor-card')?.inert||target!==selected||ticket!==wordTicket||value!==mf.value||generation!==window.wordSessionGeneration)return false;
  $('latex').value=latex;commitEditorInput($('latex'),'immediate');return true;
 };
});
