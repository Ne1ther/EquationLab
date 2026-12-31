(function(){
 if(!window.createDraftRecovery)return;
 const id=crypto.randomUUID();
 let recoveryError='',restoring=false;
 function draftChanges({includeClean=false}={}){
  if(window.editorIsComposing?.())return null;
  const outcomeUnknown=wordOutcomeUnknown||wordSaveQueued||!!window.wordSaveInFlight||!!window.draftOutcomeUnknown;
  const boundEditor=!!(wordTicket||selected);
  const standaloneSelection=!wordTicket&&selected&&!selected.error;
  const detached=!wordTicket&&!selected?window.wordDetachedCleanBaseline:null;
  const layout=wordLayout(),knownLayout=['inline','display','numbered-left','numbered-right'].includes(layout.mode)&&[layout.chapter,layout.section].every(n=>Number.isSafeInteger(n)&&n>0&&n<=32767);
  const baseline=standaloneLayoutBaseline();
  const layoutChanged=knownLayout&&Object.keys(baseline).some(key=>layout[key]!==baseline[key]);
  if(boundEditor&&!includeClean&&!wordSessionChanged()&&!(standaloneSelection&&layoutChanged)&&!outcomeUnknown)return null;
  const patch=window.desktopTypographyPatch?.();
  if(detached&&!outcomeUnknown&&(!detached.layout||!layoutChanged)&&mf.value===detached.latex&&
   JSON.stringify(patch??null)===detached.typography&&JSON.stringify(editingRuler??[])===detached.ruler)return null;
  if(!boundEditor&&!mf.value.trim()&&!window.desktopTypographyChanged?.()&&!editingRuler?.length&&!layoutChanged&&!outcomeUnknown)return null;
  return {layout,knownLayout,outcomeUnknown,patch};
 }
 function capture(options){
  const current=draftChanges(options);if(!current)return null;
  const {layout,knownLayout,outcomeUnknown,patch}=current;
  const typography=window.desktopTypographySnapshot?.()??patch;
  if(selected?.editorNumberingRequested&&knownLayout&&!layout.mode.startsWith('numbered-'))layout.mode='numbered-right';
  const base=source?.characterDraft;
  // The staging path belongs to the consumed ticket. Until the next
  // verified capture, back up the complete editable formula independently.
  const consumed=source?.liveContent||source===window.wordLive?.consumedSource;
  const sourceBinding=source&&!consumed&&selected&&!selected.error?{path:base?.path??source.path,index:base?0:selected.index,nativeSha256:selected.nativeSha256}:null;
  return {draft:{latex:mf.value,mode:sourceBinding?mode:'rebuild',...typography?{typography}:{},...editingRuler!==undefined?{ruler:editingRuler}:{},...knownLayout?{layout}:{},replacements:Object.fromEntries([...$('character-editor').querySelectorAll('input')].map(el=>[el.dataset.offset,el.value])),outcomeUnknown},...sourceBinding?{source:sourceBinding}:{}};
 }
 window.hasRecoverableDraft=()=>draftChanges()!==null;
 function publish(){
  const candidate=window.draftRecovery.available;
  window.draftRecoveryState={available:!!candidate.available,updatedAt:candidate.updatedAt??null,outcomeUnknown:!!candidate.outcomeUnknown,restored:!!candidate.restored,error:recoveryError};
  requestWorkbenchSync();
 }
 window.draftRecovery=window.createDraftRecovery({id,native,capture,canCapture:()=>!window.editorIsComposing?.()&&!restoring,
  // Clearing this launch’s record also removes its staged recovery document.
  canClearCleanDraft:()=>!source?.recoveredDraft&&!source?.characterDraft,
  changed:publish,onSaved:()=>{if(recoveryError){recoveryError='';publish();}},onError:()=>{recoveryError='本地草稿备份未完成，请先保存或导出当前公式。';publish();}});
 function validatedDegradedRuler(){
  if(editingRuler===undefined)return {present:false,value:undefined};
  if(!Array.isArray(editingRuler)||editingRuler.length>255)return null;
  const seen=new Set(),cloned=[];
  for(const tab of editingRuler){
   if(!tab||typeof tab!=='object'||!Number.isInteger(tab.position)||tab.position<0||tab.position>32767||!Number.isInteger(tab.type)||tab.type<0||tab.type>4||seen.has(tab.position))return null;
   seen.add(tab.position);
   cloned.push({position:tab.position,type:tab.type});
  }
  return {present:true,value:cloned};
 }
 function captureDegradedRebuild(){
  const current=draftChanges();if(!current)return null;
  const ruler=validatedDegradedRuler();if(!ruler)return null;
  const {layout,knownLayout,outcomeUnknown,patch}=current;
  const typography=window.desktopTypographySnapshot?.()??patch;
  if(selected?.editorNumberingRequested&&knownLayout&&!layout.mode.startsWith('numbered-'))layout.mode='numbered-right';
  return {draft:{latex:mf.value,mode:'rebuild',...typography?{typography}:{},...ruler.present?{ruler:ruler.value}:{},...knownLayout?{layout}:{},replacements:{},outcomeUnknown}};
 }
 // An unchanged snapshot may have been removed by another app launch.
 // Distinguish 'skipped' (clean/no backup needed), 'backed_up', and 'failed'.
 window.lastDraftFlushStatus={ok:true,status:'skipped'};
 async function flushDraftInternal({degradeToRebuild=false}={}){
  if(typeof window.draftRecovery?.flushDetailed!=='function'&&typeof window.draftRecovery?.flush!=='function'){
   window.lastDraftFlushStatus={ok:true,status:'skipped'};
   return window.lastDraftFlushStatus;
  }
  try{
   const result=typeof window.draftRecovery.flushDetailed==='function'
    ?await window.draftRecovery.flushDetailed({force:true})
    :((await window.draftRecovery.flush({force:true}))?{ok:true,status:draftChanges()?'backed_up':'skipped'}:{ok:false,status:'failed'});
   if(result.ok){
    window.lastDraftFlushStatus=result;
    return result;
   }
   recoveryError='本地草稿备份未完成，请先保存或导出当前公式。';publish();
   window.lastDraftFlushStatus={ok:false,status:'failed'};
   return window.lastDraftFlushStatus;
  }catch(error){
   if(degradeToRebuild){
    const fallback=captureDegradedRebuild();
    if(fallback){
     try{
      await native('draftSave',{clientId:id,...fallback});
      if(recoveryError){recoveryError='';publish();}
      window.lastDraftFlushStatus={ok:true,status:'backed_up',degraded:true};
      return window.lastDraftFlushStatus;
     }catch{}
    }
   }
   recoveryError='本地草稿备份未完成，请先保存或导出当前公式。';publish();
   window.lastDraftFlushStatus={ok:false,status:'failed',error:error?.message??'Draft backup failed'};
   return window.lastDraftFlushStatus;
  }
 }
 // At most two extra records per launch, even if the user alternates
 // between the current formula and its recovery copy many times.
 let replacementSlot,spareSlot;
 window.backupBeforeReplacement=async()=>{
  try{
   replacementSlot??=crypto.randomUUID();
   if(await window.draftRecovery.archive(replacementSlot))return true;
  }catch{}
  recoveryError=window.workbenchEnglish?'Draft backup incomplete. The current edit was kept.':'草稿备份未完成，已保留当前编辑。';
  publish();message(recoveryError,true);window.draftRecovery.schedule();return false;
 };
 window.nativeFlushDraft=async options=>{
  const result=await flushDraftInternal(options&&typeof options==='object'?options:{});
  return options?.detailed?result:result.ok;
 };
 window.nativeFlushDraftStatus=options=>window.nativeFlushDraft({...(options&&typeof options==='object'?options:{}),detailed:true});
 window.materializeUnknownDraft=async()=>{if(!await window.nativeFlushDraft())return null;return native('draftRestore',{id,clientId:id});};
 window.clearSavedDrafts=async()=>{
  try{await window.draftRecovery.clear();if(window.draftRecovery.available.restored)await window.draftRecovery.discardRecovery();}
  catch(error){recoveryError='本地草稿清理未完成，下次备份前会重试。';publish();throw error;}
 };
 window.nativeDiscardRecovery=async()=>{
  if(busy||wordCommitRunning)return false;
  const answer=await native('confirmDraftDiscard');if(!answer?.discard)return false;
  await window.draftRecovery.discardRecovery();return true;
 };
 window.nativeRestoreDraft=()=>perform(async()=>{
  if(window.editorIsComposing?.()||window.wordSaveInFlight||wordOutcomeUnknown){message('请先结束当前输入或核对 Word 保存结果，再恢复草稿。',true);return false;}
  if(window.wordDocumentWorkspace?.pending){message(window.workbenchEnglish?'Wait for the current Word document to open before restoring a draft.':'请等待当前 Word 文档打开后，再恢复草稿。',true);return false;}
  const ticket=wordTicket,candidate=window.draftRecovery.available;
  let archiveTo;
  if(draftChanges()){
   const answer=await native('confirmWordSessionSwitch',{newFormula:true,restore:true});if(!answer?.discard)return false;
   if(answer.backupRequired){
    if(candidate!==window.draftRecovery.available)return false;
    archiveTo=candidate.id===replacementSlot?(spareSlot??=crypto.randomUUID()):(replacementSlot??=crypto.randomUUID());
   }
  }
  const restored=await window.draftRecovery.restore(async result=>{
   if(wordTicket!==ticket||window.wordSaveInFlight||wordOutcomeUnknown||window.wordDocumentWorkspace?.pending)return false;
   if(ticket){
    // Resetting the canceled Word editor must keep the staged recovery source.
    window.restoringRecoveryDraft=true;
    try{if(!await window.nativeCancelWordSession()||wordTicket)return false;}
    finally{window.restoringRecoveryDraft=false;}
   }
   return window.applyRecoveredDraft(result);
  },archiveTo);
  if(restored&&archiveTo===spareSlot&&archiveTo)[replacementSlot,spareSlot]=[spareSlot,replacementSlot];
  if(!restored)message(window.workbenchEnglish?'Recovery stopped. The current edit was kept.':'草稿恢复未完成，当前编辑已保留。',true);
  return restored;
 });
 window.applyRecoveredDraft=async result=>{
   restoring=true;window.restoringRecoveryDraft=true;
   try{
    if(resetNewFormula()===false)return false;
    window.draftOutcomeUnknown=!!result.draft.outcomeUnknown;await window.desktopTypographyReady;
    if(result.source){source={...result.source,recoveredDraft:true};selectObject(0);mode=result.draft.mode;renderModes();}
    mf.value=result.draft.latex;if(!selected?.charactersOnly)editingRuler=result.draft.ruler;
    window.desktopTypographyRestorePatch?.(result.draft.typography);
    if(result.draft.layout)for(const [field,key]of [['layout-mode','mode'],['layout-format','numberFormat'],['layout-chapter','chapter'],['layout-section','section']])$(field).value=String(result.draft.layout[key]);
    for(const input of $('character-editor').querySelectorAll('input'))if(Object.hasOwn(result.draft.replacements??{},input.dataset.offset))input.value=result.draft.replacements[input.dataset.offset];
    window.resetEditorHistory?.();changed();await validate();
    window.nativeRefreshEditorSurface?.();recoveryError='';
    message(result.draft.outcomeUnknown?'草稿已恢复为独立编辑。上次 Word 保存结果未确认，请先检查原文档。':'草稿已恢复为独立编辑，可导出或重新选择 Word 插入位置。');return true;
   }finally{restoring=false;window.restoringRecoveryDraft=false;}
 };
 for(const field of ['layout-mode','layout-format','layout-chapter','layout-section'])for(const event of ['input','change'])$(field).addEventListener(event,()=>window.draftRecovery.schedule());
 window.draftRecovery.initialize().catch(()=>{recoveryError='未能读取本地恢复草稿。';publish();});
})();
