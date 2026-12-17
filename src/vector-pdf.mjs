import {createRequire} from 'node:module';
import {ByteCache} from './preview-images.mjs';

const identity=[1,0,0,1,0,0];
function multiply(a,b){return [a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]];}
const numbers=s=>(s.match(/[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?/gi)||[]).map(Number);
function transform(text){
 if(!text)return identity;
 let result=identity;
 for(const match of text.matchAll(/(translate|scale|matrix)\(([^)]*)\)/g)){
  const v=numbers(match[2]);let m;
  if(match[1]==='translate'&&v.length>=1&&v.length<=2)m=[1,0,0,1,v[0],v[1]||0];
  else if(match[1]==='scale'&&v.length>=1&&v.length<=2)m=[v[0],0,0,v[1]??v[0],0,0];
  else if(match[1]==='matrix'&&v.length===6)m=v;
  else throw Error('Unsupported vector transform');
  result=multiply(result,m);
 }
 if(text.replace(/(translate|scale|matrix)\([^)]*\)/g,'').trim())throw Error('Unsupported vector transform');
 return result;
}

// Endpoint ellipse parameters to cubic segments, at most a quarter turn each.
// Radii correction and sweep/large-arc choices follow SVG's endpoint geometry.
function arcCommands(x,y,rx,ry,rotation,large,sweep,x2,y2){
 if(![0,1].includes(large)||![0,1].includes(sweep)||rx<0||ry<0)throw Error('Invalid vector arc');
 if(!rx||!ry||x===x2&&y===y2)return [{op:'L',values:[x2,y2]}];
 const angle=rotation*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle),dx=(x-x2)/2,dy=(y-y2)/2,xp=c*dx+s*dy,yp=-s*dx+c*dy;
 const lambda=xp*xp/(rx*rx)+yp*yp/(ry*ry);if(lambda>1){rx*=Math.sqrt(lambda);ry*=Math.sqrt(lambda);}
 const denominator=rx*rx*yp*yp+ry*ry*xp*xp,factor=(large===sweep?-1:1)*Math.sqrt(Math.max(0,(rx*rx*ry*ry-denominator)/denominator)),cxp=factor*rx*yp/ry,cyp=-factor*ry*xp/rx,cx=c*cxp-s*cyp+(x+x2)/2,cy=s*cxp+c*cyp+(y+y2)/2;
 const ux=(xp-cxp)/rx,uy=(yp-cyp)/ry,vx=(-xp-cxp)/rx,vy=(-yp-cyp)/ry;let start=Math.atan2(uy,ux),delta=Math.atan2(ux*vy-uy*vx,ux*vx+uy*vy);if(!sweep&&delta>0)delta-=2*Math.PI;if(sweep&&delta<0)delta+=2*Math.PI;
 const count=Math.ceil(Math.abs(delta)/(Math.PI/2)),step=delta/count,out=[],point=t=>[cx+c*rx*Math.cos(t)-s*ry*Math.sin(t),cy+s*rx*Math.cos(t)+c*ry*Math.sin(t)],derivative=t=>[-c*rx*Math.sin(t)-s*ry*Math.cos(t),-s*rx*Math.sin(t)+c*ry*Math.cos(t)];
 for(let i=0;i<count;i++){const end=start+step,a=point(start),b=point(end),da=derivative(start),db=derivative(end),k=4/3*Math.tan(step/4);out.push({op:'C',values:[a[0]+k*da[0],a[1]+k*da[1],b[0]-k*db[0],b[1]-k*db[1],...b]});start=end;}out.at(-1).values.splice(4,2,x2,y2);return out;
}

// Normalize the closed outline vocabulary emitted by CoreText and MathJax.
// Unsupported commands fail instead of silently dropping visible strokes.
export function outlineCommands(data){
 const tokens=data.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?/gi)||[];
 if(data.replace(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?|[\s,]/gi,''))throw Error('Invalid vector path');
 let i=0,command,x=0,y=0,sx=0,sy=0,controlX,controlY,previous='';const out=[];
 const count={M:2,L:2,H:1,V:1,Q:4,T:2,C:6,S:4,A:7};
 while(i<tokens.length){
  if(/^[a-z]$/i.test(tokens[i]))command=tokens[i++];
  if(!command)throw Error('Missing vector path command');
  const op=command.toUpperCase(),relative=command!==op;
  if(op==='Z'){out.push({op:'Z',values:[]});x=sx;y=sy;previous=op;command=null;continue;}
  const n=count[op];if(!n||i+n>tokens.length)throw Error('Unsupported vector path command '+op);
  const v=new Array(n);
  for(let j=0;j<n;j++){
   const value=Number(tokens[i++]);
   if(!Number.isFinite(value))throw Error('Invalid vector coordinates');
   v[j]=value;
  }
  const dx=relative?x:0,dy=relative?y:0;
  if(op==='A'){const x2=v[5]+dx,y2=v[6]+dy;out.push(...arcCommands(x,y,...v.slice(0,5),x2,y2));x=x2;y=y2;previous=op;continue;}
  // Keep one fixed-size coordinate array for the common M/L/Q/C paths.
  let values=v,kind=op;
  if(op==='H'){values=[v[0]+dx,y];kind='L';}
  else if(op==='V'){values=[x,v[0]+dy];kind='L';}
  else if(op==='T'){
   const reflect=previous==='Q'||previous==='T';
   values=[reflect?2*x-controlX:x,reflect?2*y-controlY:y,v[0]+dx,v[1]+dy];kind='Q';
  }else if(op==='S'){
   const reflect=previous==='C'||previous==='S';
   values=[reflect?2*x-controlX:x,reflect?2*y-controlY:y,v[0]+dx,v[1]+dy,v[2]+dx,v[3]+dy];kind='C';
  }else for(let j=0;j<n;j+=2){values[j]+=dx;values[j+1]+=dy;}
  const end=values.length-2;
  x=values[end];y=values[end+1];
  if(op==='M'){sx=x;sy=y;command=relative?'l':'L';}
  if(kind==='Q'||kind==='C'){controlX=values[end-2];controlY=values[end-1];}
  out.push({op:kind,values});previous=op;
 }
 return out;
}

function rectangleCommands(element,attr){
 const coordinate=name=>Number(attr(element,name)||0);
 const x=coordinate('x'),y=coordinate('y'),w=coordinate('width'),h=coordinate('height');
 const radiusX=attr(element,'rx')!==null?coordinate('rx'):undefined;
 const radiusY=attr(element,'ry')!==null?coordinate('ry'):undefined;
 const rawRx=radiusX??radiusY??0,rawRy=radiusY??radiusX??0;
 if(![x,y,w,h,rawRx,rawRy].every(Number.isFinite)||Math.min(w,h,rawRx,rawRy)<0)throw Error('Invalid vector rectangle');
 const rx=Math.min(rawRx,w/2),ry=Math.min(rawRy,h/2);
 if(!rx||!ry)return outlineCommands(`M${x} ${y}h${w}v${h}h${-w}Z`);
 const right=x+w,bottom=y+h,corner=`A${rx} ${ry} 0 0 1 `;
 return outlineCommands(`M${x+rx} ${y}H${right-rx}`
  +`${corner}${right} ${y+ry}V${bottom-ry}`
  +`${corner}${right-rx} ${bottom}H${x+rx}`
  +`${corner}${x} ${bottom-ry}V${y+ry}`
  +`${corner}${x+rx} ${y}Z`);
}

function strokeMargins({matrix:[a,b,c,d],commands,strokeWidth,lineCap,lineJoin}){
 const radius=strokeWidth/2;
 // A single segment (e.g. a matrix divider) has no join. Project the
 // normal and cap in local coordinates before applying the SVG transform.
 if(commands.length===2&&commands[0].op==='M'&&commands[1].op==='L'){
  const [x,y]=commands[0].values,[u,v]=commands[1].values,length=Math.hypot(u-x,v-y);
  const tx=length?(u-x)/length:1,ty=length?(v-y)/length:0;
  const extent=(p,q)=>radius*(lineCap==='round'?Math.hypot(p,q):
   Math.abs(q*tx-p*ty)+(lineCap==='square'?Math.abs(p*tx+q*ty):0));
  return [extent(a,c),extent(b,d)];
 }
 const margin=radius*Math.max(Math.hypot(a,b),Math.hypot(c,d))*(lineJoin==='miter'?10:1);
 return [margin,margin];
}

// Keep the same de Casteljau evaluation order as the SVG path math.
// Work in transformed coordinates so shear and rotation retain their
// extrema, without constructing arrays for each point and subdivision.
function quadratic(p,q,r,t){
 const u=1-t;
 return u*(u*p+t*q)+t*(u*q+t*r);
}
function cubic(p,q,r,s,t){
 const u=1-t,m=u*q+t*r;
 return u*(u*(u*p+t*q)+t*m)+t*(u*m+t*(u*r+t*s));
}
function transformedPathBounds({matrix:[a,b,c,d,e,f],commands}){
 let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity,drawn=false;
 let x=0,y=0,startX=0,startY=0,endX,endY,qx,qy,rx,ry;
 function include(px,py){
  left=Math.min(left,px);top=Math.min(top,py);
  right=Math.max(right,px);bottom=Math.max(bottom,py);
 }
 function quadraticExtremum(p,q,r){
  const denominator=p-2*q+r;
  if(!denominator)return;
  const t=(p-q)/denominator;
  if(t>0&&t<1)include(quadratic(x,qx,endX,t),quadratic(y,qy,endY,t));
 }
 function cubicPoint(t){
  if(t>0&&t<1)include(cubic(x,qx,rx,endX,t),cubic(y,qy,ry,endY,t));
 }
 function cubicExtrema(p,q,r,s){
  const k=-p+3*q-3*r+s,m=2*(p-2*q+r),n=q-p;
  if(Math.abs(k)<1e-12){if(m)cubicPoint(-n/m);return;}
  const discriminant=m*m-4*k*n;
  if(discriminant>=0){
   const root=Math.sqrt(discriminant);
   cubicPoint((-m+root)/(2*k));cubicPoint((-m-root)/(2*k));
  }
 }
 for(const {op,values:v} of commands){
  const n=v.length;
  endX=op==='Z'?startX:a*v[n-2]+c*v[n-1]+e;
  endY=op==='Z'?startY:b*v[n-2]+d*v[n-1]+f;
  if(op==='M'){x=startX=endX;y=startY=endY;continue;}
  drawn=true;
  include(x,y);include(endX,endY);
  if(op==='Q'||op==='C'){
   qx=a*v[0]+c*v[1]+e;qy=b*v[0]+d*v[1]+f;
   if(op==='Q'){
    quadraticExtremum(x,qx,endX);quadraticExtremum(y,qy,endY);
   }else{
    rx=a*v[2]+c*v[3]+e;ry=b*v[2]+d*v[3]+f;
    cubicExtrema(x,qx,rx,endX);cubicExtrema(y,qy,ry,endY);
   }
  }
  x=endX;y=endY;
 }
 return drawn?[left,top,right,bottom]:null;
}

/** Drawn bounds in SVG viewBox coordinates, including transformed curves.
 * Keep advances/empty template slots separately in the caller's layout box. */
export function vectorInkBounds({vector}){
 let bounds=null;
 const merge=(a,b)=>a?[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3])]:b;
 const point=([a,b,c,d,e,f],x,y)=>[a*x+c*y+e,b*x+d*y+f];
 for(const item of vector){
  const stroked=item.stroke!=='none'&&item.strokeWidth>0;if(item.fill==='none'&&!stroked)continue;
  let box=transformedPathBounds(item);
  if(!box)continue;
  if(stroked){const [mx,my]=strokeMargins(item);box=[box[0]-mx,box[1]-my,box[2]+mx,box[3]+my];}
  for(const clip of item.clips??[]){const [x,y,w,h]=clip.rect,corners=[[x,y],[x+w,y],[x,y+h],[x+w,y+h]].map(([cx,cy])=>point(clip.matrix,cx,cy)),cb=corners.reduce((b,[cx,cy])=>merge(b,[cx,cy,cx,cy]),null);box=[Math.max(box[0],cb[0]),Math.max(box[1],cb[1]),Math.min(box[2],cb[2]),Math.min(box[3],cb[3])];}
  if(box[0]<=box[2]&&box[1]<=box[3])bounds=merge(bounds,box);
 }
 return bounds;
}

function validateViewBox(view){
 if(view.length!==4||view[2]<=0||view[3]<=0||!view.every(Number.isFinite))throw Error('Invalid vector viewBox');
}

function validateVectorDocument(svg){
 if(typeof svg!=='string'||svg.length>24_000_000||/<!DOCTYPE|<!ENTITY/i.test(svg))throw Error('Invalid vector document');
}

// MathJax already built an SVG tree. Traverse its LiteElements directly;
// externally supplied SVG always goes through the XML parser. Both paths
// use the same reference, geometry and expansion checks.
const xmlTree={
 tag:el=>el.nodeType===1?el.tagName:null,
 attr:(el,key)=>el.getAttribute(key),
 children:el=>el.childNodes,
};
const nativeTree={
 tag:el=>el.kind==='#text'||el.kind==='#comment'?null:el.kind,
 attr:(el,key)=>Object.hasOwn(el.attributes,key)?el.attributes[key]:null,
 children:el=>el.children,
};
let xmlParser;
export function parseVectorSvg(svg,{sharePaths=false}={}){
 validateVectorDocument(svg);
 // Native-only workers never need the XML parser.
 if(!xmlParser){
  const {DOMParser}=createRequire(import.meta.url)('@xmldom/xmldom');
  xmlParser=new DOMParser({locator:false});
 }
 const {documentElement}=xmlParser.parseFromString(svg,'image/svg+xml');
 return resolveVector(documentElement,xmlTree,sharePaths);
}

export function parseNativeVector(root,svg){
 validateVectorDocument(svg);
 return resolveVector(root,nativeTree,true);
}

// Local SVG IDs restart for each formula and may refer to other fonts.
// Cache only immutable normalized commands by their complete path data.
// The estimate includes command objects, array capacity and coordinates.
const nativePaths=new ByteCache(256,2*1024*1024);
function nativeCommands(data){
 const cached=nativePaths.get(data);
 if(cached)return cached;
 const commands=outlineCommands(data);
 for(const command of commands){
  if(!command.values.every(Number.isFinite))throw Error('Invalid vector geometry');
  Object.freeze(command.values);
  Object.freeze(command);
 }
 Object.freeze(commands);
 // Detach substring keys from any larger font-helper response.
 const bytes=128+384*commands.length;
 if(bytes+2*data.length<=nativePaths.maxBytes)nativePaths.set(Buffer.from(data).toString(),commands,bytes);
 return commands;
}

// Root padding and page fitting only change the viewport. Resolve nested
// viewports, references and paint once, without retaining any DOM nodes.
const localReference=/^#[^\s#]+$/;
function resolveVector(root,tree,sharePaths){
 const {tag,attr,children}=tree;
 if(tag(root)!=='svg')throw Error('Invalid vector viewBox');
 const view=numbers(attr(root,'viewBox')||'');
 validateViewBox(view);
 const vector=[],glyphIds=new Map(),ids=new Map();let visits=0,nodes=0;
 // Private render requests can share a definition's normalized path across
 // <use> elements. Public vectorPdfRequest results remain independently editable.
 const paths=sharePaths?new Map():null;
 function index(el){
  if(!tag(el))return;
  if(++nodes>200000)throw Error('Vector reference expansion exceeds limit');
  // Check both attributes, even on unused definitions and shadowed links.
  const href=attr(el,'href'),xlink=attr(el,'xlink:href');
  if((href&&!localReference.test(href))||(xlink&&!localReference.test(xlink)))throw Error('External or invalid vector reference');
  const id=attr(el,'id');
  if(id){if(ids.has(id))throw Error('Duplicate vector reference');ids.set(id,el);}
  for(const child of children(el))index(child);
 }
 index(root);
 function visit(el,parent,fill,stroke,strokeWidth,clips=[],references=[]){
  const name=tag(el);
  if(!name)return;
  if(++visits>200000||references.length>64)throw Error('Vector reference expansion exceeds limit');
  if(name==='defs')return;
  let matrix=multiply(parent,transform(attr(el,'transform')||''));
  if(name==='svg'&&el!==root){
   const v=numbers(attr(el,'viewBox')||''),x=Number(attr(el,'x')||0),y=Number(attr(el,'y')||0),w=Number(attr(el,'width')),h=Number(attr(el,'height'));
   if(v.length!==4||![x,y,w,h,...v].every(Number.isFinite)||w<=0||h<=0||v[2]<=0||v[3]<=0)throw Error('Invalid nested vector viewport');
   clips=[...clips,{matrix,rect:[x,y,w,h]}];
   const aspect=attr(el,'preserveAspectRatio')||'xMidYMid meet';let sx=w/v[2],sy=h/v[3],dx=0,dy=0;
   if(aspect!=='none'){
    if(aspect!=='xMidYMid meet')throw Error('Unsupported nested vector alignment');
    sx=sy=Math.min(sx,sy);dx=(w-v[2]*sx)/2;dy=(h-v[3]*sy)/2;
   }
   matrix=multiply(matrix,[sx,0,0,sy,x+dx-v[0]*sx,y+dy-v[1]*sy]);
  }
  const style=attr(el,'style');
  const styles=style?Object.fromEntries(style.split(';').filter(s=>s.includes(':')).map(s=>s.split(':').map(v=>v.trim()))):null;
  fill=styles?.fill||attr(el,'fill')||fill;
  stroke=styles?.stroke||attr(el,'stroke')||stroke;
  const width=styles?.['stroke-width']??attr(el,'stroke-width');
  if(width!==null)strokeWidth=Number(width);
  if(name==='use'){
   const href=attr(el,'href')||attr(el,'xlink:href');
   if(!href)throw Error('External or invalid vector reference');
   const id=href.slice(1),target=ids.get(id);if(!target)throw Error('Missing vector reference');if(references.includes(id))throw Error('Cyclic vector reference');
   const x=Number(attr(el,'x')||0),y=Number(attr(el,'y')||0);if(![x,y].every(Number.isFinite))throw Error('Invalid vector reference position');
   visit(target,multiply(matrix,[1,0,0,1,x,y]),fill,stroke,strokeWidth,clips,[...references,id]);return;
  }
  const color=c=>c==='currentColor'?'#000000':c;
  if(['path','rect','line','polyline','polygon'].includes(name)){
   let commands;
   if(name==='path'){
    commands=paths?.get(el);
    if(!commands){
     const data=attr(el,'d');
     if(data===null)throw Error('Invalid vector path');
     commands=tree===nativeTree?nativeCommands(data):outlineCommands(data);
     paths?.set(el,commands);
    }
   }
   else if(name==='line'){const p=['x1','y1','x2','y2'].map(k=>Number(attr(el,k)||0));commands=outlineCommands(`M${p[0]} ${p[1]}L${p[2]} ${p[3]}`);}
   else if(name==='polyline'||name==='polygon'){const p=numbers(attr(el,'points')||'');if(p.length<4||p.length%2)throw Error('Invalid vector polygon');commands=outlineCommands('M'+p.slice(0,2).join(' ')+'L'+p.slice(2).join(' ')+(name==='polygon'?'Z':''));}
   else commands=rectangleCommands(el,attr);
   if(!matrix.every(Number.isFinite)||!Number.isFinite(strokeWidth)||
      ((tree!==nativeTree||name!=='path')&&!commands.every(c=>c.values.every(Number.isFinite))))throw Error('Invalid vector geometry');
   if(name==='path'&&commands.length===0)return;
   const resolvedFill=color(fill),resolvedStroke=color(stroke);
   if(name==='path'&&resolvedFill!=='none'&&(resolvedStroke==='none'||strokeWidth===0)){
    const match=/^MJX-\d+-(el\d+-[0-9A-F]+)$/.exec(attr(el,'id')||'');
    if(match)glyphIds.set(vector.length,match[1]);
   }
   if(vector.length>=50000)throw Error('Invalid vector outline count');
   vector.push({matrix,commands,fill:resolvedFill,stroke:resolvedStroke,strokeWidth,clips,lineCap:attr(el,'stroke-linecap')||'butt',lineJoin:attr(el,'stroke-linejoin')||'miter'});
  }else if(!['svg','g','title','desc'].includes(name))throw Error('Unsupported vector element '+name);
  for(const child of children(el))visit(child,matrix,fill,stroke,strokeWidth,clips,references);
 }
 visit(root,identity,'#000000','none',0);
 if(!vector.length)throw Error('Invalid vector outline count');
 return {vector,viewBox:view,glyphIds};
}

function validateDimensions(width,height){
 if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)throw Error('Invalid vector output dimensions');
 if(width>10000||height>10000)throw Error('Formula exceeds the 10,000 pt image/PDF size limit; add line breaks or reduce the font size.');
}

export function vectorRequestForViewport(outlines,width,height,{viewBox=outlines.viewBox,textGlyphs}={}){
 validateDimensions(width,height);
 validateViewBox(viewBox);
 // A glyph eligible at preview size can become too small after Word fitting.
 // Never attach glyphs to the shared paths used for ink measurement or PNG.
 let vector=outlines.vector;
 if(textGlyphs&&outlines.glyphIds.size){
  const sx=width/viewBox[2],sy=-height/viewBox[3];
  vector=vector.slice();
  for(const [index,id] of outlines.glyphIds){
   const glyph=textGlyphs.get(id);
   if(!glyph)continue;
   const {matrix}=vector[index];
   const a0=sx*matrix[0],b0=sy*matrix[1],c0=sx*matrix[2],d0=sy*matrix[3],det=a0*d0-b0*c0,fontSize=1000*Math.hypot(c0,d0);
   if(det>0&&Number.isFinite(fontSize)&&fontSize>=1&&fontSize<=1000)vector[index]={...vector[index],glyph};
  }
 }
 return {vector,viewBox,width,height};
}

export function vectorPdfRequest(svg,width,height,{textGlyphs}={}){
 validateDimensions(width,height);
 return vectorRequestForViewport(parseVectorSvg(svg),width,height,{textGlyphs});
}
