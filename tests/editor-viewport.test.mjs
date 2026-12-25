import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

const source=await readFile(new URL('../desktop/editor-viewport.js',import.meta.url),'utf8');
function viewport({canvasHeight=250,verticalPadding=0}={}){
 let width=100,height=40,font=29,selected=0,mutation,changes=0,inlineSize='';
 const frames=[],events=()=>({handlers:{},addEventListener(name,fn){this.handlers[name]=fn;}});
 const pageEvents=events(),documentEvents=events();
 const rail={...events(),hidden:true,clientWidth:576,scrollLeft:0,firstElementChild:{style:{}}};
 const content={...events(),clientWidth:600,scrollLeft:0,get scrollWidth(){return Math.max(600,width*font/29);},querySelector:()=>({getBoundingClientRect:()=>({width:width*font/29,height:height*font/29})})};
 const emptyHint={hidden:true};
 const wrap={...events(),clientHeight:canvasHeight,parentElement:{querySelector:selector=>selector==='.equation-scrollbar'?rail:emptyHint}};
 const field={value:'x',readOnly:false,focused:false,focus(){this.focused=true;},closest:()=>wrap,shadowRoot:{querySelector:selector=>selector.includes('caret')?null:content},style:{
  setProperty(_key,value){inlineSize=value;font=parseFloat(value);},
  getPropertyValue(){return inlineSize;},
  removeProperty(){inlineSize='';font=29;}
 }};
 const document=Object.assign(documentEvents,{hidden:false,fonts:{ready:Promise.resolve()}});
 const context=vm.createContext({window:pageEvents,getComputedStyle:element=>({paddingTop:element===content?String(verticalPadding*font/29):'0',paddingBottom:'0',paddingLeft:'0',paddingRight:'0'}),requestAnimationFrame:fn=>frames.push(fn),ResizeObserver:class{observe(){}},MutationObserver:class{constructor(fn){mutation=fn;}observe(){}},document});
 vm.runInContext(source,context);
 const controller=context.window.createEquationViewport(field,{getZoom:()=>selected,onScaleChange(){changes++;}});
 function flush(){let count=0;while(frames.length){assert.ok(++count<10,'sizing must settle without a continuous frame loop');frames.shift()();}}
 return {rail,content,controller,field,emptyHint,wrap,document,window:pageEvents,flush,get zoom(){return controller.effectiveZoom;},get changes(){return changes;},render(w,h=40){width=w;height=h;mutation();flush();},select(zoom){selected=zoom;controller.refresh();flush();}};
}

test('Re-measuring tall content with em padding preserves the displayed scale',()=>{
 const v=viewport({canvasHeight:109,verticalPadding:15});
 v.render(220,175.35);
 assert.equal(v.zoom,50);
 for(let i=0;i<25;i++)v.render(220,175.35);
 assert.equal(v.changes,1,'MathLive redraws must not move the formula or ruler');
 v.render(220,160);
 assert.equal(v.zoom,55,'later rendered content can still choose a new fit');
});

test('Fit sizing responds to MathLive content rendered after the input frame, then restores short formulas',()=>{
 const v=viewport();v.controller.refresh();v.flush();assert.equal(v.zoom,100);
 // The first host input frame saw the old small expression. MathLive's later
 // DOM update must independently trigger a measurement of the new expression.
 v.render(1000);assert.equal(v.zoom,58);assert.equal(v.field.value,'x');
 v.render(100);assert.equal(v.zoom,100);
 v.render(100,500);assert.equal(v.zoom,50,'tall content uses the readable lower bound');
});

test('The frame scrollbar mirrors the formula overflow and caret scrolling in both directions',()=>{
 const v=viewport();v.render(1000);v.select(200);
 assert.equal(v.rail.hidden,false);assert.ok(Math.abs(parseFloat(v.rail.firstElementChild.style.width)-1976)<.01);
 v.rail.scrollLeft=200;v.rail.handlers.scroll();assert.equal(v.content.scrollLeft,200);
 v.content.scrollLeft=500;v.content.handlers.scroll();assert.equal(v.rail.scrollLeft,500);
 v.select(50);assert.equal(v.rail.hidden,true,'no empty scrollbar for content that fits');
});

test('Page reveal, resize, and visibility restoration remeasure without changing the formula',()=>{
 const v=viewport();v.controller.refresh();v.flush();v.render(1000);v.select(75);
 const originalValue=v.field.value,originalZoom=v.zoom;
 for(const event of ['pageshow','resize']){
  v.window.handlers[event]();v.flush();
  assert.equal(v.field.value,originalValue);assert.equal(v.zoom,originalZoom);
 }
 v.document.hidden=true;v.document.handlers.visibilitychange();
 v.document.hidden=false;v.document.handlers.visibilitychange();v.flush();
 assert.equal(v.field.value,originalValue);assert.equal(v.zoom,originalZoom);
});

test('Only an empty editable canvas displays the input hint and accepts background clicks',()=>{
 const v=viewport();
 v.controller.refresh();v.flush();assert.equal(v.emptyHint.hidden,true);
 v.field.value='';v.controller.refresh();v.flush();assert.equal(v.emptyHint.hidden,false);
 v.wrap.handlers.click({target:v.field});assert.equal(v.field.focused,false);
 v.wrap.handlers.click({target:v.wrap});assert.equal(v.field.focused,true);
 v.field.readOnly=true;v.field.focused=false;v.controller.refresh();v.flush();assert.equal(v.emptyHint.hidden,true);
 v.wrap.handlers.click({target:v.wrap});assert.equal(v.field.focused,false);
 assert.equal(v.field.value,'','the input hint never becomes formula content');
});
