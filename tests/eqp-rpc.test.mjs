import test from 'node:test';
import assert from 'node:assert/strict';
import {readEqp,writeEqp,EQP_SPACING_KEYS,EQP_SIZE_KEYS} from '../src/eqp.mjs';
import {factoryTypography} from '../src/new-formula.mjs';
const original=writeEqp(factoryTypography());

test('desktop EQP import applies all 33 named slots and exports by replacing the directory entry',async t=>{
 const {desktopRequest}=await import('../src/desktop-rpc.mjs');
 const {mkdtemp,writeFile,readFile,link,rm,readdir}=await import('node:fs/promises');
 const {join}=await import('node:path');
 const dir=await mkdtemp(join(import.meta.dirname,'helpers/eqp-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const path=join(dir,'input.eqp'),output=join(dir,'profile.eqp');
 const input=original.replace('Variable=Times New Roman,I','Variable=Times New Roman,BI')
  .replace('Full=12 pt','Full=0.25 in').replace(/^User1=75 %/m,'User1=1 pc')
  .replace(/^LineSpacing=150 %/m,'LineSpacing=2.54 cm');
 await writeFile(path,input);await link(path,output);
 const {profile,unsupported}=await desktopRequest({action:'preferencesImport',payload:{path}});
 assert.deepEqual(unsupported,[]);
 assert.equal(profile.styles[2].style,3);
 assert.deepEqual(profile.sizes[0],{unit:'pt',value:'18'});
 assert.deepEqual(profile.spaces[0],{unit:'pt',value:'72'});
 assert.deepEqual(profile.extraSizes[0],{unit:'pt',value:'12'});
 const parsed=readEqp(input);
 assert.deepEqual(profile.spaces,EQP_SPACING_KEYS.map(k=>parsed.spaces[k]));
 assert.deepEqual(profile.extraSizes,EQP_SIZE_KEYS.slice(5).map(k=>parsed.extraSizes[k]));
 profile.styles[11].font='Unexported East Asian face';
 await desktopRequest({action:'preferencesExport',payload:{output,typography:profile}});
 assert.equal(await readFile(path,'utf8'),input);
 assert.equal(await readFile(output,'utf8'),writeEqp(profile));
 assert.deepEqual((await readdir(dir)).sort(),['input.eqp','profile.eqp']);
});
