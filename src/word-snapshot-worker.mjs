import {parentPort} from 'node:worker_threads';
import {inflateRaw} from 'node:zlib';
import {promisify} from 'node:util';
import {performance} from 'node:perf_hooks';
import {inspectFlatOpcWordCatalogue,MAX_FLAT_OPC_BYTES,fromFlatOpc} from './document.mjs';
import {inspectWordSnapshot} from './word-snapshot.mjs';
import {combineWordSnapshotParts} from './word-snapshot-parts.mjs';
import {MAX_COMPRESSED_CATALOGUE_PAGE_BYTES} from './word-catalogue-limits.mjs';
import {formulaMessages} from './formula-diagnostics.mjs';

const inflate=promisify(inflateRaw);

async function readCatalogueXml({cataloguePart,compressed}){
 if(!compressed)return cataloguePart;
 const packed=Buffer.from(cataloguePart,'base64');
 let expanded;
 try{
  if(!packed.length||packed.length>MAX_COMPRESSED_CATALOGUE_PAGE_BYTES||packed.toString('base64')!==cataloguePart)throw Error('Invalid Word catalogue encoding');
  expanded=await inflate(packed,{maxOutputLength:MAX_COMPRESSED_CATALOGUE_PAGE_BYTES});
  return new TextDecoder('utf-8',{fatal:true}).decode(expanded);
 }catch{throw Error('Invalid or oversized compressed Word catalogue part');}
 finally{packed.fill(0);expanded?.fill(0);}
}

async function readParts(encoded){
 const packed=Buffer.from(encoded,'base64');
 let expanded;
 try{
  if(!packed.length||packed.length>34_000_000||packed.toString('base64')!==encoded)throw Error('Invalid compressed Word document context');
  let json;
  try{
   expanded=await inflate(packed,{maxOutputLength:MAX_FLAT_OPC_BYTES});
   json=new TextDecoder('utf-8',{fatal:true}).decode(expanded);
  }catch{throw Error('Invalid or oversized compressed Word document context');}
  try{return JSON.parse(json);}catch{throw Error('Invalid Word snapshot parts');}
 }finally{packed.fill(0);expanded?.fill(0);}
}

async function build(workerData){
 if(workerData.cataloguePart!==undefined){
  const {objects}=await inspectFlatOpcWordCatalogue(await readCatalogueXml(workerData));
  parentPort.postMessage({rows:objects.map(({nativeSha256,latex,previewLatex,previewIssue,numberText})=>{
   const source=latex??previewLatex,copyable=source?.length<=4096;
   return {nativeSha256,latex:copyable?source:null,
    numberText:numberText?.trim().length<=128?numberText.trim()||null:null,
    ...previewIssue?{formulaMessages:formulaMessages(previewIssue,{readOnly:true,copyable})}:{}};
  })});
  return;
 }
 const started=performance.now();
 const bytes=workerData.bytes?Buffer.from(workerData.bytes.buffer,workerData.bytes.byteOffset,workerData.bytes.byteLength)
  :workerData.xml!==undefined?await fromFlatOpc(workerData.xml,{wordSnapshot:true})
  :await combineWordSnapshotParts(await readParts(workerData.parts));
 const inspectStarted=performance.now();
 try{
  const result=await inspectWordSnapshot(bytes);
  const transfer=[result.projection.buffer];
  if(!workerData.bytes){
   result.bytes=Buffer.allocUnsafeSlow(bytes.length);
   bytes.copy(result.bytes);
   transfer.push(result.bytes.buffer);
  }
  parentPort.postMessage({...result,conversionMs:inspectStarted-started,inspectMs:performance.now()-inspectStarted},transfer);
 }finally{bytes.fill(0);}
}

// The parent sends one request at a time. No page, document or session data
// lives in module scope, and an aborted job terminates its own worker.
parentPort.on('message',data=>build(data).catch(error=>parentPort.postMessage({error:error.message})));
