(function(root){
 'use strict';
 root.createDraftRecovery=function({id,native,capture,canCapture=()=>true,canClearCleanDraft=()=>true,changed=()=>{},onError=()=>{},onSaved=()=>{},setTimer=setTimeout,clearTimer=clearTimeout}){
  let ready=false,timer=null,tail=Promise.resolve(),last=null,available={available:false},suspended=0;
  const pendingClears=new Set();
  const enqueue=run=>{const result=tail.then(run);tail=result.catch(()=>{});return result;};
  async function clearDraft(target){
   if(target===id)last=undefined;
   await native('draftClear',{clientId:target});
   if(target===id)last=null;
  }
  async function clearPending(){
   for(const target of pendingClears){
    await clearDraft(target);pendingClears.delete(target);
   }
  }
  function clearRecord(target){
   return enqueue(()=>{pendingClears.add(target);return clearPending();});
  }
  const cancelTimer=()=>{if(timer!==null)clearTimer(timer);timer=null;};
  async function refresh(){available=await native('draftStatus',{clientId:id});changed();return available;}
  function persist(snapshot,force=false){
   const encoded=snapshot?JSON.stringify(snapshot):null;
   return enqueue(async()=>{
    await clearPending();
    if(encoded===null){
     if(last!==null&&canClearCleanDraft()){await clearDraft(id);onSaved();}
     return 'skipped';
    }
    if(!force&&encoded===last)return 'skipped';
    // A failed reply can follow a committed write. Recheck on the next flush.
    last=undefined;
    await native('draftSave',{clientId:id,...JSON.parse(encoded)});
    last=encoded;onSaved();
    return 'backed_up';
   });
  }
  async function flushDetailed({force=false}={}){
   cancelTimer();if(suspended||!canCapture())return {ok:false,status:'failed'};
   if(!ready)return {ok:false,status:'failed'};
   const status=await persist(capture(),force);
   return {ok:true,status};
  }
  async function flush(options={}){
   return (await flushDetailed(options)).ok;
  }
  const api={
   get available(){return available;},
   async initialize(){ready=true;try{await refresh();return available;}finally{api.schedule();}},
   schedule(){if(!ready||suspended||!canCapture())return;cancelTimer();timer=setTimer(()=>{timer=null;void flush().catch(onError);},500);},
   flush,
   flushDetailed,
   // A new editor may immediately clear or overwrite its live autosave.
   // Keep the last silent replacement in a separate, restorable slot.
   async archive(target){
    if(!ready||suspended||!canCapture()||target===id)return false;
    const snapshot=capture();
    if(!snapshot)return true;
    const encoded=JSON.stringify(snapshot);
    cancelTimer();
    return enqueue(async()=>{
     await clearPending();
     const result=await native('draftSave',{clientId:target,...JSON.parse(encoded)});
     if(result?.saved!==true)return false;
     available={available:true,id:target,updatedAt:result.updatedAt,outcomeUnknown:!!snapshot.draft.outcomeUnknown};
     changed();onSaved();
     // Input can arrive while WebKit is waiting for the disk write.
     return canCapture()&&JSON.stringify(capture())===encoded;
    });
   },
   async stageCharacterDraft(){
    if(!ready||suspended||!canCapture())return null;
    cancelTimer();suspended++;
    try{
     const snapshot=capture({includeClean:true});
     if(!snapshot?.source||snapshot.draft.mode!=='characters')return null;
     await persist(snapshot,true);
     const restored=await native('draftRestore',{id,clientId:id});
     return restored?.source;
    }finally{suspended--;api.schedule();}
   },
   async clear(){cancelTimer();await clearRecord(id);},
   async discardRecovery(){const candidate=available;if(!candidate.available)return;await clearRecord(candidate.id);await refresh();},
   async restore(apply,archiveTo){
    const candidate=available;if(!candidate.available||!canCapture()||suspended)return false;
    // Pin the chosen record before publishing the backup of the edit it will
    // replace. Its next autosave must not overwrite that backup.
    if(archiveTo&&(archiveTo===candidate.id||!await api.archive(archiveTo)))return false;
    cancelTimer();suspended++;
    let applied=false;
    try{
     const current=capture();
     if(!archiveTo&&current)await persist(current,true);else await enqueue(clearPending);
     const result=await native('draftRestore',{id:candidate.id,clientId:id});
     if(!result?.draft){if(result?.available===false)await refresh();return false;}
     if(await apply(result)===false)return false;
     // The original recovery record remains durable until a later explicit
     // save/discard. It must survive a crash during UI restoration itself.
     applied=true;
     if(available.id===candidate.id)available={...candidate,restored:true};
     changed();return true;
    }finally{
     // A failed restore must still offer the record the user selected.
     if(!applied&&archiveTo&&available.id===archiveTo){available=candidate;changed();}
     suspended--;api.schedule();
    }
   }
  };
  return api;
 };
})(typeof window==='undefined'?globalThis:window);
