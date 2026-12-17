// Display-only sizing. Native equation point sizes and export data are unchanged.
(() => {
 const minimum=50,maximum=100,pixelsPerPercent=.29;
 function fittedZoom(width,height,contentWidth,contentHeight,current){
  if(contentWidth<=0||contentHeight<=0)return maximum;
  return Math.max(minimum,Math.min(maximum,Math.floor(Math.min(width/contentWidth,height/contentHeight)*current)));
 }
 window.equationFitZoom=fittedZoom;
 window.createEquationViewport=(field,{getZoom,onScaleChange})=>{
  const wrap=field.closest('.math-wrap'),rail=wrap.parentElement.querySelector('.equation-scrollbar');let effectiveZoom=maximum,frame=null,content=null,lastRailHidden=null,lastRailWidth='';
  const emptyHint=wrap.parentElement.querySelector('.editor-empty-hint');
  const verticalPadding=style=>parseFloat(style.paddingTop)+parseFloat(style.paddingBottom);
  function apply(zoom){
   if(zoom===effectiveZoom)return;
   effectiveZoom=zoom;field.style.setProperty('--formula-size',zoom*pixelsPerPercent+'px');onScaleChange();
  }
  function mirrorScroll(){
   if(content&&!rail.hidden&&Math.abs(rail.scrollLeft-content.scrollLeft)>.5)rail.scrollLeft=content.scrollLeft;
  }
  function syncRail(){
   if(!content)return;
   const overflow=Math.max(0,content.scrollWidth-content.clientWidth);
   const hide=overflow<2;
   if(hide!==lastRailHidden){rail.hidden=hide;lastRailHidden=hide;}
   if(!hide){
    const width=(rail.clientWidth+overflow)+'px';
    if(width!==lastRailWidth){rail.firstElementChild.style.width=width;lastRailWidth=width;}
    mirrorScroll();
   }
  }
  rail.addEventListener('scroll',()=>{if(content&&Math.abs(content.scrollLeft-rail.scrollLeft)>.5)content.scrollLeft=rail.scrollLeft;},{passive:true});
  wrap.addEventListener('click',event=>{if(event.target===wrap&&!field.readOnly)field.focus();});
  wrap.addEventListener('wheel',event=>{
   const delta=event.deltaX||(event.shiftKey?event.deltaY:0);
   if(content&&delta&&content.scrollWidth>content.clientWidth){content.scrollLeft+=delta;event.preventDefault();}
  },{passive:false});
  function measure(){
    const hasFormula=!!field.value.trim();
    if(emptyHint&&emptyHint.hidden!==(field.readOnly||hasFormula))emptyHint.hidden=field.readOnly||hasFormula;
    const nextContent=field.shadowRoot?.querySelector('[part=content]');
    if(nextContent!==content){
     content?.removeEventListener?.('scroll',mirrorScroll);
     content=nextContent;content?.addEventListener('scroll',mirrorScroll,{passive:true});
    }
    const selected=getZoom();if(selected){apply(selected);syncRail();return;}
    const base=content?.querySelector('.ML__base');
    if(!content||!base||!hasFormula){apply(maximum);syncRail();return;}
    // Measure at a fixed font size so em padding and subpixel rounding
    // cannot feed the last applied zoom back into the next fit.
    const adjusted=effectiveZoom!==maximum,property='--formula-size';
    const previous=adjusted?field.style.getPropertyValue(property):'';
    if(adjusted)field.style.setProperty(property,maximum*pixelsPerPercent+'px');
    let zoom,measured=false;
    try{
     const box=base.getBoundingClientRect();
     const width=Math.max(1,content.clientWidth-12);
     const height=Math.max(1,wrap.clientHeight-verticalPadding(getComputedStyle(wrap))-verticalPadding(getComputedStyle(field))-12);
     const style=getComputedStyle(content);
     zoom=fittedZoom(width,height,box.width+parseFloat(style.paddingLeft)+parseFloat(style.paddingRight),box.height+verticalPadding(style),maximum);
     measured=true;
    }finally{
     // Restore before the frame is drawn if measurement failed or zoom is unchanged.
     if(adjusted&&(!measured||zoom===effectiveZoom)){
      if(previous)field.style.setProperty(property,previous);
      else field.style.removeProperty(property);
     }
    }
    if(adjusted&&zoom===maximum&&effectiveZoom!==maximum){
     effectiveZoom=maximum;onScaleChange();
    }else apply(zoom);
    syncRail();
  }
  function refresh(){
   if(frame!==null)return;
   frame=requestAnimationFrame(()=>{frame=null;measure();});
  }
  function reveal(){
   if(!window.editorIsComposing?.())window.flushEquationMathfieldRender?.(field);
   if(frame!==null)cancelAnimationFrame(frame);
   frame=null;
   measure();
  }
  // WebKit can pause its process while the retained native window is hidden.
  // Re-measure after the page or app becomes visible again; this only updates
  // display sizing and the scrollbar, never the MathLive value or selection.
  window.addEventListener('pageshow',reveal);
  window.addEventListener('resize',refresh);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)reveal();});
  new ResizeObserver(refresh).observe(wrap);
  // MathLive can render after the host's input event/animation frame. Measure
  // its completed content too, without polling or observing caret animation.
  if(field.shadowRoot)new MutationObserver(refresh).observe(field.shadowRoot,{childList:true,subtree:true});
  document.fonts.ready.then(refresh);
  return {refresh,reveal,get effectiveZoom(){return effectiveZoom;}};
 };
})();
