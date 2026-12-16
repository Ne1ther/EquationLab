import {access} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {mathjax} from 'mathjax-full/js/mathjax.js';
import {TeX} from 'mathjax-full/js/input/tex.js';
import {SVG} from 'mathjax-full/js/output/svg.js';
import {TeXFont} from 'mathjax-full/js/output/svg/fonts/tex.js';
import {liteAdaptor} from 'mathjax-full/js/adaptors/liteAdaptor.js';
import {RegisterHTMLHandler} from 'mathjax-full/js/handlers/html.js';
import {AllPackages} from 'mathjax-full/js/input/tex/AllPackages.js';
import {CommandMap} from 'mathjax-full/js/input/tex/SymbolMap.js';
import {Configuration} from 'mathjax-full/js/input/tex/Configuration.js';
import {inspectOle,oleRenderLatex,makeOle,nativeRgbColor,usesBundledMathOutline} from './native.mjs';
import {readTypography} from './typography-native.mjs';
import {outlineCommands,parseVectorSvg,vectorPdfRequest,vectorRequestForViewport,vectorInkBounds} from './vector-pdf.mjs';
import {nativeDimension32} from './native-dimensions.mjs';
import {createNativeLayout} from './native-layout.mjs';
import {legacyGlyph,legacyOutline} from './legacy-glyphs.mjs';
import {wordPreviewBox} from './word-preview.mjs';
import {eastAsianTextFont,textFontFallbacks} from './native-text-fonts.mjs';
import {isStoredPreviewCandidate,pngPreviewDimensions,previewDataUrl} from './preview-images.mjs';

const adaptor=liteAdaptor();RegisterHTMLHandler(adaptor);
const {mtExtraOperators={}}=JSON.parse(readFileSync(new URL('./native-template-pieces.json',import.meta.url)));
const stixFences=JSON.parse(readFileSync(new URL('./stix-fences.json',import.meta.url)));
const stixIntegrals=JSON.parse(readFileSync(new URL('./stix-integrals.json',import.meta.url)));
const symbolAngleOutlines=Object.freeze({0x2329:0x3008,0x232a:0x3009,0x27e8:0x3008,0x27e9:0x3009});
new CommandMap('equation-native-glyphs',{elglyph:'Glyph',elprime:'Prime',elroot:'Root',elmeta:'Metadata',elruler:'Ruler',elrows:'PileRows',elwhite:'WhiteFence',elbar:'Bar',elDoubleArrow:'DoubleArrow',elStretchIntegral:'StretchIntegral',elJstat:'Jstat',overrightharpoon:'Harpoon',underrightharpoon:'Harpoon'},{Glyph(parser,name){
 const variant=parser.GetArgument(name),size=Number(parser.GetArgument(name)),code=Number.parseInt(parser.GetArgument(name),16),color=parser.GetArgument(name);
 if(!/^el\d+$/.test(variant)||!Number.isFinite(size)||size<=0||size>100||!Number.isInteger(code)||code<1||code>0x10ffff||code>=0xd800&&code<=0xdfff||!/^#[0-9a-f]{6}$/i.test(color))throw Error('Invalid native glyph');
 const ch=String.fromCodePoint(code),kind=/[A-Za-z\u0370-\u03ff]/.test(ch)||code>65535?'mi':/[0-9]/.test(ch)?'mn':'mo';
 // Native SIZE and outlines are authoritative. Letting MathJax infer largeop
 // replaces a custom CoreText variant with its -smallop/-largeop font, which
 // can silently emit an unembedded browser <text> for contour integrals.
 const token=parser.create('token',kind,{mathvariant:variant,stretchy:false,largeop:false,mathcolor:color},ch);token.setProperty('equationNativeSize',size);parser.Push(token);
},Prime(parser,name){
 const base=parser.create('node','TeXAtom',[parser.ParseArg(name)]),marks=parser.create('node','TeXAtom',[parser.ParseArg(name)]);
 const node=parser.create('node','mrow',[base,marks]);
 node.setProperty('elNativePrime',true);parser.Push(node);
},Root(parser,name){
 const ratio=Number(parser.GetArgument(name)),node=parser.ParseArg(name);if(!Number.isFinite(ratio)||ratio<=0||ratio>100)throw Error('Invalid native root size');
 let root;node.walkTree(n=>{if(!root&&['msqrt','mroot'].includes(n.kind))root=n;});if(!root)throw Error('Missing native root');root.setProperty('elNativeBoxRatio',ratio);parser.Push(node);
},Metadata(parser,name){
 const kind=Number(parser.GetArgument(name)),flags=Number(parser.GetArgument(name)),node=parser.ParseArg(name);
 if(!Number.isInteger(kind)||!Number.isInteger(flags)||flags<0||flags>65535)throw Error('Invalid native layout metadata');
 if(kind===102){
  // ParBoxClass 67aca0 fits the body when 67b240 finds a noncentral
  // matrix/pile baseline. Apply this only to this fence pair; nested
  // fences retain their own native decision.
  let row;node.walkTree(n=>{if(!row&&['mrow','inferredMrow'].includes(n.kind)&&n.childNodes.some(c=>c.kind==='mo'&&c.attributes.get('fence')))row=n;});
  if(row)for(const child of row.childNodes)if(child.kind==='mo'&&child.attributes.get('fence'))child.setProperty('elFenceFitBody',true);
 }
 const targetKind=kind===100||kind===101?'mtable':kind===11?'mfrac':null;let target;
 node.walkTree(n=>{if(!target&&(n.kind===targetKind||(kind>=24&&kind<=34||kind===200)&&['mover','munder'].includes(n.kind)))target=n;});
 if(target){if(kind===100){target.attributes.set('equalcolumns',!!(flags&1));target.attributes.set('equalrows',!!(flags&2));const v=flags>>4,rows=target.childNodes.length;target.attributes.set('align',v===0?'baseline 1':v===2?'baseline -1':v===1?(rows%2&&rows<=3?'baseline '+Math.ceil(rows/2):'axis'):'top');}if(kind===101){target.setProperty('elPile',true);const h=flags&15,v=flags>>4;if([1,2,3].includes(h))target.attributes.set('columnalign',{1:'left',2:'center',3:'right'}[h]);target.attributes.set('align',v===0?'baseline 1':v===2?'baseline -1':v===1?(target.childNodes.length%2?'baseline '+Math.ceil(target.childNodes.length/2):'axis'):'top');}if(kind===11)target.setProperty('elSmallFraction',!!(flags&1));if(kind>=31&&kind<=34)target.setProperty('elNativeWideMark',true);if(kind===200)target.attributes.set(target.kind==='munder'?'accentunder':'accent',true);}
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
Configuration.create('equation-native-fonts',{handler:{macro:['equation-native-glyphs']}});

// Bounded glyph cache survives formula ordering and only asks CoreText for new
// font/style/codepoint combinations. Color and point size do not change outlines.
const glyphCache=new Map();let glyphCount=0,binaryPromise,worker,workerTail=Promise.resolve();
const renderCache=new Map(),renderBudget=4*1024*1024;
let renderBytes=0;
const stats={helperStarts:0,helperRequests:0,glyphMisses:0,glyphHits:0,renderHits:0,renderMisses:0};
export function nativeRendererStats(){return {...stats,cachedFaces:glyphCache.size,cachedGlyphs:glyphCount,cachedRenders:renderCache.size,renderBytes};}
async function fontBinary(){
 if(!binaryPromise)binaryPromise=(async()=>{for(const candidate of ['../bin/EquationFontMetrics','../.build/release/EquationFontMetrics','../.build/out/Products/Release/EquationFontMetrics','../.build/debug/EquationFontMetrics']){const path=fileURLToPath(new URL(candidate,import.meta.url));if(await access(path).then(()=>true,()=>false))return path;}throw Error('原生字体工具尚未构建，请运行项目构建脚本');})();
 return binaryPromise;
}
function helperRequest(request){
 const result=workerTail.then(async()=>{
  const binary=await fontBinary();
  if(!worker){const child=spawn(binary,['--stdio'],{stdio:['pipe','pipe','pipe']});child.unref();child.stdin.unref?.();child.stdout.unref?.();child.stderr.unref?.();worker={child,pending:null,buffer:''};stats.helperStarts++;
   const current=worker;
   child.stdout.setEncoding('utf8');child.stdout.on('data',data=>{current.buffer+=data;if(current.buffer.length>32_000_000){child.kill();return;}let at;while((at=current.buffer.indexOf('\n'))>=0){const line=current.buffer.slice(0,at);current.buffer=current.buffer.slice(at+1);const pending=current.pending;current.pending=null;if(!pending)continue;clearTimeout(pending.timer);child.stdout.unref?.();child.stdin.unref?.();try{const value=JSON.parse(line);value.error?pending.reject(Error(value.error)):pending.resolve(value);}catch(error){pending.reject(Error('字体工具输出无效: '+error.message));}}});
   const fail=error=>{if(worker===current)worker=null;const pending=current.pending;current.pending=null;if(pending){clearTimeout(pending.timer);pending.reject(error);}};
   child.on('error',fail);child.stdin.on('error',fail);child.stdout.on('error',fail);child.on('exit',()=>fail(Error('原生字体工具已退出')));child.stderr.on('data',()=>{});
  }
  const current=worker;stats.helperRequests++;
  return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{if(worker===current)worker=null;current.pending=null;current.child.kill();reject(Error('原生字体工具超时'));},15000);current.pending={resolve,reject,timer};current.child.stdout.ref?.();current.child.stdin.ref?.();current.child.stdin.write(JSON.stringify(request)+'\n',error=>{if(error){clearTimeout(timer);current.pending=null;if(worker===current)worker=null;reject(error);}});});
 });workerTail=result.catch(()=>{});return result;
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
function faceKey({font,style,fallbackFonts,stixIntegral,mathCapital}){
 return font.toLowerCase()+'\0'+style+'\0'+(fallbackFonts===undefined?'!':fallbackFonts.join('\0'))+(stixIntegral?'\0integral':mathCapital?'\0capital':'');
}
async function metrics(faces,texFont){
 for(const face of faces)if(face.mathCapital){
  const key=faceKey(face),glyphs={...glyphCache.get(key)?.glyphs};
  for(const code of face.characters)if(!glyphs[code]){
   glyphs[code]=mathCapitalGlyph(texFont,code);
   glyphCount++;
  }
  glyphCache.set(key,{postscript:face.font.replace(' ','_')+'-Regular',syntheticItalic:false,syntheticBold:false,glyphs});
 }
 // Pre-extracted OFL STIX Two Math upright display integrals: zero runtime
 // helper cost, pure vector paths (trueType: false), no CoreText lookup.
 for(const face of faces)if(face.stixIntegral){
  const key=faceKey(face),old=glyphCache.get(key),glyphs={...old?.glyphs};
  for(const code of face.characters){
   const source=stixIntegrals.glyphs[code];
   if(source&&!glyphs[code]){
    glyphs[code]={advance:source.advance,height:source.height,depth:source.depth,bottom:source.bottom,left:source.left,right:source.right,path:source.path,postscript:stixIntegrals.font.postscript,glyphId:0,trueType:false,syntheticItalic:false,syntheticBold:false};
    glyphCount++;
   }
  }
  glyphCache.set(key,{...old,font:face.font,style:0,postscript:stixIntegrals.font.postscript,syntheticItalic:false,syntheticBold:false,outlineSource:'stix-two-math-ofl',glyphs});
 }
 // Preserve the MTEF font declaration while using the shipped, licensed STIX
 // outlines for these three operators. Report the actual outline source.
 for(const face of faces)if(face.font.toLowerCase()==='mt extra'&&face.style===0){const key=faceKey(face),old=glyphCache.get(key),glyphs={...old?.glyphs};let postscript=old?.postscript;for(const code of face.characters){const source=mtExtraOperators[code];if(source&&!glyphs[code]){const [left,bottom,right,top]=source.bounds;glyphs[code]={advance:source.advance,height:Math.max(0,top),depth:Math.max(0,-bottom),bottom,left,right,path:source.path};postscript=source.postscript;glyphCount++;}}glyphCache.set(key,{...old,font:face.font,style:0,postscript:postscript??'STIXTwoMath-Regular',syntheticItalic:old?.syntheticItalic??false,syntheticBold:old?.syntheticBold??false,outlineSource:'stix-two-math-ofl',glyphs});}
 const needed=[];
 for(const face of faces){const cached=glyphCache.get(faceKey(face)),characters=[...new Set(face.characters)].filter(code=>!cached?.glyphs[code]);stats.glyphMisses+=characters.length;stats.glyphHits+=new Set(face.characters).size-characters.length;if(characters.length)needed.push({...face,characters});}
 if(needed.length){
  const response=await helperRequest({faces:needed});
  for(const [index,face] of response.faces.entries()){
   const key=faceKey(needed[index]),old=glyphCache.get(key);
   glyphCount+=Object.keys(face.glyphs).filter(code=>!old?.glyphs[code]).length;
   glyphCache.delete(key);
   // Preserve face-level primary metrics/metadata across incremental delta
   // fetches so a later fallback glyph never contaminates cached face metrics.
   glyphCache.set(key,{
    ...face,
    ...(old?.metrics?{metrics:old.metrics,postscript:old.postscript,syntheticItalic:old.syntheticItalic,syntheticBold:old.syntheticBold}:{}),
    ...(old?.outlineSource?{outlineSource:old.outlineSource}:{}),
    glyphs:{...old?.glyphs,...face.glyphs}
   });
  }
 }
 const result=faces.map(face=>{const cached=glyphCache.get(faceKey(face));if(!cached&&face.characters.length)throw Error('Missing CoreText glyph response');return {...cached,...face,glyphs:Object.fromEntries(face.characters.map(code=>[code,cached.glyphs[code]]))};});
 // Eviction occurs after building this response, so a large valid request can
 // use its own glyphs even when it crosses the cache capacity.
 while(glyphCache.size>64||glyphCount>20000){const key=glyphCache.keys().next().value;glyphCount-=Object.keys(glyphCache.get(key).glyphs).length;glyphCache.delete(key);}return result;
}
/** Explicit worker-start warmup; importing this module starts no processes. */
export async function warmNativeRenderer(){
 await metrics([
  {font:'Times New Roman',style:0,characters:[32,61,120,73,49,50]},
  {font:'Times New Roman',style:2,characters:[120,121]},
  {font:'Symbol',style:0,characters:[43,61,8721,8747]},
  {font:'STIX Two Math',style:0,characters:[0x2a7e]}
 ]);
 // One tiny SVG initializes parser/wrapper code while the editor is loading;
 // no PNG, PDF, catalog traversal, or user document is touched.
 await renderNative(makeOle('x^2'),{raster:false});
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
   const [h,d,w,p]=entries[s];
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
let nativeTex;
function nativeSvg(latex,font,layout,hasPreferences){
 const tex=nativeTex??=new TeX({packages:[...AllPackages.filter(p=>!['noerrors','noundefined'].includes(p)),'equation-native-fonts']});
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
 try{
  // Each formula has its own font variants, wrappers and local SVG id space.
  const doc=mathjax.document('',{InputJax:tex,OutputJax:new SVG({fontCache:'local',font,wrapperFactory:layout.factory,mathmlSpacing:true})});
  return adaptor.outerHTML(doc.convert(latex,{display:false}));
 }finally{
  tex.postFilters.remove(layout.postFilter);
  tex.postFilters.remove(applySizes);
  tex.reset();
  tex.parseOptions.clear();
  tex.mathNode=null;
  tex.latex='';
  const text=tex.parseOptions.packageData.get('textmacros');
  if(text){text.texParser=null;text.parseOptions.clear();}
 }
}

/** Actual CoreText outlines/advances drive MathJax's layout. This does not
 * claim pixel-identical MathType spacing or replace stretchy template pieces. */
export async function renderNative(ole,{raster=true,scale,maxWidth,maxHeight,allowUnknownExtensions=false,compactInline=false}={}){
 const {preview,outlines}=await renderNativeInternal(ole,{allowUnknownExtensions,compactInline});
 // Raster options never enter the cache. Each consumer gets a fresh buffer
 // and its own copies of the only mutable public metadata.
 const png=raster?await rasterizeOutlines(outlines,preview,{scale,maxWidth,maxHeight}):undefined;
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
 const bytes=renderCost(raw);
 if(bytes>renderBudget)return;
 while(renderCache.size>=16||renderBytes+bytes>renderBudget){
  const oldest=renderCache.keys().next().value;
  renderBytes-=renderCache.get(oldest).bytes;
  renderCache.delete(oldest);
 }
 renderCache.set(key,{raw,boxes,bytes});
 renderBytes+=bytes;
}

async function renderNativeInternal(ole,{allowUnknownExtensions=false,compactInline=false}){
 // Font, style, size and color are in the OLE. Bundled resources and the
 // CoreText glyph cache are process-local. Never mix extension policies.
 const key=Number(!!allowUnknownExtensions)+':'+createHash('sha256').update(ole).digest('hex');
 const entry=renderCache.get(key);
 if(entry){
  stats.renderHits++;
  renderCache.delete(key);
  renderCache.set(key,entry);
 }else stats.renderMisses++;
 // Validation normally asks for the classic box even for a subsequent
 // compact inline save. The two share ink and paths but never geometry.
 const raw=entry?.raw??await layoutNative(ole,allowUnknownExtensions);
 const boxes=entry?.boxes??[];
 const preview=boxes[compactInline?1:0]??=boxNative(raw,compactInline);
 if(!entry)cacheRender(key,raw,boxes);
 return {preview,outlines:raw.outlines,textGlyphs:raw.textGlyphs};
}

async function layoutNative(ole,allowUnknownExtensions){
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
 let size=sizes[0],color=colors[0];
 function walk(nodes){for(const n of nodes){
  if(!prefs&&[3,4,5,6,7].includes(n.type))throw Error('Preference-free template geometry is not supported');
  if(n.type===17)fonts.push(n);
  else if(n.type===19)encodings.push(n.name);
  else if(n.type===8)styles.push(n);
  else if(n.type>=10&&n.type<=14)size=sizes[n.type-10];
  else if(n.type===9){
   if(n.pointSize!==undefined){
    // Original reader 0x6c9270 negates the unsigned wire magnitude into its
    // signed internal logical size. Original writer 0x6c9d00 reverses that.
    if(n.pointSize<1||n.pointSize>32768)throw Error('Invalid explicit native SIZE');
    size=n.pointSize/32;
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
  if(n.type===2&&!compoundDecorations.has(n.start)&&n.typeface!==22&&!(n.typeface===23&&n.code===9&&n.fontPosition===9)){
   const definition=n.typeface<0?styles[-n.typeface-1]:prefs?.styles[n.typeface-1];
   if(!definition)throw Error('Missing native font style for typeface '+n.typeface);
   const localFont=n.typeface<0?fonts[definition.font-1]:null,font=n.typeface<0?localFont?.name:definition.font;
   if(!font)throw Error('Missing native font');if(definition.style&~3)throw Error('Unknown native character style bits');
   if(!Number.isFinite(size))throw Error('Missing explicit native SIZE without EQN_PREFS');
   if(!color)throw Error('Missing explicit native color without EQN_PREFS');
   states.set(n.start,{font,encoding:encodings[(localFont?.encoding??definition.encoding)-5],style:definition.style,size,color});
  }
  if(n.children)walk(n.children);
 }}walk(parsed.records);
 // This is only the coordinate unit for the layout engine, not a supplied
 // Full preference. The original explicit point sizes remain authoritative.
 if(!prefs){if(states.size!==1)throw Error('Preference-free rendering requires a single explicit native glyph');full=states.values().next().value.size;}
 const faces=[],faceIds=new Map();
 const registeredGlyph=(code,font,style,size,color,fallbackFonts=textFontFallbacks(font),{stixIntegral=false,mathCapital=false}={})=>{
  const face={font,style,fallbackFonts,stixIntegral,mathCapital},key=faceKey(face);let index=faceIds.get(key);
  if(index===undefined){index=faces.length;faceIds.set(key,index);faces.push({...face,characters:[]});}
  if(!faces[index].characters.includes(code))faces[index].characters.push(code);
  return `\\elglyph{el${index}}{${size/full}}{${code.toString(16)}}{${color}}`;
 };
 const glyphToken=(n,plain)=>{
  if(/\s/.test(String.fromCharCode(n.code)))return plain;
  const state=states.get(n.start);if(!state)throw Error('Missing native glyph state');
  // MTEF's Symbol position for '*' has no Unicode U+002A outline in the
  // macOS Symbol face. Draw the equivalent mathematical asterisk from the
  // shipped STIX face for preview only; keep the source MTEF font and bytes.
  // Old Equation Lab objects also used ASCII '-' in Symbol; render it as a
  // mathematical minus without changing stored data or text hyphens.
  const lowerFont=state.font.toLowerCase(),symbol=lowerFont==='symbol',symbolStar=symbol&&n.code===0x2a;
  // Upgrade default math integrals (\int, \iint, \iiint, \oint, ...) to the
  // bundled STIX Two Math upright optical display glyphs (.updsp), matching
  // Windows MathType's upright silhouette instead of Apple Symbol's slanted
  // overflowing integral. Preserve source MTEF bytes untouched.
  const stixIntegralGlyph=!!stixIntegrals.glyphs[n.code];
  const useStixIntegral=state.style===0&&stixIntegralGlyph&&(symbol||lowerFont==='stix two math'||lowerFont==='cambria math'||usesBundledMathOutline(n.code,state.font,state.encoding));
  if(useStixIntegral)return registeredGlyph(n.code,'STIX Two Math',0,state.size,state.color,undefined,{stixIntegral:true});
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
  const alias=legacyOutline(n.code,state.font),eastAsianMath=n.typeface===12&&[0x2223].includes(n.code),missing=n.code===0xf700,useSTIX=symbolStar||symbolStixIntegral||alias!==null||eastAsianMath||missing||usesBundledMathOutline(n.code,state.font,state.encoding);
  const code=missing?0x25a1:alias??symbolAngle??(symbolStar?0x2217:symbol&&n.code===0x2d?0x2212:n.code),fontName=useSTIX?'STIX Two Math':state.font,fontStyle=state.style;
  // Only replace regular mathematical capitals. Explicit text fonts and
  // styled glyphs still use their existing CoreText traits.
  const capital=fontStyle===0&&(useSTIX||/^euclid math (one|two)$/.test(lowerFont))&&mathCapitals.get(code);
  if(capital)return registeredGlyph(code,capital.font,0,state.size,state.color,undefined,{mathCapital:true});
  // The document's East Asian style can use an ordinary family such as Arial.
  // Allow a fallback for CJK in that slot without weakening explicit math fonts.
  const eastAsianFont=n.typeface===12&&eastAsianTextFont(String.fromCharCode(code));
  const fallbackFonts=textFontFallbacks(fontName)??(eastAsianFont?textFontFallbacks(eastAsianFont):undefined);
  return registeredGlyph(code,fontName,fontStyle,state.size,state.color,fallbackFonts);
 };
 const layoutCallbacks={
  prime:(base,mark,latex,count)=>{
   const {font,style}=prefs.styles[5],{size,color}=states.get(base.start);
   return `\\elprime{${latex}}{${registeredGlyph(0x2032,font,style,size,layoutColors.get(mark.start)??color).repeat(count)}}`;
  },
  embellishment:(n,latex)=>[14,15,19,20,25,26,27,28,30,31,32,36,37].includes(n.embellishment)?`\\elmeta{200}{${n.embellishment}}{${latex}}`:latex,
  template:(n,latex)=>{
   if(n.selector<=7||n.selector===9){
    const body=n.children.find(c=>c.type===1||c.type===4),alignment=body?.type===4?body.valign:body?.children?.find(c=>c.type===5)?.valign??1;
    if(n.templateOptions===1||alignment!==1)return `\\elmeta{102}{1}{${latex}}`;
   }
   if(n.selector===10)return `\\elroot{${layoutSizes.get(n.start)??1}}{${latex}}`;if([12,13].includes(n.selector)){for(let i=0;i<1+n.variation;i++)latex=latex.replace(/^\\(?:overline|underline)\{([\s\S]*)\}$/,'$1');return `\\elbar{${n.selector===12?1:0}}{${1+n.variation}}{${latex}}`;}if(n.selector>=31&&n.selector<=34)return `\\elmeta{${n.selector}}{${n.variation}}{${latex}}`;if(n.selector===15&&latex.startsWith('\\elStretchIntegral')){const glyphs=n.children.filter(c=>c.type===2&&c.code===0x222b),operatorRatio=layoutSizes.get(glyphs[0]?.start)??layoutSizes.get(n.start)??1;return latex.replace(/^(\\elStretchIntegral\{\d+\})/,`$1{${layoutSizes.get(n.start)??1}}{${operatorRatio}}`)+(n.variation&256?'':glyphs.map(g=>`{${glyphToken(g,'')}}`).join(''));}if(n.selector===14&&latex.startsWith('\\elDoubleArrow'))return latex.replace(/^(\\elDoubleArrow\{\d+\})/,`$1{${layoutSizes.get(n.start)??1}}`);if(n.selector===8)return `\\elwhite{${n.variation}}{${latex.replace(/^\\left(?:⟦|\.)/,'').replace(/\\right(?:⟧|\.)$/,'')}}`;if(n.selector!==11)return latex;if(n.variation&2){const gap=prefs?.spaces[14];if(gap&&!gap.unsupported)latex=latex.replaceAll('\\!',`\\kern{${nativeDimension32(gap,Math.trunc(full*32))/(32*full)}em}`);}return `\\elmeta{11}{${n.variation}}{${latex}}`;},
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
 const latex=oleRenderLatex(ole,glyphToken,{...layoutCallbacks,allowUnknownExtensions});
 const usedFaceCount=faces.length;
 // Function Full space advance drives the recovered token-gap arithmetic.
 // Request that face even when the formula contains only Variable glyphs.
 // Match by exact faceKey so fallback-tagged East Asian slots never hijack it.
 let functionFaceIndex=-1,symbolFaceIndex=-1;
 if(prefs?.styles[1]?.font){const definition=prefs.styles[1],probe={font:definition.font,style:definition.style,fallbackFonts:textFontFallbacks(definition.font)},probeKey=faceKey(probe);let index=faces.findIndex(f=>faceKey(f)===probeKey);if(index<0){index=faces.length;faces.push({...probe,characters:[32,61,120,73]});}else for(const code of [32,61,120,73])if(!faces[index].characters.includes(code))faces[index].characters.push(code);functionFaceIndex=index;}
 // 677140 takes the mathematical axis from Symbol Full independently of the
 // Function Full ascent/x-height. Keep those two font probes separate.
 if(prefs?.styles[5]?.font){const definition=prefs.styles[5],probe={font:definition.font,style:definition.style,fallbackFonts:textFontFallbacks(definition.font)},probeKey=faceKey(probe);let index=faces.findIndex(f=>faceKey(f)===probeKey);if(index<0){index=faces.length;faces.push({...probe,characters:[61]});}else if(!faces[index].characters.includes(61))faces[index].characters.push(61);symbolFaceIndex=index;}
 const font=formulaFont(),nativeFaces=await metrics(faces,font),layout=createNativeLayout(prefs,full,nativeFaces,{functionFace:functionFaceIndex>=0?nativeFaces[functionFaceIndex]:undefined,symbolFace:symbolFaceIndex>=0?nativeFaces[symbolFaceIndex]:undefined});
 for(const [name,value]of Object.entries(layout.fontParameters??{}))if(value!==undefined)font.params[name]=value;
 for(let i=0;i<nativeFaces.length;i++){
  const name='el'+i; font.createVariant(name,'normal');font.variant[name].cacheID=name;
  const chars={};for(const [code,g]of Object.entries(nativeFaces[i].glyphs))chars[code]=[g.height/1000,g.depth/1000,g.advance/1000,{p:g.mathJaxPath??g.path.replace(/^M/,''),ic:Math.max(0,g.right-g.advance)/1000}];font.defineChars(name,chars);
 }
 let svg=nativeSvg(latex,font,layout,!!prefs);
 if(svg.includes('data-mjx-error'))throw Error('原生字体排版失败: '+(svg.match(/data-mjx-error="([^"]*)"/)?.[1]??'unknown layout error'));
 svg=svg.slice(svg.indexOf('<svg'),svg.lastIndexOf('</svg>')+6);
 const outlines=parseVectorSvg(svg,{sharePaths:true}),ink=vectorInkBounds(outlines);
 const warnings=[];function missingGlyphs(nodes){for(const n of nodes){if(n.type===2&&n.code===0xf700&&!warnings.length)warnings.push('原公式含未映射字符，方框为占位显示；原始字符数据已保留。');if(n.children)missingGlyphs(n.children);}}missingGlyphs(parsed.records);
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
 return {svg,outlines,ink,full,lineMinAscent:layout.lineMinAscent??0,textGlyphs,warnings,faces:usedFaces,fullSize:prefs?full:null,sizeSource:prefs?'equation-preferences':'explicit-native-glyph-state'};
}

function boxNative({svg,outlines,ink,full,lineMinAscent,warnings,faces,fullSize,sizeSource},compactInline){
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
  const minX=Math.min(x,ink?.[0]??x),minY=Math.min(y,ink?.[1]??y),maxX=Math.max(x+w,ink?.[2]??x+w),maxY=Math.max(y+h,ink?.[3]??y+h);
  const ceilPt=v=>Math.ceil(Math.max(0,v)-1e-6);
  const lineMinAscentPt=lineMinAscent*full;
  const rawWidthPt=Math.max(0,(maxX-minX)*full/1000);
  const rawAscentPt=Math.max(lineMinAscentPt,-minY*full/1000);
  const rawDescentPt=Math.max(0,maxY*full/1000);
  const totalBodyHeight=ceilPt(rawAscentPt+rawDescentPt);
  const bodyDescent=Math.min(totalBodyHeight,ceilPt(rawDescentPt));
  ascent=totalBodyHeight-bodyDescent+picturePadding;
  descent=bodyDescent+picturePadding;
  width=Math.max(2,ceilPt(rawWidthPt))+2*picturePadding;
  height=ascent+descent;
  depth=descent;
  boxMinX=minX-picturePadding*unitsPerPt;
  boxMinY=-ascent*unitsPerPt;
 }
 svg=svg.replace(/viewBox="[^"]+"/,`viewBox="${boxMinX} ${boxMinY} ${width*unitsPerPt} ${height*unitsPerPt}"`);
 svg=svg.replace(/width="[^"]+"/,`width="${width}pt"`).replace(/height="[^"]+"/,`height="${height}pt"`);
 if(width*height*16>32_000_000)throw Error('公式预览超过像素限制，请减小字号或拆分公式');
 return {svg,width,height,depth,warnings,faces,fullSize,sizeSource};
}

function viewport(svg){
 return /viewBox="([^"]+)"/.exec(svg)[1].split(/\s+/).map(Number);
}

async function rasterizeOutlines(outlines,{svg,width,height},options){
 const scale=rasterScale(width,height,options);
 const request=outlines?vectorRequestForViewport(outlines,width,height,{viewBox:viewport(svg)}):vectorPdfRequest(svg,width,height);
 const response=await helperRequest({...request,format:'png',scale});
 return decodedPng(response,width,height,scale);
}

/** CoreGraphics PNG from the same vector vocabulary used by Word PDF.
 * maxWidth/maxHeight are pixel bounds; point geometry is kept unchanged. */
export async function rasterizeNativeSvg(svg,width,height,options={}){
 return rasterizeOutlines(null,{svg,width,height},options);
}

function rasterScale(width,height,{maxWidth,maxHeight,scale=8}){
 if(!Number.isFinite(scale)||scale<=0||scale>8)throw Error('Invalid raster scale');
 for(const value of [maxWidth,maxHeight])if(value!==undefined&&(!Number.isFinite(value)||value<1||value>32000000))throw Error('Invalid raster pixel bound');
 scale=Math.min(scale,maxWidth===undefined?scale:maxWidth/width,maxHeight===undefined?scale:maxHeight/height);
 // Keep the decoded bitmap bounded even for a large valid equation.
 if(Math.ceil(width*scale)*Math.ceil(height*scale)>32000000)scale=Math.min(scale,Math.sqrt(31000000/(width*height)));
 return scale;
}

function decodedPng(response,width,height,scale){
 const png=Buffer.from(response.png??'','base64'),dimensions=pngPreviewDimensions(png);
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

export async function nativePdf(ole,{forWord=false,wordLayout,thumbnail,compactInline=false}={}){
 const {preview:rawRendered,outlines,textGlyphs}=await renderNativeInternal(ole,{compactInline});
 const rendered=forWord?alignWordPreviewBaseline(rawRendered,wordLayout):rawRendered;
 const {width,height}=forWord?wordPreviewBox(rendered,wordLayout):rendered;
 const request=vectorRequestForViewport(outlines,width,height,{viewBox:viewport(rendered.svg),textGlyphs});
 // PDF baseline padding can change its viewport. The thumbnail keeps the
 // original viewport and dimensions while sharing the same decoded outlines.
 let raster;
 if(thumbnail){
  try {
   const {width,height,svg}=rawRendered;
   const scale=rasterScale(width,height,thumbnail);
   if(Math.ceil(width*scale)*Math.ceil(height*scale)<=512*512){
    raster={width,height,scale,viewBox:viewport(svg)};
   }
  }catch{} // Invalid optional thumbnail settings still allow a valid PDF.
 }
 const response=raster
  ?await helperRequest({...request,thumbnail:raster}).catch(()=>helperRequest(request))
  :await helperRequest(request);
 let png;
 if(thumbnail){
  try {
   // Older helpers ignore the extra field and return only the PDF.
   png=response.png&&raster?decodedPng(response,raster.width,raster.height,raster.scale)
    :await rasterizeOutlines(outlines,rawRendered,thumbnail);
  }catch{} // A failed optional thumbnail never discards a valid PDF.
 }
 return {pdf:response.pdf,width:Math.max(1,Math.round(width*2540/72)),height:Math.max(1,Math.round(height*2540/72)),...png?{png}:{}};
}
