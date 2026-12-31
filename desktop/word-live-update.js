// One editor window owns one undo stack. An acknowledged image can refresh
// a row, but it can never serve as a Word session or authorize the next save.
(()=>{
 const workspace=window.wordDocumentWorkspace;
 const history=[];
 const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
 const text=(zh,en)=>window.workbenchEnglish?en:zh;
 const conflict=()=>Error(text('Word 中的文档、公式位置或内容已变化。已停止更新并保留草稿，请重新打开目标公式。',
  'The Word document, equation position or content changed. Updates stopped. Your draft was kept. Reopen the target equation.'));
 let enabled=false,syncState='idle',flight=null,pendingSync=false,automatic=false,paused=false;
 let debounce=null,due=0,previewHash=null,resumeAfterIME=false,consumedSource=null;
 const generation=()=>window.wordSessionGeneration??0;
 function stopTimer(){clearTimeout(debounce);debounce=null;}
 function reset(){
  stopTimer();consumedSource=null;resumeAfterIME=false;history.length=0;pendingSync=false;due=0;paused=false;previewHash=null;syncState='idle';
 }
 function opened(document){
  const last=history.at(-1);
  if(!last||document.host==='powerpoint'||document.insertion||last.documentIdentity!==document.documentIdentity)reset();
  else{stopTimer();consumedSource=null;resumeAfterIME=false;pendingSync=false;due=0;paused=false;previewHash=null;syncState='idle';}
 }
 function eligible(){
  return !!((wordTicket||source?.liveContent)&&selected&&mode==='rebuild'&&!selected.error&&!selected.charactersOnly&&
   !source.insertion&&source.host!=='powerpoint'&&source.fileCopyGeneration==null&&source.hasDocumentContext&&
   source.acknowledgement===true&&source.documentIdentity&&source.documentSnapshot!=null&&digest(selected.nativeSha256));
 }
 function contentOnly(){
  if(!eligible()||selected.editorNumberingRequested||source.numberingRefreshNeeded||source.documentLoadFailed||
     wordSourceUnavailable()||wordOutcomeUnknown||wordNavigating||window.wordNumberingSaveWaiting)return false;
  if($('layout-format').value!==selected.editorNumberFormatBaseline)return false;
  for(const key of ['chapter','section'])if($('layout-'+key).value!==selected.editorCounterBaseline?.[key])return false;
  try{return !changedWordCounterContext();}catch{return false;}
 }
 function currentEntry(){
  const entry=history.at(-1);
  if(!entry||wordOutcomeUnknown||wordNavigating||workspace.wordDocumentUnavailable||source?.insertion||
    source?.host==='powerpoint'||source?.fileCopyGeneration!=null)return null;
  const doc=workspace.visibleSource(source);
  if(!doc||doc.documentIdentity!==entry.documentIdentity||doc.numberingRefreshNeeded||doc.objects.length!==entry.count||
     doc.documentNumberingRevision!==entry.numberingRevision||
     doc.objects[entry.index]?.nativeSha256!==entry.afterNativeSha256)return null;
  return entry;
 }
 function record(document,row,receipt,result,numbering){
  const change=receipt?.change;
  if(document?.host==='powerpoint'||document?.insertion||numbering||change?.numberingChanged){reset();return;}
  if(!row||change&&change.previousNativeSha256===change.nativeSha256)return;
  if(!result?.undoId||!result.beforeNativeBase64||!document.documentIdentity||row.charactersOnly||
     receipt?.state!=='committed'||change?.displayOnly||change?.numberingChanged!==false||
     change.documentIdentity!==document.documentIdentity||change.documentSnapshot!==document.documentSnapshot||
     change.index!==row.index||change.previousNativeSha256!==row.nativeSha256||
     result.beforeNativeSha256!==row.nativeSha256||!digest(change.nativeSha256)||change.nativeSha256!==result.savedNativeSha256){
   history.length=0;return;
  }
  history.push({host:'word',documentIdentity:document.documentIdentity,documentPath:document.path,index:row.index,
   beforeNativeBase64:result.beforeNativeBase64,beforeNativeSha256:row.nativeSha256,afterNativeSha256:change.nativeSha256,
   beforeLatex:row.editorBaseline??row.latex,beforeTypography:row.typography,beforeRuler:row.ruler,
   beforeMode:mode,beforeThumbnail:row.image,undoId:result.undoId,
   count:document.objects.length,numberingRevision:document.documentNumberingRevision});
  if(history.length>20)history.shift();
 }
 function arm(){
  stopTimer();
  if(!enabled||paused||flight||!due||!valid||!contentOnly()||window.editorIsComposing()||!wordSessionChanged()||
    (previewHash&&previewHash===selected.nativeSha256))return;
  debounce=setTimeout(()=>{
   debounce=null;
   if(enabled&&!paused&&!flight&&valid&&validatedFormulaKey===formulaKey()&&contentOnly()&&
      !window.editorIsComposing()&&wordSessionChanged()&&!workspace.pending&&!busy&&!wordCommitRunning)
    void start({auto:true});
  },Math.max(0,due-Date.now()));
 }
 function edited(){
  previewHash=null;
  if(flight){pendingSync=true;if(automatic)due=Date.now()+750;return;}
  if(paused||!eligible())return;
  syncState='idle';
  if(enabled){stopTimer();due=Date.now()+750;}
 }
 function validated(hash){
  previewHash=digest(hash)?hash:null;
  if(resumeAfterIME&&!flight&&!window.editorIsComposing()){
   resumeAfterIME=false;
   if(!paused&&contentOnly()&&wordSessionChanged()&&previewHash!==selected.nativeSha256){
    queueMicrotask(()=>{if(!flight&&!paused&&valid&&contentOnly()&&wordSessionChanged())void start();});
   }
  }else if(enabled&&!flight)arm();
 }
 function checkedOwner(doc,target){
  const row=doc?.objects?.[target.index];
  const prior=workspace.visibleSource(source);
  if(!doc?.acknowledgement||doc.host==='powerpoint'||doc.insertion||!doc.hasDocumentContext||
     doc.objects.length!==prior?.objects?.length||doc.documentNumberingRevision!==prior.documentNumberingRevision||
     doc.documentIdentity!==target.identity||doc.documentSnapshot==null||doc.documentLoading||doc.documentLoadFailed||
     !row||row.error||row.charactersOnly||row.mainDocument===false||row.index!==target.index||
     row.nativeSha256!==target.nativeSha256||doc.numberingRefreshNeeded)throw conflict();
  return row;
 }
 async function reconnect(target){
  if(wordTicket){
   if(source?.documentLoading&&source.documentReady)await source.documentReady;
   checkedOwner(source,target);
   return source;
  }
  const epoch=generation();
  let doc=await workspace.reopenForUpdate(target);
  if(!doc)throw conflict();
  const ticket=doc.wordTicket;
  try{
   if(!digest(ticket)||wordTicket||generation()!==epoch||workspace.wordDocumentUnavailable)throw conflict();
   wordTicket=ticket;
   // Selection-first opens do not authorize a target commit until the
   // service has checked the full main story. Never promote displayOnly.
   const deadline=Date.now()+65000;
   let delay=25;
   while(doc.documentLoading){
    const response=await native('wordSessionDocument',{ticket});
    if(response.state==='available'){
     const full=response.document;
     if(full?.wordTicket!==ticket||full.activeIndex!==target.index||full.documentContext?.count!==doc.documentTotal||full.documentLoading)throw conflict();
     doc=full;break;
    }
    if(response.state==='failed'||Date.now()>=deadline)throw conflict();
    await new Promise(resolve=>setTimeout(resolve,delay));delay=Math.min(200,delay*2);
   }
   if(doc.activeIndex!==target.index||wordTicket!==ticket||generation()!==epoch||workspace.wordDocumentUnavailable)throw conflict();
   checkedOwner(doc,target);
   return doc;
  }catch(error){
   await native('wordSessionCancel',{ticket}).catch(()=>{});
   if(wordTicket===ticket){wordTicket=null;await syncSidebar(true,false,true,ticket);}
   throw error;
  }
 }
 function targetFor(entry){
  const doc=workspace.visibleSource(source);
  if(entry)return {identity:entry.documentIdentity,snapshot:doc.documentSnapshot,index:entry.index,nativeSha256:entry.afterNativeSha256};
  return {identity:source.documentIdentity,snapshot:source.documentSnapshot,index:source.documentPosition??selected.index,nativeSha256:selected.nativeSha256};
 }
 function payloadFor(doc,target,entry){
  const binding={ticket:wordTicket,input:doc.activePath??doc.path,
   target:{index:target.index,documentIdentity:target.identity,expectedNativeSha256:target.nativeSha256}};
  if(entry)return {...binding,undoId:entry.undoId};
  return {...binding,captureUndo:true,mode:sourceEditMode(),latex:mf.value,
   replacements:Object.fromEntries([...$('character-editor').querySelectorAll('input')].map(e=>[e.dataset.offset,e.value])),
   typography:window.desktopTypographyPatch?.(),...rulerPatch()};
 }
 function applyReceipt(doc,target,receipt,result,payload,entry){
  const change=receipt.change,row=checkedOwner(doc,target);
  if(!change||change.displayOnly||change.numberingChanged!==false||change.documentIdentity!==target.identity||
     change.documentSnapshot!==doc.documentSnapshot||change.index!==target.index||change.previousNativeSha256!==target.nativeSha256||
     !digest(change.nativeSha256)||change.nativeSha256!==result?.savedNativeSha256||!result.savedNativeBase64||
     entry&&(change.nativeSha256!==entry.beforeNativeSha256||result.savedNativeBase64!==entry.beforeNativeBase64))throw conflict();
  const previous=workspace.visibleSource(source);
  const latex=entry?.beforeLatex??payload.latex;
  const thumbnail=receipt.thumbnail??result.thumbnail??(entry?.beforeThumbnail?{image:entry.beforeThumbnail,nativeSha256:entry.beforeNativeSha256}:null);
  if(!entry)record(doc,row,receipt,result);
  else history.pop();
  if(previous!==doc)workspace.remember(doc);
  const retained=workspace.rememberAfterSave(doc,target.index,change,latex,undefined,thumbnail);
  if(!retained)throw conflict();
  window.sidebarPublisher?.adoptContentSave?.(doc,retained);
  const updated=retained.objects[target.index];
  const saved=result.savedObject??{};
  Object.assign(updated,{typography:entry?.beforeTypography??saved.typography??row.typography,
   ruler:entry?entry.beforeRuler:payload.ruler??saved.ruler,characters:saved.characters??row.characters,
   editorBaseline:latex,latex,nativeSha256:change.nativeSha256});
  // The old DOCX is private to a consumed Word ticket. Only the checked
  // Native stream is usable for previews until Word delivers a new capture.
  source={...doc,wordTicket:null,liveContent:true,savedNativeBase64:result.savedNativeBase64,objects:retained.objects,activeIndex:target.index};
  const was=selected;
  selected=updated;
  if(entry){
   mode=entry.beforeMode;editingRuler=entry.beforeRuler??undefined;
   loadObjectLayout(selected);
   if(mf.value!==latex)mf.value=latex;
   $('latex').value=mf.value;
   window.desktopTypographyLoad?.(updated.typography);
   (window.syncEquationEditorModel??window.syncEquationMacros)?.(mf);
   selected.editorBaseline=mf.value;renderModes();recordEditorHistory();
   $('word-session-actions').hidden=false;$('source-panel').hidden=false;$('export').hidden=true;
   $('save-edit').hidden=true;$('arrange-source').hidden=true;
   $('title').textContent=text('编辑 Word 中的原生公式','Edit Native Word Equation');
   $('subtitle').textContent=text('已撤销上次更新。','Last update undone.');
   clearTimeout(timer);revision++;validationRequested=false;validationPending=false;
   valid=true;validatedFormulaKey=formulaKey();
   void window.desktopStoredPreview?.(updated.image,()=>selected===updated);
   editorViewport?.refresh();
  }else{
   updated.editorCounterBaseline=was.editorCounterBaseline;
   updated.editorNumberFormatBaseline=was.editorNumberFormatBaseline;
   updated.editorNumberingRequested=was.editorNumberingRequested;
   if(payload.typography&&saved.typography){
    const latest=window.desktopTypographyHistory?.();
    const later=JSON.stringify(window.desktopTypographyPatch?.())!==JSON.stringify(payload.typography);
    window.desktopTypographyLoad(saved.typography);
    if(later)window.restoreTypographyHistory(latest);
   }
   if(pendingSync||window.editorIsComposing()){
    // A preview for a subsequent edit may have been compiled against the
    // previous OLE. Recheck that edit against the acknowledged base.
    clearTimeout(timer);revision++;valid=false;validationPending=true;validatedFormulaKey=null;
   }else if(valid)validatedFormulaKey=formulaKey();
  }
  previewHash=change.nativeSha256;
  window.markWorkbenchDirty?.('sidebar');
  window.draftOutcomeUnknown=false;
 }
 async function submit(doc,target,entry){
  const epoch=generation(),ticket=wordTicket;
  const current=()=>epoch===generation()&&wordTicket===ticket;
  let payload;
  do{
   pendingSync=false;
   if(!entry){
    await ensureValid();
    if(!current()||!contentOnly()||window.editorIsComposing()||automatic&&!enabled)throw conflict();
    if(!wordSessionChanged())return false;
   }
   if(!current()||wordSourceUnavailable())throw conflict();
   const key=editorDraftKey();
   payload=payloadFor(doc,target,entry);
   window.wordSaveInFlight=true;
   const backup=await window.nativeFlushDraft?.({detailed:true,degradeToRebuild:!entry&&payload.mode==='rebuild'});
   if(backup!==true&&backup?.ok!==true)throw Error(text('无法备份当前草稿，未写回 Word。','Draft backup failed. Word was not updated.'));
   if(!current()||wordSourceUnavailable()||window.editorIsComposing()||wordOutcomeUnknown||automatic&&!enabled)throw conflict();
   if(entry&&key!==editorDraftKey())throw conflict();
   if(!entry&&key!==editorDraftKey())pendingSync=true;
   if(!entry&&!contentOnly())throw conflict();
  }while(pendingSync&&!entry);
  let result;
  try{result=await native('wordSessionSave',payload);}
  catch(error){
   if(['not-submitted','rejected'].includes(error.submissionState))throw error;
   // The submit reply may be lost after native-complete. Only this ticket's
   // actual receipt can determine the outcome. Never retry the submission.
  }
  if(!current())throw conflict();
  consumedSource=source;
  wordSaveQueued=true;
  const receipt=await waitForWordSave(!result);
  if(receipt==='unconfirmed')return false;
  if(!current())throw conflict();
  try{applyReceipt(doc,target,receipt,result??receipt.saveResult,payload,entry);}
  finally{
   wordSaveQueued=false;wordTicket=null;
   if(consumedSource!==source)consumedSource=null;
   await syncSidebar(true,false,true,ticket);
  }
  if(!pendingSync&&!window.editorIsComposing()&&!wordSessionChanged()){
   try{await window.clearSavedDrafts?.();}catch{window.draftRecovery?.schedule();}
  }
  return true;
 }
 async function run({undo=false,finish=false,rebind=false}){
  const entry=undo?currentEntry():null;
  if(undo&&(!entry||(wordTicket?wordSessionChanged():window.hasRecoverableDraft?.()))){
   throw Error(entry?text('当前还有未写回的修改。请先保存或取消这些修改，再撤销上次更新。',
    'Save or discard your current edits before undoing the last update.'):conflict().message);
  }
  if(!undo&&!finish&&!rebind&&!contentOnly())throw conflict();
  do{
   if(!undo&&!finish&&!rebind&&!wordSessionChanged())break;
   const target=targetFor(entry);
   const doc=await reconnect(target);
   if(finish||rebind){
    const owner=checkedOwner(doc,target);
    Object.assign(selected,owner,{editorBaseline:selected.editorBaseline,editorNumberingRequested:selected.editorNumberingRequested});
    doc.objects[target.index]=selected;source=doc;
    if(valid)validatedFormulaKey=formulaKey();
    if(rebind){workspace.accepted(doc);return true;}
    return commitWordSession();
   }
   if(!await submit(doc,target,entry))return false;
   if(!undo&&pendingSync&&window.editorIsComposing()&&!automatic)resumeAfterIME=true;
   if(undo||!pendingSync||window.editorIsComposing()||automatic&&(!enabled||due>Date.now()))break;
   if(!contentOnly())throw conflict();
   await ensureValid();
   if(previewHash===selected.nativeSha256)break;
  }while(wordSessionChanged());
  syncState=wordSessionChanged()?'idle':'synced';
  message(undo?text('已撤销上次更新。','Last update undone.'):
   syncState==='synced'?text('已同步到 Word。','Synced to Word.'):text('已写回，仍有修改待同步。','Saved. New edits are pending.'));
  return true;
 }
 function start(options={}){
  if(flight)return flight;
  if(busy||wordCommitRunning||wordOutcomeUnknown||wordNavigating||wordSaveQueued||workspace.pending||
    window.editorIsComposing()||window.wordNumberingSaveWaiting)return Promise.resolve(false);
  if(!options.undo&&!eligible())return Promise.resolve(false);
  const initialTicket=wordTicket;
  stopTimer();due=0;pendingSync=false;automatic=!!options.auto;paused=false;syncState='syncing';
  window.cancelWordBackgroundThumbnail?.();
  flight=Promise.resolve().then(()=>options.undo?perform(()=>run(options)):run(options)).catch(error=>{
   message(error.message,true);return false;
  }).then(async ok=>{
   if(!ok){
    paused=true;syncState='paused';pendingSync=false;
    if(wordTicket&&wordTicket!==initialTicket&&source?.wordTicket!==wordTicket&&!wordOutcomeUnknown){
     const expired=wordTicket;wordTicket=null;
     await native('wordSessionCancel',{ticket:expired}).catch(()=>{});
     await syncSidebar(true,false,true,expired);
    }
   }
   return ok;
  }).finally(()=>{
   window.setWordWriteStage?.(null);window.wordSaveInFlight=false;flight=null;
   if(syncState==='syncing')syncState='idle';
   if(!wordOutcomeUnknown&&pendingSync&&!valid&&!window.editorIsComposing())void validate();
   if(automatic&&enabled&&pendingSync&&valid&&!wordOutcomeUnknown)arm();
   if(selected&&wordSessionChanged())window.draftRecovery?.schedule();
   controls();
  });
  controls();
  return flight;
 }
 window.wordLive={
  reset,opened,edited,validated,record,
  composing(){stopTimer();if(flight)pendingSync=true;},
  get inFlight(){return flight;},
  finish:()=>start({finish:true}),
  rebind:()=>start({rebind:true}),
  get consumedSource(){return consumedSource;},
  state:()=>({canUndoWordUpdate:!!currentEntry()&&!flight,canUpdateWordKeepingEditor:eligible(),
   wordSyncState:syncState,wordLiveUpdating:!!flight})
 };
 window.nativeUpdateWordKeepingEditor=()=>start();
 window.nativeUndoLastWordUpdate=()=>start({undo:true});
 window.nativeSetWordAutoSync=value=>{
  enabled=value===true;
  if(!enabled){stopTimer();due=0;if(!flight)syncState='idle';}
  else if(!paused&&!flight&&eligible()&&wordSessionChanged()){due=Date.now()+750;arm();}
  requestWorkbenchSync();
  return enabled;
 };
})();
