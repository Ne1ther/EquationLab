import {asciiLower,docxRelationshipsPart,docxPartLookup,parseDocxXml,resolveDocxPart} from './document-audit.mjs';

const mime={image:'image/png',oleObject:'application/vnd.openxmlformats-officedocument.oleObject'};

// Count every incoming OPC edge, including those owned by parts the equation
// index never visits. Uncertain targets disable cleanup for this copy.
async function incomingEdges(zip,owners,ns){
 const incoming=new Map();
 let remaining=16*1024*1024;
 for(const file of Object.values(zip.files)){
  if(file.dir||!file.name.toLowerCase().endsWith('.rels'))continue;
  const match=/^(.*\/)?_rels\/([^/]*)\.rels$/i.exec(file.name);
  if(!match||!match[2]&&match[1])return null;
  const source=match[2]?(match[1]??'')+match[2]:'_root.xml';
  let doc=owners.get(file.name)?.rels;
  if(!doc){
   const size=file._data?.uncompressedSize;
   if(!Number.isSafeInteger(size)||size<0||size>remaining)return null;
   remaining-=size;
   doc=parseDocxXml(await file.async('string'));
  }
  const root=doc.documentElement,seen=new Set();
  if(root.namespaceURI!==ns.rels||root.localName!=='Relationships')return null;
  for(let link=root.firstChild;link;link=link.nextSibling){
   if(link.nodeType!==1)continue;
   const id=link.getAttribute('Id');
   if(!id||seen.has(id)||link.namespaceURI!==ns.rels||link.localName!=='Relationship')return null;
   seen.add(id);
   const mode=link.getAttribute('TargetMode');
   if(mode==='External')continue;
   if(link.hasAttribute('TargetMode')&&mode!=='Internal')return null;
   const key=asciiLower(resolveDocxPart(link.getAttribute('Target'),source));
   incoming.set(key,(incoming.get(key)??0)+1);
  }
 }
 return incoming;
}

// Track only links actually replaced by this transaction. Never sweep
// unrelated orphan files, implicit relationships, or other media formats.
export function equationPartCleanup(zip,types,ns){
 // Filter discarded nodes at serialization. Repeated DOM removeChild calls
 // would reindex all remaining sibling relationships after every removal.
 const owners=new Map(),discarded=new Set();
 function retire(object,node,type){
  const {relPart,rels,partDoc}=object;
  const path=type==='image'?object.imagePath:object.path;
  if((type==='image'?/\.png$/i:/\.bin$/i).test(path)){
   if(!owners.has(relPart))owners.set(relPart,{rels,partDoc,old:new Map()});
   owners.get(relPart).old.set(node.getAttributeNS(ns.r,'id'),{type,path});
  }
 }
 function replace(object,node,type,id){
  retire(object,node,type);
  node.setAttributeNS(ns.r,'r:id',id);
 }
 async function prune(){
  if(!owners.size)return false;
  let incoming;
  try{incoming=await incomingEdges(zip,owners,ns);}catch{return false;}
  if(!incoming)return false;
  const lookup=docxPartLookup(zip),defaults=new Map(),overrides=new Map();
  for(const node of Array.from(types.documentElement.childNodes)){
   if(node.nodeType!==1)continue;
   if(node.localName==='Default')defaults.set(asciiLower(node.getAttribute('Extension')??''),node);
   if(node.localName==='Override')overrides.set(asciiLower(node.getAttribute('PartName')??''),node);
  }
  let changedTypes=false;
  for(const {partDoc,rels,old} of owners.values()){
   // Scan the unfiltered DOM, including mc:Choice, mc:Fallback, deletions,
   // drawings (r:embed) and vendor-specific relationship attributes.
   for(const element of Array.from(partDoc.getElementsByTagName('*'))){
    if(!old.size)break;
    for(let i=0;i<element.attributes.length;i++)old.delete(element.attributes.item(i).value.trim());
   }
   for(const link of Array.from(rels.documentElement.childNodes)){
    if(link.nodeType!==1)continue;
    const entry=old.get(link.getAttribute('Id'));
    if(!entry||link.getAttribute('Type')!==ns.r+'/'+entry.type)continue;
    const {path,type}=entry,key=asciiLower(path),override=overrides.get('/'+key);
    const declared=override??defaults.get(key.slice(key.lastIndexOf('.')+1));
    if(declared?.getAttribute('ContentType')!==mime[type]||!zip.file(path)||
       zip.file(docxRelationshipsPart(zip,path,lookup)))continue;
    const count=incoming.get(key);
    if(!count)continue;
    discarded.add(link);
    incoming.set(key,count-1);
    if(count!==1)continue;
    zip.remove(path);
    if(override){discarded.add(override);changedTypes=true;}
   }
  }
  return changedTypes;
 }
 return {replace,retire,prune,nodeFilter:node=>discarded.has(node)?null:node};
}
