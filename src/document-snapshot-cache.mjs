import {createRequire} from 'node:module';
import {readDocxFile} from './bounded-input.mjs';
import {lstat,stat} from 'node:fs/promises';
import {serialize,deserialize} from 'node:v8';

const OBJECT_FIELDS=['index','path','part','mainDocument','progId','ole','latex','previewLatex','previewIssue','previewError','parseError','layout','directoryLayout','directoryReferenceCount','typography','typographyError','ruler','nativeSha256','characters','application','imagePath','wordPreview'];
const require=createRequire(import.meta.url);
export const digest=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex');
const identity=info=>[info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':');
const privateRead={noFollow:true};
async function privateFileInfo(path,label){
 const info=await lstat(path,{bigint:true});
 if(info.isSymbolicLink()||!info.isFile())throw Error(`Word snapshot ${label} is unsafe`);
 return info;
}
export const fileIdentity=async(path,wordBound=false)=>identity(wordBound?await privateFileInfo(path,'DOCX'):await stat(path,{bigint:true}));

// Copy only data, never nodes, ZIP objects or references to their backing buffers.
function copyData(value){
 if(value===null||value===undefined||typeof value==='string'||typeof value==='boolean'||typeof value==='number')return value;
 if(Buffer.isBuffer(value))return Buffer.from(value);
 if(Array.isArray(value))return value.map(copyData);
 if(typeof value==='object'&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null)){
  return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,copyData(item)]));
 }
 throw Error('Document snapshot contains unsupported data');
}

export function projectDocumentSnapshot(document,typographyPreset){
 return {
  objects:document.objects.map(object=>Object.fromEntries(OBJECT_FIELDS.filter(key=>object[key]!==undefined).map(key=>[key,copyData(object[key])]))),
  numberFormat:copyData(document.numberFormat),numberingRevision:copyData(document.numberingRevision),
  hasLegacyNumbering:document.hasLegacyNumbering===true,
  typographyPreset:copyData(typographyPreset),
  ...document.ommlCount!==undefined?{ommlCount:document.ommlCount}:{},
 };
}

// The local service and the desktop run in different Node processes. Only the
// service writes this private companion file. Its digest comes from native-read,
// independently of the digest of the staged DOCX. Never accept a path from it.
export function encodeWordProjection(document,contentHash){
 // Unlike JSON, this preserves optional character fields, Buffers and numeric
 // geometry exactly. Both processes use the same bundled Node runtime.
 return serialize({contentHash,document});
}
async function readWordProjection(path){
 const projection=path+'.snapshot';
 await privateFileInfo(projection,'projection');
 // Also reject a link swapped in between lstat and open.
 return readDocxFile(projection,privateRead);
}
function decodeWordProjection(bytes,contentHash){
 const data=deserialize(bytes);
 if(data.contentHash!==contentHash)throw Error('Word snapshot projection belongs to another document');
 // Deserialized Buffer views can alias the wire buffer wiped after the read.
 for(const object of data.document.objects)object.ole=Buffer.from(object.ole);
 return data.document;
}

// This is an accounting estimate for retained data, not a V8 heap measurement.
// Includes approximate per-object/array/key overhead and UTF-16 string storage.
export function estimateSnapshotBytes(value){
 if(value===null||value===undefined)return 0;
 if(typeof value==='string')return 16+2*value.length;
 if(typeof value==='number'||typeof value==='boolean')return 8;
 if(Buffer.isBuffer(value))return 64+value.length;
 if(Array.isArray(value))return 32+value.reduce((sum,item)=>sum+8+estimateSnapshotBytes(item),0);
 if(typeof value==='object'){
  // Count the property and its string key without allocating a [key, value]
  // array for every field of every character in a long document.
  let size=48;
  for(const key in value)if(Object.hasOwn(value,key))size+=32+2*key.length+estimateSnapshotBytes(value[key]);
  return size;
 }
 throw Error('Cannot account for snapshot data');
}

// inspect(bytes) returns inspectDocx's result; readTypographyPreset receives it.
// extractPreviews(bytes, paths) returns caller-defined previews and must not retain bytes.
export function createDocumentSnapshotCache({inspect,readTypographyPreset=async()=>null,extractPreviews,maxBytes=64*1024*1024,maxEntries=4,maxFiles=32,maxPreviewBytes=8*1024*1024,maxPreviewEntries=128}={}){
 if(typeof inspect!=='function')throw TypeError('inspect is required');
 if([maxBytes,maxEntries,maxFiles,maxPreviewBytes,maxPreviewEntries].some(value=>!Number.isSafeInteger(value)||value<0))throw TypeError('Invalid cache limits');
 const entries=new Map(),files=new Map(),pendingPaths=new Map(),pendingContent=new Map(),previews=new Map(),pendingPreviews=new Map();
 let retainedBytes=0,hits=0,misses=0,previewRetainedBytes=0,previewHits=0,previewMisses=0;
 const touch=(key,entry)=>{entries.delete(key);entries.set(key,entry);};
 const rememberFile=(path,id,key,wordBound,projectionSha256)=>{
  const previous=files.get(path);
  if(previous?.id===id&&previous.key===key){
   projectionSha256??=previous.projectionSha256;
   wordBound||=previous.wordBound;
  }
  files.delete(path);files.set(path,{id,key,wordBound,projectionSha256});
  while(files.size>maxFiles)files.delete(files.keys().next().value);
 };
 const evict=()=>{
  while(entries.size>maxEntries||retainedBytes>maxBytes){const key=entries.keys().next().value;retainedBytes-=entries.get(key).size;entries.delete(key);}
 };
 async function readStable(path,id,wordBound){
  const bytes=await readDocxFile(path,wordBound?privateRead:undefined);
  if(await fileIdentity(path,wordBound)!==id)throw Error('Document changed while reading');
  return bytes;
 }
 async function parse(bytes,key,{checkpoint,projection,contentHash}){
  let entry=entries.get(key);
  if(entry){hits++;touch(key,entry);return entry.document;}
  let promise=pendingContent.get(key);
  if(!promise){
   misses++;
   promise=(async()=>{
    let document;
    if(projection)document=decodeWordProjection(projection,contentHash);
    else{
     const inspected=await inspect(bytes,{checkpoint});
     let preset;try{preset=await readTypographyPreset(inspected);}catch{preset=null;}
     document=projectDocumentSnapshot(inspected,preset);
    }
    const size=estimateSnapshotBytes(document);
    if(size<=maxBytes&&maxEntries>0){entry={document,size,contentHash};entries.set(key,entry);retainedBytes+=size;evict();}
    return document;
   })();
   pendingContent.set(key,promise);
   promise.finally(()=>{if(pendingContent.get(key)===promise)pendingContent.delete(key);}).catch(()=>{});
  }
  const document=await promise;
  entry=entries.get(key);if(entry)touch(key,entry);
  return document;
 }
 async function get(path,{checkpoint,binding,preferWordProjection=false}={}){
  // Only an editor preview may borrow this stage's previously verified binding.
  // Ordinary file reads and writes must never pick up a private projection.
  if(!binding&&preferWordProjection){
   const known=files.get(path);
   if(known?.projectionSha256)binding={sourceSha256:known.key,projectionSha256:known.projectionSha256};
  }
  const expected=binding?.sourceSha256??binding?.savedSha256;
  const check=key=>{
   if(expected!=null&&key!==expected)throw Error('Word 保存目标已变化，请重新打开文档');
  };
  const wordBound=Boolean(binding),id=await fileIdentity(path,wordBound),previous=files.get(path);
  const projectionSha256=expected&&binding?.projectionSha256;
  const cacheKey=hash=>projectionSha256?JSON.stringify([hash,projectionSha256]):hash;
  if(previous?.id===id){
   check(previous.key);
   const key=cacheKey(previous.key),entry=(!projectionSha256||projectionSha256===previous.projectionSha256)&&entries.get(key);
   if(entry){hits++;touch(key,entry);rememberFile(path,id,previous.key,wordBound);return {document:entry.document,contentHash:previous.key};}
  }
  // Private reads may not follow a file-copy symlink. Callers share only
  // the bytes and calculated digests, never their validation result.
  const inflightKey=JSON.stringify([path,id,wordBound]);
  let pending=pendingPaths.get(inflightKey);
  if(!pending){
   pending={read:readStable(path,id,wordBound).then(bytes=>({bytes,contentHash:digest(bytes)})),users:0};
   pendingPaths.set(inflightKey,pending);
  }
  pending.users++;
  try{
   const {bytes,contentHash}=await pending.read;
   check(contentHash);
   // Every new path/identity must prove BOTH digests before it can reuse an
   // already decoded projection. Share the read, never a caller's expectation.
   if(projectionSha256){
    pending.projectionRead??=readWordProjection(path).then(data=>{
     pending.projection=data;
     return digest(data);
    });
    if(await pending.projectionRead!==projectionSha256)throw Error('Word snapshot projection changed while reading');
   }
   const document=await parse(bytes,cacheKey(contentHash),{checkpoint,projection:projectionSha256?pending.projection:null,contentHash});
   if(await fileIdentity(path,wordBound)!==id)throw Error('Document changed while inspecting');
   rememberFile(path,id,contentHash,wordBound,projectionSha256);
   return {document,contentHash};
  }finally{
   if(!--pending.users){pending.projection?.fill(0);pendingPaths.delete(inflightKey);}
  }
 }
 function contentKey(hash){
  if(entries.has(hash))return hash;
  for(const [key,entry] of entries)if(entry.contentHash===hash)return key;
 }
 function getContent(hash){
  const key=contentKey(hash),entry=entries.get(key);
  if(!entry)return null;
  hits++;touch(key,entry);
  return entry.document;
 }
 // Ordered paths form the key: extractors may return positional results, and
 // changing order or removing duplicates would change the caller's contract.
 const previewKey=(hash,paths)=>typeof hash==='string'&&paths.every(path=>typeof path==='string')?JSON.stringify([hash,paths]):null;
 const previewHit=key=>{
  const entry=key===null?undefined:previews.get(key);
  if(!entry)return null;
  previews.delete(key);previews.set(key,entry);previewHits++;
  return {value:copyData(entry.value)};
 };
 const rememberPreview=(key,value)=>{
  if(key===null||maxPreviewEntries===0)return;
  let copy,size;
  // Unknown/custom return types retain their original contract and simply do
  // not enter this cache. Only independently copyable data can be retained.
  try{copy=copyData(value);size=estimateSnapshotBytes(key)+estimateSnapshotBytes(copy);}catch{return;}
  if(size>maxPreviewBytes)return;
  const old=previews.get(key);if(old){previewRetainedBytes-=old.size;previews.delete(key);}
  previews.set(key,{value:copy,size});previewRetainedBytes+=size;
  while(previews.size>maxPreviewEntries||previewRetainedBytes>maxPreviewBytes){const first=previews.keys().next().value;previewRetainedBytes-=previews.get(first).size;previews.delete(first);}
 };
 async function getStoredPreviews(path,contentHash,imagePaths,binding){
  if(typeof extractPreviews!=='function')throw Error('Preview extraction is unavailable');
  if(!Array.isArray(imagePaths))throw TypeError('imagePaths must be an array');
  const paths=imagePaths.slice();
  const wordBound=Boolean(binding),id=await fileIdentity(path,wordBound),key=previewKey(contentHash,paths),known=files.get(path);
  // Cached results are usable only when this exact path identity was already
  // bound to the content hash by a stable, hashed read.
  async function verifiedBytes(){
   const bytes=await readStable(path,id,wordBound);
   if(digest(bytes)!==contentHash)throw Error('Document changed before reading previews');
   rememberFile(path,id,contentHash,wordBound);
   return bytes;
  }
  // Only previously verified identities can skip the read when joining work.
  const bytes=known?.id===id&&known.key===contentHash?null:await verifiedBytes();
  const cached=previewHit(key);if(cached)return cached.value;
  const verify=async()=>{
   if(await fileIdentity(path,wordBound)!==id)throw Error('Document changed while reading previews');
  };
  const extract=async()=>{
   previewMisses++;
   const result=await extractPreviews(bytes??await verifiedBytes(),paths);
   await verify();
   rememberPreview(key,result);
   return result;
  };
  if(key===null)return extract();
  const pending=pendingPreviews.get(key);
  if(pending){
   const result=await pending;
   // Clone before yielding to file I/O, while the producer cannot mutate it.
   let copy;
   try{copy=copyData(result);}catch{return extract();}
   await verify();
   return copy;
  }
  const work=extract();
  pendingPreviews.set(key,work);
  try{return await work;}
  finally{pendingPreviews.delete(key);}
 }
 async function getStoredPreviewsForContent(contentHash,imagePaths){
  // The background job has a bound digest, not an arbitrary path. An
  // expired private Word stage may be gone, or a file copy may be replaced.
  for(const [path,entry] of [...files].reverse()){
   if(entry.key!==contentHash)continue;
   try{return await getStoredPreviews(path,contentHash,imagePaths,entry.wordBound);}
   catch{/* Try another known path for this same immutable content. */}
  }
  return null;
 }
 return {get,getContent,getStoredPreviews,getStoredPreviewsForContent,hasContent:key=>contentKey(key)!==undefined,stats:()=>({entries:entries.size,files:files.size,retainedBytes,hits,misses,pendingPaths:pendingPaths.size,pendingContent:pendingContent.size,pendingPreviews:pendingPreviews.size,previewEntries:previews.size,previewRetainedBytes,previewHits,previewMisses})};
}
