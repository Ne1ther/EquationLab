import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess,{spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {fileURLToPath} from 'node:url';
import {makeNewOle} from '../src/new-formula.mjs';
import {renderNative} from '../src/font-renderer.mjs';

const helper=['../bin','../.build/release','../.build/out/Products/Release','../.build/debug']
 .map(dir=>fileURLToPath(new URL(dir+'/EquationFontMetrics',import.meta.url))).find(existsSync);

function query(request){
 const result=spawnSync(helper,{input:JSON.stringify(request),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
 return JSON.parse(result.stdout);
}

test('Byte positions never select an ANSI letter in the Unicode fallback font',()=>{
 const code=0x22ef,face={font:'EquationLabUnavailableFamily',style:0,characters:[code],fallbackFonts:['STIX Two Math']};
 const result=query({probeMathFonts:true,faces:[
  {...face,fontPositions:{[code]:0x4c}}, {...face,font:'STIX Two Math',characters:[code,0x4c]}
 ]});
 assert.ok(Array.isArray(result.mathFonts),'rebuild the font helper for encoded glyphs');
 const [fallback,stix]=result.faces;
 assert.deepEqual(fallback.glyphs[code],stix.glyphs[code]);
 assert.notEqual(fallback.glyphs[code].path,stix.glyphs[0x4c].path);
 assert.match(query({faces:[{...face,fontPositions:{[code]:256}}]}).error,/Invalid font position/);
});

test('Installed math families receive their own byte positions and retain Unicode as the fallback',async t=>{
 // Simulate discovery only. The actual helper resolves all outlines using
 // the fonts on this host, so this also exercises a stale positive probe.
 const spawn=childProcess.spawn,encoded=new Map();
 const patch=t.mock.method(childProcess,'spawn',(...args)=>{
  const child=spawn(...args),write=child.stdin.write.bind(child.stdin);
  child.stdin.write=(line,...rest)=>{
   const request=JSON.parse(line);
   if(request.probeMathFonts){
    const mathFonts=['Euclid Math One','Euclid Math Two','MT Extra','Symbol'];
    queueMicrotask(()=>child.stdout.emit('data',JSON.stringify({faces:[],mathFonts})+'\n'));
    return true;
   }
   for(const face of request.faces??[])if(face.fontPositions)encoded.set(face.font,face.fontPositions);
   return write(line,...rest);
  };
  return child;
 });
 syncBuiltinESMExports();
 try{
  const ole=makeNewOle(String.raw`\mathcal{AF}\mathbb{BR}\cdots\alpha`),before=Buffer.from(ole);
  const preview=await renderNative(ole,{raster:false});
  assert.deepEqual(ole,before);
  assert.deepEqual(preview.warnings,[]);
  assert.deepEqual(encoded.get('Euclid Math One'),{[0x1d49c]:0x41,[0x2131]:0x46});
  assert.deepEqual(encoded.get('Euclid Math Two'),{[0x1d539]:0x42});
  assert.deepEqual(encoded.get('MT Extra'),{[0x211d]:0xa1,[0x22ef]:0x4c});
  assert.deepEqual(encoded.get('Symbol'),{[0x03b1]:0x61});
 }finally{patch.mock.restore();syncBuiltinESMExports();}
});
