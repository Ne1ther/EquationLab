import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {liteAdaptor} from 'mathjax-full/js/adaptors/liteAdaptor.js';
import {outlineCommands,parseNativeVector,parseVectorSvg,vectorInkBounds,vectorPdfRequest} from '../src/vector-pdf.mjs';

const adaptor=liteAdaptor();
const rootOf=svg=>adaptor.firstChild(adaptor.body(adaptor.parse(svg)));
const native=svg=>parseNativeVector(rootOf(svg),svg);
const wrap=body=>'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100">'+body+'</svg>';

test('Only an external vector document loads the XML parser',()=>{
 const source=`
  import {createRequire} from 'node:module';
  import {parseNativeVector,parseVectorSvg} from './src/vector-pdf.mjs';
  const require=createRequire(import.meta.url);
  const loaded=()=>Boolean(require.cache[require.resolve('@xmldom/xmldom')]);
  const svg='<svg viewBox="0 0 1 1"><path d="M0 0L1 1"/></svg>';
  parseNativeVector({kind:'svg',attributes:{viewBox:'0 0 1 1'},children:[
   {kind:'path',attributes:{d:'M0 0L1 1'},children:[]}
  ]},svg);
  const native=loaded();
  parseVectorSvg(svg);
  console.log(JSON.stringify([native,loaded()]));
 `;
 const output=execFileSync(process.execPath,['--input-type=module','-e',source],{cwd:new URL('..',import.meta.url)});
 assert.deepEqual(JSON.parse(output),[false,true]);
});

test('Native SVG tree and serialized XML produce identical paths, paints, clips and glyphs',()=>{
 const svg=wrap('<defs><path id="MJX-1-el0-78" d="M0 0Q10 20 20 0T40 0Z"/></defs>'
  +'<g transform="translate(9 -3) scale(1,-1)" fill="currentColor"><use xlink:href="#MJX-1-el0-78"/>'
  +'<svg viewBox="-1 -2 10 10" width="20" height="40" x="3" y="7">'
  +'<use href="#MJX-1-el0-78" style="fill:#ee2200;stroke:#000000;stroke-width:2"/>'
  +'<rect width="4" height="8" rx="1"/><line x1="3" y1="1" x2="8" y2="2"/>'
  +'<path d="M0 0C-1 -3 5 7 2 3Z"/><polygon points="0,0 9,9 6,2"/>'
  +'</svg></g>');
 const root=rootOf(svg),direct=parseNativeVector(root,svg),xml=parseVectorSvg(adaptor.outerHTML(root));
 assert.deepEqual(direct,xml);
 assert.deepEqual(vectorInkBounds(direct),vectorInkBounds(xml));
 assert.deepEqual([...direct.glyphIds],[[0,'el0-78']]);
});

test('Only immutable native path data is reused across formulas with different local ID spaces',()=>{
 const svg=(d,x)=>wrap('<defs><path id="a" d="'+d+'"/></defs><use href="#a" x="'+x+'"/><use href="#a"/>');
 const d='M0 0L1 1Z',a=native(svg(d,2)),b=native(svg(d,4)),other=native(svg('M0 0L2 2Z',2));
 const commands=a.vector[0].commands;
 assert.equal(commands,b.vector[0].commands);
 assert.notDeepEqual(a.vector[0].matrix,b.vector[0].matrix);
 assert.notDeepEqual(commands,other.vector[0].commands);
 assert.throws(()=>{commands[1].values[0]=7;},TypeError);
 const request=vectorPdfRequest(svg(d,2),10,10);
 request.vector[0].commands[1].values[0]=7;
 assert.deepEqual(request.vector[1].commands,commands);
 assert.equal(commands[1].values[0],1);
 // Each path alone fits, but their combined command storage exceeds 2 MiB
 // well before the entry count limit. The first path must be evicted.
 for(let i=0;i<80;i++)native(svg('M'+i+' 0'+'L1 1'.repeat(128),1));
 assert.notEqual(native(svg(d,2)).vector[0].commands,commands);
});

test('Native and XML SVG paths enforce document and reference limits before returning geometry',()=>{
 const safe=wrap('<path d="M0 0L1 1"/>'),root=rootOf(safe);
 for(const declaration of ['<!DOCTYPE svg>','<!entity x "a">']){
  assert.throws(()=>parseNativeVector(root,declaration+safe),/Invalid vector document/);
  assert.throws(()=>parseVectorSvg(declaration+safe),/Invalid vector document/);
 }
 const chain=Array.from({length:66},(_,i)=>'<use id="a'+i+'" href="#a'+(i+1)+'"/>').join('');
 for(const [body,error] of [
  ['<use href="file:///outside.svg#a"/>',/External/],
  ['<use xlink:href="https://example.com/#a"/>',/External/],
  ['<defs><path id="a" d="M0 0Z"/></defs><use href="#a" xlink:href="file:///outside.svg#a"/>',/External/],
  ['<defs><use href="https://example.com/#a"/></defs><path d="M0 0Z"/>',/External/],
  ['<use href="#absent"/>',/Missing vector reference/],
  ['<defs><path id="x"/><path id="x"/></defs>',/Duplicate vector reference/],
  ['<defs><g id="a"><use href="#a"/></g></defs><use href="#a"/>',/Cyclic/],
  ['<defs>'+chain+'<path id="a66" d="M0 0Z"/></defs><use href="#a0"/>',/expansion exceeds limit/],
  ['<path d="M1e308 0l1e308 0"/>',/Invalid vector geometry/],
  ['<path d="M0 0L1 1" transform="scale(1e309)"/>',/Invalid vector geometry/],
  ['<script/>',/Unsupported vector element/],
 ]){
  const svg=wrap(body);
  assert.throws(()=>native(svg),error);
  assert.throws(()=>parseVectorSvg(svg),error);
 }
});

test('Relative and repeated cubic controls reflect only the previous compatible curve',()=>{
 const path='m1 2 3 4c1 2 3 4 5 6s7 8 9 10 11 12 13 14t1 2Zs1 2 3 4';
 assert.deepEqual(outlineCommands(path),[
  {op:'M',values:[1,2]},{op:'L',values:[4,6]},
  {op:'C',values:[5,8,7,10,9,12]},{op:'C',values:[11,14,16,20,18,22]},
  {op:'C',values:[20,24,29,34,31,36]},{op:'Q',values:[31,36,32,38]},
  {op:'Z',values:[]},{op:'C',values:[1,2,2,4,4,6]},
 ]);
});
