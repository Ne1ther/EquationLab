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
  let railFrame=null,caretFrame=null;
  // MathLive scrolls its inner content horizontally. The outer wrapper owns
  // vertical overflow and needs the bounds *after* MathLive paints the caret.
  function revealCaret(){
   if(caretFrame!==null)return;
   caretFrame=requestAnimationFrame(()=>{
    caretFrame=null;
    const caret=field.shadowRoot?.querySelector('.ML__caret,.ML__text-caret,.ML__latex-caret');
    if(!caret||wrap.scrollHeight<=wrap.clientHeight)return;
    const view=wrap.getBoundingClientRect(),rect=caret.getBoundingClientRect();
    const margin=12,top=rect.top-view.top-margin,bottom=rect.bottom-view.bottom+margin;
    if(top<0)wrap.scrollTop+=top;
    else if(bottom>0)wrap.scrollTop+=bottom;
   });
  }
  field.onScrollIntoView=revealCaret;
  function scheduleRail(){
   if(railFrame===null)railFrame=requestAnimationFrame(()=>{railFrame=null;syncRail();});
  }
  function mirrorScroll(){
   if(content&&!rail.hidden&&Math.abs(rail.scrollLeft-content.scrollLeft)>.5)rail.scrollLeft=content.scrollLeft;
  }
  function syncRail(){
   if(!content)return;
   const overflow=Math.max(0,content.scrollWidth-content.clientWidth);
   const hide=overflow<2;
   const revealing=rail.hidden&&!hide,railWidth=hide?0:rail.clientWidth;
   const scrollLeft=content.scrollLeft,previousLeft=rail.scrollLeft;
   if(hide!==lastRailHidden){rail.hidden=hide;lastRailHidden=hide;}
   if(!hide){
    if(!railWidth){
     // A hidden scrollbar has no layout box until the next frame.
     if(revealing)scheduleRail();
     return;
    }
    const width=(railWidth+overflow)+'px';
    if(width!==lastRailWidth){rail.firstElementChild.style.width=width;lastRailWidth=width;}
    if(Math.abs(previousLeft-scrollLeft)>.5)rail.scrollLeft=scrollLeft;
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
    const nextContent=field.shadowRoot?.querySelector('[part=content]');
    if(nextContent!==content){
     content?.removeEventListener?.('scroll',mirrorScroll);
     content=nextContent;content?.addEventListener('scroll',mirrorScroll,{passive:true});
    }
    const selected=getZoom(),base=!selected&&hasFormula&&content?.querySelector('.ML__base');
    let zoom=selected||maximum;
    if(base){
     // The base and content padding scale together. Read them at the
     // actual rendered size and keep the fixed viewport padding separate.
     const box=base.getBoundingClientRect();
     const fieldStyle=getComputedStyle(field),style=getComputedStyle(content);
     const current=parseFloat(fieldStyle.fontSize)/pixelsPerPercent||effectiveZoom;
     const width=Math.max(1,content.clientWidth-12);
     const height=Math.max(1,wrap.clientHeight-verticalPadding(getComputedStyle(wrap))-verticalPadding(fieldStyle)-12);
     const contentWidth=box.width+parseFloat(style.paddingLeft)+parseFloat(style.paddingRight);
     const contentHeight=box.height+verticalPadding(style);
     zoom=fittedZoom(width,height,contentWidth,contentHeight,current);
     // A fractional-pixel rounding change at the exact fit boundary
     // should not oscillate the font and ruler by one percent.
     if(effectiveZoom<=maximum&&zoom===effectiveZoom-1&&contentWidth<=width+.5&&contentHeight<=height+.5)zoom=effectiveZoom;
    }
    if(zoom!==effectiveZoom){
     effectiveZoom=zoom;field.style.setProperty('--formula-size',zoom*pixelsPerPercent+'px');
     onScaleChange();scheduleRail();revealCaret();
    }else syncRail();
    if(emptyHint&&emptyHint.hidden!==(field.readOnly||hasFormula))emptyHint.hidden=field.readOnly||hasFormula;
  }
  function refresh(){
   if(frame!==null)return;
   frame=requestAnimationFrame(()=>{frame=null;measure();});
  }
  function reveal(){
   if(!window.editorIsComposing?.())window.flushEquationMathfieldRender?.(field);
   if(frame!==null)cancelAnimationFrame(frame);
   if(railFrame!==null)cancelAnimationFrame(railFrame);
   frame=railFrame=null;
   measure();
  }
  // WebKit can pause its process while the retained native window is hidden.
  // Re-measure after the page or app becomes visible again; this only updates
  // display sizing and the scrollbar, never the MathLive value or selection.
  let windowActive=true;
  function syncCaret(){
   field.toggleAttribute?.('data-caret-active',windowActive&&!document.hidden&&document.activeElement===field&&document.hasFocus());
  }
  const stopCaret=()=>field.removeAttribute('data-caret-active');
  window.nativeSetEditorActive=active=>{windowActive=active;syncCaret();};
  field.addEventListener?.('focus',syncCaret);
  field.addEventListener?.('blur',stopCaret);
  window.addEventListener('focus',syncCaret);
  window.addEventListener('blur',stopCaret);
  syncCaret();
  window.addEventListener('pageshow',reveal);
  window.addEventListener('resize',refresh);
  document.addEventListener('visibilitychange',()=>{syncCaret();if(!document.hidden)reveal();});
  new ResizeObserver(refresh).observe(wrap);
  // MathLive can render after the host's input event/animation frame. Measure
  // its completed content too, without polling or observing caret animation.
  if(field.shadowRoot)new MutationObserver(refresh).observe(field.shadowRoot,{childList:true,subtree:true});
  document.fonts.ready.then(refresh);
  return {refresh,reveal,get effectiveZoom(){return effectiveZoom;}};
 };
})();
