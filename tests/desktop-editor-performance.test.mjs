import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const structure=await readFile(new URL('../desktop/editor-structure.js',import.meta.url),'utf8');
const viewport=await readFile(new URL('../desktop/editor-viewport.js',import.meta.url),'utf8');

function editor(length){
 const window={};
 vm.runInNewContext(structure,{window});
 const root={type:'root',changeCounter:1},atoms=[{type:'first',parent:root}];
 const calls={styles:0,macros:0,reads:0};
 for(let i=1;i<=length;i++){
  let style={};
  atoms.push({type:'mord',mode:'math',value:'x',parent:root,siblings:atoms,
   get style(){calls.reads++;return style;},set style(value){style=value;}});
 }
 const model={atoms,root,at:i=>atoms[i],position:length,anchor:0,selectionIsCollapsed:false,
  getAtoms(){assert.fail('selection must not call MathLive getAtoms');},
  offsetOf(){assert.fail('a flat selection needs no indexOf lookup');}};
 const field={_mathfield:{model},selection:{ranges:[[0,length]]}};
 const repair=window.syncEquationSelectionStyles;
 window.syncEquationSelectionStyles=field=>{calls.styles++;repair(field);};
 window.syncEquationMacros=()=>{calls.macros++;};
 return {window,field,model,calls};
}

test('A long selection is inspected once across controls, paint and bridge snapshots',()=>{
 const size=8192,{window,field,model,calls}=editor(size);
 const context=window.equationEditorContext(field);
 assert.ok(context.canStyleFont&&context.canStyleColor&&context.canWrapSelection);
 const initialReads=calls.reads;
 assert.ok(initialReads<10*size,'bounded reads per atom');
 for(let i=0;i<10;i++){
  assert.strictEqual(window.equationEditorContext(field),context);
  assert.equal(window.equationSelectionState(field).selectionRevision,context.selectionRevision);
 }
 assert.equal(calls.reads,initialReads);
 model.position=size/2;field.selection={ranges:[[0,model.position]]};
 const drag=window.equationSelectionState(field);
 assert.notEqual(drag.selectionRevision,context.selectionRevision);
 assert.ok(calls.reads-initialReads<3*size,'drag only revisits selected leaves');
 model.atoms[1].style.variantStyle='italic';model.root.changeCounter++;
 const edited=window.equationSelectionState(field);
 assert.equal(edited.selectionRevision,drag.selectionRevision,'style changes keep the same target');
 assert.equal(edited.selectionStyle,'mixed');
 model.atoms[1]={...model.atoms[1],value:'z'};model.root.changeCounter++;
 assert.notEqual(window.equationSelectionState(field).selectionRevision,edited.selectionRevision,'a new target invalidates delayed colors');
});

test('Plain typing skips font and macro repair, but new bold and macro atoms opt in',()=>{
 const {window,field,model,calls}=editor(256);
 for(let i=0;i<5;i++){
  model.root.changeCounter++;
  window.syncEquationEditorModel(field);
  const before=calls.reads;
  window.syncEquationEditorModel(field);
  assert.equal(calls.reads,before,'unchanged model reuses its summary');
 }
 assert.equal(calls.styles,0);assert.equal(calls.macros,0);
 model.atoms[1].style.variantStyle='bolditalic';model.root.changeCounter++;
 window.syncEquationEditorModel(field);
 assert.equal(model.atoms[1].verbatimLatex,'\\boldsymbol{x}');
 assert.equal(calls.styles,1);assert.equal(calls.macros,0);
 model.atoms[2].type='macro';model.root.changeCounter++;
 window.syncEquationEditorModel(field);
 assert.equal(calls.macros,1);
});

test('Automatic fit uses one live-size measurement and never writes a temporary font size',()=>{
 const frames=[],window={addEventListener(){}},document={addEventListener(){},fonts:{ready:{then(){}}}};
 const events={addEventListener(){}};
 let font=29,width=1000,reads=0,writes=0,dirty=false;
 const rail={...events,hidden:true,clientWidth:600,firstElementChild:{style:{}}};
 const wrap={...events,clientHeight:300,parentElement:{querySelector:key=>key==='.equation-scrollbar'?rail:null}};
 const content={...events,clientWidth:600,get scrollWidth(){assert.equal(dirty,false,'no layout read after a size write');return 600;},
  querySelector:()=>({getBoundingClientRect(){
   assert.equal(dirty,false);reads++;
   return {width:width*font/29,height:font};
  }})};
 const field={value:'x',closest:()=>wrap,shadowRoot:{querySelector:selector=>selector.includes('caret')?null:content},style:{
  setProperty(_key,value){font=parseFloat(value);writes++;dirty=true;}
 }};
 const getComputedStyle=()=>({fontSize:font+'px',paddingTop:'0',paddingBottom:'0',paddingLeft:'0',paddingRight:'0'});
 const observer=class{observe(){}};
 vm.runInNewContext(viewport,{window,document,getComputedStyle,requestAnimationFrame:fn=>frames.push(fn),
  ResizeObserver:observer,MutationObserver:observer});
 const controller=window.createEquationViewport(field,{getZoom:()=>0,onScaleChange(){}});
 function refresh(){
  controller.refresh();
  while(frames.length){dirty=false;frames.shift()();}
 }
 refresh();
 assert.equal(controller.effectiveZoom,58);
 for(let i=0;i<20;i++)refresh();
 assert.equal(reads,21);assert.equal(writes,1);
 width=720;refresh();
 assert.equal(controller.effectiveZoom,81);assert.equal(writes,2);
 width=300;refresh();
 assert.equal(controller.effectiveZoom,100);assert.equal(writes,3);
 width=588.1;refresh();
 assert.equal(controller.effectiveZoom,100,'subpixel overflow inside the safety padding does not move the ruler');
 assert.equal(writes,3);
});
