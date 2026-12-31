// Shared by both workspaces in this editor window. A native ticket may arrive
// before its owner has been read, while a PowerPoint capture is still in flight.
let officeEditingEpoch=0;

// Document thumbnails outlive an edit ticket. They never authorize a write:
// reopening requires a fresh, Word-owned document capture and OLE session.
window.createWordDocumentWorkspace = api => {
 let cached=null,pending=null,generation=0,selecting=false,statusFlight=null,refreshFlight=null,observedIdentity=undefined,loadedIdentity=undefined,active=null,wordDocumentUnavailable=false,unavailableIdentity=null,unavailableName='',knownRetired=new Set();
 let documents=[],connected=false,insertionSupported=false,metadataFlight=null,emptyDocument=null,preparedInsertionDraft=null,awaitingPublishedIdentity=null;
 let displayedDuringLoad=null,catalogueDuringDetach=null;
 let revealRequest=null;
 let failedDocumentIdentity=null,autoRecovery=null,lastStatusError=null,localNumberingSave=null;
 let savedPresentation=null,numberingReadbackAttempt=null;
 const AUTO_RECOVERY_MAX_ATTEMPTS=3,AUTO_RECOVERY_BACKOFF_MS=[4000,10000,20000];
 const NUMBERING_READBACK_GRACE_MS=15000;
 const changed=()=>api.changed();
 const readStatus=()=>metadataFlight??(metadataFlight=api.native('wordWorkspaceStatus').then(status=>{lastStatusError=null;return status;}).finally(()=>{metadataFlight=null;}));
 function reportStatusError(prefix,error,force=false){
  const text=prefix+error.message;
  if(force||lastStatusError!==text){lastStatusError=text;api.message(text,true);}
 }
 function clearAutoRecovery(){autoRecovery=null;}
 function armAutoRecovery(identity,attempts=0,lastMessage=null){
  const state=api.state();
  if(!identity||wordDocumentUnavailable||knownRetired.has(identity)||state.wordTicket||state.source||state.outcomeUnknown||dirty(state)){autoRecovery=null;return;}
  if(attempts>=AUTO_RECOVERY_MAX_ATTEMPTS){autoRecovery={identity,generation,attempts,nextRetryAt:Infinity,lastMessage};return;}
  const delay=AUTO_RECOVERY_BACKOFF_MS[Math.min(attempts,AUTO_RECOVERY_BACKOFF_MS.length-1)];
  autoRecovery={identity,generation,attempts,nextRetryAt:api.now()+delay,lastMessage};
 }
 function updateCatalog(status){
  const nextConnected=status?.connected===true;
  const seen=new Set();
  const next=nextConnected&&Array.isArray(status.documents)?status.documents.slice(0,128).filter(item=>{
   if(!item||typeof item.identity!=='string'||typeof item.name!=='string'||seen.has(item.identity)||status.retiredIdentities?.includes(item.identity))return false;
   seen.add(item.identity);return true;
  }).map(({identity,name,readOnly,numberFormat,numberingRevision})=>({identity,name,readOnly:readOnly===true,...typeof numberFormat==='string'?{numberFormat}:{},...Number.isSafeInteger(numberingRevision)?{numberingRevision}:{}})):[];
  if(nextConnected)api.numberingMetadata?.(next);
  const cachedMetadata=next.find(item=>item.identity===cached?.documentIdentity);
  const savedMetadata=next.find(item=>item.identity===localNumberingSave?.identity);
  if(Number.isSafeInteger(savedMetadata?.numberingRevision)&&!localNumberingSave.revisions.includes(savedMetadata.numberingRevision))localNumberingSave=null;
  let cachedChanged=false;
  if(Number.isSafeInteger(cachedMetadata?.numberingRevision)){
   const observed=cachedMetadata.numberingRevision;
   if(cached.liveNumberingRevision!==observed){cached.liveNumberingRevision=observed;cachedChanged=true;}
  }
  if(Number.isSafeInteger(cachedMetadata?.numberingRevision)&&Number.isSafeInteger(cached?.documentNumberingRevision)){
   const observed=cachedMetadata.numberingRevision;
   const matches=observed===cached.documentNumberingRevision||observed===cached.formatSaveRevision;
   if(cached.formatSaveRevision!==null&&!matches){
    cached.formatSaveRevision=null;
    cached.confirmedNumberingChange=true;
   }
   const stale=cached.numberingReadbackPending||cached.confirmedNumberingChange||!matches;
   if(stale)cached.confirmedContentSaveIndex=null;
   if(stale!==cached.numberingRefreshNeeded){cached.numberingRefreshNeeded=stale;cachedChanged=true;}
  }
  const nextInsertionSupported=nextConnected&&status.insertionRequestSupport===true;
  if(!cachedChanged&&connected===nextConnected&&insertionSupported===nextInsertionSupported&&JSON.stringify(documents)===JSON.stringify(next))return;
  connected=nextConnected;insertionSupported=nextInsertionSupported;documents=next;changed();
 }
 function markRetiredDocument(document){
  const identity=identityOf(document);
  if(!identity||!knownRetired.has(identity))return;
  const name=String(document.documentName||'Word 文档');
  if(wordDocumentUnavailable&&unavailableIdentity===identity&&unavailableName===name)return;
  wordDocumentUnavailable=true;unavailableIdentity=identity;unavailableName=name;changed();
 }
 async function refreshList({silent=false}={}){
  const before=generation;
  try{
   const status=await readStatus();if(before!==generation)return false;const unconfirmed=awaitingPublication(status);updateCatalog(status);
   if(isAutomatic(pending))void recheckAutoFollow(status);
   const state=api.state();
   if(state.source?.host==='powerpoint'||sourceKind(state)==='fileCopy'||sourceKind(state)==='singleFormula')return connected;
   if(status?.connected===true&&Array.isArray(status.retiredIdentities)){
    knownRetired=new Set(status.retiredIdentities.filter(identity=>typeof identity==='string'&&(!unconfirmed||identity!==awaitingPublishedIdentity)));
    markRetiredDocument(identityOf(state.source)?state.source:cached);
   }
   return connected;
  }
  catch(error){if(silent||api.state().source?.host==='powerpoint')return false;reportStatusError('未能读取 Word 文档列表：',error,false);return false;}
 }
 const validTarget=target=>target&&typeof target.identity==='string'&&target.identity.length>0&&target.snapshot!=null&&Number.isInteger(target.index)&&/^[a-f0-9]{64}$/.test(target.nativeSha256||'');
 const nextNumberingRevision=revision=>revision===2147483646?1:revision+1;
 const snapshotForRow=(document,index)=>document.formatSaveRevision!=null&&document.formatSaveIndex===index?document.formatSaveSnapshot:document.documentSnapshot;
 const cachedNumberingRevision=()=>cached?.formatSaveRevision??cached?.documentNumberingRevision;
 function matchesCachedNumbering(document){
  if(!cached||cached.numberingRefreshNeeded||document.numberingRefreshNeeded||cached.documentIdentity!==document.documentIdentity||
   document.documentTotal!==cached.objects.length||!Number.isSafeInteger(document.documentNumberingRevision)||
   document.documentNumberingRevision!==cachedNumberingRevision())return false;
  const owner=document.objects?.[document.activeIndex],row=cached.objects[document.documentPosition];
  return /^[a-f0-9]{64}$/.test(owner?.nativeSha256??'')&&owner.nativeSha256===row?.nativeSha256;
 }
 function restoreSavedNumberingLayout(document){
  const index=document.documentPosition;
  if(!document.documentLoading||document.insertion||!document.wordNumberingSupported||!cached||
   document.documentIdentity!==cached.documentIdentity||cached.formatSaveIndex!==index||
   cached.formatSaveRevision==null||cached.formatSaveRevision!==document.documentNumberingRevision||
   document.documentTotal!==cached.objects.length)return;
  const object=document.objects?.[document.activeIndex],previous=cached.objects[index];
  if(!previous?.layout||!/^[a-f0-9]{64}$/.test(object?.nativeSha256??'')||object.nativeSha256!==previous.nativeSha256)return;
  // An exact owner match also covers reopening directly from Word or Dock.
  document.savedNumberingLayout={...previous.layout};
  document.savedNumberingSnapshot=cached.formatSaveSnapshot;
  document.savedNumberingLocal=!cached.numberingRefreshNeeded;
  object.layout=document.savedNumberingLayout;
 }
 const NUMBERING_FIELDS=['mode','chapter','section','equation','numberFormat','numberText'];
 function trackLocalNumberingSave(document,index,previous,change,numbering,count){
  if(previous.numberFormat===numbering.format&&previous.numberText===numbering.previewText){localNumberingSave=null;return;}
  localNumberingSave={identity:document.documentIdentity,index,nativeSha256:change.nativeSha256,count,
   revisions:[document.documentNumberingRevision,nextNumberingRevision(document.documentNumberingRevision)],
   before:{...previous},after:{numberFormat:numbering.format,numberText:numbering.previewText},expiresAt:api.now()+NUMBERING_READBACK_GRACE_MS};
 }
 function reconcileNumberingReadback(document){
  const save=localNumberingSave;
  if(!save||document.documentLoading||document.documentLoadFailed)return;
  if(document.numberingReadbackPending)return;
  const row=document.objects?.[save.index],layout=row?.layout;
  if(api.now()>=save.expiresAt||document.insertion||document.documentIdentity!==save.identity||
   document.objects?.length!==save.count||row?.nativeSha256!==save.nativeSha256||
   !save.revisions.includes(document.documentNumberingRevision)||
   Number.isSafeInteger(document.liveNumberingRevision)&&!save.revisions.includes(document.liveNumberingRevision)||
   !layout||!NUMBERING_FIELDS.every(key=>layout[key]===save.before[key])){
   localNumberingSave=null;
   return;
  }
  // Word can report the new revision before its saved file is replaced. Keep
  // the acknowledged row visible while the bounded refresh verifies the file.
  row.layout={...layout,...save.after};
  document.numberingReadbackPending=true;
  document.numberingRefreshNeeded=true;
 }
 const resetUnavailable=()=>{wordDocumentUnavailable=false;unavailableIdentity=null;unavailableName='';};
 const clearUnavailable=()=>{if(!wordDocumentUnavailable&&!unavailableIdentity&&!unavailableName)return false;resetUnavailable();changed();return true;};
 const remember=(document,{contentSaveIndex=null,formatSaveRevision=null,formatSaveIndex=null,
  formatSaveSnapshot=document?.documentSnapshot,hasUnconfirmedSave=false,retainedRows=false}={})=>{
  if(!identityOf(document)||!document.savedCatalogue&&(document.documentLoading||document.documentLoadFailed))return;
  if(knownRetired.has(document.documentIdentity)||wordDocumentUnavailable&&document.documentIdentity===unavailableIdentity)return;
  // Save receipts own a shallow copy of the array with the edited row
  // replaced. Never search an older capture for its invalidated preview.
  const reuseRows=retainedRows||Number.isInteger(contentSaveIndex);
  // Legacy receipts can update the presentation. Reusing a Dock capture
  // still requires an independently comparable numbering revision.
  const confirmedContentSaveIndex=Number.isSafeInteger(document.documentNumberingRevision)?contentSaveIndex:null;
  if(!reuseRows&&cached?.documentIdentity===document.documentIdentity){
   // A fresh capture often has only the owner preview. Reuse images for
   // byte-identical formulas so completing the capture does not blank them.
   const imageHash=object=>object?.nativeSha256??object?.previewNativeSha256;
   let images;
   for(const object of document.objects){
    if(object.image||!object.nativeSha256)continue;
    const previous=cached.objects[object.index];
    if(object.error){
     // A read-only preview may come from a specific Word object. Keep it
     // bound to that occurrence even when another row has the same native data.
     if(previous?.error&&document.documentSnapshot===cached.documentSnapshot&&
        object.nativeSha256===previous.nativeSha256&&previous.image)object.image=previous.image;
    }else if(!previous?.error&&previous?.image&&imageHash(previous)===object.nativeSha256){
     object.image=previous.image;
    }else{
     // Most refreshes preserve ordinal order. Only build a lookup when a
     // formula moved, changed or still lacks its image at that position.
     if(!images){
      images=new Map();
      for(const item of cached.objects)if(item.image&&!item.error&&imageHash(item))images.set(imageHash(item),item.image);
     }
     if(images.has(object.nativeSha256))object.image=images.get(object.nativeSha256);
    }
    if(object.image)delete object.imageDeferred;
   }
  }
  // The saved-file directory has actual hashes and positions but has not
  // loaded all editor metadata. It may borrow images, never replace the cache.
  if(document.savedCatalogue)return;
  cached={documentName:document.documentName,documentIdentity:document.documentIdentity,documentSnapshot:document.documentSnapshot,sourceSha256:document.sourceSha256,documentNumberingRevision:document.documentNumberingRevision,liveNumberingRevision:document.liveNumberingRevision,numberingRefreshNeeded:!!document.numberingRefreshNeeded,numberingReadbackPending:!!document.numberingReadbackPending,confirmedNumberingChange:!!document.confirmedNumberingChange,numberingSaveAwaitingRevision:!!document.numberingSaveAwaitingRevision,confirmedContentSaveIndex,formatSaveRevision,formatSaveIndex,formatSaveSnapshot,hasUnconfirmedSave:!!hasUnconfirmedSave,hasDocumentContext:true,
   objects:reuseRows?document.objects:document.objects.map(object=>({...object}))};
  return cached;
 };
 function rememberAfterCancel(document){
  if(!identityOf(document)||document.insertion||knownRetired.has(document.documentIdentity))return;
  if(document.documentLoading||document.documentLoadFailed){
   if(!matchesCachedNumbering(document))return;
  }else{
   remember(document);
   if(cached?.documentSnapshot!==document.documentSnapshot||cached?.documentIdentity!==document.documentIdentity)return;
  }
  cached.cancelledEdit=true;
 }
 function rememberScopedNumbering(document,change,numbering,thumbnail){
  const index=document.documentPosition,revision=document.documentNumberingRevision,layout=document.savedNumberingLayout;
  const previous=cached.objects[index],owner=document.objects[document.activeIndex],observed=document.liveNumberingRevision;
  if(document.insertion||document.wordNumberingExistingSupported!==true||!layout||!previous||!owner||
   cached.objects.length!==document.documentTotal||cached.formatSaveIndex!==index||cached.formatSaveSnapshot!==document.savedNumberingSnapshot||
   previous.layout?.mode!==layout.mode||previous.layout?.numberFormat!==layout.numberFormat||
   layout.mode!=='numbered-'+numbering?.side||typeof numbering?.format!=='string'||numbering.context||
   !Number.isSafeInteger(revision)||revision<0||revision>2147483646||numbering.existingRevision!==revision||
   Number.isSafeInteger(observed)&&observed!==revision&&observed!==nextNumberingRevision(revision)||
   !change||change.numberingChanged!==true||change.documentIdentity!==document.documentIdentity||
   change.documentSnapshot!==document.documentSnapshot||change.documentSnapshot==null||change.index!==index||
   !/^[a-f0-9]{64}$/.test(owner.nativeSha256??'')||previous.nativeSha256!==owner.nativeSha256||
   change.previousNativeSha256!==owner.nativeSha256||change.nativeSha256!==owner.nativeSha256)return false;
  const objects=cached.objects.slice();
  objects[index]={...previous,image:previous.image||savedThumbnail(change,thumbnail),layout:{...layout,numberFormat:numbering.format,numberText:numbering.previewText??null}};
  // Bind only the confirmed row to the scoped snapshot. Other cached rows
  // retain their full snapshot and still require a fresh capture to edit.
  const stale=!document.savedNumberingLocal||typeof numbering.previewText!=='string'||!numbering.previewText;
  if(!stale&&change.numberingLocal===true)trackLocalNumberingSave(document,index,layout,change,numbering,cached.objects.length);
  remember({...cached,objects,documentNumberingRevision:revision,confirmedNumberingChange:!!stale,numberingSaveAwaitingRevision:!!stale,numberingRefreshNeeded:!!stale},
   {formatSaveRevision:nextNumberingRevision(revision),formatSaveIndex:index,formatSaveSnapshot:change.documentSnapshot,retainedRows:true});
  if(cached&&Number.isInteger(index)&&index>=0&&index<cached.objects.length)cached.retainedSelectedIndex=index;
  return true;
 }
 function savedThumbnail(change,thumbnail){
  return thumbnail?.nativeSha256===change.nativeSha256&&typeof thumbnail?.image==='string'&&thumbnail.image.startsWith('data:image/png;base64,iVBORw0KGgo')?thumbnail.image:null;
 }
 function rememberAfterSave(document,index,change,latex,numbering,thumbnail){
  if(!identityOf(document))return;
  const insertion=!!document.insertion;
  const originalNumberingChanged=change?.numberingChanged===true;
  if(document.documentLoading||document.documentLoadFailed){
   if(cached?.documentIdentity!==document.documentIdentity)return;
   if(rememberScopedNumbering(document,change,numbering,thumbnail)){savedPresentation=document;return;}
   // No current full snapshot can bind this row. Keep the old context visible
   // but prevent its stale row from being sent as a verified target.
   const partial=document,partialIndex=partial.documentPosition;
   const previous=insertion?null:Number.isInteger(partialIndex)?cached.objects[partialIndex]:null;
   const objects=cached.objects.slice();
   const matchesRevision=rev=>Number.isSafeInteger(rev)&&(rev===cached.documentNumberingRevision||cached.formatSaveRevision!==null&&rev===cached.formatSaveRevision);
   const partialOwner=partial.objects?.[partial.activeIndex];
   const ownerMatches=!!(previous&&/^[a-f0-9]{64}$/.test(partialOwner?.nativeSha256??'')&&partialOwner.nativeSha256===previous.nativeSha256);
   const revisionDiverged=Number.isSafeInteger(partial.documentNumberingRevision)&&!matchesRevision(partial.documentNumberingRevision)
    ||Number.isSafeInteger(partial.liveNumberingRevision)&&!matchesRevision(partial.liveNumberingRevision);
   const preserveConfirmedNumbering=!insertion&&!numbering&&!originalNumberingChanged
    &&!cached.numberingRefreshNeeded&&!cached.confirmedNumberingChange
    &&!partial.numberingRefreshNeeded&&!partial.confirmedNumberingChange
    &&partial.documentTotal===cached.objects.length&&ownerMatches
    &&matchesRevision(partial.documentNumberingRevision)&&!revisionDiverged;
   if(previous){
    // This receipt can refresh the preview only. Reopening the edited row
    // needs new Word anchors from a fresh full capture.
    const confirmed=preserveConfirmedNumbering&&index===partial.activeIndex&&previous.index===partialIndex&&
     change?.documentIdentity===partial.documentIdentity&&change.index===partialIndex&&change.numberingChanged===false&&
     change.previousNativeSha256===partialOwner.nativeSha256&&
     (change.documentSnapshot===partial.documentSnapshot||change.selectionSnapshot===partial.documentSnapshot)&&
     validTarget({identity:partial.documentIdentity,snapshot:partial.documentSnapshot,index:partialIndex,nativeSha256:change.nativeSha256});
    const image=confirmed?(change.nativeSha256===previous.nativeSha256&&previous.image||savedThumbnail(change,thumbnail)):null;
    objects[partialIndex]={...previous,nativeSha256:null,latex:confirmed?latex:previous.latex,image,
     previewNativeSha256:image?change.nativeSha256:null};
   }
   const confirmedNumberingChange=!!(cached.confirmedNumberingChange||partial.confirmedNumberingChange||insertion||numbering||originalNumberingChanged||revisionDiverged);
   const numberingRefreshNeeded=!preserveConfirmedNumbering||confirmedNumberingChange;
   const formatSaveRevision=preserveConfirmedNumbering?cached.formatSaveRevision:null;
   const keepFormatBinding=formatSaveRevision!==null&&cached.formatSaveIndex!==partialIndex;
   const formatSaveIndex=keepFormatBinding?cached.formatSaveIndex:null;
   const formatSaveSnapshot=keepFormatBinding?cached.formatSaveSnapshot:cached.documentSnapshot;
   const numberingSaveAwaitingRevision=cached.numberingSaveAwaitingRevision||!insertion&&originalNumberingChanged;
   remember({...cached,objects,confirmedNumberingChange,numberingSaveAwaitingRevision,numberingRefreshNeeded},
    {formatSaveRevision,formatSaveIndex,formatSaveSnapshot,hasUnconfirmedSave:true,retainedRows:true});
   if(cached)cached.retainedSelectedIndex=!insertion&&Number.isInteger(partialIndex)&&partialIndex>=0&&partialIndex<objects.length?partialIndex:null;
   savedPresentation=document;
   return;
  }
  if(insertion)index=undefined;
  const previous=document.objects[index];
  const confirmed=previous&&change?.displayOnly!==true&&change?.documentIdentity===document.documentIdentity&&change.documentSnapshot===document.documentSnapshot&&change.index===index&&change.previousNativeSha256===previous.nativeSha256&&validTarget({identity:change.documentIdentity,snapshot:change.documentSnapshot,index,nativeSha256:change.nativeSha256});
  const objects=document.objects.slice();
  const revision=document.documentNumberingRevision;
  const publishedLocalSave=change?.numberingLocal===true&&Number.isSafeInteger(revision)&&
   numbering?.verifiedStartRevision===revision&&document.liveNumberingRevision===nextNumberingRevision(revision);
  const formatOnly=confirmed&&change.numberingChanged===true&&(!document.numberingRefreshNeeded||publishedLocalSave)
   &&typeof numbering?.format==='string'&&!numbering.context&&previous.layout?.numberText
   &&previous.layout.mode==='numbered-'+numbering.side&&Number.isSafeInteger(revision);
  if(previous&&(!confirmed||previous.nativeSha256!==change.nativeSha256)){
   const image=confirmed?savedThumbnail(change,thumbnail):null;
   objects[index]={...previous,nativeSha256:confirmed?change.nativeSha256:null,latex:confirmed?latex:previous.latex,image};
  }else if(confirmed&&!previous.image){
   const image=savedThumbnail(change,thumbnail);
   if(image)objects[index]={...previous,image};
  }
  if(formatOnly)objects[index]={...objects[index],layout:{
   ...previous.layout,numberFormat:numbering.format,numberText:numbering.previewText??null
  }};
  // Only Word can confirm that no other numbering fields were rebuilt.
  const localNumbering=formatOnly&&change.numberingLocal===true&&typeof numbering.previewText==='string'&&!!numbering.previewText;
  if(localNumbering)trackLocalNumberingSave(document,index,previous.layout,change,numbering,objects.length);
  const confirmedNumberingChange=!!(document.confirmedNumberingChange||insertion||!localNumbering&&(numbering||change?.numberingChanged));
  const numberingRefreshNeeded=!!document.numberingRefreshNeeded&&!localNumbering||confirmedNumberingChange;
  const confirmedContentSave=!!confirmed&&index>=0&&previous.index===index&&/^[a-f0-9]{64}$/.test(previous.nativeSha256||'')
   &&change.numberingChanged===false&&!numberingRefreshNeeded;
  // Word advances this revision once per confirmed numbering transaction.
  // The previous publication can still be in flight when Dock reveals us.
  const formatSaveRevision=formatOnly?nextNumberingRevision(revision):null;
  const numberingSaveAwaitingRevision=!!(document.numberingSaveAwaitingRevision||!insertion&&!localNumbering&&(numbering||originalNumberingChanged));
  const retained=remember({...document,objects,confirmedNumberingChange,numberingSaveAwaitingRevision,numberingRefreshNeeded},
   {contentSaveIndex:confirmedContentSave?index:null,formatSaveRevision,formatSaveIndex:formatOnly?index:null,hasUnconfirmedSave:!confirmed});
  if(cached)cached.retainedSelectedIndex=!insertion&&Number.isInteger(index)&&index>=0&&index<objects.length?index:null;
  savedPresentation=document;
  if(confirmedContentSave)return retained;
 }
 function clearPending(){
  pending?.resumeEdit?.(null);
  pending=null;preparedInsertionDraft=null;clearAutoRecovery();generation++;changed();
 }
 async function cancelPending(){
  cancelReveal();
  const old=pending;clearPending();
  if(old?.requestId)void api.native('wordDocumentCancel',{requestId:old.requestId}).catch(()=>{});
 }
 function failure(request,text,{allowRecovery=true}={}){
  if(pending!==request)return;
  request.resumeEdit?.(null);
  if(request.superseded){clearPending();return;}
  if(request.requestId)void api.native('wordDocumentCancel',{requestId:request.requestId}).catch(()=>{});
  if(!request.insertion&&!request.target&&!request.catalogTarget)failedDocumentIdentity=request.expectedIdentity??active?.identity??null;
  const recover=allowRecovery&&isAutomatic(request)&&request.numberingRevision===null;
  const suppressMessage=!!(recover&&request.lastMessage===text);
  pending=null;
  if(recover&&request.expectedIdentity&&request.generation===generation)armAutoRecovery(request.expectedIdentity,request.recoveryAttempt??0,text);
  else clearAutoRecovery();
  changed();
  if(!suppressMessage)api.message(text,true);
 }
 function canRetrySavedTarget(target){
  const state=api.state(),entry=documents.find(item=>item.identity===target.identity);
  return !state.source&&!state.wordTicket&&!state.busy&&!state.outcomeUnknown&&!state.draftChanged
   &&connected&&!wordDocumentUnavailable&&!knownRetired.has(target.identity)
   &&active?.identity===target.identity&&entry?.readOnly===false
   &&cached?.documentIdentity===target.identity&&cached.documentSnapshot===target.snapshot
   &&!cached.numberingRefreshNeeded&&entry.numberingRevision===cached.documentNumberingRevision
   &&cached.objects[target.index]?.nativeSha256===target.nativeSha256;
 }
 async function fallbackToVerifiedDocument(request,identity){
  const before=api.state();
  if(pending!==request||request.generation!==generation)return 'handled';
  if(!identity||selecting||wordDocumentUnavailable||knownRetired.has(identity)
   ||before.source||before.wordTicket||before.busy||before.outcomeUnknown||dirty(before))return 'stop';
  let fresh;
  try{fresh=await readStatus();}catch{return 'retry';}
  if(pending!==request||request.generation!==generation)return 'handled';
  updateCatalog(fresh);
  if(fresh?.connected===true&&Array.isArray(fresh.retiredIdentities)){
   knownRetired=new Set(fresh.retiredIdentities.filter(item=>typeof item==='string'));
  }
  const current=api.state(),entry=documents.find(item=>item.identity===identity);
  if(!fresh?.connected)return 'retry';
  if(request.superseded||followTargetChanged(fresh,request)||knownRetired.has(identity)
   ||entry?.readOnly!==false||selecting||wordDocumentUnavailable
   ||current.source||current.wordTicket||current.busy||current.outcomeUnknown||dirty(current)){
   clearAutoRecovery();
   return 'stop';
  }
  await requestOpen(null,request.discardApproved,identity,true,identity,null,false,null,{
   autoRefresh:request.autoRefresh,expectedActiveRevision:request.expectedActiveRevision,recoveryAttempt:request.recoveryAttempt??0,lastMessage:request.lastMessage??null
  });
  return 'handled';
 }
 const activeRevisionOf=status=>status?.activeRevision??status?.revision;
 function followTargetChanged(status,{expectedIdentity,expectedActiveRevision}){
  return status?.connected===true&&(status.active?.identity!==expectedIdentity||status.retiredIdentities?.includes(expectedIdentity)||
   expectedActiveRevision!=null&&activeRevisionOf(status)!==expectedActiveRevision);
 }
 const isAutomatic=request=>request?.autoFollow||request?.autoRefresh;
 function currentForeground(request,status){
  if(followTargetChanged(status,request))request.superseded=true;
  if(status?.connected!==true||request.superseded)return false;
  // A delivery-time read cannot supply a missing launch revision. A legacy
  // first publication must also match the Word owner pinned before the open.
  if(Number.isSafeInteger(request.expectedActiveRevision))return true;
  if(!request.legacyOwner||request.legacyOwner!==status.active?.identity||status.activeRevision!==undefined||status.revision!==1){
   request.superseded=true;
   return false;
  }
  return true;
 }
 // A foreground change invalidates the entire automatic request, even if
 // Word returns to the same document. Picker choices can target background files.
 function recheckAutoFollow(status=null){
  const request=pending;
  if(!isAutomatic(request)||!request.expectedIdentity)return false;
  const observe=live=>{
   currentForeground(request,live);
   // This may be the last connected status before the first frame finishes.
   const identity=request.expectedIdentity;
   if(live?.connected!==true||!Array.isArray(live.retiredIdentities)||!live.retiredIdentities.includes(identity))return;
   if(identity===awaitingPublishedIdentity&&awaitingPublication(live))return;
   knownRetired.add(identity);
   const document=api.state().source??request.incoming??cached;
   if(identityOf(document)===identity)markRetiredDocument(document);
  };
  if(status)observe(status);
  if(request.rechecking)return request.rechecking;
  const current=()=>pending===request&&request.generation===generation;
  if(request.superseded&&!request.queued)return false;
  request.rechecking=(async()=>{
   if(!status&&!request.superseded){
    const live=await api.native('wordWorkspaceStatus');
    if(!current())return false;
    observe(live);
   }
   if(!request.superseded||!request.requestId||!request.queued)return false;
   const {requestId}=request;
   const check=await api.native('wordDocumentStatus',{requestId});
   if(!current()||!request.queued||check.requestId&&check.requestId!==requestId)return false;
   if(check.state!=='queued'){request.queued=false;return false;}
   // Only the service can decide atomically whether Word won the claim.
   // Keep tracking a claimed request until delivery or a terminal receipt.
   const result=await api.native('wordDocumentCancel',{requestId,onlyQueued:true});
   if(!current())return false;
   if(result?.cancelled===false)request.queued=false;
   if(result?.cancelled!==true)return false;
   clearPending();
   return true;
  })().catch(()=>false).finally(()=>{request.rechecking=null;});
  return request.rechecking;
 }
 function automaticInterrupted(request,state){
  if(!isAutomatic(request)||request.superseded)return false;
  state??=api.state();
  return dirty(state)||!!state.wordTicket||(state.wordTicket??null)!==request.initialTicket;
 }
 async function monitor(request){
  // Match the host's bounded request lifetime. Large WordOpenXML captures
  // and the first document parse can legitimately take more than 25 seconds.
  const deadline=api.now()+60000;
  let pollDelay=25;
  while(pending===request&&!request.incoming){
   if(automaticInterrupted(request)){await cancelPending();return;}
   if(api.now()>=deadline){failure(request,'未能读取 Word 当前文档。草稿仍保留，请检查 Word 后重试。');return;}
   try{
    const result=await api.native('wordDocumentStatus',{requestId:request.requestId});
    if(pending!==request||request.incoming)return;
    request.queued=result.state==='queued';
    if(automaticInterrupted(request)){await cancelPending();return;}
    if(result.state==='opened'){
     // Ticket delivery completes through prepareIncoming. Only keep the
     // watchdog for a lost delivery once the host has finished its capture.
     await api.pause(Math.max(0,deadline-api.now()));
     continue;
    }
    if(isAutomatic(request)&&request.queued){
     await recheckAutoFollow();
     if(pending!==request||request.incoming)return;
    }
    if(result.state==='empty'||result.state==='no-document'){
     if(request.superseded){clearPending();return;}
     if(request.expectedIdentity){
      const fresh=await (isAutomatic(request)?api.native('wordWorkspaceStatus'):readStatus());
      if(pending!==request||request.incoming)return;
      if(isAutomatic(request)&&!currentForeground(request,fresh)){clearPending();return;}
      if(numberingReadbackInterrupted(request)){await cancelPending();return;}
      updateCatalog(fresh);
      const matches=request.documentIdentity
       ?(result.documentIdentity!==undefined
         ?result.documentIdentity===request.documentIdentity&&(!documents.length||documents.some(item=>item.identity===request.documentIdentity))
         :fresh.active?.identity===request.documentIdentity)
       :fresh.active?.identity===request.expectedIdentity;
      if(!fresh?.connected||!matches||fresh.retiredIdentities?.includes(request.expectedIdentity)){failure(request,'Word 当前文档已变化。草稿仍保留，请重新选择目标文档。',{allowRecovery:false});return;}
      emptyDocument=result.state==='empty'
       ?((request.documentIdentity?documents.find(item=>item.identity===request.documentIdentity):null)||(fresh.active?.identity===request.expectedIdentity?fresh.active:null))
       :null;
      if(emptyDocument)emptyDocument={...emptyDocument,ommlCount:result.ommlCount??result.documentContext?.ommlCount??emptyDocument.ommlCount??0};
     }else emptyDocument=null;
     if((request.discardApproved||request.insertion)&&!request.clearOnEmpty){observedIdentity=identityOf(cached);failure(request,'Word 当前文档没有可编辑公式。当前草稿仍保留。',{allowRecovery:false});return;}
     clearAutoRecovery();failedDocumentIdentity=null;cached=null;pending=null;loadedIdentity=emptyDocument?.identity??null;observedIdentity=loadedIdentity;if(!dirty(api.state()))clearUnavailable();if(request.clearOnEmpty&&!dirty(api.state()))api.empty?.();changed();api.message(result.state==='empty'?'Word 当前文档中还没有 MathType 公式。':'请先打开 Word 文档。');return;
    }
    if(['failed','cancelled','superseded','expired'].includes(result.state)){
     if(request.superseded){clearPending();return;}
     const target=request.target;
     if(result.state==='failed'&&request.retrySavedTarget&&!result.reason&&request.generation===generation
      &&result.requestId===request.requestId&&result.identity===target.identity&&result.index===target.index
      &&(result.documentIdentity===undefined||result.documentIdentity===target.identity)&&canRetrySavedTarget(target)){
      // Word can retire a retained range when it replaces the saved OLE.
      // Keep the original row target for prepareIncoming to check again.
      await requestOpen(target,request.discardApproved,target.identity,false,target.identity);return;
     }
     let fallbackOutcome=null;
     if(result.state==='failed'&&request.fallbackDocument&&!result.reason&&target&&request.generation===generation
      &&result.requestId===request.requestId
      &&(result.identity===undefined||result.identity===target.identity)
      &&(result.index===undefined||result.index===target.index)
      &&(result.documentIdentity===undefined||result.documentIdentity===target.identity)){
      // An automatic refresh whose old ordinal expired falls back once to
      // refreshing the same verified active document rather than stranding stale rows.
      fallbackOutcome=await fallbackToVerifiedDocument(request,target.identity);
      if(fallbackOutcome==='handled')return;
     }
     const allowRecovery=fallbackOutcome!=='stop'&&!['cancelled','superseded'].includes(result.state)&&!['document-process-mismatch','invalid-document-identity'].includes(result.reason);
     failure(request,'未能打开 Word 公式。草稿仍保留；'+(result.reason||'请重新选择目标公式。'),{allowRecovery});return;
    }
   }catch(error){if(!request.incoming)failure(request,'未能读取 Word 文档：'+error.message);return;}
   await api.pause(pollDelay);
   pollDelay=Math.min(200,pollDelay*2);
  }
 }
 async function requestOpen(target=null,discardApproved=false,expectedIdentity=null,clearOnEmpty=false,documentIdentity=null,insertion=null,retrySavedTarget=false,catalogTarget=null,{autoRefresh=false,autoFollow=false,expectedActiveRevision,legacyOwner=null,fallbackDocument=false,recoveryAttempt=0,lastMessage=null,numberingRevision=null,resumeEdit=null}={}){
  const nextGeneration=generation+1;
  const epoch=++officeEditingEpoch;
  await cancelPending();
  if(epoch!==officeEditingEpoch||generation!==nextGeneration||pending||target&&documentIdentity&&!canRetrySavedTarget(target))return false;
  if(!insertion&&!target&&!catalogTarget)failedDocumentIdentity=null;
  const catalogue=identityOf(catalogueDuringDetach)===(catalogTarget?.identity??target?.identity??expectedIdentity)?catalogueDuringDetach:null;
  let ready;const initialTicket=api.state().wordTicket??null;const request={generation,requestId:null,target,discardApproved,expectedIdentity,clearOnEmpty,documentIdentity,insertion,retrySavedTarget,catalogTarget,catalogue,
   autoFollow,autoRefresh,expectedActiveRevision,legacyOwner,superseded:false,fallbackDocument,recoveryAttempt,lastMessage,numberingRevision,resumeEdit,initialTicket,ready:new Promise(resolve=>{ready=resolve;})};pending=request;changed();
  if(!resumeEdit&&!(isAutomatic(request)&&recoveryAttempt>0))api.message(insertion?'正在准备 Word 插入位置…':catalogTarget?'正在读取选中的公式…':'正在读取 Word 文档…');
  try{
   const destination=catalogTarget?{catalogTarget:{
    identity:catalogTarget.identity,snapshot:catalogTarget.snapshot,index:catalogTarget.index,count:catalogTarget.count,proof:catalogTarget.proof,
   }}:documentIdentity?{documentIdentity}:target?{target}:{};
   const result=await api.native('wordDocumentOpen',{...destination,...insertion?{insertionMode:insertion.mode}:{}});
   if(pending!==request||request.generation!==generation){if(result.requestId)await api.native('wordDocumentCancel',{requestId:result.requestId}).catch(()=>{});return false;}
   if(!/^[a-f0-9]{64}$/.test(result.requestId||''))throw Error('Word 文档请求无效');
   request.requestId=result.requestId;request.queued=result.state==='queued';ready();void monitor(request);return true;
  }catch(error){failure(request,'未能打开 Word 文档：'+error.message);return false;}finally{ready();}
 }
 async function isRetired(identity){
  if(!knownRetired.has(identity))return false;
  try{
   const fresh=await api.native('wordWorkspaceStatus');
   if(fresh?.connected&&Array.isArray(fresh.retiredIdentities))knownRetired=new Set(fresh.retiredIdentities.filter(value=>typeof value==='string'));
  }catch{}
  return knownRetired.has(identity);
 }
 async function verifyInsertionTarget(request,document,ticket){
  const identity=document.documentIdentity;
  try{
   const live=await api.native('wordSessionRead',{ticket});
   if(live?.wordTicket!==ticket||live.insertion!==true||live.hasDocumentContext!==true||live.documentIdentity!==identity||
      live.documentSnapshot!==document.documentSnapshot||live.activePath!==document.activePath||
      live.wordNumberingContextSupported!==document.wordNumberingContextSupported||live.wordInsertionTargetCheckSupported!==true||
      !['mode','numberFormat','chapter','section','equation','contextEstablished'].every(key=>live.insertionLayout?.[key]===document.insertionLayout[key]))return false;
   // Metadata polling is paused during delivery. Ask the current Word
   // workspace and request service directly after the confirmation.
   const [workspace,status]=await Promise.all([
    api.native('wordWorkspaceStatus'),
    api.native('wordDocumentStatus',{requestId:request.requestId})
   ]);
   const target=workspace?.documents?.find(entry=>entry.identity===identity);
   if(workspace?.connected!==true||workspace.retiredIdentities?.includes(identity)||target?.readOnly!==false||
      status?.requestId!==request.requestId||status.documentIdentity!==identity||!['delivered','opened'].includes(status.state))return false;
   if(pending!==request||request.generation!==generation)return false;
   return (await api.native('wordSessionVerifyInsertion',{ticket}))?.verified===true;
  }catch{return false;}
 }
 const identityOf=document=>document?.hasDocumentContext&&document.host!=='powerpoint'&&document.fileCopyGeneration==null&&typeof document.documentIdentity==='string'?document.documentIdentity:null;
 function sourceKind({source,wordTicket}){
  if(source?.host==='powerpoint')return null;
  if(source?.fileCopyGeneration!=null)return 'fileCopy';
  if(wordTicket&&source&&!source.insertion&&!source.hasDocumentContext)return 'singleFormula';
  if(identityOf(source)||!source&&(cached||emptyDocument||loadedIdentity||failedDocumentIdentity||wordDocumentUnavailable))return 'liveWord';
  return null;
 }
 function visibleSource(source){
  if(!source)savedPresentation=null;
  if(source?.host==='powerpoint'||source?.fileCopyGeneration!=null)return source;
  const transitioningCatalogue=pending?.catalogue||catalogueDuringDetach;
  if(wordDocumentUnavailable&&(identityOf(source)===unavailableIdentity||identityOf(cached)===unavailableIdentity||identityOf(transitioningCatalogue)===unavailableIdentity))return null;
  if(source&&(source===savedPresentation||source.liveContent)&&identityOf(source)===identityOf(cached))return cached;
  // A partially loaded ticket may already be displaying a complete cache.
  // Keep projecting that same list while Word releases and reacquires it.
  if(!source&&transitioningCatalogue)source=transitioningCatalogue;
  if(source?.savedCatalogue)return source;
  if(source?.catalogProof&&(identityOf(source)!==identityOf(cached)||source.documentTotal!==cached?.objects.length))return source;
  const waitingOnCachedDocument=!source&&pending?.expectedIdentity&&pending.expectedIdentity===identityOf(cached);
  const loadingSameDocument=(source?.documentLoading||source?.documentLoadFailed)&&identityOf(source)===identityOf(cached);
  if(cached?.objects.length&&(waitingOnCachedDocument||loadingSameDocument)){
   const total=source?.documentTotal??cached.objects.length,failed=!!source?.documentLoadFailed;
   const projected=source?matchesCachedNumbering(source):!cached.numberingRefreshNeeded&&
    documents.some(doc=>doc.identity===cached.documentIdentity&&Number.isSafeInteger(doc.numberingRevision)&&doc.numberingRevision===cachedNumberingRevision());
   const stale=!projected;
   if(!displayedDuringLoad||displayedDuringLoad.objects!==cached.objects||displayedDuringLoad.documentTotal!==total||displayedDuringLoad.documentLoadFailed!==failed||displayedDuringLoad.numberingRefreshNeeded!==stale){
    displayedDuringLoad={...cached,documentTotal:total,documentLoading:!failed,documentLoadFailed:failed,numberingRefreshNeeded:stale};
   }
   displayedDuringLoad.liveNumberingRevision=cached.liveNumberingRevision;
   return displayedDuringLoad;
  }
  displayedDuringLoad=null;
  return source||cached;
 }
 // A delivered OLE capture can precede the host's next workspace publication.
 // An older active/retired snapshot cannot revoke that newly accepted session.
 function awaitingPublication(status){
  if(!awaitingPublishedIdentity)return false;
  const state=api.state();
  if(!state.wordTicket||identityOf(state.source)!==awaitingPublishedIdentity){awaitingPublishedIdentity=null;return false;}
  if(!status?.connected||status.active?.identity!==awaitingPublishedIdentity||status.retiredIdentities?.includes(awaitingPublishedIdentity))return true;
  awaitingPublishedIdentity=null;return false;
 }
 function currentIdentity(){
  const {source}=api.state();
  // Retained rows are a browsing aid only when no other editor owns the window.
  if(source)return identityOf(source);
  return identityOf(cached)||(wordDocumentUnavailable?unavailableIdentity:emptyDocument?.identity||loadedIdentity||failedDocumentIdentity)||null;
 }
 async function detachClean(keepSelecting=false,options={}){selecting=true;changed();try{return await api.detach(options);}finally{if(!keepSelecting){selecting=false;changed();}}}
 const dirty=state=>!!state.draftChanged;
 function numberingReadbackInterrupted(request){
  if(request?.numberingRevision==null)return false;
  const state=api.state();
  return !!(state.source||state.wordTicket||state.outcomeUnknown||dirty(state));
 }
 function cancelIncomingNumberingReadback(requestId){
  if(requestId&&pending?.requestId===requestId&&numberingReadbackInterrupted(pending))return cancelPending();
 }
 function refreshCachedNumbering(state,target,expectedActiveRevision){
  if(state.source||state.wordTicket||state.busy||state.outcomeUnknown||dirty(state)||pending||selecting||
     wordDocumentUnavailable||!cached?.numberingRefreshNeeded||target?.identity!==cached.documentIdentity)return false;
  const entry=documents.find(doc=>doc.identity===cached.documentIdentity);
  if(!entry||entry.readOnly||!Number.isSafeInteger(entry.numberingRevision))return false;
  // A save receipt can arrive before the corresponding Word metadata.
  // Wait for that revision before asking for one independently bound capture.
  if(cached.numberingSaveAwaitingRevision&&entry.numberingRevision===cached.documentNumberingRevision)return false;
  const identity=entry.identity,revision=entry.numberingRevision,now=api.now(),last=numberingReadbackAttempt;
  const same=identity===last?.identity&&revision===last.revision;
  const count=same?last.count:0;
  if(same&&(count>=3||now<last.nextRetryAt))return false;
  numberingReadbackAttempt={identity,revision,count:count+1,nextRetryAt:now+(count===0?5000:15000)};
  return requestOpen(null,false,identity,true,identity,null,false,null,{autoRefresh:true,expectedActiveRevision,numberingRevision:revision});
 }
 async function syncCurrent({force=false}={}){
  if(api.state().source?.host==='powerpoint')return false;
  if(revealRequest&&!force)return false;
  if(force)cancelReveal();
  if(statusFlight){if(!force)return statusFlight;const inFlight=statusFlight;await inFlight;return syncCurrent({force:true});}
  const statusGeneration=generation,statusEpoch=officeEditingEpoch;
  let releaseSelection=false,activeMetadataChanged=false;
  statusFlight=(async()=>{
   const status=await readStatus();
   if(statusGeneration!==generation||statusEpoch!==officeEditingEpoch||api.state().source?.host==='powerpoint'||revealRequest&&!force)return false;
   updateCatalog(status);
   if(!status||!Number.isInteger(status.revision)||!status.connected)return false;
   const unconfirmed=awaitingPublication(status);
   if(Array.isArray(status.retiredIdentities))knownRetired=new Set(status.retiredIdentities.filter(identity=>typeof identity==='string'&&(!unconfirmed||identity!==awaitingPublishedIdentity)));
   const retired=new Set(knownRetired);
   const rawTarget=status.active&&typeof status.active.identity==='string'?status.active:null;
   const target=rawTarget&&!retired.has(rawTarget.identity)?rawTarget:null;
   const nextIdentity=target?.identity??null;
   const expectedActiveRevision=activeRevisionOf(status);
   activeMetadataChanged=active?.identity!==target?.identity||active?.name!==target?.name;
   active=target?{identity:target.identity,name:String(target.name||'Word 文档')}:null;
   if(isAutomatic(pending)&&followTargetChanged(status,pending)){
    await recheckAutoFollow(status);
    if(statusGeneration!==generation)return false;
   }
   if(pending?.incoming)return false;
   if(unconfirmed&&!force)return false;
   const state=api.state(),sourceIdentity=identityOf(state.source),cacheIdentity=identityOf(cached),cachedBeforeRetirement=cached;
   if(sourceKind(state)==='fileCopy')return false;
   // Direct OLE editing can retain an exact live owner without a document
   // snapshot. Metadata polling must not cancel it to open another equation.
   if(sourceKind(state)==='singleFormula'||!force&&state.wordTicket&&state.source&&!state.source.hasDocumentContext)return false;
   const retiredSource=sourceIdentity&&retired.has(sourceIdentity)?sourceIdentity:null;
   const retiredCache=cacheIdentity&&retired.has(cacheIdentity)?cacheIdentity:null;
   const retiredIdentity=retiredSource||(!sourceIdentity&&retiredCache)||null;
   if(retiredCache)cached=null;
   if(retiredIdentity){
    clearAutoRecovery();
    const displayDocument=state.source&&identityOf(state.source)===retiredIdentity?state.source:cachedBeforeRetirement;
    wordDocumentUnavailable=true;unavailableIdentity=retiredIdentity;
    unavailableName=String(displayDocument?.documentName||unavailableName||'Word 文档');
    cached=null;if(loadedIdentity===retiredIdentity)loadedIdentity=null;if(failedDocumentIdentity===retiredIdentity)failedDocumentIdentity=null;changed();
    if(state.busy||state.outcomeUnknown||pending||selecting)return false;
    const wasDirty=dirty(state),sourceBefore=state.source,ticketBefore=state.wordTicket;
    if(wasDirty){
     if((ticketBefore||sourceIdentity===retiredIdentity)&&!await detachClean(false,{preserveDraft:true})){return false;}
     if(statusGeneration!==generation)return false;
     const current=api.state();
     if(current.busy||current.wordTicket||current.outcomeUnknown||sourceBefore&&current.source===sourceBefore)return false;
     observedIdentity=nextIdentity;
     api.message('文档连接已结束，草稿已保留。');changed();return true;
    }
    if(ticketBefore||sourceIdentity===retiredIdentity){
     if(!await detachClean(false)){return false;}
     if(statusGeneration!==generation)return false;
     const current=api.state();
     if(current.busy||current.wordTicket||current.outcomeUnknown||sourceBefore&&current.source===sourceBefore)return false;
    }
    observedIdentity=nextIdentity;
    if(!target){loadedIdentity=null;emptyDocument=null;clearUnavailable();api.empty?.();changed();return true;}
    clearUnavailable();cached=null;changed();
    return requestOpen(null,false,nextIdentity,!!ticketBefore,nextIdentity,null,false,null,{autoFollow:true,expectedActiveRevision});
   }
   if(wordDocumentUnavailable&&target?.identity===unavailableIdentity){
    if(state.busy||state.outcomeUnknown||pending||selecting)return false;
    if(dirty(state)){observedIdentity=nextIdentity;return false;}
    const sourceBefore=state.source,ticketBefore=state.wordTicket;
    if(ticketBefore||sourceIdentity===unavailableIdentity){
     if(!await detachClean(false)){return false;}
     if(statusGeneration!==generation)return false;
     const current=api.state();
     if(current.busy||current.wordTicket||current.outcomeUnknown||sourceBefore&&current.source===sourceBefore)return false;
    }
    observedIdentity=nextIdentity;cached=null;clearUnavailable();changed();
    return requestOpen(null,false,nextIdentity,!!ticketBefore,nextIdentity,null,false,null,{autoFollow:true,expectedActiveRevision});
   }
   if(automaticInterrupted(pending,state)){await cancelPending();return false;}
   if(autoRecovery){
    if(autoRecovery.generation!==generation||state.wordTicket||state.source||dirty(state)||wordDocumentUnavailable||knownRetired.has(autoRecovery.identity)||!target||target.identity!==autoRecovery.identity){
     if(!target||target.identity!==autoRecovery.identity){if(failedDocumentIdentity===autoRecovery.identity)failedDocumentIdentity=null;}
     clearAutoRecovery();
    }else if(!force&&!state.busy&&!state.outcomeUnknown&&!pending&&!selecting&&autoRecovery.attempts<AUTO_RECOVERY_MAX_ATTEMPTS&&api.now()>=autoRecovery.nextRetryAt){
     const entry=documents.find(item=>item.identity===autoRecovery.identity);
     const writable=entry?entry.readOnly===false:documents.length===0;
     if(writable){
      const nextAttempt=autoRecovery.attempts+1,priorMessage=autoRecovery.lastMessage,identity=autoRecovery.identity;
      observedIdentity=identity;
      return requestOpen(null,false,identity,true,identity,null,false,null,{autoFollow:true,expectedActiveRevision,recoveryAttempt:nextAttempt,lastMessage:priorMessage});
     }
    }
   }
   if(!force){
    const refresh=refreshCachedNumbering(state,target,expectedActiveRevision);
    if(refresh)return refresh;
   }
   if(failedDocumentIdentity&&nextIdentity!==failedDocumentIdentity&&!pending)failedDocumentIdentity=null;
   const settledSameIdentity=nextIdentity===observedIdentity&&(nextIdentity===loadedIdentity||failedDocumentIdentity===nextIdentity||autoRecovery?.identity===nextIdentity);
   if(!force&&settledSameIdentity&&!wordDocumentUnavailable)return false;
   const oldIdentity=currentIdentity();
   if(force&&dirty(state)){api.message('刷新已跳过：当前公式有未保存更改，草稿已保留。',true);return false;}
   if(state.busy||state.outcomeUnknown||pending||selecting)return false;
   if(nextIdentity===oldIdentity&&!force){observedIdentity=nextIdentity;if(nextIdentity&&nextIdentity!==failedDocumentIdentity)loadedIdentity=nextIdentity;return false;}
   if(!target){
    if(dirty(state))return false;
    observedIdentity=null;loadedIdentity=null;failedDocumentIdentity=null;clearAutoRecovery();
    const sourceBefore=state.source;
    if(state.wordTicket&&!await detachClean()){observedIdentity=oldIdentity;return false;}
    if(statusGeneration!==generation)return false;
    const current=api.state();
    if(current.wordTicket||current.busy||current.outcomeUnknown){observedIdentity=oldIdentity;return false;}
    if(sourceBefore&&current.source&&current.source!==sourceBefore){observedIdentity=oldIdentity;return false;}
    cached=null;emptyDocument=null;clearUnavailable();api.empty?.();changed();return true;
   }
   if(dirty(state))return false;
   const sourceBefore=state.source,ticketBefore=state.wordTicket;
   observedIdentity=nextIdentity;
   if(force){
    if(ticketBefore&&(sourceBefore?.catalogProof||sourceBefore?.savedCatalogue)&&identityOf(sourceBefore)===nextIdentity)catalogueDuringDetach=sourceBefore;
    selecting=true;releaseSelection=true;changed();
   }
   if(ticketBefore&&!await detachClean(force)){observedIdentity=oldIdentity;return false;}
   if(statusGeneration!==generation)return false;
   const current=api.state();
   if(current.busy||current.wordTicket||current.outcomeUnknown||(!ticketBefore&&dirty(current))){observedIdentity=oldIdentity;return false;}
   if(sourceBefore&&current.source&&current.source!==sourceBefore){observedIdentity=oldIdentity;return false;}
   if(!force&&ticketBefore){
    // A detach can wait for a character edit or for the old host to retire.
    // Revalidate before a waiting Word poll can claim an obsolete open.
    const live=await api.native('wordWorkspaceStatus'),after=api.state();
    if(statusGeneration!==generation||statusEpoch!==officeEditingEpoch||!live?.connected||followTargetChanged(live,{expectedIdentity:nextIdentity,expectedActiveRevision})||
       after.busy||after.wordTicket||after.outcomeUnknown||after.source!==current.source||dirty(after))return false;
   }
   if(identityOf(cached)!==nextIdentity)cached=null;
   changed();
   return requestOpen(null,force&&!!ticketBefore,nextIdentity,!!ticketBefore,nextIdentity,null,false,null,{autoFollow:!force,expectedActiveRevision});
  })().catch(error=>{reportStatusError('未能检查 Word 当前文档：',error,force);return false;}).finally(()=>{
   statusFlight=null;
   if(releaseSelection){selecting=false;catalogueDuringDetach=null;}
   if(releaseSelection||activeMetadataChanged)changed();
  });
  return statusFlight;
 }
 async function refreshCurrent(){
  clearAutoRecovery();
  if(refreshFlight)return refreshFlight;
  refreshFlight=(async()=>{if(statusFlight)await statusFlight;return syncCurrent({force:true});})().finally(()=>{refreshFlight=null;});
  return refreshFlight;
 }
 async function switchToCurrent(){
  const target=active,state=api.state(),beforeGeneration=generation;
  if(!target||(!wordDocumentUnavailable&&target.identity===currentIdentity())||state.busy||state.outcomeUnknown||pending||selecting)return false;
  clearAutoRecovery();
  const draft=api.draftKey?.();
  selecting=true;changed();
  try{
   const answer=await api.native('confirmWordSessionSwitch');if(!answer?.discard)return false;
   if(generation!==beforeGeneration)return false;
   const fresh=await api.native('wordWorkspaceStatus');
   if(generation!==beforeGeneration)return false;
   if(!fresh?.connected||fresh.active?.identity!==target.identity||fresh.retiredIdentities?.includes(target.identity)){active=fresh?.connected&&fresh.active&&!fresh.retiredIdentities?.includes(fresh.active.identity)?fresh.active:null;api.message('Word 当前文档已切换，请重新选择目标文档。',true);return false;}
   if(Array.isArray(fresh.retiredIdentities))knownRetired=new Set(fresh.retiredIdentities.filter(identity=>typeof identity==='string'));
   const before=api.state();if(before.busy||before.outcomeUnknown||active?.identity!==target.identity||draft!==api.draftKey?.())return false;
   if(before.wordTicket&&!await api.detach())return false;
   if(generation!==beforeGeneration)return false;
   const after=api.state();if(after.wordTicket||after.busy||after.outcomeUnknown||active?.identity!==target.identity)return false;
   cached=null;observedIdentity=target.identity;changed();
   return await requestOpen(null,true,target.identity);
  }finally{selecting=false;changed();}
 }
 async function chooseDocument(identity){
  const state={...api.state()},beforeGeneration=generation;
  if(typeof identity!=='string'||state.busy||state.outcomeUnknown||pending||selecting)return false;
  clearAutoRecovery();
  const draft=api.draftKey?.();
  selecting=true;changed();
  try{
   let status=await readStatus();if(generation!==beforeGeneration)return false;updateCatalog(status);
   let target=documents.find(item=>item.identity===identity);
   if(!connected||!target||target.readOnly){api.message('该 Word 文档已关闭或为只读，请重新选择。',true);return false;}
   const inPowerPoint=api.state().source?.host==='powerpoint';
   if(sourceKind(api.state())==='liveWord'&&!wordDocumentUnavailable&&identity===currentIdentity()&&identity!==failedDocumentIdentity)return true;
   const changedDraft=dirty(api.state());
   if(changedDraft){const answer=await api.native('confirmWordSessionSwitch',{document:true,currentHost:inPowerPoint?'powerpoint':'word',incomingHost:'word'});if(!answer?.discard)return false;}
   if(generation!==beforeGeneration)return false;
   // No asynchronous work has intervened for a clean editor. Recheck Word
   // only after waiting on the discard prompt.
   if(changedDraft){
    status=await readStatus();if(generation!==beforeGeneration)return false;updateCatalog(status);
    target=documents.find(item=>item.identity===identity);
    if(!connected||!target||target.readOnly){api.message('目标 Word 文档已关闭或不可编辑，草稿已保留。',true);return false;}
   }
   const before=api.state();
   if(before.busy||before.outcomeUnknown||pending||before.wordTicket!==state.wordTicket||
      before.source!==state.source||draft!==api.draftKey?.()||dirty(before)&&!changedDraft)return false;
   if(before.wordTicket&&!await api.detach({current:()=>generation===beforeGeneration}))return false;
   if(generation!==beforeGeneration)return false;
   const after=api.state();if(after.wordTicket||after.busy||after.outcomeUnknown)return false;
   emptyDocument=null;observedIdentity=identity;changed();
   return await requestOpen(null,changedDraft||!!before.wordTicket,identity,true,identity);
  }catch(error){api.message('未能切换 Word 文档：'+error.message,true);return false;}
  finally{selecting=false;changed();}
 }
 async function insert(mode){
  const before=api.state(),beforeGeneration=generation;
  // An independent draft may still be inserted into the selected Word
  // document. A file copy or a single-owner session has no such destination.
  const standalone=!before.wordTicket&&!before.source?.host&&before.source?.fileCopyGeneration==null;
  const identity=currentIdentity()||(standalone?identityOf(cached):null);
  if(!['inline','display','numbered-left','numbered-right'].includes(mode)||!identity||before.busy||before.outcomeUnknown||before.source?.insertion||pending||selecting)return false;
  clearAutoRecovery();
  selecting=true;changed();
  try{
   const status=await readStatus();if(generation!==beforeGeneration)return false;updateCatalog(status);
   if(!insertionSupported)throw Error('请先更新 Word 插件并重新打开 Word，再从 App 插入。');
   if(!connected||!documents.some(doc=>doc.identity===identity&&!doc.readOnly)||status.retiredIdentities?.includes(identity))throw Error('目标 Word 文档已关闭或不可编辑。');
   const index=before.selectedIndex??before.source?.activeIndex;
   const object=before.wordTicket&&before.source?.hasDocumentContext?before.source.objects?.[index]:null;
   const target=object?{identity,snapshot:before.source.documentSnapshot,index:before.source.documentPosition??index,nativeSha256:object.nativeSha256}:null;
   if(before.wordTicket&&!validTarget(target))throw Error('当前公式位置尚未就绪，请等待文档加载完成。');
   if(before.wordTicket&&dirty(before)){
    const answer=await api.native('confirmWordSessionSwitch',{newFormula:true});if(!answer?.discard)return false;
   }
   let current=api.state();
   if(generation!==beforeGeneration||current.wordTicket!==before.wordTicket||current.source!==before.source||current.busy||current.outcomeUnknown)return false;
   if(current.wordTicket&&!await api.detach({preserveDraft:true}))return false;
   current=api.state();
   if(generation!==beforeGeneration||current.wordTicket||current.busy||current.outcomeUnknown)return false;
   return await requestOpen(target,!!before.wordTicket,identity,false,target?null:identity,{mode,transferDraft:!before.wordTicket});
  }catch(error){api.message('未能准备 Word 插入：'+error.message+' 草稿仍保留。',true);return false;}
  finally{selecting=false;changed();}
 }
 function cancelRevealRequest(request){
  const {requestId}=request;
  if(!requestId)return;
  request.requestId=null;
  void api.native('wordDocumentCancel',{requestId}).catch(()=>{});
 }
 function cancelReveal(){
  const request=revealRequest;
  if(!request)return;
  revealRequest=null;
  cancelRevealRequest(request);
  changed();
 }
 function revealDestination(document,index){
  if(!Number.isInteger(index)||index<0||!document?.documentIdentity||document.fileCopyGeneration!=null||document.insertion)return null;
  const {documentIdentity:identity,documentSnapshot:snapshot,documentTotal:count,catalogProof:proof}=document;
  if(proof&&index<count)return {catalogTarget:{identity,snapshot,index,count,proof}};
  const row=document.objects?.[index];
  const position=!document.savedCatalogue&&document.objects?.length===1?document.documentPosition??index:index;
  const target={identity,snapshot:snapshotForRow(document,index),index:position,nativeSha256:row?.nativeSha256};
  return validTarget(target)?{target}:null;
 }
 function revealTokenFor(destination){
  const target=destination?.target??destination?.catalogTarget;
  return target?`${target.snapshot}:${target.index}:${target.nativeSha256??target.proof}`:null;
 }
 const revealBinding=(document,index)=>revealTokenFor(revealDestination(document,index));
 async function reveal(index,documentIdentity,revealToken){
  const state=api.state(),document=visibleSource(state.source);
  if(revealRequest||pending||selecting||state.busy||state.outcomeUnknown||state.source?.insertion)return false;
  const closedMessage='这个 Word 文档可能已关闭，请打开目标文档后重试。';
  const staleMessage='公式位置可能已变化，请在 Word 打开目标文档并刷新公式列表。';
  const timeoutMessage='Word 暂时没有响应，请稍后再试。';
  if(wordDocumentUnavailable){api.message(closedMessage,true);return false;}
  const identity=document?.documentIdentity,destination=revealDestination(document,index);
  if(identity!==documentIdentity||!destination||revealToken!==revealTokenFor(destination)){api.message(staleMessage,true);return false;}
  const request={requestId:null},beforeGeneration=generation;
  const current=()=>{
   const visible=api.state();
   return revealRequest===request&&generation===beforeGeneration&&!pending&&!selecting&&!visible.busy&&
    !visible.outcomeUnknown&&!wordDocumentUnavailable&&visibleSource(visible.source)===document&&
    document.documentIdentity===identity&&revealBinding(document,index)===revealToken;
  };
  revealRequest=request;changed();
  let completed=false;
  try{
   const workspace=await readStatus();
   if(!current())return false;
   if(!workspace?.connected||workspace.retiredIdentities?.includes(identity)||!workspace.documents?.some(doc=>doc.identity===identity)){
    api.message(closedMessage,true);return false;
   }
   if(workspace.revealRequestSupport!==true){api.message('请更新 Word 插件后再定位原文位置。',true);return false;}
   const result=await api.native('wordDocumentOpen',{...destination,reveal:true});
   if(!/^[a-f0-9]{64}$/.test(result?.requestId||''))throw Error('Invalid Word reveal request');
   request.requestId=result.requestId;
   const deadline=api.now()+8000;
   while(current()&&api.now()<deadline){
    const result=await api.native('wordDocumentStatus',{requestId:request.requestId});
    if(!current())return false;
    if(!['queued','delivered'].includes(result?.state)){
     const expectedIndex=(destination.catalogTarget??destination.target).index;
     if(result?.state==='revealed'&&result.requestId===request.requestId&&result.identity===identity&&result.index===expectedIndex){
      completed=true;return true;
     }
     const closed=result?.state==='no-document'||['document-process-mismatch','host-restarted'].includes(result?.reason);
     const expired=result?.state==='expired';
     api.message(closed?closedMessage:expired?timeoutMessage:staleMessage,true);
     return false;
    }
    await api.pause(250);
   }
   if(current())api.message(timeoutMessage,true);
   return false;
  }catch(error){
   if(current()){
    const description=String(error?.message??'');
    api.message(/not open/.test(description)?closedMessage:/expired|changed/.test(description)?staleMessage:timeoutMessage,true);
   }
   return false;
  }finally{
   if(!completed)cancelRevealRequest(request);
   if(revealRequest===request){revealRequest=null;changed();}
  }
 }
 return {
  remember,
  reconcileNumberingReadback,
  rememberAfterCancel,
  rememberAfterSave,
  cancelIncomingNumberingReadback,
  visibleSource,
  get wordDocumentUnavailable(){return wordDocumentUnavailable;},
  get pending(){return pending!==null||selecting;},
  get resumingEdit(){return !!pending?.resumeEdit;},
  // A receipt identifies what to ask Word for, never an active write ticket.
  // Keep draft ownership in the editor while the ordinary open is verified.
  async reopenForUpdate(target){
   if(pending||selecting||wordDocumentUnavailable||!validTarget(target)||knownRetired.has(target.identity)||
      cached?.documentIdentity!==target.identity||cached.documentSnapshot!==target.snapshot||
      cached.objects[target.index]?.nativeSha256!==target.nativeSha256||cached.numberingRefreshNeeded||
      documents.some(item=>item.identity===target.identity&&item.readOnly))return null;
   let resumeEdit;
   const delivered=new Promise(resolve=>{resumeEdit=resolve;});
   if(!await requestOpen(target,true,target.identity,false,null,null,false,null,{resumeEdit}))return null;
   return delivered;
  },
  async receiveUpdateTicket(ticket,requestId){
   const request=pending;
   try{
    if(!request?.resumeEdit||!requestId)throw Error();
    await request.ready;
    if(request!==pending||request.requestId!==requestId||request.incoming)throw Error();
    request.incoming=true;
    const document=await api.native('wordSessionRead',{ticket});
    if(document?.wordTicket!==ticket||document.insertion||document.host==='powerpoint'||!document.hasDocumentContext||
       !document.acknowledgement||document.documentSnapshot==null||!await this.prepareIncoming(document,requestId,ticket))throw Error();
    // Delivery may complete in Swift before the awaiting save resumes.
    // Publish only the checked ticket and suppress the normal window reveal.
    await api.native('state',{wordSession:true,wordSessionIsInsertion:false,wordTicket:ticket,
     wordDocumentRequestPending:false,keepEditing:true,nativeHost:'word'});
    request.resumeEdit(document);
    return true;
   }catch{
    if(request?.resumeEdit&&request.requestId===requestId){
     if(pending===request)await cancelPending();
     request.resumeEdit(null);
    }
    await api.native('wordSessionCancel',{ticket}).catch(()=>{});
    return false;
   }
  },
  get switching(){return selecting||!!(pending&&!isAutomatic(pending));},
  get revealing(){return revealRequest!==null;},
  get hasDocument(){return cached!==null;},
  get retainedSelectedIndex(){return cached&&Number.isInteger(cached.retainedSelectedIndex)?cached.retainedSelectedIndex:null;},
  clearRetainedSelection(){if(cached&&cached.retainedSelectedIndex!=null){cached.retainedSelectedIndex=null;changed();}},
  get openDocuments(){return documents.map(item=>({...item}));},
  get connected(){return connected;},
  get insertionSupported(){return insertionSupported;},
  get sourceKind(){return sourceKind(api.state());},
  get documentIdentity(){return currentIdentity();},
  get ommlCount(){return this.documentReadState==='empty'?emptyDocument?.ommlCount??0:0;},
  get documentReadState(){
   if(pending&&!pending.insertion&&!pending.target&&!pending.catalogTarget)return 'loading';
   const identity=currentIdentity();
   if(!identity||wordDocumentUnavailable||knownRetired.has(identity))return null;
   if(identity===failedDocumentIdentity)return 'failed';
   return emptyDocument?.identity===identity?'empty':null;
  },
  get documentName(){
   const identity=currentIdentity();
   if(wordDocumentUnavailable)return unavailableName;
   if(emptyDocument?.identity===identity)return emptyDocument.name;
   if(active?.identity===identity)return active.name;
   return documents.find(document=>document.identity===identity)?.name??null;
  },
  get otherWordDocumentName(){const kind=sourceKind(api.state());if(kind==='fileCopy'||kind==='singleFormula')return null;const identity=currentIdentity();return active&&(wordDocumentUnavailable||active.identity!==identity)?active.name:null;},
  syncCurrent,
  refreshCurrent,
  retryRead(){return failedDocumentIdentity&&failedDocumentIdentity===currentIdentity()?chooseDocument(failedDocumentIdentity):refreshCurrent();},
  switchToCurrent,
  chooseDocument,
  insert,
  reveal,
  revealBinding,
  cancelReveal,
  takeInsertionDraft(requestId){const entry=preparedInsertionDraft;preparedInsertionDraft=null;return entry?.requestId===requestId?entry.draft:null;},
  refreshList,
  cancelPending,recheckAutoFollow,
  async resume(wordRunning=true){
   const state=api.state();
   if(pending||selecting)return true;
   if(state.busy||state.wordTicket||state.outcomeUnknown||state.draftChanged)return false;
   if(state.source&&!state.source.wordTicket&&!state.source.insertion)return false;
   if(!wordRunning){await cancelPending();cached=null;active=null;observedIdentity=null;loadedIdentity=null;failedDocumentIdentity=null;clearUnavailable();changed();return false;}
   const before=generation;
   const status=await api.native('wordWorkspaceStatus').catch(()=>null);
   const current=api.state();
   if(before!==generation||pending||selecting||current.busy||current.wordTicket||current.outcomeUnknown||current.draftChanged||current.source!==state.source)return false;
   if(cached)cached.warmDockVerified=false;
   if(status?.connected){
    if(Array.isArray(status.retiredIdentities))knownRetired=new Set(status.retiredIdentities.filter(identity=>typeof identity==='string'));
    const sourceIdentity=identityOf(current.source),cacheIdentity=identityOf(cached),cachedBeforeRetirement=cached;
    const retiredIdentity=sourceIdentity&&knownRetired.has(sourceIdentity)?sourceIdentity:!sourceIdentity&&cacheIdentity&&knownRetired.has(cacheIdentity)?cacheIdentity:null;
    if(cacheIdentity&&knownRetired.has(cacheIdentity))cached=null;
    if(retiredIdentity){
     wordDocumentUnavailable=true;unavailableIdentity=retiredIdentity;
     unavailableName=String(current.source?.documentName||cachedBeforeRetirement?.documentName||'Word 文档');
     cached=null;changed();
     if(current.busy||current.wordTicket||current.outcomeUnknown||current.draftChanged)return false;
    }
    const next=status.active&&typeof status.active.identity==='string'?status.active:null;
    if(next&&knownRetired.has(next.identity)){active=null;observedIdentity=null;changed();return false;}
    active=next?{identity:next.identity,name:String(next.name||'Word 文档')}:null;observedIdentity=active?.identity??null;
    updateCatalog(status);
    const entry=documents.find(item=>item.identity===active?.identity);
    // A matching save receipt and catalog let Dock reveal the cached list.
    // Selecting any row still requires a fresh Word capture with its target.
    const matchingDocument=cached&&active?.identity===cached.documentIdentity&&entry?.readOnly===false&&!wordDocumentUnavailable;
    const contentSave=matchingDocument&&Number.isInteger(cached.confirmedContentSaveIndex)&&!cached.numberingRefreshNeeded&&entry.numberingRevision===cached.documentNumberingRevision;
    const formatSave=matchingDocument&&!cached.numberingRefreshNeeded&&!cached.hasUnconfirmedSave&&cached.formatSaveRevision!==null
     &&(entry.numberingRevision===cached.documentNumberingRevision||entry.numberingRevision===cached.formatSaveRevision);
    const cancelledEdit=matchingDocument&&cached.cancelledEdit&&!cached.numberingRefreshNeeded&&!cached.hasUnconfirmedSave
     &&Number.isSafeInteger(entry.numberingRevision)&&entry.numberingRevision===cachedNumberingRevision();
    if(contentSave||formatSave||cancelledEdit){
     cached.warmDockVerified=true;
     changed();return true;
    }
    if(matchingDocument&&cached.numberingRefreshNeeded){
     // A Dock reopen shows the cached rows while the same revision-bound
     // readback used by polling waits for Word's post-save publication.
     await refreshCachedNumbering(current,active,activeRevisionOf(status));
     return true;
    }
   }
   if(cached?.numberingSaveAwaitingRevision&&cached.numberingRefreshNeeded&&
      (!status?.connected||!active||active.identity===cached.documentIdentity))return true;
   const confirmedIdentity=status?.connected&&active?.identity?active.identity:null;
   // Before Word publishes its first foreground, only revision 1 can satisfy
   // this Dock request. Delivery and commit still verify the exact identity.
   const expectedActiveRevision=!status?.active&&status?.activeRevision===0?1:activeRevisionOf(status);
   // A direct Word ticket can precede the legacy host's first publication.
   // A failed RPC or a cached list alone never establishes this binding.
   const legacyOwner=status&&!status.active&&expectedActiveRevision===undefined&&!wordDocumentUnavailable&&
    awaitingPublishedIdentity&&awaitingPublishedIdentity===identityOf(cached)&&!knownRetired.has(awaitingPublishedIdentity)?awaitingPublishedIdentity:null;
   return requestOpen(null,false,confirmedIdentity,false,confirmedIdentity,null,false,null,{autoRefresh:true,expectedActiveRevision,legacyOwner});
  },
  async select(index,{reload=false,fallbackToDocument=false}={}){
   const beforeGeneration=generation,state=api.state(),document=state.source||cached;
   const retryOwner=reload&&state.wordTicket&&document?.documentLoadFailed&&index===document.activeIndex;
   const fallbackDocument=!!(reload&&fallbackToDocument);
   const object=document?.objects[index];
   if(wordDocumentUnavailable){api.message('文档连接已结束，无法再选择原文档公式。草稿已保留。',true);return false;}
   if(state.wordTicket&&state.source?.catalogProof&&!reload){
    if(state.busy||state.outcomeUnknown||pending||selecting||!Number.isInteger(index)||index<0||index>=document.documentTotal||index===document.documentPosition)return false;
    if(state.draftChanged){api.message('当前公式有修改，请先保存回 Word，再打开其他公式。',true);return false;}
    clearAutoRecovery();
    const target={identity:document.documentIdentity,snapshot:document.documentSnapshot,index,count:document.documentTotal,proof:document.catalogProof,
     nativeSha256:(document.catalogueRows?.[index]??document.retainedCatalogueRows?.[index])?.nativeSha256??null};
    selecting=true;catalogueDuringDetach=document;changed();
    try{
     if(!await api.detach())return false;
     const current=api.state();
     if(generation!==beforeGeneration||current.wordTicket||current.busy||current.outcomeUnknown||wordDocumentUnavailable)return false;
     // The previous editor was checked for changes and locked before detaching.
     // Its displayed LaTeX should not prompt as an independent draft.
     return await requestOpen(null,true,target.identity,false,null,null,false,target);
    }catch(error){api.message('未能打开 Word 公式：'+error.message,true);return false;}
    finally{catalogueDuringDetach=null;selecting=false;changed();}
   }
   if(state.busy||state.outcomeUnknown||pending||selecting||!object)return false;
   if(reload&&state.draftChanged)return false;
   if(!fallbackDocument)clearAutoRecovery();
   // detachOfficeSession snapshots the outgoing live rows immediately before
   // cancelling the ticket. Avoid cloning the document twice on every switch.
   const rememberSelection=previous=>{
    if(generation!==beforeGeneration||cached!==previous)return;
    // A detached save receipt is single-use. Retire its authorization but
    // keep the row array when this is the same detached presentation.
    if(document!==cached||cached.formatSaveRevision===null)remember(document,{retainedRows:document===cached});
   };
   const target={identity:document.documentIdentity,snapshot:snapshotForRow(document,index),index:retryOwner?document.documentPosition??index:index,nativeSha256:object.nativeSha256};
   if(!validTarget(target)){
    if(fallbackDocument&&typeof document?.documentIdentity==='string'&&document.documentIdentity.length>0&&!knownRetired.has(document.documentIdentity)){
     selecting=true;changed();
     try{
      const identity=document.documentIdentity;
      const fresh=await readStatus();
      if(generation!==beforeGeneration)return false;
      updateCatalog(fresh);
      const entry=documents.find(item=>item.identity===identity);
      const current=api.state();
      if(!fresh?.connected||fresh.active?.identity!==identity||fresh.retiredIdentities?.includes(identity)||entry?.readOnly!==false||current.source!==state.source||current.wordTicket!==state.wordTicket||current.busy||current.outcomeUnknown||current.draftChanged)return false;
      const previous=cached;
      if(state.wordTicket&&!await api.detach())return false;
      rememberSelection(previous);
      const detached=api.state();
      if(generation!==beforeGeneration||detached.wordTicket||detached.busy||detached.outcomeUnknown||dirty(detached))return false;
      return await requestOpen(null,true,identity,true,identity,null,false,null,{autoRefresh:true,expectedActiveRevision:activeRevisionOf(fresh)});
     }catch(error){reportStatusError('未能检查 Word 当前文档：',error,false);return false;}
     finally{selecting=false;changed();}
    }
    api.message('文档信息已失效，请从 Word 重新打开公式。',true);return false;
   }
   const retrySavedTarget=!reload&&document.warmDockVerified&&document.confirmedContentSaveIndex===index&&canRetrySavedTarget(target);
   selecting=true;changed();
   try{
    let approved=false;
    if(state.draftChanged){const answer=await api.native('confirmWordSessionSwitch',{browsing:true});if(!answer?.discard)return false;approved=true;}
    const foreground=fallbackDocument?await readStatus().catch(()=>null):null;
    if(fallbackDocument&&(!foreground?.connected||followTargetChanged(foreground,{expectedIdentity:target.identity})))return false;
    let current=api.state();
    if(generation!==beforeGeneration||current.source!==state.source||current.wordTicket!==state.wordTicket||current.busy||current.outcomeUnknown||current.draftChanged&&!approved)return false;
    if(state.wordTicket&&(document.savedCatalogue||reload&&document.catalogProof))catalogueDuringDetach=document;
    const previous=cached;
    if(state.wordTicket&&!await api.detach())return false;
    rememberSelection(previous);
    current=api.state();
    if(generation!==beforeGeneration||current.wordTicket||current.busy||current.outcomeUnknown||!state.wordTicket&&current.source!==state.source)return false;
    return await requestOpen(target,approved||reload,(retryOwner||fallbackDocument)?target.identity:null,false,null,null,retrySavedTarget,null,{autoRefresh:fallbackDocument,expectedActiveRevision:activeRevisionOf(foreground),fallbackDocument});
   }finally{catalogueDuringDetach=null;selecting=false;changed();}
  },
  async newFormula(){
   const before=api.state();
   if(!before.wordTicket||before.busy||before.outcomeUnknown||pending||selecting)return false;
   clearAutoRecovery();
   const originalTicket=before.wordTicket,originalSource=before.source;
   selecting=true;changed();
   try{
    if(before.draftChanged){const answer=await api.native('confirmWordSessionSwitch',{newFormula:true});if(!answer?.discard)return false;}
    const current=api.state();
    if(current.wordTicket!==originalTicket||current.source!==originalSource||current.busy||current.outcomeUnknown)return false;
    if(!await api.detach())return false;
    const detached=api.state();
    if(detached.wordTicket||detached.busy||detached.outcomeUnknown)return false;
    api.empty?.();changed();return true;
   }catch(error){api.message('未能结束 Word 编辑：'+error.message,true);return false;}
   finally{selecting=false;changed();}
  },
  // A URL can arrive before wordDocumentOpen replies. Bind cleanup to this
  // request object so an old delivery can never release its replacement.
  trackAutomaticDelivery(requestId){
   const request=pending;
   if(!requestId||!isAutomatic(request)||request.requestId&&request.requestId!==requestId)return null;
   const current=()=>pending===request&&request.requestId===requestId&&request.generation===generation;
   return {
    get superseded(){return !current()||request.superseded;},
    canCommit(document,status){
     return current()&&request.incoming===document&&currentForeground(request,status)&&
      !automaticInterrupted(request)&&!numberingReadbackInterrupted(request);
    },
    bound(document){
     if(current()&&request.incoming===document&&document.savedCatalogue)remember(document);
     // Enrichment starts before the first frame finishes. Drop only the
     // previous owner's marker and leave the request pending until accepted.
     if(!wordDocumentUnavailable||!current()||request.incoming!==document)return;
     const identity=identityOf(document);
     if(identity&&identity!==unavailableIdentity&&!knownRetired.has(identity))resetUnavailable();
    },
    finish(){
     // The lost-delivery watchdog may still be asleep. Release the snapshot.
     request.incoming=null;
     if(current())clearPending();
    }
   };
  },
  async prepareIncoming(document,requestId=null,ticket=null){
   const request=pending;
   if(requestId&&request&&!request.requestId)await request.ready;
   if(requestId&&(!request||pending!==request||request.requestId!==requestId))throw Error('这次 Word 文档打开请求已经结束。');
   const identity=identityOf(document);
   if(requestId&&isAutomatic(request)){
    // A claimed request may have outlived several Word windows. Do not reuse
    // a metadata read started before this delivery or rely on the cached picker.
    request.queued=false;
    request.incoming=document;
    request.expectedIdentity??=identity;
    const live=request.superseded?null:await api.native('wordWorkspaceStatus').catch(()=>null);
    if(pending!==request||request.generation!==generation)return null;
    if(!identity||!currentForeground(request,live)){
     // The caller retires this ticket. Do not cancel a host-owned capture.
     clearPending();return null;
    }
   }else if(identity&&await isRetired(identity)){
    if(requestId&&pending===request){pending=null;generation++;changed();}
    throw Error('该 Word 文档连接已结束。草稿仍保留，请重新选择当前文档。');
   }
   if(requestId&&(pending!==request||request.generation!==generation))throw Error('这次 Word 文档打开请求已经结束。');
   if(!request){restoreSavedNumberingLayout(document);return false;}
   if(!requestId){await cancelPending();restoreSavedNumberingLayout(document);return false;}
   if(automaticInterrupted(request)){await cancelPending();return null;}
   if(numberingReadbackInterrupted(request)){await cancelPending();return null;}
   if(request.expectedIdentity&&document.documentIdentity!==request.expectedIdentity){await cancelPending();throw Error('Word 当前文档已变化。草稿仍保留，请重新打开目标文档。');}
   const observedRevision=cached?.documentIdentity===identity?cached.liveNumberingRevision:undefined;
   if(request.numberingRevision!==null&&(document.documentNumberingRevision!==request.numberingRevision||
     Number.isSafeInteger(observedRevision)&&observedRevision!==request.numberingRevision)){
    await cancelPending();
    throw Error(window.workbenchEnglish?'Word is still updating equation numbers. Please try refreshing in a moment.':'Word 正在更新编号，请稍候刷新文档。');
   }
   if(request.insertion&&(!document.insertion||document.insertionLayout?.mode!==request.insertion.mode)){await cancelPending();throw Error('Word 返回的插入会话不匹配。草稿仍保留。');}
   if(!request.insertion&&isAutomatic(request)&&document.insertion){await cancelPending();throw Error('Word 返回的会话类型不匹配。草稿仍保留。');}
   const target=request.target,object=document.objects?.[request.insertion?target?.index:document.activeIndex];
   if(request.catalogTarget&&(document.insertion||(document.documentPosition??document.activeIndex)!==request.catalogTarget.index||!/^[0-9a-f]{64}$/.test(object?.nativeSha256||'')||request.catalogTarget.nativeSha256&&object.nativeSha256!==request.catalogTarget.nativeSha256)){await cancelPending();throw Error('Word 返回的公式与所选目录行不一致。请刷新文档后再选。');}
   const previous=request.catalogue;
   const sameOwner=previous?.catalogProof&&previous.documentPosition===document.documentPosition&&
    /^[a-f0-9]{64}$/.test(object?.nativeSha256??'')&&previous.objects?.[previous.activeIndex]?.nativeSha256===object.nativeSha256;
   if(document.catalogProof&&previous?.catalogProof&&(request.catalogTarget?.nativeSha256||sameOwner)&&
    previous.documentIdentity===document.documentIdentity&&previous.documentTotal===document.documentTotal&&
    Number.isSafeInteger(document.documentNumberingRevision)&&previous.documentNumberingRevision===document.documentNumberingRevision){
    // Retain the rows already read while Word starts a new checked capture.
    // The new session still requests fresh pages from ordinal zero.
    const current=previous.catalogueRows??[],retained=previous.retainedCatalogueRows??[];
    document.retainedCatalogueRows=Array.from({length:Math.max(current.length,retained.length)},(_,index)=>current[index]??retained[index]);
   }
   const same=target&&document.documentIdentity===target.identity&&(request.insertion?target.index:(document.documentPosition??document.activeIndex))===target.index;
   if(target&&(!same||object?.nativeSha256!==target.nativeSha256)){
    await cancelPending();
    if(request.fallbackDocument&&request.autoRefresh&&document.documentIdentity===target.identity&&!document.insertion&&!dirty(api.state())&&!wordDocumentUnavailable&&!knownRetired.has(target.identity)){
     armAutoRecovery(target.identity,request.recoveryAttempt??0,null);
    }
    throw Error('Word 中的公式内容或位置已经变化。草稿仍保留，请重新打开文档后再选。');
   }
   let draft=null;
   if(request.insertion?.transferDraft){
    // Read the latest standalone draft only after Word verifies the target
    // and reports which numbering settings the captured insertion supports.
    draft=api.captureInsertionDraft?.()??null;
    if(draft?.numbering){
     const numbered=request.insertion.mode.startsWith('numbered-');
     const numbering={},replaced=[];
     for(const [key,value] of Object.entries(draft.numbering)){
      if(numbered&&(key==='numberFormat'||document.wordNumberingContextSupported===true))numbering[key]=value;
      else if(value!==document.insertionLayout[key])replaced.push(key);
     }
     if(replaced.length){
      if(document.wordInsertionTargetCheckSupported!==true){
       await cancelPending();
       api.message(window.workbenchEnglish?'The draft was kept. Update the Word add-in before inserting with the Word layout.':'当前草稿已保留。请更新 Word 加载项后，再使用 Word 布局插入。',true);
       return null;
      }
      const snapshot=JSON.stringify(draft);
      let answer;
      try{answer=await api.native('confirmWordInsertionLayout',{fields:replaced});}
      catch(error){if(pending===request)await cancelPending();throw error;}
      if(pending!==request||request.generation!==generation)return null;
      if(!answer?.confirmed){
       await cancelPending();
       api.message(window.workbenchEnglish?'Insertion canceled. Your draft was kept.':'插入已取消，当前草稿已保留。');
       return null;
      }
      const verified=await verifyInsertionTarget(request,document,ticket);
      if(pending!==request||request.generation!==generation)return null;
      if(!verified){
       await cancelPending();
       api.message(window.workbenchEnglish?'Word could not verify the insertion target. Your draft was kept. Choose Insert into Word again.':'无法核对 Word 插入位置，当前草稿已保留。请重新选择“插入到 Word”。',true);
       return null;
      }
      if(JSON.stringify(api.captureInsertionDraft?.()??null)!==snapshot){
       await cancelPending();
       api.message(window.workbenchEnglish?'Your draft changed while Word was preparing the insertion. Choose Insert into Word again.':'准备插入时草稿已变化。请重新选择“插入到 Word”。');
       return null;
      }
     }
     draft={...draft,numbering};
    }
   }
   restoreSavedNumberingLayout(document);
   const approved=request.discardApproved&&(!target||same)&&!automaticInterrupted(request);
   if(isAutomatic(request))return !!approved;
   preparedInsertionDraft=draft?{requestId,draft}:null;
   pending=null;clearAutoRecovery();generation++;changed();return !!approved;
  },
  clearUnavailable,
  accepted(document){
   const automatic=pending?.incoming===document;
   if(automatic)pending=null;
   officeEditingEpoch++;generation++;clearAutoRecovery();lastStatusError=null;emptyDocument=null;failedDocumentIdentity=null;savedPresentation=null;
   if(document?.host==='powerpoint'){awaitingPublishedIdentity=null;changed();return;}
   // Automatic delivery already verified publication just before binding.
   // Waiting to observe A again could suppress the next switch to B.
   const identity=identityOf(document);awaitingPublishedIdentity=automatic?null:identity;
   // A retirement published during the first frame is newer than that check.
   if(automatic&&wordDocumentUnavailable&&identity===unavailableIdentity){changed();return;}
   if(identity)knownRetired.delete(identity);else cached=null;
   resetUnavailable();
   reconcileNumberingReadback(document);remember(document);observedIdentity=identity;loadedIdentity=identity;
   active=identity?{identity,name:document.documentName||'Word 文档'}:active;changed();
  }
 };
};

window.createPowerPointWorkspace = api => {
 const MAX_THUMBNAIL_CACHE=256;
 const MAX_THUMBNAIL_BYTES=8_000_000;
 const MAX_THUMBNAIL_RETRIES=2;
 const REFRESH_RETRY_DELAYS=[10_000,20_000,40_000];
 let connected=false,presentations=[],active=null,cachedDeck=null,activeDeckIdentity=null,pending=false,pendingActivation=null,metadataFlight=null,generation=0;
 let captureEpoch=null,captureTarget=null,backgroundCapture=false,hostGeneration=null,nextRefreshAt=0;
 const capturing=()=>captureEpoch===officeEditingEpoch;
 function invalidateCapture(){
  const wasCapturing=capturing();
  officeEditingEpoch++;
  if(wasCapturing)changed();
 }
 const thumbnailCache=new Map();
 let thumbnailCacheBytes=0;
 const changed=()=>api.changed();

 function getCachedThumbnail(sha){
  if(!sha)return null;
  const value=thumbnailCache.get(sha);
  if(value===undefined)return null;
  thumbnailCache.delete(sha);
  thumbnailCache.set(sha,value);
  return value;
 }

 function setCachedThumbnail(sha,dataUrl){
  if(!sha||typeof dataUrl!=='string'||!dataUrl.length)return;
  const existing=thumbnailCache.get(sha);
  if(existing!==undefined){
   thumbnailCacheBytes-=existing.length;
   thumbnailCache.delete(sha);
  }
  if(dataUrl.length>MAX_THUMBNAIL_BYTES)return;
  thumbnailCache.set(sha,dataUrl);
  thumbnailCacheBytes+=dataUrl.length;
  while(thumbnailCache.size>MAX_THUMBNAIL_CACHE||thumbnailCacheBytes>MAX_THUMBNAIL_BYTES){
   const oldest=thumbnailCache.keys().next().value;
   if(oldest===undefined)break;
   const removed=thumbnailCache.get(oldest);
   thumbnailCache.delete(oldest);
   thumbnailCacheBytes-=removed?.length??0;
  }
 }

 function deckMatchesSession(deck,sessionDoc){
  const identity=sessionDoc?.documentIdentity;
  // Unsaved presentations also use only their name in the host identifier.
  return !!deck&&typeof identity==='string'&&identity===deck.documentIdentity&&
   identity.startsWith('ppt:')&&identity.length>4&&!identity.startsWith('ppt:unsaved:')&&identity.slice(4)!==deck.documentName;
 }

 function resetRefresh(deck){
  deck.refreshFailed=false;
  // A new retry budget also retires late failures for the previous slide count.
  deck.refreshRetry={attempts:0,nextAt:0};
 }

 function recordRefreshFailure(deck){
  const retry=deck.refreshRetry,delay=REFRESH_RETRY_DELAYS[retry.attempts++];
  if(delay!==undefined){retry.nextAt=api.now()+delay;return;}
  deck.refreshFailed=true;
  api.message(window.workbenchEnglish
   ?'PowerPoint refresh failed. The previous list is still shown. Click Refresh to try again.'
   :'PowerPoint 目录更新失败，已保留上次的列表。请点击手动刷新。',true);
 }

 function normalizePresentations(list){
  if(!Array.isArray(list))return [];
  const seen=new Set();
  return list.slice(0,128).filter(item=>item&&typeof item.identity==='string'&&typeof item.name==='string'&&!seen.has(item.identity)&&(seen.add(item.identity),true))
   .map(({identity,name,readOnly,slideCount,openGeneration})=>({identity,name,readOnly:readOnly===true,slideCount:Number.isSafeInteger(slideCount)&&slideCount>=0?slideCount:0,openGeneration}));
 }

 async function refreshList(){
  if(metadataFlight)return metadataFlight;
  const beforeGen=generation;
  metadataFlight=(async()=>{
   try{
    const status=await api.native('pptWorkspaceStatus',{});
    if(beforeGen!==generation)return connected;
    const nextConnected=status?.connected===true;
    const nextPresentations=nextConnected?normalizePresentations(status.presentations):[];
    if(capturing()&&captureTarget&&(!nextConnected||status.hostGeneration!==hostGeneration||
       !nextPresentations.some(p=>p.identity===captureTarget.identity&&p.openGeneration===captureTarget.openGeneration))){
     invalidateCapture();
    }
    const nextActive=nextConnected&&status?.active&&typeof status.active.identity==='string'?{identity:status.active.identity,name:String(status.active.name||'')}:null;
    let deckCleared=false;
    const target=cachedDeck&&nextPresentations.find(p=>p.identity===cachedDeck.documentIdentity);
    const reconnected=nextConnected&&(!connected||status.hostGeneration!==hostGeneration);
    const previous=cachedDeck&&presentations.find(p=>p.identity===cachedDeck.documentIdentity);
    if(cachedDeck&&nextConnected&&(!target||!reconnected&&(previous?.openGeneration!==target.openGeneration||cachedDeck.openGeneration!=null&&cachedDeck.openGeneration!==target.openGeneration))){
     api.retireDeck?.(cachedDeck);
     cachedDeck=null;activeDeckIdentity=null;pendingActivation=null;deckCleared=true;
    }else if(cachedDeck){
     // Compare host metadata, not the disk snapshot's potentially older count.
     if(!nextConnected)cachedDeck.stale=true;
     else if(reconnected||target.slideCount!==cachedDeck.observedSlideCount){
      cachedDeck.stale=true;resetRefresh(cachedDeck);
     }
     if(target)cachedDeck.observedSlideCount=target.slideCount;
    }
    hostGeneration=status?.hostGeneration;
    const same=connected===nextConnected&&JSON.stringify(active)===JSON.stringify(nextActive)&&JSON.stringify(presentations)===JSON.stringify(nextPresentations)&&!deckCleared;
    if(!same){
     connected=nextConnected;active=nextActive;presentations=nextPresentations;
     changed();
    }
    if(connected&&cachedDeck?.stale&&!cachedDeck.refreshFailed&&activeDeckIdentity===cachedDeck.documentIdentity){
     const state=api.state();
     if(pendingActivation&&api.now()-pendingActivation.activatedAt>=20_000)pendingActivation=null;
     if(!pending&&!pendingActivation&&!capturing()&&!state.busy&&!state.outcomeUnknown&&!state.wordTicket&&
        !state.draftChanged&&state.source===cachedDeck&&!api.isTypingActive?.()&&api.now()>=Math.max(nextRefreshAt,cachedDeck.refreshRetry.nextAt)){
      nextRefreshAt=api.now()+REFRESH_RETRY_DELAYS[0];
      void openPresentation(activeDeckIdentity,{forceRefresh:true,background:true});
     }
    }
    return connected;
   }catch{
    if(cachedDeck)cachedDeck.stale=true;
    return false;
   }finally{
    metadataFlight=null;
   }
  })();
  return metadataFlight;
 }

 function publishThumbnails(deck){
  if(api.isTypingActive?.()||!deck.thumbnailUpdates.size)return;
  api.invalidateSidebar?.(deck,[...deck.thumbnailUpdates],{thumbnail:true});
  deck.thumbnailUpdates.clear();
 }
 // Permit a second batch only when the entire previous viewport went away.
 async function loadThumbnails(deck){
  const flights=deck.thumbnailFlights;
  while(flights===deck.thumbnailFlights&&deck===cachedDeck&&activeDeckIdentity===deck.documentIdentity&&deck.thumbnailQueue.size){
    if(api.isTypingActive?.()||flights.size>=2)return;
    for(const batch of flights)for(const index of batch.keys())if(deck.visibleIndices.has(index)&&!deck.estimatedRows.has(index))return;
    const requested=new Map();
    for(const index of deck.thumbnailQueue){
     deck.thumbnailQueue.delete(index);
     const row=deck.objects[index];
     if(row&&!row.image&&!row.readOnly&&row.nativeSha256&&!row.savedAfterCapture)requested.set(index,row);
     if(requested.size===8)break;
    }
    if(!requested.size)continue;
    flights.add(requested);
    try{
     let res;
     try{
      res=await api.native('pptDocumentThumbnails',{identity:deck.documentIdentity,snapshotRevision:deck.snapshotRevision,indices:[...requested.keys()]});
     }catch{
      if(flights!==deck.thumbnailFlights||deck!==cachedDeck||activeDeckIdentity!==deck.documentIdentity)return;
      for(const index of requested.keys()){
       const attempts=(deck.thumbnailRetries.get(index)??0)+1;
       deck.thumbnailRetries.set(index,attempts);
       if(attempts<=MAX_THUMBNAIL_RETRIES&&deck.visibleIndices.has(index)){
        deck.thumbnailQueue.add(index);
       }
      }
      if(typeof api.pause==='function'&&deck.thumbnailQueue.size)await api.pause(150);
      continue;
     }
     if(flights!==deck.thumbnailFlights||deck!==cachedDeck||activeDeckIdentity!==deck.documentIdentity)return;
     if(res?.stale||res?.unavailable)return;
     if(!res?.images)continue;
     let requeued=false;
     for(const {index,image,retryable} of res.images){
      const row=requested.get(index);
      if(!row||deck.objects[index]!==row)continue;
      if(!image){
       if(retryable){
        const attempts=(deck.thumbnailRetries.get(index)??0)+1;
        deck.thumbnailRetries.set(index,attempts);
        if(attempts<=MAX_THUMBNAIL_RETRIES&&deck.visibleIndices.has(index)){
         deck.thumbnailQueue.add(index);
         requeued=true;
        }
       }
       continue;
      }
      row.image=image;
      deck.thumbnailRetries.delete(index);
      setCachedThumbnail(row.nativeSha256,image);
      deck.thumbnailUpdates.add(index);
     }
     publishThumbnails(deck);
     if(requeued&&typeof api.pause==='function'&&deck.thumbnailQueue.size)await api.pause(150);
    }finally{flights.delete(requested);}
  }
 }

 function thumbnailVisibility(deck,index,visible){
  if(deck!==cachedDeck||!deck.objects[index])return;
  deck.estimatedRows.delete(index);
  if(!visible){deck.visibleIndices.delete(index);deck.thumbnailQueue.delete(index);return;}
  deck.visibleIndices.add(index);
  for(const batch of deck.thumbnailFlights)if(batch.has(index))return;
  if(!deck.objects[index].image){
   deck.thumbnailRetries.delete(index);
   deck.thumbnailQueue.add(index);
   for(const guess of deck.estimatedRows)if(deck.thumbnailQueue.delete(guess))deck.thumbnailQueue.add(guess);
   if(!deck.thumbnailScheduled){
    deck.thumbnailScheduled=true;
    void Promise.resolve().then(()=>{deck.thumbnailScheduled=false;if(!capturing())return loadThumbnails(deck);});
   }
  }
 }

 function editorMatches(expected){
  const now=api.state();
  return !now.busy&&!now.outcomeUnknown&&now.wordTicket===expected.wordTicket&&now.source===expected.source&&
   now.selectedIndex===expected.selectedIndex&&!!now.draftChanged===!!expected.draftChanged&&now.draftRevision===expected.draftRevision;
 }

 async function openPresentation(identity,{forceRefresh=false,background=false}={}){
  const state={...api.state()};
  if(typeof identity!=='string'||!identity||state.busy||state.outcomeUnknown||pending||capturing())return false;
  const english=!!window.workbenchEnglish;
  if(!forceRefresh&&!state.wordTicket&&cachedDeck&&!cachedDeck.stale&&activeDeckIdentity===identity&&state.source===cachedDeck){
   return true;
  }
  const retry=background?cachedDeck?.refreshRetry:null;
  if(!background&&cachedDeck?.documentIdentity===identity)resetRefresh(cachedDeck);
  const epoch=captureEpoch=++officeEditingEpoch;
  captureTarget=null; backgroundCapture=background;
  const current=()=>captureEpoch===epoch&&officeEditingEpoch===epoch;
  const matches=expected=>current()&&editorMatches(expected);
  changed();
  try{
   if(!connected||!presentations.some(p=>p.identity===identity))await refreshList();
   if(!matches(state))return false;
   const target=presentations.find(p=>p.identity===identity);
   if(!connected||!target){
    api.message(english?'That PowerPoint presentation is no longer open.':'该 PowerPoint 演示文稿已关闭，请重新选择。',true);
    return false;
   }
   captureTarget=target;
   if(state.draftChanged){
    const currentHost=state.source?.host==='powerpoint'?'powerpoint':state.wordTicket?'word':'standalone';
    const answer=await api.native('confirmWordSessionSwitch',{document:true,currentHost,incomingHost:'powerpoint'});
    if(!answer?.discard||!matches(state))return false;
   }
   if(state.wordTicket&&!await api.detach({current}))return false;
   const editor={...api.state()};
   if(!current()||editor.wordTicket||editor.busy||editor.outcomeUnknown||state.wordTicket&&editor.source||
      editor.draftChanged&&!state.draftChanged)return false;
   const captureHost=hostGeneration;
   if(!background)api.message(english?`Loading equations from ${target.name}…`:`正在读取 ${target.name} 中的公式…`);
   const {openGeneration}=target;
   const result=await api.native('pptDocumentOpen',{identity,...openGeneration!=null?{openGeneration}:{}});
   // A reply can spend time in the native bridge after the service accepted it.
   // Check a fresh status, even if the UI never observed the intervening close.
   if(!matches(editor)||result?.openGeneration!==openGeneration)return false;
   if(openGeneration!=null){
    if(metadataFlight)await metadataFlight;
    if(!current()||!await refreshList())return false;
   }
   if(!matches(editor)||!connected||captureHost!==hostGeneration||result?.identity!==identity||result.ok===false||
      result.hostGeneration!=null&&result.hostGeneration!==captureHost||
      !presentations.some(p=>p.identity===identity&&p.openGeneration===openGeneration&&p.slideCount===target.slideCount)||background&&api.isTypingActive?.())return false;
   // The last on-disk version cannot confirm a just-saved live equation.
   if((result.captureFallback||result.snapshotSource==='disk-fallback')&&cachedDeck?.documentIdentity===identity&&
      cachedDeck.objects.some(row=>row.needsRefresh)){
    if(!background)api.message(english?'Could not read the live presentation. Refresh the list again.':'未能读取当前演示文稿，请重新刷新目录。',true);
    return false;
   }
   const deck={
    host:'powerpoint',
    pptCatalog:true,
    hasDocumentContext:true,
    documentIdentity:result.identity,
    openGeneration,
    documentName:result.name||target.name,
    readOnly:result.readOnly===true,
    slideCount:result.slideCount??target.slideCount??0,
    snapshotRevision:result.snapshotRevision??1,
    snapshotSource:result.captureFallback?'disk-fallback':result.snapshotSource??'live-capture',
    captureFallback:result.captureFallback===true||result.snapshotSource==='disk-fallback',
    observedSlideCount:target.slideCount,
    stale:false,
    retainedSelectedIndex:null,
    path:'',
    thumbnailQueue:new Set(),
    estimatedRows:new Set(),
    thumbnailFlights:new Set(),
    thumbnailUpdates:new Set(),
    visibleIndices:new Set(),
    thumbnailRetries:new Map(),
    objects:(result.objects||[]).map(o=>({
     ...o,
     image:o.image||(o.nativeSha256?getCachedThumbnail(o.nativeSha256):null)||null,
    })),
   };
   const refreshing=editor.source===cachedDeck&&cachedDeck?.documentIdentity===identity&&!editor.draftChanged;
   resetRefresh(deck);
   if(refreshing){
    const previous=cachedDeck.objects[cachedDeck.retainedSelectedIndex];
    if(previous?.slideId&&previous.shapeId&&previous.nativeSha256){
     const row=deck.objects.find(o=>o.slideId===previous.slideId&&o.shapeId===previous.shapeId&&o.nativeSha256===previous.nativeSha256);
     deck.retainedSelectedIndex=row?.index??null;
    }
   }else nextRefreshAt=0;
   cachedDeck=deck;
   activeDeckIdentity=deck.documentIdentity;
   pendingActivation=null;
   api.showDeck?.(deck,{refreshing});
   if(!background)api.message(deck.captureFallback
    ?(english?'Showing the last saved version.':'当前显示上次保存版本。')
    :deck.objects.length
    ?(english?`Loaded ${deck.objects.length} PowerPoint equations.`:`已载入 ${deck.documentName} 中的 ${deck.objects.length} 个公式。`)
    :(english?`No MathType equations found in ${deck.documentName}.`:`${deck.documentName} 中暂无 MathType 公式。`));
   const first=Math.max(0,(deck.retainedSelectedIndex??0)-3);
   if(!deck.visibleIndices.size)for(const row of deck.objects.slice(first,first+8)){
    deck.estimatedRows.add(row.index);deck.visibleIndices.add(row.index);deck.thumbnailQueue.add(row.index);
   }
   void loadThumbnails(deck);
   return true;
  }catch(error){
   if(current()&&!background){
    api.message((english?'Could not load PowerPoint presentation: ':'未能读取 PowerPoint 演示文稿：')+error.message,true);
   }
   return false;
  }finally{
   if(retry&&current()&&cachedDeck?.refreshRetry===retry&&editorMatches(state)&&!api.isTypingActive?.()){
    recordRefreshFailure(cachedDeck);
   }
   if(captureEpoch===epoch){
    captureEpoch=null;captureTarget=null;changed();
    if(cachedDeck?.thumbnailQueue.size)void loadThumbnails(cachedDeck);
   }
  }
 }

 async function refreshCurrentPresentation(){
  if(!activeDeckIdentity)return false;
  return openPresentation(activeDeckIdentity,{forceRefresh:true});
 }

 function refreshAfterSave(sessionDoc){
  if(!sessionDoc?.pptRefreshAfterSave||!deckMatchesSession(cachedDeck,sessionDoc)||
     cachedDeck!==sessionDoc.pptRefreshDeck||activeDeckIdentity!==sessionDoc.documentIdentity)return false;
  return refreshCurrentPresentation();
 }

 function tryBindVerifiedSession(sessionDoc,activation){
  if(!cachedDeck||!sessionDoc||!activation)return false;
  if(!connected||cachedDeck.stale||activation.openGeneration!==cachedDeck.openGeneration||
     sessionDoc.openGeneration!==undefined&&sessionDoc.openGeneration!==activation.openGeneration||
     !presentations.some(p=>p.identity===activation.identity&&p.openGeneration===activation.openGeneration))return false;
  if(api.now()-activation.activatedAt>=20_000)return false;
  if(!activation.confirmed||typeof activation.requestId!=='string'||!/^[0-9a-f]{64}$/.test(activation.requestId))return false;
  if(sessionDoc.activationMatch!=='verified')return false;
  if(typeof sessionDoc.documentIdentity!=='string'||sessionDoc.documentIdentity!==cachedDeck.documentIdentity||activation.identity!==cachedDeck.documentIdentity)return false;
  if(activation.snapshotRevision!==cachedDeck.snapshotRevision)return false;
  if(typeof sessionDoc.requestId!=='string'||sessionDoc.requestId!==activation.requestId)return false;
  if(!Number.isSafeInteger(sessionDoc.slideId)||sessionDoc.slideId<=0||!Number.isSafeInteger(activation.slideId)||activation.slideId<=0||sessionDoc.slideId!==activation.slideId)return false;
  if(!Number.isSafeInteger(sessionDoc.shapeId)||sessionDoc.shapeId<=0||!Number.isSafeInteger(activation.shapeId)||activation.shapeId<=0||sessionDoc.shapeId!==activation.shapeId)return false;
  const owner=sessionDoc.objects?.[sessionDoc.activeIndex??0];
  const ownerSha=typeof owner?.nativeSha256==='string'&&/^[a-f0-9]{64}$/.test(owner.nativeSha256)?owner.nativeSha256:null;
  const row=cachedDeck.objects[activation.index];
  if(!ownerSha||!row||ownerSha!==activation.nativeSha256||row.nativeSha256!==ownerSha)return false;
  sessionDoc.pptDeckIdentity=cachedDeck.documentIdentity;
  sessionDoc.pptDeckIndex=activation.index;
  sessionDoc.pptDeckSnapshotRevision=cachedDeck.snapshotRevision;
  sessionDoc.pptOwnerNativeSha256=ownerSha;
  sessionDoc.pptDeckSource=cachedDeck;
  sessionDoc.pptRefreshAfterSave=false;
  sessionDoc.pptCatalogDegraded=false;
  activeDeckIdentity=cachedDeck.documentIdentity;
  return true;
 }

 async function activateRow(index){
  const state={...api.state()},english=!!window.workbenchEnglish,epoch=officeEditingEpoch;
  const deck=cachedDeck;
  const obj=deck?.objects?.[index];
  if(!deck||!obj||state.busy||state.outcomeUnknown||pending||capturing())return false;
  if(obj.needsRefresh){
   api.message(english?'Refresh the presentation before reopening this equation.':'请刷新演示文稿后再打开这条公式。',true);
   return false;
  }
  if(state.wordTicket&&state.draftChanged){
   api.message(english?'Save or cancel your changes to the current PowerPoint equation first.':'当前公式有修改，请先保存回 PowerPoint，再打开其他公式。',true);
   return false;
  }
  const beforeGen=++generation;
  pending=true;changed();
  try{
   if(!state.wordTicket&&state.draftChanged){
    const answer=await api.native('confirmWordSessionSwitch',{browsing:true,currentHost:'standalone',incomingHost:'powerpoint'});
    if(!answer?.discard||epoch!==officeEditingEpoch||!editorMatches(state))return false;
   }
   if(state.wordTicket&&!await api.detach())return false;
   if(beforeGen!==generation||epoch!==officeEditingEpoch||cachedDeck!==deck||deck.objects[index]!==obj)return false;
   const activation={
    identity:deck.documentIdentity,
    openGeneration:deck.openGeneration,
    snapshotRevision:deck.snapshotRevision,
    index,
    slideId:obj.slideId??null,
    slideIndex:obj.slideIndex,
    shapeId:obj.shapeId,
    shapeName:obj.shapeName,
    nativeSha256:obj.nativeSha256,
    requestId:null,
    confirmed:false,
    deferredSession:null,
    activatedAt:api.now(),
   };
   pendingActivation=activation;
   api.message(english?`Opening slide ${obj.slideIndex} equation in PowerPoint…`:`正在 PowerPoint 中打开第 ${obj.slideIndex} 页公式…`);
   const res=await api.native('pptEquationActivate',{
    identity:deck.documentIdentity,
    openGeneration:activation.openGeneration,
    slideId:obj.slideId??0,
    slideIndex:obj.slideIndex,
    shapeId:obj.shapeId??0,
    shapeName:obj.shapeName??'',
    nativeSha256:obj.nativeSha256??'',
    expectedNativeSha256:obj.nativeSha256??'',
   });
   if(activation.openGeneration!=null&&pendingActivation===activation){
    // A host reply may have waited in the bridge across a close/reopen.
    if(metadataFlight)await metadataFlight;
    if(!await refreshList()||pendingActivation!==activation||cachedDeck!==deck||
       res?.openGeneration!==undefined&&res.openGeneration!==activation.openGeneration){
     if(pendingActivation===activation)pendingActivation=null;
     return false;
    }
   }
   if(pendingActivation===activation){
    if(typeof res?.requestId==='string'&&/^[0-9a-f]{64}$/.test(res.requestId)){
     activation.requestId=res.requestId;
     activation.confirmed=true;
     const deferred=activation.deferredSession;
     activation.deferredSession=null;
     if(deferred){
      if(api.state().source===deferred&&tryBindVerifiedSession(deferred,activation)){
       pendingActivation=null;
       changed();
      }else{
       pendingActivation=null;
      }
     }
    }else{
     pendingActivation=null;
    }
   }
   return true;
  }catch(error){
   if(beforeGen===generation){
    pendingActivation=null;
    // The desktop RPC bridge forwards the service message without HTTP status.
    if(cachedDeck===deck&&(error.statusCode===409||error.message?.includes('PowerPoint presentation changed.'))){
     deck.stale=true;
     api.message(english?'The presentation changed. Refreshing the equation list.':'演示文稿已变化，正在刷新公式目录。',true);
     if(metadataFlight)await metadataFlight;
     const refreshed=await refreshList(),editor=api.state();
     if(refreshed&&beforeGen===generation&&epoch===officeEditingEpoch&&!editor.wordTicket&&!editor.draftChanged&&
        (!editor.source||editor.source===deck)&&presentations.some(p=>p.identity===deck.documentIdentity)){
      pending=false;
      await openPresentation(deck.documentIdentity,{forceRefresh:true,background:true});
     }
     return false;
    }
    if(epoch===officeEditingEpoch)api.message((english?'Could not open PowerPoint equation: ':'未能打开 PowerPoint 公式：')+error.message,true);
   }
   return false;
  }finally{
   if(beforeGen===generation){pending=false;changed();}
  }
 }

 async function prepareLiveSession(sessionDoc){
  if(sessionDoc?.host!=='powerpoint'||sessionDoc.insertion||!cachedDeck||sessionDoc.documentIdentity!==cachedDeck.documentIdentity)return;
  const deck=cachedDeck,activation=pendingActivation;
  // Re-verify the live presentation's openGeneration before binding a delayed
  // edit ticket to a cached catalog, closing the activation->ticket reopen race.
  if(metadataFlight)await metadataFlight;
  const ok=await refreshList();
  if(!ok){
   if(pendingActivation===activation)pendingActivation=null;
   if(cachedDeck===deck)deck.stale=true;
   return;
  }
  if(cachedDeck===deck&&
     !presentations.some(p=>p.identity===deck.documentIdentity&&p.openGeneration===deck.openGeneration)){
   api.retireDeck?.(deck);
   cachedDeck=null;activeDeckIdentity=null;pendingActivation=null;
   changed();
  }
 }

 function attachLiveSession(sessionDoc){
  if(sessionDoc?.host!=='powerpoint')return;
  invalidateCapture();
  if(cachedDeck)cachedDeck.retainedSelectedIndex=null;
  const sameDeck=deckMatchesSession(cachedDeck,sessionDoc);
  activeDeckIdentity=sameDeck?cachedDeck.documentIdentity:null;
  sessionDoc.pptRefreshAfterSave=sameDeck;
  sessionDoc.pptRefreshDeck=sameDeck?cachedDeck:null;
  // Even a name-based ID can bind through the full activation proof below.
  // It can never authorize an automatic directory refresh on its own.
  if(sessionDoc.insertion||!cachedDeck||sessionDoc.documentIdentity!==cachedDeck.documentIdentity){
   pendingActivation=null;
   return;
  }
  if(pendingActivation&&api.now()-pendingActivation.activatedAt>=20_000){
   pendingActivation=null;
  }
  const hostDegraded=sessionDoc.activationMatch==='fuzzy'||sessionDoc.activationMatch==='sha-mismatch'||sessionDoc.activationMatch==='unverified';
  if(hostDegraded){
   pendingActivation=null;
   sessionDoc.pptCatalogDegraded=sameDeck;
   return;
  }
  if(pendingActivation){
   if(!pendingActivation.confirmed){
    // Wait until pptEquationActivate confirms the 64-hex requestId before
    // binding any catalog row. Keep safe single-formula fallback meanwhile.
    if(sessionDoc.activationMatch==='verified'&&typeof sessionDoc.requestId==='string'&&/^[0-9a-f]{64}$/.test(sessionDoc.requestId)){
     pendingActivation.deferredSession=sessionDoc;
    }
    return;
   }
   const bound=tryBindVerifiedSession(sessionDoc,pendingActivation);
   pendingActivation=null;
   if(bound)return;
  }
  // Never backfill a catalog row by SHA alone or with missing/mismatched
  // target fields (including old macros). Stay safely in single-formula mode
  // and refresh the PowerPoint catalog after saving.
  if(sameDeck&&sessionDoc.requestId)sessionDoc.pptCatalogDegraded=true;
 }

 function rememberAfterSave(savedSource,savedLatex,savedNativeSha256,thumbnail){
  if(savedSource?.host!=='powerpoint'||!cachedDeck)return null;
  const idx=savedSource.pptDeckIndex;
  if(savedSource.pptDeckIdentity!==cachedDeck.documentIdentity||!Number.isInteger(idx)||!cachedDeck.objects[idx])return null;
  if(savedSource.pptDeckSnapshotRevision!==undefined&&savedSource.pptDeckSnapshotRevision!==cachedDeck.snapshotRevision)return null;
  const row=cachedDeck.objects[idx];
  if(savedSource.pptOwnerNativeSha256!==undefined&&row.nativeSha256!==savedSource.pptOwnerNativeSha256)return null;
  // The owner hash identifies the pre-save snapshot only. A recovered
  // acknowledgement without a new hash must not revive its thumbnail.
  const nextSha=typeof savedNativeSha256==='string'&&/^[0-9a-f]{64}$/.test(savedNativeSha256)?savedNativeSha256:null;
  const confirmedImage=nextSha&&thumbnail?.image?.startsWith('data:image/png;base64,')&&thumbnail.nativeSha256===nextSha;
  const nextImage=confirmedImage?thumbnail.image:nextSha&&nextSha===row.nativeSha256?row.image:null;
  if(nextSha&&nextImage)setCachedThumbnail(nextSha,nextImage);
  if(!nextSha){
   cachedDeck.stale=true;
   resetRefresh(cachedDeck);
   cachedDeck.thumbnailQueue.delete(idx);
   cachedDeck.thumbnailUpdates.delete(idx);
  }
  cachedDeck.objects[idx]={
   ...row,
   latex:savedLatex??row.latex,
   nativeSha256:nextSha,
   needsRefresh:!nextSha,
   savedAfterCapture:!nextSha||row.savedAfterCapture||nextSha!==row.nativeSha256,
   image:nextImage,
  };
  cachedDeck.retainedSelectedIndex=idx;
  api.invalidateSidebar?.(cachedDeck,[idx]);
  return cachedDeck;
 }

 function clearActiveDeck(){
  invalidateCapture();
  generation++;pending=false;
  if(cachedDeck)cachedDeck.retainedSelectedIndex=null;
  activeDeckIdentity=null;
  pendingActivation=null;
  changed();
 }

 function clearRetainedSelection(){
  if(cachedDeck&&cachedDeck.retainedSelectedIndex!=null){
   cachedDeck.retainedSelectedIndex=null;
   changed();
  }
 }

 function visibleDeck(currentSource){
  if(!cachedDeck)return null;
  if(currentSource===cachedDeck)return cachedDeck;
  if(currentSource?.host==='powerpoint'&&currentSource.pptDeckIdentity===cachedDeck.documentIdentity)return cachedDeck;
  return null;
 }

 return {
  refreshList,
  openPresentation,
  refreshCurrentPresentation,
  refreshAfterSave,
  thumbnailVisibility,
  clearThumbnails(){
   thumbnailCache.clear();thumbnailCacheBytes=0;
   const deck=cachedDeck;
   if(!deck)return;
   deck.thumbnailFlights=new Set();
   deck.thumbnailUpdates.clear();
   deck.thumbnailRetries.clear();
   for(const row of deck.objects){
    if(!row.readOnly&&!row.savedAfterCapture&&row.nativeSha256)row.image=null;
   }
   deck.thumbnailQueue=new Set(deck.visibleIndices);
  },
  resumeThumbnails(){
   if(!cachedDeck||activeDeckIdentity!==cachedDeck.documentIdentity||api.isTypingActive?.())return;
   publishThumbnails(cachedDeck);
   if(cachedDeck.thumbnailQueue.size)void loadThumbnails(cachedDeck);
  },
  activateRow,
  prepareLiveSession,
  attachLiveSession,
  rememberAfterSave,
  clearActiveDeck,
  invalidateCapture,
  clearRetainedSelection,
  visibleDeck,
  get connected(){return connected;},
  get presentations(){return presentations.map(p=>({...p}));},
  get active(){return active?{...active}:null;},
  get activeDeckIdentity(){return activeDeckIdentity;},
  get cachedDeck(){return cachedDeck;},
  get retainedSelectedIndex(){return cachedDeck&&Number.isInteger(cachedDeck.retainedSelectedIndex)?cachedDeck.retainedSelectedIndex:null;},
  get pending(){return pending||capturing();},
  get backgroundRefreshing(){return capturing()&&backgroundCapture;},
  get switching(){return pending||capturing()||pendingActivation!==null;},
  get thumbnailCacheSize(){return thumbnailCache.size;},
  get thumbnailCacheBytes(){return thumbnailCacheBytes;},
 };
};
