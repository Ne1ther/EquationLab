import assert from 'node:assert/strict';
import test from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {syntheticFont} from './helpers/synthetic-font.mjs';
import {createDocx} from '../src/document.mjs';
import {applyTypography,preflightTypography} from '../src/document-typography.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {nativeRendererStats,reloadNativeFontRenderer,renderNative} from '../src/font-renderer.mjs';
import {createRenderScheduler} from '../src/render-scheduler.mjs';
import {clearUserFonts,notifyFontReload,setUserFontsEnabled,syncFontGeneration} from '../src/user-fonts.mjs';

const manager=JSON.stringify(new URL('../src/user-fonts.mjs',import.meta.url).href);
const child=async(cwd,source)=>JSON.parse((await promisify(execFile)(process.execPath,
 ['--input-type=module','-e',source],{cwd})).stdout);
const bytes=syntheticFont('ELFont095','ELFont095',[120]);
async function isolated(t){
 const root=await fs.mkdtemp(join(tmpdir(),'el-fonts-095-'));
 const dir=join(root,'UserFonts');
 await fs.mkdir(dir);
 const env={EQUATIONLAB_USER_FONTS_DIR:dir,EQUATIONLAB_USER_FONTS_CONFIG:join(root,'fonts.json'),
  EQUATIONLAB_NATIVE_PORT:'0'};
 for(const [key,value] of Object.entries(env)){
  const previous=process.env[key];
  process.env[key]=value;
  t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
 }
 t.after(()=>fs.rm(root,{force:true,recursive:true}));
 return {root,dir};
}

test('two processes resolving ../ must share the final slot; clear also removes damaged files',async t=>{
 const {dir,root}=await isolated(t);
 const cwd=join(root,'work');
 await fs.mkdir(cwd);
 for(let i=0;i<63;i++)await fs.writeFile(join(dir,i+'.ttf'),bytes);
 const names=['one.ttf','two.ttf'];
 for(const name of names)await fs.writeFile(join(root,name),bytes);
 const before=syncFontGeneration();
 const imports=await Promise.all(names.map(name=>child(cwd,`
  import {importUserFontFiles} from ${manager};
  console.log(JSON.stringify(await importUserFontFiles(['../${name}'])));
 `)));
 assert.equal(imports.flatMap(r=>r.imported).length,1);
 assert.deepEqual(imports.flatMap(r=>r.skipped).map(s=>s.reason),['file-limit']);
 assert.equal((await fs.readdir(dir)).length,64);
 assert.notEqual(syncFontGeneration(),before);
 const committed=syncFontGeneration();
 await fs.writeFile(join(dir,'0.ttf'),'damaged');
 assert.notEqual(syncFontGeneration(),committed);
 await fs.writeFile(join(dir,'empty.otf'),'');
 await fs.writeFile(join(dir,'bad.ttc'),'broken');
 await fs.writeFile(join(dir,'keep.txt'),'keep');
 assert.equal((await clearUserFonts()).removed.length,66);
 assert.deepEqual(await fs.readdir(dir),['keep.txt']);
});

test('preflight and its single-use apply reject old fonts, including after remote commits',async t=>{
 const {root}=await isolated(t);
 const input=await createDocx([{latex:'x+1'}]),options={typography:{fullSize:16}};
 await reloadNativeFontRenderer();
 const plan=await preflightTypography(input,options,{reuseDocument:true});
 const serialized=structuredClone(plan);
 const output=join(root,'stale.docx');
 const generation=await child(root,`
  import {writeUserFontsConfig,syncFontGeneration} from ${manager};
  await writeUserFontsConfig({enabled:false});
  console.log(JSON.stringify(syncFontGeneration()));
 `);
 assert.notEqual(plan.fontGeneration,generation);
 assert.equal(syncFontGeneration(),generation);
 assert.equal(nativeRendererStats().cachedRenders,0);
 for(const old of [plan,serialized])await assert.rejects(applyTypography(input,old,{output}),/重新预检/);
 await assert.rejects(fs.access(output),{code:'ENOENT'});
 const before=nativeRendererStats().helperRequests;
 const current=await preflightTypography(input,options);
 assert.ok(nativeRendererStats().helperRequests>before);
 await reloadNativeFontRenderer();
 await assert.rejects(applyTypography(input,current),/重新预检/);
 let changed=false;
 await assert.rejects(preflightTypography(input,options,{checkpoint:async()=>{
  if(!changed){changed=true;await reloadNativeFontRenderer();}
 }}),/重新预检/);
 const fresh=await preflightTypography(input,options,{reuseDocument:true});
 const open=fs.open;
 const opening=t.mock.method(fs,'open',async(path,...args)=>{
  const handle=await open(path,...args);
  if(path===output)await reloadNativeFontRenderer();
  return handle;
 });
 syncBuiltinESMExports();
 try{
  await assert.rejects(applyTypography(input,fresh,{output}),/重新预检/);
  await assert.rejects(fs.access(output),{code:'ENOENT'});
 }finally{opening.mock.restore();syncBuiltinESMExports();}
});

test('metadata probe failure after a successful config commit still invalidates cached renders',async t=>{
 const {dir}=await isolated(t);
 await fs.writeFile(join(dir,'fixture.ttf'),bytes);
 await renderNative(makeNewOle('x'));
 const generation=syncFontGeneration();
 const mock=t.mock.method(fs,'access',async()=>{throw Error('offline');});
 syncBuiltinESMExports();
 try{
  const result=await setUserFontsEnabled(false);
  assert.ok(result.statusError);
  assert.equal(result.enabled,false);
  assert.notEqual(syncFontGeneration(),generation);
  assert.equal(nativeRendererStats().cachedRenders,0);
 }finally{mock.mock.restore();syncBuiltinESMExports();}
});

test('reload notification reports HTTP rejection and timeout without touching the live service',async t=>{
 await isolated(t);
 process.env.EQUATIONLAB_NATIVE_PORT='37952';
 let response=new Response(null,{status:503});
 t.mock.method(globalThis,'fetch',async(_url,{signal})=>{
  assert.ok(signal instanceof AbortSignal);
  if(!response)return new Promise(()=>{});
  return response;
 });
 assert.deepEqual(await notifyFontReload(),{synced:false,status:503});
 response=new Response(null,{status:204});
 assert.deepEqual(await notifyFontReload(),{synced:true,status:204});
 response=null;
 t.mock.timers.enable({apis:['setTimeout']});
 const expired=notifyFontReload();
 t.mock.timers.tick(751);
 assert.deepEqual(await expired,{synced:false,reason:'timeout'});
});

test('cancelled rendering skips parse and raster work, preserving shared callers and exact PNG storage',async t=>{
 await isolated(t);
 const aborted=AbortSignal.abort();
 await assert.rejects(renderNative(Buffer.alloc(0),{signal:aborted}),{name:'AbortError'});
 const source=makeNewOle('x+z'),controller=new AbortController();
 const losing=renderNative(source,{signal:controller.signal});
 const winning=renderNative(source);
 controller.abort();
 await assert.rejects(losing,{name:'AbortError'});
 const {png}=await winning;
 assert.ok(png.length>0);
 assert.equal(png.buffer.byteLength,png.length);
 const scheduler=createRenderScheduler(),before=nativeRendererStats().helperRequests;
 const job=scheduler.enqueue(()=>{
  scheduler.cancel('ordinary');
  return renderNative(source);
 },{lane:'interactive',id:'ordinary'});
 assert.deepEqual(await job,{cancelled:true});
 assert.equal(nativeRendererStats().helperRequests,before);
 assert.deepEqual((await renderNative(source)).png,png);
});
