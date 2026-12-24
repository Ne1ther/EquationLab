/** Closed radical in em, y down. The native renderer supplies the WMF grid
 * (32 units/pt). MathLive keeps its fractional CSS dimensions and appends
 * the rest of the rule at the right edge of the delimiter box. */
export function radicalContour({width,height,stemWidth,rule,unitsPerEm}) {
 const scale=unitsPerEm??1000;
 if(![width,height,stemWidth,rule,scale].every(Number.isFinite)||width<=0||height<=0||stemWidth<=0||rule<0||rule>=height||scale<=0)throw Error('Invalid radical dimensions');
 // Retain the editor's size labels without switching outlines at a threshold.
 const normalized=height/(stemWidth/1.056),size=normalized<=1.12?'main':normalized<=1.5?'size1':normalized<=2.1?'size2':normalized<=2.7?'size3':normalized<=3.3?'size4':'tall';
 const end=width*scale,h=height*scale,bar=rule*scale;
 // Leave room for the outside edge of the upstroke even in a stem-only
 // MathLive box. A very large custom pen must fit inside the hook.
 const span=stemWidth*scale,t=Math.min(bar||1,span/8,end/9,h/5);
 const w=Math.min(span,end-t);
 // Keep a hairline on the stem when the rule rounds to zero. Rounding
 // both edges of a one- or two-unit pen can make the hook cross itself.
 const snap=unitsPerEm&&t>=3,round=x=>snap?Math.round(x):x;
 const floor=x=>snap?Math.floor(x):x,ceil=x=>snap?Math.ceil(x):x;

 // MathType 7.8 WMF polygons put the nib and shoulder at 67% and 60%
 // of the height. The heel spans one rule, centred under the inner apex.
 const tip=ceil(.67*h),shoulder=.23*w,heel=floor(.55*w);
 const apex=heel+floor(t/2),rise=round(h*t/(w-2*t/3));
 // Project the narrow return of the hook along its normal. The descending
 // wedge is thicker at the shoulder. These proportions are estimates from
 // 12 pt polygons at different heights with the same 5% stroke setting.
 const slope=.07*h/shoulder,normal=Math.hypot(1,slope),nib=.65*t/normal;
 const innerX=round(shoulder-1.1*t),innerY=round(.60*h+t*(1.1*slope+.60*normal));
 // Intersect the parallel outside edge with the underside of the rule.
 const lean=(w-heel)/h,join=w+floor(t/(Math.hypot(1,lean)+lean));
 const points=[
  [0,tip],[round(shoulder),ceil(.60*h)],[apex,h-rise],
  [w,0],[end,0],[end,bar],[join,bar],
  [heel+t,h],[heel,h],[innerX,innerY],[round(nib*slope),tip+round(nib)]
 ];
 const d='M'+points.map(([x,y])=>x+' '+y).join('L')+'Z';
 return {d,scaleX:1/scale,scaleY:1/scale,size,rule,width,height,stemWidth};
}
