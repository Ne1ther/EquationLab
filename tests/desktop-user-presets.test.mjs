import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {setImmediate as settle} from 'node:timers/promises';
import vm from 'node:vm';
import {factoryTypography,MATHTYPE_FACTORY_TYPOGRAPHY} from '../src/new-formula.mjs';

const app=await readFile(new URL('../desktop/app.js',import.meta.url),'utf8');
const preferences=await readFile(new URL('../desktop/preferences.js',import.meta.url),'utf8');
const perform=app.split('\n').find(line=>line.startsWith('async function perform('));
const actions=app.slice(app.indexOf('function workbenchField('),app.indexOf("document.body.classList.add('workbench-canvas')"));

function element(tag){
 return {
  tagName:tag.toUpperCase(),dataset:{},children:[],setAttribute(){},
  replaceChildren(){this.children=[];},
  append(...items){for(const child of items){child.parentElement=this;this.children.push(child);}},
  querySelector(name){return this.children.find(child=>child.tagName===name.toUpperCase());},
  click(){if(!this.disabled)this.onclick?.();},
  dispatchEvent(event){this['on'+event.type]?.({currentTarget:this});},
 };
}

async function editor(factory){
 const elements=new Map(),calls=[],messages=[];
 const $=id=>{
  if(!elements.has(id))elements.set(id,element('section'));
  return elements.get(id);
 };
 const dimensions=()=>['desktop-sizes','desktop-extra-sizes','desktop-spaces'].flatMap(id=>$(id).children);
 const document={
  createElement:element,
  querySelectorAll(selector){assert.equal(selector,'.preference-dimension');return dimensions();},
  querySelector(selector){
   const id=selector.match(/data-id="(\d+)"/)[1],kind=selector.match(/data-kind="(\w+)"/)?.[1];
   const rows=kind?dimensions():$('desktop-fonts').children;
   return rows.find(row=>row.dataset.kind===kind&&String(row.dataset.id)===id);
  },
 };
 const size=(value,unit='pt')=>({unit,value:String(value)});
 const descriptor={label:'A',units:['pt','%']};
 const profile=factory??{
  styles:[{id:1,font:'Georgia',style:0}],sizes:[size(12),size(58,'%'),size(42,'%'),size(150,'%'),size(100,'%')],
  extraSizes:[size(8)],spaces:[size(105,'%')],
 };
 const context=vm.createContext({
  window:{},$,document,Event,TextEncoder,selected:null,source:null,busy:false,wordNavigating:false,idleWaiters:new Set(),workbenchLastFields:new Map(),
  requestWorkbenchSync(){},controls(){},message:(text,error)=>messages.push({text,error}),changed(){},
  localStorage:{getItem(){return null;},setItem(){assert.fail('custom presets do not use browser storage');}},
 });
 const initial={
  style:[{name:'Paper',typography:{styles:{1:{style:2}},sizes:{0:size(11)}}}],
  layout:[{name:'Tight',typography:{spaces:{0:size(96,'%')}}}],
 };
 let library=initial;
 context.native=async(action,payload)=>{
  calls.push({action,payload:structuredClone(payload)});
  if(action==='typography-default')return {profile,spaces:profile.spaces.map(()=>descriptor),extraSizes:profile.extraSizes.map(()=>descriptor)};
  if(action==='userPresetsList')return library;
  if(action==='validate')return {};
  if(action==='userPresetsSave'){
   const {kind,name,typography}=payload;
   library={...library,[kind]:[...library[kind],{name:name.trim(),typography}]};
   return library;
  }
  if(action==='userPresetsDelete'){
   const {kind,name}=payload;
   library={...library,[kind]:library[kind].filter(p=>p.name!==name)};
   return library;
  }
  throw Error('Unexpected request '+action);
 };
 vm.runInContext([perform,actions,preferences].join('\n'),context);
 await settle();
 const {workbenchAction:run,desktopUserPresetsSnapshot:state,desktopTypographySnapshot:current}=context.window;
 return {context,calls,messages,run,state,current,initial};
}

test('A document equation can apply all factory rows and restore the original profile, including East Asian text',async()=>{
 const {context,run,state,current}=await editor(factoryTypography());
 const {desktopTypographyLoad:load,desktopTypographyMatchesFactory:matches,desktopTypographyPatch:patch,desktopTypographyChanged:dirty}=context.window;
 const source=factoryTypography();
 for(const row of source.styles){row.font=row.id===12?'SimSun':'Georgia';row.style=3;}
 for(const group of ['sizes','spaces','extraSizes'])for(const row of source[group])row.value='15';
 context.selected={typography:source};
 load(source);
 const original=structuredClone(current());
 assert.equal(matches(),false);
 await run('field',{id:'font-12',value:'PingFang SC'});
 await run('userPresetsLoad',{kind:'layout',name:'Tight'});
 const changes=[];
 context.changed=(schedule,options)=>changes.push([schedule,options.typing]);
 assert.equal(await run('click',{id:'desktop-factory-fonts'}),true);
 assert.deepEqual(changes,[[true,false]]);
 assert.equal(state().activeCustomPreset,null);
 const expected=structuredClone(MATHTYPE_FACTORY_TYPOGRAPHY);
 expected.styles[12]={font:'PingFang SC',style:3};
 assert.deepEqual(structuredClone(current()),expected);
 assert.deepEqual(structuredClone(patch()),expected);
 assert.equal(matches(),true);
 assert.equal(dirty(),true);
 await run('click',{id:'desktop-reset-fonts'});
 assert.deepEqual(structuredClone(current()),original);
 assert.equal(matches(),false);
 assert.equal(patch(),null);
 assert.equal(dirty(),false);
 context.selected.error='Read-only equation';
 load(source);
 assert.equal(await run('click',{id:'desktop-factory-fonts'}),false);
 assert.deepEqual(structuredClone(current()),original);
});

test('Factory matching checks every style, size, spacing and extra size and caches both outcomes',async()=>{
 const {context,run}=await editor(factoryTypography());
 const matches=context.window.desktopTypographyMatchesFactory;
 let reads=0;
 const query=context.document.querySelectorAll;
 context.document.querySelectorAll=selector=>{reads++;return query(selector);};
 const check=expected=>{
  const before=reads;
  assert.equal(matches(),expected);
  assert.equal(matches(),expected);
  assert.equal(reads,before+1);
 };
 check(true);
 const edit=async(action,id,value,expected)=>{
  assert.equal(await run(action,{id,value}),true);
  check(expected);
 };
 for(const [id,{font,style}] of Object.entries(MATHTYPE_FACTORY_TYPOGRAPHY.styles)){
  await edit('field','font-'+id,'Georgia',false);
  await edit('field','font-'+id,font,true);
  await edit('fontStyle','font-'+id,3,false);
  await edit('fontStyle','font-'+id,style,true);
 }
 for(const group of ['sizes','spaces','extraSizes']){
  for(const [id,{value}] of Object.entries(MATHTYPE_FACTORY_TYPOGRAPHY[group])){
   await edit('field',group+'-'+id,Number(value)+1,false);
   await edit('field',group+'-'+id,Number(value).toFixed(2),true);
  }
 }
 await edit('unit','sizes-1','pt',false);
 await edit('unit','sizes-1','%',true);
 await edit('field','sizes-0','12.0000000000000001',false);
 await edit('field','sizes-0','012.0',true);
 await edit('field','spaces-18','',false);
 await edit('field','spaces-18','0',true);
 const source=factoryTypography();
 source.spaces[29]={unsupported:true};
 source.extraSizes[2]={unsupported:true};
 context.selected={typography:source};
 context.window.desktopTypographyLoad(source);
 check(true);
 await run('click',{id:'desktop-factory-fonts'});
 assert.equal(context.window.desktopTypographyPatch(),null);
 check(true);
 context.window.desktopTypographyLoad(null);
 assert.equal(matches(),false);
});

test('Applying factory settings to a new equation leaves inherited defaults available for reset',async()=>{
 const {context,run,current,messages}=await editor(factoryTypography());
 context.window.workbenchEnglish=true;
 context.window.desktopTypographyNew({sizes:{0:{unit:'pt',value:'16'}}});
 assert.equal(context.window.desktopTypographyMatchesFactory(),false);
 await run('click',{id:'desktop-factory-fonts'});
 assert.equal(context.window.desktopTypographyMatchesFactory(),true);
 assert.equal(context.window.desktopTypographyPatch(),null);
 assert.match(messages.at(-1).text,/saved defaults are unchanged/);
 await run('click',{id:'desktop-reset-fonts'});
 assert.equal(current().sizes[0].value,'16');
 assert.equal(context.window.desktopTypographyChanged(),false);
});

test('Loading partial presets overlays only the named settings and manual edits clear only the matching marker',async()=>{
 const {calls,run,state,current}=await editor();
 assert.deepEqual(calls.map(call=>call.action),['typography-default','userPresetsList']);
 assert.deepEqual(structuredClone(state().userPresets),{style:[{name:'Paper'}],layout:[{name:'Tight'}]});
 const paper={kind:'style',name:'Paper'},tight={kind:'layout',name:'Tight'};
 await run('field',{id:'font-1',value:'Avenir Next'});
 assert.equal((await run('userPresetsLoad',tight)).ok,true);
 assert.equal(current().spaces[0].value,'96');
 await run('field',{id:'sizes-0',value:'14'});
 assert.deepEqual(structuredClone(state().activeCustomPreset),tight);
 assert.equal((await run('userPresetsLoad',paper)).ok,true);
 assert.equal(current().styles[1].font,'Avenir Next');
 assert.equal(current().styles[1].style,2);
 assert.equal(current().sizes[0].value,'11');
 assert.equal(current().spaces[0].value,'96');
 await run('field',{id:'spaces-0',value:'101'});
 assert.deepEqual(structuredClone(state().activeCustomPreset),paper);
 for(const [action,id,value] of [['field','font-1','Georgia'],['fontStyle','font-1','1'],['field','sizes-0','10'],['unit','extraSizes-0','%']]){
  await run('userPresetsLoad',paper);
  await run(action,{id,value});
  assert.equal(state().activeCustomPreset,null,id);
 }
 await run('userPresetsLoad',tight);
 await run('field',{id:'spaces-0',value:'120'});
 assert.equal(state().activeCustomPreset,null);
 await run('userPresetsLoad',paper);
 const before=structuredClone(current());
 await run('userPresetsClear',{kind:'style'});
 assert.equal(state().activeCustomPreset,null);
 assert.deepEqual(structuredClone(current()),before);
});

test('The native field bridge rejects control characters and overlong UTF-8 before input normalization',async()=>{
 const {run,current,messages}=await editor();
 for(const value of ['Geo\rrgia','Georgia\n','Georgia\t','Georgia\u0085','字'.repeat(43)]){
  assert.equal(await run('field',{id:'font-1',value}),false);
  assert.equal(current().styles[1].font,'Georgia');
  assert.equal(messages.at(-1).error,true);
 }
});

test('Saving and deleting a preset uses only its own tab and updates the native menus',async()=>{
 const {run,state,calls}=await editor();
 for(const kind of ['style','layout']){
  const key={kind,name:'My settings'};
  assert.equal((await run('userPresetsSave',{...key,overwrite:true})).ok,true);
  const sent=calls.at(-1);
  assert.equal(sent.action,'userPresetsSave');
  assert.equal(sent.payload.overwrite,true);
  assert.deepEqual(Object.keys(sent.payload.typography).sort(),kind==='style'?['extraSizes','sizes','styles']:['spaces']);
  assert.deepEqual(structuredClone(state().activeCustomPreset),key);
  assert.equal(state().userPresets[kind].length,2);
  assert.equal((await run('userPresetsDelete',key)).ok,true);
  assert.equal(state().userPresets[kind].length,1);
  assert.equal(state().activeCustomPreset,null);
 }
});

test('Busy, cancellation, validation errors and package replacement preserve the live draft',async()=>{
 const {context,run,state,current,initial}=await editor();
 const paper={kind:'style',name:'Paper'};
 await run('userPresetsLoad',paper);
 const draft=structuredClone(current());
 let finish;
 const gate=new Promise(resolve=>{finish=resolve;});
 context.native=async(action,payload)=>{
  if(action==='userPresetsImport'&&payload.mode==='merge')return gate;
  if(action==='userPresetsExport')return null;
  if(action==='userPresetsImport'&&payload.mode==='replace')return {...initial,style:[{name:'Paper',typography:{styles:{1:{style:0}}}}]};
  throw Error('Unavailable font');
 };
 const pending=run('userPresetsImport',{mode:'merge'});
 assert.equal(context.busy,true);
 assert.equal((await run('userPresetsClear',paper)).ok,false);
 finish(initial);
 assert.equal((await pending).ok,true);
 assert.equal(context.busy,false);
 assert.equal((await run('userPresetsExport')).cancelled,true);
 const failure=await run('userPresetsLoad',{kind:'layout',name:'Tight'});
 assert.equal(failure.ok,false);
 assert.equal(failure.error,'Unavailable font');
 assert.deepEqual(structuredClone(state().activeCustomPreset),paper);
 assert.equal((await run('userPresetsImport',{mode:'replace'})).ok,true);
 assert.equal(state().activeCustomPreset,null);
 assert.deepEqual(structuredClone(current()),draft);
});

test('Detaching after a Word save preserves the saved equation’s non-factory typography cleanly',async()=>{
 const {context}=await editor();
 const savedProfile={
  styles:[{id:1,font:'Avenir Next',style:0}],
  sizes:[{value:'10.5',unit:'pt'},{value:'58',unit:'%'},{value:'42',unit:'%'},{value:'150',unit:'%'},{value:'100',unit:'%'}],
  extraSizes:[{value:'8',unit:'pt'}],
  spaces:[{value:'105',unit:'%'}]
 };
 context.window.desktopTypographyLoad(savedProfile);
 assert.equal(context.window.desktopTypographyPatch(),null);
 assert.equal(context.window.desktopTypographyChanged(),false);
 context.window.desktopTypographyDetach();
 assert.equal(context.window.desktopTypographyChanged(),false);
 assert.equal(context.window.desktopTypographyPatch()?.styles?.[1]?.font,'Avenir Next');
 assert.equal(context.window.desktopTypographyPatch()?.sizes?.[0]?.value,'10.5');
});
