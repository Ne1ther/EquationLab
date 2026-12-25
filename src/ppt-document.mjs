import JSZip from 'jszip';
import {posix} from 'node:path';
import {DOMParser} from '@xmldom/xmldom';
import {createHash} from 'node:crypto';
import {inspectOle,nativeLatex,nativePreviewLatex} from './native.mjs';
import {publicEquationLatex} from './public-latex.mjs';
import {formulaIssue,formulaMessages} from './formula-diagnostics.mjs';

const NS={
 p:'http://schemas.openxmlformats.org/presentationml/2006/main',
 a:'http://schemas.openxmlformats.org/drawingml/2006/main',
 r:'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
 mc:'http://schemas.openxmlformats.org/markup-compatibility/2006',
 rels:'http://schemas.openxmlformats.org/package/2006/relationships',
};

export const MAX_PPTX_BYTES=128_000_000;
const MAX_PPTX_ENTRIES=4096;
const MAX_XML_BYTES=32_000_000;
const MAX_TOTAL_XML_BYTES=64_000_000;
const MAX_OLE_BYTES=16_000_000;
const MAX_TOTAL_OLE_BYTES=64_000_000;
const MAX_EQUATIONS=1000;

const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

function readEntryBounded(entry,{maxBytes,budget,itemError,totalError}){
 return new Promise((resolve,reject)=>{
  const chunks=[];
  let size=0,done=false;
  const stream=entry.nodeStream('nodebuffer');
  const fail=error=>{
   if(done)return;
   done=true;
   for(const chunk of chunks)chunk.fill(0);
   chunks.length=0;
   stream.removeAllListeners();
   stream.on('error',()=>{});
   stream.pause?.();
   stream.destroy?.();
   reject(error);
  };
  stream.on('data',chunk=>{
   if(done)return;
   // Always copy into an independent Buffer so STORE entries never alias
   // the caller's ZIP ArrayBuffer (which may be zeroed immediately after load).
   const buf=Buffer.from(chunk);
   size+=buf.byteLength;
   budget.used+=buf.byteLength;
   if(size>maxBytes){
    const err=Error(itemError);err.code='PPT_ITEM_LIMIT';
    fail(err);
    return;
   }
   if(budget.used>budget.limit){
    const err=Error(totalError);err.code='PPT_BUDGET_LIMIT';
    fail(err);
    return;
   }
   chunks.push(buf);
  });
  stream.on('error',fail);
  stream.on('end',()=>{
   if(done)return;
   done=true;
   if(chunks.length===0)resolve(Buffer.alloc(0));
   else if(chunks.length===1)resolve(chunks[0]);
   else{
    const joined=Buffer.concat(chunks,size);
    for(const chunk of chunks)chunk.fill(0);
    resolve(joined);
   }
  });
 });
}

function parseXml(text){
 text=text.replace(/^\uFEFF/,'');
 if(Buffer.byteLength(text,'utf8')>MAX_XML_BYTES)throw Error('PowerPoint XML part exceeds size limit');
 if(/<!(?:DOCTYPE|ENTITY)\b/i.test(text))throw Error('PowerPoint XML document type declarations are not allowed');
 const errors=[];
 const doc=new DOMParser({
  onError:(level,msg)=>{if(level==='error'||level==='fatalError')errors.push(msg);},
 }).parseFromString(text,'application/xml');
 if(errors.length)throw Error(errors.join('; '));
 return doc;
}

async function readXmlPart(entry,xmlBudget){
 const bytes=await readEntryBounded(entry,{
  maxBytes:MAX_XML_BYTES,
  budget:xmlBudget,
  itemError:'PowerPoint XML part exceeds size limit',
  totalError:'PowerPoint XML content exceeds size budget',
 });
 try{
  return parseXml(bytes.toString('utf8'));
 }finally{
  bytes.fill(0);
 }
}

function resolvePart(target,source){
 if(typeof target!=='string'||!target||/^[a-z][a-z\d+.-]*:/i.test(target)||target.startsWith('//'))throw Error('Invalid PowerPoint relationship target');
 if(/[\\%?#\x00-\x1f]/.test(target))throw Error('Invalid PowerPoint relationship target');
 // Normalize a relative path so excess parents stay visible. URL resolution
 // silently clamps ../../.. at the root and could bind a different object.
 const resolved=posix.normalize(target.startsWith('/')?target.slice(1):posix.dirname(source)+'/'+target);
 if(!resolved||resolved==='.'||resolved==='..'||resolved.startsWith('../')||resolved.endsWith('/'))throw Error('Invalid PowerPoint package path');
 return resolved;
}

function isInsideFallback(node,stopAt=null){
 let current=node?.parentNode;
 while(current&&current!==stopAt){
  if(current.nodeType===1&&current.namespaceURI===NS.mc&&current.localName==='Fallback')return true;
  current=current.parentNode;
 }
 return false;
}

function relationshipMap(relsDoc){
 const map=new Map();
 if(!relsDoc?.documentElement)return map;
 for(const child of Array.from(relsDoc.documentElement.childNodes)){
  if(child.nodeType!==1||child.localName!=='Relationship')continue;
  const id=child.getAttribute('Id');
  if(id)map.set(id,child);
 }
 return map;
}

function readShapeIdentity(graphicFrame){
 const nvPr=graphicFrame.getElementsByTagNameNS(NS.p,'nvGraphicFramePr')[0];
 const cNvPr=nvPr?.getElementsByTagNameNS(NS.p,'cNvPr')[0]??graphicFrame.getElementsByTagNameNS(NS.p,'cNvPr')[0];
 if(!cNvPr)return {shapeId:null,shapeName:''};
 const rawId=cNvPr.getAttribute('id');
 const parsedId=rawId!==null&&/^\d+$/.test(rawId)?Number(rawId):null;
 const shapeId=parsedId!==null&&Number.isSafeInteger(parsedId)?parsedId:null;
 const shapeName=cNvPr.getAttribute('name')??'';
 return {shapeId,shapeName};
}

export function formatSlideBadge(slideIndex,slideOrdinal,slideEquationCount,{english=false}={}){
 const base=english?`Slide ${slideIndex}`:`幻灯片 ${slideIndex}`;
 return slideEquationCount>1?`${base} · #${slideOrdinal}`:base;
}

/**
 * Inspect a PowerPoint (.pptx) package and return all embedded MathType
 * equations in presentation slide order.
 */
function assertZipEntryCountWithinLimit(bytes,maxEntries){
 const len=bytes.byteLength;
 if(len<22)return;
 const dv=new DataView(bytes.buffer,bytes.byteOffset,len);
 const minStart=Math.max(0,len-65557);
 let eocdPos=-1;
 for(let pos=len-22;pos>=minStart;pos--){
  if(dv.getUint32(pos,true)===0x06054b50){
   const commentLen=dv.getUint16(pos+20,true);
   if(pos+22+commentLen===len){eocdPos=pos;break;}
  }
 }
 if(eocdPos<0)return;
 const diskEntries=dv.getUint16(eocdPos+8,true);
 const totalEntries=dv.getUint16(eocdPos+10,true);
 let cdOffset=dv.getUint32(eocdPos+16,true);
 let cdSize=dv.getUint32(eocdPos+12,true);

 // Inspect ZIP64 EOCD locator/record when present or when 16-bit/32-bit fields saturate.
 const locatorPos=eocdPos-20;
 if(locatorPos>=0&&dv.getUint32(locatorPos,true)===0x07064b50){
  const z64OffBig=dv.getBigUint64(locatorPos+8,true);
  if(z64OffBig<=BigInt(len-56)){
   const z64Pos=Number(z64OffBig);
   if(dv.getUint32(z64Pos,true)===0x06064b50){
    const z64Disk=dv.getBigUint64(z64Pos+24,true);
    const z64Total=dv.getBigUint64(z64Pos+32,true);
    if(z64Disk>BigInt(maxEntries)||z64Total>BigInt(maxEntries)){
     throw Error('PowerPoint archive contains too many entries');
    }
    const z64Size=dv.getBigUint64(z64Pos+40,true);
    const z64CdOff=dv.getBigUint64(z64Pos+48,true);
    if(z64Size<=BigInt(len)&&z64CdOff<=BigInt(len)){
     cdSize=Number(z64Size);
     cdOffset=Number(z64CdOff);
    }
   }
  }
 }
 if(diskEntries>maxEntries||totalEntries>maxEntries){
  throw Error('PowerPoint archive contains too many entries');
 }
 // Bounded central directory header walk catches spoofed EOCD counts before JSZip builds tables.
 if(cdOffset<len&&cdSize>0&&cdOffset+cdSize<=len){
  let pos=cdOffset,end=cdOffset+cdSize,seen=0;
  while(pos+46<=end){
   if(dv.getUint32(pos,true)!==0x02014b50)break;
   seen++;
   if(seen>maxEntries)throw Error('PowerPoint archive contains too many entries');
   const nameLen=dv.getUint16(pos+28,true);
   const extraLen=dv.getUint16(pos+30,true);
   const commentLen=dv.getUint16(pos+32,true);
   pos+=46+nameLen+extraLen+commentLen;
  }
 }
}

export async function inspectPptx(bytes){
 if(!(bytes instanceof Uint8Array)||bytes.byteLength===0)throw Error('Invalid PowerPoint file');
 if(bytes.byteLength>MAX_PPTX_BYTES)throw Error('PowerPoint file exceeds size limit');
 assertZipEntryCountWithinLimit(bytes,MAX_PPTX_ENTRIES);
 const zip=await JSZip.loadAsync(bytes);
 const entryNames=Object.keys(zip.files);
 if(entryNames.length>MAX_PPTX_ENTRIES)throw Error('PowerPoint archive contains too many entries');

 const parts=new Map();
 const key=name=>name.replace(/[A-Z]+/g,letters=>letters.toLowerCase());
 for(const name of entryNames){
  if(zip.files[name].dir)continue;
  const id=key(name);
  if(parts.has(id))throw Error('Duplicate PowerPoint package path');
  parts.set(id,name);
 }
 const lookup=name=>parts.get(key(name))??name;
 const presEntry=zip.file(lookup('ppt/presentation.xml'));
 const presRelsEntry=zip.file(lookup('ppt/_rels/presentation.xml.rels'));
 if(!presEntry||!presRelsEntry)throw Error('PowerPoint package is missing presentation metadata');

 const xmlBudget={used:0,limit:MAX_TOTAL_XML_BYTES};
 const oleBudget={used:0,limit:MAX_TOTAL_OLE_BYTES};
 const presDoc=await readXmlPart(presEntry,xmlBudget);
 const presRels=relationshipMap(await readXmlPart(presRelsEntry,xmlBudget));

 const slides=[];
 const sldIdLst=presDoc.getElementsByTagNameNS(NS.p,'sldIdLst')[0];
 if(sldIdLst){
  for(const sldId of Array.from(sldIdLst.getElementsByTagNameNS(NS.p,'sldId'))){
   const rId=sldId.getAttributeNS(NS.r,'id')||sldId.getAttribute('r:id');
   const rel=rId?presRels.get(rId):null;
   if(!rel||rel.getAttribute('TargetMode')==='External')continue;
   const slidePath=lookup(resolvePart(rel.getAttribute('Target'),presEntry.name));
   const rawSlideId=sldId.getAttribute('id');
   const parsedSlideId=rawSlideId!==null&&/^\d+$/.test(rawSlideId)?Number(rawSlideId):null;
   const slideId=parsedSlideId!==null&&Number.isSafeInteger(parsedSlideId)&&parsedSlideId>0?parsedSlideId:null;
   if(zip.file(slidePath))slides.push({slidePath,slideId});
  }
 }

 const objects=[];
 try{
  for(let i=0;i<slides.length;i++){
   const slideIndex=i+1;
   const {slidePath,slideId}=slides[i];
   const slideEntry=zip.file(slidePath);
   const relPath=slidePath.replace(/([^/]+)$/,'_rels/$1.rels');
   const relEntry=zip.file(lookup(relPath));
   if(!slideEntry||!relEntry)continue;

   const slideDoc=await readXmlPart(slideEntry,xmlBudget);
   const slideRels=relationshipMap(await readXmlPart(relEntry,xmlBudget));
   const slideEquations=[];
   const pushSlideEquation=row=>{
    if(objects.length+slideEquations.length>=MAX_EQUATIONS){
     throw Error('PowerPoint presentation exceeds equation limit');
    }
    slideEquations.push(row);
   };

   try{
    for(const frame of Array.from(slideDoc.getElementsByTagNameNS(NS.p,'graphicFrame'))){
     if(isInsideFallback(frame,slideDoc.documentElement))continue;
     const oleNodes=Array.from(frame.getElementsByTagNameNS(NS.p,'oleObj')).filter(node=>!isInsideFallback(node,frame));
     if(!oleNodes.length)continue;
     const {shapeId,shapeName}=readShapeIdentity(frame);
     for(const oleNode of oleNodes){
      const progId=oleNode.getAttribute('progId')||'';
      const rId=oleNode.getAttributeNS(NS.r,'id')||oleNode.getAttribute('r:id');
      const rel=rId?slideRels.get(rId):null;
      if(!rel||rel.getAttribute('TargetMode')==='External')continue;
      const part=lookup(resolvePart(rel.getAttribute('Target'),slidePath));
      const partEntry=zip.file(part);
      if(!partEntry)continue;

      const declaredEquation=progId==='Equation.DSMT4'||progId==='Equation.3';
      const binCandidate=/\/oleObject[^/]*\.bin$/i.test(part)||part.toLowerCase().endsWith('.bin');
      if(!declaredEquation&&!binCandidate)continue;

      let oleBytes;
      try{
       oleBytes=await readEntryBounded(partEntry,{
        maxBytes:MAX_OLE_BYTES,
        budget:oleBudget,
        itemError:'Embedded equation exceeds size limit',
        totalError:'PowerPoint embedded equation content exceeds size budget',
       });
      }catch(error){
       if(error?.code==='PPT_ITEM_LIMIT'){
        if(declaredEquation){
         pushSlideEquation({
          slideIndex,slideId,shapeId,shapeName,part,progId,nativeSha256:null,oleBytes:null,
          latex:'',publicLatex:'',readOnly:true,error:'Embedded equation exceeds size limit',
          application:'MathType',
         });
        }
        continue;
       }
       throw error;
      }

      if(oleBytes.byteLength===0){
       if(declaredEquation){
        pushSlideEquation({
         slideIndex,slideId,shapeId,shapeName,part,progId,nativeSha256:null,oleBytes:null,
         latex:'',publicLatex:'',readOnly:true,error:'Embedded equation exceeds size limit',
         application:'MathType',
        });
       }
       continue;
      }

      let inspected=null,parseError=null,parseIssue=null;
      try{inspected=inspectOle(oleBytes);}
      catch(error){parseError=error.message;parseIssue=formulaIssue(error,'native-parse');}

      if(!inspected){
       oleBytes.fill(0);
       if(!declaredEquation)continue;
       const messages=formulaMessages(parseIssue,{readOnly:true,copyable:false});
       pushSlideEquation({
        slideIndex,slideId,shapeId,shapeName,part,progId,nativeSha256:null,oleBytes:null,
        latex:'',publicLatex:'',readOnly:true,error:parseError,
        formulaIssue:parseIssue,formulaMessages:messages,application:'MathType',
       });
       continue;
      }

      const nativeSha256=sha256(inspected.native);
      let latex=null,previewLatex=null,previewError=null,previewIssue=null;
      try{latex=nativeLatex(inspected.parsed);}
      catch(error){
       previewError=error.message;previewIssue=formulaIssue(error,'native-unsupported');
       try{previewLatex=nativePreviewLatex(inspected.parsed);}catch{}
      }
      const effectiveLatex=latex??previewLatex??'';
      const publicLatex=effectiveLatex?publicEquationLatex(effectiveLatex):'';
      const messages=previewIssue?formulaMessages(previewIssue,{readOnly:true,copyable:!!previewLatex}):null;

      pushSlideEquation({
       slideIndex,slideId,shapeId,shapeName,part,progId:progId||'Equation.DSMT4',
       nativeSha256,oleBytes,latex:effectiveLatex,publicLatex,
       readOnly:Boolean(previewError||previewIssue),error:previewError,
       ...(previewIssue?{formulaIssue:previewIssue,formulaMessages:messages}:{}),
       application:inspected.parsed?.application||'MathType',
      });
     }
    }
   }catch(error){
    for(const eq of slideEquations)if(eq.oleBytes instanceof Uint8Array)eq.oleBytes.fill(0);
    throw error;
   }

   const count=slideEquations.length;
   for(let j=0;j<count;j++){
    const eq=slideEquations[j];
    const slideOrdinal=j+1;
    objects.push({
     index:objects.length,
     ...eq,
     slideOrdinal,
     slideEquationCount:count,
     numberText:formatSlideBadge(slideIndex,slideOrdinal,count),
    });
   }
  }
 }catch(error){
  for(const obj of objects)if(obj.oleBytes instanceof Uint8Array)obj.oleBytes.fill(0);
  throw error;
 }

 return {slideCount:slides.length,objects};
}
