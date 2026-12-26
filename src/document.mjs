import JSZip from 'jszip';
import CompressedObject from 'jszip/lib/compressedObject.js';
import {DEFLATE,STORE} from 'jszip/lib/compressions.js';
import zlib from 'node:zlib';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { inspectOle, nativeLatex, nativePreviewLatex, nativePreservingLatex, characters,patchRuler,nativeRuler,rulerChange } from './native.mjs';
import {assertEditableFormula,formulaIssue} from './formula-diagnostics.mjs';
import {makeNewOle} from './new-formula.mjs';
import {equationLayout, equationReference, chapterBreak, standaloneNumber,previewNumberFormat} from './layout.mjs';
import {readTypography,patchTypography,editFormulaOle,prepareTypographyFonts} from './typography-native.mjs';
import {asciiLower,docxPartLookup,docxPartName,docxRelationshipsPart,docxStories,readBoundedPart,resolveDocxPart,scanWordNumberingPart} from './document-audit.mjs';
import {DOCX_BYTES} from './bounded-input.mjs';
import {documentGeometry} from './document-geometry.mjs';
import {equationPartCleanup} from './document-relations.mjs';
import {documentPageTwips,fitStoredWordObjectPreview,hasExclusiveWordRun,storedWordGeometry,updateWordObjectPreview,wordObjectPreviewLimits,wordPreviewBox} from './word-preview.mjs';
import {renderRows} from './document-render.mjs';
import {currentRenderSignal} from './render-scheduler.mjs';
import {ByteCache,isStoredPreviewCandidate,storedPreviewType} from './preview-images.mjs';

let renderer,genericPreviewContext;
const loadRenderer=()=>renderer??=import('./font-renderer.mjs');
function previewContext(){
  if(genericPreviewContext)return genericPreviewContext;
  // Only free-form TeX previews need the full extension set.
  const require=createRequire(import.meta.url);
  const {mathjax}=require('mathjax-full/js/mathjax.js');
  const {TeX}=require('mathjax-full/js/input/tex.js');
  const {SVG}=require('mathjax-full/js/output/svg.js');
  const {liteAdaptor}=require('mathjax-full/js/adaptors/liteAdaptor.js');
  const {RegisterHTMLHandler}=require('mathjax-full/js/handlers/html.js');
  const {AllPackages}=require('mathjax-full/js/input/tex/AllPackages.js');
  const adaptor=liteAdaptor();
  RegisterHTMLHandler(adaptor);
  genericPreviewContext={adaptor,math:mathjax.document('',{InputJax:new TeX({packages:AllPackages}),OutputJax:new SVG({fontCache:'local'})})};
  return genericPreviewContext;
}
export const NS = {w:'http://schemas.openxmlformats.org/wordprocessingml/2006/main',r:'http://schemas.openxmlformats.org/officeDocument/2006/relationships',v:'urn:schemas-microsoft-com:vml',o:'urn:schemas-microsoft-com:office:office',pkg:'http://schemas.microsoft.com/office/2006/xmlPackage',rels:'http://schemas.openxmlformats.org/package/2006/relationships'};
const esc = t => String(t).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
export const hash = b => createHash('sha256').update(b).digest('hex');

export async function preview(latex, {fontSize = 12} = {}) {
  if (latex.length > 20000) throw Error('Formula length limit');
  if (!Number.isFinite(fontSize) || fontSize < 6 || fontSize > 96) throw Error('Font size must be between 6 and 96 pt');
  const {adaptor,math}=previewContext();
  let svg = adaptor.outerHTML(math.convert(latex,{display:false}));
  if (svg.includes('data-mjx-error')) throw Error('Formula rendering failed');
  svg = svg.slice(svg.indexOf('<svg'),svg.indexOf('</svg>') + 6);
  const [x,y,w,h] = /viewBox="([^"]+)"/.exec(svg)[1].split(/\s+/).map(Number);
  const width = Math.max(2,w * fontSize / 1000), height = Math.max(2,h * fontSize / 1000), depth = Math.max(0,(y+h)*fontSize/1000);
  svg = svg.replace(/width="[^"]+"/,`width="${width}pt"`).replace(/height="[^"]+"/,`height="${height}pt"`);
  const {rasterizeNativeSvg}=await loadRenderer();
  const raster = await rasterizeNativeSvg(svg,width,height);
  return {svg,png:raster.png??raster,width,height,depth};
}

// Complete picture-template geometry from the Microsoft Open XML example:
// https://learn.microsoft.com/dotnet/api/documentformat.openxml.wordprocessing.picture
const pictureFormulas = ['if lineDrawn pixelLineWidth 0','sum @0 1 0','sum 0 0 @1','prod @2 1 2','prod @3 21600 pixelWidth','prod @3 21600 pixelHeight','sum @0 0 1','prod @6 1 2','prod @7 21600 pixelWidth','sum @8 21600 0','prod @7 21600 pixelHeight','sum @10 21600 0'];
export function equationPictureShapeType(id) {
  if(!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(id))throw Error('Invalid picture shape type ID');
  return `<v:shapetype id="${id}" coordsize="21600,21600" o:spt="75" o:preferrelative="t" path="m@4@5l@4@11@9@11@9@5xe" filled="f" stroked="f"><v:stroke joinstyle="miter"/><v:formulas>${pictureFormulas.map(eqn=>`<v:f eqn="${eqn}"/>`).join('')}</v:formulas><v:path o:extrusionok="f" gradientshapeok="t" o:connecttype="rect"/><o:lock v:ext="edit" aspectratio="t"/></v:shapetype>`;
}
export function objectRun(n,p,typeId=`_EquationLab_t75_${n}`) {
  // Keep each object self-contained when Word moves or deletes other objects.
  return `<w:r><w:rPr><w:position w:val="${-Math.round(p.depth*2)}"/></w:rPr><w:object w:dxaOrig="${Math.round(p.width*20)}" w:dyaOrig="${Math.round(p.height*20)}">${equationPictureShapeType(typeId)}<v:shape id="_x0000_i${1024+n}" type="#${typeId}" style="width:${p.width.toFixed(3)}pt;height:${p.height.toFixed(3)}pt" o:ole=""><v:imagedata r:id="rImg${n}" o:title=""/></v:shape><o:OLEObject Type="Embed" ProgID="Equation.DSMT4" ShapeID="_x0000_i${1024+n}" DrawAspect="Content" ObjectID="_${1700000000+n}" r:id="rOle${n}"/></w:object></w:r>`;
}

// JSZip 3.10.1 passes a CompressedObject straight through to the output
// stream. Avoid constructing a JS deflater and its buffers per small part.
// Leave large payloads and older Node versions on the streaming path.
const smallPartLimit=256*1024,xmlPartLimit=2*1024*1024;
function packedBinary(bytes,limit=smallPartLimit){
  if(!zlib.crc32||!bytes.length||bytes.length>limit)return bytes;
  const data=Buffer.from(zlib.deflateRawSync(bytes));
  return new CompressedObject(data.length,bytes.length,zlib.crc32(bytes),DEFLATE,data);
}

function partCost(part){
  const bytes=part instanceof CompressedObject?part.compressedContent:part;
  return 256+bytes.buffer.byteLength;
}

function writeXml(zip,name,xml){
  zip.file(name,xml.length>xmlPartLimit?xml:packedBinary(Buffer.from(xml,'utf8'),xmlPartLimit));
}

export function readDocxPart(file,type,budget={remaining:DOCX_BYTES}){
  const data=file._data,limit=type==='string'?xmlPartLimit:smallPartLimit;
  if(data instanceof CompressedObject&&(data.compression===DEFLATE||data.compression===STORE)&&data.compressedContent instanceof Uint8Array&&
     data.uncompressedSize>0&&data.uncompressedSize<=Math.min(limit,budget.remaining)&&data.compressedSize<=limit){
    const size=data.uncompressedSize;
    if(data.compression===STORE&&data.compressedSize!==size)throw Error('Uncompressed DOCX part size mismatch');
    const bytes=data.compression===STORE?Buffer.from(data.compressedContent):zlib.inflateRawSync(data.compressedContent,{maxOutputLength:size,chunkSize:Math.max(size,64)});
    if(bytes.length!==size)throw Error('Uncompressed DOCX part size mismatch');
    budget.remaining-=size;
    return type==='string'?bytes.toString('utf8'):bytes;
  }
  return readBoundedPart(file,type,budget);
}

// Share only immutable, unscaled parts within a single operation. Each
// occurrence still gets a separate relationship, shape, box and ZIP entry.
async function equationParts(cache,ole,compactInline,alreadyValidated=false,render){
  const key=Number(compactInline)+':'+hash(ole);
  const hit=cache.get(key);
  if(hit)return hit;
  let nativeSha256;
  if(!alreadyValidated){
    const inspected=inspectOle(ole);
    nativePreservingLatex(inspected.parsed);
    nativeSha256=hash(inspected.native);
  }
  render??=(await loadRenderer()).renderNative;
  const {width,height,depth,png,previewNotice}=await render(ole,{compactInline});
  const parts={width,height,depth,png:packedBinary(png),pngBytes:png.length,ole:packedBinary(ole),nativeSha256,previewNotice};
  if(!alreadyValidated)parts.pngSha256=hash(png);
  cache.set(key,parts,256+partCost(parts.ole)+partCost(parts.png));
  return parts;
}

export async function createDocx(equations,{fragment=false,references=[],initializeContext=true,numberingFamily='equationlab',insertionBody=false,compactInline=false,onPreviewNotice,signal=currentRenderSignal()}={}) {
  if(!['equationlab','mathtype'].includes(numberingFamily))throw Error('Invalid numbering family');
  if(!Array.isArray(equations)||equations.length>500)throw Error('需要最多 500 条公式');
  const zip = new JSZip(), paragraphs = [], relationships = [], anchors=[];
  const unstyled=new ByteCache(500,2*1024*1024),parts=new ByteCache(500,8*1024*1024);
  let count=0,context=null;
  async function prepare(e,i,render){
    if(e.typography?.styles)await prepareTypographyFonts(e.typography);
    let ole;
    if(e.ole)ole=e.typography?patchTypography(e.ole,e.typography):e.ole;
    else if(!e.typography&&typeof e.latex==='string'){
      ole=unstyled.get(e.latex);
      if(!ole){
        ole=makeNewOle(e.latex);
        unstyled.set(e.latex,ole,ole.buffer.byteLength);
      }
    }else ole=makeNewOle(e.latex,e.typography);
    if(e.ruler!==undefined)ole=patchRuler(ole,e.ruler);
    const layout={mode:'inline',numberingFamily,...e.layout};
    if(layout.numberingFamily!==numberingFamily)throw Error('A Word document must use one numbering family');
    const useCompactInline=layout.mode==='inline'&&(e.compactInline??compactInline)===true;
    // makeNewOle already round-trips through oleLatex before returning.
    const p=await equationParts(parts,ole,useCompactInline,!e.ole&&e.ruler===undefined,render);
    return {e,i,layout,p};
  }
  for await(const {e,i,layout,p} of renderRows(equations,prepare,{signal})){
    const n=i+1;
    if(p.previewNotice)onPreviewNotice?.(p.previewNotice,i);
    zip.file(`word/embeddings/oleObject${n}.bin`,p.ole); zip.file(`word/media/image${n}.png`,p.png);
    relationships.push(`<Relationship Id="rOle${n}" Type="${NS.r}/oleObject" Target="embeddings/oleObject${n}.bin"/>`,`<Relationship Id="rImg${n}" Type="${NS.r}/image" Target="media/image${n}.png"/>`);
    if(!fragment || e.label) paragraphs.push(`<w:p><w:r><w:t>${esc(e.label || `Formula ${n}`)}</w:t></w:r></w:p>`);
    if(layout.mode.startsWith('numbered-')) {
      const nextContext=`${layout.chapter??1}:${layout.section??1}`;
      if(context!==nextContext) {
        if(initializeContext)paragraphs.push(chapterBreak({chapter:layout.chapter??1,section:layout.section??1,numberingFamily:layout.numberingFamily}));count=0;context=nextContext;
      }
      if(layout.resetEquation)count=(layout.equation??1)-1;
      layout.equation=layout.equation??++count;
      count=layout.equation;
    }
    const widthTwips=Math.min(layout.widthTwips??Infinity,documentPageTwips.width-2*documentPageTwips.margin);
    const result=equationLayout(objectRun(n,wordPreviewBox(p,{widthTwips})),layout);
    anchors.push(result);paragraphs.push(result.xml);
  }
  for(const ref of references){const a=anchors[ref.target];if(!a?.bookmarkName)throw Error('引用目标必须是带编号的公式');paragraphs.push(`<w:p>${equationReference(a.bookmarkName,{cachedText:a.numberText,prefix:ref.prefix??'式 '})}</w:p>`);}
  // Keep the format used by the generated document as the default for later
  // Word Ribbon insertions. A live insertion fragment must not import or
  // replace preferences in its destination document.
  const formats=new Set(equations.filter(e=>e.layout?.mode?.startsWith('numbered-')).map(e=>e.layout.numberFormat??'(#E1)'));
  const numberingFormat=initializeContext&&formats.size===1?[...formats][0]:null;
  const buffer=await packageDocument(zip,paragraphs,relationships,{fragment,numberingFormat,numberingFamily,insertionBody});
  signal?.throwIfAborted();
  return buffer;
}

function packageDocument(zip,paragraphs,relationships,{fragment=true,numberingFormat=null,numberingFamily='equationlab',insertionBody=false}={}) {
  zip.file('[Content_Types].xml',`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>${numberingFamily==='mathtype'&&numberingFormat!==null?'<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>':''}</Types>`);
  zip.file('_rels/.rels',`<Relationships xmlns="${NS.rels}"><Relationship Id="rDoc" Type="${NS.r}/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/styles.xml',`<w:styles xmlns:w="${NS.w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>${equationStyle}</w:styles>`);
  const variables=numberingFormat===null?'':`<w:docVars><w:docVar w:name="EquationLabNumberFormat" w:val="${esc(numberingFormat)}"/></w:docVars>`;
  // Word can prompt about updating fields on open even in an equation-only file.
  const updateFields=paragraphs.some(xml=>/<w:(?:fldChar|fldSimple)\b/.test(xml))?'<w:updateFields w:val="true"/>':'';
  zip.file('word/settings.xml',`<w:settings xmlns:w="${NS.w}">${updateFields}${generatedCompatibility}${variables}</w:settings>`);
  writeXml(zip,'word/_rels/document.xml.rels',`<Relationships xmlns="${NS.rels}"><Relationship Id="rStyles" Type="${NS.r}/styles" Target="styles.xml"/><Relationship Id="rSettings" Type="${NS.r}/settings" Target="settings.xml"/>${relationships.join('')}</Relationships>`);
  const {width,height,margin}=documentPageTwips;
  const mainXml=`<w:document xmlns:w="${NS.w}" xmlns:r="${NS.r}" xmlns:v="${NS.v}" xmlns:o="${NS.o}"><w:body>${fragment?'':'<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Mac native MathType compatibility prototype</w:t></w:r></w:p>'}${paragraphs.join('')}<w:sectPr><w:pgSz w:w="${width}" w:h="${height}"/><w:pgMar w:top="${margin}" w:right="${margin}" w:bottom="${margin}" w:left="${margin}"/></w:sectPr></w:body></w:document>`;
  if(insertionBody){
    // Insert only the bookmarked body. Word attaches a document's section
    // settings to its final paragraph mark, which must remain outside it.
    const doc=parseXml(mainXml),body=doc.getElementsByTagNameNS(NS.w,'body')[0];
    const first=body.getElementsByTagNameNS(NS.w,'p')[0];
    if(!fragment||!first)throw Error('An insertion body requires equation paragraphs');
    const start=doc.createElementNS(NS.w,'w:bookmarkStart');
    start.setAttributeNS(NS.w,'w:id','32760');start.setAttributeNS(NS.w,'w:name','EquationLabInsertBody');
    first.insertBefore(start,first.firstChild?.localName==='pPr'?first.firstChild.nextSibling:first.firstChild);
    const final=doc.createElementNS(NS.w,'w:p'),end=doc.createElementNS(NS.w,'w:bookmarkEnd');
    end.setAttributeNS(NS.w,'w:id','32760');final.appendChild(end);
    body.insertBefore(final,doc.getElementsByTagNameNS(NS.w,'sectPr')[0]);
    writeXml(zip,'word/document.xml',new XMLSerializer().serializeToString(doc));
  }else writeXml(zip,'word/document.xml',mainXml);
  if(numberingFamily==='mathtype'&&numberingFormat!==null){
    zip.file('_rels/.rels',`<Relationships xmlns="${NS.rels}"><Relationship Id="rDoc" Type="${NS.r}/officeDocument" Target="word/document.xml"/><Relationship Id="rCustom" Type="${NS.r}/custom-properties" Target="docProps/custom.xml"/></Relationships>`);
    zip.file('docProps/custom.xml',`<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="MTEquationNumber2"><vt:lpwstr>${esc(numberingFormat)}</vt:lpwstr></property><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="3" name="MTWinEqns"><vt:bool>true</vt:bool></property><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="4" name="MTEquationSection"><vt:lpwstr>1</vt:lpwstr></property></Properties>`);
  }
  return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}

const generatedCompatibility='<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>';
const equationStyle='<w:style w:type="paragraph" w:styleId="EquationLab"><w:name w:val="Equation Lab"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepLines/><w:spacing w:before="120" w:after="120"/></w:pPr></w:style>';
function emptyHiddenShapeRun(run){
  if(run.namespaceURI!==NS.w||run.localName!=='r')return false;
  const elements=Array.from(run.childNodes).filter(n=>n.nodeType===1),pict=elements.find(n=>n.namespaceURI===NS.w&&n.localName==='pict');
  if(!pict||elements.some(n=>n!==pict&&!(n.namespaceURI===NS.w&&n.localName==='rPr')))return false;
  const children=Array.from(pict.childNodes).filter(n=>n.nodeType===1);
  if(children.length!==1||children[0].namespaceURI!==NS.v||children[0].localName!=='shape')return false;
  const shape=children[0];if(!/(?:^|;)\s*visibility\s*:\s*hidden\s*(?:;|$)/i.test(shape.getAttribute('style'))||shape.textContent.trim())return false;
  return Array.from(shape.getElementsByTagName('*')).every(n=>['stroke','formulas','f','path','lock'].includes(n.localName)&&[NS.v,NS.o].includes(n.namespaceURI)&&!Array.from(n.attributes).some(a=>a.namespaceURI===NS.r));
}
export function referenceDocx(bookmarkName,options={}) {return packageDocument(new JSZip(),[`<w:p>${equationReference(bookmarkName,options)}</w:p>`],[]);}
export function chapterDocx(options={}) {return packageDocument(new JSZip(),[chapterBreak(options)],[]);}
export function numberDocx(options={},initializeContext=false) {
 const paragraphs=[];if(initializeContext)paragraphs.push(chapterBreak({chapter:options.chapter??1,section:options.section??1,resetEquation:false,numberingFamily:options.numberingFamily??'equationlab'}));
 const number=standaloneNumber(options);paragraphs.push(number.xml);
 return packageDocument(new JSZip(),paragraphs,[]);
}

function parseXml(text) {
  text=text.replace(/^\uFEFF/,'');
  const errors=[];
  const doc = new DOMParser({locator:false,onError:(level,msg)=>{if(level==='error'||level==='fatalError') errors.push(msg);}}).parseFromString(text,'application/xml');
  if(errors.length) throw Error(errors.join('; ')); return doc;
}
function storedImagePath(relationship,part,lookup){
 if(relationship?.getAttribute('Type')!==NS.r+'/image'||relationship.getAttribute('TargetMode')==='External')return null;
 try{return lookup(resolveDocxPart(relationship.getAttribute('Target'),part));}
 catch{return null;}
}
function relatedMetadataPart(zip,rels,owner,type,fallback,lookup){
 const links=Array.from(rels?.getElementsByTagNameNS(NS.rels,'Relationship')??[]).filter(node=>node.getAttribute('Type')===NS.r+'/'+type);
 if(!links.length)return zip.file(fallback);
 if(links.length!==1||links[0].getAttribute('TargetMode')==='External')return null;
 let path;
 try{path=resolveDocxPart(links[0].getAttribute('Target'),owner);}
 catch{return null;}
 return zip.file(docxPartName(zip,path,lookup));
}
function fieldCodes(paragraph){
  const result=Array.from(paragraph.getElementsByTagNameNS(NS.w,'fldSimple')).map(f=>f.getAttributeNS(NS.w,'instr'));
  let code='',open=false;
  for(const run of Array.from(paragraph.getElementsByTagNameNS(NS.w,'r')))for(const n of Array.from(run.childNodes)){
    if(n.localName==='fldChar'&&n.getAttributeNS(NS.w,'fldCharType')==='begin'){open=true;code='';}
    if(n.localName==='instrText'&&open)code+=n.textContent;
    if(n.localName==='fldChar'&&['separate','end'].includes(n.getAttributeNS(NS.w,'fldCharType'))&&open){result.push(code);open=false;}
  }return result;
}
// Read Word's current content without accepting or rejecting tracked changes.
// Number bookmarks and complex fields can span multiple insertion wrappers.
function currentNodes(root){
 const nodes=[];function visit(node){if(node.nodeType!==1)return;if(node.namespaceURI===NS.w&&['del','moveFrom','rPrChange','pPrChange','sectPrChange'].includes(node.localName))return;nodes.push(node);for(let c=node.firstChild;c;c=c.nextSibling)visit(c);}visit(root);return nodes;
}
function currentFieldCodes(root,nodes=currentNodes(root)){
 const result=[],stack=[];
 for(const n of nodes){
  if(n.namespaceURI!==NS.w)continue;
  if(n.localName==='fldSimple')result.push(n.getAttributeNS(NS.w,'instr'));
  else if(n.localName==='fldChar'){
   const kind=n.getAttributeNS(NS.w,'fldCharType');
   if(kind==='begin')stack.push({code:'',result:false});
   else if(kind==='separate'&&stack.length){const f=stack.at(-1);result.push(f.code);f.result=true;}
   else if(kind==='end'&&stack.length){const f=stack.pop();if(!f.result)result.push(f.code);}
  }else if(n.localName==='instrText'&&stack.length&&!stack.at(-1).result)stack.at(-1).code+=n.textContent;
 }
 return result;
}
function numberBookmarkNodes(bookmark,paragraph,visible){
 let p=bookmark;while(p&&!(p.namespaceURI===NS.w&&p.localName==='p'))p=p.parentNode;
 if(!p)return [];
 const nodes=p===paragraph?visible:currentNodes(p),start=nodes.indexOf(bookmark),id=bookmark.getAttributeNS(NS.w,'id');
 const end=nodes.findIndex((n,i)=>i>start&&n.namespaceURI===NS.w&&n.localName==='bookmarkEnd'&&n.getAttributeNS(NS.w,'id')===id);
 return start>=0&&end>start?nodes.slice(start+1,end):[];
}
const initialCounters=()=>({EquationLab:0,ELChapter:null,ELSection:null});
function advanceCounters(values,paragraph){
 for(const code of currentFieldCodes(paragraph)){
    const m=/^\s*SEQ\s+(EquationLab|ELChapter|ELSection|MTEqn|MTChap|MTSec)\b([\s\S]*)/i.exec(code);if(!m||/\\c\b/i.test(m[2]))continue;
    const name={EQUATIONLAB:'EquationLab',ELCHAPTER:'ELChapter',ELSECTION:'ELSection',MTEQN:'EquationLab',MTCHAP:'ELChapter',MTSEC:'ELSection'}[m[1].toUpperCase()];
    const reset=/\\r\s+(\d+)/i.exec(m[2]);values[name]=reset?Number(reset[1]):(values[name]??0)+1;
 }
}
function paragraphCounters(nodes){
 const index=new WeakMap(),values=initialCounters();
 for(const p of nodes)if(p.namespaceURI===NS.w&&p.localName==='p'){
  index.set(p,{...values});
  advanceCounters(values,p);
 }
 return index;
}

// Reconstruct the format from live fields, not their cached numeric text.
function bookmarkNumberFormat(nodes){
 const counters={EquationLab:'E',ELChapter:'C',ELSection:'S'},formats={ARABIC:'1',ALPHABETIC:'A',alphabetic:'a',ROMAN:'I',roman:'i'};
 const token=code=>{const m=/^\s*SEQ\s+(EquationLab|ELChapter|ELSection)\b[\s\S]*?\\\*\s+(ARABIC|ALPHABETIC|alphabetic|ROMAN|roman)\b/.exec(code);return m?'#'+counters[m[1]]+formats[m[2]]:null;};
 let result='',depth=0,code='',failed=false;
 for(let i=0;i<nodes.length;i++){
  const n=nodes[i];if(n.namespaceURI!==NS.w)continue;
  if(n.localName==='fldSimple'){
   const value=token(n.getAttributeNS(NS.w,'instr'));if(value)result+=value;else failed=true;
   while(i+1<nodes.length){let p=nodes[i+1].parentNode;while(p&&p!==n)p=p.parentNode;if(p!==n)break;i++;}continue;
  }
  if(n.localName==='fldChar'){const kind=n.getAttributeNS(NS.w,'fldCharType');if(kind==='begin'){if(depth)failed=true;depth++;code='';}else if(kind==='separate'){const value=token(code);if(value)result+=value;else failed=true;}else if(kind==='end'){depth--;if(depth<0)failed=true;}continue;}
  if(n.localName==='instrText'){code+=n.textContent;continue;}
  if(n.localName==='t'&&!depth)result+=n.textContent;
 }
 return !failed&&!depth&&result.includes('#E')?result:null;
}

// Both lists are in XML order. A left-hand number can have fields in the
// same paragraph before the object, so the comparison must be by ordinal.
function mathTypeContexts(scan){
 const contexts=new Map(),values={chapter:null,section:null};
 let cursor=0;
 for(const object of scan.objects){
  while(cursor<scan.fields.length&&scan.fields[cursor].start<object.order){
   const {instruction:parsed,reviewState}=scan.fields[cursor++];
   if(reviewState!=='unchanged'||parsed.type!=='SEQ'||parsed.family!=='mathtype'||!(parsed.role in values)||parsed.repeat)continue;
   values[parsed.role]=parsed.unknownSwitches.length?null:parsed.reset??(values[parsed.role]??0)+1;
  }
  contexts.set(object,{...values});
 }
 return contexts;
}

function mathTypeNumberLayout(scan,element,contexts){
 const {index}=scan,object=index.objectByNode.get(element);if(!object)return null;
 const paragraph=object.location.paragraph,candidates=index.numberBookmarks.get(paragraph)??[];
 if(candidates.length>1)return null;
 let bookmark=candidates[0];
 if(!bookmark){
  const envelopes=index.macrosByParagraph.get(paragraph)??[];
  if(envelopes.length!==1||!envelopes[0].numberFormat?.includes('#E')||index.objectCounts.get(paragraph)!==1)return null;
  const envelope=envelopes[0];
  bookmark={start:envelope.start,end:envelope.end,name:null,numberFormat:envelope.numberFormat,cachedText:envelope.numberCache};
 }
 const fields=index.fieldsInside(bookmark).filter(f=>f.instruction.type==='SEQ'&&f.instruction.family==='mathtype');
 try{previewNumberFormat(bookmark.numberFormat);}catch{return null;}
 const equation=fields.filter(f=>f.instruction.role==='equation'&&!f.instruction.hidden);
 if(equation.length!==1||fields.some(f=>f.instruction.unknownSwitches.length||f.reviewState!=='unchanged'))return null;
 if(!contexts)return {numberText:bookmark.cachedText};
 const context=contexts.get(object),cached=equation[0].cachedText.trim();
 const increments=index.incrementsByParent.get(equation[0].parent)??[];
 return {bookmarkName:bookmark.name,numberText:bookmark.cachedText,numberFormat:bookmark.numberFormat,numberingFamily:'mathtype',mode:bookmark.start<object.order?'numbered-left':'numbered-right',...context,equation:/^\d+$/.test(cached)&&Number.isSafeInteger(Number(cached))?Number(cached):null,...increments.length===1&&increments[0].instruction.reset!==null?{equationReset:increments[0].instruction.reset}:{}};
}

const NUMBERING_FIELD_RE=/\bSEQ\b|\bMACROBUTTON\s+MTPlaceRef\b/i;
const wordChild=(node,name)=>Array.from(node?.childNodes??[]).find(n=>n.namespaceURI===NS.w&&n.localName===name);
const wordValue=node=>node?.getAttributeNS(NS.w,'val');

// Follow documentGeometry's paragraph cascade, from the highest priority
// override down to docDefaults. Its geometry result does not expose w:jc or w:tabs.
function paragraphLayout(styles){
 const root=styles?.documentElement;
 const defaults=wordChild(wordChild(wordChild(root,'docDefaults'),'pPrDefault'),'pPr');
 const paragraphs=Array.from(root?.childNodes??[]).filter(n=>n.namespaceURI===NS.w&&n.localName==='style'&&n.getAttributeNS(NS.w,'type')==='paragraph');
 const byId=new Map(paragraphs.map(s=>[s.getAttributeNS(NS.w,'styleId'),s]));
 const defaultStyle=paragraphs.find(s=>['1','true','on'].includes(s.getAttributeNS(NS.w,'default')));
 return pPr=>{
  if(!root)return {alignment:null,tabStops:[]};
  const layers=[pPr],seen=new Set();
  let id=wordValue(wordChild(pPr,'pStyle'))??defaultStyle?.getAttributeNS(NS.w,'styleId');
  while(id){
   if(seen.has(id))return {alignment:null,tabStops:[]};
   seen.add(id);
   const style=byId.get(id);
   // Generated packages can reference the built-in Normal without storing it.
   if(!style){if(id==='Normal')break;return {alignment:null,tabStops:[]};}
   layers.push(wordChild(style,'pPr'));
   id=wordValue(wordChild(style,'basedOn'));
  }
  layers.push(defaults);
  if(layers.some(layer=>wordChild(layer,'pPrChange')||wordChild(layer,'framePr')))return {alignment:null,tabStops:[]};
  const jc=layers.map(layer=>wordChild(layer,'jc')).find(Boolean);
  const stops=new Map();
  for(let i=layers.length-1;i>=0;i--){
   const tabs=wordChild(layers[i],'tabs');
   if(!tabs)continue;
   for(const tab of Array.from(tabs.childNodes)){
    if(tab.namespaceURI!==NS.w||tab.localName!=='tab')continue;
    const val=wordValue(tab),pos=tab.getAttributeNS(NS.w,'pos')??`_${stops.size}`;
    if(val==='clear')stops.delete(pos);
    else if(val)stops.set(pos,val);
   }
  }
  return {alignment:jc?wordValue(jc):'left',tabStops:[...stops.values()],list:layers.some(layer=>wordChild(layer,'numPr'))};
 };
}
function isVanishRun(run){
 const vanish=wordChild(wordChild(run,'rPr'),'vanish');
 if(!vanish)return false;
 const val=vanish.getAttributeNS(NS.w,'val');
 return !val||!/^(?:0|false|off)$/i.test(val);
}
export function isInlineEquationObject(object){
 const mode=object?.layout?.mode;
 if(mode!=='inline'&&mode!=='unknown')return false;
 if(object.layout?.bookmarkName||object.layout?.numberText)return false;
 // A cached mode alone cannot establish that a paragraph contains prose.
 return object.wordPreview?.inline===true;
}
const automaticBookmark=name=>/^(?:_GoBack$|_Toc|OLE_LINK)/i.test(name);
function inlineParagraph(paragraph,explicitInline,alignment,fields,tabStops,list,automaticIds){
 if(!['left','start','both','distribute'].includes(alignment)||fields.some(code=>NUMBERING_FIELD_RE.test(code)))return false;
 if(list&&alignment==='distribute')return false;
 let ambiguous=false,visibleText='',equationCount=0,fieldDepth=0,hasTab=false;
 let eqSegmentIndex=-1,segmentText=[''];
 function visit(node,hiddenRun,inObject){
  if(ambiguous||node.nodeType!==1)return;
  if(node.namespaceURI===NS.w){
   if(['del','moveFrom','rPr','pPr','fldData','fldSimple'].includes(node.localName))return;
   if(node.localName==='bookmarkStart'){ambiguous=!automaticBookmark(node.getAttributeNS(NS.w,'name'));return;}
   if(node.localName==='bookmarkEnd'){ambiguous=!automaticIds().has(node.getAttributeNS(NS.w,'id'));return;}
   if(node.localName==='fldChar'){
    const kind=node.getAttributeNS(NS.w,'fldCharType');
    if(kind==='begin')fieldDepth++;
    else if(kind==='end'&&fieldDepth)fieldDepth--;
    else if(kind!=='separate'||!fieldDepth)ambiguous=true;
    return;
   }else if(node.localName==='instrText'){
    if(!fieldDepth)ambiguous=true;
    return;
   }else if(node.localName==='r'){
    hiddenRun=hiddenRun||isVanishRun(node);
   }else if(node.localName==='object'||node.localName==='pict'||node.localName==='drawing'){
    inObject=true;
   }else if(node.localName==='tab'){
    if(!hiddenRun&&!inObject&&!fieldDepth){hasTab=true;segmentText.push('');}
    return;
   }else if(node.localName==='t'){
    if(!hiddenRun&&!inObject&&!fieldDepth){visibleText+=node.textContent;segmentText[segmentText.length-1]+=node.textContent;}
    return;
   }
  }else if(node.namespaceURI===NS.o&&node.localName==='OLEObject'){
   if(['Equation.DSMT4','Equation.3'].includes(node.getAttribute('ProgID'))){
    equationCount++;
    if(eqSegmentIndex<0)eqSegmentIndex=segmentText.length-1;
   }
   return;
  }
  for(let c=node.firstChild;c;c=c.nextSibling)visit(c,hiddenRun,inObject);
 }
 visit(paragraph,false,false);
 if(ambiguous||fieldDepth||!equationCount)return false;
 // Unlinking a numbered equation removes SEQ and bookmarks, leaving center+right
 // tab stops (direct or inherited) and an equation isolated in its own tab slot
 // (e.g. "<tab>[eq]<tab>label" or "label<tab>[eq]"). Rely on this structural
 // layout instead of label-text regexes so any static numbering format stays classic.
 if(hasTab&&equationCount===1&&tabStops.includes('center')&&tabStops.includes('right')&&
    eqSegmentIndex>=0&&!segmentText[eqSegmentIndex].trim()){
  return false;
 }
 // A cached number or a static label on its own is not surrounding prose.
 const text=visibleText.trim().normalize('NFKC');
 if(text)return !/^[\s\d.()\[\]–-]+$/u.test(text);
 return !list&&(explicitInline||equationCount>1);
}
// Inline classification depends on the entire current paragraph. Compute
// its visible runs, fields and bookmark bounds once, even for many objects.
function inspectParagraph(paragraph,layoutFor,automaticIds){
 const pPr=wordChild(paragraph,'pPr'),owned=wordValue(wordChild(pPr,'pStyle'))==='EquationLab';
 const visible=currentNodes(paragraph);
 const bookmark=owned?visible.find(b=>b.namespaceURI===NS.w&&b.localName==='bookmarkStart'&&/^EL_/i.test(b.getAttributeNS(NS.w,'name'))):null;
 const nodes=bookmark?numberBookmarkNodes(bookmark,paragraph,visible):[];
 const numberText=bookmark?nodes.filter(n=>n.namespaceURI===NS.w&&n.localName==='t').map(n=>n.textContent).join(''):null;
 const numberFormat=bookmark?bookmarkNumberFormat(nodes):null;
 if(!layoutFor)return {bookmark,numberText,numberFormat};
 const {alignment,tabStops,list}=layoutFor(pPr),fields=currentFieldCodes(paragraph,visible);
 const explicitInline=owned&&wordValue(wordChild(pPr,'jc'))==='left';
 const inline=inlineParagraph(paragraph,explicitInline,alignment,fields,tabStops,list,automaticIds);
 const sequence=bookmark?fields.find(code=>/^\s*SEQ\s+EquationLab\b/i.test(code)&&!/\\c\b/.test(code)):null;
 let afterBookmark;
 if(owned&&fields.some(code=>/SEQ EquationLab/.test(code))){
  afterBookmark=new Set();
  for(let i=visible.indexOf(bookmark)+1;i<visible.length;i++){
   const node=visible[i];
   if(node.namespaceURI===NS.o&&node.localName==='OLEObject')afterBookmark.add(node);
  }
 }
 return {owned,bookmark,numberText,numberFormat,alignment,inline,sequence,afterBookmark};
}

function frameMatchesStored(object,preview){
 const frame=object.wordPreview?.oldFrame;
 if(!frame||!Number.isFinite(frame.width)||!Number.isFinite(frame.height))return false;
 return Math.abs(frame.width-preview.width)<=0.2&&Math.abs(frame.height-preview.height)<=0.2;
}
export function previewBoxMatchesStored(object,preview){
 const container=object.element?.parentNode;
 const {oldFrame,retainedPosition}=object.wordPreview?.oldFrame?object.wordPreview:storedWordGeometry(container,object.shape);
 return oldFrame?.width===Number(preview.width.toFixed(3))&&oldFrame?.height===Number(preview.height.toFixed(3))&&
  (!container||container.getAttributeNS(NS.w,'dxaOrig')===String(Math.round(preview.width*20))&&
   container.getAttributeNS(NS.w,'dyaOrig')===String(Math.round(preview.height*20)))&&
  retainedPosition*2===-Math.round(preview.depth*2);
}

export async function storedWordPreviewMatches(zip,object,box,pngSha256,pngBytes){
 if(!previewBoxMatchesStored(object,box))return false;
 const file=zip.file(object.imagePath);
 // A stale image can have the same outer frame but different internal padding.
 return file?._data?.uncompressedSize===pngBytes&&hash(await readDocxPart(file,'nodebuffer'))===pngSha256;
}

export function docxEquationSafetyReason(object){
 if(object.parseError)return object.parseError;
 if(!object.shape||!object.image||!object.imagePath||object.wordPreview?.unresolvedWidth)return 'The object has no supported internal preview layout';
 const container=object.element.parentNode,run=container.parentNode;
 if(container.namespaceURI!==NS.w||container.localName!=='object'||run.namespaceURI!==NS.w||run.localName!=='r'||
    container.getElementsByTagNameNS(NS.o,'OLEObject').length!==1||container.getElementsByTagNameNS(NS.v,'shape').length!==1||
    object.shape.getElementsByTagNameNS(NS.v,'imagedata').length!==1)return 'The object has an ambiguous or unsupported wrapper';
 if(!hasExclusiveWordRun(container))return 'The equation shares a text run with other content; its baseline requires a Word host operation';
 const tracked='Tracked or content-controlled equations require a Word host operation';
 if(run.getElementsByTagNameNS(NS.w,'rPrChange').length)return tracked;
 for(let n=container;n;n=n.parentNode)if(n.namespaceURI===NS.w&&['ins','del','moveFrom','moveTo','sdt'].includes(n.localName))return tracked;
 return null;
}

// This exception only covers operations that keep the source record stream.
// A structural rewrite still uses assertEditableFormula and nativeLatex.
export function assertPreservingEdit(object,ruler){
 if(!object.parseError&&object.previewIssue?.code==='native-layout'){
  // Edit-only document inspections omit object.ruler. Use the actual root.
  const {parsed}=inspectOle(object.ole);
  if(ruler!==undefined&&rulerChange(parsed,ruler)!==null)assertEditableFormula(object);
  nativePreservingLatex(parsed);
  return;
 }
 assertEditableFormula(object);
}

function checkCompactInline(value){
 if(value!==undefined&&typeof value!=='boolean')throw Error('Invalid compactInline option');
}

// Old documents carry no mode flag. Compare the original ink box at the
// document's scale, before changing any characters, fonts or sizing.
export async function compactInlineForEdit(object,compactInline,render){
 if(compactInline===false||!isInlineEquationObject(object))return false;
 if(compactInline===true)return true;
 if(!object.wordPreview?.oldFrame)return false;
 const {widthTwips,heightTwips,retainedPosition}=object.wordPreview;
 const {renderNative,alignWordPreviewBaseline}=await loadRenderer();
 const original=await (render??renderNative)(object.ole,{compactInline:true,raster:false});
 // Word can retain an older run position even after replacing the frame.
 if(frameMatchesStored(object,wordPreviewBox(original,{widthTwips,heightTwips})))return true;
 // A previous in-place PDF can also have extra space below the ink. This
 // comparison must never impose a stale live baseline on a file copy.
 if(!(retainedPosition<0))return false;
 try{
  const aligned=alignWordPreviewBaseline(original,object.wordPreview);
  return frameMatchesStored(object,wordPreviewBox(aligned,object.wordPreview));
 }catch{return false;}
}

export async function inspectDocx(buffer,options) {
  if(buffer?.byteLength>DOCX_BYTES)throw Error('DOCX input exceeds 128 MiB');
  return inspectWordPackage(await JSZip.loadAsync(buffer),options);
}

// Each default/first/even header and footer can independently link to the
// previous section. A section's terminating body block locates its geometry.
function headerFooterOwners(doc,{links,kinds}){
 const active=new Map(),owners=new Map(),uncertain=new Set();
 const body=wordChild(doc.documentElement,'body');
 let lastBlock;
 for(const block of Array.from(body?.childNodes??[])){
  if(block.namespaceURI!==NS.w)continue;
  lastBlock=block;
  const section=block.localName==='sectPr'?block:wordChild(wordChild(block,'pPr'),'sectPr');
  if(!section)continue;
  const seen=new Set();
  for(const ref of Array.from(section.childNodes)){
   if(ref.namespaceURI!==NS.w||!['headerReference','footerReference'].includes(ref.localName))continue;
   const kind=ref.localName==='headerReference'?'header':'footer',type=ref.getAttributeNS(NS.w,'type')??'default';
   const slot=kind+':'+type,rel=links.get(ref.getAttributeNS(NS.r,'id'));
   if(!['default','first','even'].includes(type)||seen.has(slot)||rel?.kind!==kind){
    uncertain.add(kind);continue;
   }
   seen.add(slot);
   active.set(slot,rel.part);
  }
  for(const part of new Set(active.values())){
   if(!owners.has(part))owners.set(part,{blocks:[]});
   owners.get(part).blocks.push(block);
  }
 }
 // A missing final sectPr leaves the inherited page size unknown.
 if(lastBlock?.localName!=='sectPr')for(const part of active.values())owners.get(part).uncertain=true;
 for(const [part,owner] of owners)if(uncertain.has(kinds.get(part)))owner.uncertain=true;
 return owners;
}

function retainedPreviewLimits(object,geometry,styles,owner){
 let uncertain=owner?.uncertain;
 const resolve=(paragraph,options)=>{
  if(!owner){
   const size=geometry(paragraph,options);
   uncertain=size.limitToFrame;
   return size;
  }
  let narrowest,narrowestBlock;
  for(const previewBodyBlock of owner.blocks){
   try{
    // Keep the story paragraph's own style and indents. Only the section
    // comes from the main story. Negative indents cannot enlarge its bounds.
    const size=geometry(paragraph,{previewBodyBlock});
    if(size.limitToFrame)uncertain=true;
    if(!size.widthTwips)continue;
    size.widthTwips+=Math.min(0,size.leftIndentTwips+size.rightIndentTwips);
    if(size.widthTwips<=0){uncertain=true;continue;}
    if(!narrowest||size.widthTwips<narrowest.widthTwips){narrowest=size;narrowestBlock=previewBodyBlock;}
   }catch{uncertain=true;}
  }
  // Indents subtract the same amount in every section. Reuse only the
  // narrowest block, never another paragraph's computed width or frame.
  if(!uncertain&&owner.blocks.length>1&&narrowest.widthTwips>1)owner.blocks=[narrowestBlock];
  return narrowest;
 };
 const limits=wordObjectPreviewLimits(object.element.parentNode,resolve,styles,object.imagePath);
 if(uncertain){
  // Still respect a narrower valid owner or table cell. Without a measurable
  // frame, neither copy writer can safely fall back to a blank page.
  const width=limits.oldFrame?.width;
  if(Number.isFinite(width)&&width>0)limits.widthTwips=Math.min(limits.widthTwips??Infinity,width*20);
  else limits.unresolvedWidth=true;
 }
 return limits;
}

// Hash all streams, not only Equation Native. A different OLE container
// must go through its own parsing and size checks. Public rows own their
// nested metadata, even when several objects point to the same part.
function inspectDocumentOle(ole,mode,cache){
  const key=mode+':'+hash(ole);
  const hit=cache.get(key);
  if(hit)return structuredClone(hit);
  let inspected,parseError,previewIssue;
  try{inspected=inspectOle(ole);}catch(error){parseError=error.message;previewIssue=formulaIssue(error,'native-parse');}
  const result={nativeSha256:inspected?hash(inspected.native):null,parseError};
  if(mode!=='index'){
    let latex,previewLatex,previewError=parseError;
    if(inspected){
      try{latex=nativeLatex(inspected.parsed);}
      catch(error){
        previewError=error.message;previewIssue=formulaIssue(error,'native-unsupported');
        try{previewLatex=nativePreviewLatex(inspected.parsed);}catch{/* The stored preview may still be usable. */}
      }
    }
    Object.assign(result,{latex,previewLatex,previewError,previewIssue});
    if(mode==='full'){
      let typography,typographyError=parseError;
      if(inspected)try{typography=readTypography(ole,inspected);}catch(error){typographyError=error.message;}
      Object.assign(result,{typography,typographyError,ruler:inspected?nativeRuler(inspected.parsed):[],
        characters:inspected?characters(inspected.parsed):[],application:inspected?.parsed.application});
    }
  }
  // Reference the metadata already held by the inventory. No CFB tree or
  // inflated stream survives here, including for the native-only check.
  const cost=mode==='index'?512:2048+2*((result.latex?.length??0)+(result.previewLatex?.length??0))
    +(mode==='full'?32768+512*result.characters.length+32*(inspected?.native.length??0):0);
  cache.set(key,result,cost);
  return result;
}

async function inspectWordPackage(zip,{checkpoint,nativeIndexOnly=false,verifyParts=false,wordCatalogueOnly=false,wordDirectoryActiveIndex,wordPreviewLimits=false,editIndices,numberingScans,numberingOnly=false,typographyPatch=false}={}) {
  const wordDirectory=wordDirectoryActiveIndex!==undefined;
  // A pending editor preview can run before parsing the main document XML.
  if(checkpoint)await checkpoint();
  const lookup=docxPartLookup(zip),budget={remaining:DOCX_BYTES};
  const readXml=entry=>readDocxPart(entry,'string',budget);
  const rootRelationships=zip.file(lookup('_rels/.rels'));
  if(!rootRelationships)throw Error('Word document is missing its package relationships');
  const root=parseXml(await readXml(rootRelationships));
  const documentRelationships=Array.from(root.getElementsByTagNameNS(NS.rels,'Relationship')).filter(r=>r.getAttribute('Type')===`${NS.r}/officeDocument`);
  if(documentRelationships.length!==1||documentRelationships[0].getAttribute('TargetMode')==='External')throw Error('Word document has an invalid main document relationship');
  const mainTarget=documentRelationships[0].getAttribute('Target');
  if(!mainTarget||/^[a-z][a-z\d+.-]*:/i.test(mainTarget)||mainTarget.startsWith('//'))throw Error('Word document main part must be an internal package path');
  const mainPart=lookup(resolveDocxPart(mainTarget,'_root.xml'));
  if(!zip.file(mainPart))throw Error('Word document main part is missing');
  const doc=parseXml(await readXml(zip.file(mainPart)));
  if(checkpoint)await checkpoint();
  const objects = [];
  let styles=null,layoutFor=()=>({alignment:null,tabStops:[]});
  const paragraphPreviews=new WeakMap(),references=new Map();
  const oleDescriptions=new ByteCache(500,2*1024*1024);
  let hasLegacyNumbering=false,ommlCount=0;
  const stories=await docxStories(zip,mainPart,lookup,wordCatalogueOnly||wordDirectory,budget);
  const {mainRelationships}=stories;
  for (const part of stories.parts) {
  const partDoc=part===mainPart?doc:parseXml(await readXml(zip.file(part)));
  // Bookmarks and REF fields do not need a relationships part. Scan each
  // story once, even when there is no OLE object to enumerate there.
  const numberingScan=nativeIndexOnly||editIndices?null:scanWordNumberingPart(partDoc,part);
  ommlCount+=numberingScan?.ommlCount??partDoc.getElementsByTagNameNS('http://schemas.openxmlformats.org/officeDocument/2006/math','oMath').length;
  let automatic;
  const automaticIds=()=>automatic??=new Set((numberingScan?.bookmarks??Array.from(partDoc.getElementsByTagNameNS(NS.w,'bookmarkStart'),node=>({
    name:node.getAttributeNS(NS.w,'name'),key:node.getAttributeNS(NS.w,'id')
  }))).filter(({name,key})=>key&&automaticBookmark(name)).map(({key})=>key));
  if(numberingScan){
    numberingScans?.set(partDoc,numberingScan);
    if(!wordCatalogueOnly)for(const {instruction,reviewState} of numberingScan.fields){
      if(instruction.type!=='REF'||!instruction.target||reviewState==='del'||reviewState==='moveFrom')continue;
      const key=asciiLower(instruction.target);
      references.set(key,(references.get(key)??0)+1);
    }
  }
  const relPart=docxRelationshipsPart(zip,part,lookup);
  if(!zip.file(relPart)){if(checkpoint)await checkpoint();continue;}
  const rels=part===mainPart?mainRelationships:parseXml(await readXml(zip.file(relPart)));
  if(part===mainPart&&!nativeIndexOnly&&!wordCatalogueOnly){
    const entry=relatedMetadataPart(zip,rels,mainPart,'styles','word/styles.xml',lookup);
    if(entry){
     const xml=await readXml(entry);
     try{styles=parseXml(xml);}catch{/* Unreadable styles cannot establish an inline paragraph. */}
    }
    layoutFor=paragraphLayout(styles);
  }
  const contexts=numberingScan&&!wordCatalogueOnly&&numberingScan.index.macros.length?mathTypeContexts(numberingScan):null;
  if(part===mainPart&&numberingScan)hasLegacyNumbering=numberingScan.fields.some(({instruction})=>instruction.type==='SEQ'&&instruction.family==='equationlab');
  if(checkpoint)await checkpoint();
  const counters=numberingScan&&!wordCatalogueOnly?paragraphCounters(currentNodes(partDoc.documentElement)):null;
  const byId = new Map(Array.from(rels.documentElement.childNodes).filter(n=>n.nodeType===1).map(n=>[n.getAttribute('Id'),n]));
  const embedded=numberingScan?numberingScan.objects.map(object=>object.node):Array.from(partDoc.getElementsByTagNameNS(NS.o,'OLEObject'));
  for(const e of embedded) {
    const progId = e.getAttribute('ProgID'); if(!['Equation.DSMT4','Equation.3'].includes(progId)) continue;
    const id=e.getAttributeNS(NS.r,'id'), rel=byId.get(id); if(!rel || rel.getAttribute('TargetMode')==='External') throw Error('Missing embedded relationship');
    const path=lookup(resolveDocxPart(rel.getAttribute('Target'),part)); if(!zip.file(path)) throw Error('Missing embedded object part');
    // Inflate every embedded equation so a damaged ZIP entry still fails a copy.
    // Only addressed objects need native records, layout bounds and a preview.
    const index=objects.length,ole=await readDocxPart(zip.file(path),'nodebuffer',budget);
    if(editIndices&&!editIndices.has(index)){objects.push({index,part,path,oleSha256:hash(ole)});continue;}
    const catalogue=wordCatalogueOnly||wordDirectory&&index!==wordDirectoryActiveIndex;
    const mode=nativeIndexOnly||numberingOnly?'index':editIndices||catalogue||typographyPatch?'text':'full';
    const description=inspectDocumentOle(ole,mode,oleDescriptions);
    const {nativeSha256,parseError,latex,previewLatex,previewError,previewIssue}=description;
    const shape=wordCatalogueOnly||nativeIndexOnly&&!verifyParts?null:e.parentNode.getElementsByTagNameNS(NS.v,'shape')[0];
    const image=shape?.getElementsByTagNameNS(NS.v,'imagedata')[0];
    const imagePath=storedImagePath(image&&byId.get(image.getAttributeNS(NS.r,'id')),part,lookup);
    if(nativeIndexOnly){
      objects.push({part,path,mainDocument:part===mainPart,parseError,nativeSha256,...verifyParts?{oleSha256:hash(ole),imagePath,element:e,shape}:{}});
      if(checkpoint)await checkpoint();
      continue;
    }
    let paragraph=e;while(paragraph&&!(paragraph.namespaceURI===NS.w&&paragraph.localName==='p'))paragraph=paragraph.parentNode;
    let details=paragraphPreviews.get(paragraph);
    if(paragraph&&(!details||!catalogue&&details.inline===undefined)){
      details=inspectParagraph(paragraph,catalogue?null:layoutFor,automaticIds);
      paragraphPreviews.set(paragraph,details);
    }
    const {owned=false,bookmark,numberText=null,numberFormat:format,alignment,inline=false,sequence,afterBookmark}=details??{};
    let directoryLayout;
    if(catalogue||wordPreviewLimits&&numberingScan&&part===mainPart){
      // Read the visible field result only. The live chunk may start after
      // chapter/section counters, and may contain incomplete or ambiguous fields.
      const {objectCounts,objectByNode}=numberingScan.index;
      const unambiguous=objectCounts.get(objectByNode.get(e).location.paragraph)===1;
      const display=unambiguous?(mathTypeNumberLayout(numberingScan,e)?.numberText??(format?numberText:null)):null;
      directoryLayout={numberText:display,bookmarkName:bookmark?.getAttributeNS(NS.w,'name')??null};
      // The first directory historically counts main-story REF fields only.
      // Later stories contribute to the full layout, never to this projection.
      if(!catalogue&&directoryLayout.bookmarkName)directoryLayout.referenceCount=references.get(asciiLower(directoryLayout.bookmarkName))??0;
    }
    if(catalogue){
      objects.push({index:objects.length,part,mainDocument:true,path,progId,nativeSha256,latex,previewLatex,numberText:directoryLayout.numberText,parseError,previewError,previewIssue,imagePath,layout:directoryLayout});
      if(checkpoint)await checkpoint();
      continue;
    }
    const wordPreview={inline};
    const layout={owned,bookmarkName:bookmark?.getAttributeNS(NS.w,'name')??null,numberText,
      mode:!owned?'unknown':alignment==='center'?'display':'inline'};
    if(afterBookmark)layout.mode=afterBookmark.has(e)?'numbered-left':'numbered-right';
    if(editIndices){
      objects.push({index,ole,path,imagePath,parseError,previewError,previewLatex,previewIssue,nativeSha256,element:e,shape,image,partDoc,part,rels,relPart,layout,wordPreview});
      continue;
    }
    const context=counters.get(paragraph)??initialCounters();
    layout.chapter=context.ELChapter;layout.section=context.ELSection;
    if(bookmark){
      layout.numberFormat=format;
      const reset=sequence&&/\\r\s+(\d+)/.exec(sequence);layout.equation=sequence?(reset?Number(reset[1]):context.EquationLab+1):null;
      if(reset)layout.equationReset=Number(reset[1]);
    }
    const mathTypeLayout=contexts&&mathTypeNumberLayout(numberingScan,e,contexts);
    if(mathTypeLayout)Object.assign(layout,mathTypeLayout);
    objects.push({index,path,part,mainDocument:part===mainPart,progId,ole,...description,layout,wordPreview,element:e,shape,image,imagePath,partDoc,rels,relPart});
    if(directoryLayout){
      const row=objects.at(-1);
      row.directoryLayout=directoryLayout;
      if(layout.bookmarkName||layout.numberingFamily==='mathtype')row.directoryReferenceCount=references.get(asciiLower(layout.bookmarkName??''))??0;
    }
    if(checkpoint)await checkpoint();
  }
  }
  if(wordCatalogueOnly)return {objects,ommlCount};
  if(!nativeIndexOnly&&!editIndices)for(const {layout} of objects){
    if(layout.bookmarkName||layout.numberingFamily==='mathtype')layout.referenceCount=references.get(asciiLower(layout.bookmarkName??''))??0;
  }
  let numberFormat=null,numberingRevision=0;
  const settingsEntry=relatedMetadataPart(zip,mainRelationships,mainPart,'settings','word/settings.xml',lookup);
  const settings=settingsEntry?parseXml(await readXml(settingsEntry)):null;
  if(settings){
    const variables=Array.from(settings.getElementsByTagNameNS(NS.w,'docVar'));
    const revision=variables.find(node=>node.getAttributeNS(NS.w,'name')==='EquationLabNumberingRevision')?.getAttributeNS(NS.w,'val');
    if(revision&&/^\d+$/.test(revision)&&Number(revision)<=2147483646)numberingRevision=Number(revision);
    const variable=variables.find(node=>node.getAttributeNS(NS.w,'name')==='EquationLabNumberFormat');
    if(variable){const value=variable.getAttributeNS(NS.w,'val');try{previewNumberFormat(value);numberFormat=value;}catch{/* Unknown document settings never become a write instruction. */}}
  }
  if(wordPreviewLimits){
    const geometry=documentGeometry(doc,{styles,settings,preserveParagraph:true});
    let owners;
    for(const object of objects){
      if(!object.element)continue;
      const kind=stories.kinds.get(object.part),story=kind==='header'||kind==='footer';
      if(story&&owners===undefined)owners=headerFooterOwners(doc,stories);
      const owner=story?owners.get(object.part)??{blocks:[],uncertain:true}:undefined;
      const limits=retainedPreviewLimits(object,geometry,styles,owner);
      Object.assign(object.wordPreview,limits);
    }
  }
  const legacyNumbers=objects.some(object=>object.layout?.bookmarkName&&object.layout.numberingFamily!=='mathtype');
  const customEntry=relatedMetadataPart(zip,root,'_root.xml','custom-properties','docProps/custom.xml',lookup);
  if((numberFormat===null||!legacyNumbers)&&customEntry){
   let custom;
   const xml=await readXml(customEntry);
   try{custom=parseXml(xml);}
   catch(error){
    // The full inspector may legitimately ignore this part when an Equation
    // Lab numbering default is already authoritative. Preserve that exact
    // acceptance boundary without doing numbering scans on the common path.
    if(nativeIndexOnly||editIndices)return inspectWordPackage(zip,{checkpoint,wordPreviewLimits});
    throw error;
   }
   const property=Array.from(custom.getElementsByTagName('*')).find(n=>n.localName==='property'&&n.getAttribute('name')==='MTEquationNumber2');
   if(property){const value=property.textContent;try{previewNumberFormat(value);numberFormat=value;}catch{/* Unsupported MathType tokens remain host-owned. */}}
  }
  return {zip,doc,mainPart,objects,numberFormat,numberingRevision,hasLegacyNumbering,ommlCount};
}

export async function assertDocxCopyWritable(zip,mainPart) {
  const budget={remaining:DOCX_BYTES};
  if(Object.keys(zip.files).some(name=>/^_xmlsignatures\//i.test(name))) {
    throw Error('Signed documents cannot be changed by the copy engine');
  }
  const rootRelsName=Object.keys(zip.files).find(name=>name.toLowerCase()==='_rels/.rels');
  if(rootRelsName&&zip.file(rootRelsName)) {
    const rootRels=parseXml(await readDocxPart(zip.file(rootRelsName),'string',budget));
    const signed=Array.from(rootRels.getElementsByTagName('*'))
      .some(node=>node.localName==='Relationship'&&/\/digital-signature\/origin$/i.test((node.getAttribute('Type')??'').trim()));
    if(signed)throw Error('Signed documents cannot be changed by the copy engine');
  }
  const relationshipFile=zip.file(docxRelationshipsPart(zip,mainPart));
  const relationships=relationshipFile?parseXml(await readDocxPart(relationshipFile,'string',budget)):null;
  const links=Array.from(relationships?.getElementsByTagNameNS(NS.rels,'Relationship')??[])
    .filter(link=>link.getAttribute('Type')===NS.r+'/settings');
  if(links.length>1||links[0]?.getAttribute('TargetMode')==='External') {
    throw Error('Ambiguous document settings relationship');
  }
  const settingsPath=links.length?docxPartName(zip,resolveDocxPart(links[0].getAttribute('Target'),mainPart)):null;
  if(settingsPath&&!zip.file(settingsPath))throw Error('DOCX settings part is missing');
  for(const name of new Set([settingsPath,posix.join(posix.dirname(mainPart),'settings.xml')])) {
    if(!name||!zip.file(name))continue;
    const settings=parseXml(await readDocxPart(zip.file(name),'string',budget));
    const protectedDocument=Array.from(settings.getElementsByTagNameNS(NS.w,'documentProtection'))
      .some(node=>/^(?:1|true|on)$/i.test(node.getAttributeNS(NS.w,'enforcement')??''));
    if(protectedDocument)throw Error('Protected documents require an authorized Word host operation');
  }
}

export async function editDocx(buffer,index,replacements,{typography,ruler,compactInline}={}) {
  if(replacements==null)throw Error('Invalid character replacement');
  if(typography?.styles)await prepareTypographyFonts(typography);
  return updateDocx(buffer,index,ole=>editFormulaOle(ole,{replacements,typography}),ruler,compactInline,true);
}

export async function replaceDocxEquation(buffer,index,latex,{typography,ruler,compactInline}={}) {
  if(typeof latex!=='string')throw Error('Formula must be LaTeX text');
  if(typography?.styles)await prepareTypographyFonts(typography);
  return updateDocx(buffer,index,ole=>editFormulaOle(ole,{latex,typography}),ruler,compactInline);
}

/** Apply exact, independently bound equation edits in one package pass. */
export async function editDocxBatch(buffer,edits,{compactInline,signal=currentRenderSignal()}={}) {
  signal?.throwIfAborted();
  checkCompactInline(compactInline);
  if(!Array.isArray(edits)||edits.length===0)throw Error('Expected a nonempty equation edit list');
  const editIndices=new Set(edits.map(edit=>edit?.index));
  const document=await inspectWordPackage(await JSZip.loadAsync(buffer),{wordPreviewLimits:true,editIndices});
  await assertDocxCopyWritable(document.zip,document.mainPart);
  const seen=new Set();
  const replacementsBySource=new ByteCache(500,4*1024*1024);
  const allowed=new Set(['index','expectedNativeSha256','latex','replacements','typography','ruler','compactInline']);
  const updates=edits.map(edit=>{
    if(!edit||typeof edit!=='object'||Array.isArray(edit)||Object.keys(edit).some(key=>!allowed.has(key)))throw Error('Invalid equation edit');
    const {index,expectedNativeSha256,latex,replacements,typography,ruler}=edit;
    checkCompactInline(edit.compactInline);
    if(!Number.isSafeInteger(index)||index<0||seen.has(index))throw Error('Equation indices must be distinct nonnegative integers');
    seen.add(index);
    const object=document.objects[index];
    if(!/^[a-f0-9]{64}$/.test(expectedNativeSha256??'')||object?.nativeSha256!==expectedNativeSha256)throw Error(`Equation ${index} does not match its expected Native hash`);
    if(latex!==undefined&&(typeof latex!=='string'||!latex.trim()||replacements!==undefined))throw Error('Choose either nonempty LaTeX or character replacements');
    if(replacements!==undefined&&(!replacements||typeof replacements!=='object'||Array.isArray(replacements)||Object.keys(replacements).length===0))throw Error('Expected nonempty character replacements');
    if(latex===undefined&&replacements===undefined&&typography===undefined&&ruler===undefined&&(edit.compactInline??compactInline)===undefined)throw Error('Equation edit has no operation');
    if(typography!==undefined&&(!typography||typeof typography!=='object'||Array.isArray(typography)))throw Error('Invalid typography patch');
    const transform=ole=>{
      // Only a plain text replacement has a complete primitive cache key.
      // Structured edits always pass through their own option validation.
      if(latex===undefined||typography!==undefined)return editFormulaOle(ole,{latex,replacements,typography});
      const key=hash(ole)+':'+latex;
      let result=replacementsBySource.get(key);
      if(!result){
        result=editFormulaOle(ole,{latex});
        replacementsBySource.set(key,result,result.buffer.byteLength);
      }
      return result;
    };
    return {object,transform,ruler,preserving:latex===undefined,compactInline:edit.compactInline??compactInline};
  });
  for(const {typography} of edits)if(typography?.styles)await prepareTypographyFonts(typography);
  return updateDocxObjects(buffer,document,updates,signal);
}

// Both numbering writers must check all stories, including those without OLE
// relationships. Names are document-wide, but start/end IDs belong to a story.
export async function indexNumberingBookmarks(scans,checkpoint){
 const bookmarkNames=new Map(),bookmarkIDs=new Map();
 let scanned=0;
 for(const [doc,scan] of scans){
  const ids=new Map();bookmarkIDs.set(doc,ids);
  for(const bookmark of scan.bookmarks){
   const name=asciiLower(bookmark.name);
   bookmarkNames.set(name,(bookmarkNames.get(name)??0)+1);
   ids.set(bookmark.key,(ids.get(bookmark.key)??0)+1);
   if(checkpoint&&++scanned%32===0)await checkpoint();
  }
 }
 return {bookmarkNames,bookmarkIDs};
}

export function markReferences(scans,names,changedParts){
 let count=0,locked=0;
 if(!names.size)return {markedForUpdate:0,locked:0};
 for(const {doc,part,fields,structural} of scans.values()){
  if(structural.some(issue=>issue.code==='unclosed-nested-field'))throw Error('Malformed nested reference field');
  for(const {instruction,node,end,locked:fieldLocked} of fields){
   if(end===null||!['REF','PAGEREF'].includes(instruction.type)||!instruction.target||!names.has(asciiLower(instruction.target)))continue;
   if(fieldLocked){locked++;continue;}
   node.setAttributeNS(NS.w,'w:dirty','true');
   changedParts.set(part,doc);count++;
  }
 }
 return {markedForUpdate:count,locked};
}

export function sharedNumberRangeNodes(object,paragraph,scan){
 const name=object.layout.bookmarkName;
 const bookmark=name&&scan.index.bookmarkByName.get(asciiLower(name));
 const envelope=scan.index.outerMacro.get(bookmark);
 if(!envelope||envelope.locked||envelope.reviewState!=='unchanged'||scan.structural.length)throw Error('编号域结构需要在 Word 中处理');
 const prefix=envelope.codeParts.filter(p=>p.text!==undefined&&p.position<bookmark.start).map(p=>p.text).join('');
 const suffix=envelope.codeParts.filter(p=>p.text!==undefined&&p.position>bookmark.end).map(p=>p.text).join('');
 if(!/^\s*MACROBUTTON\s+MTPlaceRef(?:\s+\\\*\s+(?:MERGEFORMAT|CHARFORMAT))*\s*$/i.test(prefix)||suffix.trim())throw Error('编号域包含自定义文字，请在 Word 中保留处理');
 const fields=scan.index.fieldsInside(envelope),increments=fields.filter(f=>f.start<bookmark.start);
 if(increments.length!==1||increments[0].instruction.role!=='equation'||!increments[0].instruction.hidden||increments[0].instruction.repeat)throw Error('编号的隐藏计数器不完整');
 if(fields.some(f=>f.instruction.type!=='SEQ'||f.instruction.family!=='mathtype'||f.instruction.unknownSwitches.length||f.locked||f.reviewState!=='unchanged'||f.start>bookmark.start&&f.end>bookmark.end))throw Error('编号域包含不支持的字段');
 const bookmarks=scan.index.bookmarkStartsInside(envelope);
 if(bookmarks.length!==1||bookmarks[0]!==bookmark)throw Error('编号域包含其他引用书签，请在 Word 中保留处理');
 let first=envelope.node;while(first&&first.parentNode!==paragraph)first=first.parentNode;
 if(!first)throw Error('编号域跨越了段落边界');
 const result=new Set();let depth=0,done=false;
 for(let node=first;node;node=node.nextSibling){
  result.add(node);
  for(const field of currentNodes(node).filter(n=>n.namespaceURI===NS.w&&n.localName==='fldChar')){
   const kind=field.getAttributeNS(NS.w,'fldCharType');if(kind==='begin')depth++;else if(kind==='end')depth--;
  }
  if(depth===0){done=true;break;}
 }
 if(!done||result.has(object.element.parentNode.parentNode))throw Error('编号域与公式对象边界重叠');
 return result;
}

/** Change standalone equation paragraphs without touching their native OLE bytes.
 * Existing prose, revision markup, custom fields and bookmarks require a host
 * range operation and are rejected here rather than discarded. */
export async function arrangeDocx(buffer,{indices,layout={},defaultNumberingFamily='equationlab',onReferences}={}) {
  if(!['equationlab','mathtype'].includes(defaultNumberingFamily))throw Error('Invalid numbering family');
  const numberingScans=new Map();
  const {zip,doc,objects,mainPart}=await inspectDocx(buffer,{numberingScans,numberingOnly:true}),targets=indices??objects.map(o=>o.index);
  await assertDocxCopyWritable(zip,mainPart);
  const documentFamily=objects.some(o=>o.layout.bookmarkName&&o.layout.numberingFamily!=='mathtype')?'equationlab':objects.some(o=>o.layout.numberingFamily==='mathtype')?'mathtype':defaultNumberingFamily;
  if(!Array.isArray(targets)||!targets.length||new Set(targets).size!==targets.length)throw Error('请选择互不重复的公式');
  const serializer=new XMLSerializer(),changedParts=new Map(),names=new Set();
  const {bookmarkNames,bookmarkIDs}=await indexNumberingBookmarks(numberingScans);
  const existingBookmarks=new Set(bookmarkNames.keys()),existingBookmarkIds=new Set(bookmarkIDs.get(doc)?.keys());
  const mainRelationships=objects.find(o=>o.mainDocument)?.rels;
  const stylesEntry=relatedMetadataPart(zip,mainRelationships,mainPart,'styles','word/styles.xml');
  const settingsEntry=relatedMetadataPart(zip,mainRelationships,mainPart,'settings','word/settings.xml');
  const styles=stylesEntry?parseXml(await readDocxPart(stylesEntry,'string')):null;
  const settingsXml=settingsEntry?await readDocxPart(settingsEntry,'string'):null;
  const settings=settingsXml?parseXml(settingsXml):null;
  const enableFirstFieldUpdate=layout.mode?.startsWith('numbered-')&&settingsXml===`<w:settings xmlns:w="${NS.w}">${generatedCompatibility}</w:settings>`&&
   isFieldlessEquationLabExport(zip,mainPart,doc,objects,mainRelationships);
  const geometries=new WeakMap();
  // Numbered targets are standalone body paragraphs in document order.
  // Consume intervening paragraphs once and count replacements, not originals.
  const numbered=layout.mode?.startsWith('numbered-');
  const paragraphs=numbered?currentNodes(doc.documentElement).filter(n=>n.namespaceURI===NS.w&&n.localName==='p'):[];
  const context=initialCounters();
  let cursor=0,first=true;
  for(const index of [...targets].sort((a,b)=>a-b)) {
    const o=objects[index];if(!o)throw Error('公式不存在');
    if(numbered&&!o.mainDocument)throw Error('章节编号目前只支持正文，脚注、尾注和页眉页脚请单独设置');
    if(o.layout.bookmarkName&&bookmarkNames.get(asciiLower(o.layout.bookmarkName))!==1)throw Error('编号书签重名，请在 Word 中处理');
    const run=o.element.parentNode.parentNode,p=run.parentNode;
    if(run.localName!=='r'||p.localName!=='p')throw Error('此公式包含特殊包装，暂不能更改段落编排');
    if(Array.from(run.childNodes).some(n=>n.nodeType===1&&!['rPr','object'].includes(n.localName)))throw Error('公式与正文处于同一段落，请先在 Word 中分段，以保留正文');
    if(['sectPr','pPrChange','framePr','numPr'].some(tag=>p.getElementsByTagNameNS(NS.w,tag).length))throw Error('段落包含节设置、修订或特殊版式，请在 Word 中单独编排');
    if(p.getElementsByTagNameNS(NS.o,'OLEObject').length!==1)throw Error('一个段落中有多个公式，请在 Word 中分段后编排');
    const owned=o.layout.owned,shared=o.layout.numberingFamily==='mathtype';
    const sharedNodes=shared?sharedNumberRangeNodes(o,p,numberingScans.get(o.partDoc)):new Set();
    if(owned&&!shared&&fieldCodes(p).some(code=>!/^\s*SEQ (EquationLab|ELChapter|ELSection)\b/.test(code)))throw Error('段落含其他编号域，暂不能替换');
    const allowed=owned?['pPr','r','bookmarkStart','bookmarkEnd','fldSimple']:['pPr','r'];
    let inNumber=false;const hiddenShapes=[];
    for(const node of Array.from(p.childNodes).filter(n=>n.nodeType===1)) {
      if(sharedNodes.has(node))continue;
      if(node!==run&&emptyHiddenShapeRun(node)){hiddenShapes.push(node);continue;}
      if(node.localName==='bookmarkStart'&&/^EL_/i.test(node.getAttributeNS(NS.w,'name')))inNumber=true;
      if(node.namespaceURI!==NS.w||!allowed.includes(node.localName))throw Error('段落包含自定义内容，请在 Word 中选中独立公式');
      if(node.localName==='r'&&node!==run&&((!inNumber&&node.textContent.trim())||Array.from(node.childNodes).some(n=>n.nodeType===1&&!(inNumber?['rPr','tab','t','fldChar','instrText']:['rPr','tab','t']).includes(n.localName))))throw Error('公式与正文处于同一段落，请先在 Word 中分段，以保留正文');
      if(node.localName==='fldSimple'&&!/^SEQ (EquationLab|ELChapter|ELSection)\b/.test(node.getAttributeNS(NS.w,'instr')))throw Error('段落含其他编号域，暂不能替换');
      if(node.localName==='bookmarkStart'&&!/^EL_/i.test(node.getAttributeNS(NS.w,'name')))throw Error('段落含其他引用书签，暂不能替换');
      if(node.localName==='bookmarkEnd')inNumber=false;
    }
    let name=o.layout.bookmarkName,id;
    if(name){
      const b=numberingScans.get(o.partDoc).index.bookmarkByName.get(asciiLower(name));
      if(bookmarkIDs.get(o.partDoc).get(b.key)!==1)throw Error('编号书签 ID 重复，请在 Word 中处理');
      id=Number(b.key);existingBookmarks.delete(asciiLower(name));existingBookmarkIds.delete(b.key);
    }
    if(!geometries.has(o.partDoc))geometries.set(o.partDoc,documentGeometry(o.partDoc,{styles,settings}));
    const {heightTwips,...geometry}=geometries.get(o.partDoc)(p,{style:layout.style??'EquationLab'});
    const opts={numberingFamily:o.layout.bookmarkName?(shared?'mathtype':'equationlab'):documentFamily,...layout,...geometry,existingBookmarks,existingBookmarkIds};
    if(o.layout.bookmarkName&&opts.numberingFamily!==(shared?'mathtype':'equationlab'))throw Error('编号计数链需要在 Word 中统一后再更改');
    if(numbered){
      while(cursor<paragraphs.length&&paragraphs[cursor]!==p)advanceCounters(context,paragraphs[cursor++]);
      if(cursor===paragraphs.length)throw Error('无法确定编号段落的位置，请在 Word 中处理');
      cursor++;
      if(/#[CS]/.test(layout.numberFormat??'')&&(context.ELChapter===null||context.ELSection===null)){
        const marker=parseXml(`<root xmlns:w="${NS.w}">${chapterBreak({chapter:layout.chapter??1,section:layout.section??1,resetEquation:false,numberingFamily:opts.numberingFamily})}</root>`).documentElement.firstChild;
        p.parentNode.insertBefore(o.partDoc.importNode(marker,true),p);advanceCounters(context,marker);
      }
      const retainedReset=layout.resetEquation!==false&&Number.isSafeInteger(o.layout.equationReset)?o.layout.equationReset:null;
      opts.equation=first&&layout.resetEquation?(layout.equation??1):retainedReset??context.EquationLab+1;
      opts.chapter=context.ELChapter??layout.chapter??1;opts.section=context.ELSection??layout.section??1;
      if(name){opts.bookmarkName=name;opts.bookmarkId=id;names.add(asciiLower(name));}opts.resetEquation=first&&!!layout.resetEquation||retainedReset!==null;
    }
    else if(name)throw Error('此公式已带引用书签；取消编号会使引用失效，请保留编号');
    fitStoredWordObjectPreview(o.element.parentNode,{widthTwips:geometry.widthTwips,heightTwips});
    const result=equationLayout(hiddenShapes.map(n=>serializer.serializeToString(n)).join('')+serializer.serializeToString(run),opts),replacement=parseXml(`<root xmlns:w="${NS.w}" xmlns:r="${NS.r}" xmlns:v="${NS.v}" xmlns:o="${NS.o}">${result.xml}</root>`).documentElement.firstChild;
    p.parentNode.replaceChild(o.partDoc.importNode(replacement,true),p);changedParts.set(o.part,o.partDoc);first=false;
    if(numbered)advanceCounters(context,replacement);
  }
  const references=markReferences(numberingScans,names,changedParts);
  onReferences?.(references);
  for(const [name,doc]of changedParts)zip.file(name,serializer.serializeToString(doc));
  if(enableFirstFieldUpdate){
    const node=settings.createElementNS(NS.w,'w:updateFields');
    node.setAttributeNS(NS.w,'w:val','true');
    settings.documentElement.insertBefore(node,settings.documentElement.firstChild);
    zip.file(settingsEntry.name,serializer.serializeToString(settings));
  }
  // Ensure the style exists without replacing any of the user's other styles.
  if(styles&&!Array.from(styles.getElementsByTagNameNS(NS.w,'style')).some(n=>n.getAttributeNS(NS.w,'styleId')==='EquationLab')){
    styles.documentElement.appendChild(styles.importNode(parseXml(`<root xmlns:w="${NS.w}">${equationStyle}</root>`).documentElement.firstChild,true));
    zip.file(stylesEntry.name,serializer.serializeToString(styles));
  }
  return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}

// Recognize this generator's existing fieldless packages without treating a
// copied Equation Lab paragraph in an external DOCX as package ownership.
function isFieldlessEquationLabExport(zip,mainPart,doc,objects,relationships){
 const generatedParts=/^(?:\[Content_Types\]\.xml|_rels\/\.rels|word\/(?:document\.xml|styles\.xml|settings\.xml|_rels\/document\.xml\.rels|embeddings\/(?:oleObject|nativeBridge)\d+\.bin|media\/(?:image|nativeBridge)\d+\.png))$/;
 if(mainPart!=='word/document.xml'||Object.values(zip.files).some(entry=>!entry.dir&&!generatedParts.test(entry.name))||
    doc.getElementsByTagNameNS(NS.w,'fldSimple').length||doc.getElementsByTagNameNS(NS.w,'fldChar').length)return false;
 const links=Array.from(relationships?.getElementsByTagNameNS(NS.rels,'Relationship')??[]);
 if(![['rStyles','styles'],['rSettings','settings']].every(([id,name])=>links.some(link=>link.getAttribute('Id')===id&&
    link.getAttribute('Type')===NS.r+'/'+name&&link.getAttribute('Target')===name+'.xml'&&!link.hasAttribute('TargetMode'))))return false;
 return objects.every(object=>{
   const type=object.shape?.getAttribute('type');
   return object.mainDocument&&object.layout.owned&&/^#_EquationLab_t75_\d+$/.test(type)&&
    Array.from(object.element.parentNode.getElementsByTagNameNS(NS.v,'shapetype')).some(shape=>shape.getAttribute('id')===type.slice(1));
 });
}

async function updateDocx(buffer,index,transform,ruler,compactInline,preserving=false) {
  checkCompactInline(compactInline);
  const document=await inspectWordPackage(await JSZip.loadAsync(buffer),{wordPreviewLimits:true,editIndices:new Set([Number(index)])});
  const {zip,mainPart,objects}=document;
  await assertDocxCopyWritable(zip,mainPart);
  const obj=objects[index]; if(!obj) throw Error('Equation index not found');
  return (await updateDocxObjects(buffer,document,[{object:obj,transform,ruler,compactInline,preserving}])).bytes;
}

// OPC compares part names with ASCII case folding. Keep ZIP names and PartName
// spelling intact and index them once, including overrides without a ZIP entry.
export function docxPartWriter(zip,types){
 // JSZip can forward DEFLATE entries directly. Match the original method
 // for stored media too, without changing compression for newly written parts.
 const occupied=new Set(),overrides=new Map();
 for(const [name,file] of Object.entries(zip.files)){
  if(file.dir)continue;
  const data=file._data;
  if(data instanceof CompressedObject&&data.compression===STORE&&
     data.compressedSize===data.uncompressedSize&&data.compressedContent.length===data.compressedSize&&
     /\.(?:png|jpe?g|gif|webp|mp4|mov|zip)$/i.test(file.name)){
   file.options.compression='STORE';
  }
  const key=asciiLower(name);
  if(occupied.has(key))throw Error('Duplicate package part name');
  occupied.add(key);
 }
 for(const node of Array.from(types.documentElement.childNodes)){
  if(node.nodeType!==1||node.localName!=='Override')continue;
  const key=asciiLower(node.getAttribute('PartName')??'');
  if(overrides.has(key))throw Error('Duplicate package content type override');
  overrides.set(key,node.getAttribute('ContentType'));
 }
 let typesChanged=false;
 function contentType(path,type){
  const name='/'+path,key=asciiLower(name);
  if(overrides.has(key)){
   if(overrides.get(key)!==type)throw Error('Conflicting package content type');
   return;
  }
  const node=types.createElementNS(types.documentElement.namespaceURI,'Override');
  node.setAttribute('PartName',name);node.setAttribute('ContentType',type);
  types.documentElement.appendChild(node);overrides.set(key,type);typesChanged=true;
 }
 const hasPart=path=>occupied.has(asciiLower(path));
 const packed=new ByteCache(500,8*1024*1024);
 function writeBinary(path,bytes){
  // A generated PNG already carries its own compressed image data. Keeping
  // it as STORE also lets readback verify its hash without a second inflate.
  if(path.endsWith('.png')&&zlib.crc32){
   const part=new CompressedObject(bytes.length,bytes.length,zlib.crc32(bytes),STORE,bytes);
   zip.file(path,part,{compression:'STORE'});
   return;
  }
  const key=hash(bytes);
  let data=packed.get(key);
  if(!data){data=packedBinary(bytes);packed.set(key,data,partCost(data));}
  zip.file(path,data);
 }
 let slot=1;
 function nextEquationParts(prefix){
  for(;;){
   const stem=prefix+slot++,imagePart='word/media/'+stem+'.png',olePart='word/embeddings/'+stem+'.bin';
   if(!hasPart(imagePart)&&!hasPart(olePart))return {imagePart,olePart};
  }
 }
 const cleanup=equationPartCleanup(zip,types,NS);
 async function finishRelationships(changed){
  if(await cleanup.prune())typesChanged=true;
  const serializer=new XMLSerializer();
  const write=(path,doc)=>writeXml(zip,path,serializer.serializeToString(doc,{nodeFilter:cleanup.nodeFilter}));
  for(const [path,{rels}]of changed)write(path,rels);
  if(typesChanged)write('[Content_Types].xml',types);
 }
 return {nextEquationParts,contentType,hasPart,writeBinary,writeXml:(name,xml)=>writeXml(zip,name,xml),
  replaceRelation:cleanup.replace,retireRelation:cleanup.retire,finishRelationships,get typesChanged(){return typesChanged;}};
}

// Verify the generated bytes before any caller can publish them. A preview-only
// update keeps even the companion streams of the original OLE intact.
export async function verifyDocxOutput(bytes,document,expected){
 const checked=await inspectDocx(bytes,{nativeIndexOnly:true,verifyParts:true});
 if(checked.objects.length!==document.objects.length)throw Error('DOCX output changed the equation count');
 for(const [index,actual] of checked.objects.entries()){
  const before=document.objects[index],target=expected.get(index)??before;
  if(actual.part!==before.part||actual.path!==target.path||
     (actual.oleSha256??hash(actual.ole))!==(target.oleSha256??hash(target.ole))||
     target.nativeSha256!==undefined&&actual.nativeSha256!==target.nativeSha256)
   throw Error('DOCX output failed native identity verification');
  if(target.pngSha256){
   const file=checked.zip.file(target.imagePath);
   if(actual.imagePath!==target.imagePath||!file||!previewBoxMatchesStored(actual,target.box)||
      hash(await readDocxPart(file,'nodebuffer'))!==target.pngSha256)
    throw Error('DOCX output failed preview verification');
  }
 }
}

async function updateDocxObjects(original,document,updates,signal) {
  const {zip}=document,expected=new Map();
  const contentTypes=parseXml(await readDocxPart(zip.file('[Content_Types].xml'),'string'));
  const serializer=new XMLSerializer(),changedParts=new Map(),relStates=new Map(),results=[];
  const writer=docxPartWriter(zip,contentTypes);
  const parts=new ByteCache(500,8*1024*1024);
  async function prepare({object:obj,transform,ruler,compactInline,preserving},index,render){
    if(obj.parseError)assertEditableFormula(obj);
    const reason=docxEquationSafetyReason(obj);
    if(reason)throw Error(reason);
    let ole;
    try{
      const styled=transform(obj.ole);
      ole=ruler===undefined?styled:patchRuler(styled,ruler);
    }catch(error){
      if(obj.previewIssue&&obj.previewIssue.code===error?.code)assertEditableFormula(obj);
      throw error;
    }
    const beforeNativeSha256=obj.nativeSha256,oleSame=ole.equals(obj.ole);
    const result={index:obj.index,status:'unchanged',beforeNativeSha256,afterNativeSha256:beforeNativeSha256};
    if(oleSame&&(compactInline===undefined||!isInlineEquationObject(obj)))return {result};
    if(preserving)assertPreservingEdit(obj,ruler);
    else assertEditableFormula(obj);
    const compact=await compactInlineForEdit(obj,compactInline,render);
    const preview=await equationParts(parts,ole,compact,false,render);
    return {result,obj,ole,oleSame,preview};
  }
  for await(const {result,obj,ole,oleSame,preview} of renderRows(updates,prepare,{signal})){
    results.push(result);
    if(!preview)continue;
    if(preview.previewNotice)result.previewNotice=preview.previewNotice;
    const {widthTwips,heightTwips}=obj.wordPreview??{};
    const box=wordPreviewBox(preview,{widthTwips,heightTwips});
    if(oleSame&&await storedWordPreviewMatches(zip,obj,box,preview.pngSha256,preview.pngBytes))continue;
    // Existing OLE and preview parts can be shared by untouched rows.
    const {imagePart:imagePath,olePart:olePath}=writer.nextEquationParts('nativeBridge');
    if(!oleSame)zip.file(olePath,preview.ole);
    zip.file(imagePath,preview.png);
    let relState=relStates.get(obj.relPart);
    if(!relState){
      relState={rels:obj.rels,next:1,ids:new Set(Array.from(obj.rels.documentElement.childNodes).filter(node=>node.nodeType===1).map(node=>node.getAttribute('Id')))};
      relStates.set(obj.relPart,relState);
    }
    for(const [node,type,path,contentType] of [
      [obj.image,'image',imagePath,'image/png'],
      [obj.element,'oleObject',olePath,'application/vnd.openxmlformats-officedocument.oleObject']
    ]){
      if(oleSame&&node===obj.element)continue;
      while(relState.ids.has(`rNativeBridge${relState.next}`))relState.next++;
      const id=`rNativeBridge${relState.next++}`;
      const relationship=obj.rels.createElementNS(NS.rels,'Relationship');
      relationship.setAttribute('Id',id);
      relationship.setAttribute('Type',NS.r+'/'+type);
      relationship.setAttribute('Target',posix.relative(posix.dirname(obj.part),path));
      obj.rels.documentElement.appendChild(relationship);
      writer.replaceRelation(obj,node,type,id);
      writer.contentType(path,contentType);
    }
    updateWordObjectPreview(obj.shape,obj.element.parentNode,box);
    changedParts.set(obj.part,obj.partDoc);
    result.status='updated';result.afterNativeSha256=preview.nativeSha256;
    expected.set(obj.index,{path:oleSame?obj.path:olePath,oleSha256:hash(ole),nativeSha256:preview.nativeSha256,imagePath,pngSha256:preview.pngSha256,box});
  }
  if(!changedParts.size)return {bytes:Buffer.from(original),results};
  await writer.finishRelationships(relStates);
  for(const [path,doc] of changedParts)writeXml(zip,path,serializer.serializeToString(doc));
  const bytes=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
  await verifyDocxOutput(bytes,document,expected);
  signal?.throwIfAborted();
  return {bytes,results};
}

export async function flatOpc(buffer) {
  const zip=await JSZip.loadAsync(buffer), parts=[];
  const types=parseXml(await zip.file('[Content_Types].xml').async('string'));
  const overrides=new Map(Array.from(types.getElementsByTagName('Override')).map(n=>[asciiLower(n.getAttribute('PartName')??''),n.getAttribute('ContentType')]));
  const defaults=new Map(Array.from(types.getElementsByTagName('Default')).map(n=>[n.getAttribute('Extension').toLowerCase(),n.getAttribute('ContentType')]));
  for(const [name,entry] of Object.entries(zip.files)) {
    if(entry.dir || name==='[Content_Types].xml') continue;
    const xml=name.endsWith('.xml')||name.endsWith('.rels');
    const contentType=overrides.get('/'+asciiLower(name))||defaults.get(name.split('.').at(-1).toLowerCase());
    if(!contentType)throw Error('Missing package content type: '+name);
    const data=xml?`<pkg:xmlData>${(await entry.async('string')).replace(/^<\?xml[^>]*\?>/,'')}</pkg:xmlData>`:`<pkg:binaryData>${await entry.async('base64')}</pkg:binaryData>`;
    parts.push(`<pkg:part pkg:name="/${esc(name)}" pkg:contentType="${contentType}">${data}</pkg:part>`);
  }
  return `<pkg:package xmlns:pkg="${NS.pkg}">${parts.join('')}</pkg:package>`;
}

export const MAX_FLAT_OPC_BYTES=128*1024*1024;
const SNAPSHOT_MAX_IMAGE_BYTES=256*1024,SNAPSHOT_MAX_IMAGES_BYTES=2*1024*1024;
const imageExtension=/\.(?:png|jpe?g|gif|emf|wmf|tiff?|bmp|svg|webp|ico|heic|avif)$/i;

function snapshotPicture(name,binData,remaining){
  const format=storedPreviewType(name);
  if(!format||!binData||!remaining)return null;
  const limit=Math.min(remaining,SNAPSHOT_MAX_IMAGE_BYTES);
  const encodedLimit=4*Math.ceil(limit/3),chunks=[];
  let length=0;
  for(let node=binData.firstChild;node;node=node.nextSibling){
    if(node.nodeType===8)continue;
    if(node.nodeType!==3&&node.nodeType!==4)return null;
    for(let start=0;start<node.data.length;start+=4096){
      const chunk=node.data.slice(start,start+4096).replace(/\s/g,'');
      length+=chunk.length;
      if(length>encodedLimit)return null;
      if(chunk)chunks.push(chunk);
    }
  }
  if(!length||length%4!==0)return null;
  const encoded=chunks.join('');
  const bytes=Buffer.from(encoded,'base64');
  if(bytes.length>limit||bytes.toString('base64')!==encoded||!isStoredPreviewCandidate(bytes,format))return null;
  return bytes;
}

function flatOpcPackage(xml,{wordSnapshot=false}={}) {
  if(typeof xml!=='string'||xml.length>MAX_FLAT_OPC_BYTES||Buffer.byteLength(xml,'utf8')>MAX_FLAT_OPC_BYTES || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('Invalid or oversized OOXML');
  const doc=parseXml(xml),zip=new JSZip(),types=[];
  const root=doc.documentElement;
  if(root?.namespaceURI!==NS.pkg||root.localName!=='package')throw Error('Invalid Flat OPC package');
  let pictureBytes=0;
  const parts=Array.from(root.childNodes).filter(node=>node.nodeType===1&&node.namespaceURI===NS.pkg&&node.localName==='part');
  for(const part of parts) {
    const name=part.getAttributeNS(NS.pkg,'name').replace(/^\//,''),type=part.getAttributeNS(NS.pkg,'contentType');
    if(!name||name.split('/').includes('..'))throw Error('Invalid package part name');
    const payloads=Array.from(part.childNodes).filter(node=>node.nodeType===1&&node.namespaceURI===NS.pkg);
    const xmlData=payloads.find(node=>node.localName==='xmlData'),binData=payloads.find(node=>node.localName==='binaryData');
    if(wordSnapshot&&(imageExtension.test(name)||/^image\//i.test(type))){
      const bytes=snapshotPicture(name,binData,SNAPSHOT_MAX_IMAGES_BYTES-pictureBytes);
      if(!bytes)continue;
      pictureBytes+=bytes.length;
      zip.file(name,bytes);
    }
    else if(xmlData) zip.file(name,Array.from(xmlData.childNodes).map(n=>new XMLSerializer().serializeToString(n)).join(''));
    else if(binData) zip.file(name,Buffer.from(binData.textContent.replace(/\s/g,''),'base64'));
    else throw Error('Missing part payload');
    types.push(`<Override PartName="/${esc(name)}" ContentType="${esc(type)}"/>`);
  }
  zip.file('[Content_Types].xml',`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${types.join('')}</Types>`);
  return zip;
}
export async function fromFlatOpc(xml,options) {
  const zip=flatOpcPackage(xml,options);
  if(options?.wordSnapshot)fixSnapshotDates(zip);
  return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}
// Include JSZip's implicitly created folder entries. Exported documents use
// their ordinary dates; private in-memory snapshots are content-addressed.
export function fixSnapshotDates(zip){
 const date=new Date(Date.UTC(1980,0,1));
 for(const file of Object.values(zip.files))file.date=date;
}
export async function inspectFlatOpcWordCatalogue(xml) {
  return inspectWordPackage(flatOpcPackage(xml),{wordCatalogueOnly:true});
}
