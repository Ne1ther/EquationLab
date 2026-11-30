import JSZip from 'jszip';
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

const MAX_PPTX_BYTES=128_000_000;
const MAX_PPTX_ENTRIES=4096;
const MAX_XML_BYTES=32_000_000;
const MAX_OLE_BYTES=16_000_000;
const MAX_EQUATIONS=1000;

const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

function parseXml(text){
 text=text.replace(/^\uFEFF/,'');
 if(Buffer.byteLength(text,'utf8')>MAX_XML_BYTES)throw Error('PowerPoint XML part exceeds size limit');
 const errors=[];
 const doc=new DOMParser({
  onError:(level,msg)=>{if(level==='error'||level==='fatalError')errors.push(msg);},
 }).parseFromString(text,'application/xml');
 if(errors.length)throw Error(errors.join('; '));
 return doc;
}

function resolvePart(target,source){
 if(typeof target!=='string'||!target||/^[a-z][a-z\d+.-]*:/i.test(target)||target.startsWith('//'))throw Error('Invalid PowerPoint relationship target');
 const resolved=new URL(target,'https://local/'+source).pathname.slice(1);
 if(!resolved||resolved.includes('..')||resolved.startsWith('/'))throw Error('Invalid PowerPoint package path');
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
export async function inspectPptx(bytes){
 if(!(bytes instanceof Uint8Array)||bytes.byteLength===0)throw Error('Invalid PowerPoint file');
 if(bytes.byteLength>MAX_PPTX_BYTES)throw Error('PowerPoint file exceeds size limit');
 const zip=await JSZip.loadAsync(bytes);
 const entryNames=Object.keys(zip.files);
 if(entryNames.length>MAX_PPTX_ENTRIES)throw Error('PowerPoint archive contains too many entries');

 const presEntry=zip.file('ppt/presentation.xml');
 const presRelsEntry=zip.file('ppt/_rels/presentation.xml.rels');
 if(!presEntry||!presRelsEntry)throw Error('PowerPoint package is missing presentation metadata');

 const presDoc=parseXml(await presEntry.async('string'));
 const presRels=relationshipMap(parseXml(await presRelsEntry.async('string')));

 const slidePaths=[];
 const sldIdLst=presDoc.getElementsByTagNameNS(NS.p,'sldIdLst')[0];
 if(sldIdLst){
  for(const sldId of Array.from(sldIdLst.getElementsByTagNameNS(NS.p,'sldId'))){
   const rId=sldId.getAttributeNS(NS.r,'id')||sldId.getAttribute('r:id');
   const rel=rId?presRels.get(rId):null;
   if(!rel||rel.getAttribute('TargetMode')==='External')continue;
   const slidePath=resolvePart(rel.getAttribute('Target'),'ppt/presentation.xml');
   if(zip.file(slidePath))slidePaths.push(slidePath);
  }
 }

 const objects=[];
 for(let i=0;i<slidePaths.length;i++){
  const slideIndex=i+1;
  const slidePath=slidePaths[i];
  const slideEntry=zip.file(slidePath);
  const relPath=slidePath.replace(/([^/]+)$/,'_rels/$1.rels');
  const relEntry=zip.file(relPath);
  if(!slideEntry||!relEntry)continue;

  const slideDoc=parseXml(await slideEntry.async('string'));
  const slideRels=relationshipMap(parseXml(await relEntry.async('string')));
  const slideEquations=[];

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
    let part;
    try{part=resolvePart(rel.getAttribute('Target'),slidePath);}catch{continue;}
    const partEntry=zip.file(part);
    if(!partEntry)continue;

    const declaredEquation=progId==='Equation.DSMT4'||progId==='Equation.3';
    const binCandidate=/\/oleObject[^/]*\.bin$/i.test(part)||part.toLowerCase().endsWith('.bin');
    if(!declaredEquation&&!binCandidate)continue;

    const oleBytes=await partEntry.async('nodebuffer');
    if(oleBytes.byteLength===0||oleBytes.byteLength>MAX_OLE_BYTES){
     if(declaredEquation){
      slideEquations.push({
       slideIndex,shapeId,shapeName,part,progId,nativeSha256:null,oleBytes:null,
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
     if(!declaredEquation)continue;
     const messages=formulaMessages(parseIssue,{readOnly:true,copyable:false});
     slideEquations.push({
      slideIndex,shapeId,shapeName,part,progId,nativeSha256:null,oleBytes,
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

    slideEquations.push({
     slideIndex,shapeId,shapeName,part,progId:progId||'Equation.DSMT4',
     nativeSha256,oleBytes,latex:effectiveLatex,publicLatex,
     readOnly:false,error:previewError,
     ...(previewIssue?{formulaIssue:previewIssue,formulaMessages:messages}:{}),
     application:inspected.parsed?.application||'MathType',
    });
    if(objects.length+slideEquations.length>MAX_EQUATIONS)throw Error('PowerPoint presentation exceeds equation limit');
   }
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

 return {slideCount:slidePaths.length,objects};
}
