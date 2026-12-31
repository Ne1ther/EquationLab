import {inBatchRender,withBatchRender} from './render-context.mjs';
import {batchRendererStats} from './document-render.mjs';
import {currentRenderSignal} from './render-scheduler.mjs';
import {isMainThread} from 'node:worker_threads';
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {mathjax} from 'mathjax-full/js/mathjax.js';
import {createRequire} from 'node:module';
import {SVG} from 'mathjax-full/js/output/svg.js';
import {TeXFont} from 'mathjax-full/js/output/svg/fonts/tex.js';
import {liteAdaptor} from 'mathjax-full/js/adaptors/liteAdaptor.js';
import {RegisterHTMLHandler} from 'mathjax-full/js/handlers/html.js';
import {inspectOle,nativeRenderLatex,makeOle,nativeRgbColor,usesBundledMathOutline} from './native.mjs';
import {readTypography,resetSystemTypographyFonts} from './typography-native.mjs';
import {outlineCommands,parseNativeVector,vectorPdfRequest,vectorRequestForViewport,vectorInkBounds} from './vector-pdf.mjs';
import {renderVectorEps} from './vector-eps.mjs';
import {nativeDimension32} from './native-dimensions.mjs';
import {withNativeLayout,registerNativeLayoutCommands} from './native-layout.mjs';
import {isEuclidZeroWidth,legacyGlyph,legacyOutline,mathFontPosition,mtExtraPosition} from './legacy-glyphs.mjs';
import {wordPreviewBox} from './word-preview.mjs';
import {eastAsianTextFont,textFontFallbacks as textFallbacks,validTypographyFontName,fontMetricsBinary,userFontManager} from './native-text-fonts.mjs';
import {ByteCache,isStoredPreviewCandidate,pngPreviewDimensions,previewDataUrl} from './preview-images.mjs';

const adaptor=liteAdaptor();RegisterHTMLHandler(adaptor);
const {mtExtraOperators={}}=JSON.parse(readFileSync(new URL('./native-template-pieces.json',import.meta.url)));
const stixFences=JSON.parse(readFileSync(new URL('./stix-fences.json',import.meta.url)));
const stixIntegrals=JSON.parse(readFileSync(new URL('./stix-integrals.json',import.meta.url)));
const symbolAngleOutlines=Object.freeze({0x2329:0x3008,0x232a:0x3009,0x27e8:0x3008,0x27e9:0x3009});
// Load only the fixed vocabulary emitted by nativeRenderLatex. Keep free-form
// LaTeX and its broader package set in document.mjs's own input jax.
let nativeInput;
function prepareNativeInput(){
 if(nativeInput)return;
 const require=createRequire(import.meta.url);
 const {TeX}=require('mathjax-full/js/input/tex.js');
 require('mathjax-full/js/input/tex/base/BaseConfiguration.js');
 require('mathjax-full/js/input/tex/ams/AmsConfiguration.js');
 require('mathjax-full/js/input/tex/braket/BraketConfiguration.js');
 require('mathjax-full/js/input/tex/cancel/CancelConfiguration.js');
 require('mathjax-full/js/input/tex/color/ColorConfiguration.js');
 require('mathjax-full/js/input/tex/enclose/EncloseConfiguration.js');
 require('mathjax-full/js/input/tex/extpfeil/ExtpfeilConfiguration.js');
 require('mathjax-full/js/input/tex/mathtools/MathtoolsConfiguration.js');
 // mhchem overrides the xleftrightarrow label padding in AllPackages.
 require('mathjax-full/js/input/tex/mhchem/MhchemConfiguration.js');
 require('mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js');
 const {CommandMap}=require('mathjax-full/js/input/tex/SymbolMap.js');
 const {Configuration}=require('mathjax-full/js/input/tex/Configuration.js');
 registerNativeLayoutCommands(CommandMap);
 new CommandMap('equation-native-glyphs',{elglyph:'Glyph',elpointspace:'PointSpace',elprime:'Prime',elinlinefrac:'InlineFraction',elroot:'Root',elmeta:'Metadata',elruler:'Ruler',elrows:'PileRows',elwhite:'WhiteFence',elbar:'Bar',elDoubleArrow:'DoubleArrow',elStretchIntegral:'StretchIntegral',elJstat:'Jstat',overrightharpoon:'Harpoon',underrightharpoon:'Harpoon'},{
PointSpace(parser,name){
 // Defer G17 until the Function Full probe is available to the layout.
 const ef=Number(parser.GetArgument(name)),ratio=Number(parser.GetArgument(name));
 if(!Number.isInteger(ef)||ef<1||ef>8||!Number.isFinite(ratio)||ratio<=0)throw Error('Invalid native space');
 const node=parser.create('node','mspace',[],{width:'0em',scriptlevel:0});
 node.setProperty('elNativeSpace',{ef,ratio});
 parser.Push(node);
},Glyph(parser,name){
 const variant=parser.GetArgument(name),size=Number(parser.GetArgument(name)),code=Number.parseInt(parser.GetArgument(name),16),color=parser.GetArgument(name);
 if(!/^el\d+$/.test(variant)||!Number.isFinite(size)||size<=0||size>100||!Number.isInteger(code)||code<1||code>0x10ffff||code>=0xd800&&code<=0xdfff||!/^#[0-9a-f]{6}$/i.test(color))throw Error('Invalid native glyph');
 const ch=String.fromCodePoint(code),kind=/[A-Za-z\u0370-\u03ff]/.test(ch)||code>65535?'mi':/[0-9]/.test(ch)?'mn':'mo';
 // Native SIZE and outlines are authoritative. Letting MathJax infer largeop
 // replaces a custom CoreText variant with its -smallop/-largeop font, which
 // can silently emit an unembedded browser <text> for contour integrals.
 const token=parser.create('token',kind,{mathvariant:variant,stretchy:false,largeop:false,mathcolor:color},ch);token.setProperty('equationNativeSize',size);
 token.setProperty('elLogicalSize',Number(parser.GetArgument(name)));parser.Push(token);
},Prime(parser,name){
 const base=parser.create('node','TeXAtom',[parser.ParseArg(name)]),marks=parser.create('node','TeXAtom',[parser.ParseArg(name)]);
 const node=parser.create('node','mrow',[base,marks]);
 node.setProperty('elNativePrime',true);parser.Push(node);
},InlineFraction(parser,name){
 const ratio=Number(parser.GetArgument(name));
 if(!(ratio>0&&ratio<=100))throw Error('Invalid inline fraction size');
 const slots=Array.from({length:2},()=>parser.create('node','TeXAtom',[parser.ParseArg(name)]));
 const node=parser.create('node','mrow',slots);
 node.setProperty('elNativeBoxRatio',ratio);
 node.setProperty('elInlineFraction',true);
 parser.Push(node);
},Root(parser,name){
 const ratio=Number(parser.GetArgument(name)),node=parser.ParseArg(name);if(!Number.isFinite(ratio)||ratio<=0||ratio>100)throw Error('Invalid native root size');
 let root;node.walkTree(n=>{if(!root&&['msqrt','mroot'].includes(n.kind))root=n;});if(!root)throw Error('Missing native root');root.setProperty('elNativeBoxRatio',ratio);parser.Push(node);
},Metadata(parser,name){
 const kind=Number(parser.GetArgument(name)),flags=Number(parser.GetArgument(name)),node=parser.ParseArg(name);
 if(!Number.isInteger(kind)||!Number.isInteger(flags)||flags<0||flags>65535)throw Error('Invalid native layout metadata');
 const fractionRatio=kind===11?Number(parser.GetArgument(name)):undefined;
 if(kind===11&&(!Number.isFinite(fractionRatio)||fractionRatio<=0))throw Error('Invalid native fraction size');
 if(kind===102){
  // ParBoxClass 67aca0 fits the body when 67b240 finds a noncentral
  // matrix/pile baseline. Apply this only to this fence pair; nested
  // fences retain their own native decision.
  let row;node.walkTree(n=>{if(!row&&['mrow','inferredMrow'].includes(n.kind)&&n.childNodes.some(c=>c.kind==='mo'&&c.attributes.get('fence')))row=n;});
  if(row)for(const child of row.childNodes)if(child.kind==='mo'&&child.attributes.get('fence'))child.setProperty('elFenceFitBody',true);
 }
 const targetKind=kind===100||kind===101?'mtable':kind===11?'mfrac':null;let target;
 node.walkTree(n=>{if(!target&&(n.kind===targetKind||(kind>=24&&kind<=34||kind===200)&&['mover','munder'].includes(n.kind)))target=n;});
 if(target){if(kind===100){target.attributes.set('equalcolumns',!!(flags&1));target.attributes.set('equalrows',!!(flags&2));const v=flags>>4,rows=target.childNodes.length;target.attributes.set('align',v===0?'baseline 1':v===2?'baseline -1':v===1?(rows%2&&rows<=3?'baseline '+Math.ceil(rows/2):'axis'):'top');}if(kind===101){target.setProperty('elPile',true);const h=flags&15,v=flags>>4;if([1,2,3].includes(h))target.attributes.set('columnalign',{1:'left',2:'center',3:'right'}[h]);target.attributes.set('align',v===0?'baseline 1':v===2?'baseline -1':v===1?(target.childNodes.length%2?'baseline '+Math.ceil(target.childNodes.length/2):'axis'):'top');}if(kind===11){
   target.setProperty('elSmallFraction',!!(flags&1));
   target.setProperty('elFractionFull',!(flags&4));
   target.setProperty('elNativeBoxRatio',fractionRatio);
  }if(kind>=31&&kind<=34)target.setProperty('elNativeWideMark',true);if(kind===200)target.attributes.set(target.kind==='munder'?'accentunder':'accent',true);}
 parser.Push(node);
},Bar(parser,name){const under=Number(parser.GetArgument(name)),count=Number(parser.GetArgument(name));if(![0,1].includes(under)||![1,2].includes(count))throw Error('Invalid native bar');const node=parser.create('node','mrow',[parser.create('node','TeXAtom',[parser.ParseArg(name)])]);node.setProperty('elNativeBar',{under,count});parser.Push(node);
},StretchIntegral(parser,name){const flags=Number(parser.GetArgument(name)),ratio=Number(parser.GetArgument(name)),operatorRatio=Number(parser.GetArgument(name));if(!Number.isInteger(flags)||flags<1||flags>0x17f||!(flags&3)||!Number.isFinite(ratio)||ratio<=0||!Number.isFinite(operatorRatio)||operatorRatio<=0)throw Error('Invalid integral layout');const children=Array.from({length:3},()=>parser.create('node','TeXAtom',[parser.ParseArg(name)]));for(let i=0;i<(flags&3);i++)children.push(parser.create('node','TeXAtom',[flags&256?parser.create('token','mo',{stretchy:true,largeop:false,mathsize:operatorRatio+'em'},'\u222b'):parser.ParseArg(name)]));const node=parser.create('node','mrow',children);node.setProperty('elStretchIntegral',flags);node.setProperty('elNativeBoxRatio',ratio);node.setProperty('elOperatorRatio',operatorRatio);parser.Push(node);
},Jstat(parser,name){const base=parser.create('node','TeXAtom',[parser.ParseArg(name)]),node=parser.create('node','mrow',[base]);node.setProperty('elJstat',true);parser.Push(node);
},DoubleArrow(parser,name){const flags=Number(parser.GetArgument(name)),ratio=Number(parser.GetArgument(name));if(!Number.isInteger(flags)||flags<0||flags>63||![1,2].includes(flags&3)||!Number.isFinite(ratio)||ratio<=0||ratio>100)throw Error('Invalid double arrow variation');const above=parser.create('node','TeXAtom',[parser.ParseArg(name)]),below=parser.create('node','TeXAtom',[parser.ParseArg(name)]),harpoon=(flags&3)===2,top=parser.create('token','mo',{stretchy:true},harpoon?'\u21c0':'\u2192'),bottom=parser.create('token','mo',{stretchy:true},harpoon?'\u21bd':'\u2190'),node=parser.create('node','mrow',[above,below,parser.create('node','TeXAtom',[top]),parser.create('node','TeXAtom',[bottom])]);node.setProperty('elDoubleArrow',flags);node.setProperty('elNativeBoxRatio',ratio);parser.Push(node);
},WhiteFence(parser,name){const flags=Number(parser.GetArgument(name)),base=parser.create('node','TeXAtom',[parser.ParseArg(name)]),node=parser.create('node','mrow',[base]);if(![1,2,3].includes(flags))throw Error('Invalid white fence variation');node.setProperty('elWhiteFence',flags);parser.Push(node);
},Harpoon(parser,name){const base=parser.ParseArg(name),mark=parser.create('token','mo',{stretchy:true,accent:true},'\u21c0'),under=name.includes('under');parser.Push(parser.create('node',under?'munder':'mover',[base,mark],under?{accentunder:true}:{accent:true}));
},Ruler(parser,name){
 const positions=parser.GetArgument(name).split(',').filter(Boolean).map(Number),types=parser.GetArgument(name).split(',').filter(Boolean).map(Number),count=Number(parser.GetArgument(name));
 if(!Number.isInteger(count)||count<1||count>256||positions.length!==types.length||positions.length>255||positions.some((p,i)=>!Number.isFinite(p)||p<0||p>32767||i&&p<=positions[i-1])||types.some(t=>!Number.isInteger(t)||t<0||t>4))throw Error('Invalid native ruler');
 const children=Array.from({length:count},()=>parser.create('node','TeXAtom',[parser.ParseArg(name)])),node=parser.create('node','mrow',children);node.setProperty('elRuler',{positions,types});parser.Push(node);
},PileRows(parser,name){
 const raw=parser.GetArgument(name),spacing=raw===''?[]:raw.split(',').map(Number);if(spacing.length>30||spacing.some(value=>!Number.isInteger(value)||value < -32768||value>32767))throw Error('Invalid native pile spacing');
 const node=parser.ParseArg(name);let target;node.walkTree(n=>{if(!target&&n.kind==='mtable')target=n;});if(!target)throw Error('Missing native pile table');target.setProperty('elPile',true);target.setProperty('elExplicitRowSpacing',spacing);parser.Push(node);
}});
 Configuration.create('equation-native-fonts',{handler:{macro:['equation-native-glyphs','equation-layout-offsets']}});
 nativeInput=new TeX({packages:['base','ams','braket','cancel','color','enclose','extpfeil','mathtools','mhchem','newcommand','equation-native-fonts']});
}

// Bounded glyph cache survives formula ordering and only asks CoreText for new
// font/style/codepoint combinations. Color and point size do not change outlines.
const faceCache=new ByteCache(64,256*1024);
const glyphCache=new ByteCache(20_000,4*1024*1024);
// Keep a recent working set across alternating validation, paint and PDF.
// The output cache keys are opaque tokens, never references to whole scenes.
const renderCache=isMainThread?new ByteCache(32,12*1024*1024):new ByteCache(4,2*1024*1024);
const paintCache=new ByteCache(64,2*1024*1024);
// One outstanding request per pipe. Only a cache miss or an actual paint
// request can start a process. Both pipes release their child after idle.
const helperLane=()=>({worker:null,tail:Promise.resolve(),idle:null,pendingLayouts:new Map(),pendingRasters:new WeakMap()});
let interactive=helperLane(),batch=helperLane();
const helperIdleMs=30_000;
const activeLane=()=>inBatchRender()?batch:interactive;
const fontManager=await userFontManager();
let retirement,portableGeneration=0;
export const syncFontGeneration=()=>fontManager?.syncFontGeneration()??String(portableGeneration);
fontManager?.onFontGenerationChange(()=>{retirement=retireFontRenderer();});
function checkGeneration(generation){
 if(syncFontGeneration()!==generation)throw Error('Font settings changed during rendering; retry the request');
}
const stats={helperStarts:0,helperRequests:0,glyphMisses:0,glyphHits:0,renderHits:0,renderMisses:0,packedRequests:0,mathJaxMs:0,helperMs:0};
export function nativeRendererStats(){
 const totals={...stats},worker=batchRendererStats();
 for(const key of Object.keys(stats))totals[key]+=worker[key]??0;
 return {...totals,worker,interactiveActive:!!interactive.worker,batchActive:!!batch.worker,cachedFaces:faceCache.size,cachedGlyphs:glyphCache.size,cachedRenders:renderCache.size,
  faceBytes:faceCache.bytes,glyphBytes:glyphCache.bytes,renderBytes:renderCache.bytes,paintBytes:paintCache.bytes};
}
export async function reloadNativeFontRenderer(){
 if(fontManager)fontManager.invalidateFontGeneration();
 else {portableGeneration++;retirement=retireFontRenderer();}
 await retirement;
 return syncFontGeneration();
}
async function retireFontRenderer(){
 // Detach both pipes before yielding. New previews get fresh queues even
 // when a previous batch is still drawing. EOF lets that child finish.
 const retired=[interactive,batch];
 interactive=helperLane();batch=helperLane();
 faceCache.clear();glyphCache.clear();renderCache.clear();paintCache.clear();
 systemFontsPromise=installedMathFonts=undefined; // includes integralOverlays
 alignedSigns=new WeakMap();
 resetSystemTypographyFonts();
 await Promise.all(retired.map(async lane=>{
  await lane.tail;
  clearTimeout(lane.idle);
  lane.worker?.child.stdin.end();
  lane.worker=null;
 }));
}
// The helper advertises this wire format in its first metrics response.
// Float64 preserves the normalized SVG coordinates exactly. Do not send
// outlines twice for repeated symbols, or at all for PDF text glyphs unless
// the same request must also draw them into a raster thumbnail.
function packedVector(request){
 const purePdf=!request.format&&!request.thumbnail;
 const indices=new Map(),packedCommands=[],vector=[];
 let bytes=0;
 for(const item of request.vector){
  const {commands,...attributes}=item;
  if(purePdf&&item.glyph){vector.push({...attributes,commands:[]});continue;}
  let commandIndex=indices.get(commands);
  if(commandIndex===undefined){
   let length=commands.length;
   for(const command of commands)length+=command.values.length;
   bytes+=4*Math.ceil(length*8/3);
   if(bytes>24_000_000)return null;
   const data=new Float64Array(length);
   let offset=0;
   for(const {op,values} of commands){
    data[offset++]=op.charCodeAt(0);
    for(let i=0;i<values.length;i++)data[offset++]=values[i];
   }
   commandIndex=packedCommands.length;
   indices.set(commands,commandIndex);
   packedCommands.push(Buffer.from(data.buffer).toString('base64'));
  }
  vector.push({...attributes,commandIndex});
 }
 const line=JSON.stringify({...request,vector,packedCommands});
 return line.length<=24_000_000&&Buffer.byteLength(line)<=24_000_000?line:null;
}
async function startHelper(lane){
 const binary=await fontMetricsBinary(),manager=fontManager;
 const env={...process.env};
 if(manager){
  env.EQUATIONLAB_USER_FONTS_ENABLED||=manager.isUserFontsEnabled()?'1':'0';
  env.EQUATIONLAB_USER_FONTS_DIR=manager.userFontsDir();
  env.EQUATIONLAB_USER_FONTS_CONFIG=manager.userFontsConfigPath();
 }
 const child=spawn(binary,['--stdio'],{stdio:['pipe','pipe','pipe'],env});
 child.unref();child.stdin.unref?.();child.stdout.unref?.();child.stderr.unref?.();
 const current={child,pending:null,buffer:''};
 stats.helperStarts++;
 const fail=error=>{
  if(lane.worker===current)lane.worker=null;
  const pending=current.pending;
  current.pending=null;
  if(pending){clearTimeout(pending.timer);pending.reject(error);}
  if(child.exitCode===null&&!child.killed)child.kill();
 };
 child.stdout.setEncoding('utf8');
 child.stdout.on('data',data=>{
  current.buffer+=data;
  if(current.buffer.length>32_000_000)return fail(Error('字体工具输出过大'));
  let at;
  while((at=current.buffer.indexOf('\n'))>=0){
   const line=current.buffer.slice(0,at);
   current.buffer=current.buffer.slice(at+1);
   const pending=current.pending;
   current.pending=null;
   if(!pending)continue;
   clearTimeout(pending.timer);
   child.stdout.unref?.();child.stdin.unref?.();
   try{
    const value=JSON.parse(line);
    if(value.packedCommands===true)current.packed=true;
    value.error?pending.reject(Error(value.error)):pending.resolve(value);
   }catch(error){pending.reject(Error('字体工具输出无效: '+error.message));}
  }
 });
 child.on('error',fail);
 child.stdin.on('error',fail);
 child.stdout.on('error',fail);
 child.on('exit',()=>fail(Error('原生字体工具已退出')));
 child.stderr.on('data',()=>{});
 current.fail=fail;
 return current;
}

async function sendHelper(lane,request,prepare,check){
 check?.();
 const current=lane.worker??=await startHelper(lane);
 check?.();
 const started=performance.now();
 stats.helperRequests++;
 const packed=current.packed&&request.vector?packedVector(request):null;
 if(packed)stats.packedRequests++;
 const line=packed??JSON.stringify(request);
 const reply=new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>current.fail(Error('原生字体工具超时')),15000);
  const pending=current.pending={resolve,reject,timer};
  current.child.stdout.ref?.();
  current.child.stdin.ref?.();
  current.child.stdin.write(line+'\n',error=>{
   if(error&&current.pending===pending)current.fail(error);
  });
 });
 // Drain the pipe even if parallel parser initialization failed.
 if(prepare)try{prepare();}catch(error){await reply.catch(()=>{});throw error;}
 try{return await reply;}finally{stats.helperMs+=performance.now()-started;}
}

function enqueueHelper(operation,check){
 const lane=activeLane();
 const result=lane.tail.then(async()=>{
  clearTimeout(lane.idle);
  try{
   check?.();
   return await operation((request,prepare)=>sendHelper(lane,request,prepare,check));
  }
  finally{
   if(lane.worker)lane.idle=setTimeout(()=>{
    const idle=lane.worker;
    lane.worker=null;
    idle?.child.stdin.end();
   },helperIdleMs).unref();
  }
 });
 lane.tail=result.catch(()=>{});
 return result;
}
const helperRequest=(request,check)=>enqueueHelper(send=>send(request),check);
// The native picker has its own catalog. Only an actual request to use a
// nonstandard family should start the helper. Concurrent callers share one
// read, and a failed read can be retried after the helper is rebuilt.
let systemFontsPromise;
export function availableSystemFonts(){
 syncFontGeneration();
 if(systemFontsPromise)return systemFontsPromise;
 const lane=activeLane();
 return systemFontsPromise=helperRequest({availableFonts:true}).then(({fonts})=>{
  if(lane!==activeLane())return availableSystemFonts();
  if(!Array.isArray(fonts)||!fonts.every(validTypographyFontName))throw Error('Invalid CoreText font catalog');
  return Object.freeze(fonts);
 }).catch(error=>{if(lane===activeLane())systemFontsPromise=undefined;throw error;});
}
// Ask CoreText once, and only on encountering a font whose legacy encoding
// can change the selected outline. An ordinary macOS Symbol has a Unicode
// cmap. A Windows Symbol has private F0xx slots and a different integral.
let installedMathFonts;
async function mathFonts(check){
 // Recheck only after entering this lane. Sharing the pending operation
 // could park the editor behind a batch rasterization.
 const lane=activeLane();
 return installedMathFonts??enqueueHelper(async send=>{
  if(installedMathFonts)return installedMathFonts;
  const {mathFonts:names=[],integralOverlays}=await send({faces:[],probeMathFonts:true});
  if(lane!==activeLane())return mathFonts(check);
  return installedMathFonts={families:new Set(names.map(name=>name.toLowerCase())),integralOverlays};
 },check);
}
function textFontFallbacks(font){
 switch(font.toLowerCase()){
  case 'euclid':return ['Times New Roman'];
  case 'euclid symbol':return ['Symbol','STIX Two Math'];
  default:return textFallbacks(font);
 }
}
function encodedGlyph(n,state,installed){
 if(!installed?.size||n.code===0xf700||n.code===0xfffd)return;
 const family=state.font.toLowerCase(),legacy=legacyGlyph(n.code);
 const code=legacy?.unicode??n.code;
 const tryFace=(font,position)=>{
  if(!installed.has(font.toLowerCase())||position===undefined)return;
  // Never interpret an arbitrary byte on a different face. If a record
  // supplies an incompatible slot, keep its semantic Unicode fallback.
  if(font.toLowerCase()===family&&n.fontPosition!==undefined&&n.fontPosition!==position)return;
  return {font,code,position};
 };
 if(family==='symbol'||family==='euclid symbol'){
  const normalized=({0x2a:0x2217,0x2d:0x2212,0x27e8:0x2329,0x27e9:0x232a})[code]??code;
  const bound=tryFace(state.font,mathFontPosition('Symbol',normalized));
  if(bound)return {...bound,code:normalized};
  return;
 }
 const extra=mathFontPosition('MT Extra',n.code)??mtExtraPosition(code);
 if(family==='cambria math'&&!n.explicitSelection&&extra!==undefined&&usesBundledMathOutline(n.code,state.font,state.encoding)){
  const face=tryFace('MT Extra',extra);
  if(face)return face;
 }
 if(family==='mt extra'||family==='euclid extra'){
  const face=tryFace(state.font,extra);
  if(face)return face;
 }
 // Canonicalize old Cambria Letterlike capitals only for an automatic
 // mathematics binding, never for a user-selected text font.
 if(legacy&&(family==='mt extra'||family===legacy.font.toLowerCase()||
    family==='cambria math'&&!n.explicitSelection&&usesBundledMathOutline(n.code,state.font,state.encoding))){
  return tryFace(legacy.font,legacy.position)??tryFace('MT Extra',extra);
 }
}
// Match the resolved Unicode scalar, including the BMP exceptions that
// MathType can store directly instead of using a private MTCode.
const mathCapitals=new Map();
for(const [start,font,variant] of [[0xf080,'MathJax AMS','normal'],[0xf100,'MathJax Calligraphic','-tex-calligraphic']]){
 for(let i=0;i<26;i++){
  const {unicode,position}=legacyGlyph(start+i);
  // MathJax's double-struck variant redirects to normal[Unicode]. The
  // calligraphic variant holds its own outlines at ASCII A through Z.
  mathCapitals.set(unicode,{font,variant,index:variant==='normal'?unicode:position});
 }
}
function mathCapitalGlyph(texFont,code){
 const {variant,index}=mathCapitals.get(code);
 const entry=texFont.getChar(variant,index),p=entry?.[3]?.p;
 if(!p)throw Error('Missing MathJax capital outline U+'+code.toString(16));
 // SVGWrapper adds M and Z to its compact path; layout needs the full
 // outline (including the closing segment) for ink and script clearance.
 const path='M'+p+'Z',commands=outlineCommands(path);
 const [left,bottom,right,top]=vectorInkBounds({vector:[{commands,matrix:[1,0,0,1,0,0]}]});
 return {advance:entry[2]*1000,height:top,depth:Math.max(0,-bottom),bottom,left,right,path,mathJaxPath:p,trueType:false};
}
function faceKey({font,style,fallbackFonts,stixIntegral,mathCapital,fontPositions}){
 return font.toLowerCase()+'\0'+style+'\0'+(fallbackFonts===undefined?'!':fallbackFonts.join('\0'))+(stixIntegral?'\0integral':mathCapital?'\0capital':fontPositions?'\0encoded':'');
}
// Rounded ink spans in 1/1000 em, measured against the Monotype Symbol
// F0xx slots. Keep the Symbol cell: a full STIX relation advances .72 em
// instead of .549, and repeated products would move the following terms.
// At these spans STIX gives a closer stroke for crossed/wavy signs and
// products. Times has the lighter angles and the matching baseline rules.
const mathSigns=new Map([
 ['+−=',{}], // Existing Times metrics also drive optical +, − and = gaps.
 ['<>',{width:491,height:513}],
 ['≤≥',{width:491,height:621,center:310.5,underline:true}],
 ['±',{width:513,height:620,center:310}],
 ['÷',{width:513,height:421}],
 ['¬',{width:644,height:276,center:138}],
 ['∂∞',{natural:true}], // Times already matches the F0B6 and F0A5 cells.
 ['≠',{width:513,height:513,stix:true}],
 ['≈',{width:499,height:350,stix:true}],
 ['≡',{width:514,height:336,stix:true}],
 ['≅',{width:513,height:510,stix:true}],
 ['×',{width:431,height:430,stix:true}],
 ['∧∨',{width:557,height:447,center:223.5,stix:true}]
].flatMap(([chars,spec])=>[...chars].map(c=>[c.codePointAt(0),spec])));
let alignedSigns=new WeakMap();
function alignedOperator(glyph,original,{width,height,center=250,underline,natural}){
 let result=alignedSigns.get(glyph);
 if(result)return result;
 // In the 12 pt Windows WMF the rule is 96/384 em above the baseline.
 // Move the measured bounds with the path. A PDF text run would draw the
 // unmodified glyph again at the original font's axis.
 const advance=width?original.advance:glyph.advance,left=width?(advance-width)/2:glyph.left;
 const sx=width?width/(glyph.right-glyph.left):1;
 const span=height??(glyph.height-glyph.bottom),bottom=natural?glyph.bottom:center-span/2,top=bottom+span;
 const commands=outlineCommands(glyph.path);
 let sy=span/(glyph.height-glyph.bottom),rule=false;
 // In Times ≤ and ≥ the separate rule is below zero. Fit the angle to
 // the same height as < and >, and lift the rule to the baseline without
 // compressing its stroke or leaving Times' large intervening gap.
 if(underline&&glyph.bottom<0){
  const ys=commands.flatMap(c=>c.values.filter((_,i)=>i%2));
  const low=Math.min(...ys.filter(y=>y>=0)),high=Math.max(...ys.filter(y=>y<0));
  if(low>0&&low<glyph.height&&high-glyph.bottom<span-513){
   rule=true;
   sy=513/(glyph.height-low);
  }
 }
 const moveY=y=>rule&&y<0?y-glyph.bottom:top+(y-glyph.height)*sy;
 const path=commands.map(({op,values})=>op+values.map((v,i)=>
  (i%2?moveY(v):left+(v-glyph.left)*sx).toFixed(3)).join(' ')).join('');
 result={...glyph,path,advance,left,right:width?left+width:glyph.right,bottom,height:top,depth:Math.max(0,-bottom),
  trueType:false,glyphId:0,thinSymbolOperator:true,symbolAdvance:original.advance,
  symbolLeft:original.left,symbolRight:original.right};
 alignedSigns.set(glyph,result);
 return result;
}
function alignAppleSymbol(symbol,codes,times,stix){
 // CoreText can resolve two different fonts with PostScript name Symbol.
 // In addition to excluding the F0xx face, positively identify Apple's
 // short, heavy '=' by its measured bounds. Leave unknown faces alone.
 const eq=symbol.glyphs[61];
 if(eq?.postscript!=='Symbol'||Math.round(eq.advance)!==549||
    Math.round(eq.right-eq.left)!==464||Math.round(eq.height)!==336||Math.round(eq.bottom)!==136)return;
 for(const code of codes){
  const spec=mathSigns.get(code),original=symbol.glyphs[code];
  if(!spec||original?.postscript!=='Symbol')continue;
  const source=(spec.stix?stix:times)?.glyphs[code];
  if(source?.postscript===(spec.stix?'STIXTwoMath-Regular':'TimesNewRomanPSMT')&&
     source.path&&!source.missingOutline&&source.right>source.left&&source.height>source.bottom)
   symbol.glyphs[code]=alignedOperator(source,original,spec);
 }
}
// Keep only requested characters in a live layout. Pin them locally across
// the IPC await, even if concurrent requests evict their shared cache entries.
function bundledGlyph(face,code,texFont){
 if(face.mathCapital)return mathCapitalGlyph(texFont,code);
 if(face.stixIntegral){
  const source=stixIntegrals.glyphs[code];
  if(source)return {...source,postscript:stixIntegrals.font.postscript,glyphId:0,trueType:false,syntheticItalic:false,syntheticBold:false};
 }
 if(face.style===0&&face.font.toLowerCase()==='mt extra'){
  const source=mtExtraOperators[code];
  if(source){
   const [left,bottom,right,top]=source.bounds;
   return {advance:source.advance,height:Math.max(0,top),depth:Math.max(0,-bottom),bottom,left,right,path:source.path,postscript:source.postscript};
  }
 }
}
function cacheGlyph(key,glyph){
 const chars=(glyph.path?.length??0)+(glyph.mathJaxPath?.length??0)+(glyph.postscript?.length??0);
 glyphCache.set(key,glyph,512+2*chars);
}
async function metrics(faces,texFont,check){
 check?.();
 const lane=activeLane();
 const result=[],needed=[],pending=[];
 for(const face of faces){
  const key=faceKey(face),glyphs={},missing=[];
  const bundled=face.mathCapital||face.stixIntegral||(!face.fontPositions&&face.style===0&&face.font.toLowerCase()==='mt extra');
  let info=faceCache.get(key);
  for(const code of face.characters){
   const id=key+'\0'+code;
   let glyph=info&&glyphCache.get(id);
   if(!glyph&&bundled){
    glyph=bundledGlyph(face,code,texFont);
    if(glyph){
     if(!info){
      const postscript=face.mathCapital?face.font.replace(' ','_')+'-Regular':glyph.postscript;
      info={postscript,syntheticItalic:false,syntheticBold:false};
      faceCache.set(key,info,1024+2*postscript.length);
     }
     cacheGlyph(id,glyph);
    }
   }
   if(glyph)glyphs[code]=glyph;
   else missing.push(code);
  }
  stats.glyphHits+=face.characters.length-missing.length;
  if(missing.length){
   pending.push({key,index:result.length,info});
   needed.push({...face,characters:missing});
  }
  result.push({...info,...face,glyphs});
 }
 if(needed.length)await enqueueHelper(async send=>{
  // Earlier requests may have populated a subset while this job waited.
  // Commit the response before the next request on this pipe rechecks.
  const delta=[],owners=[];
  for(const [i,face] of needed.entries()){
   const {key,index,info}=pending[i],latest=faceCache.get(key)??info;
   const characters=[];
   if(latest)Object.assign(result[index],latest);
   for(const code of face.characters){
    const glyph=latest&&glyphCache.get(key+'\0'+code);
    if(glyph){result[index].glyphs[code]=glyph;stats.glyphHits++;}
    else characters.push(code);
   }
   if(characters.length){
    stats.glyphMisses+=characters.length;
    delta.push({...face,characters});
    owners.push({key,index,info:latest});
   }
  }
  if(!delta.length)return;
  const response=await send({faces:delta},nativeInput?undefined:prepareNativeInput);
  if(lane!==activeLane())return;
  if(!Array.isArray(response.faces)||response.faces.length!==delta.length)throw Error('Missing CoreText face response');
  for(const [i,{key,index,info}] of owners.entries()){
   const {glyphs,metrics,postscript,syntheticItalic,syntheticBold}=response.faces[i];
   // Preserve primary metrics even when the new delta is all fallback glyphs.
   const primary=info?.metrics?info:{metrics,postscript,syntheticItalic,syntheticBold};
   faceCache.set(key,primary,1024+2*primary.postscript.length);
   Object.assign(result[index],primary);
   for(const code of delta[i].characters){
    const glyph=glyphs[code];
    if(!glyph)throw Error('Missing CoreText glyph response');
    result[index].glyphs[code]=glyph;
    cacheGlyph(key+'\0'+code,glyph);
   }
  }
 },check);
 check?.();
 return lane===activeLane()?result:metrics(faces,texFont,check);
}
/** Explicit worker-start warmup; importing this module starts no processes. */
export async function warmNativeRenderer({signal}={}){
 signal?.throwIfAborted();
 syncFontGeneration();
 const signs=[43,61,8721,8747];
 await metrics([
  {font:'Times New Roman',style:0,characters:[32,61,120,73,49,50]},
  {font:'Times New Roman',style:2,characters:[120,121]},
  // A private Windows Symbol may expose these only at F000 + byte.
  // The helper ignores these positions for Apple's Unicode Symbol.
  {font:'Symbol',style:0,characters:signs,fallbackFonts:['STIX Two Math'],
   fontPositions:Object.fromEntries(signs.map(code=>[code,mathFontPosition('Symbol',code)]))},
  {font:'STIX Two Math',style:0,characters:[0x2a7e]}
 ],undefined,()=>signal?.throwIfAborted());
 // One tiny SVG initializes parser/wrapper code while the editor is loading;
 // no PNG, PDF, catalog traversal, or user document is touched.
 signal?.throwIfAborted();
 await renderNative(makeOle('x^2'),{raster:false,signal});
 signal?.throwIfAborted();
}
function pointValue(d,full){
 const value=Number(d?.value);
 if(!Number.isFinite(value)||value<=0)throw Error('Unsupported native typesize');
 // Unit labels are checked against the public MTEF dimension encoding.
 return nativeDimension32(d,Math.trunc(full*32))/32;
}

let baseFont;
function formulaFont(){
 if(!baseFont)baseFont=createBaseFont();
 // Layout overrides only these two dictionaries. Each elN variant is newly
 // created and inherits the common normal outlines without changing them.
 const font=Object.create(baseFont);
 font.params={...baseFont.params};
 font.variant={...baseFont.variant};
 return font;
}

// Above 2.2 em MathType uses two curved ends and a straight extender.
// MathJax's two caps alone need 3.62 em. In the intervening range keep
// the STIX contours, joining their halves at the two vertical tangents.
function extendedParenthesis(path,h,d){
 const commands=outlineCommands('M'+path);
 if(commands.map(c=>c.op).join('')!=='MCLCCLCZ')return path;
 const center=(h-d)*500,radius=(h+d)*500,cap=800;
 const side=Math.sign(commands[1].values[1]-center);
 const end=(y,sign)=>center+sign*(radius-cap)+(y-center)*cap/radius;
 return commands.map(({op,values},i)=>{
  const sign=i<4?side:-side;
  const join=i===4?'L'+commands[3].values[4]+' '+end(center,sign):'';
  return join+op+values.map((v,j)=>j%2?end(v,sign).toFixed(3):v).join(' ');
 }).join('').slice(1);
}

// Full-sized Symbol components. Keep these outside the CHAR registry:
// a template decoration has no semantic Unicode character in the PDF.
// The public fallback uses parametric caps and stems in a 384-unit em.
// Its pen and side bearings are independent of the number of extenders.
function geometricFenceParts(){
 const paths={},top=356,foot=-31,pen=18;
 const add=(slot,d,axis,flip=false)=>{
  for(const side of [0,1]){
   const code=0xf000+slot+side*16;
   let i=0;
   paths[code]=d.replace(/-?\d+(?:\.\d+)?/g,t=>{
    const y=i++%2,coordinate=y?(flip?top+foot-Number(t):Number(t)):side?axis-Number(t):Number(t);
    return (coordinate*1000/384).toFixed(3);
   });
  }
 };
 const stem=x=>'M'+x+' '+foot+'L'+x+' '+top+'L'+(x+pen)+' '+top+'L'+(x+pen)+' '+foot+'Z';
 const round='M16 -31L16 68C16 211 71 318 164 356L168 352C84 294 34 204 34 68L34 -31Z';
 const square='M0 -31L0 356L132 356L132 338L18 338L18 -31Z';
 const brace='M79 -31L79 246Q79 346 171 356L171 347Q97 331 97 232L97 -31Z';
 for(const bottom of [false,true]){
  add(bottom?0xe8:0xe6,round,148,bottom);
  add(bottom?0xeb:0xe9,square,138,bottom);
  add(bottom?0xee:0xec,brace,176,bottom);
 }
 add(0xe7,stem(16),148);
 add(0xea,stem(0),138);
 add(0xed,'M79 -31L79 48Q79 135 5 155L5 170Q79 190 79 277L79 356L97 356L97 277Q97 178 14 162Q97 146 97 48L97 -31Z',176);
 paths[0xf0ef]=stem(79).replace(/-?\d+/g,t=>(Number(t)*1000/384).toFixed(3));
 return paths;
}
const publicParts=geometricFenceParts();
async function installFenceParts(font,symbol,check){
 const codes=Object.keys(publicParts).map(Number);
 let glyphs;
 if(symbol?.style===0&&symbol.glyphs[61]?.postscript==='SymbolMT'){
  // A local Symbol subset may have letters but no assembly slots. Never
  // combine caps from one face with extenders from a different face.
  try{
   const [parts]=await metrics([{font:'Symbol',style:0,characters:codes}],font,check);
   if(codes.every(c=>parts.glyphs[c]?.postscript==='SymbolMT'&&parts.glyphs[c].path&&!parts.glyphs[c].missingOutline))glyphs=parts.glyphs;
  }catch(error){
   if(!/Missing glyph/.test(error.message))throw error;
  }
 }
 const variant='-fence-parts',chars={};
 font.createVariant(variant,'normal');
 font.variant[variant].cacheID=glyphs?'TEX-SymbolMT':'TEX-Geometric';
 for(const code of codes){
  const p=(glyphs?.[code]?.path??publicParts[code]).slice(1);
  chars[code]=[356/384,31/384,0,{p}];
 }
 font.defineChars(variant,chars);
}

function createBaseFont(){
 const font=new TeXFont();
 // Use Times-matched STIX Two Math vertical delimiter variants (13 fine
 // optical sizes from 0.93em to 3.82em) instead of thin Computer Modern fences
 // with wide TeX sidebearings. Keep existing multi-piece assembly for >3.82em.
 font.sizeVariants=[...font.sizeVariants];
 const stixBase=font.sizeVariants.length;
 font.delimiters={...font.delimiters};
 for(let s=0;s<stixFences.maxVariants;s++){
  const name=`-stix-s${s}`;
  font.createVariant(name,'normal');font.variant[name].cacheID=`TEX-STIX${s}`;font.sizeVariants.push(name);
 }
 for(const [codeText,entries]of Object.entries(stixFences.delimiters)){
  const code=Number(codeText),sizes=[],variants=[];
  for(let s=0;s<entries.length;s++){
   const [h,d,w,path]=entries[s];
   let p=path;
   if(code===40||code===41){
    if(h+d>2.2)p=extendedParenthesis(p,h,d);
    // The ParBox advance measures ink. STIX includes blank bearings on
    // both sides. Fit the contour once, before the native size transform.
    const commands=outlineCommands('M'+p);
    const [left,,right]=vectorInkBounds({vector:[{commands,matrix:[1,0,0,1,0,0]}]});
    p=commands.map(({op,values})=>op+values.map((v,i)=>i%2?v:
     ((v-left)*w*1000/(right-left)).toFixed(3)).join(' ')).join('').slice(1);
   }
   font.defineChars(`-stix-s${s}`,{[code]:[h,d,w,{p}]});
   sizes.push(h+d);variants.push(stixBase+s);
  }
  const [h0,d0,w0,p0]=entries[0];
  font.defineChars('normal',{[code]:[h0,d0,w0,{p:p0}]});
  font.delimiters[code]={...(font.delimiters[code]??{dir:1}),sizes,variants};
 }
 return font;
}

// MathJax 3 registers tagformat/mathtools classes that close over each TeX
// instance for the life of the process. Use one private input for the fixed
// vocabulary emitted by oleRenderLatex. Never feed editor LaTeX to this jax.
// Keep this section synchronous: fonts are resolved before entering it.
let nativeDocument;
function nativeSvg(latex,font,layout,hasPreferences){
 if(!nativeDocument){
  prepareNativeInput();
  const output=new SVG({fontCache:'local',localID:'1',font:baseFont,wrapperFactory:layout.factory,mathmlSpacing:true});
  nativeDocument=mathjax.document('',{InputJax:nativeInput,OutputJax:output});
 }
 const {inputJax:[tex],outputJax:output}=nativeDocument;
 output.factory=layout.factory;
 output.factory.jax=output;
 output.font=font;
 // MTEF already supplies absolute sizes. Avoid scaling nested templates a
 // second time by MathJax's script factor.
 const applySizes=({data})=>data.root.walkTree(node=>{
  const ratio=node.getProperty('equationNativeSize');
  if(ratio){node.attributes.set('scriptlevel',0);node.attributes.set('mathsize',ratio+'em');}
  else if(hasPreferences&&['mfrac','msqrt','mroot','mtable','mrow','inferredMrow','msub','msup','msubsup','munder','mover','munderover','menclose','mpadded'].includes(node.kind)){
   node.attributes.set('scriptlevel',0);
  }
 });
 tex.postFilters.add(applySizes,10);
 tex.postFilters.add(layout.postFilter,20);
 const started=performance.now();
 try{
  const container=nativeDocument.convert(latex,{display:false});
  const root=adaptor.firstChild(container);
  const svg=adaptor.outerHTML(root);
  if(svg.includes('data-mjx-error'))throw Error('原生字体排版失败: '+(svg.match(/data-mjx-error="([^"]*)"/)?.[1]??'unknown layout error'));
  return {svg,outlines:parseNativeVector(root,svg)};
 }finally{
  stats.mathJaxMs+=performance.now()-started;
  // Keep the initialized jax, but release the last formula even on errors.
  output.math=output.container=output.nodeMap=null;
  output.font=baseFont;
  output.unknownCache.clear();
  output.fontCache.clearLocalID();
  output.clearFontCache();
  output.options.titleID=0;
  tex.postFilters.remove(layout.postFilter);
  tex.postFilters.remove(applySizes);
  tex.reset();
  tex.parseOptions.clear();
  tex.mathNode=null;
  tex.latex='';
 }
}

/** Actual CoreText outlines/advances drive MathJax's layout. This does not
 * claim pixel-identical spacing across font families or rasterizers. */
export async function renderNative(ole,{raster=true,cacheRaster=true,scale,maxWidth,maxHeight,allowUnknownExtensions=false,compactInline=false,signal=currentRenderSignal()}={}){
 signal?.throwIfAborted();
 const generation=syncFontGeneration();
 const {preview,outlines}=await renderNativeInternal(ole,{allowUnknownExtensions,compactInline,signal});
 signal?.throwIfAborted();
 // Each consumer gets a fresh buffer
 // and its own copies of the only mutable public metadata.
 const png=raster?await rasterizeOutlines(outlines,preview,{scale,maxWidth,maxHeight,signal,cacheRaster}):undefined;
 signal?.throwIfAborted();
 checkGeneration(generation);
 const {svg,width,height,depth,warnings,faces,fullSize,sizeSource}=preview;
 return {svg,png,width,height,depth,warnings:[...warnings],faces:faces.map(face=>({...face})),fullSize,sizeSource};
}

// Reserve both possible boxed SVG strings up front. Charge for JS arrays,
// command objects (at most six coordinates each), transforms and clip stacks,
// not just the much smaller serialized path strings.
function renderCost({svg,outlines,faces,warnings,textGlyphs}){
 let bytes=4096+6*svg.length;
 const paths=new Set();
 for(const {commands,clips} of outlines.vector){
  bytes+=1024+512*clips.length;
  if(!paths.has(commands)){paths.add(commands);bytes+=384*commands.length;}
 }
 for(const face of faces)bytes+=512+2*(face.font.length+(face.postscript?.length??0));
 for(const [id,glyph] of textGlyphs)bytes+=512+2*(id.length+glyph.postscript.length);
 for(const warning of warnings)bytes+=128+2*warning.length;
 return bytes;
}

function cacheRender(key,raw,boxes){
 // A concurrent request can finish while waiting for CoreText.
 if(renderCache.has(key))return;
 const cost=renderCost(raw);
 if(cost<=4*1024*1024)renderCache.set(key,{raw,boxes},cost);
}

// Each caller can stop waiting without closing the shared stdio pipe. Skip
// unsent work only when every consumer has cancelled. Once a packet has been
// sent, sendHelper always consumes its response before the next packet.
function sharedWork(map,key,signal,run){
 signal?.throwIfAborted();
 let job=map.get(key);
 if(job)job.consumers.add(signal);
 else{
  job={consumers:new Set([signal])};
  const remove=()=>{if(map.get(key)===job)map.delete(key);};
  const check=()=>{
   for(const consumer of job.consumers)if(!consumer?.aborted)return;
   remove();
   signal.throwIfAborted();
  };
  job.promise=run(check).finally(remove);
  if(map.size<16)map.set(key,job);
 }
 if(!signal)return job.promise;
 return new Promise((resolve,reject)=>{
  const cancel=()=>reject(signal.reason);
  signal.addEventListener('abort',cancel,{once:true});
  job.promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',cancel));
  if(signal.aborted)cancel();
 });
}

async function renderNativeInternal(ole,{allowUnknownExtensions=false,compactInline=false,signal=currentRenderSignal()}){
 signal?.throwIfAborted();
 // Font, style, size and color are in the OLE. Bundled resources and the
 // CoreText glyph cache are process-local. Never mix extension policies.
 const key=Number(!!allowUnknownExtensions)+':'+createHash('sha256').update(ole).digest('hex');
 const entry=renderCache.get(key);
 let layout=entry;
 if(!layout){
  // Share completed scenes across lanes. Never let a pending scene behind
  // an export hold an interactive request for the same formula.
  const lane=activeLane(),{pendingLayouts}=lane;
  if(pendingLayouts.has(key))stats.renderHits++;
  else stats.renderMisses++;
  layout=await sharedWork(pendingLayouts,key,signal,async check=>({
   raw:await layoutNative(ole,allowUnknownExtensions,check),boxes:[]
  }));
  signal?.throwIfAborted();
  if(lane!==activeLane())throw Error('Font settings changed during layout; retry the request');
 }else stats.renderHits++;
 // Validation normally asks for the classic box even for a subsequent
 // compact inline save. The two share ink and paths but never geometry.
 const {raw,boxes}=layout;
 const preview=boxes[compactInline?1:0]??=boxNative(raw,compactInline);
 if(!entry)cacheRender(key,raw,boxes);
 return {preview,outlines:raw.outlines,textGlyphs:raw.textGlyphs};
}

async function layoutNative(ole,allowUnknownExtensions,check){
 check();
 const inspected=inspectOle(ole),{parsed}=inspected;
 function validatePreferenceDigits(nodes){for(const n of nodes){
  // MTEF defines numeric digits0..9, decimal A and minus B. C/D/E in
  // numeric text cannot be emitted by the original preference writer658470.
  // Keep them readable/opaque in MtefReader; do not render and write back a
  // plausible preview of the known EQL physical-block contamination.
  if(n.type===18&&[...n.sizes,...n.spaces].some(d=>d.slice(1).some(v=>v>=12&&v<=14)))throw Error('Invalid native preference dimension nibbles; original data remains unchanged');
  if(n.children)validatePreferenceDigits(n.children);
 }}validatePreferenceDigits(parsed.records);
 function containsPreferences(nodes){return nodes.some(n=>n.type===18||n.children&&containsPreferences(n.children));}
 // A MathPage Symbol payload has no EQN_PREFS: its glyph state is fully
 // explicit. Do not manufacture global styles or logical sizes for that case.
 const prefs=containsPreferences(parsed.records)?readTypography(ole,inspected):null;
 let full=prefs?pointValue(prefs.sizes[0],12):undefined;
 if(prefs&&(full<2||full>127))throw Error('预览支持 2–127 pt 的完整字号');
 const sizes=prefs?[...prefs.sizes,...prefs.extraSizes].map(d=>pointValue(d,full)):[],fonts=[],encodings=[],styles=[],states=new Map(),layoutSizes=new Map(),layoutColors=new Map(),colors=[prefs?'#000000':undefined];
 const compoundDecorations=new Set();function compounds(nodes){for(const n of nodes){if(n.type===3&&n.selector===15){const decor=(n.children??[]).filter(c=>c.type===2);if(n.variation&256||decor.length>1)for(const c of decor)if(c.typeface===11||c.typeface===22)compoundDecorations.add(c.start);}if(n.children)compounds(n.children);}}compounds(parsed.records);
 const subordinateFractions=new Set();
 let hasPartFence=false,hasMatrix=false;
 let size=sizes[0],logicalSize=0,color=colors[0],probeMathFonts=false;
 function walk(nodes,parentSize=0,fractionDepth=0){for(const n of nodes){
  if(!prefs&&[3,4,5,6,7].includes(n.type))throw Error('Preference-free template geometry is not supported');
  if(n.type===5)hasMatrix=true;
  if(n.type===17)fonts.push(n);
  else if(n.type===19)encodings.push(n.name);
  else if(n.type===8)styles.push(n);
  else if(n.type>=10&&n.type<=14){logicalSize=n.type-10;size=sizes[logicalSize];}
  else if(n.type===9){
   logicalSize=n.logicalSize??0;
   if(n.pointSize!==undefined){
    // Original reader 0x6c9270 negates the unsigned wire magnitude into its
    // signed internal logical size. Original writer 0x6c9d00 reverses that.
    if(n.pointSize<1||n.pointSize>32768)throw Error('Invalid explicit native SIZE');
    size=n.pointSize/32;
    // 688a20 maps explicit sizes to the nearest logical size for
    // dispatch. Keep the exact point size for outlines and placement.
    for(let i=1;i<Math.min(7,sizes.length);i++)
     if(Math.abs(sizes[i]-size)<Math.abs(sizes[logicalSize]-size))logicalSize=i;
   }else {const base=sizes[n.logicalSize];if(!base)throw Error('Unsupported logical typesize without native preferences');size=base+n.delta/32;}
   if(size<=0||size>512)throw Error('Native SIZE is outside the rendering range');
  }else if(n.type===16)colors.push(nativeRgbColor(n));
  else if(n.type===15){
   color=colors[n.color];
   if(color instanceof Error)throw color;
   if(!color)throw Error('Missing explicit native color definition '+n.color);
  }
  if([1,2,3,4,5].includes(n.type))layoutSizes.set(n.start,size/full);
  if([1,2,3,4,5,6].includes(n.type))layoutColors.set(n.start,color);
  if(n.type===2&&!compoundDecorations.has(n.start)&&n.typeface!==22&&n.typeface!==24&&!(n.typeface===23&&n.code===9&&n.fontPosition===9)){
   const definition=n.typeface<0?styles[-n.typeface-1]:prefs?.styles[n.typeface-1];
   if(!definition)throw Error('Missing native font style for typeface '+n.typeface);
   const localFont=n.typeface<0?fonts[definition.font-1]:null,font=n.typeface<0?localFont?.name:definition.font;
   if(!font)throw Error('Missing native font');if(definition.style&~3)throw Error('Unknown native character style bits');
   if(!Number.isFinite(size))throw Error('Missing explicit native SIZE without EQN_PREFS');
   if(!color)throw Error('Missing explicit native color without EQN_PREFS');
   const encoding=encodings[(localFont?.encoding??definition.encoding)-5];
   if(/^(?:Euclid(?: Symbol| Extra| Math One| Math Two)?|MT Extra|Symbol)$/i.test(font)||
      ((legacyGlyph(n.code)||mtExtraPosition(n.code)!==undefined)&&usesBundledMathOutline(n.code,font,encoding)))probeMathFonts=true;
   states.set(n.start,{font,encoding,style:definition.style,size,logicalSize,color});
  }
  if(n.children){
   const fraction=n.type===3&&n.selector===11;
   // 673cb0/673da0 count both stacked and slash fractions. Their
   // child slots may override SIZE independently of the template.
   if(fraction&&(logicalSize!==0||parentSize!==0||fractionDepth))subordinateFractions.add(n.start);
   walk(n.children,logicalSize,fractionDepth+Number(fraction));
  }
 }}walk(parsed.records);
 // This is only the coordinate unit for the layout engine, not a supplied
 // Full preference. The original explicit point sizes remain authoritative.
 if(!prefs){if(states.size!==1)throw Error('Preference-free rendering requires a single explicit native glyph');full=states.values().next().value.size;}
 const originals=probeMathFonts||compoundDecorations.size?await mathFonts(check):undefined;
 check();
 const installed=originals?.families;
 const faces=[],faceIds=new Map(),characterSets=[];
 const registeredGlyph=(code,font,style,{size,color,logicalSize},fallbackFonts=textFontFallbacks(font),{stixIntegral=false,mathCapital=false,position}={})=>{
  // Keep SIZE 3 separate from text occurrences of the same scalar.
  const display=logicalSize===3&&style===0&&(code===0x2211||code===0x222b);
  const face={font,style,fallbackFonts,stixIntegral,mathCapital,display,fontPositions:position===undefined?undefined:{}},key=faceKey(face)+(display?'\0display':'');let index=faceIds.get(key);
  if(index===undefined){index=faces.length;faceIds.set(key,index);faces.push({...face,characters:[]});characterSets.push(new Set());}
  if(!characterSets[index].has(code)){characterSets[index].add(code);faces[index].characters.push(code);}
  if(position!==undefined)faces[index].fontPositions[code]=position;
  return `\\elglyph{el${index}}{${size/full}}{${code.toString(16)}}{${color}}{${logicalSize}}`;
 };
 const glyphToken=(n,plain)=>{
  if(/\s/.test(String.fromCharCode(n.code)))return plain;
  let state=states.get(n.start);if(!state)throw Error('Missing native glyph state');
  const encoded=encodedGlyph(n,state,installed);
  if(encoded)return registeredGlyph(encoded.code,encoded.font,state.style,state,['STIX Two Math'],{position:encoded.position});
  if(state.font.toLowerCase()==='euclid symbol'&&!installed?.has('euclid symbol'))state={...state,font:'Symbol'};
  if(state.font.toLowerCase()==='euclid extra'&&!installed?.has('euclid extra'))state={...state,font:'MT Extra'};
  // MTEF's Symbol position for '*' has no Unicode U+002A outline in the
  // macOS Symbol face. Draw the equivalent mathematical asterisk from the
  // shipped STIX face for preview only; keep the source MTEF font and bytes.
  // Old Equation Lab objects also used ASCII '-' in Symbol; render it as a
  // mathematical minus without changing stored data or text hyphens.
  const lowerFont=state.font.toLowerCase(),symbol=lowerFont==='symbol',symbolStar=symbol&&n.code===0x2a;
  // An explicitly chosen face can share its name and code point with an
  // automatic math fallback. Keep the selected CoreText family and traits
  // for all output formats. Legacy encoded glyphs still need translation.
  const bound=n.explicitSelection||n.typeface===9||n.typeface===10;
  if(bound&&!symbol&&lowerFont!=='mt extra'&&legacyOutline(n.code,state.font)===null){
   return registeredGlyph(n.code,state.font,state.style,state);
  }
  // Upgrade default math integrals (\int, \iint, \iiint, \oint, ...) to the
  // bundled STIX Two Math upright optical display glyphs (.updsp), matching
  // Windows MathType's upright silhouette instead of Apple Symbol's slanted
  // overflowing integral. Preserve source MTEF bytes untouched.
  const stixIntegralGlyph=!!stixIntegrals.glyphs[n.code];
  const useStixIntegral=state.style===0&&stixIntegralGlyph&&(symbol||lowerFont==='stix two math'||lowerFont==='cambria math'||usesBundledMathOutline(n.code,state.font,state.encoding));
  if(useStixIntegral)return registeredGlyph(n.code,'STIX Two Math',0,state,undefined,{stixIntegral:true});
  // Legacy single-CHAR multiple/contour integrals (\iint U+222C, \iiint U+222D,
  // \oint U+222E, ...) in Symbol have no macOS Symbol glyph; when bold/italic
  // bypasses the upright .updsp table, reuse bundled STIX Two Math outlines
  // with CoreText's synthetic bold/italic transforms.
  const symbolStixIntegral=symbol&&stixIntegralGlyph&&n.code!==0x222b;
  // The macOS Symbol cmap exposes its own angleleft/angleright outlines at
  // U+3008/3009, not the old MathType U+2329/232A or modern math U+27E8/27E9.
  // These are the same named Symbol glyphs (not a CJK-font substitution).
  // Resolve only the outline lookup; the source MTCode and font position stay
  // intact for no-op saves and character-only edits.
  const symbolAngle=symbol?symbolAngleOutlines[n.code]:undefined;
  // macOS Symbol lacks the fixed double vertical line. Resolve the MT Extra
  // ellipsis, h-bar and script l by MTCode, never as their ANSI positions.
  const symbolDoubleBar=symbol&&n.code===0x2016;
  const mtExtraMath=lowerFont==='mt extra'&&[0x22ef,0x210f,0x2113].includes(n.code);
  const alias=legacyOutline(n.code,state.font),eastAsianMath=n.typeface===12&&[0x2223].includes(n.code),missing=n.code===0xf700;
  const useSTIX=symbolStar||symbolDoubleBar||symbolStixIntegral||mtExtraMath||alias!==null||eastAsianMath||missing||usesBundledMathOutline(n.code,state.font,state.encoding);
  const code=missing?0x25a1:alias??symbolAngle??(symbolStar?0x2217:symbol&&n.code===0x2d?0x2212:n.code),fontName=useSTIX?'STIX Two Math':state.font,fontStyle=state.style;
  // Only replace regular mathematical capitals. Explicit text fonts and
  // styled glyphs still use their existing CoreText traits.
  const capital=fontStyle===0&&(useSTIX||/^euclid math (one|two)$/.test(lowerFont))&&mathCapitals.get(code);
  if(capital)return registeredGlyph(code,capital.font,0,state,undefined,{mathCapital:true});
  // The document's East Asian style can use an ordinary family such as Arial.
  // Allow a fallback for CJK in that slot without weakening explicit math fonts.
  const eastAsianFont=n.typeface===12&&eastAsianTextFont(String.fromCharCode(code));
  const fallbackFonts=textFontFallbacks(fontName)??(eastAsianFont?textFontFallbacks(eastAsianFont):undefined);
  return registeredGlyph(code,fontName,fontStyle,state,fallbackFonts);
 };
 const layoutCallbacks={
  // Older automatic Unicode imports used one CHAR for multiple integrals.
  // A verified template still contains the count even after 7.8 emits
  // FFFD. Reconstruct strokes only in the display tree.
  compoundIntegral:(glyph,lost)=>{
   const state=states.get(glyph.start);
   return state&&!glyph.explicitSelection&&state.style===0&&
    (lost||state.font.toLowerCase()==='symbol'||usesBundledMathOutline(glyph.code,state.font,state.encoding));
  },
  nativeSpace:n=>`\\elpointspace{${n.code-0xef00}}{${layoutSizes.get(n.start)??1}}`,
  inlineFraction:(n,a,b)=>`\\elinlinefrac{${layoutSizes.get(n.start)??1}}{${a}}{${b}}`,
  prime:(base,mark,latex,count)=>{
   const {font,style}=prefs.styles[5],state=states.get(base.start);
   return `\\elprime{${latex}}{${registeredGlyph(0x2032,font,style,{...state,color:layoutColors.get(mark.start)??state.color}).repeat(count)}}`;
  },
  embellishment:(n,latex)=>[14,15,19,20,25,26,27,28,30,31,32,36,37].includes(n.embellishment)?`\\elmeta{200}{${n.embellishment}}{${latex}}`:latex,
  template:(n,latex)=>{
   if(n.selector>=1&&n.selector<=3)hasPartFence=true;
   if(n.selector<=7||n.selector===9){
    const body=n.children.find(c=>c.type===1||c.type===4),alignment=body?.type===4?body.valign:body?.children?.find(c=>c.type===5)?.valign??1;
    if(n.templateOptions===1||alignment!==1)return `\\elmeta{102}{1}{${latex}}`;
   }
   if(n.selector===10)return `\\elroot{${layoutSizes.get(n.start)??1}}{${latex}}`;if([12,13].includes(n.selector)){for(let i=0;i<1+n.variation;i++)latex=latex.replace(/^\\(?:overline|underline)\{([\s\S]*)\}$/,'$1');return `\\elbar{${n.selector===12?1:0}}{${1+n.variation}}{${latex}}`;}if(n.selector>=31&&n.selector<=34)return `\\elmeta{${n.selector}}{${n.variation}}{${latex}}`;
   if(n.selector===15&&latex.startsWith('\\elStretchIntegral')){
    const decor=n.children.filter(c=>c.type===2),glyphs=decor.filter(c=>c.code===0x222b);
    const ratio=layoutSizes.get(n.start)??1,operatorRatio=layoutSizes.get(decor.at(-1)?.start)??ratio;
    const prefix=latex.replace(/^(\\elStretchIntegral\{\d+\})/,`$1{${ratio}}{${operatorRatio}}`);
    if(n.variation&256)return prefix;
    if(glyphs.length)return prefix+glyphs.map(g=>`{${glyphToken(g,'')}}`).join('');
    const state=states.get(decor[0].start),symbol=prefs.styles[5];
    const stroke=encodedGlyph({code:0x222b},{...state,font:symbol.font},installed);
    const token=stroke?registeredGlyph(0x222b,stroke.font,symbol.style,state,['STIX Two Math'],{position:stroke.position})
     :registeredGlyph(0x222b,'STIX Two Math',0,state,undefined,{stixIntegral:true});
    return prefix+`{${token}}`.repeat(n.variation&3);
   }
   if(n.selector===14&&latex.startsWith('\\elDoubleArrow'))return latex.replace(/^(\\elDoubleArrow\{\d+\})/,`$1{${layoutSizes.get(n.start)??1}}`);if(n.selector===8)return `\\elwhite{${n.variation}}{${latex.replace(/^\\left(?:⟦|\.)/,'').replace(/\\right(?:⟧|\.)$/,'')}}`;if(n.selector!==11)return latex;
   if(n.variation&2){const gap=prefs?.spaces[14];if(gap&&!gap.unsupported)latex=latex.replaceAll('\\!',`\\kern{${nativeDimension32(gap,Math.trunc(full*32))/(32*full)}em}`);return latex;}
   return `\\elmeta{11}{${n.variation|(subordinateFractions.has(n.start)?4:0)}}{${latex}}{${layoutSizes.get(n.start)??1}}`;},
  matrix:(n,latex)=>`\\elmeta{100}{${(n.hjust&128?1:0)|(n.vjust&128?2:0)|(n.valign<<4)}}{${latex}}`,
  pile:(n,latex)=>`\\elmeta{101}{${n.halign|(n.valign<<4)}}{${latex}}`,
  line:(n,latex,ctx)=>{const parts=latex.split('\\elTab{}');if(parts.length===1)return latex;const tabs=ctx.currentRuler?.tabs??[];return `\\elruler{${tabs.map(t=>t.position??t.offset).join(',')}}{${tabs.map(t=>t.type).join(',')}}{${parts.length}}${parts.map(p=>`{${p}}`).join('')}`;}
 };
 // COLOR state belongs to the complete native box as well as its CHARs.
 // Keeping it only on glyph tokens made radicals, fraction rules, fences,
 // accents and drawn integrals turn black in SVG/PDF despite red native data.
 for(const key of ['template','matrix','pile','embellishment']){
  const callback=layoutCallbacks[key];
  layoutCallbacks[key]=(n,...args)=>{
   const latex=callback(n,...args),color=layoutColors.get(n.start);
   // Postfix sub/superscript records attach to the preceding atom. Wrapping
   // just _{...}/^{...} would detach them; their glyphs carry their own color.
   return color&&!(key==='template'&&[27,28,29].includes(n.selector))?'\\textcolor{'+color+'}{'+latex+'}':latex;
  };
 }
 const latex=nativeRenderLatex(parsed,glyphToken,{...layoutCallbacks,allowUnknownExtensions});
 const usedFaceCount=faces.length;
 // Inspect only actual CHARs, before adding the implicit '=' axis probe.
 // The helper prefers Windows Symbol after checking its F061/F0F2 cmap.
 const symbolIndex=installed&&!installed.has('symbol')?faces.findIndex(face=>
  face.font.toLowerCase()==='symbol'&&face.style===0&&!face.fontPositions&&face.characters.some(c=>mathSigns.has(c))):-1;
 const signs=faces[symbolIndex]?.characters.filter(c=>mathSigns.has(c))??[];
 // Rule and relation signs share the equals axis with fractions and
 // cases. A product on its own must not reposition surrounding fences.
 if(!signs.includes(61)&&signs.some(c=>'+−±<>≤≥≠≈≡≅'.includes(String.fromCodePoint(c))))signs.push(61);
 // Function Full space advance drives the recovered token-gap arithmetic.
 // Request that face even when the formula contains only Variable glyphs.
 // Match by exact faceKey so fallback-tagged East Asian slots never hijack it.
 function probeFace(definition,characters){
  if(!definition?.font)return -1;
  const {font,style}=definition,probe={font,style,fallbackFonts:textFontFallbacks(font)},key=faceKey(probe);
  let index=faces.findIndex(face=>faceKey(face)===key);
  if(index<0){index=faces.length;faces.push({...probe,characters:[]});}
  for(const code of characters)if(!faces[index].characters.includes(code))faces[index].characters.push(code);
  return index;
 }
 const functionFaceIndex=probeFace(prefs?.styles[1],[32,61,120,73]);
 // 677140 takes the mathematical axis from Symbol Full independently of the
 // Function Full ascent/x-height. Keep those two font probes separate.
 const symbolFaceIndex=probeFace(prefs?.styles[5],[61]);
 let timesIndex=-1,stixIndex=-1;
 if(symbolIndex>=0){
  const codes=faces[symbolIndex].characters;
  if(!codes.includes(61))codes.push(61);
  const timesCodes=[],stixCodes=[];
  for(const code of signs){
   const spec=mathSigns.get(code);
   (spec.stix?stixCodes:timesCodes).push(code);
  }
  if(timesCodes.length&&installed.has('times new roman'))
   timesIndex=probeFace({font:'Times New Roman',style:0},timesCodes);
  if(stixCodes.length)stixIndex=probeFace({font:'STIX Two Math',style:0},stixCodes);
 }
 const font=formulaFont(),nativeFaces=await metrics(faces,font,check);
 if(hasPartFence)await installFenceParts(font,nativeFaces[symbolFaceIndex],check);
 check();
 // Swap only in this layout's glyph map, never the shared CoreText cache,
 // MTEF font declarations or the document's explicitly chosen Times face.
 if(symbolIndex>=0)alignAppleSymbol(nativeFaces[symbolIndex],signs,nativeFaces[timesIndex],nativeFaces[stixIndex]);
 // Monotype already has the thin outline and its native advance. Share
 // optical spacing with the aligned Apple signs without substituting ink.
 for(const face of nativeFaces){
  if(face.style!==0||face.font.toLowerCase()!=='symbol')continue;
  for(const code of face.characters){
   const glyph=face.glyphs[code];
   if(glyph?.postscript==='SymbolMT'&&mathSigns.has(code))
    face.glyphs[code]={...glyph,thinSymbolOperator:true};
  }
 }
 // The Apple sum and upright STIX integral have different baseline
 // origins. Fit only the display outlines to the Windows Symbol cell,
 // retaining their logical advance for stacked limits. These are
 // unhinted SymbolMT bounds in thousandths of the enlarged glyph em.
 for(const face of nativeFaces){
  if(!face.display)continue;
  for(const code of face.characters){
   const glyph=face.glyphs[code];
   const sum=code===0x2211&&glyph.postscript==='Symbol';
   if(!sum&&!(code===0x222b&&face.stixIntegral))continue;
   const target=sum?{width:672.36,height:840.33,center:320,advance:712.89}
                   :{width:273.44,height:1017.09,center:401,advance:273.93};
   const fitted=alignedOperator(glyph,{...glyph,advance:target.advance},target);
   face.glyphs[code]={...fitted,advance:glyph.advance,thinSymbolOperator:false,nativeDisplayGeometry:true};
  }
 }
 const extra=prefs?.styles[10];
 const probes={hasMatrix,overlays:extra?.font?.toLowerCase()==='mt extra'&&!extra.style?originals?.integralOverlays:undefined,functionFace:functionFaceIndex>=0?nativeFaces[functionFaceIndex]:undefined,symbolFace:symbolFaceIndex>=0?nativeFaces[symbolFaceIndex]:undefined};
 for(let i=0;i<nativeFaces.length;i++){
  const name='el'+i; font.createVariant(name,'normal');font.variant[name].cacheID=name;
  const chars={};for(const [code,g]of Object.entries(nativeFaces[i].glyphs))chars[code]=[g.height/1000,g.depth/1000,g.advance/1000,{p:g.mathJaxPath??g.path.replace(/^M/,''),ic:Math.max(0,g.right-g.advance)/1000}];font.defineChars(name,chars);
 }
 const {svg,outlines,axis,lineMinAscent}=withNativeLayout(prefs,full,nativeFaces,probes,layout=>{
  for(const [name,value] of Object.entries(layout.fontParameters??{}))if(value!==undefined)font.params[name]=value;
  return {...nativeSvg(latex,font,layout,!!prefs),axis:layout.fontParameters?.axis_height,lineMinAscent:layout.lineMinAscent??0};
 });
 const ink=vectorInkBounds(outlines);
 const warnings=[];function missingGlyphs(nodes){for(const n of nodes){if(n.type===2&&n.code===0xf700&&!isEuclidZeroWidth(n,states.get(n.start))&&!warnings.length)warnings.push('原公式含未映射字符，方框为占位显示；原始字符数据已保留。');if(n.children)missingGlyphs(n.children);}}missingGlyphs(parsed.records);
 const missingOutlineCodes=[];
 for(const face of nativeFaces.slice(0,usedFaceCount)){
  for(const [codeText,g]of Object.entries(face.glyphs)){
   if(g?.missingOutline){const tag='U+'+Number(codeText).toString(16).toUpperCase().padStart(4,'0');if(!missingOutlineCodes.includes(tag))missingOutlineCodes.push(tag);}
  }
 }
 if(missingOutlineCodes.length)warnings.push(`原公式含缺少单色矢量轮廓的字符（${missingOutlineCodes.join('、')}），预览以占位框显示；原始字符数据已保留。`);
 const textGlyphs=new Map();
 for(let i=0;i<nativeFaces.length;i++){
  const name='el'+i;
  for(const [codeText,g]of Object.entries(nativeFaces[i].glyphs)){
   const code=Number(codeText);
   if(g?.trueType&&!g.missingOutline&&typeof g.postscript==='string'&&Number.isInteger(g.glyphId)&&g.glyphId>0&&g.path){
    textGlyphs.set(`${name}-${code.toString(16).toUpperCase()}`,{postscript:g.postscript,glyphId:g.glyphId,code,syntheticItalic:!!g.syntheticItalic});
   }
  }
 }
 const usedFaces=nativeFaces.slice(0,usedFaceCount).map(({font,style,postscript,syntheticItalic,syntheticBold})=>({font,style,postscript,syntheticItalic,syntheticBold}));
 // 67b490 starts the line at an ink edge and keeps advance separate.
 // A plain Symbol run can end at ink on both sides. Exclude control
 // spaces, fixed bars with a reserved slot and all structural boxes.
 const lines=parsed.records.filter(n=>n.type===1);
 const line=lines.length===1?lines[0].children:undefined;
 const chars=line?.filter(n=>n.type===2);
 const plain=chars?.length>1&&line.every(n=>n.type!==2?n.type>6:
  n.typeface!==24&&!n.children&&!/\s/.test(String.fromCharCode(n.code)));
 const symbolEdge=n=>[4,5,6].includes(n.typeface)&&n.code!==0x7c&&n.code!==0x2223;
 const inkWidth=plain&&symbolEdge(chars[0])&&symbolEdge(chars.at(-1));
 // The opening variable's positive bearing belongs to the margin,
 // including when a subsequent template makes this a compound line.
 const first=line?.find(n=>n.type<=6);
 const italicStart=first?.type===2&&first.typeface===3&&nativeFaces[0]?.style===2&&
  nativeFaces[0].font==='Times New Roman'&&line.some(n=>n.type===3&&n.selector<=9);
 // A lone letter retains the same viewport as its explicit style.
 // A compound Greek line, like a plain run, starts at visible ink.
 const greekStart=first?.type===2&&first.typeface===4&&nativeFaces[0]?.syntheticItalic&&nativeFaces[0].font==='Symbol'&&
  (plain||line.some(n=>n.type===3));
 const inkStart=inkWidth||italicStart||greekStart||plain&&chars[0].typeface===6&&[0x2212,43,0xb1,0x2213].includes(chars[0].code);
 // A leading summation keeps the operator cell for the following
 // operand, but the picture starts at the leftmost stroke of the stack.
 const displayStart=first?.type===3&&first.selector===16;
 return {displayStart,inkStart,inkWidth,svg,outlines,ink,full,axis,lineMinAscent,textGlyphs,warnings,faces:usedFaces,fullSize:prefs?full:null,sizeSource:prefs?'equation-preferences':'explicit-native-glyph-state'};
}

function boxNative({displayStart,inkStart,inkWidth,svg,outlines,ink,full,axis,lineMinAscent,warnings,faces,fullSize,sizeSource},compactInline){
 const [x,y,w,h]=outlines.viewBox;
 // MathType 7.8 picture box contract (mathtype.ex_ 0x679aa0 -> 0x69a2a0 ->
 // 0x698380 PicturePadding default 2pt -> USER32!InflateRect(rc, +2pt, +2pt);
 // LineBoxClass 0x67b430 initializes line top to baseline - M0).
 // Union layout box with actual transformed vector ink first (which already
 // captures any leading negative left bearing or trailing overhang without
 // adding phantom left padding for mid-equation italic letters), enforce the
 // top-line M0 ascent floor, round ascent/descent/width UP to whole points,
 // then inflate all four sides by 2pt so Word line spacing and baseline depth
 // match Windows MathType WMF boxes.
 const unitsPerPt=1000/full;
 let ascent,descent,width,height,depth,boxMinX,boxMinY;
 if(compactInline){
  const padV=0.5,padH=1.0;
  const [minX,minY,maxX,maxY]=ink??[x,y,x+w,y+h];
  const q=v=>Math.ceil(Math.max(0,v)*4-1e-6)/4;
  ascent=Math.max(0.5,q(-minY*full/1000)+padV);
  descent=q(maxY*full/1000)+padV;
  width=Math.max(2,q((maxX-minX)*full/1000)+2*padH);
  height=Math.max(2,ascent+descent);
  depth=descent;
  boxMinX=minX-padH*unitsPerPt;
  boxMinY=-ascent*unitsPerPt;
 }else{
  const picturePadding=2;
  const minX=inkStart&&ink?ink[0]:Math.min(x,ink?.[0]??x);
  const maxX=inkWidth&&ink?ink[2]:Math.max(x+w,ink?.[2]??x+w);
  // Assembly caps deliberately overlap the logical span at either end.
  // Keep that small overshoot inside PicturePadding instead of adding a
  // whole point to a line whose layout height is already integral.
  const bleed=svg.includes('data-equation-fence')?2*1000/384+.1:0;
  const minY=ink&&ink[1]<y-bleed?ink[1]:y,maxY=ink&&ink[3]>y+h+bleed?ink[3]:y+h;
  // Account for independent 0.1/1000 em rounding of the viewBox and
  // glyph translation so an exact 4 pt descent stays at 4 pt.
  const ceilPt=v=>Math.ceil(Math.max(0,v)-2*full/10000-1e-6);
  const lineMinAscentPt=lineMinAscent*full;
  const rawWidthPt=Math.max(0,(maxX-minX)*full/1000);
  const rawAscentPt=Math.max(lineMinAscentPt,-minY*full/1000);
  const rawDescentPt=Math.max(0,maxY*full/1000);
  const totalBodyHeight=ceilPt(rawAscentPt+rawDescentPt);
  // When the nearest whole-point baseline also fits the rounded height,
  // use it for centred lines instead of always rounding depth upwards.
  const centered=axis!==undefined&&Math.abs((rawAscentPt-rawDescentPt)/2-axis*full)<1/32;
  const bodyDescent=centered&&Math.round(rawAscentPt)+Math.round(rawDescentPt)===totalBodyHeight
   ?Math.round(rawDescentPt):Math.min(totalBodyHeight,ceilPt(rawDescentPt));
  ascent=totalBodyHeight-bodyDescent+picturePadding;
  descent=bodyDescent+picturePadding;
  width=Math.max(2,ceilPt(fullSize?Math.trunc(rawWidthPt*32)/32:rawWidthPt))+2*picturePadding;
  height=ascent+descent;
  depth=descent;
  boxMinX=(displayStart&&ink?ink[0]:minX)-picturePadding*unitsPerPt;
  boxMinY=-ascent*unitsPerPt;
 }
 // Rewrite only the opening tag. The original path data can stay shared
 // by both boxes, and raster consumers can use the exact numeric viewport.
 const viewBox=[boxMinX,boxMinY,width*unitsPerPt,height*unitsPerPt];
 const end=svg.indexOf('>')+1;
 svg=svg.slice(0,end)
  .replace(/viewBox="[^"]+"/,`viewBox="${viewBox.join(' ')}"`)
  .replace(/width="[^"]+"/,`width="${width}pt"`)
  .replace(/height="[^"]+"/,`height="${height}pt"`)+svg.slice(end);
 if(width*height*16>32_000_000)throw Error('公式预览超过像素限制，请减小字号或拆分公式');
 return {svg,viewBox,width,height,depth,warnings,faces,fullSize,sizeSource};
}

function viewport(svg){
 return /viewBox="([^"]+)"/.exec(svg)[1].split(/\s+/).map(Number);
}

async function rasterizeOutlines(outlines,preview,options){
 const signal=options.signal??currentRenderSignal();
 signal?.throwIfAborted();
 const {width,height}=preview;
 const scale=rasterScale(width,height,options);
 // Only retain one resolved pixel scale per box. Validate all caller
 // bounds first, even for a hit. Unrelated SVG imports have no scene.
 const token=outlines&&options.cacheRaster?(preview.paintKey??={}):null;
 const cached=token&&paintCache.get(token);
 if(cached?.scale===scale)return copyPixels(cached.png);
 const {pendingRasters}=activeLane();
 let scales=pendingRasters.get(preview);
 if(!scales)pendingRasters.set(preview,scales=new Map());
 const shared=scales.has(scale);
 const png=await sharedWork(scales,scale,signal,check=>renderPng(outlines,preview,scale,check));
 signal?.throwIfAborted();
 if(!shared){
  if(token&&png.length<=256*1024)paintCache.set(token,{scale,png:copyPixels(png)},png.length+128);
  return png;
 }
 return copyPixels(png);
}

function copyPixels(png){
 const copy=Buffer.allocUnsafeSlow(png.length);
 png.copy(copy);
 return copy;
}

async function renderPng(outlines,{svg,width,height,viewBox},scale,check){
 check();
 const request=outlines?vectorRequestForViewport(outlines,width,height,{viewBox}):vectorPdfRequest(svg,width,height);
 const response=await helperRequest({...request,format:'png',scale},check);
 check();
 return decodedPng(response,width,height,scale);
}

/** CoreGraphics PNG from the same vector vocabulary used by Word PDF.
 * maxWidth/maxHeight are pixel bounds; point geometry is kept unchanged. */
export async function rasterizeNativeSvg(svg,width,height,options={}){
 return rasterizeOutlines(null,{svg,width,height},options);
}

function rasterScale(width,height,{maxWidth,maxHeight,scale=8,maxScale=8}){
 if(!Number.isFinite(scale)||scale<=0||scale>maxScale)throw Error('Invalid raster scale');
 for(const value of [maxWidth,maxHeight])if(value!==undefined&&(!Number.isFinite(value)||value<1||value>32000000))throw Error('Invalid raster pixel bound');
 scale=Math.min(scale,maxWidth===undefined?scale:maxWidth/width,maxHeight===undefined?scale:maxHeight/height);
 // Keep the decoded bitmap bounded even for a large valid equation.
 if(Math.ceil(width*scale)*Math.ceil(height*scale)>32000000)scale=Math.min(scale,Math.sqrt(31000000/(width*height)));
 return scale;
}

function decodedPng(response,width,height,scale){
 // Buffer.from(base64) may pin a whole 64 KiB slab for a small thumbnail.
 // Decode directly into an exactly-sized backing store so retained byte
 // budgets reflect the actual PNG, with no second allocation or copy.
 const encoded=response.png??'';
 const png=Buffer.allocUnsafeSlow(Buffer.byteLength(encoded,'base64'));
 const dimensions=png.write(encoded,'base64')===png.length&&pngPreviewDimensions(png);
 if(dimensions?.width!==Math.ceil(width*scale)||dimensions.height!==Math.ceil(height*scale)){
  throw Object.assign(Error('Invalid raster preview dimensions'),{code:'native-preview'});
 }
 return png;
}

// Keep ordinary fallback images in their original encoding. A large source
// gets a bounded display derivative without changing the document's media.
export async function storedPreviewDataUrl(bytes,type){
 if(!isStoredPreviewCandidate(bytes,type))return null;
 try{
  const compactStoredPreview=bytes.length>1_000_000;
  const {displayable,png}=await helperRequest({storedPreview:bytes.toString('base64'),compactStoredPreview});
  if(displayable!==true)return null;
  if(typeof png==='string')return 'data:image/png;base64,'+png;
  return compactStoredPreview?null:previewDataUrl(bytes,type);
 }catch{return null;}
}

export function alignWordPreviewBaseline(rendered,wordLayout){
 const retained=wordLayout?.retainedPosition;
 if(wordLayout?.pendingOwnerCapture||typeof retained!=='number'||!Number.isFinite(retained)||retained>=0)return rendered;
 const delta=-retained-rendered.depth;
 if(!(delta>.05))return rendered;
 const desiredPad=Math.min(delta,Math.max(6,rendered.height*.5));
 const baseBox=wordPreviewBox(rendered,wordLayout);
 const paddedBox=wordPreviewBox({...rendered,height:rendered.height+desiredPad,depth:rendered.depth+desiredPad},wordLayout);
 if(paddedBox.width<baseBox.width-.001)return rendered;
 const viewMatch=/viewBox="([^"]+)"/.exec(rendered.svg);
 if(!viewMatch)return rendered;
 const [vx,vy,vw,vh]=viewMatch[1].split(/\s+/).map(Number);
 if(![vx,vy,vw,vh].every(Number.isFinite)||!(vh>0)||!(rendered.height>0))return rendered;
 const extraUnits=desiredPad*(vh/rendered.height),nextHeight=rendered.height+desiredPad;
 const svg=rendered.svg
  .replace(/viewBox="[^"]+"/,`viewBox="${vx} ${vy} ${vw} ${vh+extraUnits}"`)
  .replace(/height="[^"]+"/,`height="${nextHeight}pt"`);
 return {...rendered,svg,height:nextHeight,depth:rendered.depth+desiredPad};
}

export async function nativePdf(ole,{forWord=false,wordLayout,thumbnail,compactInline=false,signal=currentRenderSignal()}={}){
 signal?.throwIfAborted();
 const generation=syncFontGeneration();
 const {preview:rawRendered,outlines,textGlyphs}=await renderNativeInternal(ole,{compactInline,signal});
 signal?.throwIfAborted();
 // Apply the imported picture's display scale to the new dimensions, not
 // its old absolute width. Keep the same vector viewport, so both the PDF
 // content and its MediaBox scale before baseline and page fitting.
 const scale=forWord&&!compactInline&&!wordLayout?.pendingOwnerCapture&&wordLayout?.wmfScale;
 const display=scale?{...rawRendered,width:rawRendered.width*scale.x,
  height:rawRendered.height*scale.y,depth:rawRendered.depth*scale.y}:rawRendered;
 const rendered=forWord?alignWordPreviewBaseline(display,wordLayout):display;
 const {width,height}=forWord?wordPreviewBox(rendered,wordLayout):rendered;
 // Only reuse unadjusted exports. Word placement and optional thumbnails
 // always go through the viewport and thumbnail validation below.
 const token=!forWord&&!thumbnail?(rawRendered.pdfKey??={}):null;
 const cached=token&&paintCache.get(token);
 if(cached){checkGeneration(generation);return {...cached};}
 const request=vectorRequestForViewport(outlines,width,height,{viewBox:rendered===display?rawRendered.viewBox:viewport(rendered.svg),textGlyphs});
 // PDF baseline padding can change its viewport. The thumbnail keeps the
 // original viewport and dimensions while sharing the same decoded outlines.
 let raster;
 if(thumbnail){
  try {
   const {width,height,viewBox}=rawRendered;
   const scale=rasterScale(width,height,thumbnail);
   if(Math.ceil(width*scale)*Math.ceil(height*scale)<=512*512){
    raster={width,height,scale,viewBox};
   }
  }catch{} // Invalid optional thumbnail settings still allow a valid PDF.
 }
 const response=raster
  ?await helperRequest({...request,thumbnail:raster}).catch(()=>{signal?.throwIfAborted();return helperRequest(request);})
  :await helperRequest(request);
 signal?.throwIfAborted();
 let png;
 if(thumbnail){
  try {
   // Older helpers ignore the extra field and return only the PDF.
   png=response.png&&raster?decodedPng(response,raster.width,raster.height,raster.scale)
    :await rasterizeOutlines(outlines,rawRendered,{...thumbnail,signal});
  }catch{} // A failed optional thumbnail never discards a valid PDF.
 }
 signal?.throwIfAborted();
 checkGeneration(generation);
 const result={pdf:response.pdf,width:Math.max(1,Math.round(width*2540/72)),height:Math.max(1,Math.round(height*2540/72)),...png?{png}:{}};
 if(token&&typeof result.pdf==='string'&&result.pdf.length<=256*1024)paintCache.set(token,{...result},2*result.pdf.length+128);
 return result;
}

export const GRAPHIC_FORMATS=Object.freeze(['pdf','svg','eps','png','tiff','jpeg']);

export function normalizeGraphicFormat(value){
 if(typeof value!=='string')return null;
 const lower=value.trim().toLowerCase();
 if(lower==='jpg')return 'jpeg';
 if(lower==='tif')return 'tiff';
 return GRAPHIC_FORMATS.includes(lower)?lower:null;
}

export function normalizeGraphicBackground(value,format){
 if(value===undefined||value===null||value==='')return format==='jpeg'?'white':'transparent';
 if(typeof value!=='string')throw Error('Invalid graphic background');
 const trimmed=value.trim();
 const lower=trimmed.toLowerCase();
 if(lower==='transparent')return format==='jpeg'?'white':'transparent';
 if(lower==='white')return 'white';
 if(/^#[0-9a-fA-F]{6}$/.test(trimmed))return trimmed;
 throw Error('Invalid graphic background');
}

export function applySvgBackground(svg,background){
 if(!background||background==='transparent')return svg;
 const fill=background==='white'?'#ffffff':background;
 const [vx,vy,vw,vh]=viewport(svg);
 return svg.replace(/<svg\b[^>]*>/,match=>`${match}<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${fill}"/>`);
}

function assertRasterMagic(format,bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<8)throw Object.assign(Error('Invalid raster export bytes'),{code:'native-preview'});
 if(format==='png'&&bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Object.assign(Error('Invalid PNG export header'),{code:'native-preview'});
 if(format==='tiff'){
  const sig=bytes.subarray(0,4).toString('hex');
  if(sig!=='49492a00'&&sig!=='4d4d002a')throw Object.assign(Error('Invalid TIFF export header'),{code:'native-preview'});
 }
 if(format==='jpeg'&&(bytes[0]!==0xff||bytes[1]!==0xd8||bytes[2]!==0xff))throw Object.assign(Error('Invalid JPEG export header'),{code:'native-preview'});
}

/** Export a formula in any of the 6 supported formats (PDF, SVG, EPS, PNG, TIFF, JPEG). */
export function exportNativeGraphic(ole,options){
 return withBatchRender(async()=>{
  const generation=syncFontGeneration();
  const result=await exportGraphic(ole,options);
  currentRenderSignal()?.throwIfAborted();
  checkGeneration(generation);
  return result;
 });
}
async function exportGraphic(ole,{format='svg',dpi=600,background,quality=0.95,compactInline=false}={}){
 const normalizedFormat=normalizeGraphicFormat(format);
 if(!normalizedFormat)throw Error('未知图像格式');
 const effectiveBackground=normalizeGraphicBackground(background,normalizedFormat);
 const isRaster=normalizedFormat==='png'||normalizedFormat==='tiff'||normalizedFormat==='jpeg';
 if(isRaster&&(!Number.isInteger(dpi)||dpi<1||dpi>1200))throw Error('Invalid raster DPI');
 if(normalizedFormat==='jpeg'&&(!Number.isFinite(quality)||quality<0.1||quality>1))throw Error('Invalid JPEG quality');
 const {preview,outlines,textGlyphs}=await renderNativeInternal(ole,{compactInline});
 const {width,height,depth}=preview,warnings=[...preview.warnings];
 const {viewBox}=preview;
 if(normalizedFormat==='svg'){
  const svg=applySvgBackground(preview.svg,effectiveBackground);
  return {format:'svg',bytes:Buffer.from(svg,'utf8'),svg,width,height,depth,warnings,background:effectiveBackground};
 }
 if(normalizedFormat==='eps'){
  const request=vectorRequestForViewport(outlines,width,height,{viewBox});
  const eps=renderVectorEps(request,{background:effectiveBackground});
  return {format:'eps',bytes:Buffer.from(eps,'ascii'),eps,width,height,depth,warnings,background:effectiveBackground};
 }
 if(normalizedFormat==='pdf'){
  const request=vectorRequestForViewport(outlines,width,height,{viewBox,textGlyphs});
  const response=await helperRequest({...request,...(effectiveBackground!=='transparent'?{background:effectiveBackground}:{})});
  const bytes=Buffer.from(response.pdf??'','base64');
  if(bytes.subarray(0,5).toString('ascii')!=='%PDF-')throw Object.assign(Error('Invalid PDF export header'),{code:'native-preview'});
  return {format:'pdf',bytes,width,height,depth,warnings,background:effectiveBackground};
 }
 const scale=rasterScale(width,height,{scale:dpi/72,maxScale:17});
 const pixelWidth=Math.ceil(width*scale),pixelHeight=Math.ceil(height*scale);
 const actualDpi=Math.round(scale*72);
 const request=vectorRequestForViewport(outlines,width,height,{viewBox});
 const response=await helperRequest({
  ...request,
  format:normalizedFormat,
  scale,
  dpi:actualDpi,
  background:effectiveBackground,
  ...(normalizedFormat==='jpeg'?{quality}:{}),
 });
 const bytes=normalizedFormat==='png'
  ?decodedPng(response,width,height,scale)
  :Buffer.from(response[normalizedFormat]??'','base64');
 assertRasterMagic(normalizedFormat,bytes);
 return {
  format:normalizedFormat,bytes,width,height,depth,warnings,
  pixelWidth,pixelHeight,dpi:actualDpi,background:effectiveBackground,
  ...(normalizedFormat==='jpeg'?{quality}:{}),
 };
}
