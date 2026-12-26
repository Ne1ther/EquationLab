import {open,unlink,realpath} from 'node:fs/promises';
import {resolve,posix} from 'node:path';
import {createHash} from 'node:crypto';
import {XMLSerializer} from '@xmldom/xmldom';
import {assertDocxCopyWritable,assertPreservingEdit,docxEquationSafetyReason,docxPartWriter,inspectDocx,isInlineEquationObject,storedWordPreviewMatches,verifyDocxOutput,NS} from './document.mjs';
import {patchTypography,patchTypographyForPlan,prepareTypographyFonts} from './typography-native.mjs';
import {renderRows} from './document-render.mjs';
import {ByteCache} from './preview-images.mjs';
import {makeNewOle} from './new-formula.mjs';
import {docxPartName,docxRelationshipsPart,openDocxPackage,parseDocxXml,readDocxInput,resolveDocxPart} from './document-audit.mjs';
import {updateWordObjectPreview,wordPreviewBox} from './word-preview.mjs';
import {formulaIssue,formulaMessages} from './formula-diagnostics.mjs';
import {userFontManager} from './native-text-fonts.mjs';
import {normalizeTypographyPatch,canonicalTypography as canonical,requireTypographyObject as plain,requireTypographyKeys as keys} from './eqp.mjs';

export {isInlineEquationObject,normalizeTypographyPatch};

const PRESET='EquationLabTypographyPreset';
const PRESET_SCHEMA='equationlab.document-typography-preset.v1';
const PLAN_SCHEMA='equationlab.document-typography-plan.v1';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const stable=value=>JSON.stringify(canonical(value));
export function normalizeTypographyPreset(value){
 keys(value,['schema','name','scope','typography'],'typography preset');
 if(value.schema!==undefined&&value.schema!==PRESET_SCHEMA)throw Error('Unknown typography preset schema');
 if(value.scope!==undefined&&value.scope!=='new-equations')throw Error('A document preset applies only to future equations');
 const name=value.name??'Document preset';if(typeof name!=='string'||!name.trim()||name.length>128||/[\x00-\x1f]/.test(name))throw Error('Invalid typography preset name');
 return {schema:PRESET_SCHEMA,name,scope:'new-equations',typography:normalizeTypographyPatch(value.typography)};
}

async function settingsInfo(zip,mainPart){
 const relPart=docxRelationshipsPart(zip,mainPart),file=zip.file(relPart);
 const rels=file?parseDocxXml(await file.async('string')):parseDocxXml(`<Relationships xmlns="${NS.rels}"/>`);
 const entries=Array.from(rels.getElementsByTagNameNS(NS.rels,'Relationship')).filter(r=>r.getAttribute('Type')===NS.r+'/settings');
 if(entries.length>1||entries[0]?.getAttribute('TargetMode')==='External')throw Error('Ambiguous or external DOCX settings relationship');
 const path=entries.length?docxPartName(zip,resolveDocxPart(entries[0].getAttribute('Target'),mainPart)):posix.join(posix.dirname(mainPart),'settings.xml');
 if(entries.length&&!zip.file(path))throw Error('DOCX settings part is missing');
 if(!entries.length&&zip.file(path))throw Error('Unrelated settings part exists without a main-document relationship');
 const doc=zip.file(path)?parseDocxXml(await zip.file(path).async('string')):null;
 const vars=doc?Array.from(doc.getElementsByTagNameNS(NS.w,'docVar')).filter(n=>n.getAttributeNS(NS.w,'name')===PRESET):[];
 if(vars.length>1)throw Error('Duplicate document typography presets');
 return {path,relPart,rels,related:entries.length>0,doc,node:vars[0]??null};
}
function decodePreset(node){
 if(!node)return null;
 const text=node.getAttributeNS(NS.w,'val');if(typeof text!=='string'||text.length>32768)throw Error('Invalid document typography preset');
 try{return normalizeTypographyPreset(JSON.parse(text));}catch(error){throw Error('Invalid document typography preset: '+error.message);}
}
export async function readTypographyPreset(input){
 const {zip,mainPart}=await openDocxPackage(input);return readTypographyPresetFromPackage({zip,mainPart});
}
export async function readTypographyPresetFromPackage({zip,mainPart}){return decodePreset((await settingsInfo(zip,mainPart)).node);}

const safeTargetReasons=new Map([
 ['The object has no supported internal preview layout','此公式没有可用于批量排版的内嵌预览。'],
 ['The object has an ambiguous or unsupported wrapper','此公式的 Word 对象结构不支持批量排版。'],
 ['The equation shares a text run with other content; its baseline requires a Word host operation','公式与其他内容共用一个文本片段，请在 Word 中调整基线。'],
 ['Tracked or content-controlled equations require a Word host operation','公式受修订或内容控件影响，请在 Word 中处理。'],
 ['Requested preferences already match','此公式已使用所选样式。'],
 ['Equation is not inline','非行内公式，保留原有留白。'],
 ['Inline spacing is already compact','此行内公式已是紧凑盒尺寸。'],
 ['Unknown EQN_PREFS options; source unchanged','公式含暂不支持的 MathType 偏好选项（EQN_PREFS），原始数据已保留。'],
 ['Preview has unresolved glyphs','公式预览缺少字形，已保留原始公式数据。'],
]);
function targetReason(error,object,rendering){
 const issue=object.parseError?(object.previewIssue??{code:'native-parse'}):formulaIssue(error);
 if(issue)return formulaMessages(issue,{readOnly:!!object.parseError||error.readOnly===true||issue.code==='native-extension',copyable:!!object.previewLatex});
 const zh=safeTargetReasons.get(error.message);
 return zh?{zh,en:error.message}:formulaMessages({code:rendering?'native-preview':'native-typography'});
}
function projection(plan){const {planSha256,...body}=plan;return body;}
// Only raw PNGs survive a standalone preflight. Keep the FIFO payload limit independent
// of the bounded metadata (at most 500 keys of <200 characters each).
const maxPreviewPlanBytes=8*1024*1024;
let recentPreviews,renderer;
let transactions=new WeakMap();
const fonts=await userFontManager();
const currentGeneration=()=>fonts?.syncFontGeneration()??'0';
fonts?.onFontGenerationChange(()=>{
 recentPreviews=undefined;
 transactions=new WeakMap();
});
function checkFonts(generation){
 if(generation!==currentGeneration())throw Error('Fonts changed since typography preflight; run preflight again. 字体已变更，请重新预检。');
}
class PreviewCache {
 entries=new ByteCache(500,maxPreviewPlanBytes+500*2048);
 order=[];
 bytes=0;
 add(key,raw){
  const size=raw.png.buffer.byteLength;
  if(size>maxPreviewPlanBytes)return;
  while(this.bytes+size>maxPreviewPlanBytes){
   const oldest=this.order.shift();
   this.bytes-=this.entries.peek(oldest).png.buffer.byteLength;
   this.entries.delete(oldest);
  }
  this.entries.set(key,raw,size+768);
  this.order.push(key);
  this.bytes+=size;
 }
}

async function rawPreview(ole,nativeSha256,compactInline,cache,previous,render){
 // The post-patch Native stream includes fonts, local sizes, spacing and
 // rulers. renderNative uses the default 8x PNG scale (including its pixel
 // cap) with no width/height override. Keep all renderer options in the key.
 // The plan has its own source-bound image cache.
 const options={compactInline,raster:true,cacheRaster:false};
 const key=JSON.stringify({nativeSha256,...options,scale:8});
 const hit=cache.entries.peek(key);
 if(hit)return hit;
 const prior=previous?.entries.peek(key);
 if(prior)return prior;
 render??=(await (renderer??=import('./font-renderer.mjs'))).renderNative;
 const {png,width,height,depth,warnings,previewNotice}=await render(ole,options);
 if(warnings?.length)throw Error('Preview has unresolved glyphs');
 if(!png?.length||![width,height,depth].every(Number.isFinite)||width<=0||height<=0)throw Error('Invalid regenerated equation preview');
 return {key,png,pngSha256:hash(png),width,height,depth,previewNotice};
}

function unchanged(target,reason){
 target.status='unchanged';target.reason=reason;
 target.reasonMessages={en:reason,zh:safeTargetReasons.get(reason)};
}

async function makePlan(bytes,options,{checkpoint,reuseDocument,signal}={},{fontGeneration,prepared,previousPreviews,sourceSha256=hash(bytes)}={}){
 keys(options,['indices','typography','preset','compactInline'],'batch typography options');
 if(options.compactInline!==undefined&&typeof options.compactInline!=='boolean')throw Error('Invalid compactInline option');
 const compactInline=options.compactInline===true;
 const preset=options.preset===undefined?undefined:options.preset===null?null:normalizeTypographyPreset(options.preset);
 const patch=options.typography===undefined?(preset?.typography??null):normalizeTypographyPatch(options.typography);
 if(patch?.styles)await prepareTypographyFonts(patch);
 if(preset?.typography.styles&&preset.typography!==patch)await prepareTypographyFonts(preset.typography);
 if(preset)patchTypography(makeNewOle('x'),preset.typography);
 if(!patch&&preset===undefined&&!compactInline)throw Error('A typography patch or document preset is required');
 const document=await inspectDocx(bytes,{checkpoint,wordPreviewLimits:true,typographyPatch:!!patch}),indices=options.indices??(patch||compactInline?document.objects.map(o=>o.index):[]);
 await assertDocxCopyWritable(document.zip,document.mainPart);
 const settings=await settingsInfo(document.zip,document.mainPart);
 if(!Array.isArray(indices)||indices.length>500||new Set(indices).size!==indices.length||indices.some(i=>!Number.isSafeInteger(i)||i<0||i>=document.objects.length))throw Error('Invalid or duplicate equation indices');
 if(indices.length&&!patch&&!compactInline)throw Error('Selected equations require a typography patch');
 let presetChanged=false;
 if(preset!==undefined){const existing=decodePreset(settings.node);presetChanged=stable(existing)!==stable(preset);}
 const normalizedOptions={indices:[...indices].sort((a,b)=>a-b),...(patch?{typography:patch}:{}),...(preset!==undefined?{preset}:{}),...(compactInline?{compactInline:true}:{})};
 // Repeating the same preflight still validates every object and fits
 // every box. Apply requires the exact plan hash, not just the request.
 const requestKey=prepared&&!reuseDocument?null:hash(fontGeneration+sourceSha256+stable(normalizedOptions));
 if(requestKey&&recentPreviews?.requestKey===requestKey)previousPreviews=recentPreviews.cache;
 // Never evict a prior entry before a later target gets to use it.
 const targets=[],cache=new PreviewCache(),patches=new ByteCache(500,4*1024*1024);
 if(checkpoint)await checkpoint();
 async function prepare(index,i,render){
  const object=document.objects[index],target={index,part:object.part,olePart:object.path,beforeNativeSha256:object.nativeSha256??null,afterNativeSha256:null,status:'skipped',reason:null};
  let rendering=false,raw;
  try{
   const reason=docxEquationSafetyReason(object);if(reason)throw Error(reason);
   const inline=compactInline&&isInlineEquationObject(object);
   let ole=object.ole,oleSame=true;
   target.afterNativeSha256=object.nativeSha256;
   if(patch){
    // Reuse only byte-identical containers. A private stream belongs to
    // its own occurrence even when the rendered equation is identical.
    const key=hash(ole);
    let result=patches.get(key);
    if(!result){
     const {ole:updated,native,before}=patchTypographyForPlan(ole,patch);
     const same=updated.equals(ole);
     result={ole:updated,same,before,identity:same?object.nativeSha256:hash(native)};
     patches.set(key,result,updated.buffer.byteLength+2048);
    }
    ole=result.ole;oleSame=result.same;
    target.afterNativeSha256=result.identity;
    const {before}=result;
    target.preservedLocalFormatting={explicitStyles:before.explicitStyleCount,localSizes:before.localSizeCount};
    target.warnings=[...before.warnings];
   }
   if(oleSame&&!inline){
    unchanged(target,patch?'Requested preferences already match':'Equation is not inline');
   }else{
    if(!oleSame)assertPreservingEdit(object);
    rendering=true;
    // Compact-only edits can reach the renderer without a readable
    // preference record. Preserve its per-container validation in that case.
    const identity=object.typographyError?target.afterNativeSha256+':'+hash(ole):target.afterNativeSha256;
    raw=await rawPreview(ole,identity,inline,cache,previousPreviews,render);
    if(raw.previewNotice)target.previewNotice=raw.previewNotice;
    // Both dimensions and baseline depth depend on THIS occurrence.
    const {widthTwips,heightTwips}=object.wordPreview??{};
    const box=wordPreviewBox(raw,{widthTwips,heightTwips});
    if(![box.width,box.height,box.depth].every(Number.isFinite)||box.width<=0||box.height<=0)throw Error('Invalid regenerated equation preview');
    if(oleSame&&await storedWordPreviewMatches(document.zip,object,box,raw.pngSha256,raw.png.length)){
     unchanged(target,patch?'Requested preferences already match':'Inline spacing is already compact');
    }else{
     target.status='ready';target.preview={pngSha256:raw.pngSha256,...box};
     prepared?.set(index,{ole,preview:{png:raw.png,...box},oleUnchanged:oleSame});
    }
   }
  }catch(error){
   checkFonts(fontGeneration);
   target.status='skipped';target.afterNativeSha256=null;
   target.reasonMessages=targetReason(error,object,rendering);target.reason=target.reasonMessages.en;
  }
  return {target,raw};
 }
 for await(const {target,raw} of renderRows(normalizedOptions.indices,prepare,{signal})){
  // Cache eviction order is the plan order, independent of worker timing.
  if(raw&&!cache.entries.has(raw.key))cache.add(raw.key,raw);
  targets.push(target);
  if(checkpoint)await checkpoint();
 }
 checkFonts(fontGeneration);
 const plan={schema:PLAN_SCHEMA,sourceSha256,fontGeneration,options:normalizedOptions,targets,presetChanged,
  summary:{selected:targets.length,ready:targets.filter(t=>t.status==='ready').length,unchanged:targets.filter(t=>t.status==='unchanged').length,skipped:targets.filter(t=>t.status==='skipped').length},
  scope:{existingEquations:'explicit-indices',preset:'future-equations-only',preserveLocalStyles:true,writeMode:'new-copy-only',hostVerified:false}};
 plan.planSha256=hash(stable(plan));return {plan,document,cache,requestKey,settings};
}

// Opt in only for an immediate in-process apply. The plan remains plain JSON,
// and serializing it cannot confer access to mutable ZIP state.
/** Validates every selected object and its regenerated preview without writing. */
export async function preflightTypography(input,options={},hooks){
 const fontGeneration=currentGeneration();
 const prepared=hooks?.reuseDocument===true?new Map():undefined;
 const {plan,cache,requestKey,document,settings}=await makePlan(await readDocxInput(input),options,hooks,{fontGeneration,prepared});
 checkFonts(fontGeneration);
 if(prepared)transactions.set(plan,{key:plan.planSha256,document,settings,prepared});
 recentPreviews={key:plan.planSha256,requestKey,cache};
 return plan;
}

function relationshipWriter(rels){
 const ids=new Set(Array.from(rels.documentElement.childNodes).filter(n=>n.nodeType===1).map(n=>n.getAttribute('Id')));
 let next=1;
 return (type,target)=>{
  while(ids.has('rELTypography'+next))next++;
  const id='rELTypography'+next++,node=rels.createElementNS(NS.rels,'Relationship');
  node.setAttribute('Id',id);node.setAttribute('Type',NS.r+'/'+type);node.setAttribute('Target',target);
  rels.documentElement.appendChild(node);return id;
 };
}
function writePreset(document,preset,writer,serializer,info,changedRels){
 if(!info.related&&writer.hasPart(info.path))throw Error('Unrelated settings part exists without a main-document relationship');
 const settings=info.doc??parseDocxXml(`<w:settings xmlns:w="${NS.w}"/>`);
 if(info.node)info.node.parentNode.removeChild(info.node);
 if(preset!==null){
  let vars=Array.from(settings.documentElement.childNodes).find(n=>n.namespaceURI===NS.w&&n.localName==='docVars');
  if(!vars){
   vars=settings.createElementNS(NS.w,'w:docVars');
   const successors=new Set(['rsids','mathPr','uiCompat97To2003','attachedSchema','themeFontLang','clrSchemeMapping','doNotIncludeSubdocsInStats','doNotAutoCompressPictures','forceUpgrade','captions','readModeInkLockDown','smartTagType','schemaLibrary','shapeDefaults','doNotEmbedSmartTags','decimalSymbol','listSeparator']);
   settings.documentElement.insertBefore(vars,Array.from(settings.documentElement.childNodes).find(n=>n.namespaceURI===NS.w&&successors.has(n.localName))??null);
  }
  const node=settings.createElementNS(NS.w,'w:docVar');node.setAttributeNS(NS.w,'w:name',PRESET);node.setAttributeNS(NS.w,'w:val',stable(preset));vars.appendChild(node);
 }
 writer.writeXml(info.path,serializer.serializeToString(settings));
 writer.contentType(info.path,'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml');
 if(!info.related){
  if(!changedRels.has(info.relPart))changedRels.set(info.relPart,{rels:info.rels,relation:relationshipWriter(info.rels)});
  changedRels.get(info.relPart).relation('settings',posix.relative(posix.dirname(document.mainPart),info.path));
 }
}

/** Applies a previously inspected plan to exactly those input bytes. A new file
 * is created only with output, using exclusive creation: no existing path, hard
 * link or symlink is replaced. Without output the caller receives copy bytes.
 */
export async function applyTypography(input,plan,{output}={}){
 const transaction=transactions.get(plan);
 transactions.delete(plan);
 plan=structuredClone(plan);
 plain(plan,'typography plan');if(plan.schema!==PLAN_SCHEMA||typeof plan.planSha256!=='string'||hash(stable(projection(plan)))!==plan.planSha256)throw Error('Typography plan has been modified');
 checkFonts(plan.fontGeneration);
 const bytes=await readDocxInput(input),sourceSha256=hash(bytes);if(sourceSha256!==plan.sourceSha256)throw Error('DOCX changed since typography preflight; inspect it again');
 const prepared=transaction?.prepared??new Map();
 const cached=recentPreviews?.key===plan.planSha256?recentPreviews.cache:null;
 const fresh=transaction??await makePlan(bytes,plan.options,{},{fontGeneration:plan.fontGeneration,prepared,previousPreviews:cached,sourceSha256});
 checkFonts(plan.fontGeneration);
 if((transaction?.key??fresh.plan.planSha256)!==plan.planSha256)throw Error('Typography preflight no longer matches; no output was written');
 const {document}=fresh,serializer=new XMLSerializer(),changedParts=new Map(),changedRels=new Map();
 let buffer=bytes;
 if(plan.summary.ready||plan.presetChanged){
  const typeEntry=document.zip.file('[Content_Types].xml');if(!typeEntry)throw Error('DOCX content types are missing');
  const types=parseDocxXml(await typeEntry.async('string')),writer=docxPartWriter(document.zip,types),expected=new Map();
  for(const target of plan.targets.filter(t=>t.status==='ready')){
   const object=document.objects[target.index],{ole,preview,oleUnchanged}=prepared.get(target.index);
   const {imagePart,olePart}=writer.nextEquationParts('elTypography');
   writer.writeBinary(imagePart,preview.png);
   if(!changedRels.has(object.relPart))changedRels.set(object.relPart,{rels:object.rels,relation:relationshipWriter(object.rels)});
   const {relation}=changedRels.get(object.relPart),dir=posix.dirname(object.part);
   writer.replaceRelation(object,object.image,'image',relation('image',posix.relative(dir,imagePart)));
   if(!oleUnchanged){
    writer.writeBinary(olePart,ole);
    writer.replaceRelation(object,object.element,'oleObject',relation('oleObject',posix.relative(dir,olePart)));
    writer.contentType(olePart,'application/vnd.openxmlformats-officedocument.oleObject');
   }
   updateWordObjectPreview(object.shape,object.element.parentNode,preview);
   expected.set(target.index,{path:oleUnchanged?object.path:olePart,oleSha256:hash(ole),
    nativeSha256:target.afterNativeSha256,imagePath:imagePart,pngSha256:target.preview.pngSha256,box:target.preview});
   writer.contentType(imagePart,'image/png');changedParts.set(object.part,object.partDoc);
  }
  for(const [part,doc]of changedParts)writer.writeXml(part,serializer.serializeToString(doc));
  if(plan.presetChanged)writePreset(document,plan.options.preset,writer,serializer,fresh.settings,changedRels);
  await writer.finishRelationships(changedRels);
  buffer=await document.zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
  await verifyDocxOutput(buffer,document,expected);
 }
 checkFonts(plan.fontGeneration);
 let path=null;
 if(output!==undefined){
  if(typeof output!=='string'||!output.trim())throw Error('Invalid typography output path');
  path=resolve(output);
  if(typeof input==='string'&&await realpath(input)===await realpath(path).catch(()=>path))throw Error('Typography output must be a new copy, not the original document');
  checkFonts(plan.fontGeneration);
  const file=await open(path,'wx');
  try{
   try{checkFonts(plan.fontGeneration);await file.writeFile(buffer);await file.sync();}
   finally{await file.close();}
   checkFonts(plan.fontGeneration);
  }catch(error){await unlink(path).catch(()=>{});throw error;}
 }
 return {buffer,report:{schema:'equationlab.document-typography-result.v1',sourceSha256:plan.sourceSha256,outputSha256:hash(buffer),planSha256:plan.planSha256,...plan.summary,targets:plan.targets.map(({index,status,reason,reasonMessages,previewNotice,beforeNativeSha256,afterNativeSha256})=>({index,status,reason,...reasonMessages?{reasonMessages}:{},...previewNotice?{previewNotice}:{},beforeNativeSha256,afterNativeSha256})),presetChanged:plan.presetChanged,changed:!buffer.equals(bytes),path,hostVerified:false}};
}

export const batchTypography={preflight:preflightTypography,apply:applyTypography};
