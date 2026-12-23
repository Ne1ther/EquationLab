import {ByteCache} from './preview-images.mjs';
import {outlineCommands} from './vector-pdf.mjs';

// CoreText returns glyph paths in units of 1/1000 em. Each occupied strip
// bounds the horizontal ink in that strip, including curved extrema.
const band = 2;
const tolerance = 0.25;
// Small clearance beyond the computed outlines for SVG placement rounding
// and antialiasing where two high strokes nearly touch.
const inkMargin = 3;
const glyphProfiles = new ByteCache(512, 2 * 1024 * 1024);
// Pack adjacent strips as [left, right] pairs. Allocate only pages crossed
// by ink, so a detached accent or a negative descender needs no zero padding.
// Float64 preserves the original JS coordinates. NaN marks an empty strip.
const stripsPerPage = 64;
const maxPages = 128; // 16 em of ink in 1000-unit coordinates

function splitCurve(points) {
 const left=[points[0]],right=[points.at(-1)];
 while(points.length>1){
  points=points.slice(1).map(([x,y],i)=>[(x+points[i][0])/2,(y+points[i][1])/2]);
  left.push(points[0]);right.unshift(points.at(-1));
 }
 return [left,right];
}

function inkProfile(glyph) {
 if(!glyph.path)return null;
 const cached=glyphProfiles.get(glyph.path);
 if(cached!==undefined)return cached;
 const profile=new Map();
 let oversized=false;
 function record(minY,maxY,extent){
  const first=Math.floor(minY/band),last=Math.floor(maxY/band);
  if(!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||last-first>=maxPages*stripsPerPage){
   oversized=true;return;
  }
  for(let strip=first;strip<=last;strip++){
   const page=Math.floor(strip/stripsPerPage),at=2*(strip-page*stripsPerPage);
   let edges=profile.get(page);
   if(!edges){
    if(profile.size>=maxPages){oversized=true;return;}
    edges=new Float64Array(2*stripsPerPage).fill(NaN);
    profile.set(page,edges);
   }
   const [left,right]=extent(strip*band);
   if(Number.isNaN(edges[at])||left<edges[at])edges[at]=left;
   if(Number.isNaN(edges[at+1])||right>edges[at+1])edges[at+1]=right;
  }
 }
 function line(a,b,error=0){
  const [x1,y1]=a,[x2,y2]=b,dy=y2-y1;
  const clamp=value=>Math.max(0,Math.min(1,value));
  record(Math.min(y1,y2)-error,Math.max(y1,y2)+error,y=>{
   const x=dy?x1+(x2-x1)*clamp((y-error-y1)/dy):x1;
   const xEnd=dy?x1+(x2-x1)*clamp((y+band+error-y1)/dy):x2;
   return [Math.min(x,xEnd)-error,Math.max(x,xEnd)+error];
  });
 }
 function curve(points,depth=0){
  if(oversized)return;
  const a=points[0],b=points.at(-1),degree=points.length-1;
  // De Casteljau's convex-hull property bounds the deviation from the
  // parameter-matched chord by the deviations of the control points.
  if(points.every((p,i)=>p.every((v,axis)=>Math.abs(v-a[axis]-(b[axis]-a[axis])*i/degree)<=tolerance))){line(a,b,tolerance);return;}
  if(depth>=12){
   const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
   record(Math.min(...ys),Math.max(...ys),()=>[Math.min(...xs),Math.max(...xs)]);return;
  }
  for(const half of splitCurve(points))curve(half,depth+1);
 }
 let current,start;
 for(const {op,values} of outlineCommands(glyph.path)){
  const points=[];for(let i=0;i<values.length;i+=2)points.push(values.slice(i,i+2));
  if(op==='M'){current=start=points[0];continue;}
  if(op==='Z')points.push(start);
  if(op==='Q'||op==='C')curve([current,...points]);else line(current,points[0]);
  // Use the conservative glyph bounds for pathological outlines, never
  // a partial profile that could let two strokes overlap.
  if(oversized){glyphProfiles.set(glyph.path,null,0);return null;}
  current=points.at(-1);
 }
 glyphProfiles.set(glyph.path,profile,128+profile.size*(128+2*stripsPerPage*8));
 return profile;
}

// advance and rise are in the first glyph's 1000-unit em. A script has
// its own scale and baseline, but can reuse the same cached ink profile.
export function outlineLetterClearance(glyph,nextGlyph,advance,scale=1,rise=0){
 // Bearings already separate most pairs. Y-strip bounds allow the slanted
 // portions of two outlines to share x extents while preserving clear ink.
 const excess=glyph.right+inkMargin-advance-nextGlyph.left*scale;
 if(excess<=0)return 0;
 const first=inkProfile(glyph),second=inkProfile(nextGlyph);
 if(!first?.size||!second?.size)return excess;
 let clearance=0;
 for(const [page,edges] of second)for(let at=0;at<edges.length;at+=2){
  const left=edges[at];
  if(Number.isNaN(left))continue;
  const strip=page*stripsPerPage+at/2;
  // Compare every base strip touched by the transformed strip, including
  // both neighbours when a fractional baseline straddles a boundary.
  const start=Math.floor(strip*scale+rise/band),end=Math.ceil((strip+1)*scale+rise/band);
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end-start>maxPages*stripsPerPage)return excess;
  for(let i=start;i<end;i++){
   const index=Math.floor(i/stripsPerPage);
   const right=first.get(index)?.[2*(i-index*stripsPerPage)+1];
   if(Number.isFinite(right))clearance=Math.max(clearance,right-left*scale+inkMargin-advance);
  }
 }
 return clearance;
}

/** Rightmost ink extent of a base glyph up to maxY (in 1000-unit em coords),
 * used to tuck subscripts cleanly beneath italic overhangs and integral stems
 * without letting strokes collide. */
export function outlineRightBelow(glyph,maxY){
 const profile=inkProfile(glyph);
 if(!profile?.size)return glyph.right;
 const limit=Math.floor(maxY/band);
 let right=-Infinity;
 for(const [page,edges] of profile){
  const last=Math.min(stripsPerPage-1,limit-page*stripsPerPage);
  for(let at=1;at<=2*last+1;at+=2)if(edges[at]>right)right=edges[at];
 }
 return Number.isFinite(right)?right:glyph.right;
}

// Horizontal ink width at a single ordinate, in the glyph's 1000-unit em.
// For a single upright integral the centre band contains only its stem.
export function outlineWidthAt(glyph,y){
 const strip=Math.floor(y/band),page=Math.floor(strip/stripsPerPage);
 const edges=inkProfile(glyph)?.get(page),at=2*(strip-page*stripsPerPage);
 const width=edges?.[at+1]-edges?.[at];
 return Number.isFinite(width)?width:0;
}
