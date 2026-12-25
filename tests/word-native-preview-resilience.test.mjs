import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {createDocx, flatOpc, hash, inspectDocx, replaceDocxEquation} from '../src/document.mjs';
import {applyTypography, preflightTypography} from '../src/document-typography.mjs';
import {desktopRequest} from '../src/desktop-rpc.mjs';
import {nativeSessionOperation as sessionOperation} from '../src/word-native-session.mjs';
import {characters, inspectOle, makeOle, parseNative, wrapNative} from '../src/native.mjs';

const comment = Buffer.from('text/plain\0Imported formula\0');
const cases = ['z', '\\mathbf{z}', '\\vec{z}'];
let nextSession = 1;
const originalFetch = globalThis.fetch;
const calls = [];

test.before(() => {
  globalThis.fetch = async (url, options) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.origin, 'http://127.0.0.1:37952');
    const operation = endpoint.pathname.slice('/api/'.length);
    calls.push(operation);
    try {
      const response = await sessionOperation(operation, JSON.parse(options.body));
      return {ok: true, json: async () => response};
    } catch (error) {
      return {ok: false, json: async () => ({error: error.message})};
    }
  };
});
test.afterEach(() => { calls.length = 0; });
test.after(() => { globalThis.fetch = originalFetch; });

function withExtension(latex, type, payload, inBody = false) {
  const source = inspectOle(makeOle(latex));
  const line = source.parsed.records.find(record => record.type === 1);
  const offset = inBody ? line.children[0].start : source.parsed.records.find(record => record.type === 18).end;
  return insertNativeBytes(source, offset, Buffer.concat([Buffer.from([type, payload.length]), payload]));
}

function insertNativeBytes(source, offset, bytes) {
  const data = Buffer.concat([source.data.subarray(0, offset), bytes, source.data.subarray(offset)]);
  source.header.writeUInt32LE(data.length, 8);
  return Buffer.concat([source.header, data]);
}

function assertThumbnail(image) {
  assert.match(image, /^data:image\/png;base64,/);
  const thumbnail = Buffer.from(image.split(',')[1], 'base64');
  assert.ok(thumbnail.readUInt32BE(16) > 1 && thumbnail.readUInt32BE(20) > 1);
}

async function isolatedWord(t, native, document) {
  const session = String(nextSession++);
  const {ticket} = await sessionOperation('native-open', {session, native: native.toString('base64'), ...document ? {document} : {}});
  t.after(async () => {
    await sessionOperation('native-cancel', {ticket}).catch(() => {});
    await sessionOperation('native-poll', {ticket, session}).catch(() => {});
  });
  const request = (action, payload = {}) => desktopRequest({action, payload: {ticket, ...payload}});
  const read = await request('wordSessionRead');
  return {
    request, read,
    save: payload => request('wordSessionSave', {input: read.activePath, index: 0, ...payload}),
    poll: () => sessionOperation('native-poll', {ticket, session})
  };
}

test('a Word session opened from record 199 can save another equation in the same full snapshot', async t => {
  const protectedNative = withExtension('z_{0}', 199, Buffer.from([1, 2, 3]), true);
  const input = await createDocx([{latex: 'z_{0}'}, {latex: 'y_{1}'}]);
  const {objects,zip} = await inspectDocx(input);
  zip.file(objects[0].path, wrapNative(protectedNative));
  const documentIdentity = 'protected-word-owner';
  const ooxml = await flatOpc(await zip.generateAsync({type: 'nodebuffer'}));
  const word = await isolatedWord(t, protectedNative, {ooxml,index:0,name:'Fixture',identity:documentIdentity,snapshot:1});
  const [owner,row] = word.read.objects;
  assert.equal(owner.formulaIssue.recordType, 199);
  assert.equal(row.error, null);
  const target = {index:1,expectedNativeSha256:row.nativeSha256,documentIdentity};
  const details = await word.request('wordSessionObject', {index:row.index,documentIdentity,documentSnapshot:1,nativeSha256:row.nativeSha256});
  const offset = details.characters.find(character => character.char === '1').offset;
  await assert.rejects(word.save({mode:'rebuild',latex:'z_{2}'}), /199/);
  await assert.rejects(word.save({mode:'rebuild',latex:'z_{2}',target:{...target,index:0,expectedNativeSha256:owner.nativeSha256}}), /199/);
  await assert.rejects(word.save({mode:'characters',replacements:{[offset]:'2'},target:{...target,expectedNativeSha256:owner.nativeSha256}}), /保存目标已变化/);
  assert.equal(calls.filter(operation => operation === 'native-complete').length, 0);
  await word.save({mode:'characters',replacements:{[offset]:'2'},target});
  const result = await word.poll();
  assert.equal(result.state, 'complete');
  assert.deepEqual(result.target, target);
  assert.equal(calls.filter(operation => operation === 'native-complete').length, 1);
  const after = await isolatedWord(t, Buffer.from(result.native, 'base64'));
  assert.equal(after.read.objects[0].latex, 'y_{2}');
});

for (const base of cases) {
  const latex = `${base}_{0}`, edited = `${base}_{1}`;
  test(`isolated Word reads and round-trips MTEF comments in ${latex}`, async t => {
    const native = withExtension(latex, 102, comment);
    const unchanged = await isolatedWord(t, native);
    assert.equal(unchanged.read.objects[0].latex, latex);
    assert.equal(unchanged.read.objects[0].error, null);
    const inspected = await desktopRequest({action: 'inspect', payload: {path: unchanged.read.activePath}});
    assertThumbnail(inspected.objects[0].image);
    await unchanged.save({mode: 'rebuild', latex});
    assert.deepEqual(Buffer.from((await unchanged.poll()).native, 'base64'), native);

    const second = await isolatedWord(t, native);
    await second.save({mode: 'rebuild', latex: edited});
    const result = await second.poll();
    const rebuilt = parseNative(Buffer.from(result.native, 'base64'));
    const metadata = rebuilt.parsed.records.find(record => record.type === 102);
    assert.ok(metadata);
    assert.deepEqual(rebuilt.data.subarray(metadata.end - comment.length, metadata.end), comment);
    assert.equal(Buffer.from(result.pdf, 'base64').subarray(0, 5).toString(), '%PDF-');
    const reopened = await isolatedWord(t, Buffer.from(result.native, 'base64'));
    assert.equal(reopened.read.objects[0].latex, edited);
  });
}

test('isolated Word preserves unknown extension bytes and rejects a write before transport', async t => {
  const native = withExtension('z_0', 199, Buffer.from([1, 2, 3]), true);
  const word = await isolatedWord(t, native);
  const object = word.read.objects[0];
  assert.equal(object.latex, 'z_{0}');
  assert.match(object.formulaMessages.zh, /只读.*199|199.*只读/);
  assert.match(object.formulaMessages.en, /199.*Editing is disabled/);
  assert.equal(object.image, null);
  const inspected = await desktopRequest({action: 'inspect', payload: {path: word.read.activePath}});
  assertThumbnail(inspected.objects[0].image);
  await assert.rejects(word.save({mode: 'rebuild', latex: 'z_1'}), /199/);
  const offset = characters(parseNative(native).parsed).find(character => character.char === '0')?.offset;
  assert.ok(Number.isInteger(offset));
  await assert.rejects(word.save({mode: 'characters', replacements: {[offset]: '1'}}), /199/);
  assert.ok(!calls.includes('native-complete'));
  assert.deepEqual(await word.poll(), {state: 'editing'});
});

test('a nudged line has a Word preview but cannot be rebuilt from its copyable LaTeX', async t => {
  const source = inspectOle(makeOle('z_0'));
  const line = source.parsed.records.find(record => record.type === 1);
  source.data[line.start + 1] |= 8;
  const native = insertNativeBytes(source, line.start + 2, Buffer.from([129, 128]));
  const word = await isolatedWord(t, native);
  const inspected = await desktopRequest({action: 'inspect', payload: {path: word.read.activePath}});
  const object = inspected.objects[0];
  assertThumbnail(object.image);
  assert.equal(object.latex, 'z_{0}');
  assert.match(object.formulaMessages.zh, /只读/);
  assert.match(object.formulaMessages.en, /Structure is read-only/);
  assert.equal(object.charactersOnly,true);
  assert.equal(object.error,null);
  const offset=object.characters.find(item=>item.char==='0').offset;
  const edit={mode:'characters',replacements:{[offset]:'1'}};
  const preview=await desktopRequest({action:'editPreview',payload:{input:word.read.activePath,index:0,...edit}});
  assert.equal(preview.latex,'z_{1}');
  await assert.rejects(word.save({mode: 'rebuild', latex: 'z_1'}));
  assert.ok(!calls.includes('native-complete'));
  assert.deepEqual(await word.poll(), {state: 'editing'});
  await word.save(edit);
  const result=await word.poll();
  const expected=Buffer.from(native);
  expected.writeUInt16LE('1'.charCodeAt(0),28+offset);
  assert.deepEqual(Buffer.from(result.native,'base64'),expected);
});

test('a no-op DOCX copy keeps the exact source package with an inline MTEF comment', async () => {
  const native = withExtension('z_0', 102, comment, true);
  const source = await createDocx([{ole: wrapNative(native)}]);
  assert.deepEqual(await replaceDocxEquation(source, 0, 'z_{0}'), source);
  const updated = await replaceDocxEquation(source, 0, 'z_2');
  const {objects: [object]} = await inspectDocx(updated);
  assert.equal(object.latex, 'z_{2}');
  assert.equal(inspectOle(object.ole).parsed.records.find(record => record.type === 1).children.some(record => record.type === 102), false);
});

test('native completion protects both the captured owner and an alternate snapshot target', async t => {
  const valid = inspectOle(makeOle('z_{0}')).native;
  const protectedNative = withExtension('z_{0}', 199, Buffer.from([1, 2, 3]), true);
  const document = await createDocx([{ole: wrapNative(valid)}, {latex: 'z_{0}'}]);
  const {objects} = await inspectDocx(document);
  const zip = await JSZip.loadAsync(document);
  zip.file(objects[1].path, wrapNative(protectedNative));
  const documentIdentity = 'preview-resilience', ooxml = await flatOpc(await zip.generateAsync({type: 'nodebuffer'}));
  for (const {source, target} of [
    {source: protectedNative},
    {source: valid, target: {index: 1, expectedNativeSha256: hash(protectedNative), documentIdentity}}
  ]) {
    const session = String(nextSession++);
    const {ticket} = await sessionOperation('native-open', {
      session, native: source.toString('base64'),
      ...target ? {document: {ooxml, index: 0, name: 'fixture.docx', identity: documentIdentity, snapshot: 1}} : {}
    });
    t.after(async () => {
      await sessionOperation('native-cancel', {ticket});
      await sessionOperation('native-poll', {ticket, session});
    });
    const before = await sessionOperation('native-read', {ticket, session});
    await assert.rejects(sessionOperation('native-complete', {
      ticket, session, native: valid.toString('base64'), width: 35, height: 35,
      pdf: Buffer.from('%PDF-1.4\n').toString('base64'), ...target ? {target} : {}
    }), /199/);
    const after = await sessionOperation('native-read', {ticket, session});
    assert.equal(after.native, before.native);
    assert.deepEqual(await sessionOperation('native-poll', {ticket, session}), {state: 'editing'});
  }
});

test('batch typography explains protected rows in both languages and keeps their Native bytes', async () => {
  const protectedNative = withExtension('z_{0}', 199, Buffer.from([4, 5, 6]), true);
  const source = await createDocx([{latex: 'x'}, {latex: 'z_{0}'}]);
  const {objects} = await inspectDocx(source);
  const zip = await JSZip.loadAsync(source);
  zip.file(objects[1].path, wrapNative(protectedNative));
  const input = await zip.generateAsync({type: 'nodebuffer'});
  const plan = await preflightTypography(input, {typography: {fullSize: 20}});
  assert.deepEqual(plan.targets.map(target => target.status), ['ready', 'skipped']);
  assert.match(plan.targets[1].reasonMessages.zh, /199.*只读/);
  assert.match(plan.targets[1].reasonMessages.en, /199.*Editing is disabled/);
  const {buffer} = await applyTypography(input, plan);
  const result = await inspectDocx(buffer);
  assert.notEqual(result.objects[0].nativeSha256, objects[0].nativeSha256);
  assert.deepEqual(inspectOle(result.objects[1].ole).native, protectedNative);
});
