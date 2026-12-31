import test from 'node:test';
import assert from 'node:assert/strict';
import fs,{mkdtemp,writeFile,rename,rm,symlink} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createDocumentSnapshotCache,estimateSnapshotBytes,projectDocumentSnapshot,encodeWordProjection} from '../src/document-snapshot-cache.mjs';

async function workspace(t){
 const dir=await mkdtemp(join(tmpdir(),'equationlab-snapshot-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 return {path:name=>join(dir,name),write:(name,content)=>writeFile(join(dir,name),content)};
}
function fixture(bytes){
 return {zip:{large:Buffer.alloc(4096)},doc:{nodeType:9},objects:[{index:0,ole:Buffer.from(bytes),latex:bytes.toString(),nativeSha256:'test',imagePath:'word/media/a.png',layout:{mode:'inline'},characters:[{text:'x'}],element:{nodeType:1},partDoc:{nodeType:9},rels:{nodeType:9}}],numberFormat:null,numberingRevision:0};
}
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}

test('a private projection must match both digests, preserves geometry and does not retain the wire buffer',async t=>{
 const w=await workspace(t),bytes=Buffer.from('immutable document');
 const digest=data=>createHash('sha256').update(data).digest('hex'),sourceSha256=digest(bytes);
 const data=fixture(bytes);
 data.objects[0].wordPreview={inline:true,widthTwips:3100,retainedPosition:-7.5,oldFrame:{width:28,height:16}};
 data.objects[0].characters[0].fontPosition=undefined;
 const expected=projectDocumentSnapshot(data,null);
 const encoded=encodeWordProjection(expected,sourceSha256);
 const binding={sourceSha256,projectionSha256:digest(encoded)};
 const cache=createDocumentSnapshotCache({inspect:async()=>assert.fail('unexpected DOCX parse')});
 await w.write('doc',bytes);
 const load=()=>cache.get(w.path('doc'),{binding});
 await w.write('doc.snapshot',Buffer.from('corrupt'));
 await assert.rejects(load(),/projection changed/);
 const unrelated=encodeWordProjection(expected,digest('different document'));
 await w.write('doc.snapshot',unrelated);
 await assert.rejects(cache.get(w.path('doc'),{binding:{...binding,projectionSha256:digest(unrelated)}}),/another document/);
 assert.equal(cache.stats().entries,0);
 await w.write('doc.snapshot',encoded);
 const [a,b]=await Promise.all([load(),load()]);
 assert.deepEqual(a.document,expected);
 assert.strictEqual(a.document,b.document);
 await assert.rejects(cache.get(w.path('doc'),{binding:{...binding,sourceSha256:digest('different document')}}),/已变化/);
 await w.write('doc',Buffer.from('different document'));
 await assert.rejects(load(),/已变化/);
});

test('two stages can share decoded Word data only after independent validation of both files',async t=>{
 const w=await workspace(t),bytes=Buffer.from('document');
 const digest=data=>createHash('sha256').update(data).digest('hex'),sourceSha256=digest(bytes);
 const projection=encodeWordProjection(projectDocumentSnapshot(fixture(Buffer.from('private')),null),sourceSha256);
 const binding={sourceSha256,projectionSha256:digest(projection)};
 const cache=createDocumentSnapshotCache({inspect:fixture});
 await w.write('a',bytes);await w.write('a.snapshot',projection);
 const first=await cache.get(w.path('a'),{binding}),size=cache.stats().retainedBytes;
 await w.write('b',bytes);await w.write('b.snapshot','bad projection');
 await assert.rejects(cache.get(w.path('b'),{binding}),/projection changed/);
 await w.write('b.snapshot',projection);
 const next=await cache.get(w.path('b'),{binding});
 assert.strictEqual(next.document,first.document);
 assert.equal(cache.stats().retainedBytes,size);
 assert.equal(cache.stats().entries,1);
 const preview=()=>cache.get(w.path('b'),{preferWordProjection:true});
 assert.strictEqual((await preview()).document,first.document);
 assert.equal((await cache.get(w.path('b'))).document.objects[0].latex,'document');
 assert.strictEqual((await preview()).document,first.document);
 await w.write('replacement','changed');await rename(w.path('replacement'),w.path('b'));
 await assert.rejects(preview(),/已变化/);
 assert.equal((await cache.get(w.path('b'))).document.objects[0].latex,'changed');
});

test('a private projection rejects a symlink even when the target matches both digests',async t=>{
 const w=await workspace(t),bytes=Buffer.from('bound document');
 const digest=data=>createHash('sha256').update(data).digest('hex'),sourceSha256=digest(bytes);
 const encoded=encodeWordProjection(projectDocumentSnapshot(fixture(bytes),null),sourceSha256);
 const binding={sourceSha256,projectionSha256:digest(encoded)};
 const cache=createDocumentSnapshotCache({inspect:async()=>assert.fail('unexpected DOCX parse')});
 await w.write('doc',bytes);
 await w.write('other.snapshot',encoded);
 await symlink(w.path('other.snapshot'),w.path('doc.snapshot'));
 await assert.rejects(cache.get(w.path('doc'),{binding}),/projection.*unsafe/i);
 assert.equal(cache.stats().entries,0);
 assert.equal(cache.stats().files,0);
 await rename(w.path('other.snapshot'),w.path('doc.snapshot'));
 assert.equal((await cache.get(w.path('doc'),{binding})).contentHash,sourceSha256);
});

test('a Word-bound DOCX rejects same-byte symlinks even after an ordinary file-copy cache hit',async t=>{
 const w=await workspace(t),bytes=Buffer.from('bound document'),path=w.path('document.docx');
 const binding={sourceSha256:createHash('sha256').update(bytes).digest('hex')};
 const cache=createDocumentSnapshotCache({inspect:fixture,extractPreviews:async bytes=>bytes.toString()});
 await w.write('other.docx',bytes);
 await symlink(w.path('other.docx'),path);
 const load=()=>cache.get(path,{binding});
 await assert.rejects(load(),/Word.*unsafe/i);
 assert.equal(cache.stats().files,0);
 assert.equal((await cache.get(path)).contentHash,binding.sourceSha256);
 await assert.rejects(load(),/Word.*unsafe/i);
 await w.write('stage.docx',bytes);
 await rename(w.path('stage.docx'),path);
 assert.equal((await load()).contentHash,binding.sourceSha256);
 await symlink(w.path('other.docx'),w.path('swap'));
 await rename(w.path('swap'),path);
 await assert.rejects(cache.getStoredPreviews(path,binding.sourceSha256,['x'],binding),/Word.*unsafe/i);
 assert.equal(await cache.getStoredPreviewsForContent(binding.sourceSha256,['x']),null);
 assert.equal(await cache.getStoredPreviews(path,binding.sourceSha256,['x']),bytes.toString());
});

test('a Word-bound DOCX replaced by a symlink between lstat and open fails with ELOOP',async t=>{
 const w=await workspace(t),bytes=Buffer.from('bound document'),path=w.path('document.docx');
 const binding={savedSha256:createHash('sha256').update(bytes).digest('hex')};
 const cache=createDocumentSnapshotCache({inspect:fixture});
 await w.write('document.docx',bytes);
 await w.write('other.docx',bytes);
 await symlink(w.path('other.docx'),w.path('swap'));
 // Swap at the read boundary, leaving the actual open and its flags to Node.
 const read=fs.open;
 const mock=t.mock.method(fs,'open',async(file,options)=>{
  if(file===path)await rename(w.path('swap'),path);
  return read(file,options);
 });
 syncBuiltinESMExports();
 try{await assert.rejects(cache.get(path,{binding}),{code:'ELOOP'});}
 finally{mock.mock.restore();syncBuiltinESMExports();}
 assert.equal(cache.stats().files,0);
 assert.equal(cache.stats().entries,0);
});

test('snapshot accounting counts each own enumerable key once, including UTF-16 keys',()=>{
 const item=Object.create({inherited:1});
 Object.defineProperty(item,'hidden',{value:1});
 item['𝑥']=[Buffer.alloc(16),'α',true];
 const array=32+3*8+(64+16)+(16+2)+8;
 assert.equal(estimateSnapshotBytes(item),48+16+(16+4)+array);
});

test('projection keeps independent metadata and OLE without DOM, ZIP or media',()=>{
 const original=fixture(Buffer.from('formula'));
 original.hasLegacyNumbering=true;
 const snapshot=projectDocumentSnapshot(original,{font:'Times'});
 assert.deepEqual(Object.keys(snapshot),['objects','numberFormat','numberingRevision','hasLegacyNumbering','typographyPreset']);
 assert.equal(snapshot.hasLegacyNumbering,true);
 assert.equal(snapshot.objects[0].element,undefined);
 assert.equal(snapshot.objects[0].partDoc,undefined);
 assert.equal(snapshot.objects[0].rels,undefined);
 assert.equal(snapshot.zip,undefined);
 original.objects[0].ole.fill(0);original.objects[0].layout.mode='changed';
 assert.equal(snapshot.objects[0].ole.toString(),'formula');
 assert.equal(snapshot.objects[0].layout.mode,'inline');
 assert.ok(estimateSnapshotBytes(snapshot)<estimateSnapshotBytes(original));
});

test('identity invalidates modified paths and equal content reuses a snapshot',async t=>{
 const w=await workspace(t);await w.write('a','first');await w.write('b','first');let count=0;
 const cache=createDocumentSnapshotCache({inspect:async bytes=>{count++;return fixture(bytes);}});
 const a=await cache.get(w.path('a')),same=await cache.get(w.path('a')),b=await cache.get(w.path('b'));
 assert.strictEqual(a.document,same.document);assert.strictEqual(a.document,b.document);assert.equal(count,1);
 await w.write('replacement','other');await rename(w.path('replacement'),w.path('a'));
 const changed=await cache.get(w.path('a'));
 assert.notEqual(changed.contentHash,a.contentHash);assert.equal(changed.document.objects[0].latex,'other');
 assert.strictEqual((await cache.get(w.path('b'))).document,b.document);assert.equal(count,2);
 assert.equal(cache.stats().misses,2);assert.ok(cache.stats().hits>=2);
});

test('LRU tracks retained estimates, evicts least recently used, and skips oversized snapshots',async t=>{
 const w=await workspace(t);for(const n of ['a','b','c'])await w.write(n,n);
 let count=0;const expected=estimateSnapshotBytes(projectDocumentSnapshot(fixture(Buffer.from('a')),null));
 const cache=createDocumentSnapshotCache({inspect:async bytes=>{count++;return fixture(bytes);},maxBytes:expected*2,maxEntries:2});
 await cache.get(w.path('a'));await cache.get(w.path('b'));await cache.get(w.path('a'));await cache.get(w.path('c'));
 assert.equal(cache.stats().entries,2);assert.equal(cache.stats().retainedBytes,expected*2);
 await cache.get(w.path('a'));assert.equal(count,3);await cache.get(w.path('b'));assert.equal(count,4);
 const tiny=createDocumentSnapshotCache({inspect:async bytes=>fixture(bytes),maxBytes:expected-1});
 await tiny.get(w.path('a'));assert.equal(tiny.stats().entries,0);assert.equal(tiny.stats().retainedBytes,0);
});

test('concurrent same paths and equal content coalesce, and failed parses can retry',async t=>{
 const w=await workspace(t);await w.write('a','same');await w.write('b','same');const gate=deferred();let count=0;
 const cache=createDocumentSnapshotCache({inspect:async bytes=>{count++;await gate.promise;return fixture(bytes);}});
 const requests=[cache.get(w.path('a')),cache.get(w.path('a')),cache.get(w.path('b'))];
 // Wait until both paths reached parsing before releasing it.
 while(cache.stats().pendingPaths<2||cache.stats().pendingContent<1)await new Promise(resolve=>setImmediate(resolve));
 gate.resolve();const results=await Promise.all(requests);
 assert.equal(count,1);assert.strictEqual(results[0].document,results[2].document);
 assert.equal(cache.stats().pendingPaths,0);assert.equal(cache.stats().pendingContent,0);
 let attempts=0;const failing=createDocumentSnapshotCache({inspect:async bytes=>{if(++attempts===1)throw Error('bad document');return fixture(bytes);}});
 await assert.rejects(failing.get(w.path('a')),/bad document/);
 assert.equal(failing.stats().entries,0);assert.equal(failing.stats().files,0);
 assert.equal((await failing.get(w.path('a'))).document.objects[0].latex,'same');assert.equal(attempts,2);
});

test('preview extraction binds bytes to the requested content and rejects changes during extraction',async t=>{
 const w=await workspace(t);await w.write('a','first');const gate=deferred(),started=deferred();let calls=0;
 const cache=createDocumentSnapshotCache({inspect:async bytes=>fixture(bytes),extractPreviews:async (bytes,paths)=>{calls++;started.resolve();await gate.promise;return paths.map(path=>[path,bytes.toString()]);}});
 const first=await cache.get(w.path('a'));
 const pending=cache.getStoredPreviews(w.path('a'),first.contentHash,['word/media/a.png']);await started.promise;
 await w.write('next','other');await rename(w.path('next'),w.path('a'));gate.resolve();
 await assert.rejects(pending,/changed/);
 await assert.rejects(cache.getStoredPreviews(w.path('a'),first.contentHash,['word/media/a.png']),/changed/);
 assert.equal(calls,1);
 const latest=await cache.get(w.path('a'));
 assert.deepEqual(await cache.getStoredPreviews(w.path('a'),latest.contentHash,['word/media/a.png']),[['word/media/a.png','other']]);
});


test('a replacement during parsing cannot bind old content to the new file identity',async t=>{
 const w=await workspace(t);await w.write('a','old');const gate=deferred(),started=deferred();
 const cache=createDocumentSnapshotCache({inspect:async bytes=>{started.resolve();await gate.promise;return fixture(bytes);}});
 const pending=cache.get(w.path('a'));await started.promise;await w.write('replacement','new');await rename(w.path('replacement'),w.path('a'));gate.resolve();
 await assert.rejects(pending,/changed/);assert.equal(cache.stats().files,0);
 const latest=await cache.get(w.path('a'));assert.equal(latest.document.objects[0].latex,'new');
});

test('preview batches reuse verified content, copy results, preserve path order and include empty batches',async t=>{
 const w=await workspace(t);await w.write('a','first');await w.write('b','first');let calls=0;
 const cache=createDocumentSnapshotCache({inspect:async bytes=>fixture(bytes),extractPreviews:async (bytes,paths)=>{calls++;return {paths:[...paths],image:Buffer.from(bytes)};}});
 const first=await cache.get(w.path('a'));
 const result=await cache.getStoredPreviews(w.path('a'),first.contentHash,['x','y']);
 result.image.fill(0);result.paths.push('mutated');
 const cached=await cache.getStoredPreviews(w.path('a'),first.contentHash,['x','y']);
 assert.equal(calls,1);assert.equal(cached.image.toString(),'first');assert.deepEqual(cached.paths,['x','y']);
 cached.image.fill(0);assert.equal((await cache.getStoredPreviews(w.path('a'),first.contentHash,['x','y'])).image.toString(),'first');
 // An unknown path must hash its content before it can reuse a cached result.
 assert.equal((await cache.getStoredPreviews(w.path('b'),first.contentHash,['x','y'])).image.toString(),'first');assert.equal(calls,1);
 await cache.getStoredPreviews(w.path('a'),first.contentHash,['y','x']);assert.equal(calls,2);
 assert.deepEqual((await cache.getStoredPreviews(w.path('a'),first.contentHash,[])).paths,[]);
 await cache.getStoredPreviews(w.path('a'),first.contentHash,[]);assert.equal(calls,3);
 assert.ok(cache.stats().previewHits>=4);assert.equal(cache.stats().previewMisses,3);
});

test('preview cache never trusts a changed file or an unbound path',async t=>{
 const w=await workspace(t);await w.write('a','first');await w.write('b','other');let calls=0;
 const cache=createDocumentSnapshotCache({inspect:async bytes=>fixture(bytes),extractPreviews:async bytes=>{calls++;return bytes.toString();}});
 const first=await cache.get(w.path('a'));await cache.getStoredPreviews(w.path('a'),first.contentHash,['x']);
 await assert.rejects(cache.getStoredPreviews(w.path('b'),first.contentHash,['x']),/changed/);assert.equal(calls,1);
 await w.write('replacement','other');await rename(w.path('replacement'),w.path('a'));
 await assert.rejects(cache.getStoredPreviews(w.path('a'),first.contentHash,['x']),/changed/);assert.equal(calls,1);
 // Replacement with equal bytes can only reuse after a new stable hash.
 await w.write('replacement','first');await rename(w.path('replacement'),w.path('a'));
 assert.equal(await cache.getStoredPreviews(w.path('a'),first.contentHash,['x']),'first');assert.equal(calls,1);
});

test('preview results have an independent LRU budget and survive snapshot eviction only within it',async t=>{
 const w=await workspace(t);await w.write('a','first');let calls=0;
 const cache=createDocumentSnapshotCache({inspect:async bytes=>fixture(bytes),extractPreviews:async (_bytes,paths)=>{calls++;return {image:paths[0]};},maxEntries:0,maxPreviewEntries:2,maxPreviewBytes:4096});
 const doc=await cache.get(w.path('a'));assert.equal(cache.stats().entries,0);
 await cache.getStoredPreviews(w.path('a'),doc.contentHash,['a']);await cache.getStoredPreviews(w.path('a'),doc.contentHash,['b']);
 await cache.getStoredPreviews(w.path('a'),doc.contentHash,['a']);await cache.getStoredPreviews(w.path('a'),doc.contentHash,['c']);
 assert.equal(cache.stats().previewEntries,2);assert.ok(cache.stats().previewRetainedBytes<=4096);
 await cache.getStoredPreviews(w.path('a'),doc.contentHash,['a']);assert.equal(calls,3);
 await cache.getStoredPreviews(w.path('a'),doc.contentHash,['b']);assert.equal(calls,4);
 const small=createDocumentSnapshotCache({inspect:async bytes=>fixture(bytes),extractPreviews:async()=>({image:'large'}),maxPreviewBytes:1});
 const first=await small.get(w.path('a'));assert.deepEqual(await small.getStoredPreviews(w.path('a'),first.contentHash,['x']),{image:'large'});
 assert.equal(small.stats().previewEntries,0);assert.equal(small.stats().previewRetainedBytes,0);
});

test('unsupported extractor result types remain usable without being retained',async t=>{
 const w=await workspace(t);await w.write('a','first');let calls=0;
 const cache=createDocumentSnapshotCache({inspect:async bytes=>fixture(bytes),extractPreviews:async()=>{calls++;return new Map([['a','b']]);}});
 const doc=await cache.get(w.path('a'));
 assert.deepEqual(await cache.getStoredPreviews(w.path('a'),doc.contentHash,[]),new Map([['a','b']]));
 await cache.getStoredPreviews(w.path('a'),doc.contentHash,[]);assert.equal(calls,2);assert.equal(cache.stats().previewEntries,0);
});

test('simultaneous bindings share a read without sharing failed expectations or private projections',async t=>{
 const w=await workspace(t),bytes=Buffer.from('original'),digest=b=>createHash('sha256').update(b).digest('hex');
 const sourceSha256=digest(bytes),path=w.path('a');
 const cache=createDocumentSnapshotCache({inspect:fixture});
 const projected=encodeWordProjection(projectDocumentSnapshot(fixture(Buffer.from('private')),null),sourceSha256);
 await w.write('a',bytes);await w.write('b',bytes);await w.write('a.snapshot',projected);
 const binding={sourceSha256,projectionSha256:digest(projected)};
 const [wrong,ordinary,invalid,valid]=await Promise.allSettled([
  cache.get(path,{binding:{sourceSha256:digest('wrong')}}),
  cache.get(path,{binding:{sourceSha256}}),
  cache.get(path,{binding:{...binding,projectionSha256:digest('wrong')}}),
  cache.get(path,{binding}),
 ]);
 assert.match(wrong.reason.message,/已变化/);
 assert.match(invalid.reason.message,/projection changed/);
 assert.equal(ordinary.value.document.objects[0].latex,'original');
 assert.equal(valid.value.document.objects[0].latex,'private');
 await assert.rejects(cache.get(w.path('b'),{binding}),{code:'ENOENT'});
 assert.equal((await cache.get(path)).document.objects[0].latex,'original');
 await assert.rejects(cache.get(path,{binding:{...binding,projectionSha256:digest('other')}}),/projection changed/);
});
