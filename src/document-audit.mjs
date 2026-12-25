import {readBoundedFile,DOCX_BYTES} from './bounded-input.mjs';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {posix} from 'node:path';
import JSZip from 'jszip';
import {DOMParser} from '@xmldom/xmldom';
import {inspectOle} from './native.mjs';
import {formulaIssue,formulaMessages} from './formula-diagnostics.mjs';

const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const O='urn:schemas-microsoft-com:office:office';
const REL='http://schemas.openxmlformats.org/package/2006/relationships';
const sequenceKinds={EQUATIONLAB:['equationlab','equation'],ELCHAPTER:['equationlab','chapter'],ELSECTION:['equationlab','section'],MTEQN:['mathtype','equation'],MTCHAP:['mathtype','chapter'],MTSEC:['mathtype','section']};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const enabled=value=>value!==null&&!['false','0','off'].includes(value.toLowerCase());
// Keys only. Unicode lowercasing would also map e.g. the Kelvin sign to k.
export const asciiLower=value=>value.replace(/[A-Z]+/g,letters=>letters.toLowerCase());

export const readOfficeFile=readBoundedFile;

/** Shared byte reader: no mutation, host activation or network access. */
export async function readDocxInput(input){
 const maxBytes=DOCX_BYTES,message='DOCX input exceeds 128 MiB';
 if(typeof input==='string')return readOfficeFile(input,maxBytes,message);
 if(!(input instanceof Uint8Array))throw Error('DOCX input must be a file path or byte buffer');
 if(input.byteLength>maxBytes)throw Error(message);
 return Buffer.from(input);
}
// Charge actual output, not only the ZIP directory's declared size. Keep
// the budget per inspection, including relationships and repeated OLEs.
export async function readBoundedPart(entry,type,budget={remaining:DOCX_BYTES}){
 const xml=type==='string',limit=(xml?64:16)*1024*1024;
 const chunks=[];
 let length=0;
 const exceeded=()=>Object.assign(Error('DOCX expanded data exceeds size limit'),{code:'DOCX_PART_LIMIT'});
 const declared=entry._data?.uncompressedSize;
 if(declared>limit||declared>budget.remaining)throw exceeded();
 for await(const chunk of Readable.wrap(entry.nodeStream('nodebuffer'))){
  length+=chunk.length;
  budget.remaining-=chunk.length;
  if(length>limit||budget.remaining<0)throw exceeded();
  chunks.push(chunk);
 }
 const data=Buffer.concat(chunks,length);
 return xml?data.toString('utf8'):data;
}
export function parseDocxXml(text){
 if(/<!DOCTYPE|<!ENTITY/i.test(text))throw Error('DOCX XML declarations are not supported');
 const errors=[];
 const doc=new DOMParser({onError:(level,message)=>{if(level==='error'||level==='fatalError')errors.push(message);}}).parseFromString(text.replace(/^\uFEFF/,''),'application/xml');
 if(errors.length)throw Error('Invalid DOCX XML: '+errors.join('; '));
 return doc;
}
export function resolveDocxPart(target,part){
 if(!target||/^[a-z][a-z\d+.-]*:/i.test(target)||target.startsWith('//')||/[\\%?#\x00-\x20]/.test(target))throw Error('DOCX relationship target must be an internal package part');
 // Normalize relative to the package, without URL's silent clamp at its root.
 const result=target.startsWith('/')?posix.normalize(target.slice(1)):posix.join(posix.dirname(part),target);
 if(result==='.'||result==='..'||result.startsWith('../')||result.endsWith('/'))throw Error('Invalid DOCX relationship target');
 return result;
}
// Preserve the spelling of the actual ZIP entry for every subsequent write.
// Only an ambiguous lookup is an error here; the writer checks the whole ZIP.
export function docxPartLookup(zip){
 const names=new Map();
 for(const [name,entry] of Object.entries(zip.files)){
  if(entry.dir)continue;
  const key=asciiLower(name);
  names.set(key,names.has(key)?null:name);
 }
 return name=>{
  const actual=names.get(asciiLower(name));
  if(actual===null)throw Error('Duplicate package part name');
  return actual??name;
 };
}
// Standalone metadata readers usually have an exact match. Story scans pass
// their package index to avoid walking the ZIP for every missing .rels file.
export function docxPartName(zip,path,lookup){
 if(lookup)return lookup(path);
 return zip.file(path)?path:docxPartLookup(zip)(path);
}
export function docxRelationshipsPart(zip,part,lookup){
 return docxPartName(zip,part.replace(/([^/]+)$/,'_rels/$1.rels'),lookup);
}

const storyTypes=new Map(['header','footer','footnotes','endnotes','comments'].map(kind=>[R+'/'+kind,kind]));
export async function docxStories(zip,mainPart,lookup,mainStoryOnly,budget){
 const file=zip.file(docxRelationshipsPart(zip,mainPart,lookup));
 const mainRelationships=file?parseDocxXml(await readBoundedPart(file,'string',budget)):null;
 const parts=[mainPart],kinds=new Map(),links=new Map();
 if(!mainStoryOnly){
  for(const rel of Array.from(mainRelationships?.getElementsByTagNameNS(REL,'Relationship')??[])){
   const id=rel.getAttribute('Id'),kind=storyTypes.get(rel.getAttribute('Type'));
   // A repeated Id is unusable for section ownership. Still scan both
   // internal targets for document-wide bookmark collisions.
   const duplicate=links.has(id);
   if(id)links.set(id,null);
   if(!kind||rel.hasAttribute('TargetMode')&&rel.getAttribute('TargetMode')!=='Internal')continue;
   let path;
   try{path=resolveDocxPart(rel.getAttribute('Target'),mainPart);}
   catch{continue;}
   const part=lookup(path);
   if(part===mainPart||!zip.file(part))continue;
   kinds.set(part,kind);
   if(id&&!duplicate)links.set(id,{kind,part});
  }
  // Keep existing snapshot indices in ZIP order. Include orphan conventional
  // stories from older exports, scanning each part exactly once.
  for(const part of Object.keys(zip.files)){
   if(part===mainPart||zip.files[part].dir)continue;
   const fallback=/^word\/(?:(header|footer)\d+|(footnotes|endnotes))\.xml$/.exec(asciiLower(part));
   if(fallback&&!kinds.has(part))kinds.set(lookup(part),fallback[1]??fallback[2]);
   if(kinds.has(part))parts.push(part);
  }
 }
 return {mainRelationships,parts,kinds,links};
}
export async function openDocxPackage(input,budget){
 const bytes=await readDocxInput(input),zip=await JSZip.loadAsync(bytes);
 const lookup=docxPartLookup(zip);
 const root=zip.file(lookup('_rels/.rels'));if(!root)throw Error('DOCX package relationships are missing');
 const matches=Array.from(parseDocxXml(await readBoundedPart(root,'string',budget)).getElementsByTagNameNS(REL,'Relationship')).filter(n=>n.getAttribute('Type')===R+'/officeDocument');
 if(matches.length!==1||matches[0].getAttribute('TargetMode')==='External')throw Error('DOCX main document relationship is invalid');
 const mainPart=lookup(resolveDocxPart(matches[0].getAttribute('Target'),'_root.xml'));
 if(!zip.file(mainPart))throw Error('DOCX main document part is missing');
 return {bytes,zip,mainPart,lookup,sourceSha256:digest(bytes)};
}

function instruction(code){
 const tokens=code.match(/"[^"]*"|[^\s]+/g)??[],type=(tokens.shift()??'').toUpperCase();
 const unquote=t=>t?.startsWith('"')?t.slice(1,-1):t;
 if(type==='REF'||type==='PAGEREF')return {type,target:unquote(tokens[0])??null};
 if(type!=='SEQ')return {type};
 const name=unquote(tokens.shift())??'',known=sequenceKinds[name.toUpperCase()];
 if(!known)return {type,name,family:'other',role:null};
 const [family,role]=known,result={type,name,family,role,reset:null,repeat:false,hidden:false,format:'ARABIC',unknownSwitches:[]};
 for(let i=0;i<tokens.length;i++){
  const token=tokens[i];
  if(token==='\\r'){
   const value=tokens[i+1];
   if(/^\d+$/.test(value??'')&&Number.isSafeInteger(Number(value))){i++;result.reset=Number(value);}
   else {if(value&&!value.startsWith('\\'))i++;result.unknownSwitches.push('invalid-reset');}
  }
  else if(token==='\\c')result.repeat=true;
  else if(token==='\\h')result.hidden=true;
  else if(token==='\\n'){}
  else if(token==='\\*'){
   const value=tokens[++i];
   if(['ARABIC','Arabic','arabic','ALPHABETIC','alphabetic','ROMAN','roman'].includes(value))result.format=value.toLowerCase()==='arabic'?'ARABIC':value;
   else if(!['MERGEFORMAT','CHARFORMAT'].includes((value??'').toUpperCase()))result.unknownSwitches.push(value??'missing-format');
  }else result.unknownSwitches.push(token);
 }
 return result;
}

// The XML walk appends records in increasing document order.
function firstAfter(records,key,position){
 let first=0,end=records.length;
 while(first<end){
  const middle=first+Math.floor((end-first)/2);
  if(records[middle][key]<=position)first=middle+1;
  else end=middle;
 }
 return first;
}

function appendToGroup(groups,key,item){
 if(!groups.has(key))groups.set(key,[]);
 groups.get(key).push(item);
}

// All bounds are strict XML ordinals. A field that merely starts inside a
// bookmark (or never closes) is not part of the bookmark's saved number.
function startingInside(records,range){
 const result=[];
 for(let i=firstAfter(records,'start',range.start);i<records.length&&records[i].start<range.end;i++)result.push(records[i]);
 return result;
}
function hasInterior(records,key,range){
 const next=records[firstAfter(records,key,range.start)];
 return !!next&&next[key]<range.end;
}
const placeRef=/^\s*MACROBUTTON\s+MTPlaceRef\b/i;

export function scanWordNumberingPart(doc,part){
 let ommlCount=0,ordinal=0,paragraph=-1,fieldOrdinal=0,bookmarkOrdinal=0;
 const fields=[],bookmarks=[],openBookmarks=new Map(),texts=[],objects=[],structural=[],stack=[];
 const bookmarkEnds=[],parentAtStart=new Map();
 const location=()=>({part,paragraph});
 const reviewState=node=>{for(let n=node;n;n=n.parentNode)if(n.namespaceURI===W&&['ins','del','moveFrom','moveTo'].includes(n.localName))return n.localName;return 'unchanged';};
 function fieldStart(node,simple){
  const record={id:`${part}#field-${fieldOrdinal}`,location:{...location(),fieldOrdinal:fieldOrdinal++},node,start:ordinal,end:null,endParagraph:null,code:simple?node.getAttributeNS(W,'instr')??'':'',codeParts:[],cachedText:'',locked:enabled(node.getAttributeNS(W,'fldLock'))||stack.some(f=>f.locked),reviewState:reviewState(node),mode:simple?'result':'code',parent:stack.at(-1)?.id??null,simple};
  if(stack.at(-1)?.mode==='code')stack.at(-1).codeParts.push({field:record.id});
  fields.push(record);stack.push(record);return record;
 }
 function visit(node,hidden=false){
  if(node.nodeType!==1)return;
  if(node.localName==='oMath'&&node.namespaceURI==='http://schemas.openxmlformats.org/officeDocument/2006/math')ommlCount++;
  ordinal++;
  if(node.namespaceURI===W&&node.localName==='p')paragraph++;
  if(node.namespaceURI===W&&node.localName==='r'){
   const props=Array.from(node.childNodes).find(n=>n.namespaceURI===W&&n.localName==='rPr');
   hidden=hidden||!!props&&Array.from(props.childNodes).some(n=>n.namespaceURI===W&&['vanish','specVanish'].includes(n.localName)&&(!n.hasAttributeNS(W,'val')||enabled(n.getAttributeNS(W,'val'))));
  }
  let simple=null;
  if(node.namespaceURI===W){
   if(node.localName==='bookmarkStart'){
    const key=node.getAttributeNS(W,'id'),record={id:`${part}#bookmark-${bookmarkOrdinal++}`,node,name:node.getAttributeNS(W,'name')??'',key,start:ordinal,end:null,location:location(),reviewState:reviewState(node)};
    if(openBookmarks.has(key))structural.push({code:'duplicate-bookmark-id',location:location(),bookmark:record.name});
    else openBookmarks.set(key,record);
    bookmarks.push(record);
    if(stack.length)parentAtStart.set(record,stack.at(-1));
   }else if(node.localName==='bookmarkEnd'){
    const key=node.getAttributeNS(W,'id'),record=openBookmarks.get(key);
    if(record){record.end=ordinal;record.endParagraph=paragraph;bookmarkEnds.push(record);openBookmarks.delete(key);}else structural.push({code:'unmatched-bookmark-end',location:location()});
   }else if(node.localName==='fldSimple')simple=fieldStart(node,true);
   else if(node.localName==='fldChar'){
    const kind=node.getAttributeNS(W,'fldCharType');
    if(kind==='begin')fieldStart(node,false);
    else if(kind==='separate'){
     if(stack.length&&!stack.at(-1).simple)stack.at(-1).mode='result';else structural.push({code:'unmatched-field-separator',location:location()});
    }else if(kind==='end'){
     if(stack.length&&!stack.at(-1).simple){const field=stack.pop();field.end=ordinal;field.endNode=node;field.endParagraph=paragraph;}else structural.push({code:'unmatched-field-end',location:location()});
    }
   }else if(node.localName==='instrText'){
    if(stack.at(-1)?.mode==='code'){stack.at(-1).code+=node.textContent;stack.at(-1).codeParts.push({text:node.textContent,position:ordinal});}
    else if(stack.at(-1)?.mode==='result'){
     // MathType saves both simple and complex field results as instrText.
     // It is a cache, not another executable instruction or a recalculation.
     for(const field of stack)if(field.mode==='result')field.cachedText+=node.textContent;
     if(openBookmarks.size&&!hidden&&!stack.some(f=>f.mode==='code'))texts.push({position:ordinal,text:node.textContent});
    }
   }else if(node.localName==='t'){
    for(const field of stack)if(field.mode==='result')field.cachedText+=node.textContent;
    if(openBookmarks.size&&!hidden&&!stack.some(f=>f.mode==='code'))texts.push({position:ordinal,text:node.textContent});
   }
  }
  if(node.namespaceURI===O&&node.localName==='OLEObject')objects.push({node,location:location(),order:ordinal,progId:node.getAttribute('ProgID'),reviewState:reviewState(node)});
  for(let child=node.firstChild;child;child=child.nextSibling)visit(child,hidden);
  if(simple){if(stack.at(-1)===simple){stack.pop();simple.end=ordinal;simple.endParagraph=paragraph;}else structural.push({code:'unclosed-nested-field',location:simple.location});}
 }
 visit(doc.documentElement);
 for(const field of fields){field.instruction=instruction(field.code);if(field.end===null)structural.push({code:'unclosed-field',location:field.location});}
 const byId=new Map(fields.map(field=>[field.id,field]));
 const byParent=new Map(),incrementsByParent=new Map();
 for(const field of fields){
  appendToGroup(byParent,field.parent,field);
  const parsed=field.instruction;
  if(parsed.role==='equation'&&parsed.hidden&&!parsed.repeat)appendToGroup(incrementsByParent,field.parent,field);
 }
 const displayParts=(field,bounds=null,format=false)=>{
  let complete=true;
  const included=part=>{
   if(!bounds)return true;
   if(part.text!==undefined)return part.position>bounds.start&&part.position<bounds.end;
   const child=byId.get(part.field);return child&&child.start>bounds.start&&child.end!==null&&child.end<bounds.end;
  };
  const text=field.codeParts.filter(included).map(part=>{
   if(part.text!==undefined)return part.text;
   const child=byId.get(part.field),parsed=child?.instruction;
   if(parsed?.type!=='SEQ'||parsed.family!=='mathtype'||parsed.unknownSwitches.length){complete=false;return '';}
   if(parsed.hidden)return '';
   if(format){const code={chapter:'C',section:'S',equation:'E'}[parsed.role],style={ARABIC:'1',ALPHABETIC:'A',alphabetic:'a',ROMAN:'I',roman:'i'}[parsed.format];if(!code||!style){complete=false;return '';}return '#'+code+style;}
   if(!child.cachedText.trim()){complete=false;return '';}
   return child.cachedText;
  }).join('');
  return {text,complete};
 };
 const outerDisplay=text=>text.replace(/^\s*MACROBUTTON\s+MTPlaceRef\s*/i,'').trim()
  .replace(/^(?:\\\*\s+(?:MERGEFORMAT|CHARFORMAT)\s+)+/i,'')
  .replace(/(?:\s+\\\*\s+(?:MERGEFORMAT|CHARFORMAT))+\s*$/i,'').trim();
 const macrosByParagraph=new Map(),macros=[];
 const objectByNode=new Map(),objectCounts=new Map();
 for(const object of objects){
  const paragraph=object.location.paragraph;
  objectByNode.set(object.node,object);
  objectCounts.set(paragraph,(objectCounts.get(paragraph)??0)+1);
 }
 for(const field of fields){
  if(!placeRef.test(field.code))continue;
  macros.push(field);
  appendToGroup(macrosByParagraph,field.location.paragraph,field);
  const projection=displayParts(field),complete=projection.complete;
  const text=outerDisplay(projection.text);
  // Only known outer formatting switches around the display are syntax.
  // Any remaining switch
  // makes this display projection unknown; never expose it as a saved number.
  field.numberCache=complete&&!text.includes('\\')&&text.length>0&&text.length<=128?text:null;
  if(field.cachedText.trim())field.numberCache=field.cachedText.trim().length<=128?field.cachedText.trim():null;
  // MathType creates the reference bookmark only when a reference is added.
  // An unreferenced number still has a bounded MTPlaceRef envelope. Recognize
  // that display without inventing a bookmark or granting write authority.
  const children=byParent.get(field.id)??[],hidden=children.filter(child=>child.instruction.hidden),visible=children.filter(child=>!child.instruction.hidden);
  const nextObject=objects[firstAfter(objects,'order',field.start)];
  const canonical=field.end!==null&&field.location.paragraph===field.endParagraph&&!field.locked&&field.reviewState==='unchanged'
   &&children.every(child=>child.end!==null&&child.end<field.end&&!child.locked&&child.reviewState==='unchanged'&&child.instruction.type==='SEQ'&&child.instruction.family==='mathtype'&&!child.instruction.unknownSwitches.length&&!byParent.has(child.id))
   &&singleNumberChain(children)&&hidden.length===1&&hidden[0].instruction.role==='equation'&&!hidden[0].instruction.repeat
   &&visible.every(child=>child.start>hidden[0].end&&child.instruction.repeat&&child.instruction.reset===null)
   &&(!nextObject||nextObject.order>=field.end);
  if(canonical){const format=displayParts(field,null,true),pattern=outerDisplay(format.text);if(format.complete&&pattern.length<=128&&!pattern.includes('\\'))field.numberFormat=pattern;}
 }
 const bookmarkByName=new Map(),outerMacro=new Map(),numberBookmarks=new Map();
 for(const bookmark of bookmarks){
  const name=asciiLower(bookmark.name);
  if(!bookmarkByName.has(name))bookmarkByName.set(name,bookmark);
  bookmark.cachedText='';
  if(bookmark.end===null){
   structural.push({code:'unclosed-bookmark',location:bookmark.location,bookmark:bookmark.name});
   continue;
  }
  for(let i=firstAfter(texts,'position',bookmark.start);i<texts.length&&texts[i].position<bookmark.end;i++)bookmark.cachedText+=texts[i].text;
  // Walk only fields open at the start. The writer needs the first
  // enclosing macro in document order, the display needs a unique local one.
  const enclosing=[];
  for(let f=parentAtStart.get(bookmark);f;f=byId.get(f.parent)){
   if(f.end===null||f.end<=bookmark.end||!placeRef.test(f.code))continue;
   outerMacro.set(bookmark,f);
   if(f.location.paragraph===bookmark.location.paragraph&&f.endParagraph===bookmark.endParagraph)enclosing.push(f);
  }
  if(enclosing.length===1){
   const display=displayParts(enclosing[0],bookmark),format=displayParts(enclosing[0],bookmark,true);
   // A bookmark inside the macro's code is MathType's actual REF target.
   // Project only its bounded contents, never surrounding macro instructions.
   if(display.complete&&display.text.length<=128&&!display.text.includes('\\'))bookmark.cachedText=display.text;
   if(format.complete&&format.text.length<=128&&!format.text.includes('\\'))bookmark.numberFormat=format.text;
  }
  if(bookmark.location.paragraph===bookmark.endParagraph&&bookmark.numberFormat?.includes('#E')&&!hasInterior(objects,'order',bookmark)){
   appendToGroup(numberBookmarks,bookmark.location.paragraph,bookmark);
  }
 }
 const index={
  objectByNode,objectCounts,macros,macrosByParagraph,byParent,incrementsByParent,bookmarkByName,outerMacro,numberBookmarks,
  fieldsInside:range=>startingInside(fields,range).filter(f=>f.end!==null&&f.end<range.end),
  bookmarkStartsInside:range=>startingInside(bookmarks,range),
  hasBookmarkBoundary:range=>hasInterior(bookmarks,'start',range)||hasInterior(bookmarkEnds,'end',range),
  hasObject:range=>hasInterior(objects,'order',range)
 };
 return {part,doc,ommlCount,fields,bookmarks,objects,structural,index};
}

function singleNumberChain(sequences){
 const visible=sequences.filter(f=>f.instruction.role==='equation'&&!f.instruction.hidden);
 const hidden=sequences.filter(f=>f.instruction.role==='equation'&&f.instruction.hidden);
 if(visible.length!==1||hidden.length>1)return false;
 if(hidden.length&&(!visible[0].instruction.repeat||hidden[0].instruction.family!==visible[0].instruction.family))return false;
 return ['chapter','section'].every(role=>sequences.filter(f=>f.instruction.role===role&&!f.instruction.hidden).length<=1);
}

/** Read-only saved-package audit. Positions are XML ordinals, never live Word Ranges.
 * Cached text is reported, not recalculated. Legal resets and mixed formats are
 * informational; headings, manually typed numbering and field evaluation remain
 * host-owned. No macros, OLE verbs, fields or external relationships are executed.
 */
export async function auditDocx(input,{mainStoryOnly=false}={}){
 const budget={remaining:DOCX_BYTES};
 const {zip,mainPart,lookup,sourceSha256}=await openDocxPackage(input,budget);
 const {parts,mainRelationships}=await docxStories(zip,mainPart,lookup,mainStoryOnly,budget);
 const scans=[];
 for(const part of parts)scans.push(scanWordNumberingPart(parseDocxXml(await readBoundedPart(zip.file(part),'string',budget)),part));
 const fields=scans.flatMap(s=>s.fields),bookmarks=scans.flatMap(s=>s.bookmarks),issues=[],targets=[],equations=[],references=[];
 const issue=(code,severity,location,detail={})=>issues.push({id:`issue-${issues.length}`,code,severity,location,...detail});
 const names=new Map(),unchangedNames=new Map(),targetFields=new Set();
 for(const b of bookmarks)appendToGroup(names,asciiLower(b.name),b);
 for(const [name,all]of names){
  const items=all.filter(b=>b.reviewState==='unchanged');unchangedNames.set(name,items);
  if(name&&items.length>1)issue('duplicate-bookmark-name','warning',items[0].location,{bookmark:items[0].name,locations:items.map(b=>b.location)});
 }
 function addTarget(target,related){
  targets.push(target);
  for(const id of target.fieldIds)targetFields.add(id);
  for(const equation of related)equation.numberTargetIds.push(target.id);
 }
 let index=0;
 for(const scan of scans){
  const equationsByParagraph=new Map();
  for(const problem of scan.structural)issue(problem.code,'warning',problem.location,problem.bookmark?{bookmark:problem.bookmark}:{});
  const relFile=zip.file(docxRelationshipsPart(zip,scan.part,lookup));
  const relationships=scan.part===mainPart?mainRelationships:relFile?parseDocxXml(await readBoundedPart(relFile,'string',budget)):null;
  const rels=new Map(Array.from(relationships?.getElementsByTagNameNS(REL,'Relationship')??[],n=>[n.getAttribute('Id'),n]));
  for(const object of scan.objects){
   if(!['Equation.DSMT4','Equation.3'].includes(object.progId))continue;
   const equation={index:index++,id:`${scan.part}#equation-${equations.length}`,location:object.location,progId:object.progId,nativeSha256:null,reviewState:object.reviewState,numberTargetIds:[]};
   try{
    const rel=rels.get(object.node.getAttributeNS(R,'id'));if(!rel||rel.getAttribute('TargetMode')==='External')throw Error('Missing internal OLE relationship');
    const path=lookup(resolveDocxPart(rel.getAttribute('Target'),scan.part)),entry=zip.file(path);if(!entry)throw Error('Missing embedded OLE part');
    equation.nativeSha256=digest(inspectOle(await readBoundedPart(entry,'nodebuffer',budget)).native);
   }catch(error){
    if(error.code==='DOCX_PART_LIMIT')throw error;
    const reasonMessages=formulaMessages(formulaIssue(error,'native-parse'));
    issue('unreadable-equation','warning',equation.location,{equationIndex:equation.index,reason:reasonMessages.en,reasonMessages});
   }
   equations.push(equation);appendToGroup(equationsByParagraph,object.location.paragraph,equation);
  }
  for(const bookmark of scan.bookmarks){
   if(bookmark.end===null)continue;
   const bounded=bookmark.location.paragraph===bookmark.endParagraph&&!scan.index.hasObject(bookmark);
   const inside=bounded?scan.index.fieldsInside(bookmark):[];
   const sequences=inside.filter(f=>f.instruction.type==='SEQ'&&sequenceKinds[f.instruction.name.toUpperCase()]);
   if(!sequences.some(f=>f.instruction.role==='equation')&&!/^EL_/i.test(bookmark.name))continue;
   if(!bounded||sequences.length&&!singleNumberChain(sequences)){
    // A chapter/body bookmark can contain many valid number fields. It stays
    // a general REF target and must not become a selectable equation number.
    if(/^EL_/i.test(bookmark.name))issue('ambiguous-numbering-bookmark','info',bookmark.location,{bookmark:bookmark.name,reason:'The bookmark is not a bounded single equation number.'});
    continue;
   }
   const macros=inside.filter(f=>placeRef.test(f.code));
   const cachedText=bookmark.cachedText.trim()||(macros.length===1?macros[0].numberCache??'':'');
   if(cachedText.length>128){if(/^EL_/i.test(bookmark.name))issue('ambiguous-numbering-bookmark','info',bookmark.location,{bookmark:bookmark.name,reason:'The bookmark contains more than a bounded number display.'});continue;}
   const families=[...new Set(sequences.map(f=>f.instruction.family))],family=families.length===1?families[0]:families.length?'mixed':'unknown';
   const related=equationsByParagraph.get(bookmark.location.paragraph)??[];
   const target={id:bookmark.id,bookmark:bookmark.name,family,location:bookmark.location,cachedText,equationIndices:related.map(e=>e.index),equationAssociation:related.length===1?'same-paragraph-single':related.length?'ambiguous-multiple':'number-only',fieldIds:sequences.map(f=>f.id),formatSignature:sequences.filter(f=>!f.instruction.hidden).map(f=>`${f.instruction.role}:${f.instruction.format}`).join('|')||null,referenceIds:[],locked:sequences.some(f=>f.locked),reviewState:bookmark.reviewState,referenceable:bookmark.reviewState==='unchanged'&&unchangedNames.get(asciiLower(bookmark.name)).length===1&&family!=='unknown'&&cachedText.length>0};
   addTarget(target,related);
   if(family==='unknown')issue('unknown-numbering-target','info',target.location,{targetId:target.id,reason:'Equation Lab bookmark has no recognized equation sequence.'});
   if(family==='mixed')issue('mixed-numbering-families','info',target.location,{targetId:target.id,families});
  }
  for(const macro of scan.index.macros){
   if(macro.end===null||macro.location.paragraph!==macro.endParagraph)continue;
   const sequences=scan.index.fieldsInside(macro).filter(f=>f.instruction.type==='SEQ'&&f.instruction.family==='mathtype');
   if(!singleNumberChain(sequences)||sequences.some(f=>targetFields.has(f.id)))continue;
   const related=equationsByParagraph.get(macro.location.paragraph)??[];
   const target={id:macro.id+':number',bookmark:null,family:'mathtype',location:macro.location,cachedText:macro.numberCache??'',equationIndices:related.map(e=>e.index),equationAssociation:related.length===1?'same-paragraph-single':related.length?'ambiguous-multiple':'number-only',fieldIds:sequences.map(f=>f.id),formatSignature:sequences.filter(f=>!f.instruction.hidden).map(f=>`${f.instruction.role}:${f.instruction.format}`).join('|')||null,referenceIds:[],locked:macro.locked||sequences.some(f=>f.locked),reviewState:macro.reviewState,referenceable:false};
   addTarget(target,related);
   issue('number-without-reference-target','info',macro.location,{targetId:target.id,family:'mathtype',reason:'The saved MathType number has no exact number bookmark; no new reference can be inserted from this snapshot.'});
   if(!macro.numberCache)issue('number-cache-unavailable','info',macro.location,{targetId:target.id,reason:'No bounded saved number display is available; Word must evaluate the field.'});
  }
  for(const field of scan.fields){
   const parsed=field.instruction;
   if(parsed.type!=='SEQ'||!sequenceKinds[parsed.name.toUpperCase()])continue;
   if(field.reviewState!=='unchanged'){issue('tracked-numbering-field','info',field.location,{fieldId:field.id,reviewState:field.reviewState,reason:'Accept or reject tracked edits in Word before interpreting this field.'});continue;}
   if(field.locked)issue('locked-numbering-field','info',field.location,{fieldId:field.id,family:parsed.family,reason:'Word deliberately skips locked fields during update.'});
   if(parsed.reset!==null)issue('explicit-sequence-reset','info',field.location,{fieldId:field.id,family:parsed.family,role:parsed.role,value:parsed.reset,reason:'Explicit reset is allowed and is not a numbering error.'});
   if(parsed.unknownSwitches.length)issue('unknown-numbering-semantics','info',field.location,{fieldId:field.id,switches:parsed.unknownSwitches,reason:'Requires Word evaluation; no sequence value was inferred.'});
   if(parsed.role==='equation'&&!parsed.hidden&&!targetFields.has(field.id))issue('number-without-reference-target','info',field.location,{fieldId:field.id,family:parsed.family,reason:'No containing number bookmark; the field itself may still be valid.'});
  }
 }
 const targetByBookmark=new Map(targets.map(t=>[t.id,t]));
 for(const field of fields){
  if(!['REF','PAGEREF'].includes(field.instruction.type))continue;
  const name=field.instruction.target??'',key=asciiLower(name);
  const allMatches=names.get(key)??[],matches=unchangedNames.get(key)??[],target=matches.length===1?targetByBookmark.get(matches[0].id):null;
  const dependent=field.reviewState!=='unchanged'||!matches.length&&allMatches.length>0;
  const reference={id:field.id,type:field.instruction.type,bookmark:name,location:field.location,cachedText:field.cachedText,locked:field.locked,reviewState:field.reviewState,targetId:dependent?null:target?.id??null,family:target?.family??(matches.length===1?'other':'unknown'),state:dependent?'review-dependent':matches.length===1?'resolved':matches.length?'ambiguous':'missing'};
  references.push(reference);if(target&&!dependent)target.referenceIds.push(reference.id);
  if(reference.state==='review-dependent')issue('tracked-reference','info',field.location,{referenceId:reference.id,bookmark:name,reason:'Tracked changes determine whether this reference or target exists.'});
  else if(reference.state!=='resolved')issue(reference.state==='missing'?'broken-reference':'ambiguous-reference','warning',field.location,{referenceId:reference.id,bookmark:name,scope:target||/^EL_/i.test(name)?'equation-reference':'document-reference'});
  if(reference.locked&&target)issue('locked-equation-reference','info',field.location,{referenceId:reference.id,targetId:target.id});
 }
 for(const family of ['equationlab','mathtype']){
  const formatted=targets.filter(t=>t.family===family&&t.reviewState==='unchanged'&&t.formatSignature),formats=[...new Set(formatted.map(t=>t.formatSignature))];
  if(formats.length>1)issue('mixed-number-formats','info',formatted[0].location,{family,formats,targetIds:formatted.map(t=>t.id),reason:'Different formats can be intentional; no rewrite is proposed.'});
 }
 return {schema:'equationlab.document-audit.v1',ommlCount:scans.reduce((n,s)=>n+s.ommlCount,0),sourceSha256,mainPart,targets,references,equations,issues,
  summary:{equations:equations.length,numberedTargets:targets.length,equationReferences:references.filter(r=>r.targetId).length,warnings:issues.filter(i=>i.severity==='warning').length,information:issues.filter(i=>i.severity==='info').length},
  coverage:{parts,...mainStoryOnly?{scope:'main-story'}:{},positionKind:'zero-based-xml-ordinal',liveWordPositions:false,fieldResults:'cached-not-evaluated',readOnly:true,limitations:[mainStoryOnly?'This capture covers the main story. Audit a saved DOCX to include headers, footers, footnotes and endnotes.':'This is a saved DOCX snapshot, not the current unsaved Word state.','Paragraph/field ordinals are not Word Range positions.','Headings, manually typed numbers, text boxes and other story-specific counters are not evaluated.','Legacy MathType and Equation Lab fields are reported separately; no migration or automatic repair is performed.']}};
}

export function getReferenceTargets(audit,{query=''}={}){
 if(audit?.schema!=='equationlab.document-audit.v1'||typeof query!=='string')throw Error('Invalid document audit or query');
 const term=query.trim().toLocaleLowerCase();
 return audit.targets.filter(t=>t.referenceable&&(!term||`${t.bookmark} ${t.cachedText} ${t.equationIndices.map(i=>i+1).join(' ')}`.toLocaleLowerCase().includes(term)));
}
