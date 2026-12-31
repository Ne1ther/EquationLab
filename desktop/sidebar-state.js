(function(root){
 // Input/selection updates do not walk or serialize document rows. Only list
 // replacement, row changes or number freshness updates produce a bridge payload.
 root.createSidebarPublisher=function(revealBinding){
  const origin=root.crypto?.randomUUID?.()??(Date.now().toString(36)+Math.random().toString(36).slice(2));
  let current,numberFreshness,rows=[],epoch=0,revision=0,reset=true;const dirty=new Set(),previewDirty=new Set();
  const thumbnails=new Set();
  const thumbnailsReady=()=>thumbnails.size>0&&!root.isEditorTypingActive?.();
  const numberStatus=(freshness,numberText)=>freshness==='stale'?'stale':freshness==='loading'&&!numberText?'pending':'snapshot';
  const row=(object,document,freshness,id=object.index)=>{
   const rawNumber=typeof object.layout?.numberText==='string'?object.layout.numberText:typeof object.numberText==='string'?object.numberText:'';
   const numberText=rawNumber.trim();
   const isPptCatalog=document?.host==='powerpoint'&&document?.pptCatalog===true;
   const needsRefresh=isPptCatalog&&object.needsRefresh===true;
   const detail=needsRefresh?'待刷新，请重新读取演示文稿。':object.formulaMessages?.zh??(object.error?'这条公式已设为只读，保留原始 MathType 数据。':isPptCatalog?'点击在 PowerPoint 中编辑此公式':document.savedCatalogue?'在 Word 中打开此公式':'原生 MathType · '+(object.application||'MathType'));
   const detailEnglish=needsRefresh?'Refresh the presentation to reopen this equation.':object.formulaMessages?.en??(isPptCatalog?'Click to edit this equation in PowerPoint':undefined);
   return {id,...needsRefresh?{needsRefresh:true}:{},position:document.documentPosition===undefined||document.savedCatalogue?object.index+1:document.documentPosition+1,label:'公式 '+(id+1),detail,...detailEnglish?{detailEnglish}:{},latex:object.error&&!object.formulaMessages?'':object.latex||'',image:object.image||null,...object.imageDeferred?{imageDeferred:true}:{},readOnly:!!object.error||object.readOnly===true,numberText:numberText||null,...Number.isInteger(object.slideIndex)?{slideIndex:object.slideIndex}:{},...Number.isInteger(object.slideOrdinal)?{slideOrdinal:object.slideOrdinal}:{},...Number.isInteger(object.slideEquationCount)?{slideEquationCount:object.slideEquationCount}:{},numberStatus:document.savedCatalogue&&freshness!=='stale'?'catalogue':numberStatus(freshness,numberText),
    ...revealBinding?{revealToken:revealBinding(document,id)}:{}};
  };
  function catalogueRow(document,freshness,id){
   const position=document.documentPosition,owner=document.objects?.[document.activeIndex];
   const preview=document.catalogueRows?.[id]??document.retainedCatalogueRows?.[id];
   if(id===position&&owner){
    const active=row(owner,document,freshness,id);
    return !active.numberText&&preview?.numberText?{...active,numberText:preview.numberText,numberStatus:'catalogue'}:active;
   }
   return {id,position:id+1,label:'公式 '+(id+1),detail:preview?.formulaMessages?.zh??'在 Word 中打开此公式',...preview?.formulaMessages?{detailEnglish:preview.formulaMessages.en}:{},latex:preview?.latex||'',image:null,readOnly:!!preview?.formulaMessages,numberText:preview?.numberText??null,numberStatus:preview?'catalogue':'pending',
    ...revealBinding?{revealToken:revealBinding(document,id)}:{}};
  }
  function rowsFor(document,freshness){
   if(!document?.catalogProof)return (document?.objects||[]).map(object=>row(object,document,freshness));
   return Array.from({length:document.documentTotal},(_,id)=>catalogueRow(document,freshness,id));
  }
  // A new Word capture revokes *every* previous reveal token. Send the new
  // prefix once, but only if the existing tokens all describe ordinary OLE
  // rows. Scoped numbering receipts and catalogue proofs remain explicit.
  function canRebind(document){
   const simpleSnapshot=value=>/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(value);
   if(!revealBinding||!simpleSnapshot(current.documentSnapshot)||!simpleSnapshot(document.documentSnapshot))return false;
   let found=false;
   for(const {id,revealToken} of rows){
    if(revealToken==null)continue;
    const prefix=current.documentSnapshot+':'+id+':';
    if(!revealToken.startsWith(prefix)||revealToken.length!==prefix.length+64||!/[a-f0-9]{64}$/.test(revealToken))return false;
    found=true;
   }
   return found;
  }
  function sameRow(previous,next,revealToken){
   return revealToken===next.revealToken&&previous.id===next.id&&previous.position===next.position&&
    previous.label===next.label&&previous.detail===next.detail&&previous.detailEnglish===next.detailEnglish&&
    previous.latex===next.latex&&previous.image===next.image&&previous.imageDeferred===next.imageDeferred&&
    previous.readOnly===next.readOnly&&previous.numberText===next.numberText&&previous.numberStatus===next.numberStatus&&
    previous.needsRefresh===next.needsRefresh&&previous.slideIndex===next.slideIndex&&
    previous.slideOrdinal===next.slideOrdinal&&previous.slideEquationCount===next.slideEquationCount;
  }
  function rowPatch(previous,next){
   // Insertion completion can re-enable every row's context menu. Only
   // omit the image on the wire, never in the publisher's complete state.
   if(!next.image||previous?.id!==next.id||previous.image!==next.image||
      previous.imageDeferred!==next.imageDeferred||sameRow(previous,next,previous.revealToken))return next;
   const {image,...metadata}=next;
   return {...metadata,retainThumbnail:true};
  }
  return {
   reset(){reset=true;},
   adoptContentSave(previous,document){
    const index=document?.retainedSelectedIndex;
    if(reset||previous!==current||!Number.isInteger(index)||rows[index]?.id!==index||
       !document.documentIdentity||previous.documentIdentity!==document.documentIdentity||
       document.documentSnapshot==null||previous.documentSnapshot!==document.documentSnapshot||
       previous.catalogProof||previous.documentPosition!==undefined||document.objects.length!==rows.length||
       document.objects[index]?.index!==index||numberFreshness!=='snapshot'||document.numberingRefreshNeeded)return false;
    // Keep pending thumbnail invalidations in this generation as well.
    current=document;
    dirty.add(index);
    return true;
   },
   get pendingThumbnails(){return thumbnails.size>0;},
   invalidate(document,indices,{thumbnail=false}={}){
    if(document!==current)return;
    if(!indices){reset=true;return;}
    const changes=thumbnail?thumbnails:dirty;
    for(const index of indices)changes.add(index);
   },
   invalidateCatalogue(document,start,end){
    if(document!==current)return;
    for(let index=start;index<end;index++)previewDirty.add(index);
   },
   isDirty(document){
    const nextFreshness=document?.numberingRefreshNeeded?'stale':document?.documentLoading||document?.catalogProof?'loading':'snapshot';
    return reset||document!==current||nextFreshness!==numberFreshness||dirty.size>0||previewDirty.size>0||thumbnailsReady();
   },
   snapshot(document){
    const nextFreshness=document?.numberingRefreshNeeded?'stale':document?.documentLoading||document?.catalogProof?'loading':'snapshot';
    // A saved-file directory has per-row catalogue labels. Native's compact
    // loading marker only covers pending/snapshot, so send those labels as-is.
    const enteringCatalogue=document?.savedCatalogue&&!document.numberingRefreshNeeded&&nextFreshness!==numberFreshness;
    const freshnessChanged=nextFreshness!==numberFreshness&&!enteringCatalogue;
    let revealSnapshot;
    if(document!==current){
     thumbnails.clear();
     const sameList=!reset&&document?.documentIdentity&&document.documentIdentity===current?.documentIdentity
      &&document.documentSnapshot!=null&&current.documentSnapshot!=null
      &&(document.documentPosition===undefined||document.savedCatalogue)&&(current.documentPosition===undefined||current.savedCatalogue)
      &&!document.catalogProof&&!current.catalogProof&&Array.isArray(document.objects)&&document.objects.length===rows.length
      &&document.objects.every((object,index)=>object.index===index&&rows[index].id===index);
     const refreshed=sameList&&document.documentSnapshot!==current.documentSnapshot;
     const fullWord=doc=>doc.hasDocumentContext===true&&doc.host!=='powerpoint'&&doc.fileCopyGeneration==null&&!doc.insertion;
     if(sameList&&(!refreshed||fullWord(current)&&fullWord(document))){
      if(refreshed&&canRebind(document))revealSnapshot=String(document.documentSnapshot);
      for(const [index,object] of document.objects.entries()){
       const previous=rows[index],next=row(object,document,numberFreshness);
       const expected=revealSnapshot&&previous.revealToken
        ?revealSnapshot+previous.revealToken.slice(String(current.documentSnapshot).length):previous.revealToken;
       if(!sameRow(previous,next,expected))dirty.add(index);
       else if(expected!==previous.revealToken)rows[index]=next;
      }
     }else reset=true;
     current=document;
    }
    if(enteringCatalogue&&!reset)for(const item of rows)if(item.numberStatus!=='catalogue')dirty.add(item.id);
    // A key can land between the image reply and the next bridge frame.
    // Only delay thumbnails. Edits and explicit list changes remain immediate.
    if(reset)thumbnails.clear();
    else if(thumbnailsReady()){
     for(const index of thumbnails)dirty.add(index);
     thumbnails.clear();
    }
    let delta=null;
    if(reset){rows=rowsFor(document,nextFreshness);epoch++;revision=1;delta={generation:origin+':'+epoch,baseRevision:0,revision,reset:rows};reset=false;dirty.clear();previewDirty.clear();}
    else if(freshnessChanged||dirty.size||previewDirty.size||revealSnapshot){
     if(freshnessChanged)rows=rows.map(item=>{
      const status=numberStatus(nextFreshness,item.numberText);
      return item.numberStatus===status?item:{...item,numberStatus:status};
     });
     const upserts=[];
     for(const index of dirty){
      const object=document?.objects[index];if(!object)continue;
      const id=document.catalogProof?document.documentPosition:object.index,next=row(object,document,nextFreshness,id);
      const position=rows[index]?.id===id?index:rows.findIndex(item=>item.id===id);
      upserts.push(rowPatch(rows[position],next));
      if(position>=0)rows[position]=next;else rows.push(next);
     }
     dirty.clear();
     for(const index of previewDirty){
      const next=catalogueRow(document,nextFreshness,index),previous=rows[index];
      if(previous&&sameRow(previous,next,previous.revealToken))continue;
      rows[index]=next;upserts.push(rowPatch(previous,next));
     }
     previewDirty.clear();
     if(freshnessChanged||upserts.length||revealSnapshot)delta={generation:origin+':'+epoch,baseRevision:revision,revision:++revision,
      ...(revealSnapshot?{revealSnapshot}:{}),
      ...(freshnessChanged?{numberFreshness:nextFreshness}:{}),...(upserts.length?{upserts}:{})};
    }
    numberFreshness=nextFreshness;
    return {objects:rows,delta};
   }
  };
 };
})(typeof window==='undefined'?globalThis:window);
