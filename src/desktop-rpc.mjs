import {access,chmod,mkdtemp,realpath,rename,rm,stat,writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {isMainModule} from './cli-entry.mjs';
import {readBoundedFile,readDocxFile} from './bounded-input.mjs';
import {checkFontGeneration,withFontGeneration} from './render-transaction.mjs';
import {syncFontGeneration,onFontGenerationChange} from './user-fonts.mjs';
import {Readable} from 'node:stream';
import {ByteCache,maxStoredPreviewBytes,previewDataUrl,storedPreviewType} from './preview-images.mjs';
import {createRenderScheduler} from './render-scheduler.mjs';
import {cachedSave,insertionKey,interruptPrewarm,noteRenderHit,observeReceipt,placementKey,
 prewarmSave,rememberCompiled,saveKey,savedBinding,savedKey,stageUndo,verifiedUndo} from './word-save-cache.mjs';
import {createDocumentSnapshotCache,digest as hash} from './document-snapshot-cache.mjs';
import {assertEditableFormula,formulaIssue,formulaMessages,formulaRPCError} from './formula-diagnostics.mjs';

const draftBases=new ByteCache(4,10*1024*1024);
let draftStore;
// Keep control and status RPCs independent of the editor, ZIP and font stacks.
const inspectDocx=async(...args)=>(await import('./document.mjs')).inspectDocx(...args);
const createDocx=async(...args)=>(await import('./document.mjs')).createDocx(...args);
const renderNative=async(...args)=>(await import('./font-renderer.mjs')).renderNative(...args);
const nativePdf=async(...args)=>(await import('./font-renderer.mjs')).nativePdf(...args);
// The inspector and control requests must not initialize the font helper.
async function prepareFonts(patch){
 if(patch?.styles)await (await import('./typography-native.mjs')).prepareTypographyFonts(patch);
}
function desktopError(error,action){
 if(error.presetMessages)return {error:error.presetMessages.zh,formulaMessages:error.presetMessages};
 return formulaRPCError(error,action);
}
const thumbnailSize={maxWidth:640,maxHeight:240};
const wordRenderLayout=(object,partial)=>partial?{...object?.wordPreview,pendingOwnerCapture:true}:object?.wordPreview;
async function originalWordPreview(object,wordLayout,previous){
 if(previous?.preview&&previous.placement===placementKey(wordLayout,previous.compactInline))return previous.preview;
 const {compactInlineForEdit}=await import('./document.mjs');
 const compactInline=await compactInlineForEdit(object);
 return nativePdf(object.ole,{forWord:true,compactInline,wordLayout,thumbnail:thumbnailSize});
}
function warmEditedWordFormula(execution,payload,ole,source,key,previous){
 if(!rememberCompiled(key,ole))return;
 const {selection,captureUndo,compactInline:preference}=payload;
 // Retain only the selected row while the idle callback is pending.
 const {ole:original,layout,wordPreview}=source;
 const object={ole:original,layout,wordPreview};
 prewarmSave(execution,async signal=>{
  const {compactInlineForEdit}=await import('./document.mjs');
  const wordLayout=wordRenderLayout(object,selection);
  const compactInline=await compactInlineForEdit(object,preference);
  const placement=placementKey(wordLayout,compactInline);
  const preview=await nativePdf(ole,{forWord:true,wordLayout,compactInline,thumbnail:thumbnailSize,signal});
  const beforePreview=captureUndo?await originalWordPreview(object,wordLayout,previous).catch(()=>null):null;
  return {key,entry:{ole,placement,preview,beforePreview,compactInline,wordLayout}};
 });
}
function warmInsertedWordFormula(execution,payload,ole){
 if(!payload.wordInsertion||typeof payload.input!=='string')return;
 prewarmSave(execution,async signal=>{
  const sourceSha256=hash(await readDocxFile(payload.input,{noFollow:true}));
  const key=saveKey(payload,sourceSha256,0,null,'insert');
  signal.throwIfAborted();
  const compactInline=payload.compactInline===true;
  const preview=await nativePdf(ole,{forWord:true,compactInline,thumbnail:thumbnailSize,signal});
  const entry={ole,preview,compactInline};
  if(payload.layout){
   const layout=await insertionLayout(payload.layout,payload.layout);
   entry.layout=insertionKey(layout,false);
   entry.docx=await insertionFragment(ole,layout,false,compactInline);
  }
  return {key,entry};
 });
}
function insertionFragment(ole,layout,initializeContext,compactInline){
 return createDocx([{ole,layout}],{fragment:true,initializeContext,numberingFamily:'mathtype',insertionBody:true,compactInline});
}
// The desktop worker's frame limit is 48 MB including catalogue metadata.
// Count final data URLs per row, including repeated package parts.
const maxResponseImageBytes=8_000_000;
// The existing completion wire requires a single-page PDF and positive extents.
// For existingRevision, the helper validates that envelope but preserves the
// live preview and its size. Use a fixed 1 pt placeholder to keep older helpers
// compatible without invoking PDF rendering or applying Word layout limits.
const numberOnlyPreview={width:35,height:35,pdf:Buffer.from(`%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1 1] /Resources <<>> /Contents 4 0 R >>
endobj
4 0 obj
<< /Length 0 >>
stream
endstream
endobj
xref
0 5
0000000000 65535 f\x20
0000000009 00000 n\x20
0000000058 00000 n\x20
0000000115 00000 n\x20
0000000214 00000 n\x20
trailer
<< /Size 5 /Root 1 0 R >>
startxref
262
%%EOF
`,'ascii').toString('base64')};

async function renderFormulaPreview(operation){
 try{return await operation();}
 catch(error){if(error.name==='AbortError')throw error;throw Object.assign(Error('Equation preview could not be generated',{cause:error}),formulaIssue(error,'native-preview'),{previewFailure:true});}
}

async function checkCopyDestination(input,output){
 const message='请另存为副本，保留原始 Word 文档';
 if(input===output)throw Error(message);
 const original=await stat(input,{bigint:true});
 const destination=await stat(output,{bigint:true}).catch(error=>{
  if(error.code==='ENOENT')return null;
  throw error;
 });
 if(destination&&original.dev===destination.dev&&original.ino===destination.ino)throw Error(message);
 return destination;
}

async function documentCopyPath(input,path){
 const output=await realpath(path).catch(error=>{
  if(error.code==='ENOENT')return resolve(path);
  throw error;
 });
 await checkCopyDestination(input,output);
 return output;
}

async function writeDocumentCopy(input,output,bytes){
 const directory=await mkdtemp(join(dirname(output),'.equationlab-copy-'));
 try{
  const staged=join(directory,'copy.docx');
  await writeFile(staged,bytes);
  const destination=input?await checkCopyDestination(input,output):await stat(output,{bigint:true}).catch(error=>{if(error.code!=='ENOENT')throw error;});
  if(destination?.isFile()){
   await access(output,constants.W_OK);
   await chmod(staged,Number(destination.mode&0o777n));
  }
  // Replace the directory entry without writing into a hard link created
  // after the check. Keep an existing destination intact until publication.
  checkFontGeneration();
  await rename(staged,output);
 }finally{await rm(directory,{recursive:true,force:true}).catch(()=>{});}
}

async function storedImage(entry,type){
 try{
  const chunks=[];
  let length=0;
  for await(const chunk of Readable.wrap(entry.nodeStream('nodebuffer'))){
   length+=chunk.length;
   if(length>maxStoredPreviewBytes)return null;
   chunks.push(chunk);
  }
  return (await import('./font-renderer.mjs')).storedPreviewDataUrl(Buffer.concat(chunks,length),type);
 }catch{return null;}
}

// Word stages immutable snapshots. Parse each snapshot once, including while
// individual sidebar thumbnails are arriving, and reuse identical snapshots
// across OLE activations. Recheck file identity before every reuse.
const documentCache=createDocumentSnapshotCache({
 inspect:(buffer,options)=>inspectDocx(buffer,{...options,wordPreviewLimits:true}),
 readTypographyPreset:async doc=>(await import('./document-typography.mjs')).readTypographyPresetFromPackage(doc),
 extractPreviews:async(bytes,paths)=>{
  const {default:JSZip}=await import('jszip');
  const zip=await JSZip.loadAsync(bytes),images=Object.create(null);
  let remaining=maxResponseImageBytes;
  for(const imagePath of new Set(paths)){
   if(remaining<=0)break;
   const type=storedPreviewType(imagePath),entry=type&&zip.file(imagePath);
   const image=entry?await storedImage(entry,type):null;
   if(image&&image.length>remaining)continue;
   images[imagePath]=image;
   if(image)remaining-=image.length;
  }
  return images;
 }
});
function checkDocumentHash(expected,actual){
 if(expected!==undefined&&expected!==actual)throw Error('源 Word 文件已变更，请重新打开文件副本。');
}
async function readDocument(path,sourceSha256,options){
 const {document,contentHash}=await documentCache.get(path,options);
 checkDocumentHash(sourceSha256,contentHash);
 return document;
}
async function readDocumentBytes(path,sourceSha256){
 const bytes=await readDocxFile(path);
 if(sourceSha256!==undefined)checkDocumentHash(sourceSha256,hash(bytes));
 return bytes;
}
// Content-free diagnostics for offline benchmarks, not a product RPC action.
export function documentSnapshotCacheStats(){return documentCache.stats();}
// Track Word tickets whose edit session ended in this worker so queued
// low-priority thumbnail jobs can abort before calling CoreText.
const endedWordTickets=new Set();
function markWordTicketEnded(ticket){
 if(typeof ticket!=='string'||!ticket)return;
 endedWordTickets.delete(ticket);endedWordTickets.add(ticket);
 while(endedWordTickets.size>256)endedWordTickets.delete(endedWordTickets.keys().next().value);
}
function abortedThumbnailError(message='Word thumbnail snapshot is no longer current'){
 return Object.assign(Error(message),{thumbnailAborted:true});
}
async function verifyWordTicket(ticket){
 try{
  const live=await wordSession('native-read',{ticket,verifyOnly:true});
  if(live.ticket!==ticket)throw Error('Word 会话源数据无效');
  if(live.verified===true&&live.documentContext)return live;
  // Some old hosts ignore the flag and return a full read.
  checkedWordSource(live,ticket);
  return live;
 }catch(error){
  if(error.message!=='Invalid native session request fields')throw error;
  const live=await wordSession('native-read',{ticket});
  checkedWordSource(live,ticket);
  return live;
 }
}
async function verifyWordThumbnailSession(payload,expected=null){
 const {ticket}=payload;
 if(endedWordTickets.has(ticket))throw abortedThumbnailError();
 let session;
 try{
  session=expected?await verifyWordTicket(ticket):await wordSession('native-read',{ticket});
  if(!expected)checkedWordSource(session,ticket);
 }catch(error){throw expected?abortedThumbnailError(error.message):error;}
 if(endedWordTickets.has(ticket))throw abortedThumbnailError();
 const light=session.verified===true;
 // PowerPoint has presentation metadata but no Word document context.
 const doc=light?(expected?.session.host==='powerpoint'?expected.session.document:session.documentContext):session.document;
 const identity=doc?.identity??null,snapshot=doc?.snapshot??null,path=session.document?.path??session.path;
 if(payload.documentIdentity!==undefined&&payload.documentIdentity!==identity||payload.documentSnapshot!==undefined&&payload.documentSnapshot!==snapshot)throw abortedThumbnailError();
 if(expected&&(identity!==expected.identity||snapshot!==expected.snapshot||!light&&path!==expected.path||
    session.stageGeneration!==expected.session.stageGeneration))throw abortedThumbnailError();
 return {session,identity,snapshot,path};
}

// A thumbnail is identified by ALL native bytes, including fonts, sizes,
// spacing and rulers. Never reuse Word's stale image or cache document paths.
const thumbnailCache=new ByteCache(512,16_000_000),pendingThumbnails=new Map();
onFontGenerationChange(()=>{thumbnailCache.clear();pendingThumbnails.clear();});
const backgroundThumbnailJobs=new Map();
function cacheThumbnail(key,image){
 thumbnailCache.set(key,image,2*image.length);
 return image;
}
function canRenderProtectedThumbnail(object){
 return !!object.previewLatex&&['native-extension','native-layout'].includes(object.previewIssue?.code);
}
async function renderNativeThumbnail(object){
 // Recheck after the scheduler wait. A visible request can overtake a
 // background job, or two independently verified batches can overlap.
 const revision=syncFontGeneration(),key=object.nativeSha256;
 const existing=thumbnailCache.get(key)??pendingThumbnails.get(key);
 if(existing)return existing;
 const work=renderNative(object.ole,{...thumbnailSize,allowUnknownExtensions:object.previewIssue?.code==='native-extension'}).then(({png})=>{
  if(revision!==syncFontGeneration())throw abortedThumbnailError();
  return cacheThumbnail(key,previewDataUrl(png));
 });
 if(pendingThumbnails.size<32)pendingThumbnails.set(key,work);
 try{return await work;}
 finally{if(pendingThumbnails.get(key)===work)pendingThumbnails.delete(key);}
}
async function checkedStoredThumbnail(object,sourceSha256){
 if(!storedPreviewType(object.imagePath))return null;
 const images=await documentCache.getStoredPreviewsForContent(sourceSha256,[object.imagePath]);
 return images?.[object.imagePath]??null;
}

async function nativeWordRequest(path,payload,timeoutMs=15000){
 // A lost reply to complete cannot tell us whether Word already received the
 // mutation. Preserve that distinction all the way to the editor.
 let response;
 try{
  response=await fetch('http://127.0.0.1:37952/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(timeoutMs)});
  const result=await response.json();
  if(!response.ok){
   const error=Object.assign(Error(result.error||'Word 会话服务不可用'),{submissionState:'rejected'});
   // The native HTTP error envelope carries the service's message in "error".
   if(path==='native-complete'&&result.error==='SNAPSHOT_UPGRADED')error.code='SNAPSHOT_UPGRADED';
   throw error;
  }
  return result;
 }catch(error){if(path==='native-complete'&&!error.submissionState)error.submissionState='unknown';throw error;}
}
async function wordSession(path,payload){
 if(path==='native-complete')checkFontGeneration();
 if(!/^[a-f0-9]{64}$/.test(payload.ticket||''))throw Error('无效的 Word 编辑会话');
 return nativeWordRequest(path,payload);
}
function checkedWordSource(session,ticket){
 if(session.ticket!==ticket||typeof session.path!=='string'||typeof session.native!=='string'||typeof session.session!=='string')throw Error('Word 会话源数据无效');
}
async function checkedDocumentToolsSource(payload){
 if(typeof payload.input!=='string'||!payload.input)throw Error('请选择文档');
 const input=await realpath(payload.input);
 if(payload.ticket!==undefined){
  const session=await wordSession('native-read',{ticket:payload.ticket});checkedWordSource(session,payload.ticket);
  if(!session.document||session.document.scope||session.document.identity!==payload.documentIdentity||session.document.snapshot!==payload.documentSnapshot||await realpath(session.document.path)!==input)throw Error('Word 文档快照已变化或尚未载入完整，请重新读取');
  return {input,snapshot:input,mainStoryOnly:session.document.mainStoryOnly===true};
 }
 const snapshot=payload.sourceSha256===undefined?input:await readDocumentBytes(input,payload.sourceSha256);
 return {input,snapshot};
}
async function readWordSession(ticket,execution={},initial=false){
 const session=await wordSession('native-read',{ticket});checkedWordSource(session,ticket);
 const insertion=session.insertion===true,powerpoint=session.host==='powerpoint',activeIndex=insertion?null:session.document?.index??0;
 // Preserve the first-read directory contract. The directory is a view of
 // the already checked full snapshot, including the owner's paragraph limits.
 const savedSha256=initial?session.document?.savedSha256:null;
 const savedCatalogue=!!savedSha256&&!documentCache.hasContent(savedSha256);
 const useOptions={...execution,wordMainStoryOnly:true,wordBinding:session.document,...session.document?.identity&&session.document.snapshot!=null?{wordActiveIndex:activeIndex}:{},savedCatalogue};
 const result=await desktopRequest({action:'inspect',payload:{path:session.document?.path??session.path,thumbnails:false}},useOptions);
 if(insertion){
  if(!powerpoint&&(session.document?.index!==-1||!session.layout))throw Error('Word 插入会话源数据无效');
 }else{
  const selected=result.objects[activeIndex],native=Buffer.from(session.native,'base64');
  try{if(!selected||selected.mainDocument!==true||native.length===0||native.toString('base64')!==session.native||selected.nativeSha256!==hash(native))throw Error('Word 文档快照与当前公式不一致，请重新打开公式');}finally{native.fill(0);}
 }
 const documentIdentity=session.document?.identity??null;
 const hasDocumentContext=Boolean(session.document&&!powerpoint&&session.document.path);
 const documentContext=session.documentContext??{state:hasDocumentContext?'available':'missing',reason:hasDocumentContext?'legacy-capture':'not-captured',identity:documentIdentity,snapshot:null,count:hasDocumentContext?result.objects.filter(object=>object.mainDocument===true).length:0,index:hasDocumentContext?activeIndex:null};
 if(session.document?.savedSha256&&result.objects.length!==documentContext.count)throw Error('Word directory count changed while reading');
 return {...result,...session.acknowledgement?{acknowledgement:true}:{},documentNumberingRevision:session.document?.numberingRevision??result.documentNumberingRevision,...insertion&&(session.document?.scope==='insertion'||powerpoint)?{objects:[]}:{},activePath:session.path,activeIndex,documentName:session.document?.name??null,documentIdentity,documentSnapshot:session.document?.snapshot??null,...powerpoint?{host:'powerpoint',...session.document?.requestId?{requestId:session.document.requestId}:{},...session.document?.activationMatch?{activationMatch:session.document.activationMatch}:{},...session.document?.slideId!==undefined?{slideId:session.document.slideId}:{},...session.document?.slideIndex!==undefined?{slideIndex:session.document.slideIndex}:{},...session.document?.shapeId!==undefined?{shapeId:session.document.shapeId}:{},...session.document?.slideWidthPt100!==undefined?{slideWidthPt100:session.document.slideWidthPt100}:{},...session.document?.slideHeightPt100!==undefined?{slideHeightPt100:session.document.slideHeightPt100}:{}}:{},...['selection','insertion'].includes(session.document?.scope)?{documentLoading:true,documentPosition:session.document.position,documentTotal:session.document.count}:{},...savedCatalogue?{savedCatalogue:true,documentLoading:true,documentPosition:activeIndex,documentTotal:documentContext.count}:{},...session.document?.scope==='selection'&&typeof session.catalogProof==='string'?{catalogProof:session.catalogProof,cataloguePreviewAvailable:session.cataloguePreviewAvailable===true}:{},documentContext,hasDocumentContext,wordNumberingSupported:session.numberingSupport===true,wordNumberingContextSupported:session.numberingContextSupport===true,wordNumberingExistingSupported:session.numberingExistingSupport===true&&session.acknowledgement===true,...insertion?{insertion:true,...session.layout?{insertionLayout:session.layout}:{},wordInsertionTargetCheckSupported:session.insertionTargetCheckSupport===true}:{},wordTicket:ticket};
}

async function insertionLayout(value,retained){
 const allowed=new Set(['mode','numberFormat','chapter','section','equation','contextEstablished']);
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!allowed.has(key)))throw Error('Word insertion layout is invalid');
 const modes={'inline':'inline','display':'display','right-numbered':'numbered-right','left-numbered':'numbered-left','numbered-right':'numbered-right','numbered-left':'numbered-left'};
 const mode=modes[value.mode];if(!mode)throw Error('Word insertion layout is invalid');
 if(value.contextEstablished!==undefined&&value.contextEstablished!==retained.contextEstablished)throw Error('Word counter context belongs to the captured insertion session');
 if(value.equation!==undefined&&value.equation!==retained.equation)throw Error('Word insertion layout must retain the captured numbering values');
 for(const key of ['chapter','section'])if(value[key]!==undefined&&(!Number.isSafeInteger(value[key])||value[key]<1||value[key]>32767))throw Error('Invalid Word chapter/section counter');
 const layout={mode,numberFormat:value.numberFormat??retained.numberFormat,chapter:value.chapter??retained.chapter,section:value.section??retained.section,equation:retained.equation};
 if(typeof layout.numberFormat!=='string'||layout.numberFormat.length>128)throw Error('Word insertion layout is invalid');
 (await import('./layout.mjs')).previewNumberFormat(layout.numberFormat,layout);
 return layout;
}
async function insertWordEquation(payload){
 const allowed=new Set(['ticket','session','input','intent','insertion','latex','typography','ruler','layout','compactInline']);
 if(Object.keys(payload).some(key=>!allowed.has(key))||payload.intent!==undefined&&payload.intent!=='insert'||payload.insertion!==undefined&&payload.insertion!==true)throw Error('Word insertion intent is invalid');
 if(payload.compactInline!==undefined&&typeof payload.compactInline!=='boolean')throw Error('Word insertion compactInline is invalid');
 if(payload.session!==undefined&&typeof payload.session!=='string'||typeof payload.input!=='string')throw Error('Word insertion source is invalid');
 if(typeof payload.latex!=='string'||!payload.latex.trim()||payload.latex.length>20000)throw Error('新公式 LaTeX 不能为空且不能超过 20000 个字符');
 const session=await wordSession('native-read',{ticket:payload.ticket});checkedWordSource(session,payload.ticket);
 const powerpoint=session.host==='powerpoint';
 if(session.insertion!==true||!powerpoint&&session.document?.index!==-1)throw Error('Word edit session cannot accept an insertion payload');
 if(payload.session!==undefined&&session.session!==payload.session)throw Error('Word insertion source session does not match');
 let layout=null,changedContext=false;
 if(!powerpoint){
  layout=await insertionLayout(payload.layout,session.layout);
  changedContext=layout.chapter!==session.layout.chapter||layout.section!==session.layout.section||session.numberingContextSupport&&session.layout.contextEstablished===false&&layout.mode.startsWith('numbered-')&&/#[CS]/.test(layout.numberFormat);
  if(changedContext&&!session.numberingContextSupport)throw Error('Word insertion layout must retain the captured numbering values with this plugin; chapter/section changes require the updated plugin');
  if(changedContext&&!layout.mode.startsWith('numbered-'))throw Error('Chapter/section changes require a numbered equation');
  if(changedContext)layout.equation=1;
 }
 const sourcePath=await realpath(session.path),inputPath=await realpath(payload.input);
 if(inputPath!==sourcePath)throw Error('Word 插入源文件不属于当前 Word 会话');
 const {inspectOle,makeNewOle,applyRuler}=await import('./desktop-formula.mjs');
 const sourceBytes=await readDocxFile(sourcePath);
 const {objects}=await inspectDocx(sourceBytes);
 if(objects.length!==1||objects[0].mainDocument!==true||objects[0].parseError)throw Error('Word 插入源必须只包含一个原生公式');
 const expected=Buffer.from(session.native,'base64');let original,same;
 try{original=inspectOle(objects[0].ole).native;same=expected.length>0&&expected.toString('base64')===session.native&&original.equals(expected);}finally{original?.fill(0);expected.fill(0);objects[0].ole.fill(0);}
 if(!same)throw Error('Word 插入会话源公式已变化，已阻止提交');
 await prepareFonts(payload.typography);
 const hot=!powerpoint&&cachedSave(saveKey(payload,hash(sourceBytes),0,null,'insert'));
 const base=hot?Buffer.from(hot.ole):makeNewOle(payload.latex,payload.typography);let ole=base,native,docx;
 try{
  if(!hot)ole=applyRuler(base,{ruler:payload.ruler});
  native=inspectOle(ole).native;
  const useCompactInline=!powerpoint&&layout?.mode==='inline'&&payload.compactInline===true;
  const ready=hot?.preview&&hot.compactInline===useCompactInline;
  const {png,...pdf}=ready?hot.preview:await nativePdf(ole,{forWord:!powerpoint,compactInline:useCompactInline});
  if(ready)noteRenderHit();
  if(powerpoint){
   const result=await wordSession('native-complete',{ticket:payload.ticket,session:session.session,native:native.toString('base64'),...pdf});
   markWordTicketEnded(payload.ticket);
   return {...result,insertion:true,host:'powerpoint',acknowledgement:session.acknowledgement===true};
  }
  const reuse=ready&&hot.docx&&hot.layout===insertionKey(layout,changedContext);
  docx=reuse?Buffer.from(hot.docx):await insertionFragment(ole,layout,changedContext,useCompactInline);
  const result=await wordSession('native-complete',{ticket:payload.ticket,session:session.session,native:native.toString('base64'),...pdf,docx:docx.toString('base64')});
  markWordTicketEnded(payload.ticket);
  return {...result,insertion:true,acknowledgement:session.acknowledgement===true,...reuse?{saveCacheHit:true}:{}};
 }finally{native?.fill(0);docx?.fill(0);ole.fill(0);if(ole!==base)base.fill(0);}
}

const fontActions=new Set(['warmRenderer','validate','preview','editPreview','exportGraphicPreview','exportGraphic','export',
 'inspect','wordSessionRead','wordSessionDocument','wordSessionRebind','wordSessionThumbnails','fileCopyThumbnails',
 'wordDocumentThumbnail','wordSessionSave','wordSessionInsert','save','edit','saveEdit','saveBatch',
 'documentTypographyPreflight','documentTypographyApply','preferencesImport','arrange','draftRestore']);
const previews=new Set(['validate','preview','editPreview','exportGraphicPreview','inspect','wordSessionThumbnails',
 'wordDocumentThumbnail','fileCopyThumbnails','wordSessionDocument','wordSessionRead','wordSessionRebind','draftRestore']);

export async function desktopRequest(request,execution={}){
 execution.signal?.throwIfAborted();
 if(['validate','editPreview','wordSessionSave','wordSessionInsert'].includes(request.action)||request.action==='preview'&&!request.payload?.favoriteThumbnail)interruptPrewarm();
 if(!fontActions.has(request.action))return runRequest(request,execution);
 return withFontGeneration(syncFontGeneration,async()=>{
  const result=await runRequest(request,execution).catch(error=>{
   execution.signal?.throwIfAborted();
   throw error;
  });
  execution.signal?.throwIfAborted();
  if(previews.has(request.action))checkFontGeneration();
  return result;
 });
}

async function assertEdit(object,edit,ruler){
 if(edit.mode==='characters')return (await import('./document.mjs')).assertPreservingEdit(object,ruler);
 assertEditableFormula(object);
}

async function runRequest(request,execution) {
 const {action,payload={}}=request;
 if(action==='ocrProviders')return {...(await import('./formula-ocr.mjs')).ocrProviders(),maxRequestBytes};
 if(action==='ocrRecognize')return (await import('./formula-ocr.mjs')).recognizeFormulaImage(payload,{signal:execution.signal});
 if(action==='warmRenderer'){
  execution.signal?.throwIfAborted();
  const {warmNativeRenderer}=await import('./font-renderer.mjs');
  await warmNativeRenderer({signal:execution.signal});
  return {ok:true,warmed:true};
 }
 if(action==='cancelRender')return {cancelled:execution.cancel?.(payload.requestId)??false};
 if(['userFontsStatus','userFontsSetEnabled','userFontsImport','userFontsClear'].includes(action)){
  const fonts=await import('./user-fonts.mjs');
  if(action==='userFontsStatus')return fonts.inspectUserFonts();
  const result=action==='userFontsImport'?await fonts.importUserFontFiles(payload.paths):
   action==='userFontsSetEnabled'?await fonts.setUserFontsEnabled(payload.enabled):await fonts.clearUserFonts();
  const sync=await fonts.notifyFontReload();
  return sync.reason==='disabled'?result:{...result,sync};
 }
 if(['userPresetsList','userPresetsSave','userPresetsDelete','userPresetsImport','userPresetsExport'].includes(action)){
  return (await import('./user-presets.mjs')).userPresetsRequest(action,payload);
 }
 const drafts=['draftStatus','draftClear','draftSave','draftRestore'].includes(action)
  ?await (draftStore??=import('./draft-store.mjs').then(m=>m.createDraftStore())):null;
 if(action==='draftStatus')return drafts.status(payload.clientId);
 if(action==='draftClear')return drafts.clear(payload.clientId);
 if(action==='draftSave'){
  let baseOle;
  if(payload.source){
   const s=payload.source;
   if(typeof s.path!=='string'||!Number.isSafeInteger(s.index)||s.index<0||!/^([a-f0-9]{64})$/.test(s.nativeSha256||''))throw Error('Invalid draft source');
   const key=JSON.stringify([s.path,s.index,s.nativeSha256]);baseOle=draftBases.get(key);
   if(!baseOle){
    try{const document=await readDocument(s.path),object=document.objects[s.index];if(!object||object.parseError||object.nativeSha256!==s.nativeSha256)throw Error('Draft source changed');baseOle=Buffer.from(object.ole);}
    catch(error){
     // Word may have consumed and removed its temporary snapshot before a
     // replacement worker starts. Reuse only this editor's durable, hash-
     // checked baseline; it grants no Word session or target authority.
     const previous=await drafts.load(payload.clientId);
     if(previous?.baseOle&&hash((await import('./native.mjs')).inspectOle(previous.baseOle).native)===s.nativeSha256)baseOle=previous.baseOle;
     else if(payload.draft?.mode==='rebuild')return drafts.save(payload.clientId,payload.draft);
     else throw error;
    }
    draftBases.set(key,baseOle,baseOle.buffer.byteLength);
   }
  }
  return drafts.save(payload.clientId,payload.draft,baseOle);
 }
 if(action==='draftRestore'){
  await drafts.status(payload.clientId); // validates the new editor identifier
  const record=await drafts.load(payload.id);if(!record)return {available:false};
  let source;
  if(record.baseOle){
   // A new, standalone document owns this baseline. No old Word ticket or
   // document path is restored, and the original file is never reopened.
   const path=await drafts.stage(payload.clientId,await createDocx([{ole:record.baseOle}],{fragment:true}));
   source=await desktopRequest({action:'inspect',payload:{path}});source.documentName='恢复的公式草稿';source.recoveredDraft=true;
  }
  return {draft:record.draft,updatedAt:record.updatedAt,...source?{source}:{}};
 }
 if(action==='documentAudit'||action==='documentReferenceTargets'){
  const {snapshot,mainStoryOnly}=await checkedDocumentToolsSource(payload);
  const {auditDocx,getReferenceTargets}=await import('./document-audit.mjs');
  const report=await auditDocx(snapshot,{mainStoryOnly});
  return action==='documentAudit'?report:getReferenceTargets(report,{query:payload.query});
 }
 if(action==='documentOmmlPreflight'||action==='documentOmmlApply'){
  const dryRun=action==='documentOmmlPreflight';
  if(payload.ticket!==undefined||typeof payload.input!=='string'||!payload.input)throw Error('请选择已保存的 Word 文档');
  if(!dryRun&&(!payload.sourceSha256||!payload.planSha256))throw Error('请重新预检文档');
  const {execute}=await import('./headless-cli.mjs');
  const result=await execute('convert-omml',{
   input:payload.input,direction:payload.direction,dryRun,checkpoint:execution.checkpoint,
   ...!dryRun?{out:payload.output,sourceSha256:payload.sourceSha256,planSha256:payload.planSha256,allowSkipped:true}:{}
  });
  return dryRun?result:{...result,...result.summary,path:result.output};
 }
 if(action==='documentTypographyPreset')return {preset:await (await import('./document-typography.mjs')).readTypographyPreset((await checkedDocumentToolsSource(payload)).snapshot)};
 if(action==='documentTypographyPreflight')return (await import('./document-typography.mjs')).preflightTypography((await checkedDocumentToolsSource(payload)).snapshot,payload.options,{checkpoint:execution.checkpoint});
 if(action==='documentNumberingPreflight')return (await import('./document-numbering-plan.mjs')).preflightNumbering((await checkedDocumentToolsSource(payload)).snapshot,payload.options,{checkpoint:execution.checkpoint});
 if(action==='documentTypographyApply'||action==='documentNumberingApply'){
  const {input,snapshot}=await checkedDocumentToolsSource(payload);
  if(typeof payload.output!=='string'||!payload.output)throw Error('请选择新的副本文件');
  const output=await documentCopyPath(input,payload.output);
  const apply=action==='documentTypographyApply'?(await import('./document-typography.mjs')).applyTypography:(await import('./document-numbering-plan.mjs')).applyNumbering;
  const {report}=await apply(snapshot,payload.plan,{output});
  return report;
 }
 if(action==='wordDocumentOpen')return nativeWordRequest('native-document-request',payload);
 if(action==='wordDocumentStatus')return nativeWordRequest('native-document-status',payload);
 if(action==='wordDocumentCancel')return nativeWordRequest('native-document-cancel',payload);
 if(action==='wordWorkspaceStatus')return nativeWordRequest('native-document-workspace-status',payload);
 if(action==='pptWorkspaceStatus')return nativeWordRequest('ppt-workspace-status',payload??{});
 if(action==='pptDocumentOpen')return nativeWordRequest('ppt-document-open',payload,30000);
 if(action==='pptDocumentThumbnails')return nativeWordRequest('ppt-document-thumbnails',payload,30000);
 if(action==='pptEquationActivate')return nativeWordRequest('ppt-equation-activate',payload,25000);
 if(action==='numberingPreview')return {text:(await import('./layout.mjs')).previewNumberFormat(payload.pattern,payload.values)};
 if(action==='typography-default'){
  const {factoryTypography,TYPOGRAPHY_SPACES,TYPOGRAPHY_EXTRA_SIZES,MATHTYPE_FACTORY_SOURCE}=await import('./desktop-formula.mjs');
  return {profile:factoryTypography(),spaces:TYPOGRAPHY_SPACES,extraSizes:TYPOGRAPHY_EXTRA_SIZES,factorySource:MATHTYPE_FACTORY_SOURCE};
 }
 if(action==='preferencesImport'){
  const {readEqp}=await import('./eqp.mjs');
  const {makeNewOle,readTypography}=await import('./desktop-formula.mjs');
  const text=(await readBoundedFile(payload.path,1024*1024,'EQP input exceeds 1 MiB')).toString('utf8'),parsed=readEqp(text);
  await prepareFonts(parsed.typography);
  const profile=readTypography(makeNewOle('x',{...parsed.typography,spaces:parsed.spaces,extraSizes:parsed.extraSizes}));
  return {profile,originalText:text,unsupported:parsed.unsupported};
 }
 if(action==='preferencesExport'){
  const {writeEqp}=await import('./eqp.mjs');
  const text=writeEqp(payload.typography,payload.originalText);await writeDocumentCopy(null,payload.output,text);return {path:payload.output};
 }
 if(action==='exportGraphic'||action==='exportGraphicPreview'){
  await prepareFonts(payload.typography);
  const {makeNewOle,editExistingFormula,applyRuler}=await import('./desktop-formula.mjs');
  const {exportNativeGraphic}=await import('./font-renderer.mjs');
  const isPreview=action==='exportGraphicPreview';
  const output=isPreview?null:(payload.source?await documentCopyPath(payload.source.path,payload.output):payload.output);
  let ole;
  if(payload.source){const {objects}=await readDocument(payload.source.path,payload.source.sourceSha256),o=objects[payload.source.index];if(!o)throw Error('原公式不存在');await assertEdit(o,payload.source,payload.ruler);ole=editExistingFormula(o.ole,{...payload.source,latex:payload.latex,typography:payload.typography});}
  else {execution.signal?.throwIfAborted();ole=makeNewOle(payload.latex,payload.typography);}
  ole=applyRuler(ole,payload);
  const compactInline=payload.compactInline===true;
  if(isPreview){
   const preview=await renderFormulaPreview(()=>renderNative(ole,{scale:4,compactInline,signal:execution.signal}));
   return {width:preview.width,height:preview.height,depth:preview.depth,png:preview.png.toString('base64')};
  }
  const exported=await renderFormulaPreview(()=>exportNativeGraphic(ole,{
   format:payload.format,
   dpi:payload.dpi??600,
   background:payload.background,
   quality:payload.quality??0.95,
   compactInline,
  }));
  const bytes=exported.bytes;
  await writeDocumentCopy(payload.source?.path,output,bytes);
  return {
   path:payload.output,
   format:exported.format,
   bytes:bytes.length,
   width:exported.width,
   height:exported.height,
   ...(exported.pixelWidth!==undefined?{pixelWidth:exported.pixelWidth,pixelHeight:exported.pixelHeight,dpi:exported.dpi}:{}),
   background:exported.background,
  };
 }
 if(action==='wordSessionRead'){
  if(payload.verifyOnly!==true)return readWordSession(payload.ticket,execution,true);
  const {ticket,documentIdentity,documentSnapshot}=payload;
  const live=await verifyWordTicket(ticket);
  const context=live.documentContext??live.document;
  if(documentIdentity!==undefined&&documentIdentity!==context?.identity||
     documentSnapshot!==undefined&&documentSnapshot!==context?.snapshot)throw Error('Word 文档快照已变化，请重新打开文档');
  return {verified:true,wordTicket:ticket};
 }
 if(action==='wordSessionVerifyInsertion')return wordSession('native-insert-verify',{ticket:payload.ticket});
 if(action==='wordSessionDocument'){
  const status=await wordSession('native-enrich-request',{ticket:payload.ticket,...payload.catalogueCount!==undefined?{catalogueCount:payload.catalogueCount}:{}});
  return status.state==='available'?{state:'available',document:await readWordSession(payload.ticket,execution)}:status;
 }
 if(action==='wordSessionRebind'){
  const status=await wordSession('native-rebind-request',{ticket:payload.ticket,...payload.start===true?{start:true}:{}});
  return status.state==='available'?{state:'available',document:await readWordSession(payload.ticket,execution)}:status;
 }
 if(action==='wordSessionObject'){
  const {ticket,index,documentIdentity,documentSnapshot,nativeSha256}=payload;
  if(!Number.isSafeInteger(index)||index<0||typeof documentIdentity!=='string'||!(Number.isSafeInteger(documentSnapshot)||typeof documentSnapshot==='string')||typeof nativeSha256!=='string'||!/^[a-f0-9]{64}$/.test(nativeSha256))throw Error('Word 公式目标无效');
  const session=await wordSession('native-read',{ticket});checkedWordSource(session,ticket);
  const document=session.document;
  if(!document||document.scope||document.identity!==documentIdentity||document.snapshot!==documentSnapshot)throw Error('Word 文档快照已变化，请重新打开文档');
  const object=(await readDocument(document.path,undefined,{binding:document})).objects[index];
  if(!object?.mainDocument||object.nativeSha256!==nativeSha256)throw Error('Word 公式与文档快照不一致，请重新打开文档');
  return {characters:object.characters,typography:object.typography,ruler:object.ruler??[]};
 }
 if(action==='wordSessionInsert')return insertWordEquation(payload);
 if(action==='wordSessionNavigate'){const result=await wordSession('native-navigate',{ticket:payload.ticket,index:payload.index});markWordTicketEnded(payload.ticket);return result;}
 if(action==='wordSessionThumbnails'){
  if(!Array.isArray(payload.indices)||payload.indices.length>8||payload.indices.some(i=>!Number.isInteger(i)||i<0))throw Error('Invalid thumbnail batch');
  const initial=await verifyWordThumbnailSession(payload);
  let scheduled=0;
  const renderThumbnail=async o=>{
   if(endedWordTickets.has(payload.ticket))throw abortedThumbnailError();
   if(scheduled>0){
    // Yield between thumbnails so pending writes/previews enter the scheduler,
    // and re-verify the live snapshot off-scheduler before drawing the next row.
    await new Promise(resolve=>setImmediate(resolve));
    await verifyWordThumbnailSession(payload,initial);
   }
   scheduled++;
   const run=async()=>{
    if(endedWordTickets.has(payload.ticket))throw abortedThumbnailError();
    if(thumbnailCache.has(o.nativeSha256))return thumbnailCache.get(o.nativeSha256);
    return renderNativeThumbnail(o);
   };
   return execution.scheduleThumbnail?execution.scheduleThumbnail(run):run();
  };
  const result=await desktopRequest({action:'inspect',payload:{path:initial.path,thumbnailIndices:payload.indices,onlyIndices:payload.indices}},{imagesOnly:true,wordMainStoryOnly:true,wordBinding:initial.session.document,snapshotCheckpoint:execution.snapshotCheckpoint,renderThumbnail});
  await verifyWordThumbnailSession(payload,initial);
  return {images:result.objects.map(o=>({index:o.index,image:o.image}))};
 }
 if(action==='wordSessionCancel'){const result=await wordSession('native-cancel',{ticket:payload.ticket});markWordTicketEnded(payload.ticket);return result;}
 if(action==='wordDocumentThumbnailCancel'){
  const job=backgroundThumbnailJobs.get(payload.requestId);
  if(job)job.cancelled=true;
  return {};
 }
 if(action==='wordDocumentThumbnail'){
  const {sourceSha256,index,nativeSha256,requestId}=payload;
  if(!/^[a-f0-9]{64}$/.test(sourceSha256)||nativeSha256!==null&&!/^[a-f0-9]{64}$/.test(nativeSha256)||
     !Number.isSafeInteger(index)||index<0||!Number.isSafeInteger(requestId)||requestId<1||
     backgroundThumbnailJobs.has(requestId))throw Error('Invalid cached thumbnail target');
  const snapshot=documentCache.getContent(sourceSha256);
  if(!snapshot)return {unavailable:true};
  const object=snapshot.objects[index];
  if(!object?.mainDocument||object.nativeSha256!==nativeSha256)return {image:null};
  const job={cancelled:false};backgroundThumbnailJobs.set(requestId,job);
  try{
   const run=async()=>{
    if(job.cancelled)return {cancelled:true};
    const protectedFormula=!!(object.parseError||object.previewError);
    let image=protectedFormula?await checkedStoredThumbnail(object,sourceSha256):null;
    if(!image&&!job.cancelled&&(!protectedFormula||canRenderProtectedThumbnail(object))){
     try{image=thumbnailCache.get(nativeSha256)??await renderNativeThumbnail(object);}
     catch{if(!protectedFormula)image=await checkedStoredThumbnail(object,sourceSha256);}
    }
    return job.cancelled?{cancelled:true}:{image};
   };
   return await (execution.scheduleThumbnail?execution.scheduleThumbnail(run):run());
  }finally{backgroundThumbnailJobs.delete(requestId);}
 }
 if(action==='wordSessionStatus'){
  let waitForAck=payload.waitForAck===true,result;
  try{
   result=await wordSession('native-status',{ticket:payload.ticket,...waitForAck?{waitForAck:true}:{}});
  }catch(error){
   if(!waitForAck||error.message!=='Invalid native session request fields')throw error;
   // A service from an earlier installation only supports polling.
   waitForAck=false;
   result=await wordSession('native-status',{ticket:payload.ticket});
  }
  if(payload.waitForAck===true)result.waitForAck=waitForAck;
  const recovered=observeReceipt(payload.ticket,result);
  if(recovered&&payload.recoverSaveResult===true)result.saveResult=recovered;
  const nativeSha256=result.state==='committed'&&result.change?.nativeSha256;
  // Polls can outlive a font change. A committed edit remains committed
  // even if its optional image has been retired.
  let image;
  if(nativeSha256)try{syncFontGeneration();image=thumbnailCache.get(nativeSha256);}catch{}
  return image?{...result,thumbnail:{nativeSha256,image}}:result;
 }
 if(action==='wordSessionSave'){
  const {inspectOle,applyRuler,editExistingFormula}=await import('./desktop-formula.mjs');
  const {checkedWordNumbering,checkExistingWordNumberingTarget}=await import('./word-numbering.mjs');
  if(payload.compactInline!==undefined&&typeof payload.compactInline!=='boolean')throw Error('Invalid compactInline option');
  const session=await wordSession('native-read',{ticket:payload.ticket});
  checkedWordSource(session,payload.ticket);
  if(session.insertion===true)throw Error('Word insertion sessions cannot save over an existing equation');
  const sourcePath=await realpath(session.path),inputPath=await realpath(payload.input);
  if(inputPath!==sourcePath)throw Error('编辑源文件不属于当前 Word 会话');
  const restoring=payload.undoId!==undefined;
  if(restoring){
   if(!payload.target||session.host==='powerpoint'||!session.acknowledgement||
      ['numbering','latex','ruler','replacements','typography','savedNativeBase64'].some(k=>payload[k]!==undefined))
    throw Error('无法撤销上次更新，请重新打开 Word 核对目标公式。');
  }else if(!['characters','rebuild'].includes(payload.mode))throw Error('未知的 Word 原生编辑模式');
  // Re-read the private owner, including after a preview. Only reuse its
  // inspection when every byte still matches what was already inspected.
  const ownerBytes=await readDocxFile(sourcePath);
  const ownerHash=hash(ownerBytes);
  const {objects}=documentCache.getContent(ownerHash)??await inspectDocx(ownerBytes);
  if(objects.length!==1||payload.index!==undefined&&payload.index!==0)throw Error('Word 编辑会话必须只包含一个原生公式');
  const owner=objects[0];
  if(owner.parseError)throw Error('Word 会话源公式已变化，已阻止写回');
  const original=inspectOle(owner.ole).native,expected=Buffer.from(session.native,'base64');
  let same;try{same=expected.length>0&&expected.toString('base64')===session.native&&original.equals(expected);}finally{original.fill(0);expected.fill(0);}
  if(!same)throw Error('Word 会话源公式已变化，已阻止写回');
  // The staged owner is an artificial single-equation document. Only the
  // bound Word paragraph can establish inline layout for an existing object.
  let o=owner,target;
  if(payload.target!==undefined){
   const value=payload.target;
   if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['index','expectedNativeSha256','documentIdentity'].includes(k))||!Number.isInteger(value.index)||value.index<0||typeof value.expectedNativeSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.expectedNativeSha256)||typeof value.documentIdentity!=='string')throw Error('Word 保存目标无效');
   if(!session.document?.identity||session.document.identity!==value.documentIdentity)throw Error('Word 保存目标不属于当前文档');
   target={index:value.index,expectedNativeSha256:value.expectedNativeSha256,documentIdentity:session.document.identity};
  }
  let numbering;
  if(payload.numbering!==undefined){
   const value=payload.numbering;
   if(!session.numberingSupport||!target)throw Error('Word 编号目标或插件能力无效');
   numbering=checkedWordNumbering(value,{supported:session.numberingSupport,contextSupported:session.numberingContextSupport,existingSupported:session.numberingExistingSupport===true&&session.acknowledgement===true,target});
  }
  const existingNumberOnly=numbering?.existingRevision!==undefined;
  const restore=restoring?verifiedUndo(payload.undoId,target):null;
  if(restore&&(restore.count!==session.documentContext?.count||
     restore.numberingRevision!==session.document.numberingRevision))
   throw Error('Word 公式数量或编号已变化，已阻止撤销。请重新打开文档核对。');
  let bound;
  const index=target?.index??session.document?.position??session.document?.index??0;
  const identity=session.document?.identity;
  if(target&&existingNumberOnly)checkExistingWordNumberingTarget(numbering,session.document,target);
  else if(session.document?.path){
   if(target&&session.document.scope!==undefined)throw Error('Word 文档快照尚未载入完整，已阻止写回');
   bound=await documentCache.get(session.document.path,{binding:session.document});
   const row=bound.document.objects[target?.index??session.document.index];
   if(!row?.mainDocument||row.parseError||row.nativeSha256!==(target?.expectedNativeSha256??owner.nativeSha256))throw Error('Word 保存目标已变化，已阻止写回');
   if(target)o=row;
  }else if(target)throw Error('Word 保存目标已变化，已阻止写回');
  if(target&&o.nativeSha256!==target.expectedNativeSha256)throw Error('Word 保存目标已变化，已阻止写回');
  await assertEdit(o,restore?{mode:'characters'}:payload,payload.ruler);
  const canCapture=!numbering&&session.host!=='powerpoint'&&session.acknowledgement===true&&!!identity&&!!bound;
  const capture=canCapture&&(payload.captureUndo===true||restoring);
  const previous=savedBinding(identity,index,o.nativeSha256);
  let ole,submittedNative,nativeSha256,savedObject,hot;
  if(restore){
   submittedNative=restore.beforeNativeBase64;
   nativeSha256=restore.beforeNativeSha256;
   savedObject=restore.beforeObject;
  }else{
   if(!numbering&&session.host!=='powerpoint'){
    hot=cachedSave(saveKey(payload,bound?.contentHash??ownerHash,target?.index??session.document?.index??0,o.nativeSha256));
    if(!hot&&previous)hot=cachedSave(savedKey(payload,previous));
   }
   if(!hot)await prepareFonts(payload.typography);
   ole=hot?.ole??applyRuler(editExistingFormula(o.ole,payload),payload);
   const inspected=inspectOle(ole);
   try{
    submittedNative=inspected.native.toString('base64');
    nativeSha256=hash(inspected.native);
    if(capture){
     const {characters,readTypography,nativePreservingLatex}=await import('./desktop-formula.mjs');
     const {nativeRuler}=await import('./native.mjs');
     let typography;
     try{typography=readTypography(ole,inspected);}catch{/* Some legacy files have no EQN_PREFS. */}
     savedObject={nativeSha256,latex:nativePreservingLatex(inspected.parsed),typography,
      characters:characters(inspected.parsed),ruler:nativeRuler(inspected.parsed)};
    }
   }finally{inspected.native.fill(0);}
  }
  if(existingNumberOnly&&submittedNative!==session.native)throw Error('仅改编号时不能修改公式内容');
  let receipt,saveCacheHit=false;
  async function prepareCompletion(document){
   const revision=syncFontGeneration();
   const needsThumbnail=session.acknowledgement===true&&(!!document?.identity||session.host==='powerpoint')&&!thumbnailCache.has(nativeSha256);
   let png,preview,binding,record;
   if(existingNumberOnly){
    preview=numberOnlyPreview;
    if(needsThumbnail)png=(await renderNative(owner.ole,thumbnailSize).catch(()=>null))?.png;
   }else{
    let layoutObject=target?o:undefined;
    if(!target&&document?.path){
     const snapshot=document===session.document?bound.document:await readDocument(document.path,undefined,{binding:document});
     layoutObject=snapshot.objects[document.index];
     if(!layoutObject?.mainDocument||layoutObject.parseError||layoutObject.nativeSha256!==owner.nativeSha256)throw Error('Word 保存目标已变化，已阻止写回');
    }
    if(document?.path)binding={renderedDocumentScope:document.scope??'full',renderedDocumentSnapshot:document.snapshot??document.path};
    else if(session.host!=='powerpoint')binding={renderedDocumentScope:'none'};
    const wordLayout=wordRenderLayout(layoutObject,document?.scope==='selection');
    // The legacy auto-detection consults the original frame. Reuse its
    // verdict only for that exact frame and paragraph geometry.
    const sameFrame=hot?.preview&&payload.compactInline===undefined&&
     JSON.stringify(hot.wordLayout)===JSON.stringify(wordLayout);
    const compactInline=sameFrame?hot.compactInline:!restore&&session.host!=='powerpoint'&&!numbering&&
     await (await import('./document.mjs')).compactInlineForEdit(layoutObject,payload.compactInline);
    const placement=placementKey(wordLayout,compactInline);
    const ready=!!hot?.preview&&placement===hot.placement;
    saveCacheHit=ready&&(!capture||!!hot.beforePreview);
    if(ready)noteRenderHit();
    const rendered=restore?restore.beforePreview:ready?hot.preview:
     await nativePdf(ole,{forWord:session.host!=='powerpoint',wordLayout,compactInline,thumbnail:needsThumbnail?thumbnailSize:undefined});
    ({png,...preview}=rendered);
    if(capture){
     const beforeNativeBase64=o.nativeSha256===owner.nativeSha256?session.native:inspectOle(o.ole).native.toString('base64');
     const beforePreview=restore?null:saveCacheHit?hot.beforePreview:
      await originalWordPreview(layoutObject,wordLayout,previous).catch(()=>null);
     const {latex,previewLatex,typography,ruler,characters}=o;
     const beforeObject={latex:latex??previewLatex,nativeSha256:o.nativeSha256,typography,ruler,characters};
     receipt={savedNativeBase64:submittedNative,savedNativeSha256:nativeSha256,savedObject,saveCacheHit,
      ...beforePreview?{beforeNativeBase64,beforeNativeSha256:o.nativeSha256}:{}};
     record={identity,index,generation:revision,restoreId:payload.undoId,
      count:session.documentContext?.count,numberingRevision:document.numberingRevision,
      beforeNativeBase64,beforeObject,beforePreview,beforeNativeSha256:o.nativeSha256,afterNativeSha256:nativeSha256,
      binding:{identity,index,nativeSha256,placement,compactInline,preview:rendered,
       layout:layoutObject.layout,wordPreview:layoutObject.wordPreview}};
    }
   }
   if(png&&revision===syncFontGeneration())cacheThumbnail(nativeSha256,previewDataUrl(png));
   const image=receipt&&thumbnailCache.get(nativeSha256);
   if(image)receipt.thumbnail={nativeSha256,image};
   if(record)stageUndo(payload.ticket,record,receipt);
   return {ticket:payload.ticket,session:session.session,native:submittedNative,...preview,...binding,...target?{target}:{},...numbering?{numbering}:{}};
  }
  const completion=await prepareCompletion(session.document);
  let result;
  try{result=await wordSession('native-complete',completion);}
  catch(error){
   // Only the service's explicit pre-queue rejection permits one more submission.
   const scope=completion.renderedDocumentScope;
   if(error.submissionState!=='rejected'||error.code!=='SNAPSHOT_UPGRADED'||!['selection','none'].includes(scope))throw error;
   const latest=await wordSession('native-read',{ticket:payload.ticket});
   checkedWordSource(latest,payload.ticket);
   const full=latest.document;
   if(latest.session!==session.session||latest.path!==session.path||latest.native!==session.native||
      !full?.path||(full.scope??'full')!=='full'||
      (scope==='selection'&&(full.identity!==session.document.identity||full.index!==session.document.position||
       full.snapshot===session.document.snapshot)))throw Error('Word 保存目标已变化，已阻止写回');
   result=await wordSession('native-complete',await prepareCompletion(full));
  }
  markWordTicketEnded(payload.ticket);
  let pptThumb;
  if(session.host==='powerpoint')try{
   syncFontGeneration();
   const image=thumbnailCache.get(nativeSha256);
   if(image)pptThumb={thumbnail:{nativeSha256,image}};
  }catch{/* Optional preview was retired after the submission. */}
  return {...result,...session.host==='powerpoint'?{host:'powerpoint',nativeSha256,...pptThumb}:{},...session.acknowledgement?{acknowledgement:true}:{},
   ...receipt};
 }
 if(action==='validate') {
  await prepareFonts(payload.typography);
  const {applyRuler,makeNewOle,inspectOle,nativeLatex,characters}=await import('./desktop-formula.mjs');
  execution.signal?.throwIfAborted();
  const ole=applyRuler(makeNewOle(payload.latex,payload.typography),payload),o=inspectOle(ole),latex=nativeLatex(o.parsed);
  const p=await renderFormulaPreview(()=>renderNative(ole,{raster:false,signal:execution.signal}));
  warmInsertedWordFormula(execution,payload,ole);
  return {latex,nativeSha256:hash(o.native),nativeBytes:o.native.length,characters:characters(o.parsed).length,svg:p.svg,warnings:p.warnings};
 }
 if(action==='fileCopyThumbnails'){
  const {path,sourceSha256,indices}=payload;
  if(!/^[a-f0-9]{64}$/.test(sourceSha256)||!Array.isArray(indices))throw Error('Invalid file thumbnail snapshot');
  const result=await desktopRequest({action:'inspect',payload:{path,sourceSha256,onlyIndices:indices}},{...execution,imagesOnly:true});
  return {images:result.objects.map(({index,image})=>({index,image}))};
 }
 if(action==='inspect') {
  const snapshot=await documentCache.get(payload.path,{checkpoint:execution.snapshotCheckpoint,binding:execution.wordBinding});
  const {document:{objects,ommlCount=0,numberFormat,numberingRevision,typographyPreset,hasLegacyNumbering},contentHash}=snapshot;
  checkDocumentHash(payload.sourceSha256,contentHash);
  // Old Word documents commonly carry EMF/WMF previews. Render their real
  // native equation instead of showing LaTeX in the macOS formula sidebar.
  // Serialize CoreText work and reuse identical formula thumbnails per scan.
  const failedThumbnails=new Set();
  const render=execution.renderThumbnail??(o=>{
   const work=()=>renderNativeThumbnail(o);
   return execution.scheduleThumbnail?execution.scheduleThumbnail(work):work();
  });
  const thumbnail=async o=>{
   if(thumbnailCache.has(o.nativeSha256))return thumbnailCache.get(o.nativeSha256);
   if(failedThumbnails.has(o.nativeSha256))throw Error('Thumbnail render previously failed in this scan');
   try{return await render(o);}
   catch(error){if(!error?.thumbnailAborted)failedThumbnails.add(o.nativeSha256);throw error;}
  };
  const mainStoryOnly=execution.wordMainStoryOnly===true;
  let chosen=objects;
  if(payload.onlyIndices!==undefined){
   if(!Array.isArray(payload.onlyIndices)||payload.onlyIndices.length>8||payload.onlyIndices.some(i=>!Number.isInteger(i)||i<0||!objects[i]||mainStoryOnly&&!objects[i].mainDocument))throw Error('Invalid thumbnail indices');
   chosen=[...new Set(payload.onlyIndices)].map(index=>objects[index]);
  }else if(mainStoryOnly)chosen=objects.filter(object=>object.mainDocument);
  const storedPaths=new Map(),protectedPreviews=new Map(),entries=[];
  let remainingImageBytes=maxResponseImageBytes;
  function deliverImage(entry,image){
   if(!image)return;
   if(image.length>remainingImageBytes){entry.imageDeferred=true;return;}
   remainingImageBytes-=image.length;
   entry.image=image;
  }
  for(const o of chosen){
   let image=null,preserveStored=true;
   // Word's cached OLE image can be tiny or retain an old layout. Supported
   // formulas get a fresh native thumbnail; defer that work on session open.
   if(!o.parseError&&!o.previewError&&o.nativeSha256){
    if(payload.thumbnails===false){image=thumbnailCache.get(o.nativeSha256)??null;preserveStored=false;}
    else if(!payload.thumbnailIndices||payload.thumbnailIndices.includes(o.index)){
     try{image=await thumbnail(o);preserveStored=!image;}
     catch(error){if(error?.thumbnailAborted)throw error;/* Lazily preserve the stored preview when rendering fails. */}
    }
   }
   if(preserveStored&&storedPreviewType(o.imagePath))storedPaths.set(o.index,o.imagePath);
   if(o.ole&&o.nativeSha256&&canRenderProtectedThumbnail(o))protectedPreviews.set(o.index,o);
   if(execution.imagesOnly){
    const entry={index:o.index,image:null};
    deliverImage(entry,image);
    entries.push(entry);
    continue;
   }
   const detailsLoaded=execution.wordActiveIndex===undefined||o.index===execution.wordActiveIndex;
   const directory=execution.savedCatalogue&&!detailsLoaded;
   const layout=directory?o.directoryLayout:execution.savedCatalogue&&o.directoryReferenceCount!==undefined
    ?{...o.layout,referenceCount:o.directoryReferenceCount}:o.layout;
   const issue=o.previewIssue;
   let charactersOnly=false;
   if(issue?.code==='native-layout'&&o.ole&&o.previewLatex){
    try{(await import('./document.mjs')).assertPreservingEdit(o);charactersOnly=true;}
    catch{/* A copyable expression alone does not authorize any edits. */}
   }
   const messages=charactersOnly?{
    zh:'结构只读。可用“保留结构”替换字符，或批量调整全局样式。',
    en:'Structure is read-only. Replace characters or apply global typography while preserving the layout.',
   }:issue?formulaMessages(issue,{readOnly:true,copyable:!!o.previewLatex}):null;
   const entry={index:o.index,part:o.part,mainDocument:o.mainDocument===true,path:o.path,progId:o.progId,latex:o.latex??o.previewLatex??null,error:charactersOnly?null:messages?.zh??null,...charactersOnly?{charactersOnly:true}:{},...issue?{formulaIssue:issue,formulaMessages:messages}:{},nativeSha256:o.nativeSha256,application:directory?undefined:o.application,layout,image:null,...detailsLoaded?{characters:o.characters,typography:o.typography,ruler:o.ruler??[]}:{editorDetailsLoaded:false}};
   deliverImage(entry,image);
   entries.push(entry);
  }
  if(storedPaths.size){
   const paths=[...new Set(storedPaths.values())].sort(),images=await documentCache.getStoredPreviews(payload.path,contentHash,paths,execution.wordBinding);
   for(const entry of entries)if(storedPaths.has(entry.index)){
    const path=storedPaths.get(entry.index);
    if(Object.hasOwn(images,path))deliverImage(entry,images[path]);
    else entry.imageDeferred=true;
   }
  }
  // Display rendering can use native geometry that editable LaTeX cannot
  // preserve, or show the known body of an unknown extension. Prefer the
  // host's real picture whenever the snapshot includes one.
  for(const entry of entries){
   const object=protectedPreviews.get(entry.index);
   if(entry.image||entry.imageDeferred||!object)continue;
   if(payload.thumbnails===false)deliverImage(entry,thumbnailCache.get(object.nativeSha256));
   else if(!payload.thumbnailIndices||payload.thumbnailIndices.includes(entry.index)){
    try{deliverImage(entry,await thumbnail(object));}
    catch(error){if(error?.thumbnailAborted)throw error;}
   }
  }
  const documentToolObjects=mainStoryOnly&&!execution.savedCatalogue&&payload.onlyIndices===undefined&&objects.length!==entries.length?objects.map(({index,nativeSha256})=>({index,nativeSha256})):null;
  return {path:payload.path,sourceSha256:contentHash,ommlCount,objects:entries,...documentToolObjects?{documentToolObjects}:{},...mainStoryOnly?{wordHasLegacyNumbering:hasLegacyNumbering}:{},documentNumberFormat:numberFormat,documentNumberingRevision:numberingRevision,documentTypographyPreset:typographyPreset};
 }
 if(action==='export') {
  const {editExistingFormula}=await import('./desktop-formula.mjs');
  if(!Array.isArray(payload.equations)||payload.equations.length<1||payload.equations.length>500)throw Error('需要 1–500 条公式');
  const output=payload.source?await documentCopyPath(payload.source.path,payload.output):payload.output;
  const equations=payload.equations.map(e=>({latex:e.latex,label:e.label||'',typography:e.typography,layout:e.layout,ruler:e.ruler,...e.compactInline!==undefined?{compactInline:e.compactInline===true}:{}}));
  if(payload.source){
   const {objects}=await readDocument(payload.source.path,payload.source.sourceSha256),o=objects[payload.source.index];
   if(!o)throw Error('原公式不存在');
   await assertEdit(o,payload.source,equations[0].ruler);
   const {typography,...first}=equations[0];
   await prepareFonts(typography);
   equations[0]={...first,ole:editExistingFormula(o.ole,{...payload.source,latex:first.latex,typography})};
  }
  const bytes=await createDocx(equations,{fragment:payload.fragment??true,numberingFamily:'mathtype',compactInline:payload.compactInline===true});
  await writeDocumentCopy(payload.source?.path,output,bytes);
  return {path:payload.output,bytes:bytes.length};
 }
 if(action==='editPreview') {
  await prepareFonts(payload.typography);
  const {applyRuler,editExistingFormula,inspectOle,nativePreservingLatex}=await import('./desktop-formula.mjs');
  const edit={...payload,mode:payload.mode==='rebuild'?'rebuild':'characters'};
  let o,key,previous;
  if(payload.savedNativeBase64!==undefined){
   // A consumed ticket's private DOCX has already been removed. Its last
   // confirmed Native stream is a preview source only, never a destination.
   const {savedNativeBase64,sourceSha256,index,documentIdentity}=payload;
   if(payload.input!==undefined||typeof savedNativeBase64!=='string'||!Number.isSafeInteger(index)||index<0)throw Error('无效的 Word 预览来源');
   const bytes=Buffer.from(savedNativeBase64,'base64');
   if(bytes.toString('base64')!==savedNativeBase64||hash(bytes)!==sourceSha256)throw Error('Word 预览来源已变化，请核对公式');
   previous=savedBinding(documentIdentity,index,sourceSha256);
   const {wrapNative,nativeLatex,parseNative}=await import('./native.mjs');
   o={ole:wrapNative(bytes),nativeSha256:sourceSha256,layout:previous?.layout,wordPreview:previous?.wordPreview};
   try{nativeLatex(parseNative(bytes).parsed);}
   catch(error){o.previewIssue=formulaIssue(error,'native-unsupported');o.previewError=error.message;}
   if(previous)key=savedKey(edit,previous);
  }else{
   const {document,contentHash}=await documentCache.get(payload.input,{
    preferWordProjection:payload.previewOnly===true&&payload.sourceSha256===undefined
   });
   checkDocumentHash(payload.sourceSha256,contentHash);
   o=document.objects[payload.index];
   if(!o)throw Error('公式不存在');
   if(payload.captureUndo===true)key=saveKey(edit,contentHash,payload.index,o.nativeSha256);
  }
  await assertEdit(o,edit,payload.ruler);
  execution.signal?.throwIfAborted();
  const updated=applyRuler(editExistingFormula(o.ole,edit),edit),inspected=inspectOle(updated),latex=nativePreservingLatex(inspected.parsed),p=await renderFormulaPreview(()=>renderNative(updated,{raster:false,signal:execution.signal}));
  if(key&&payload.captureUndo===true)warmEditedWordFormula(execution,edit,updated,o,key,previous);
  return {latex,nativeSha256:hash(inspected.native),svg:p.svg,warnings:p.warnings};
 }
 if(action==='edit'||action==='save'||action==='saveEdit'||action==='saveBatch') {
  const {editDocx,editDocxBatch,replaceDocxEquation}=await import('./document.mjs');
  const input=await realpath(payload.input),output=await documentCopyPath(input,payload.output);
  const buffer=await readDocumentBytes(input,payload.sourceSha256);
  if(action==='saveBatch'){
   const {bytes,results}=await editDocxBatch(buffer,payload.edits,{compactInline:payload.compactInline});
   await writeDocumentCopy(input,output,bytes);
   return {path:output,bytes:bytes.length,results};
  }
  const options={typography:payload.typography,ruler:payload.ruler,compactInline:payload.compactInline};
  const bytes=payload.mode==='characters'?await editDocx(buffer,payload.index,payload.replacements,options):await replaceDocxEquation(buffer,payload.index,payload.latex,options);
  const checked=await inspectDocx(bytes),o=checked.objects[payload.index];
  if(!o?.nativeSha256||o.parseError)throw Error('原生公式写回校验失败，未保存');
  await writeDocumentCopy(input,output,bytes);return {path:output,bytes:bytes.length,latex:o.latex??o.previewLatex??null,nativeSha256:o.nativeSha256};
 }
 if(action==='arrange') {
  const input=await realpath(payload.input),output=await documentCopyPath(input,payload.output);
  let bytes=await (await import('./document.mjs')).arrangeDocx(await readDocumentBytes(input,payload.sourceSha256),{indices:payload.indices,layout:payload.layout,defaultNumberingFamily:'mathtype'});
  if(payload.layout?.mode?.startsWith('numbered-')&&payload.layout.numberFormat){
   const plan=await (await import('./document-numbering-plan.mjs')).preflightNumbering(bytes,{scope:'future',numberFormat:payload.layout.numberFormat},{reuseDocument:true});
   bytes=(await (await import('./document-numbering-plan.mjs')).applyNumbering(bytes,plan)).buffer;
  }
  await writeDocumentCopy(input,output,bytes);return {path:output,bytes:bytes.length};
 }
 if(action==='preview') {
  await prepareFonts(payload.typography);
  const {applyRuler,makeNewOle,inspectOle,editExistingFormula}=await import('./desktop-formula.mjs');
  let ole,object,edit,key;
  if(payload.source){
   const {path,index,sourceSha256}=payload.source;
   const {document,contentHash}=await documentCache.get(path);
   checkDocumentHash(sourceSha256,contentHash);
   object=document.objects[index];if(!object)throw Error('原公式不存在');
   await assertEdit(object,payload.source,payload.ruler);
   edit={...payload,replacements:payload.source.replacements,mode:payload.source.mode==='characters'?'characters':'rebuild'};
   ole=editExistingFormula(object.ole,edit);
   if(payload.captureUndo===true)key=saveKey(edit,contentHash,index,object.nativeSha256);
  }else {execution.signal?.throwIfAborted();ole=makeNewOle(payload.latex,payload.typography);}
  ole=applyRuler(ole,payload);
  const p=await renderFormulaPreview(()=>renderNative(ole,{...payload.favoriteThumbnail===true?thumbnailSize:{},signal:execution.signal}));
  if(payload.favoriteThumbnail===true)return {png:p.png.toString('base64')};
  if(object&&payload.captureUndo===true)warmEditedWordFormula(execution,edit,ole,object,key);
  else if(!object)warmInsertedWordFormula(execution,payload,ole);
  return {svg:p.svg,png:p.png.toString('base64'),nativeSha256:hash(inspectOle(ole).native)};
 }
 throw Error('未知操作：'+action);
}

// Leave headroom below the Swift bridge's 48 MB frame limit. An oversized
// result must fail its own request instead of resetting the shared worker.
function writeWorkerReply(reply){
 const json=JSON.stringify(reply);
 const line=Buffer.byteLength(json)<46_000_000?json:JSON.stringify({id:reply.id,ok:false,...formulaRPCError({code:'native-response-limit'}),elapsedMs:reply.elapsedMs});
 process.stdout.write(line+'\n');
}

const maxRequestBytes=5_000_000;
async function* requestLines(input){
 let chunks=[],size=0;
 for await(const bytes of input){
  let start=0;
  while(start<bytes.length){
   const end=bytes.indexOf(10,start),chunk=bytes.subarray(start,end<0?bytes.length:end);
   size+=chunk.length;
   if(size<=maxRequestBytes)chunks.push(chunk);
   if(end<0)break;
   yield size>maxRequestBytes?null:Buffer.concat(chunks,size).toString('utf8');
   chunks=[];size=0;start=end+1;
  }
 }
 if(size)yield size>maxRequestBytes?null:Buffer.concat(chunks,size).toString('utf8');
}

if(await isMainModule(import.meta.url)){
 if(process.argv.includes('--stdio-worker')){
  const rendering=createRenderScheduler();
  const control=new Set(['cancelRender','wordSessionRead','wordSessionVerifyInsertion','wordSessionDocument','wordSessionRebind','wordSessionObject','wordSessionCancel','wordSessionStatus','wordSessionNavigate','wordDocumentOpen','wordDocumentStatus','wordDocumentCancel','wordDocumentThumbnailCancel','wordWorkspaceStatus','pptWorkspaceStatus','pptDocumentOpen','pptDocumentThumbnails','pptEquationActivate','typography-default','numberingPreview','draftStatus','draftSave','draftClear']),inflight=new Set();
  // One app-owned process, no socket/listener. Preserve the existing one-shot
  // protocol for installers and tooling. A rejected request never poisons the
  // next request, and all writes/exports retain the same validation path.
  for await(const line of requestLines(process.stdin)){
   let id,request;const start=performance.now();
   try{if(line===null)throw Error('请求过大');request=JSON.parse(line);id=request.id;if(typeof id!=='string'||id.length>100)throw Error('无效的请求标识');}
   catch(error){process.stdout.write(JSON.stringify({id,ok:false,error:error.message,elapsedMs:performance.now()-start})+'\n');continue;}
   const run=async context=>{try{return {ok:true,data:await desktopRequest(request,context)};}catch(error){return {ok:false,...desktopError(error,request.action),...['wordSessionInsert','wordSessionSave'].includes(request.action)?{submissionState:error.submissionState??'not-submitted'}:{}};}};
   // Status/cancel/open must not wait behind font warmup or thumbnail drawing.
   // Keep writes FIFO while independent editor work can pass a long batch.
   const warm=request.action==='warmRenderer';
   const isPreview=['validate','editPreview','exportGraphicPreview'].includes(request.action)||
    request.action==='preview'&&request.payload?.favoriteThumbnail!==true;
   const interactive=isPreview||warm;
   const isCachedThumbnail=request.action==='wordDocumentThumbnail';
   const isThumbnailBatch=isCachedThumbnail||request.action==='wordSessionThumbnails'||request.action==='fileCopyThumbnails';
   const isFavoriteThumbnail=request.action==='preview'&&request.payload?.favoriteThumbnail===true;
   const key=isPreview&&request.coalescePreview===true&&request.payload?.previewOnly===true?'editor-preview':null;
   // Leave four slots for short control calls, and another four for live
   // previews. Never pause the reader behind a batch or grow a backlog.
   const capacity=control.has(request.action)?32:isPreview?28:24;
   if(inflight.size>=capacity){
    writeWorkerReply({id,ok:false,code:'BUSY',retryable:true,error:'引擎繁忙，请稍后重试',elapsedMs:performance.now()-start});
    continue;
   }
   let timing;
   const execution=control.has(request.action)||isThumbnailBatch||request.action==='ocrProviders'||request.action==='ocrRecognize'?(async()=>{
    const before=performance.now();let lastYield=-Infinity,queuedMs=0;
    const checkpoint=async()=>{if(performance.now()-lastYield>=8){await new Promise(resolve=>setImmediate(resolve));lastYield=performance.now();}};
    const scheduleThumbnail=isThumbnailBatch?task=>rendering.enqueue(task,{priority:isCachedThumbnail&&!request.payload?.visible?3:2,onTiming:value=>{queuedMs+=value.queuedMs;}}):undefined;
    const context=(request.action==='wordSessionDocument'||request.action==='wordSessionRebind')?{snapshotCheckpoint:checkpoint}:isThumbnailBatch?{snapshotCheckpoint:checkpoint,scheduleThumbnail}:undefined;
    const result=await run(request.action==='cancelRender'?{cancel:rendering.cancel}:context);
    const totalMs=performance.now()-before;
    timing={queuedMs,executionMs:Math.max(0,totalMs-queuedMs),elapsedMs:performance.now()-start,outcome:result.ok?'fulfilled':'rejected'};
    return result;
   })():rendering.enqueue(context=>run({...context,scheduler:rendering}),{
    lane:interactive?'interactive':'batch',id:interactive?id:undefined,
    priority:warm?4:isFavoriteThumbnail?2:isPreview?1:0,key:warm?'renderer-warmup':key,
    onTiming:value=>{timing=value;}
   });
   const task=execution.catch(error=>({ok:false,...formulaRPCError(error,request.action)})).then(result=>{
    if(result.superseded||result.cancelled)result={ok:false,cancelled:true,...result};
    writeWorkerReply({id,...result,elapsedMs:performance.now()-start,timing});
   });
   inflight.add(task);task.finally(()=>inflight.delete(task));
  }
  await Promise.all(inflight);
 }else {
  let request;
  try{const chunks=[];let size=0;for await(const c of process.stdin){size+=c.length;if(size>maxRequestBytes)throw Error('请求过大');chunks.push(c);}request=JSON.parse(Buffer.concat(chunks,size).toString('utf8'));const data=await desktopRequest(request);process.stdout.write(JSON.stringify({ok:true,data}));}
  catch(error){process.stdout.write(JSON.stringify({ok:false,...desktopError(error,request?.action)}));process.exitCode=1;}
 }
}
