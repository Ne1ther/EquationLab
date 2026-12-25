import {editorDependencies} from './helpers/editor-dependencies.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const app=await readFile(new URL('../desktop/app.js',import.meta.url),'utf8');
const sidebar=await readFile(new URL('../desktop/sidebar-state.js',import.meta.url),'utf8');
function editor(version){
 const frames=[],objects=Array.from({length:150},(_,index)=>({index,latex:'x_'+index}));
 const element={value:'',options:[],children:[],textContent:'',disabled:false,hidden:false,classList:{contains:()=>false,toggle(){}}};
 const context=vm.createContext({
  window:{equationLabWorkbenchVersion:version,webkit:{messageHandlers:{native:{postMessage:frame=>frames.push(frame)}}}},
  document:{body:element},$:()=>element,source:{objects},selected:null,mf:{value:'x'},
  favorites:Array.from({length:50},(_,i)=>({latex:'f_'+i})),groups:{Greek:[['a','a','alpha']]},
  wordTicket:null,wordNavigating:false,busy:false,wordOutcomeUnknown:false,valid:true,mode:'rebuild',
  workbenchFavoriteImages:new Map(),workbenchFavoriteRenderRunning:true,workbenchLastFields:new Map(),workbenchZoom:0,
  editorViewport:{effectiveZoom:100},editingRuler:null,validationPending:false,validationRunning:false,
  workbenchFields:()=>[],matrixContext:()=>null,canMoveEditorHistory:()=>false,exportAvailable:()=>true,requestWorkbenchSync(){}
 });
 vm.runInContext(editorDependencies(app),context);
 vm.runInContext(sidebar,context);
 context.window.sidebarPublisher=context.window.createSidebarPublisher();
 vm.runInContext(app.slice(app.indexOf('function documentSidebarState('),app.indexOf('function workbenchField(')),context);
 vm.runInContext(app.slice(app.indexOf('window.nativeResetSidebar='),app.indexOf('async function bindSelectedWordFormula(')),context);
 context.publishWorkbenchState();
 return {context,frames};
}

test('Typing in a 150-equation document does not visit or republish the user preset collection',()=>{
 const {context:c,frames}=editor(2);
 const style=Array.from({length:100},(_,i)=>({name:'Style '+i}));
 let reads=0;
 c.window.desktopUserPresetsSnapshot=()=>{
  reads++;
  return {userPresets:{style,layout:[]},activeCustomPreset:{kind:'style',name:'Style 12'}};
 };
 c.window.markWorkbenchDirty('presets');
 c.publishWorkbenchState();
 assert.equal(frames.at(-1).payload.userPresets.style.length,100);
 assert.equal(frames.at(-1).payload.activeCustomPreset.name,'Style 12');
 for(let i=0;i<150;i++){
  c.mf.value+='x';
  c.publishWorkbenchState();
  assert.deepEqual(Object.keys(frames.at(-1).payload),['latex']);
 }
 assert.equal(reads,1);
 assert.equal(frames.length,152);
 c.window.nativeResetSidebar();
 c.publishWorkbenchState();
 assert.equal(reads,2);
 assert.equal(frames.at(-1).payload.activeCustomPreset.name,'Style 12');
});

test('Workbench v2 sends one changed favorite per thumbnail and replays independent collections after reset',t=>{
 const modern=editor(2),legacy=editor(undefined),c=modern.context;
 const initial=modern.frames[0].payload.collectionJSON;
 assert.equal(JSON.parse(initial.objectsDelta).reset.length,150);
 assert.equal(JSON.parse(initial.favorites).length,50);
 assert.equal(JSON.parse(initial.templates).length,1);
 assert.ok(initial.fonts);
 assert.equal(legacy.frames[0].payload.favorites.length,50);
 let full=0,incremental=0;
 for(let i=0;i<50;i++){
  for(const {context} of [modern,legacy]){
   context.workbenchFavoriteImages.set('f_'+i,'data:image/png;base64,'+'A'.repeat(16384));
   context.publishWorkbenchState();
  }
  const payload=modern.frames.at(-1).payload;
  assert.deepEqual(Object.keys(payload.collectionJSON),['favoritesDelta']);
  const patch=JSON.parse(payload.collectionJSON.favoritesDelta);
  assert.equal(patch.baseRevision,i);
  assert.equal(patch.revision,i+1);
  assert.deepEqual(patch.upserts.map(row=>row.id),[i]);
  assert.equal(legacy.frames.at(-1).payload.favorites.length,50);
  full+=Buffer.byteLength(JSON.stringify(legacy.frames.at(-1)));
  incremental+=Buffer.byteLength(JSON.stringify(modern.frames.at(-1)));
 }
 t.diagnostic('50 thumbnails, JSON UTF-8 bytes: legacy '+full+', v2 '+incremental);
 assert.ok(incremental<full/20);
 c.mf.value='x+1';
 c.publishWorkbenchState();
 assert.deepEqual(Object.keys(modern.frames.at(-1).payload),['latex']);
 c.publishWorkbenchState();
 assert.equal(modern.frames.length,52);
 for(const busy of [true,false]){
  c.busy=busy;
  c.publishWorkbenchState();
  assert.equal(modern.frames.at(-1).payload.editorFieldsBusy,busy);
  assert.equal(modern.frames.at(-1).payload.collectionJSON,undefined);
 }
 c.source.objects[81].image='image-81';
 c.window.sidebarPublisher.invalidate(c.source,[81]);
 c.publishWorkbenchState();
 assert.deepEqual(JSON.parse(modern.frames.at(-1).payload.collectionJSON.objectsDelta).upserts.map(row=>row.id),[81]);
 c.window.nativeResetSidebar();
 c.publishWorkbenchState();
 const reset=modern.frames.at(-1).payload.collectionJSON;
 assert.equal(JSON.parse(reset.favorites).length,50);
 assert.equal(JSON.parse(reset.objectsDelta).reset.length,150);
 assert.ok(reset.templates&&reset.fonts);
});

test('Retained Word selection keeps the saved equation numbering instead of falling back to equation 1',()=>{
 const {context:c,frames}=editor(2);
 const retainedDoc={
  hasDocumentContext:true,documentTotal:4,retainedSelectedIndex:3,numberingRefreshNeeded:false,
  objects:Array.from({length:4},(_,index)=>({
   index,latex:'e_'+index,
   layout:{mode:'numbered-right',numberFormat:'(#C1.#E1)',numberText:`(2.${index+1})`,chapter:2,section:1,equation:index+1,referenceCount:0}
  }))
 };
 c.source=null;c.selected=null;
 c.window.wordDocumentWorkspace={visibleSource:()=>retainedDoc,retainedSelectedIndex:3};
 c.publishWorkbenchState();
 const numbering=frames.at(-1).payload.numbering;
 assert.equal(numbering?.actualNumber,'(2.4)');
 assert.equal(numbering?.equation,4);
 assert.equal(numbering?.position,4);
 assert.equal(numbering?.total,4);
 // Clearing retained selection (e.g. clicking New) drops document numbering cleanly.
 retainedDoc.retainedSelectedIndex=null;
 c.window.wordDocumentWorkspace.retainedSelectedIndex=null;
 c.publishWorkbenchState();
 assert.equal(frames.at(-1).payload.numbering,null);
});

test('Workbench v2 resends equal OMML counts when switching documents',()=>{
 const {context:c,frames}=editor(2);
 c.window.wordDocumentWorkspace={visibleSource:doc=>doc,documentIdentity:'first'};
 c.source={path:'first.docx',objects:[],ommlCount:4};
 c.publishWorkbenchState();
 assert.equal(frames.at(-1).payload.ommlCount,4);
 for(const [key,value] of [['wordDocumentIdentity','second'],['documentPath','second.docx'],['wordDocumentTotal',2]]){
  if(key==='wordDocumentIdentity')c.window.wordDocumentWorkspace.documentIdentity=value;
  if(key==='documentPath')c.source={...c.source,path:value};
  if(key==='wordDocumentTotal')c.source.documentTotal=value;
  c.publishWorkbenchState();
  const delta=frames.at(-1).payload;
  assert.equal(delta[key],value);
  assert.equal(delta.ommlCount,4,key);
 }
 c.mf.value='y';
 c.publishWorkbenchState();
 assert.deepEqual(Object.keys(frames.at(-1).payload),['latex']);
 c.window.sidebarPublisher=null;
 c.window.markWorkbenchDirty('sidebar');
 c.publishWorkbenchState();
 const replacement=frames.at(-1).payload;
 assert.deepEqual(Array.from(replacement.objects),[]);
 assert.equal(replacement.ommlCount,4);
});

test('Workbench v2 publishes and clears the selected character restriction and translations',()=>{
 const {context:c,frames}=editor(2);
 const messages={zh:'只可替换字符',en:'Replace characters only'};
 c.selected={index:0,charactersOnly:true,formulaMessages:messages};
 c.publishWorkbenchState();
 assert.equal(frames.at(-1).payload.selectedCharactersOnly,true);
 assert.deepEqual(frames.at(-1).payload.selectedFormulaMessages,messages);
 c.selected={index:1};
 c.publishWorkbenchState();
 assert.equal(frames.at(-1).payload.selectedCharactersOnly,false);
 assert.equal(frames.at(-1).payload.selectedFormulaMessages,null);
});
