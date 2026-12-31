import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

const source=await readFile(new URL('../desktop/preferences.js',import.meta.url),'utf8');
const factory=vm.runInNewContext('('+source.slice(source.indexOf('function decodedPreviewSwap('),source.indexOf('\n let base='))+')');
function preview(){
 const sizes=new Map(),target={src:'',style:{setProperty:(name,value)=>sizes.set(name,value)},removeAttribute(){this.src='';}},visibility=[],pending=[];
 const swap=factory(target,value=>visibility.push(value),()=>{
  const image={};image.decode=()=>new Promise((resolve,reject)=>pending.push({image,resolve,reject}));return image;
 });
 return {target,visibility,pending,sizes,swap};
}
test('A formula preview remains visible until its replacement image is decoded',async()=>{
 const p=preview(),first=p.swap('first');p.pending[0].resolve();await first;
 const second=p.swap('second');assert.equal(p.target.src,'first');assert.deepEqual(p.visibility,[true]);
 p.pending[1].resolve();await second;assert.equal(p.target.src,'second');
});
test('Fast formula switches cannot display an older image after the latest one',async()=>{
 const p=preview(),first=p.swap('first'),second=p.swap('second');p.pending[1].image.naturalWidth=61;p.pending[1].resolve();await second;
 p.pending[0].image.naturalWidth=112;p.pending[0].resolve();await first;assert.equal(p.target.src,'second');assert.deepEqual(p.visibility,[true]);
 assert.equal(p.sizes.get('--word-preview-natural-width'),'61px');
});
test('Closing the formula cancels an outstanding decode and clears the preview',async()=>{
 const p=preview(),loading=p.swap('first');await p.swap(null);p.pending[0].resolve();await loading;
 assert.equal(p.target.src,'');assert.deepEqual(p.visibility,[false]);
});
test('A failed replacement cannot leave the previous formula labelled as the current preview',async()=>{
 const p=preview(),first=p.swap('first');p.pending[0].resolve();await first;
 const second=p.swap('invalid');p.pending[1].reject(Error('decode failed'));await second;
 assert.equal(p.target.src,'');assert.equal(p.visibility.at(-1),false);
});
test('A decoded image with an empty intrinsic dimension leaves a clean preview placeholder',async()=>{
 const p=preview(),pending=p.swap('zero-height');
 Object.assign(p.pending[0].image,{naturalWidth:100,naturalHeight:0});
 p.pending[0].resolve();
 assert.equal(await pending,false);
 assert.equal(p.target.src,'');
 assert.deepEqual(p.visibility,[false]);
});
test('The current decoded image is reused and invalidates an obsolete replacement',async()=>{
 const p=preview(),first=p.swap('first');p.pending[0].resolve();await first;
 const loading=p.swap('second');await p.swap('first');p.pending[1].resolve();await loading;
 assert.equal(p.target.src,'first');assert.equal(p.pending.length,2);
});
test('Editor changes during image decode keep the previous image until a current response is available',async()=>{
 const p=preview(),first=p.swap('first');p.pending[0].resolve();await first;
 let current=true;
 const outdated=p.swap('outdated',()=>current);current=false;
 p.pending[1].resolve();assert.equal(await outdated,false);
 assert.equal(p.target.src,'first');assert.deepEqual(p.visibility,[true]);
 current=true;
 const failed=p.swap('failed',()=>current);current=false;
 p.pending[2].reject(Error('decode failed'));assert.equal(await failed,false);
 assert.equal(p.target.src,'first');assert.deepEqual(p.visibility,[true]);
});

test('Only a decoded current preview fades, with one outgoing layer and a reduced-motion bypass',async()=>{
 let reduced=false,typing=false,decodes=0;
 const layers=new Set(),parentElement={dataset:{backdrop:'light'}};
 const image={parentElement,isConnected:true,src:'',style:{setProperty(){}},removeAttribute(){this.src='';},
  cloneNode(){return {src:this.src,attributes:{},listeners:{},remove(){layers.delete(this);},
   setAttribute(k,v){this.attributes[k]=v;},removeAttribute(){},addEventListener(event,fn){this.listeners[event]=fn;}};},
  before(layer){layers.add(layer);}
 };
 const create=vm.runInNewContext('('+source.slice(source.indexOf('function decodedPreviewSwap('),source.indexOf('\n let base='))+')',{
  matchMedia:query=>({matches:query==='(prefers-reduced-motion: reduce)'&&reduced}),isEditorTypingActive:()=>typing
 });
 const swap=create(image,()=>{},()=>({naturalWidth:60,naturalHeight:20,async decode(){decodes++;}}));
 await swap('A');
 const commit=await swap.prepare('B');
 assert.equal(image.src,'A');assert.equal(layers.size,0,'a tentative capture cannot start the transition');
 assert.equal(commit(),true);assert.equal(image.src,'B');
 const old=[...layers][0];
 assert.equal(old.src,'A');assert.equal(old.attributes['aria-hidden'],'true');
 await swap('A');
 assert.equal(decodes,2,'a recent preview can be reused after validation');
 assert.equal(layers.size,1);assert.equal([...layers][0].src,'B');
 old.listeners.animationend();assert.equal(layers.size,1,'a late animation must not remove a newer layer');
 [...layers][0].listeners.animationcancel();assert.equal(layers.size,0);
 reduced=true;await swap('C');assert.equal(layers.size,0);assert.equal(image.src,'C');
 typing=true;reduced=false;await swap('D');assert.equal(layers.size,0);
 await swap(null);await swap('A');assert.equal(decodes,5,'clearing a preview also releases the cache');
});

test('The preview cache evicts old entries and never retains oversized images',async()=>{
 let decodes=0;
 const target={style:{setProperty(){}},removeAttribute(){}};
 const swap=factory(target,()=>{},()=>({naturalWidth:100,naturalHeight:30,async decode(){
  decodes++;if(this.src==='large')this.naturalWidth=10000;
 }}));
 for(let i=0;i<7;i++)await swap(String(i));
 await swap('0');assert.equal(decodes,8);
 await swap('large');await swap('0');await swap('large');assert.equal(decodes,10);
});
