import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rename,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import JSZip from 'jszip';
import {createDocx,inspectDocx,hash} from '../src/document.mjs';
import {desktopRequest,documentSnapshotCacheStats} from '../src/desktop-rpc.mjs';

test('compact RPC snapshots retain native/numbering identity and invalidate replaced documents',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'equationlab-rpc-snapshot-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'document.docx');
 const make=latex=>createDocx([{latex,layout:{mode:'numbered-right',numberFormat:'(#C1.#E1)',chapter:1,bookmarkName:'EL_CACHE_TEST',bookmarkId:41}}],{fragment:true});
 const first=await make('x+1');await writeFile(file,first);
 const before=await inspectDocx(first),result=await desktopRequest({action:'inspect',payload:{path:file,thumbnails:false}});
 assert.equal(result.objects[0].nativeSha256,before.objects[0].nativeSha256);
 assert.deepEqual(result.objects[0].layout,before.objects[0].layout);
 assert.deepEqual(await desktopRequest({action:'inspect',payload:{path:file,thumbnails:false}}),result);
 const replacement=await make('x+2');await writeFile(join(dir,'replacement'),replacement);await rename(join(dir,'replacement'),file);
 const updated=await desktopRequest({action:'inspect',payload:{path:file,thumbnails:false}});
 assert.notEqual(updated.objects[0].nativeSha256,result.objects[0].nativeSha256);
 assert.equal(hash(await readFile(file)),hash(replacement));
 const stats=documentSnapshotCacheStats();assert.ok(stats.retainedBytes>0);assert.ok(stats.hits>0);
 assert.ok(!Object.keys(stats).some(key=>/path|document|content/i.test(key)&&!['pendingPaths','pendingContent'].includes(key)));
});

test('stored-preview fallback is lazy, repeatable and bound to replaced snapshot bytes',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'equationlab-rpc-stored-preview-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'unsupported.docx'),base=await createDocx([{latex:'x+1'}],{fragment:true});
 const broken=async latex=>{
  const zip=await JSZip.loadAsync(base),inspected=await inspectDocx(base),object=inspected.objects[0];
  const original=await inspectDocx(await createDocx([{latex}],{fragment:true}));
  const picture=await original.zip.file(original.objects[0].imagePath).async('nodebuffer');
  zip.file(object.path,Buffer.from('unsupported-ole'));
  zip.file(object.imagePath,picture);
  return {bytes:await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'}),preview:'data:image/png;base64,'+picture.toString('base64')};
 };
 const firstDocument=await broken('x+1'),secondDocument=await broken('y+2');
 await writeFile(file,firstDocument.bytes);
 const before=documentSnapshotCacheStats(),first=await desktopRequest({action:'inspect',payload:{path:file,thumbnails:false}});
 assert.ok(first.objects[0].error);assert.equal(first.objects[0].image,firstDocument.preview);
 const afterFirst=documentSnapshotCacheStats();
 const repeat=await desktopRequest({action:'inspect',payload:{path:file,thumbnails:false}});
 assert.equal(repeat.objects[0].image,first.objects[0].image);
 assert.equal(documentSnapshotCacheStats().previewMisses,afterFirst.previewMisses);
 assert.ok(afterFirst.previewMisses>before.previewMisses);
 await writeFile(join(dir,'replacement'),secondDocument.bytes);await rename(join(dir,'replacement'),file);
 const changed=await desktopRequest({action:'inspect',payload:{path:file,thumbnails:false}});
 assert.equal(changed.objects[0].image,secondDocument.preview);
});
