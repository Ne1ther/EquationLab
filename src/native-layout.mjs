import {SVGWrapperFactory} from 'mathjax-full/js/output/svg/WrapperFactory.js';
import {SVGmfrac} from 'mathjax-full/js/output/svg/Wrappers/mfrac.js';
import {SVGmsqrt} from 'mathjax-full/js/output/svg/Wrappers/msqrt.js';
import {SVGmroot} from 'mathjax-full/js/output/svg/Wrappers/mroot.js';
import {SVGmtable} from 'mathjax-full/js/output/svg/Wrappers/mtable.js';
import {SVGmsub,SVGmsup,SVGmsubsup} from 'mathjax-full/js/output/svg/Wrappers/msubsup.js';
import {SVGmover,SVGmunder,SVGmunderover} from 'mathjax-full/js/output/svg/Wrappers/munderover.js';
import {SVGmrow} from 'mathjax-full/js/output/svg/Wrappers/mrow.js';
import {SVGmo} from 'mathjax-full/js/output/svg/Wrappers/mo.js';
import {nativeDimension32} from './native-dimensions.mjs';
import {outlineCommands,vectorInkBounds} from './vector-pdf.mjs';
import {radicalContour} from './radical-contour.mjs';
import {outlineLetterClearance,outlineRightBelow,outlineWidthAt} from './outline-clearance.mjs';
import {readFileSync} from 'node:fs';
const {tables}=JSON.parse(readFileSync(new URL('./native-spacing-tables.json',import.meta.url)));
const {jstat,integralOverlays,jointGeometry}=JSON.parse(readFileSync(new URL('./native-template-pieces.json',import.meta.url)));
// These private commands are generated only after validating the MTEF tree.
// Keep offsets out of TeX spacing: moving ink must not reflow its neighbours.
export function registerNativeLayoutCommands(CommandMap){
 new CommandMap('equation-layout-offsets',{elNudge:'Nudge',elNudgeMark:'Nudge',elMatrixRules:'MatrixRules'},{
  Nudge(parser,name){
   const dx=Number(parser.GetArgument(name)),dy=Number(parser.GetArgument(name)),node=parser.ParseArg(name);
   if(![dx,dy].every(n=>Number.isInteger(n)&&n>=-32768&&n<=32767))throw Error('Invalid native offset');
   let target=node;
   if(name.endsWith('Mark')){
    let mark;
    node.walkTree(n=>{
     if(!mark&&(n.getProperty('elNativePrime')||['mover','munder'].includes(n.kind)))mark=n.childNodes[1];
    });
    if(mark)target=mark;
   }
   const [x,y]=target.getProperty('elNudge')??[0,0];
   target.setProperty('elNudge',[x+dx,y+dy]);
   parser.Push(node);
  },
  MatrixRules(parser,name){
   const v=Number(parser.GetArgument(name)),rows=parser.GetArgument(name),cols=parser.GetArgument(name);
   const node=parser.ParseArg(name);
   let table;
   node.walkTree(n=>{if(!table&&n.kind==='mtable')table=n;});
   if(!table||![0,1,2].includes(v)||![rows,cols].every(s=>/^[0-3]{2,32}$/.test(s)))throw Error('Invalid native matrix rules');
   if(v!==1){
    const align=v===0?'top':'bottom';
    table.attributes.set('rowalign',align);
    for(const row of table.childNodes)for(const cell of row.childNodes)cell.attributes.set('rowalign',align);
   }
   if(/[23]/.test(rows+cols)){
    const style=s=>[...s.slice(1,-1)].map(id=>ruleStyles[id]).join(' ')||'none';
    table.attributes.set('rowlines',style(rows));
    table.attributes.set('columnlines',style(cols));
    table.setProperty('elFrame',[rows[0],rows.at(-1),cols[0],cols.at(-1)].map(id=>ruleStyles[id]));
   }
   parser.Push(node);
  }
 });
}
const ruleStyles=['none','solid','dashed','dotted'];
function withNudge(Base,getFull){
 return class extends Base{
  toSVG(parent){
   // MathJax's msubsup reduction copies unknown properties to attributes.
   const offset=this.node.getProperty('elNudge')??this.node.attributes?.getExplicit('elNudge');
   if(offset){
    const scale=1000/(32*getFull()*(this.parent?.bbox.scale||1));
    const [x,y]=offset.map(v=>v*scale);
    parent=this.adaptor.append(parent,this.svg('g',{'data-equation-nudge':offset.join(','),transform:'translate('+x+','+y+')'}));
   }
   return super.toSVG(parent);
  }
 };
}
const text=n=>n.getText?.()??n.childNodes?.map(text).join('')??'';
const isInvisibleOperator=n=>n?.kind==='mo'&&/^[\u2061-\u2064]+$/.test(text(n));
const isSpacingAtom=n=>n.kind!=='mspace'&&!isInvisibleOperator(n);
// Whole-character limits in 670eb0/6719c0, in the delimiter’s own em.
const wholeLimit={'(':2.2,')':2.2,'[':1.25,']':1.25,'{':2.4,'}':2.4};
const fixedBar=n=>n?.kind==='mo'&&n.getProperty('equationNativeSize')&&/^[|∣]$/.test(text(n));
const isBigOpNode=n=>{
 const base=['msub','msup','msubsup','munder','mover','munderover'].includes(n?.kind)?n.childNodes?.[0]:n;
 if(base?.kind!=='TeXAtom'||base.texClass!==1)return false;
 const findSized=x=>{if(!x)return null;const s=x.getProperty?.('equationNativeSize');if(s)return s;for(const c of x.childNodes??[]){const r=findSized(c);if(r)return r;}return null;};
 const s=findSized(base);
 return s!==null&&s>1.05;
};
function nativeRatio(n){
 const own=n?.getProperty?.('equationNativeSize')??n?.getProperty?.('elNativeBoxRatio');
 if(own)return own;
 if(['msub','msup','msubsup','munder','mover','munderover'].includes(n?.kind)&&n.childNodes?.[0])return nativeRatio(n.childNodes[0]);
 let fallback;
 for(const child of n?.childNodes??[]){
  const r=nativeRatio(child);
  if(r){if(!isBigOpNode(child))return r;if(fallback===undefined)fallback=r;}
 }
 return fallback??1;
}
function fenceBoundary(node,side){
 const items=node.childNodes??[];
 if(items.length<2)return null;
 const first=items[0],last=items.at(-1);
 const openFence=first?.kind==='mo'&&first.attributes?.get('fence')&&text(first).trim();
 const closeFence=last?.kind==='mo'&&last.attributes?.get('fence')&&text(last).trim();
 if(!openFence&&!closeFence)return null;
 if(side==='left'&&openFence)return tokenClass(first,side);
 if(side==='right'&&closeFence)return tokenClass(last,side);
 return null;
}
function tokenClass(node,side='all'){
 const kind=node.kind,value=text(node);
 if(node.getProperty('elNativePrime'))return tokenClass(node.childNodes[0],side);
 if(['msup','msub','msubsup','mmultiscripts'].includes(kind))return tokenClass(node.childNodes[0],side);
 if(['mfrac','msqrt','mroot','mtable','menclose'].includes(kind))return 10;
 if(['munderover','mover','munder'].includes(kind)){if(node.attributes.get('accent')||node.attributes.get('accentunder'))return tokenClass(node.childNodes[0],side);return 4;}
 if(kind==='TeXAtom'&&node.texClass===1)return 3;
 if(['mrow','inferredMrow','TeXAtom','mstyle','mpadded'].includes(kind)){const items=node.childNodes??[];if(items.length===1)return tokenClass(items[0],side);if(side!=='all'){const edge=fenceBoundary(node,side);if(edge!==null)return edge;}return 10;}
 if(/^\d+$/.test(value))return 1;
 if(/^[A-Za-z\u0370-\u03ff]+$/.test(value))return 2;
 if(/^[+−\-±∓×÷⋅·∗∪∩\\]$/.test(value))return 5;
 if(/^[=<>≤≥≠≈≡≃≅∼∈∉⊂⊃⊆⊇≦≧⩽⩾∝→←↔⇒⇔]$/.test(value))return 6;
 // A fixed Symbol bar is a relation. The same shape in a paired
 // stretchy template has opening/closing fence spacing instead.
 if(/^[|∣‖∥]$/.test(value)&&kind==='mo'){
  if(node.attributes.get('stretchy')&&node.attributes.get('fence'))return node.attributes.get('form')==='postfix'?8:7;
  if(value==='|'||value==='∣')return 6;
 }
 if(/^[([{⟨〈〈⌊⌈]$/.test(value))return 7;
 if(/^[)\]}⟩〉〉⌋⌉]$/.test(value))return 8;
 if(/^[,;:]$/.test(value))return 9;
 if(kind==='mo'&&node.attributes.get('largeop'))return 4;
 return value.trim()?2:0;
}
/** Consumers follow retained REA integer 1/32pt preferences and box contracts.
 * CoreText supplies character metrics. Tall Symbol fences share a measured
 * cell with the geometric fallback. Preserve unknown preference dimensions. */
export function createNativeLayout(prefs,full,nativeFaces,options){
 if(!prefs){
  const factory=new SVGWrapperFactory();
  for(const kind of factory.getKinds())factory.setNodeClass(kind,withNudge(factory.getNodeClass(kind),()=>full));
  return {factory,postFilter:()=>{},spacing:null};
 }
 return buildLayoutEngine().configure(prefs,full,nativeFaces,options);
}

// Wrappers close over the active font metrics. Reuse their classes only in
// the synchronous convert step, after every CoreText await has finished.
// Public createNativeLayout callers still get an independent instance.
let idleEngine;
export function withNativeLayout(prefs,full,nativeFaces,options,convert){
 if(!prefs)return convert(createNativeLayout(prefs,full,nativeFaces,options));
 const engine=idleEngine??buildLayoutEngine();
 idleEngine=null;
 try{return convert(engine.configure(prefs,full,nativeFaces,options));}
 finally{engine.clear();idleEngine=engine;}
}

function buildLayoutEngine(){
 let prefs,full,nativeFaces,overlays,full32,space,functionFace,metric,typoAscent,M0,M1,templateAscent;
 const dimensions=[];
 const G=id=>space[id]&&!space[id].unsupported
  ?dimensions[id]??=nativeDimension32(space[id],full32,{relative:![16,17,22].includes(id)})
  :undefined;
 const P32=(id,ratio)=>{const g=G(id);return g===undefined?undefined:Math.trunc(g*Math.trunc(full32*ratio)/full32);};
 const P=(id,ratio=1)=>{const v=P32(id,ratio);return v===undefined?undefined:v/(32*full);};
 const Q=value=>Math.ceil(value*full*32)/(32*full);
 // 673980 calls Q on both the rule and MinGap. In vector output the
 // smallest grid is one native unit, independent of the preview DPI.
 const fractionQ=units=>Math.max(1,units)/full32;
 // Map a symmetric substitute outline to signed offsets from its centre
 // on the 1/32 pt grid. Keep sub-grid outlines visible at very small sizes.
 const centeredExtent=(radius,ratio=1)=>Math.trunc(radius*ratio*full32)/(ratio*full32)||radius;
 // 684590/684720. Function space is first measured at Full, then
 // scaled, then multiplied by the EF coefficient and G16 or G17.
 const coefficients=[0,0,16,22,27,100,200,8];
 const spaceEm=(ef,ratio,operator=false)=>{
  if(ef===8)return 1/full;
  const coefficient=coefficients[ef];
  if(!coefficient)return 0;
  const base=Math.trunc((functionFace?.glyphs?.[32]?.advance??250)*full32/1000);
  const advance=Math.trunc(base*Math.round(full32*ratio)/full32);
  const scaled=Math.trunc(advance*coefficient*4/100);
  const factor=G(operator?16:17)??3200;
  return (Math.trunc(factor*scaled/100)>>5)/full32;
 };
 const boundaryGap=(a,b,ratio,script=false)=>{
  const ef=tables[script?1:0]?.[a-1]?.[b-1]??1;
  return spaceEm(ef,ratio,a===5||a===6||b===5||b===6);
 };
 const glyphFace=node=>{
  if(!node?.getProperty?.('equationNativeSize'))return null;
  const variant=node.attributes?.get('mathvariant');
  if(!variant)return null;
  return nativeFaces[Number(variant.slice(2))]??null;
 };
 const glyphMetrics=node=>glyphFace(node)?.glyphs[text(node).codePointAt(0)]??null;
 // Logical Symbol metrics reserve 0.2 of the height even when the
 // actual Windows outline uses the steeper GDI italic simulation. At a
 // face change reserve the projecting shoulder not already in the ink.
 function symbolShoulder(node){
  const face=glyphFace(node),g=glyphMetrics(node);
  if(!g||face.style!==2||!face.syntheticItalic||face.font!=='Symbol')return 0;
  return Math.max(0,.2*g.height-Math.max(0,g.right-g.advance))*nativeRatio(node)/1000;
 }
 function baseGlyph(node){
  while(node?.getProperty('elNativePrime')||node?.childNodes?.length===1&&!node.getProperty('equationNativeSize'))node=node.childNodes[0];
  return node;
 }
 function windowsDisplay(node){
  const leaf=baseGlyph(node);
  if(leaf?.getProperty('elLogicalSize')!==3)return false;
  const face=glyphFace(leaf);
  return face?.style===0&&(glyphMetrics(leaf)?.nativeDisplayGeometry||
   face.font.toLowerCase()==='symbol'&&glyphMetrics(leaf)?.postscript==='SymbolMT');
 }
 function casesTable(node){
  while(['mstyle','inferredMrow','TeXAtom'].includes(node?.kind)&&node.childNodes.length===1)node=node.childNodes[0];
  if(node?.kind!=='mrow'||node.childNodes.length!==3)return null;
  const [open,body,end]=node.childNodes;
  if(open.kind!=='mo'||text(open)!=='{'||!open.attributes.get('fence')||end.kind!=='mo'||text(end).trim())return null;
  const table=baseGlyph(body);
  return table?.kind==='mtable'&&!table.getProperty('elPile')?table:null;
 }
 function inFencedLine(node){
  // A colour group or a TeX operator can wrap the entire native LINE.
  for(let row=node.parent;row&&['TeXAtom','mstyle','mrow','inferredMrow'].includes(row.kind);row=row.parent){
   const nodes=row.childNodes;
   if([nodes[0],nodes.at(-1)].some(c=>c?.kind==='mo'&&c.attributes.get('stretchy')&&c.attributes.get('fence')))return true;
  }
  return false;
 }
 function isRuleBox(node){
  while(node&&['TeXAtom','inferredMrow','mrow','mstyle'].includes(node.kind)&&node.childNodes.length===1)node=node.childNodes[0];
  return ['mfrac','mroot','msqrt'].includes(node?.kind);
 }
 function templateEdge(node,right=false){
  if(!node)return false;
  while(['TeXAtom','mstyle','inferredMrow','mrow'].includes(node.kind)&&node.childNodes.length===1)node=node.childNodes[0];
  if(!right&&scriptNode(node))return templateEdge(node.childNodes[0]);
  if(node.kind!=='mrow')return false;
  const edge=node.childNodes.at(right?-1:0);
  return edge?.kind==='mo'&&edge.attributes.get('stretchy')&&edge.attributes.get('fence')&&/^[()[\]]$/.test(text(edge));
 }
 const scriptNode=node=>['msub','msup','msubsup'].includes(node?.kind);
 function firstGlyph(node){
  if(!node)return null;
  if(node.getProperty?.('equationNativeSize'))return node;
  for(const child of node.childNodes??[]){
   if(child.kind==='mspace'||isInvisibleOperator(child))continue;
   const found=firstGlyph(child);if(found)return found;
  }
  return null;
 }
 // Use the native SIZE record, even if a user sets Script to 100% of
 // Full. Symbol and Subsymbol have separate glyph and line sizes.
 function inScript(node){
  const logical=firstGlyph(node)?.getProperty('elLogicalSize');
  // Large Symbol (3) decorates a Full line. Subsymbol (4) belongs
  // to a subordinate line, as do non-Full logical text sizes 5/6.
  return logical!==undefined&&logical!==0&&logical!==3;
 }
 const factory=new SVGWrapperFactory();
 class NativeOperator extends SVGmo{
  // ParBoxClass 67aca0 / 67b240: noncentral matrices use body height,
  // not twice the distance from the math axis. Move both finite glyphs
  // and assembled delimiters to that body's center after sizing them.
  getStretchedVariant(WH,exact=false){
   if(this.stretch.dir===1&&this.node.attributes.get('fence')&&WH.length){
    // mrow supplies dimensions in parent em. G15 and the optical
    // variant below are measured in the fence's own em.
    const local=WH.map(x=>x/this.bbox.rscale);
    const fit=this.node.getProperty('elFenceFitBody')&&WH.length===2;
    const round=/^[()]$/.test(text(this.node));
    if((round||/^[\[\]]$/.test(text(this.node)))&&!fit&&local.length===2){
     // A template encloses a LINE, even when it only contains lowercase
     // ink. Fixed CHAR parentheses never take this path. Measure the
     // line before adding FenceOver, in the fence's own size.
     local[0]=Math.max(local[0],1-M1,M0);
     local[1]=Math.max(local[1],M1);
     // A subscript's line reserve is not descender ink. A single
     // subscript and a plain letter use the same whole Symbol variant.
     const bodyNodes=this.parent.childNodes.slice(1,-1);
     if(local[1]<=1/3+1/full32&&bodyNodes.some(c=>c.node.kind==='msub'))
      local[1]=Math.min(local[1],Math.max(M1,local[0]-2*this.font.params.axis_height));
     let body=this.parent.childNodes[1];
     while(body?.childNodes.length===1)body=body.childNodes[0];
     if(body?.node.kind==='mfrac'&&!body.node.attributes.get('bevelled')){
      // Fraction layout reserves a whole-point ascent for the viewport.
      // Reflecting that rounding about the axis also raises a following
      // superscript. Use the continuous LINE ascent inside the fence.
      const num=body.childNodes[0],box=num.getOuterBBox(),r=nativeRatio(num.node);
      const ascent=Math.max(typoAscent*r/1000,box.h*box.rscale);
      local[0]-=Math.max(0,templateAscent*r-ascent)*body.bbox.scale/this.bbox.scale;
     }
    }
    if(fit){
     // A body-fit fraction must follow the numerator ink. Its reserved
     // line ascent (e.g. above a lowercase x) is not part of that ink.
     let body=this.parent.childNodes[1];
     while(body?.childNodes.length===1)body=body.childNodes[0];
     if(body?.node.kind==='mfrac'&&!body.node.attributes.get('bevelled')){
      const numerator=body.childNodes[0],box=numerator.getOuterBBox();
      const leading=Math.max(0,templateAscent*nativeRatio(numerator.node)-box.h*box.rscale);
      local[0]-=leading*body.bbox.scale/this.bbox.scale;
     }
     this.nativeFenceCenter=(local[0]-local[1])/2;
    }
    const span=this.getWH(local);
    if(fit||span>.85){
     const over=Math.max(0,P(15)??0);
     this.nativeFenceSpan=span+2*over;
     // Compare integer sizes. A fractional CoreText unit at the 125%
     // square-bracket threshold must not select an assembly.
     const limit=wholeLimit[text(this.node)],units=full32*this.bbox.scale;
     this.wholeFence=limit&&Math.trunc(this.nativeFenceSpan*units)<=Math.trunc(limit*units);
     if(limit&&!this.wholeFence&&this.stretch.stretch){
      // Do not mutate the shared delimiter dictionary. MathJax may
      // require more room than the requested span for its two caps.
      const variants=this.getStretchVariants();
      const caps=this.stretch.stretch.reduce((height,code,i)=>{
       if(i===1||!code)return height;
       const [h,d]=this.getChar(code,variants[i]);
       return height+h+d;
      },0);
      if(this.nativeFenceSpan>=caps)this.stretch={...this.stretch,sizes:undefined};
     }
     return super.getStretchedVariant(local.length===2?[local[0]+over,local[1]+over]:[this.nativeFenceSpan],fit||exact);
    }
    return super.getStretchedVariant(local,exact);
   }
   return super.getStretchedVariant(WH,exact);
  }
  leftOverhang(node){
   // An italic descender can cross an otherwise adequate G29, e.g. the
   // bottom of f against a straight bar. Check every first-column cell.
   while(['mstyle','mrow','inferredMrow','TeXAtom','mtr','mtd','msub','msup','msubsup'].includes(node?.kind))node=node.childNodes[0];
   if(node?.kind==='mtable')return Math.max(0,...node.childNodes.map(row=>this.leftOverhang(row)));
   const g=glyphMetrics(node);
   return g?Math.max(0,-g.left/1000)*nativeRatio(node)/this.bbox.scale:0;
  }
  assemblyInk(w){
   // 670b80 takes the union of the caps and optional middle. MathJax
   // centres each piece in the original assembly advance (addTop/addBot).
   const variants=this.getStretchVariants(),vector=[];
   for(const [i,code] of this.stretch.stretch.entries()){
    if(!code||i===1)continue;
    const [,,width,{p}]=this.getChar(code,variants[i]);
    if(!p)return null;
    vector.push({commands:outlineCommands('M'+p),matrix:[1,0,0,1,(w-width)*500,0]});
   }
   const bounds=vectorInkBounds({vector});
   if(!bounds||bounds[2]<=bounds[0])return null;
   return {left:bounds[0]/1000,width:(bounds[2]-bounds[0])/1000};
  }
  // MathJax gives combining marks zero advance and recentres the glyph
  // at draw time. Native character embellishments reserve a full slot
  // when wider than the base, so centre both in that measured width.
  get fixedAccent(){return this.node.getProperty('mathaccent')&&!this.node.attributes.get('stretchy');}
  getAccentOffset(){return this.fixedAccent?0:super.getAccentOffset();}
  computeBBox(bbox,recompute){
   super.computeBBox(bbox,recompute);
   // The macOS Symbol bar exceeds an em, while STIX U+2223 carries
   // wider bearings. Centre either pen in the same fixed text slot.
   if(fixedBar(this.node)&&['Symbol','STIX Two Math'].includes(glyphFace(this.node)?.font)&&bbox.h+bbox.d>0){
    const sy=1/(bbox.h+bbox.d),w=bbox.w;
    bbox.w=1/5;
    this.fenceTransform={w,sx:1,sy,dx:(bbox.w-w)/2,dy:.75-bbox.h*sy};
    bbox.h=.75;bbox.d=.25;
    return;
   }
   if(this.node.getProperty('equationNativeSize')&&glyphFace(this.node)?.font==='Symbol'){
    const value=text(this.node);
    // Apple Symbol's fixed braces and angle brackets can exceed the
    // 3/4 ascent, 1/4 descent text cell. Fit only the oversized glyphs.
    if(/^[(){}〈〉]$/.test(value)&&bbox.h+bbox.d>=1){
     const sy=1/(bbox.h+bbox.d);
     this.fenceTransform={w:bbox.w,sx:1,sy,dx:0,dy:.75-bbox.h*sy};
     bbox.h=.75;bbox.d=.25;return;
    }
    // Commas and semicolons descend into the Function line's lower
    // cell. Keep that reserve even with a short macOS comma outline.
    if(/^[,;]$/.test(value)&&bbox.d>0)bbox.d=Math.max(bbox.d,M1);
   }
   if(this.fixedAccent){bbox.w=-2*super.getAccentOffset();return;}
   if(this.stretch.dir!==1||!this.node.attributes.get('fence')||!bbox.w)return;
   const ch=text(this.node),close=this.node.attributes.get('form')==='postfix';
   const overhang=close?0:this.leftOverhang(this.node.parent?.childNodes[1]);
   // 67ad83: G17 scales the inner bearing, independently of G15.
   const ratio=this.bbox.scale||1;
   const pref=P(29,ratio);
   const bearing=pref===undefined ? .1 : (Math.trunc(Math.round(pref*full32)*(G(17)??3200)/100)>>5)/(full32*ratio);
   let gap=Math.max(overhang?overhang+.025:0,bearing);
   const w=bbox.w;
   let sx=1,dx=0,sy=1,dy=0;
   if(this.nativeFenceSpan){
    // A finite STIX variant specifies the contour, not the final height.
    // Fit around the same axis used for the measured box and the SVG.
    if(this.size<0)this.assemblyBox={h:bbox.h,d:bbox.d,w};
    const center=(bbox.h-bbox.d)/2;
    sy=this.nativeFenceSpan/(bbox.h+bbox.d);
    dy=center*(1-sy);
    bbox.h=this.nativeFenceSpan/2+center;
    bbox.d=this.nativeFenceSpan/2-center;
    // Optical advances in em, excluding G29.
    const square=/^[\[\]⌈⌉⌊⌋]$/.test(ch),single=/^[|∣]$/.test(ch),double=/^[‖∥]$/.test(ch);
    // The template advance is the union of the Symbol cap ink, not
    // lfWidth and not the advance of a single text parenthesis. Both
    // fonts use the same cell. The right cap can have a negative bearing.
    if(wholeLimit[ch]&&!this.wholeFence&&this.font.variant['-fence-parts']){
     const round=ch==='('||ch===')',brace=ch==='{'||ch==='}';
     const slot=(close?0xf0f0:0xf0e0)+(round?6:brace?12:9);
     const table=baseGlyph(this.node.parent.childNodes[1])?.kind==='mtable';
     // Preserve the logical third-em bracket cell for an ordinary LINE.
     // A table spans its column edges and needs the full cap on both sides.
     const advance=(round?152:brace?(this.size<0?168:164):table||this.size<0?132:128)/384;
     const left=(round?(close?-20:16):brace?5:close?6:0)/384;
     const ink=(round?152:brace?165:132)/384;
     this.parts={slot,x:(close?gap+advance-ink:0)-left};
     bbox.w=advance+gap;
     return;
    }
    let advance=single?1/6:double?0.28:square?1/4:3/8;
    // A finite variant still carries font bearings. Keep its optical
    // advance separate from the inner G29, as for assembled brackets.
    if((/^[()]$/.test(ch)||square)&&this.wholeFence){
     // Optical estimates for the replacement contours. The WMF stores
     // the same lfWidth at different heights, not a scaled advance.
     advance=square?7/32:17/64;
     // G29 separates the two visible edges. It does not get added
     // again to an italic bearing or the blank of a tabular digit.
     const body=this.parent.childNodes.at(close?-2:1);
     if(body&&body!==this&&body.node.kind!=='mspace'){
      const ink=operandInk(body);
      if(ink){
       const box=body.getOuterBBox();
       const first=firstGlyph(body.node);
       const projected=first&&glyphFace(first)?.syntheticItalic?glyphMetrics(first):null;
       const shoulder=projected?Math.max(0,projected.right-projected.advance-40)*nativeRatio(first)/750:0;
       const blank=close?box.w*box.rscale-ink[1]:ink[0]+shoulder;
       gap=Math.max(-advance/2,bearing-blank/this.bbox.rscale);
       // A tall projecting stroke already clears the closing fence.
       // At x-height allow only the shoulder beyond the measured projection.
       if(close&&projected?.postscript==='SymbolMT'&&
          (projected.right<=projected.advance||projected.height<=this.font.params.x_height*1000))
        gap+=Math.max(0,symbolShoulder(body.node)-shoulder)/this.bbox.rscale;
       if(close&&scriptNode(body.node))gap+=P(5)??0;
      }
     }
    }
    if(square&&this.size>=0&&wholeLimit[ch]&&!this.wholeFence)advance=1/3;
    const ink=square&&this.size<0&&this.stretch.stretch&&this.assemblyInk(w);
    if(ink){
     advance=2*centeredExtent(ink.width/2,ratio);
     sx=advance/ink.width;
     dx=-ink.left*sx;
    }else if(single||double){
     // Keep the stroke thickness and the distance between double bars.
     dx=(advance-w)/2;
    }else{
     sx=advance/w;
    }
    bbox.w=advance+gap;
    if(close)dx+=gap;
   }else{
    // Short text fences already include their normal sidebearing.
    const extra=Math.max(0,gap-.1);
    if(!extra)return;
    bbox.w+=extra;if(close)dx=extra;
   }
   this.fenceTransform={w,sx,sy,dx,dy};
  }
  stretchVertical(stretch,variant,bbox){
   // The assembly anchors must still use the original TeX piece width.
   return super.stretchVertical(stretch,variant,this.assemblyBox??bbox);
  }
  getWH(WH){return this.node.getProperty('elFenceFitBody')&&WH.length===2?WH[0]+WH[1]:super.getWH(WH);}
  getBaseline(WH,HD,C){return this.nativeFenceCenter===undefined?super.getBaseline(WH,HD,C):[HD/2+this.nativeFenceCenter,HD/2-this.nativeFenceCenter];}
  getCenterOffset(bbox=null){
   const axis=this.font.params.axis_height;
   // The 18 pt SymbolMT sum in a 12 pt WMF is centred 96/32 pt
   // above the line, not 144/32 pt. Scale the ink around the Full axis.
   const display=windowsDisplay(this.node)||
    (glyphFace(this.node)?.stixIntegral&&this.node.getProperty('elLogicalSize')===3);
   const center=display?axis/this.bbox.scale:this.nativeFenceCenter??axis;
   return super.getCenterOffset(bbox)+center-axis;
  }
  addMidV(n,variant,width){
   if(this.nativeFenceCenter===undefined)return super.addMidV(n,variant,width);
   if(!n)return [0,0];
   const [h,d,w]=this.getChar(n,variant),y=(d-h)/2+this.nativeFenceCenter;
   this.addGlyph(n,variant,(width-w)/2,y);return [h+y,d-y];
  }
  // Native character records already identify the intended glyph. MathJax's
  // TeX remapping would turn text hyphens and asterisks into other outlines.
  remapChars(chars){return this.node.getProperty('equationNativeSize')?chars:super.remapChars(chars);}
  drawFenceParts(parent){
   const {slot,x}=this.parts,{h,d}=this.bbox;
   const group=this.standardSVGnode(parent);
   this.adaptor.setAttribute(group,'data-equation-fence',text(this.node));
   // The native cell runs from -354 to +30. The glyph ink overlaps
   // the cell by about 1.5 units at either end. Keep each piece at Full
   // and shorten the final step, never stretch a curved end to fill it.
   const unit=1/384,first=354-h/unit,last=d/unit-30;
   const draw=(code,y)=>this.addGlyph(code,'-fence-parts',x,-y*unit,group);
   const extend=(code,from,to,limit,reserve)=>{
    const count=Math.ceil((to-from-limit)/368-1e-8);
    if(count>2048)throw Error('Native fence exceeds the assembly limit');
    for(let i=1;i<=count;i++)draw(code,Math.min(from+i*368,to-reserve));
   };
   draw(slot,first);
   if((slot&15)===12){
    const middle=(first+last)/2;
    extend(0xf0ef,first,middle,344,288);
    draw(slot+1,middle);
    extend(0xf0ef,middle,last,344,57);
   }else{
    extend(slot+1,first,last,368,(slot&15)===6?241:65);
   }
   draw(slot+2,last);
  }
  toSVG(parent){
   if(this.parts)return this.drawFenceParts(parent);
   super.toSVG(parent);
   // MathJax 3's symmetric-operator translation replaces the scale installed
   // by standardSVGnode(). Keep the native glyph size in the drawn outline
   // as well as its measured box, or limits float around a smaller symbol.
   let transform=this.adaptor.getAttribute(this.element,'transform')??'';
   if(this.fenceTransform){
    const {sx,sy,dx,dy}=this.fenceTransform;
    const scale=this.bbox.rscale;
    transform=`matrix(${sx*scale} 0 0 ${sy*scale} ${this.fixed(dx*scale)} ${this.fixed(dy*scale)}) `+transform.replace(/^scale\([^)]+\)/,'');
    this.adaptor.setAttribute(this.element,'transform',transform);
   }else if(this.bbox.rscale!==1&&transform.startsWith('translate('))this.adaptor.setAttribute(this.element,'transform',`scale(${this.fixed(this.bbox.rscale/1000,3)}) ${transform}`);
  }
 }
 factory.setNodeClass('mo',NativeOperator);
 class Fraction extends SVGmfrac{
  dimensions(t){const [n,d]=this.childNodes.map(c=>c.getOuterBBox()),rN=nativeRatio(this.childNodes[0].node),rD=nativeRatio(this.childNodes[1].node),r=nativeRatio(this.node),a=this.font.params.axis_height*r,small=this.node.getProperty('elSmallFraction');
   // 673980 and 6738f0 use the same integer top edge. The odd
   // 1/32 pt belongs below the axis, including in a nested rule.
   const top=a+Math.trunc(Math.round(t*full32)/2)/full32;
   // Both MTEF slots are LINEs. Their first/last baseline is the line's
   // own baseline, even when the line contains another fraction.
   const minN=fractionQ(P32(19,rN)??0),minD=small?minN:fractionQ(P32(19,rD)??0);
   const numGap=small?minN:Math.max(minN,(P(9,rN)??0)-n.d*n.rscale);
   // A subordinate rule or a raised denominator needs a little extra
   // clearance. The Windows 12 pt WMF puts the scripted denominator
   // 400/32 pt below the axis, 6/32 pt beyond the ordinary baseline.
   const raised=d.h*d.rscale>templateAscent*rD+(P(19,rD)??0)||this.node.getProperty('elFractionFull')===false;
   // A fraction rule over a radical needs room for two parallel
   // strokes. In the WMF their centrelines are three pens apart.
   let denominator=this.childNodes[1].node;
   while(['mrow','inferredMrow','mstyle','TeXAtom'].includes(denominator.kind)&&denominator.childNodes.length===1)
    denominator=denominator.childNodes[0];
   const radical=['msqrt','mroot'].includes(denominator.kind);
   const clearance=radical?Math.max(minD,t+Math.max(0,P(28,rD)??0)):minD;
   const denGap=small?minD:Math.max(clearance,(P(10,rD)??0)+(raised?rD/64:0)-d.h*d.rscale);
   const over=P(11,r)??.1;
   // A leading tabular digit may have more blank than the rule's own
   // overhang. Measure its visible edge, including in a compound LINE.
   const trim=(child,box)=>{
    let line=child.node;
    while(['mrow','inferredMrow','mstyle','TeXAtom'].includes(line.kind)&&line.childNodes.length===1)line=line.childNodes[0];
    if(!['mrow','inferredMrow'].includes(line.kind)||line.childNodes[0]?.kind!=='mn')return 0;
    const first=line.childNodes[0],lead=(glyphMetrics(first)?.left??0)*nativeRatio(first)/1000;
    return Math.max(0,Math.min(box.w*box.rscale,lead-(isRuleBox(line.childNodes.at(-1))?over:0)));
   };
   const leftN=trim(this.childNodes[0],n),leftD=trim(this.childNodes[1],d);
   // The script shoulder is at the far end of the slot. Do not split
   // it between the two ends when centring the numerator or denominator.
   const rightN=scriptEnd(this.childNodes[0],rN),rightD=scriptEnd(this.childNodes[1],!rightN&&raised?undefined:rD);
   const W=Math.max((n.L+n.w+n.R)*n.rscale-leftN+rightN,(d.L+d.w+d.R)*d.rscale-leftD+rightD);
   const numX=this.getAlignX(W+leftN-rightN,n,this.node.attributes.get('numalign'))+over-leftN;
   const denX=this.getAlignX(W+leftD-rightD,d,this.node.attributes.get('denomalign'))+over-leftD;
   return {n,d,top,numY:top+numGap+n.d*n.rscale,denY:top-t-denGap-d.h*d.rscale,over,numX,denX,W};
  }
  getFractionBBox(bbox,_display,t){
   const p=this.dimensions(t),rN=nativeRatio(this.childNodes[0].node);
   bbox.combine(p.n,0,p.numY);bbox.combine(p.d,0,p.denY);
   bbox.h=Math.max(bbox.h,p.numY+templateAscent*rN);
   bbox.w=p.W+2*p.over;
  }
  makeFraction(_display,t){
   const p=this.dimensions(t),[num,den]=this.childNodes;
   num.toSVG(this.element);den.toSVG(this.element);
   num.place(p.numX,p.numY);den.place(p.denX,p.denY);
   this.adaptor.append(this.element,this.svg('rect',{width:this.fixed(p.W+2*p.over),height:this.fixed(t),x:0,y:this.fixed(p.top-t)}));
  }
  getBevelData(display){const p=super.getBevelData(display),gap=P(14,nativeRatio(this.childNodes[0].node));return gap===undefined?p:{...p,delta:-Math.max(0,gap)*2};}
 }
 function scriptEnd(child,ratio){
  let n=child.node;
  while(['mrow','inferredMrow','mstyle','TeXAtom'].includes(n?.kind))n=n.childNodes.at(-1);
  return ['msup','msubsup'].includes(n?.kind)?P(5,ratio??nativeRatio(n.childNodes.at(-1)))??0:0;
 }
 function lineEdges(child,box){
  // A rule should cover the ink, including an italic overhang. Do not
  // consume explicit spaces or the reserved width of a script or template.
  const edge=right=>{
   let node=child.node;
   while(['mrow','inferredMrow','mstyle','TeXAtom'].includes(node?.kind))node=node.childNodes.at(right?-1:0);
   if(['msup','msub','msubsup'].includes(node?.kind)){
    if(right)return -scriptEnd(child,nativeRatio(child.node));
    const letter=baseGlyph(node.childNodes[0]);
    return Math.min(0,glyphMetrics(letter)?.left??0)*nativeRatio(letter)/1000;
   }
   const g=node&&glyphMetrics(node);
   return g?(right?Math.max(0,g.advance-g.right):g.left)*nativeRatio(node)/1000:0;
  };
  const left=edge(false),right=edge(true);
  return {left,width:Math.max(0,box.w*box.rscale-left-right)};
 }
 function rootClass(Base){return class extends Base{
  nativeGeometry(){const box=this.childNodes[this.base].getOuterBBox(),ratio=nativeRatio(this.node);
   // A native NULL line has no glyph bounds. Keep the empty editing template
   // at a usable em-sized extent instead of vertically flattening the radical.
   // This reserves blank space only; no placeholder characters enter MTEF.
   const n=box.w===0&&box.h===0&&box.d===0?{...box,w:.5*ratio/box.rscale,h:.7*ratio/box.rscale,d:.2*ratio/box.rscale}:box;
   const t=Math.max(0,P(28,ratio)??.04),gap=P(20,ratio)??0,fence=P(15,ratio)??0,over=P(11,ratio)??0;
   // 681330: preserve integer operation order for RadWidth rather than a
   // percentage of MathJax's chosen glyph width.
   const size=Math.trunc(full32*ratio),w=(Math.trunc((G(22)??3200)*Math.trunc(size*60/100)/100)>>5)/(32*full);
   // In a denominator the parallel-rule clearance already supplies
   // the outside half of the radical pen. Measure G20 to its centre.
   let slot=this.node;
   while(['mrow','inferredMrow','mstyle','TeXAtom'].includes(slot.parent?.kind)&&slot.parent.childNodes.length===1)slot=slot.parent;
   const underRule=slot.parent?.kind==='mfrac'&&!slot.parent.attributes.get('bevelled')&&slot.parent.childNodes[1]===slot;
   const top=Math.max(n.h*n.rscale,templateAscent*ratio)+(underRule?t/2:t)+gap,bottom=-n.d*n.rscale-fence;
   const edges=lineEdges(this.childNodes[this.base],n);
   let extraX=0,extraY=0,indexX=0,indexY=0;
   if(this.root){const j=this.childNodes[this.root].getOuterBBox(),q=Q(ratio/20),surd=this.childNodes[this.surd],sbox=surd.getBBox(),surdHeight=sbox.h+sbox.d;
    // Retain the degree clearance reserved by the original layout box,
    // including the extra clearance for a tall, assembled surd.
    const hookClearance=(surd.size<0?1.9:.55*surdHeight)*(top-bottom)/surdHeight;
    const indexBottom=Math.max(bottom+.395*(top-bottom)+q,bottom+hookClearance+q),available=.625*w+.375*w*(indexBottom-bottom)/(top-bottom)-q,jw=j.w*j.rscale;
    if(available<jw)extraX=jw-available;else indexX=(available-jw)/2;indexY=indexBottom+j.d*j.rscale;extraY=Math.max(0,indexY+j.h*j.rscale-top);
    // Move the degree and radical together to preserve their clearance.
    const inset=jw>0?Math.min(indexX,w/10,ratio/16):0;
    indexX-=inset;extraX-=inset;
   }
   const start=w+(P(21,ratio)??0);
   return {t,w,top,bottom,width:start+edges.width+over,bodyX:start-edges.left,extraX,extraY,indexX,indexY};
  }
  computeBBox(bbox,recompute){const p=this.nativeGeometry();bbox.h=p.top+p.extraY; bbox.d=-p.bottom; bbox.w=p.extraX+p.width;this.setChildPWidths(recompute);}
  toSVG(parent){const p=this.nativeGeometry(),SVG=this.standardSVGnode(parent),base=this.childNodes[this.base],contour=radicalContour({width:p.width,height:p.top-p.bottom,stemWidth:p.w,rule:p.t,unitsPerEm:full32});
   // The old stretched font cap and separate rectangle disagreed at tall
   // heights. One closed outline joins the hook, stem and requested rule.
   const radical=this.adaptor.append(SVG,this.svg('g',{'data-equation-radical':'continuous','data-rule':this.fixed(p.t),transform:'translate('+this.fixed(p.extraX)+' '+this.fixed(p.top)+') scale('+contour.scaleX*1000+' '+(-contour.scaleY*1000)+')'}));
   this.adaptor.append(radical,this.svg('path',{d:contour.d}));
   // An inferred mrow reuses its parent element. Isolate the radicand so its
   // placement cannot translate the radical, overbar and index as well.
   const BASE=this.adaptor.append(SVG,this.svg('g'));base.toSVG(BASE);base.place(p.extraX+p.bodyX,0);
   if(this.root){const index=this.childNodes[this.root];index.toSVG(SVG);index.place(p.indexX,p.indexY);}
  }
 };}
 class Table extends SVGmtable{
  // Draw actual vector segments. Stroke dash metadata alone is discarded by
  // the PDF and EPS outline writers, which would make every rule solid.
  patternedLine(horizontal,position,style,t){
   const {w,h,d}=this.getBBox(),dotted=style==='dotted';
   const start=horizontal?0:-d,end=horizontal?w:h,axis=position+(horizontal?-t:t)/2;
   const gap=Math.max((dotted?2:4)*t,(end-start)/2048);
   if(!(gap>0&&t>0))return this.svg('g');
   const point=x=>horizontal?this.fixed(x)+' '+this.fixed(axis):this.fixed(axis)+' '+this.fixed(x);
   let path='';
   for(let x=start+(dotted?t/2:0);x<end;x+=gap)path+='M'+point(x)+'L'+point(Math.min(end,x+(dotted?.001*t:2*t)));
   return this.svg('path',{d:path,fill:'none','data-line':horizontal?'h':'v','data-equation-rule':style,'stroke-width':this.fixed(t),'stroke-linecap':dotted?'round':'butt'});
  }
  makeHLine(y,style,t){return style==='solid'?super.makeHLine(y,style,t):this.patternedLine(true,y,style,t);}
  makeVLine(x,style,t){return style==='solid'?super.makeVLine(x,style,t):this.patternedLine(false,x,style,t);}
  handleFrame(svg){
   const frame=this.node.getProperty('elFrame');
   if(!frame)return super.handleFrame(svg);
   const {w,h,d}=this.getBBox(),t=Math.max(0,P(27,nativeRatio(this.node))??.04);
   const positions=[h,t-d,0,w-t];
   frame.forEach((style,i)=>{
    if(style!=='none')this.adaptor.append(svg,i<2?this.makeHLine(positions[i],style,t):this.makeVLine(positions[i],style,t));
   });
  }
  setLineThickness(t,style,properties){const attrs=super.setLineThickness(t,style,properties);delete attrs['stroke-thickness'];Object.assign(attrs,{fill:'none','stroke-width':this.fixed(t)});if(style==='dashed')attrs['stroke-dasharray']=this.fixed(2*t);if(style==='dotted'){attrs['stroke-linecap']='round';attrs['stroke-dasharray']='0,'+this.fixed(2*t);}return attrs;}
  // A table reserves the full typographic line even if all cells are
  // lowercase or contain no descenders. M0 is only the single-line floor.
  get rowAscent(){return Math.max(M0,1-M1);}
  updateHDW(cell,i,j,align,H,D,W,M){const result=super.updateHDW(cell,i,j,align,H,D,W,M),r=nativeRatio(this.node);H[j]=Math.max(H[j],this.rowAscent*r);D[j]=Math.max(D[j],M1*r);return result;}
  outerBearing(cell,right){
   let node=cell?.node;
   while(['mtd','mstyle','inferredMrow','mrow','TeXAtom'].includes(node?.kind)&&node.childNodes.length===1)node=node.childNodes[0];
   const g=glyphMetrics(node);
   return g?Math.max(0,right?g.advance-g.right:g.left)*nativeRatio(node)/1000:0;
  }
  getTableData(){
   const data=super.getTableData();
   if(this.nativeRowSpaceApplied)return data;
   this.nativeRowSpaceApplied=true;
   const r=nativeRatio(this.node),pile=this.node.getProperty('elPile'),rowSpace=P(pile?(inScript(this.node)?8:0):1,r);
   if(!pile&&!this.frame&&this.numRows&&this.numCols&&!this.cLines.some(Boolean)&&!this.rLines.some(Boolean)){
    // MatBox 678890 measures each column before adding G2. For centred
    // cells remove only the blank common to both sides of every row.
    // Leave compound cells, non-centred columns and divider slots intact.
    for(let i=0;i<this.numCols;i++){
     const half=data.W[i]/2;
     let margin=half;
     for(const row of this.tableRows){
      const cell=row.getChild(i);
      if(cell?.node.attributes.get('columnalign')!=='center'){margin=0;break;}
      margin=Math.min(margin,this.outerBearing(cell,false),this.outerBearing(cell,true));
      if(!margin)break;
     }
     if(margin>0&&margin<half)data.W[i]=2*centeredExtent(half-margin);
    }
   }
   // A plain two-line matrix in Windows Times splits its em
   // 49:15 across the baseline. Keep G1 and tall cells independent.
   if(!pile&&this.numRows===2&&this.node.attributes.get('align')==='axis'&&functionFace?.font==='Times New Roman'&&
      data.H.every(h=>h===this.rowAscent*r)&&data.D.every(d=>d===M1*r)&&
      this.tableRows.every(row=>row.childNodes.every(cell=>cell.getBBox().h*row.bbox.rscale<=49/64*r))){
    data.H.fill(49/64*r);data.D.fill(15/64*r);
   }
   // A baseline-aligned matrix uses its top LINE ascent, rounded in
   // points before mirroring the rows about the central baseline.
   if(!pile&&this.numRows>1&&this.node.attributes.get('align')==='baseline '+(this.numRows+1)/2&&data.H[0]===this.rowAscent*r)
    data.H[0]=Math.max(data.H[0],templateAscent*r);
   if(rowSpace!==undefined){
    const minGap=Q(P(19,r)??.08),explicitRows=this.node.getProperty('elExplicitRowSpacing');
    const equalRows=!!this.node.attributes.get('equalrows');
    const leading=rowSpace-(this.rowAscent+M1)*r;
    // MatBoxClass 678890 reserves a half leading at the bottom when
    // rowRule(rows - 1) is set. This is the divider before the last row.
    if(!pile&&!this.frame&&this.rLines.at(-1)&&!equalRows)data.D[this.numRows-1]+=Math.max(0,leading/2);
    const equalSpan=equalRows?Math.max(0,...data.H.map((h,i)=>h+data.D[i])):0;
    for(let j=0;j<this.rSpace.length;j++){
     const extra=Array.isArray(explicitRows)&&explicitRows.length===this.rSpace.length?explicitRows[j]/(32*full):0;
     if(pile){
      // Estimate the internal leading already included in tall slots.
      // A relation-aligned pile has two independently measured cells.
      // Keep the user's explicit line offset outside that adjustment.
      const excess=Math.max(0,data.D[j]-M1*r)+Math.max(0,data.H[j+1]-this.rowAscent*r);
      const tall=data.H[j]+data.D[j]>rowSpace;
      const internal=this.numCols===2||tall?Math.max(0,(excess-r/2)/2):excess;
      this.rSpace[j]=Math.max(minGap,leading-Math.min(internal,this.numCols===2?r/6:r/12))+extra;
     }else {
      // MatBoxClass reserves half the leading on each side of a tall
      // row. Reducing it to MinGap loses space at every fraction seam.
      const boxSpan=equalRows?equalSpan:data.D[j]+data.H[j+1];
      const halfLeading=Math.max(0,(leading-r/16)/2);
      const upper=data.D[j]-M1*r,lower=data.H[j+1]-this.rowAscent*r;
      const tall=!equalRows&&(upper>halfLeading||lower>halfLeading);
      const reserve=tall?2*halfLeading-(upper<halfLeading?upper:0)-(lower<halfLeading?lower:0):0;
      this.rSpace[j]=Math.max(minGap,rowSpace+extra-boxSpan,reserve);
     }
    }
   }
   return data;
  }
  constructor(...args){super(...args);const r=nativeRatio(this.node),pile=this.node.getProperty('elPile');
   const thickness=P(27,r);if(thickness!==undefined){this.cLines=this.cLines.map(x=>x?Math.max(0,thickness):0);this.rLines=this.rLines.map(x=>x?Math.max(0,thickness):0);if(this.frame)this.fLine=Math.max(0,thickness);}
   // Native dividers sit inside G2. MathJax accounts for their width
   // separately in both the table bounds and the individual cell origins.
   const columnSpace=P(2,r);
   if(!pile&&columnSpace!==undefined)this.cSpace=this.cSpace.map((_,i)=>Math.max(0,columnSpace-this.cLines[i]));
   // A relation-aligned pile becomes two MathML cells. Its relation still
   // needs the native boundary gap that a single-line equation receives.
   if(pile&&this.numCols===2)this.cSpace=this.cSpace.map(()=>boundaryGap(2,6,r,inScript(this.node)));
  }
 }
 function scriptClass(Base){return class extends Base{
  nativeScriptX(scriptChild,isSub){
   const baseNode=this.baseChild.node,baseLeaf=baseGlyph(baseNode),bg=glyphMetrics(baseLeaf);
   const ratio=nativeRatio(baseNode),gap=P(5,ratio)??0;
   if(bg&&this.isIntegralBase()){
    const br=nativeRatio(baseLeaf);
    const scLeaf=firstGlyph(scriptChild?.node),sg=glyphMetrics(scLeaf),sr=scLeaf?nativeRatio(scLeaf):ratio;
    const scriptLeft=sg?Math.max(0,sg.left)/1000*sr:0;
    // The narrow SymbolMT integral uses the entire cell at the lower hook.
    if(isSub&&windowsDisplay(baseLeaf))return Math.max((bg.nativeDisplayGeometry?bg.right:bg.advance)*br/1000-scriptLeft*.5,0);
    const edge=isSub?outlineRightBelow(bg,0)/1000*br:bg.right/1000*br;
    return Math.max(edge+gap-scriptLeft*.5,bg.advance/1000*br*(isSub?.55:.85));
   }
   return super.getBaseWidth()+gap;
  }
  isIntegralBase(){
   const base=baseGlyph(this.baseChild.node);
   return !!glyphFace(base)?.stixIntegral||windowsDisplay(base)&&text(base)==='∫';
  }
  isCapitalBase(){return !!glyphFace(this.baseCore.node)?.mathCapital;}
  endsInFence(){
   const base=baseGlyph(this.baseChild.node);
   return base.kind==='mrow'&&fenceBoundary(base,'right')===8;
  }
  scriptClearance(script,x,y){
   const base=baseGlyph(this.baseChild.node);
   const lead=firstGlyph(script.node),sg=glyphMetrics(lead),bg=glyphMetrics(base);
   if(!bg||!sg)return 0;
   const ratio=nativeRatio(base),unit=ratio/1000;
   return unit*outlineLetterClearance(bg,sg,x/unit,nativeRatio(lead)/ratio,y/unit);
  }
  getBaseWidth(){
   if(this.isIntegralBase()){
    if(this.node.kind==='msub')return this.nativeScriptX(this.scriptChild,true);
    if(this.node.kind==='msup')return this.nativeScriptX(this.scriptChild,false);
    if(this.subChild&&this.supChild)return this.nativeScriptX(this.subChild,true);
   }
   const base=this.baseChild.node,ratio=nativeRatio(base);
   const width=super.getBaseWidth()+(P(5,ratio)??0);
   if(base.kind==='TeXAtom'&&base.texClass===1&&!isBigOpNode(base)&&this.scriptChild)
    return super.getBaseWidth()+(P(5,nativeRatio(this.scriptChild.node))??0);
   // A mark above an italic letter does not extend its lower stem.
   const decorated=baseGlyph(base);
   if(this.node.kind==='msub'&&decorated.kind==='mover'&&decorated.attributes.get('accent')){
    const letter=baseGlyph(decorated.childNodes[0]),g=glyphMetrics(letter);
    if(g&&glyphFace(letter)?.style===2){
     const lead=glyphMetrics(firstGlyph(this.scriptChild.node));
     return Math.max(0,g.right*ratio/1000+((P(5,ratio)??0)/2)-(lead?.left??0)*nativeRatio(this.scriptChild.node)/1000);
    }
   }
   // G29 is inside the fence. A raised script at a curved tip still
   // needs its own clearance, measured at the script's logical size.
   if(this.endsInFence()){
    const round=text(baseGlyph(base).childNodes.at(-1))===')';
    const script=round&&this.node.kind==='msup'?this.scriptChild.node:null;
    // Use the slot, not the leading bearing of the particular digit.
    const fullGap=P(5,ratio)??0;
    const box=this.baseChild.getOuterBBox();
    const whole=(box.h+box.d)*box.rscale<=wholeLimit[')']*ratio;
    const minimum=script?(whole?fullGap:P(5,nativeRatio(script))??0):0;
    return super.getBaseWidth()+Math.max(0,minimum,fullGap-(P(29,ratio)??0));
   }
   // A postfix subscript shares the base letter with its prime. It can
   // tuck below the prime as long as the two ink bands do not intersect.
   const prime=base.getProperty('elNativePrime')&&this.node.kind==='msub';
   const glyph=glyphMetrics(baseGlyph(base));
   if(glyph&&!this.isCapitalBase()&&!isBigOpNode(this.node)){
    const script=this.subChild??this.scriptChild,box=script.getOuterBBox();
    let origin=super.getBaseWidth();
    if(prime){
     const {base:letter,mark,y}=this.baseChild.primeGeometry();
     // TeXAtom clips negative depths to zero. Use the actual bottom of
     // the elevated prime instead of its empty space down to the baseline.
     const ink=glyphMetrics(firstGlyph(base.childNodes[1]));
     const bottom=ink?.bottom!==undefined?ink.bottom*ratio/1000:-mark.d*mark.rscale;
     if(box.h*box.rscale-this.getV()+(P(19,ratio)??0)>y+bottom)return width;
     origin=letter.w*letter.rscale;
    }
    // Measure the native gap in the script line's size. Discount the
    // positive leading bearing, but keep enough room for italic strokes.
    const atom=baseGlyph(script.node),scale=nativeRatio(script.node);
    const nested=['msub','msup','msubsup'].includes(atom.kind);
    const nestedLower=nested&&this.node.kind==='msub'&&glyphFace(base)?.style===2&&glyph.left>=0;
    const gap=P(5,nested&&!nestedLower?ratio:scale)??0;
    const head=firstGlyph(atom);
    const sign=this.node.kind==='msup'&&head&&/^[+−]$/.test(text(head));
    const lead=glyphMetrics(nestedLower?baseGlyph(atom.childNodes[0]):sign?head:atom);
    const bearing=Math.max(0,lead?.left??0)*scale/1000;
    // A paired script has a common origin. Discount only a bearing
    // shared by both lines, otherwise the nearer stroke loses G5.
    const upper=this.supChild&&glyphMetrics(baseGlyph(this.supChild.node));
    const shared=upper?Math.min(bearing,Math.max(0,upper.left)*nativeRatio(this.supChild.node)/1000):bearing;
    // An italic subscript can tuck under an overhanging shoulder.
    // Measure the lower stem and verify the final position strip by strip.
    if(!prime&&this.node.kind==='msub'&&glyphFace(base)?.style===2&&
       glyphFace(base).font==='Times New Roman'&&/^[a-z]$/.test(text(base))){
     const stem=outlineRightBelow(glyph,100);
     const edge=Math.min(glyph.advance,glyph.right);
     if((glyph.right<=glyph.advance&&edge-stem>40||edge-stem>200)&&!(lead?.left<0))
      origin=Math.min(origin,(edge-Math.max(0,edge-stem)/2)*ratio/1000);
    }
    if(!prime&&this.node.kind==='msub'&&glyphFace(base)?.syntheticItalic&&glyphFace(base).font==='Symbol'){
     if(glyph.left>50&&glyph.depth>100){
      // A compound slot can tuck only halfway into the side bearing
      // of a descending italic stem. Still test the actual contours.
      const tuck=!lead&&glyph.postscript==='SymbolMT'?1/8:1/4;
      origin=Math.min(origin,Math.max(glyph.advance*(1-tuck),outlineRightBelow(glyph,0))*ratio/1000);
     }else origin+=Math.max(0,glyph.right-glyph.advance)*ratio/2000;
    }
    // A raised, upright Symbol mark still needs the projecting shoulder
    // of its slanted base, even when their logical bearings overlap.
    if(this.node.kind==='msup'&&glyph.postscript==='SymbolMT'&&glyph.syntheticItalic&&
       lead&&glyphFace(atom)?.style===0&&glyph.right>glyph.advance)
     origin+=symbolShoulder(base);
    // A slanted capital with an inset left edge and no right
    // overhang can share the positive bearing of a multi-glyph script.
    if(!prime&&glyphFace(base)?.style===2&&glyphFace(base).font==='Times New Roman'&&
       /^[A-Z]$/.test(text(base))&&glyph.left>0&&glyph.right<=glyph.advance+4&&(!lead||this.node.kind==='msub'&&glyphFace(atom)?.syntheticItalic)&&!nested)
     origin-=glyph.left*ratio/1000;
    const x=origin+(origin<super.getBaseWidth()?gap-shared:Math.max(0,gap-shared))
     +(this.node.kind==='msub'?Math.max(0,-(lead?.left??0))*scale/1000:0);
    const rise=this.subChild?this.getUVQ()[1]:this.getOffset()[1];
    return x+this.scriptClearance(script,x,rise);
   }
   // With both scripts MathJax places the lower at width and the upper
   // at width + adjusted IC. Single scripts use getOffset instead.
   if(this.subChild&&this.supChild&&this.isCapitalBase())return width+this.scriptClearance(this.subChild,width,this.getUVQ()[1]);
   return width;
  }
  getAdjustedIc(){
   if(this.isIntegralBase()){
    if(this.subChild&&this.supChild)return Math.max(0,this.nativeScriptX(this.supChild,false)-this.nativeScriptX(this.subChild,true));
    if(this.node.kind==='msup')return 0;
   }
   const ic=super.getAdjustedIc();
   if(this.subChild&&this.supChild&&glyphMetrics(baseGlyph(this.baseChild.node)))
    return ic+this.scriptClearance(this.supChild,this.getBaseWidth()+ic,this.getUVQ()[0]);
   return ic;
  }
  getOffset(){
   if(this.isIntegralBase()&&this.node.kind==='msup')return [0,this.getU()];
   if(!this.isCapitalBase())return super.getOffset();
   const [x,y]=super.getOffset();
   return [x+this.scriptClearance(this.scriptChild,this.getBaseWidth()+x,y),y];
  }
  superscriptLift(script,ratio){
   const box=script.getOuterBBox(),s=nativeRatio(script.node);
   const depth=box.d*box.rscale,prime=/[′″‴‵‶‷]/.test(text(script.node));
   const lift=P(prime?24:3,ratio)??.45*ratio;
   // A deep fraction needs its bottom above the base, not simply on
   // the baseline. Ordinary glyph descenders already fit below the axis.
   // The end fence already reserves a complete line below its
   // baseline. Only the protruding nested subscript raises this line.
   let row=script;
   while(row.childNodes.length===1)row=row.childNodes[0];
   const last=row.childNodes.at(-1);
   const fence=last&&templateEdge(last.node,true)?last.getOuterBBox():null;
   const reserve=fence?Math.max(this.font.params.axis_height*s,fence.d*fence.rscale*row.bbox.scale):this.font.params.axis_height*s;
   return Math.max(depth,lift+Math.max(0,depth-reserve));
  }
  // Side limits on the enlarged SymbolMT glyph use the Full line's
  // 10% inset. STIX integral limits retain their Script-size inset.
  upperInsetRatio(ratio,scriptRatio){
   if(windowsDisplay(this.baseChild.node))return Math.min(1,ratio);
   return this.isIntegralBase()?scriptRatio:ratio;
  }
  getU(){
   const ratio=nativeRatio(this.baseChild.node);
   const baseBox=this.baseChild.getOuterBBox(),scriptBox=this.scriptChild?.getOuterBBox(),sScale=scriptBox?nativeRatio(this.scriptChild.node):1;
   // ScrBoxClass 0x681e43..0x681ebe: for non-char/template bases (fences,
   // fractions, matrices, etc.), MathType aligns the superscript's math axis
   // (baseline - m2) to base.top + 0.1 * E(base.size): u = base.h - 0.1*r - axis*sScale.
   const baseLift=this.baseCharZero(baseBox.h*baseBox.rscale-.1*this.upperInsetRatio(ratio,sScale)-this.font.params.axis_height*sScale);
   const lift=this.superscriptLift(this.scriptChild,ratio),base=this.baseChild.node;
   // A function name is a run of CHARs even though TeX groups it as OP.
   // Its explicit script prime follows G24, without a template inset.
   if(base.kind==='TeXAtom'&&base.texClass===1&&/^[A-Za-z]+$/.test(text(base))&&/^[′″‴]+$/.test(text(this.scriptChild.node)))return lift;
   return Math.max(baseLift,lift);
  }
  getV(){
   const ratio=nativeRatio(this.baseChild.node);
   const baseBox=this.baseChild.getOuterBBox(),scriptBox=this.scriptChild?.getOuterBBox(),sScale=scriptBox?nativeRatio(this.scriptChild.node):1;
   const baseDrop=this.subscriptDrop(baseBox,ratio,sScale);
   return Math.max(baseDrop,P(4,ratio)??super.getV());
  }
  subscriptDrop(box,ratio,scriptRatio){
   const depth=box.d*box.rscale;
   if(this.isIntegralBase()&&!windowsDisplay(this.baseChild.node))return depth;
   if(this.endsInFence()){
    const last=baseGlyph(this.baseChild.node).childNodes.at(-1);
    return depth-(/^[|∣]$/.test(text(last))&&scriptRatio<ratio&&box.h*box.rscale<1.25*ratio?0:.1*ratio);
   }
   return this.baseCharZero(depth+this.font.params.sub_drop*scriptRatio);
  }
  getUVQ(){
   if(!this.subChild||!this.supChild)return super.getUVQ();
   const baseBox=this.baseChild.getOuterBBox(),sub=this.subChild.getOuterBBox(),sup=this.supChild.getOuterBBox(),r=nativeRatio(this.baseChild.node);
   const supRatio=nativeRatio(this.supChild.node),subRatio=nativeRatio(this.subChild.node);
   let u=Math.max(this.baseCharZero(baseBox.h*baseBox.rscale-.1*this.upperInsetRatio(r,supRatio)-this.font.params.axis_height*supRatio),this.superscriptLift(this.supChild,r));
   // A compound side limit such as T_n sits flush with the top of
   // the display sum. Its own height already includes a LINE reserve.
   if(isBigOpNode(this.node)&&text(this.baseChild.node)==='∑'&&scriptNode(baseGlyph(this.supChild.node)))
    u=Math.max(baseBox.h*baseBox.rscale-sup.h*sup.rscale,this.superscriptLift(this.supChild,Math.min(1,r)));
   let v=Math.max(this.subscriptDrop(baseBox,r,subRatio),P(4,r)??.25);
   const gap=P(19,r)??0,q=u+v-sup.d*sup.rscale-sub.h*sub.rscale;
   if(q<gap){u+=(gap-q)/2;v+=(gap-q)/2;}
   return [u,-v,u+v-sup.d*sup.rscale-sub.h*sub.rscale];
  }
  computeBBox(bbox,recompute){
   super.computeBBox(bbox,recompute);
   // LineBoxClass 0x67b430 initializes every script LineBox top to baseline - M0
   // and bottom to baseline + M1 so enclosing fences match MathType's LineBox extents.
   const sup=this.supChild??(this.node.kind==='msup'?this.scriptChild:null);
   const sub=this.subChild??(this.node.kind==='msub'?this.scriptChild:null);
   const isIntegral=this.isIntegralBase();
   // Side limits use the operator's top ink. The integral's lower hook
   // also supplies the bottom, so it needs no extra descender reserve.
   if(this.baseChild.node.getProperty('elNativePrime')&&sub&&!sup){
    const ink=operandInk(this.baseChild);
    if(ink)bbox.w=Math.max(ink[1],this.getBaseWidth()+sub.getOuterBBox().w*sub.getOuterBBox().rscale);
   }
   if(sup&&windowsDisplay(this.baseChild.node)){
    const u=this.subChild&&this.supChild?this.getUVQ()[0]:this.getU();
    // A fence mirrors the side limit's ascent. Use the continuous
    // LINE there so the two halves do not both include rounding.
    const ascent=text(this.baseChild.node)==='∑'&&inFencedLine(this.node)?M0:templateAscent;
    bbox.h=Math.max(bbox.h,u+ascent*nativeRatio(sup.node));
   }
   if(sup&&!isIntegral&&!isBigOpNode(this.node)){
    const sScale=nativeRatio(sup.node);
    const u=this.subChild&&this.supChild?this.getUVQ()[0]:this.getU();
    // Stretchy fences consume continuous dimensions on both sides of
    // the axis. Use the same full line as the enclosing template, at
    // Script size. Rounding it early doubles the rounding error.
    const siblings=this.node.parent?.childNodes??[];
    const enclosed=this.node.parent?.parent?.kind==='msqrt'||[siblings[0],siblings.at(-1)].some(c=>c?.kind==='mo'&&c.attributes.get('stretchy')&&c.attributes.get('fence'));
    const h=Math.max(bbox.h,u+(enclosed?Math.max(M0,1-M1):M0)*sScale);
    const upper=baseGlyph(sup.node);
    const compound=scriptNode(upper)||templateEdge(upper.childNodes?.at(-1),true);
    bbox.h=enclosed||compound?h:Math.ceil(h*full-1e-6)/full;
   }
   if(sub&&!isIntegral){
    const sScale=nativeRatio(sub.node);
    const v=this.subChild&&this.supChild?-this.getUVQ()[1]:this.getV();
    if(!sup&&!isBigOpNode(this.node))bbox.h=Math.max(bbox.h,typoAscent/1000*nativeRatio(this.baseChild.node));
    bbox.d=Math.max(bbox.d,v+Math.floor(M1*sScale*full)/full);
   }
  }
 };}
 function markClass(Base){return class extends Base{
  // MathJax uses the same U+2192 for a vector accent, a relation and a
  // labelled arrow. Only the stretchy accent slot represents HatBoxClass.
  // Keep the shaft at the vector pen thickness as the body grows.
  wideGeometry(){
   if(this.node.kind==='munderover')return null;
   const under=this.node.kind==='munder',mark=this.scriptChild.node;
   if(!this.node.attributes.get(under?'accentunder':'accent')||mark.kind!=='mo'||!mark.attributes.get('stretchy'))return null;
   const ch=text(mark),brace=/^[⏞⏟]$/.test(ch);
   if(!brace&&!/^[←→↔⇀]$/.test(ch))return null;
   const box=this.baseChild.getOuterBBox(),r=nativeRatio(this.baseChild.node);
   const gap=Math.max(0,P(brace?29:19,r)??0),bodyWidth=box.w*box.rscale;
   const width=Math.max(bodyWidth,(brace ? .75 : .5)*r),height=(brace ? .32 : .2)*r;
   const top=Math.max(box.h*box.rscale,brace?templateAscent*r:0),bottom=box.d*box.rscale;
   return {ch,r,brace,width,height,bodyX:(width-bodyWidth)/2,
    h:top+(under?0:height+gap),d:bottom+(under?height+gap:0),
    y:(under?-bottom-gap-height/2:top+gap+height/2)};
  }
  drawWide(parent,p){
   const svg=this.standardSVGnode(parent),base=this.baseChild,F=x=>this.fixed(x);
   base.toSVG(svg);base.place(p.bodyX,0);
   if(p.brace){
    // Fit the assembled brace to the native slot. The TeX pieces extend
    // beyond their nominal .32/.20 box at both ends and at the cusp.
    const b=this.scriptChild.getOuterBBox(),upper=this.font.getChar('-size4',0xe152),lower=this.font.getChar('-size4',0xe151);
    const h=upper[0],d=lower[1],edge=lower[3].ic??0;
    const sx=p.width/((b.w+2*edge)*b.rscale),sy=p.height/((h+d)*b.rscale);
    const x=edge*b.rscale*sx,y=p.y-(h-d)*b.rscale*sy/2;
    const g=this.adaptor.append(svg,this.svg('g',{transform:'translate('+F(x)+' '+F(y)+') scale('+sx+' '+sy+')'}));
    this.scriptChild.toSVG(g);return;
   }
   const pen=.04*p.r,l=pen/2,r=p.width-l,dx=.12*p.r,dy=(p.height-pen)/2;
   const head=(x,d)=>'M'+F(x+d)+' '+F(dy)+' Q'+F(x+.65*d)+' '+F(.3*dy)+' '+F(x)+' 0'+
    (p.ch==='⇀'?'':' Q'+F(x+.65*d)+' '+F(-.3*dy)+' '+F(x+d)+' '+F(-dy));
   const shaft='M'+F(l)+' 0H'+F(r);
   const path=shaft+(p.ch!=='→'&&p.ch!=='⇀'?head(l,dx):'')+(p.ch!=='←'?head(r,-dx):'');
   this.adaptor.append(svg,this.svg('path',{'data-c':p.ch.codePointAt(0).toString(16).toUpperCase(),d:path,
    transform:'translate(0 '+F(p.y)+')',fill:'none','stroke-width':F(pen),'stroke-linecap':'round','stroke-linejoin':'round'}));
  }
  // An annotation belongs to the horizontal fence. It is a separate
  // munder/mover around the brace, not a large-operator limit.
  isBraceLabel(){
   const n=baseGlyph(this.baseChild.node);
   return (n.kind==='mover'||n.kind==='munder')&&/^[⏞⏟]$/.test(text(n.childNodes[1]));
  }
  getOverKU(base,over){const child=this.overChild??this.scriptChild,r=nativeRatio(this.baseChild.node),accent=this.node.attributes.get('accent'),horizontal=/[⏞⏜]/.test(text(child?.node??{}));
   if(this.isBraceLabel()){const k=P(29,r)??0;return [k,base.h*base.rscale+k+over.d*over.rscale];}
   // TeX can wrap a wide hat, tilde or arc in a TeXAtom, leaving the
   // actual mover without the template flag. Its stretchy mark still
   // identifies a HatBox. Measure G19 from the rounded upper ink edge.
   if(accent&&child.node.kind==='mo'&&child.node.attributes.get('stretchy')&&/^[\^~⏜]$/.test(text(child.node))){
    const k=Math.max(0,P(19,r)??0),top=Math.ceil(base.h*base.rscale*full)/full;
    return [k,top+k+over.d*over.rscale];
   }
   if(!accent&&!horizontal&&!this.node.getProperty('elNativeWideMark')){
    // BigOpBox passes the LIMIT line's logical size to 688c30, not the
    // enlarged operator size. LimHeight is measured from the operator's
    // ink edge to the limit baseline; subtract only the limit's depth.
    const limitRatio=nativeRatio(child.node);
    // The substituted display sum sits higher than the original GDI
    // symbol. Offset half the upper limit's excess above x-height.
    const sum=this.node.kind==='munderover'&&text(this.baseChild.node)==='∑';
    const cap=sum&&!windowsDisplay(this.baseChild.node)?Math.max(0,over.h*over.rscale-this.font.params.x_height*limitRatio):0;
    const k=Math.max(Q(P(19,limitRatio)??0),(P(6,limitRatio)??0)-over.d*over.rscale-cap/2);
    return [k,base.h*base.rscale+k+over.d*over.rscale];
   }
   const gap=P(horizontal?29:this.node.getProperty('elNativeWideMark')?19:23,r)??0,k=accent?gap:Math.max(P(19,r)??0,gap-base.h*base.rscale-over.d*over.rscale);return [k,base.h*base.rscale+k+over.d*over.rscale];
  }
  getUnderKV(base,under){const child=this.underChild??this.scriptChild,r=nativeRatio(this.baseChild.node),accent=this.node.attributes.get('accentunder'),horizontal=/[⏟⏝]/.test(text(child?.node??{}));
   if(this.isBraceLabel()){const k=P(29,r)??0;return [k,-(base.d*base.rscale+k+under.h*under.rscale)];}
   if(!accent&&!horizontal&&!this.node.getProperty('elNativeWideMark')){
    const limitRatio=nativeRatio(child.node);
    // The sum's lower serifs project past the limit slot by 1/64
    // Script em (218.6 units to the baseline at a 222-unit limit).
    const inset=windowsDisplay(this.baseChild.node)&&text(this.baseChild.node)==='∑'?limitRatio/64:0;
    const k=Math.max(Q(P(19,limitRatio)??0),(P(7,limitRatio)??0)-under.h*under.rscale-inset);
    return [k,-(base.d*base.rscale+k+under.h*under.rscale)];
   }
   const gap=P(horizontal?29:this.node.getProperty('elNativeWideMark')?19:23,r)??0,k=accent?gap:Math.max(P(19,r)??0,gap-base.d*base.rscale-under.h*under.rscale);return [k,-(base.d*base.rscale+k+under.h*under.rscale)];
  }
  computeBBox(bbox,recompute){
   const mark=this.wideGeometry();
   if(mark){bbox.h=mark.h;bbox.d=mark.d;bbox.w=mark.width;this.setChildPWidths(recompute);return;}
   if(!this.isLineAbove&&!this.isLineBelow){
    super.computeBBox(bbox,recompute);
    // The native upper slot is a LINE. Reserve its ascent above the
    // measured baseline even for lowercase n or infinity. Do not stretch
    // the shorter SymbolMT sum or move either limit to fill the box.
    const upper=this.overChild??(this.node.kind==='mover'?this.scriptChild:null);
    if(upper&&!this.node.attributes.get('accent')&&windowsDisplay(this.baseChild.node)){
     const u=this.getOverKU(this.baseChild.getOuterBBox(),upper.getOuterBBox())[1];
     bbox.h=Math.max(bbox.h,u+templateAscent*nativeRatio(upper.node));
     // In an aligned pile the next row clears the full lower LINE.
     const lower=this.underChild;
     if(lower&&isAlignedRightCell(this.node)){
      const v=this.getUnderKV(this.baseChild.getOuterBBox(),lower.getOuterBBox())[1];
      bbox.d=Math.max(bbox.d,-v+M1*nativeRatio(lower.node));
     }
    }
    // A named limit retains a full text line above its lower slot. The
    // next operand is separated from the rightmost ink of either line.
    if(this.node.kind==='munder'&&!this.node.attributes.get('accentunder')&&
       this.baseChild.node.texClass===1&&/^[A-Za-z]+$/.test(text(this.baseChild.node))){
     bbox.h=Math.max(bbox.h,templateAscent*nativeRatio(this.baseChild.node));
     const baseInk=operandInk(this.baseChild),limitInk=operandInk(this.scriptChild);
     if(baseInk&&limitInk){
      const [bx,sx]=this.getDeltaW([this.baseChild.getOuterBBox(),this.scriptChild.getOuterBBox()],[0,-this.getDelta(true)]);
      bbox.w=Math.max(bx+baseInk[1],sx+limitInk[1]);
     }
    }
    return;
   }
   const base=this.baseChild.getOuterBBox(),r=nativeRatio(this.baseChild.node),gap=P(23,r)??0,t=P(12,r)??.04;
   bbox.empty();bbox.append(base);
   if(this.isLineAbove)bbox.h+=gap+t;else bbox.d+=gap+t;
   bbox.clean();this.setChildPWidths(recompute);
  }
  toSVG(parent){
   const mark=this.wideGeometry();if(mark)return this.drawWide(parent,mark);
   if(!this.isLineAbove&&!this.isLineBelow)return super.toSVG(parent);const base=this.baseChild,box=base.getOuterBBox(),r=nativeRatio(base.node),gap=P(23,r)??0,t=P(12,r)??.04,SVG=this.standardSVGnode(parent);base.toSVG(SVG);base.place(0,0);this.adaptor.append(SVG,this.svg('rect',{x:0,y:this.fixed(this.isLineAbove?box.h*box.rscale+gap:-box.d*box.rscale-gap-t),width:this.fixed(box.w*box.rscale),height:this.fixed(Math.max(0,t))}));
  }
 };}
 function anchor(wrapper,type){
  const value=text(wrapper.node),r=nativeRatio(wrapper.node),box=wrapper.getOuterBBox();
  if(type===1)return box.w*box.rscale/2;if(type===2)return box.w*box.rscale;
  function find(w,kind){const ch=text(w.node);if(w.node.isToken&&((kind===3&&/^[=<>≤≥≠≈≡≃≅∼∈∉⊂⊃⊆⊇≦≧⩽⩾]$/.test(ch))||(kind===4&&ch==='.')))return kind===3?w.getOuterBBox().w*w.getOuterBBox().rscale/2:r/6;let x=0;for(const child of w.childNodes??[]){const b=child.getOuterBBox(),found=find(child,kind);if(found!==null)return x+b.L*b.rscale+found;x+=(b.L+b.w+b.R)*b.rscale;}return null;}
  if(type===3||type===4)return find(wrapper,type)??0;return 0;
 }
 class RulerRow extends SVGmrow{
  // SlashBox variation 6 keeps both LINE baselines. The diagonal grows
  // with the union of the slots (12 pt WMF: 123/384 and 189/588).
  inlineFraction(){
   const [a,b]=this.childNodes.map(c=>c.getOuterBBox()),r=nativeRatio(this.node);
   const h=Math.max(this.font.params.axis_height*r+r/2,a.h*a.rscale,b.h*b.rscale);
   const d=Math.max(r/4,a.d*a.rscale,b.d*b.rscale);
   const t=fractionQ(P32(12,r)??0),gap=Math.max(0,P(14,r)??0);
   const left=a.w*a.rscale+gap+t,right=left+Q((h+d)*.32);
   return {h,d,t,left,right,x:right+gap,w:right+gap+b.w*b.rscale};
  }
  primeGeometry(){
   const [base,mark]=this.childNodes.map(child=>child.getOuterBBox()),ratio=nativeRatio(this.node);
   // The original 12 pt Symbol prime in Identity′ starts 5.625 pt right
   // and 0.6875 pt above the italic y origin. Keep the base advance/ink
   // shoulder and scale that clearance, while honoring PrimeHeight changes.
   // G24 is truncated at Full, then scaled to the current slot. Apply
   // only its deviation from the factory 45% to the full-size mark.
   const size32=Math.trunc(full32*ratio),nominal=Math.trunc(Math.trunc(full32*.45)*size32/full32);
   const shoulder=.025*ratio;
   const subscript=this.node.parent?.kind==='msub'&&this.node.parent.childNodes[0]===this.node;
   const advance=base.w*base.rscale+shoulder;
   const letter=baseGlyph(this.node.childNodes[0]);
   const snap=glyphFace(letter)?.font==='Times New Roman'&&glyphFace(letter)?.style===0;
   const x=subscript?base.w*base.rscale:snap?Math.round(advance*64/ratio)*ratio/64:advance;
   const capHeight=(metric?.ascent??750)/1000*ratio;
   const y=(Math.round(size32*22/384)+(P32(24,ratio)??nominal)-nominal)/full32
    +Math.max(0,base.h*base.rscale-capHeight);
   return {base,mark,x,y};
  }
  barGeometry(){const bar=this.node.getProperty('elNativeBar');if(!bar)return null;const box=this.childNodes[0].getOuterBBox(),r=nativeRatio(this.node),t=Math.max(0,P(12,r)??.04),gap=P(23,r)??0;return {...bar,box,t,gap,top:Math.max(box.h*box.rscale,templateAscent*r),...lineEdges(this.childNodes[0],box)};}
  drawBar(parent,p){const svg=this.standardSVGnode(parent),base=this.childNodes[0];base.toSVG(svg);base.place(-p.left,0);for(let i=0;i<p.count;i++)this.adaptor.append(svg,this.svg('rect',{x:0,y:this.fixed(p.under?-p.box.d*p.box.rscale-p.gap-p.t-i*3*p.t:p.top+p.gap+i*3*p.t),width:this.fixed(p.width),height:this.fixed(p.t)}));}

  integralGeometry(){const flags=this.node.getProperty('elStretchIntegral');if(flags===undefined)return null;if(this.integralData)return this.integralData;const [body,lower,upper,...operators]=this.childNodes,b=body.getOuterBBox(),l=lower.getOuterBBox(),u=upper.getOuterBBox(),r=nativeRatio(this.node),target=(b.h+b.d)*b.rscale,axis=this.font.params.axis_height,items=[];let x=0,opTop=0,opBottom=0;
   const operatorRatio=this.node.getProperty('elOperatorRatio')??r,drawn=!!(flags&256);
   const stroke=Math.max(0,P(12,r)??.04),width=.4*operatorRatio;
   // A drawn integral's requested span is the pen centreline. Reserve
   // its round end caps once. An actual font supplies its own ink box.
   const height=Math.max(operatorRatio,target+2*Math.max(0,P(15,r)??0))+stroke;
   for(const [i,operator]of operators.entries()){
    if(drawn){
     const contour={width,top:axis+height/2,bottom:axis-height/2,hook:Math.min(.5*operatorRatio,height/3),tip:Math.min(.04*operatorRatio,width/8),stroke};
     const box={w:width,h:contour.top,d:-contour.bottom,rscale:1,L:0,R:0,contour};
     items.push([operator,x,0,true,1,box]);
     opTop=contour.top;opBottom=contour.bottom;
     x+=width*(i===operators.length-1?1:.7);
    }else{
     const box=operator.getOuterBBox(),leaf=firstGlyph(operator.node);
     const glyph=glyphFace(leaf)?.stixIntegral&&glyphMetrics(leaf);
     // Optical substitution for compound operators only. Keep the
     // upright STIX pen width and cap its display overshoot at half
     // a measured stem on each end of the Symbol-size cell.
     const stem=glyph?outlineWidthAt(glyph,(glyph.height-glyph.depth)/2)/1000:0;
     const extent=(box.h+box.d)*box.rscale;
     const sy=stem&&extent?Math.min(1,operatorRatio*(1+stem)/extent):1;
     const y=axis-(box.h-box.d)*box.rscale*sy/2;
     items.push([operator,x,y,true,sy,sy===1?undefined:{...box,h:box.h*sy,d:box.d*sy}]);
     opTop=Math.max(opTop,y+box.h*box.rscale*sy);
     opBottom=Math.min(opBottom,y-box.d*box.rscale*sy);
     x+=box.w*box.rscale;
    }
   }
   const opWidth=x,stacked=!!(flags&64),hasLower=!!(flags&16),hasUpper=!!(flags&32),lowerRatio=nativeRatio(lower.node),upperRatio=nativeRatio(upper.node),minGap=P(19,Math.min(lowerRatio,upperRatio))??0,lowerY=Math.min(opBottom-minGap-l.h*l.rscale,-(P(7,lowerRatio)??0)-l.h*l.rscale),upperY=Math.max(opTop+minGap+u.d*u.rscale,(P(6,upperRatio)??0)+u.d*u.rscale);let bodyX=opWidth+r/10;
   if(stacked){const span=Math.max(opWidth,hasLower?l.w*l.rscale:0,hasUpper?u.w*u.rscale:0),offset=(span-opWidth)/2;for(const item of items)item[1]+=offset;items.push([lower,(span-l.w*l.rscale)/2,lowerY,hasLower],[upper,(span-u.w*u.rscale)/2,upperY,hasUpper]);bodyX=span+r/10;}else {const lx=opWidth+(P(5,r)??0);items.push([lower,lx,Math.min(-(P(4,r)??0),opBottom+l.d*l.rscale),hasLower],[upper,lx,Math.max(P(3,r)??0,opTop-u.h*u.rscale),hasUpper]);bodyX=Math.max(opWidth,hasLower?lx+l.w*l.rscale:0,hasUpper?lx+u.w*u.rscale:0)+r/10;}
   const overlayRatio=operatorRatio,loop=flags&12;
   const code=loop===4?0xee10+(flags&3):loop===8?0xee01:0xee00;
   const overlay=loop?(overlays?.[code]??integralOverlays[code]):null;
   const overlayX=overlay?(opWidth-overlay.advance*overlayRatio/1000)/2+(stacked?(bodyX-r/10-opWidth)/2:0):0;
   // A leading italic descender may reach back across the side limit.
   // Keep the overlay centred on the operator when shifting the body.
   const lead=firstGlyph(body.node),left=glyphMetrics(lead)?.left??0;
   if(left<0){
    const limit=glyphMetrics(baseGlyph(lower.node));
    if(!stacked&&hasLower&&limit){
     // Use the actual baseline separation. The limit's top and the
     // integrand's descender need clearance only in shared ink bands.
     const unit=lowerRatio/1000,[,lx,ly]=items.find(([child])=>child===lower);
     bodyX+=unit*outlineLetterClearance(limit,glyphMetrics(lead),(bodyX-lx)/unit,nativeRatio(lead)/lowerRatio,-ly/unit);
    }else bodyX+=Math.max(0,-left*nativeRatio(lead)/1000-.04*r);
   }
   items.push([body,bodyX,0,!!b.w]);
   return this.integralData={items,overlay,overlayX,overlayY:axis-(overlay?.axis??410)*overlayRatio/1000,r:overlayRatio};
  }
  drawIntegralContour(parent,x,y,c){
   // Typeface 22 is a geometric template, not a font glyph. Its pen follows
   // Full size while hook width follows the independent variable-symbol size.
   // One continuous curve keeps the same stroke at every body height.
   const color=this.node.attributes.get('mathcolor')??'currentColor',group=this.adaptor.append(parent,this.svg('g',{transform:'translate('+this.fixed(x)+' '+this.fixed(y)+')','data-equation-integral-contour':'true'})),F=v=>this.fixed(v),mid=c.width/2,left=c.tip,right=c.width-c.tip,top=c.top-c.tip,bottom=c.bottom+c.tip;
   const path=`M${F(right)} ${F(top)}C${F(right)} ${F(c.top)} ${F(mid)} ${F(c.top)} ${F(mid)} ${F(c.top-c.hook)}L${F(mid)} ${F(c.bottom+c.hook)}C${F(mid)} ${F(c.bottom)} ${F(left)} ${F(c.bottom)} ${F(left)} ${F(bottom)}`;
   this.adaptor.append(group,this.svg('path',{d:path,fill:'none',stroke:color,'stroke-width':F(c.stroke),'stroke-linecap':'round','stroke-linejoin':'round'}));
   for(const [cx,cy]of [[right,top],[left,bottom]])this.adaptor.append(group,this.svg('path',{d:`M${F(cx-c.tip)} ${F(cy)}A${F(c.tip)} ${F(c.tip)} 0 1 1 ${F(cx+c.tip)} ${F(cy)}A${F(c.tip)} ${F(c.tip)} 0 1 1 ${F(cx-c.tip)} ${F(cy)}Z`,fill:color,stroke:'none'}));
  }
  drawIntegral(parent,p){
   const svg=this.standardSVGnode(parent);
   this.adaptor.setAttribute(svg,'data-equation-integral','true');
   for(const [child,x,y,visible,sy=1,box] of p.items)if(visible){
    if(box?.contour)this.drawIntegralContour(svg,x,y,box.contour);
    else if(sy===1){child.toSVG(svg);child.place(x,y);}
    else {
     const group=this.adaptor.append(svg,this.svg('g',{transform:'translate('+this.fixed(x)+' '+this.fixed(y)+') scale(1 '+sy+')'}));
     child.toSVG(group);child.place(0,0);
    }
   }
   if(p.overlay)this.adaptor.append(svg,this.svg('path',{d:p.overlay.path,transform:'translate('+this.fixed(p.overlayX)+' '+this.fixed(p.overlayY)+') scale('+p.r+')'}));
  }

  jstatGeometry(){if(!this.node.getProperty('elJstat'))return null;const box=this.childNodes[0].getOuterBBox(),r=nativeRatio(this.node),w=box.w*box.rscale,gap=P(19,r)??0;return {box,r,w,gap,h:box.h*box.rscale+gap+(jointGeometry.top-jointGeometry.bottom)*r/1000,shift:box.h*box.rscale+gap-jointGeometry.bottom*r/1000};}
  drawJstat(parent,p){const svg=this.standardSVGnode(parent),base=this.childNodes[0];base.toSVG(svg);base.place(0,0);const g=jointGeometry,W=g.width/1000,H=g.halfWidth/1000,path=(code,x,sx=p.r)=>this.adaptor.append(svg,this.svg('path',{d:jstat[code].path,transform:'translate('+this.fixed(x)+' '+this.fixed(p.shift)+') scale('+sx+' '+p.r+')'}));if(p.w<=W*p.r)path(60941,0,p.w/W);else {path(60942,0);path(60943,p.w-H*p.r);this.adaptor.append(svg,this.svg('rect',{x:this.fixed(H*p.r),y:this.fixed(p.shift+g.joinY*p.r/1000),width:this.fixed(p.w-W*p.r),height:this.fixed(g.stroke*p.r/1000)}));}}

  doubleGeometry(){const flags=this.node.getProperty('elDoubleArrow');if(flags===undefined)return null;if(this.doubleData)return this.doubleData;const [above,below,top,bottom]=this.childNodes,a=above.getOuterBBox(),b=below.getOuterBBox(),r=nativeRatio(this.node),spaceAdvance=functionFace?.glyphs?.[32]?.advance??250,base=Math.trunc(spaceAdvance*full32/1000),scaled=Math.trunc(base*Math.trunc(full32*r)/full32),ef5=Q((Math.trunc((G(17)??3200)*Math.trunc(scaled*4)/100)>>5)/(32*full)),w=Math.max(a.w*a.rscale,b.w*b.rscale)+2*ef5,tw=w-(flags&32?ef5:0),bw=w-(flags&16?ef5:0);
   const topCore=top.coreMO(),bottomCore=bottom.coreMO();topCore.canStretch(2);topCore.getStretchedVariant([tw]);bottomCore.canStretch(2);bottomCore.getStretchedVariant([bw]);top.invalidateBBox();bottom.invalidateBBox();const t=top.getOuterBBox(),d=bottom.getOuterBBox(),axis=this.font.params.axis_height,ty=axis+3*(t.h+t.d)*t.rscale/8-((flags&3)===2?-t.d:(t.h-t.d)/2)*t.rscale,by=axis-3*(d.h+d.d)*d.rscale/8-((flags&3)===2?d.h:(d.h-d.d)/2)*d.rscale,ay=Math.max(axis+3*(t.h+t.d)*t.rscale/8+(P(9,nativeRatio(above.node))??0),ty+t.h*t.rscale+(P(19,r)??0))+a.d*a.rscale,dy=Math.min(axis-3*(d.h+d.d)*d.rscale/8-(P(10,nativeRatio(below.node))??0),by-d.d*d.rscale-(P(19,r)??0))-b.h*b.rscale;
   return this.doubleData={w,items:[[above,(w-a.w*a.rscale)/2,ay,!!(flags&4)],[below,(w-b.w*b.rscale)/2,dy,!!(flags&8)],[top,(w-t.w*t.rscale)/2,ty,true],[bottom,(w-d.w*d.rscale)/2,by,true]]};
  }

  whiteGeometry(){const flags=this.node.getProperty('elWhiteFence');if(!flags)return null;const box=this.childNodes[0].getOuterBBox(),r=nativeRatio(this.node),w=(this.font.getChar('normal',0x5b)?.[2]??.278)*r,over=P(15,r)??0;return {flags,box,w,top:box.h*box.rscale+over,bottom:-box.d*box.rscale-over,t:Math.max(0,P(12,r)??.04)};}
  positions(){const tabs=this.node.getProperty('elRuler');if(!tabs)return null;let current=0;const result=[];for(let i=0;i<this.childNodes.length;i++){const child=this.childNodes[i],box=child.getOuterBBox();let x=current;if(i){const tab=tabs.positions.findIndex(p=>p>current*full*32+1e-7),position=tab<0?(Math.trunc(current*full*32/1152)+1)*1152:tabs.positions[tab],type=tab<0?0:tabs.types[tab];x=position/(32*full)-anchor(child,type);}result.push(x);current=Math.max(current,x+(box.L+box.w+box.R)*box.rscale);}return result;}
  computeBBox(bbox,recompute){
   if(this.node.getProperty('elInlineFraction')){
    const {h,d,w}=this.inlineFraction();
    Object.assign(bbox,{h,d,w});this.setChildPWidths(recompute);return;
   }
   if(this.node.getProperty('elNativePrime')){
    const {base,mark,x,y}=this.primeGeometry();bbox.empty();bbox.combine(base,0,0);bbox.combine(mark,x,y);bbox.clean();this.setChildPWidths(recompute);return;
   }
   const bar=this.barGeometry();if(bar){bbox.empty();bbox.append(bar.box);bbox.h=bar.top;bbox.w=bar.width;if(bar.under)bbox.d+=bar.gap+bar.t+(bar.count-1)*3*bar.t;else bbox.h+=bar.gap+bar.t+(bar.count-1)*3*bar.t;bbox.clean();this.setChildPWidths(recompute);return;}const integral=this.integralGeometry();if(integral){bbox.empty();for(const[child,x,y,visible,,custom]of integral.items)if(visible)bbox.combine(custom??child.getOuterBBox(),x,y);if(integral.overlay){bbox.h=Math.max(bbox.h,integral.overlayY+integral.overlay.bounds[3]*integral.r/1000);bbox.d=Math.max(bbox.d,-integral.overlayY-integral.overlay.bounds[1]*integral.r/1000);}bbox.clean();this.setChildPWidths(recompute);return;}const joint=this.jstatGeometry();if(joint){bbox.h=joint.h;bbox.d=joint.box.d*joint.box.rscale;bbox.w=joint.w;this.setChildPWidths(recompute);return;}const double=this.doubleGeometry();if(double){bbox.empty();for(const [child,x,y,visible]of double.items)if(visible)bbox.combine(child.getOuterBBox(),x,y);bbox.w=double.w;bbox.clean();this.setChildPWidths(recompute);return;}const white=this.whiteGeometry();if(white){bbox.h=white.top;bbox.d=-white.bottom;bbox.w=white.box.w*white.box.rscale+((white.flags&1?1:0)+(white.flags&2?1:0))*white.w;this.setChildPWidths(recompute);return;}const positions=this.positions();if(!positions)return super.computeBBox(bbox,recompute);bbox.empty();this.childNodes.forEach((child,i)=>bbox.combine(child.getOuterBBox(),positions[i],0));bbox.clean();this.setChildPWidths(recompute);
  }
  toSVG(parent){
   if(this.node.getProperty('elInlineFraction')){
    const {h,d,t,left,right,x}=this.inlineFraction(),svg=this.standardSVGnode(parent);
    const [a,b]=this.childNodes;
    a.toSVG(svg);a.place(0,0);b.toSVG(svg);b.place(x,0);
    this.adaptor.append(svg,this.svg('path',{fill:'none','stroke-width':this.fixed(t),
     d:'M'+this.fixed(right)+' '+this.fixed(h)+'L'+this.fixed(left)+' '+this.fixed(-d)}));
    return;
   }
   if(this.node.getProperty('elNativePrime')){
    const {x,y}=this.primeGeometry(),svg=this.standardSVGnode(parent),[base,mark]=this.childNodes;
    base.toSVG(svg);base.place(0,0);mark.toSVG(svg);mark.place(x,y);return;
   }
   const bar=this.barGeometry();if(bar)return this.drawBar(parent,bar);const integral=this.integralGeometry();if(integral)return this.drawIntegral(parent,integral);const joint=this.jstatGeometry();if(joint)return this.drawJstat(parent,joint);const double=this.doubleGeometry();if(double){const svg=this.standardSVGnode(parent);for(const [child,x,y,visible]of double.items)if(visible){child.toSVG(svg);child.place(x,y);}return;}const white=this.whiteGeometry();if(white){const svg=this.standardSVGnode(parent),base=this.childNodes[0],left=white.flags&1?white.w:0;base.toSVG(svg);base.place(left,0);const draw=(x,sign)=>{const t=white.t,top=white.top,bottom=white.bottom,w=white.w;for(const dx of [0,w/3])this.adaptor.append(svg,this.svg('rect',{x:this.fixed(x+sign*dx-(sign<0?t:0)),y:this.fixed(bottom),width:this.fixed(t),height:this.fixed(top-bottom)}));for(const y of [top-t,bottom])this.adaptor.append(svg,this.svg('rect',{x:this.fixed(sign>0?x:x-w+t),y:this.fixed(y),width:this.fixed(w),height:this.fixed(t)}));};if(white.flags&1)draw(0,1);if(white.flags&2)draw(left+white.box.w*white.box.rscale+white.w-white.t,-1);return;}const positions=this.positions();if(!positions)return super.toSVG(parent);const svg=this.standardSVGnode(parent);this.childNodes.forEach((child,i)=>{child.toSVG(svg);child.place(positions[i],0);});
  }
 }
 factory.setNodeClass('mfrac',Fraction);factory.setNodeClass('msqrt',rootClass(SVGmsqrt));factory.setNodeClass('mroot',rootClass(SVGmroot));factory.setNodeClass('mtable',Table);factory.setNodeClass('msub',scriptClass(SVGmsub));factory.setNodeClass('msup',scriptClass(SVGmsup));factory.setNodeClass('msubsup',scriptClass(SVGmsubsup));
 factory.setNodeClass('mover',markClass(SVGmover));factory.setNodeClass('munder',markClass(SVGmunder));factory.setNodeClass('munderover',markClass(SVGmunderover));
 factory.setNodeClass('mrow',RulerRow);
 // Horizontal ink in the parent's em, relative to the operand's origin.
 // Script widths can include positive bearings and italic correction.
 // Use the same offsets as SVG placement to find which stroke actually ends
 // the operand, including when the shorter script has the wider ink.
 function operandInk(wrapper){
  const {node}=wrapper,glyph=glyphMetrics(node),{rscale}=wrapper.getOuterBBox();
  if(glyph)return [glyph.left*rscale/1000,glyph.right*rscale/1000];
  if(node.kind==='mo'&&node.attributes.get('stretchy')&&node.attributes.get('fence'))
   return [0,wrapper.getOuterBBox().w*rscale];
  // A non-bevelled fraction with a visible rule has two known edges.
  if(node.kind==='mfrac'&&!node.attributes.get('bevelled')&&parseFloat(node.attributes.get('linethickness'))>0)
   return [0,wrapper.getOuterBBox().w*rscale];
  let offsets;
  if(node.kind==='msubsup'){
   const x=wrapper.getBaseWidth();
   offsets=[0,x,x+wrapper.getAdjustedIc()];
  }else if(node.kind==='msub'||node.kind==='msup'){
   offsets=[0,wrapper.getBaseWidth()+wrapper.getOffset()[0]];
  }else if(node.getProperty('elNativePrime')){
   offsets=[0,wrapper.primeGeometry().x];
  }else if(!['TeXAtom','inferredMrow','mrow','mstyle'].includes(node.kind)){
   return null;
  }
  let left=Infinity,right=-Infinity,x=0;
  for(const [i,child] of wrapper.childNodes.entries()){
   const box=child.getOuterBBox(),origin=offsets?.[i]??x+box.L*box.rscale;
   x+=(box.L+box.w+box.R)*box.rscale;
   if(!isSpacingAtom(child.node))continue;
   const ink=operandInk(child);
   if(!ink)return null;
   left=Math.min(left,origin+ink[0]);right=Math.max(right,origin+ink[1]);
  }
  return left<=right?[left*rscale,right*rscale]:null;
 }
 function isAlignedRightCell(node){
  let current=node.parent;
  while(current&&['TeXAtom','inferredMrow','mrow','mstyle'].includes(current.kind))current=current.parent;
  if(current?.kind!=='mtd')return false;
  const row=current.parent,table=row?.parent;
  return row?.kind==='mtr'&&table?.kind==='mtable'&&table.getProperty('elPile')&&row.childNodes.length===2&&row.childNodes[1]===current;
 }
 function balanceEqualities(row,indices){
  const atoms=row.childNodes.filter(child=>isSpacingAtom(child.node));
  const alignedRight=isAlignedRightCell(row.node);
  for(const i of indices){
   const eq=atoms[i],right=atoms[i+1],left=i?atoms[i-1]:null;
   const before=eq.node.getProperty('elGap'),after=right?.node.getProperty('elGap');
   if(alignedRight&&!(before>0)&&after>0&&(!left||!text(left.node).trim())){
    const eqInk=operandInk(eq),rightInk=operandInk(right);
    if(!eqInk||!rightInk)continue;
    const eqBox=eq.getOuterBBox(),rightBox=right.getOuterBBox();
    const lead=eqInk[0],trail=eqBox.w*eqBox.rscale-eqInk[1];
    const rightBlank=trail+rightInk[0];
    const gap=after*rightBox.rscale;
    const leftCell=row.parent?.parent?.childNodes?.[0]?.childNodes?.[0];
    const leftInk=leftCell?operandInk(leftCell):null;
    const leftBox=leftInk?leftCell.getOuterBBox():null;
    const leftTrail=leftBox?Math.max(0,leftBox.w*leftBox.rscale-leftInk[1]):0;
    const target=Math.max(rightBlank,leftInk?leftTrail+gap+lead:gap+(lead+trail)/4);
    right.bbox.L=(target-rightBlank)/rightBox.rscale;
    continue;
   }
   if(!left||!(before>0&&after>0))continue;
   const leftInk=operandInk(left),eqInk=operandInk(eq),rightInk=operandInk(right);
   if(!leftInk||!eqInk||!rightInk)continue; // Keep both table gaps when either edge is unknown.
   const leftBox=left.getOuterBBox(),eqBox=eq.getOuterBBox(),rightBox=right.getOuterBBox();
   const lead=eqInk[0],trail=eqBox.w*eqBox.rscale-eqInk[1];
   const leftBlank=leftBox.w*leftBox.rscale-leftInk[1]+lead,rightBlank=trail+rightInk[0];
   // With the thin preview outline the two bearings together are under
   // half the original pair. Retain a full average bearing for digits.
   // An elevated prime leaves a clear band at the relation's height.
   const gap=Math.max(before*eqBox.rscale,after*rightBox.rscale);
   const thin=glyphMetrics(eq.node)?.thinSymbolOperator;
   const shoulder=thin?symbolShoulder(left.node):0,closing=tokenClass(left.node,'right')===8;
   const clearance=templateEdge(left.node,true)?-gap/10:
    thin&&(left.node.getProperty('elNativePrime')||isRuleBox(left.node))?-gap/12:
    shoulder||closing?lead+trail:(lead+trail)/(thin?2:4);
   const target=Math.max(leftBlank,rightBlank,gap+clearance);
   const outer=closing?Math.max(0,leftBlank-lead):shoulder;
   eq.bbox.L=(target+outer-leftBlank)/eqBox.rscale;
   right.bbox.L=(target-rightBlank)/rightBox.rscale;
  }
 }
 // Native boundary spacing is supplied for every atom, not only MathML mo.
 for(const kind of factory.getKinds()){
  const Base=factory.getNodeClass(kind);
  factory.setNodeClass(kind,class extends withNudge(Base,()=>full){
   getSpace(){
    const gap=this.node.getProperty('elGap');
    if(gap===undefined)super.getSpace();else {this.bbox.L=gap;this.bbox.R=0;}
   }
   computeBBox(bbox,recompute){
    const equalities=this.node.getProperty('elNumericEquals');
    if(equalities)balanceEqualities(this,equalities);
    super.computeBBox(bbox,recompute);
    bbox.w+=this.node.getProperty('elCharWidth')??0;
    const clearance=this.node.getProperty('elLetterClearance');
    if(clearance!==undefined)bbox.w+=clearance-bbox.ic;
   }
  });
 }
 function operandEnd(node){
  while(['mstyle','inferredMrow','mrow','TeXAtom'].includes(node.kind)&&node.childNodes.length)node=node.childNodes.at(-1);
  return node;
 }
 const scriptBase=node=>baseGlyph(scriptNode(node)?node.childNodes[0]:node);
 // As for the substitute capitals, leave half a thin space before a
 // fence. A projecting swash or a simple side script already provides it.
 function euclidFenceGap(previous){
  const tail=operandEnd(previous);
  if(scriptNode(tail)&&glyphMetrics(baseGlyph(tail.childNodes[1])))return false;
  const base=scriptNode(tail)||tail.kind==='munder'?tail.childNodes[0]:tail;
  const letter=glyphMetrics(baseGlyph(base));
  return /^EuclidMath(One|Two)$/.test(letter?.postscript)&&letter.right<=letter.advance;
 }
 // Template fences bound a separate line. Keep this outer spacing
 // independent of G29 and of the selected STIX optical variant.
 function openingGap(previous,child,before,r,script,gap){
  if(before===10&&/^[∑∏]/.test(text(previous))){
   const tail=operandEnd(previous);
   return gap+spaceEm(7,r)+(scriptNode(tail)?P(5,r)??0:0);
  }
  if([3,4].includes(before)&&/^[∑∏]/.test(text(previous)))return spaceEm(2,r);
  if(![1,2,3,8].includes(before))return gap;
  const base=scriptBase(previous),face=glyphFace(base),glyph=glyphMetrics(previous);
  // The prime already has a right bearing. A template opening after
  // an italic variable needs MinGap plus the original opening bearing
  // (1/24 em), since our STIX parenthesis starts at its ink edge.
  if(before===2&&previous.getProperty('elNativePrime')&&(face?.style&2)&&text(child).startsWith('('))
   return Math.max(0,P(19,r)??0)+r/24;
  // A plain function and a single letter argument share EF01.
  if(before===3&&!/[′″‴]/.test(text(previous))&&/^[(].[)]$/u.test(text(child)))return 0;
  const trail=glyph?Math.max(0,glyph.advance-glyph.right)*nativeRatio(previous)/1000:0;
  const thin=spaceEm(7,r);
  gap=Math.max(0,spaceEm(2,r)-trail);
  if(scriptNode(previous)){
   const slot=previous.childNodes[1],first=firstGlyph(slot);
   gap+=P(5,r)??0;
   if(!script&&before===2){
    // A script followed by another box reserves its outside
    // shoulder. In scripts, that clearance is already part of G5.
    const single=first&&first===baseGlyph(slot),projecting=glyphFace(first)?.syntheticItalic;
    const left=glyphMetrics(base)?.left??0;
    const slanted=face?.style===2||base.kind==='mover'&&base.attributes.get('accent');
    const lower=previous.kind==='msub'&&(single&&slanted||projecting)&&!(left>0&&projecting);
    const raised=previous.kind==='msup'&&projecting&&/^[a-z]$/.test(text(base));
    if(lower||/^[A-Z]+$/.test(text(slot)))gap+=thin;
    if(previous.kind==='msup')gap+=thin/3;
    if(previous.kind==='msup'&&single&&projecting&&glyphMetrics(first)?.postscript==='SymbolMT'&&slanted&&!raised)gap+=thin/2;
    if(raised)gap+=glyphMetrics(first)?.postscript==='SymbolMT'?thin*2/3:thin;
    if(previous.kind==='msub'&&single&&face?.syntheticItalic&&projecting)
     gap+=Math.min(thin*1.5,Math.max(0,left-25)*r/125);
    if(previous.kind==='msup'&&projecting&&!single)gap+=thin/2;
   }
  }else if(glyph?.left<0)gap+=thin/2;
  else if(face?.syntheticItalic&&glyph?.depth>100)gap+=thin;
  return gap;
 }
 // A variable can meet an operator, a script or a rule box. Keep
 // the italic shoulder separate from explicit MTEF space records.
 function variableGap(previous,child,before,r,script,gap){
  if(!previous)return gap;
  const base=scriptBase(child),face=glyphFace(base);
  if(text(previous)==='*'&&glyphFace(previous)===functionFace&&scriptNode(child))
   return Math.max(gap,spaceEm(2,r));
  if(before===3&&scriptNode(previous)&&!isBigOpNode(previous))return gap+spaceEm(7,r);
  if(before===3&&face?.syntheticItalic&&scriptNode(child))return Math.max(0,gap-spaceEm(7,r));
  if(script)return gap;
  if(before===10&&isRuleBox(previous)&&scriptNode(child))return face?.mathCapital?gap:gap+spaceEm(2,r);
  // MathJax wraps an entire operator and its operand in one style.
  // The next atom sees the tail of that operand, not a second operator.
  if(before===10&&previous.kind==='mstyle'&&/^[∑∏]/.test(text(previous))){
   const tail=operandEnd(previous);
   if(fixedBar(tail)||scriptNode(tail)&&!isBigOpNode(tail))return 0;
  }
  if(before===8&&templateEdge(previous,true)&&(face?.syntheticItalic||base?.kind==='mover'))return gap+spaceEm(7,r);
  if(before!==2)return gap;
  const prev=scriptBase(previous);
  if(scriptNode(previous)&&text(prev)==='∇')return Math.max(gap,spaceEm(2,r));
  if(previous.kind==='msup'&&glyphFace(prev)?.syntheticItalic&&face?.style===2)
   return Math.max(0,gap-spaceEm(2,r));
  if(face?.font==='Times New Roman'&&glyphFace(previous)?.syntheticItalic&&glyphMetrics(previous)?.depth>100&&
     glyphMetrics(base)?.left<100)
   return gap+spaceEm(7,r);
  if(face?.font==='Times New Roman'&&glyphMetrics(base)?.left<0){
   if(scriptNode(previous)&&glyphFace(prev)?.font==='Symbol')return gap+spaceEm(2,r);
   if(glyphFace(previous)?.syntheticItalic)return gap+spaceEm(7,r);
  }
  return gap;
 }
 // Native spaced boundaries meet the visible symbol edges. Conditional
 // bars have a fixed advance, even when the right operand is a script.
 function relationGap(node,children,i,before,after,r,gap){
  const child=children[i],previous=children[i-1],prior=children[i-2];
  const left=glyphMetrics(previous),right=glyphMetrics(child),unit=r/1000;
  const trail=left?Math.max(0,left.advance-left.right):0;
  const cell=node.parent?.kind==='mtd'&&node.parent.parent?.parent;
  const centered=cell&&!cell.getProperty('elPile')&&node.parent.attributes.get('columnalign')==='center';
  const relation=centered?/^[<>≤≥∈∉∼]$/:/^[<>∈∉∼]$/;
  if(after===6&&right){
   if(fixedBar(child)&&templateEdge(node)){
    const compound=scriptNode(previous)&&!glyphMetrics(baseGlyph(previous.childNodes.at(-1)));
    if(left||previous.getProperty('elNativePrime')||compound)
     gap-=right.left*unit*(compound ? .5 : 1);
   }else if(relation.test(text(child)))gap-=(right.left+trail)*unit;
   else if(before===8&&left&&isRuleBox(children[i+1]))gap-=trail*unit;
  }
  if(before===6&&left){
   const op=text(previous),base=scriptBase(child),lead=glyphMetrics(base);
   if(fixedBar(previous)&&(scriptNode(child)||child.getProperty('elNativePrime')||right&&templateEdge(node))){
    // A slanted script needs clearance at the bar's upper end.
    const inset=(lead?.left??0)*(glyphFace(base)?.syntheticItalic&&lead?.left>0 ? .5 : 1);
    gap-=(left.left+inset)*unit;
   }else if(relation.test(op)){
    gap-=(trail+(right?.left??0))*unit;
    if(op==='∼'&&scriptNode(child)&&glyphFace(scriptBase(child))?.syntheticItalic&&!scriptNode(prior))
     gap-=spaceEm(2,r);
   }else if(op==='→'&&templateEdge(child))gap-=trail*unit;
   if(right?.left>0&&glyphFace(child)?.syntheticItalic&&(op!=='='||scriptNode(prior)))gap-=right.left*unit;
   if(op==='='&&templateEdge(child))gap-=(P(19,r)??0);
   if(op==='='&&after===7&&casesTable(child)){
    gap-=(P(19,r)??0)/2;
    if(prior&&left.postscript==='SymbolMT'&&tokenClass(prior,'right')===8)gap-=trail*unit;
   }
   if(op==='='&&isAlignedRightCell(node)&&right?.left<0)gap-=right.left*unit;
   if(isRuleBox(child)&&glyphMetrics(prior)&&tokenClass(prior,'right')===8)gap-=(P(19,r)??0)/2;
  }
  return Math.max(0,gap);
 }
 const postFilter=({data})=>{
  data.root.walkTree(node=>{
   if(node.kind==='mspace'){
    const control=node.getProperty('elNativeSpace');
    if(control)node.attributes.set('width',spaceEm(control.ef,control.ratio)+'em');
   }
   if(node.kind==='mo'){
    node.attributes.set('lspace','0em');node.attributes.set('rspace','0em');
    if(isInvisibleOperator(node))node.setProperty('elGap',0);
    // Keep non-native stretchy/accent operators (fences, arrows, hats) sized
    // to their native parent ratio now that containers stay at scriptlevel=0.
    if(!node.getProperty('equationNativeSize')&&node.parent){
     let parentRatio=nativeRatio(node.parent);
     if(node.attributes.get('stretchy')&&node.attributes.get('fence')){
      // The opening mo has no native SIZE. Use the body glyph instead
      // and suppress TeX's additional script multiplier. A Subsymbol
      // begins a Script line but its own enlarged glyph is not the line.
      const glyph=firstGlyph(node.parent),logical=glyph?.getProperty('elLogicalSize');
      if(logical===0||logical===1||logical===2||logical===4){
       parentRatio=logical===4?nativeDimension32(prefs.sizes[1],full32)/full32:nativeRatio(glyph);
       node.attributes.set('scriptlevel',0);
      }
     }
     if(parentRatio&&parentRatio!==1)node.attributes.set('mathsize',parentRatio+'em');
    }
   }
   if(node.kind==='mfrac'&&!node.attributes.get('bevelled')){
    const fullRule=node.getProperty('elFractionFull');
    const thick=G((fullRule??!inScript(node))?12:13);
    if(thick!==undefined)node.attributes.set('linethickness',fractionQ(thick)+'em');
   }
   if(node.kind==='menclose'){const notation=node.attributes.get('notation')??'',strike=/strike/.test(notation);node.attributes.set('data-thickness',Math.max(0,P(strike?26:25)??.04)+'em');node.attributes.set('data-padding',Math.max(0,P(20)??.1)+'em');}
   if(node.kind==='mtable')node.setProperty('useHeight',false);
   if(node.kind==='mrow'||node.kind==='inferredMrow'){
    const children=[],explicitBefore=new Set();
    for(const item of node.childNodes){
     if(isSpacingAtom(item))children.push(item);
     else if(item.getProperty('elNativeSpace'))explicitBefore.add(children.length);
    }
    const leftClasses=children.map(c=>tokenClass(c,'left')),rightClasses=children.map(c=>tokenClass(c,'right'));
    const numericEquals=[];
    for(let i=0;i<leftClasses.length;i++){
     if(leftClasses[i]!==5)continue;
     // Between two absolute values the binary sign sees a closing
     // and an opening delimiter. Each inner edge still spaces as a bar.
     if(fixedBar(children[i-1])&&fixedBar(children[i+1])){
      rightClasses[i-1]=8;leftClasses[i+1]=7;
     }
     if(!i||[4,5,6,7,9].includes(rightClasses[i-1])||[6,8,9].includes(leftClasses[i+1]))leftClasses[i]=rightClasses[i]=4;
    }
    children.forEach((child,i)=>{
     const rawRatio=nativeRatio(child),previous=children[i-1],previousGlyph=glyphMetrics(previous),glyph=glyphMetrics(child);
     const ratio=isBigOpNode(child)&&previous&&!isBigOpNode(previous)?nativeRatio(previous):isBigOpNode(child)?Math.min(1,rawRatio):rawRatio;
     const script=inScript(child);
     let gap=i?boundaryGap(rightClasses[i-1],leftClasses[i],ratio,script):0;
     const before=rightClasses[i-1],after=leftClasses[i];
     if(after===7&&templateEdge(child))gap=openingGap(previous,child,before,ratio,script,gap);
     // A fixed Function-face parenthesis gets no template bearings,
     // but it still has to clear the script just before it.
     else if(after===7&&before===2&&previous.kind==='msup'&&scriptNode(children[i+1])&&glyphFace(child)===functionFace)gap=spaceEm(2,ratio);
     else if(after===8&&before===2&&previous.kind==='msub'&&glyphFace(child)===functionFace)gap=P(5,ratio)??0;
     if(before===8&&templateEdge(previous,true)&&[1,2,9].includes(after)){
      const lead=glyphMetrics(scriptBase(child));
      gap=Math.max(0,spaceEm(2,ratio)+spaceEm(7,ratio)/2-(lead?.left??0)*ratio/1000);
     }
     // 67bb7b..67bc04 and 684720: a forced EF01 is G19 measured
     // between ink edges. Never consume an explicit native space.
     if(!script&&!explicitBefore.has(i)&&previousGlyph&&glyph&&glyphFace(previous)!==glyphFace(child)){
      const blank=Math.max(0,previousGlyph.advance-previousGlyph.right)*nativeRatio(previous)/1000+glyph.left*ratio/1000;
      if(!gap){
       const minimum=(G(19)??0)/full32;
       const product=before===1&&after===2||before===2&&after===1;
       const leading=before===7&&after===2&&!fixedBar(previous)&&glyph.left<0;
       // Closing punctuation can share the previous positive bearing.
       // At an opening, keep the shoulder of a projecting italic.
       if(before===1&&after===8||before===2&&after===9&&(glyphFace(previous).style&2))
        gap=minimum-blank;
       else if(before===2&&after===7&&previousGlyph.right>previousGlyph.advance)gap=minimum;
       else if(product||leading||before===2&&after===7){
        // Keep MinGap inside a tight function argument. It cannot
        // become a space between the function name and the opening.
        const argument=leading&&rightClasses[i-2]===3;
        gap=Math.max(argument?minimum:0,minimum-blank);
       }
      }
      // AMS/Calligraphic substitute glyphs have their own side bearings.
      if(gap>0&&before===9&&glyphFace(child)?.mathCapital)gap=Math.max(0,gap-blank);
     }
     // Function followed by an opening delimiter is EF01. A following
     // variable still uses EF02; a native space remains a separate atom.
     if(before===3&&after===7&&previous.kind==='msup'&&!isBigOpNode(previous))
      gap=P(19,ratio)??0;
     // Space after a superscript belongs to the following boundary, not
     // to the trailing edge of a formula or a matrix cell.
     const numeric=!script&&leftClasses[i]===6&&text(child)==='='&&children[i+1]&&(rightClasses[i-1]===1||leftClasses[i+1]===1);
     if(!numeric&&!script&&gap&&['msup','msubsup'].includes(previous?.kind)&&glyphMetrics(baseGlyph(previous.childNodes[0]))&&!isBigOpNode(previous)&&[5,6].includes(leftClasses[i])){
      // Treat the script shoulder as a minimum optical clearance.
      // Enlarged operator spacing already supplies some of that space.
      const upper=previous.childNodes.at(-1);
      const paired=previous.kind==='msubsup'&&after===6;
      const shoulder=spaceEm(after===5?3:4,ratio)+(paired?boundaryGap(2,3,ratio):
       tokenClass(upper)===2?0:boundaryGap(2,3,nativeRatio(upper)));
      gap=Math.max(gap,shoulder);
     }
     // Ensure a leading italic descender (e.g. f after \iint_D) clears the
     // preceding integral limit cleanly without clipping into it.
     const prevBase=['msub','msup','msubsup','munder','mover','munderover'].includes(previous?.kind)?previous.childNodes?.[0]:previous;
     if(i&&[3,4].includes(rightClasses[i-1])&&glyphFace(baseGlyph(prevBase))?.stixIntegral){
      const leadGlyph=glyphMetrics(firstGlyph(child));
      if(leadGlyph&&leadGlyph.left<0){
       const overhang=-leadGlyph.left/1000*ratio;
       gap=rightClasses[i-1]===4?gap+overhang:Math.max(gap,overhang+.06*ratio);
      }
     }
     if(after===7&&previous&&(glyphFace(previous)?.mathCapital||euclidFenceGap(previous)))gap+=ratio/12;
     if(after===2)gap=variableGap(previous,child,before,ratio,script,gap);
     // Across math families the synthetic Greek slant has no kerning
     // pair. Preserve its unoccupied shoulder before a swash or relation.
     if(!script&&previousGlyph?.postscript==='SymbolMT'&&
        (glyph?.postscript==='EuclidMathOne'||glyph?.postscript==='MT-Extra'&&after===6&&previousGlyph.right<=previousGlyph.advance))
      gap+=symbolShoulder(previous);
     if(after===9&&scriptNode(previous)&&nativeRatio(previous)===ratio){
      const slot=previous.childNodes.at(-1);
      if(!/\d$/.test(text(slot))||baseGlyph(slot).kind==='mn')gap+=P(5,ratio)??0;
     }
     if(numeric&&!explicitBefore.has(i)&&!explicitBefore.has(i+1)&&(previous||isAlignedRightCell(node)))numericEquals.push(i);
     // A conditional bar has two operands. A negative left bearing on
     // the second operand must not consume the relation's right gap.
     if(fixedBar(previous)&&i>=2&&[1,2,8,10].includes(rightClasses[i-2])&&glyph?.left<0)gap-=glyph.left*ratio/1000;
     const unary=rightClasses[i-1]===4&&/^[+−\-±∓]$/.test(text(previous));
     const product=leftClasses[i]===5&&/^[×⋅·∗]$/.test(text(child))||rightClasses[i-1]===5&&/^[×⋅·∗]$/.test(text(previous));
     // 67b490/67bbe5: a spaced boundary uses the two facing ink edges.
     // Include the operand's trailing bearing before a binary operator
     // leading into a rule box. A product must only be adjusted once.
     const ruleBoundary=after===5&&isRuleBox(children[i+1])||before===5&&isRuleBox(child);
     const binary=after===5&&/^[+−-]$/.test(text(child))||before===5&&/^[+−-]$/.test(text(previous));
     const equality=after===6&&text(child)==='='||before===6&&text(previous)==='=';
     if(!script&&gap>0&&(unary||product||ruleBoundary||binary||equality&&!numeric&&numericEquals.at(-1)!==i-1)){
      // Keep the original Symbol cell between tabular digits. At a rule
      // or other optical boundary, measure the replacement ink itself.
      const numericProduct=product&&(after===5?before===1&&leftClasses[i+1]===1:after===1&&rightClasses[i-2]===1);
      const right=numericProduct?previousGlyph?.symbolRight??previousGlyph?.right:previousGlyph?.right;
      const prevTrail=previousGlyph&&before!==8?Math.max(0,previousGlyph.advance-right)/1000*nativeRatio(previous):0;
      const scripted=binary&&['msup','msub','msubsup'].includes(child.kind);
      const lead=scripted?glyphMetrics(baseGlyph(child.childNodes[0])):glyph;
      // A low italic tail (notably f) can tuck under the operator. A
      // script box must clear the full projected base. Fixed bars already
      // have their own centred slot, independent of the font's bearings.
      const halfGap=Math.max(0,P(19,ratio)??0)/2;
      const minimum=scripted?-Infinity:binary?-halfGap:0;
      // A digit that already shares its advance with the next close
      // must not lose the same space again at its left.
      const sharedDigit=after===1&&leftClasses[i+1]===8&&!children[i+1].attributes.get('stretchy');
      const left=numericProduct?lead?.symbolLeft??lead?.left:lead?.left;
      const curLead=lead&&!fixedBar(child)&&!sharedDigit?Math.max(minimum,left*ratio/1000):0;
      const blank=scripted&&curLead<0?curLead:prevTrail+curLead;
      const optical=!unary&&!product&&!ruleBoundary&&!fixedBar(previous)&&!fixedBar(child)&&after!==4&&
       (before===5?!!lead||after===3:!!previousGlyph||previous?.kind==='msup'||after===6);
      const uprightGreek=after===2&&glyphFace(child)?.font==='Symbol'&&!glyphFace(child).style;
      const allowance=optical?Math.min(Math.max(0,blank),scripted||uprightGreek?halfGap/2:halfGap):0;
      gap=Math.max(0,gap-blank+allowance);
      // Retain the small trailing bearing of a real Monotype sign.
      // Numeric equalities balance both edges later in balanceEqualities.
      if(previousGlyph?.postscript==='SymbolMT'&&previousGlyph.thinSymbolOperator&&
         (before===5&&binary&&!ruleBoundary||before===6&&equality))gap+=prevTrail;
      if(optical&&glyph?.thinSymbolOperator&&rightClasses[i-2]!==2)gap+=Math.max(0,symbolShoulder(previous)-allowance);
      // MT Extra F067 is a wide dot. G19 is the clearance between
      // ink edges here, independent of the much smaller STIX dot.
      if(product&&(after===5?glyph:previousGlyph)?.postscript==='MT-Extra'&&text(after===5?child:previous)==='⋅')
       gap=Math.max(0,(P(19,ratio)??0)-blank);
      if(unary&&previousGlyph?.thinSymbolOperator)gap=Math.max(0,gap-halfGap);
     }
     // The short MT Extra tilde leaves a thin space to the next
     // script or slanted letter. Explicit MTEF spaces still win below.
     if(before===6&&previousGlyph?.postscript==='MT-Extra'&&text(previous)==='∼'&&
        (script||glyphFace(child)?.syntheticItalic))gap+=spaceEm(7,ratio);
     if(script&&unary&&after===1)gap=0;
     if(script&&text(child)==="'"&&scriptNode(previous))gap+=P(5,ratio)??0;
     if(script&&after===2&&fixedBar(previous)&&previousGlyph&&glyph)
      gap=Math.max(0,gap-(previousGlyph.left+glyph.left)*ratio/1000);
     if(script&&after===1&&before===5&&glyph)gap=Math.max(0,gap-Math.min(spaceEm(7,ratio),glyph.left*ratio/1000));
     if(script&&before===1&&after===2&&glyph?.left<0&&previousGlyph&&glyphFace(previous)!==glyphFace(child))
      gap=Math.max(gap,(P(19,ratio)??0)-glyph.left*ratio/1000);
     if(rightClasses[i]===2&&leftClasses[i+1]===2&&glyph){
      const next=children[i+1],nextLetter=baseGlyph(['msub','msup','msubsup'].includes(next.kind)?next.childNodes[0]:next);
      const nextGlyph=glyphMetrics(nextLetter);
      if(nextGlyph){
       const nextRatio=nativeRatio(nextLetter),gapAfter=boundaryGap(2,2,nextRatio);
       const advance=glyph.advance+1000*(gapAfter+(P(18,ratio)??0))/ratio;
       let clearance=outlineLetterClearance(glyph,nextGlyph,advance,nextRatio/ratio);
       // Use half the physical italic overhang as a minimum shoulder.
       // A synthetic shear has no matching italic advance table.
       const face=glyphFace(child);
       if(!script&&face===glyphFace(nextLetter)&&(face.style&2)&&!face.syntheticItalic&&(glyph.right-glyph.advance)*ratio/1000>(P(19,ratio)??0))
        clearance=Math.max(clearance,(glyph.right-glyph.advance)/2);
       // Preserve the compact advance for same-face letters and primes.
       // Across faces or before scripts only widen a colliding pair.
       const compact=(nextLetter===next||next.getProperty('elNativePrime'))&&ratio===nextRatio&&glyphFace(child)===glyphFace(nextLetter);
       if(compact||clearance>Math.max(0,glyph.right-glyph.advance))child.setProperty('elLetterClearance',clearance/1000);
      }
     }
     // P and boundaryGap already return parent em. Only the glyph itself
     // carries a MathJax scale, so undo it once for these local lengths.
     const scale=child.getProperty('equationNativeSize')??1;
     if(!script&&gap>0){
      if(before===6||after===6)gap=relationGap(node,children,i,before,after,ratio,gap);
      const sign=before===5?previous:child;
      if(product&&text(sign)==='⋅'&&glyphFace(sign)?.font==='STIX Two Math')
       gap=Math.max(0,gap-(P(19,ratio)??0));
      if(after===4&&/^[+−]$/.test(text(child))&&leftClasses[i+1]===6)gap=P(19,ratio)??gap;
      if(binary&&(text(child)==='⋯'||text(previous)==='⋯'))gap=Math.max(0,gap-spaceEm(7,ratio)/2);
      if(before===5&&text(previous)==='−'&&glyphFace(children[i-2])?.syntheticItalic)
       gap=Math.max(0,gap-symbolShoulder(child));
      if(binary&&before===5&&after===1&&leftClasses[i+1]===8&&children[i+1].attributes.get('stretchy'))
       gap=Math.max(0,gap-(P(19,ratio)??0));
      if(before===9&&[1,2].includes(after)&&glyph?.left>0&&!glyphFace(child)?.mathCapital&&text(previous)===',')
       gap=Math.max(0,gap-glyph.left*ratio/1000);
     }
     // A face-24 space is itself a token (67bc0f). Adjacent atoms do
     // not also receive an automatic table gap through that space.
     child.setProperty('elGap',explicitBefore.has(i)?0:gap/scale);
     if(glyph){
      let width=(P(18,rawRatio)??0)/scale;
      // Preserve the Symbol slot in scripts and unary prefixes. Enlarging
      // either would offset every character in a run such as -2x.
      if((script||after===4)&&glyph.symbolAdvance!==undefined)width+=(glyph.symbolAdvance-glyph.advance)/1000;
      // A final tabular digit or Function-face ')' has no following
      // character to take its advance. Keep trailing spaces and G18.
      const terminal=after===1&&before===6||after===8&&before===2&&text(child)===')'&&glyphFace(child)===functionFace;
      if(terminal&&i===children.length-1&&node.childNodes.at(-1)===child&&!explicitBefore.has(i))
       width-=Math.max(0,glyph.advance-glyph.right)/1000;
      if(width)child.setProperty('elCharWidth',width);
     }
    });
    if(numericEquals.length)node.setProperty('elNumericEquals',numericEquals);
   }
  });
 };
 function clear(){
  prefs=nativeFaces=overlays=space=functionFace=metric=null;
  factory.jax=null;
 }
 function configure(preferences,size,faces,{functionFace:explicitFunctionFace,symbolFace:explicitSymbolFace,overlays:extraMarks,hasMatrix}={}){
  overlays=extraMarks;
  prefs=preferences;
  full=size;
  nativeFaces=faces;
  full32=Math.trunc(full*32);
  space=prefs.spaces;
  dimensions.length=0;
  // Function Full probes include style: Variable Italic often appears first
  // with the same family and must not replace Function Regular metrics.
  const functionStyle=prefs?.styles[1];
  functionFace=explicitFunctionFace??nativeFaces.find(f=>f.font===functionStyle?.font&&f.style===functionStyle?.style);
  metric=functionFace?.metrics??nativeFaces[0]?.metrics;
  // CoreText CTFontGetAscent includes WinAscent internal leading (e.g. +107/1000
  // on Times New Roman). Strip internal leading to match Windows GDI LineBox M0.
  const rawAscent=metric?.ascent??750,rawDescent=metric?.descent??250;
  typoAscent=rawAscent-Math.max(0,rawAscent+rawDescent-1000);
  M0=(metric?.capHeight?Math.min(typoAscent,Math.max(metric.capHeight*1.12,typoAscent*.94)):typoAscent)/1000;
  M1=rawDescent/1000;
  // LINE slots (fractions, roots, bars and scripts) have a minimum ascent
  // even for lowercase ink. Snap the Full probe before scaling a slot.
  templateAscent=Math.ceil(typoAscent*full/1000)/full;
  const symbolGlyphs=(explicitSymbolFace??nativeFaces.find(f=>f.font===prefs.styles[5]?.font&&f.style===prefs.styles[5]?.style))?.glyphs;
  // GDI places the rule at 1/4 em. SymbolMT's outline centre is
  // slightly higher, so use the line axis without moving the '=' ink.
  const eqGlyph=symbolGlyphs?.[61];
  const axis=(eqGlyph?.postscript==='SymbolMT'&&eqGlyph.thinSymbolOperator||eqGlyph?.postscript==='Symbol'&&prefs.styles[5].style===0&&prefs.styles[5].font==='Symbol'&&hasMatrix) ? .25 :
   eqGlyph?(eqGlyph.height+(eqGlyph.bottom??-eqGlyph.depth))/2000:undefined;
  return {factory,postFilter,spacing:{get:G,em:P},lineMinAscent:M0,fontParameters:{axis_height:axis,x_height:metric?.xHeight?metric.xHeight/1000:undefined,extra_ic:0,scriptspace:0,big_op_spacing5:0,sup1:P(3),sup2:P(3),sup3:P(3),sub1:P(4),sub2:P(4),num1:P(9),num2:P(9),num3:P(9),denom1:P(10),denom2:P(10),big_op_spacing1:P(23),big_op_spacing2:P(23),big_op_spacing3:P(6),big_op_spacing4:P(7)}};
 }
 return {configure,clear};
}
