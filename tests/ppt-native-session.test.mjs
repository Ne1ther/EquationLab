import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeSessionOperation} from '../src/word-native-session.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {inspectOle,oleLatex,wrapNative} from '../src/native.mjs';
import {nativePdf} from '../src/font-renderer.mjs';

let nextSessionId = 900100n;
const sessionId = () => String(nextSessionId++);

test('PowerPoint native-open edit session round-trips with host metadata and acknowledgement', async () => {
  const initialOle = makeNewOle('x^2+1');
  const updatedOle = makeNewOle('y^2+3');
  const initialNative = inspectOle(initialOle).native;
  const updatedNative = inspectOle(updatedOle).native;
  const preview = await nativePdf(updatedOle, {forWord: true});
  const session = sessionId();

  const opened = await nativeSessionOperation('native-open', {
    session,
    host: 'powerpoint',
    acknowledgement: true,
    native: initialNative.toString('base64'),
  });
  assert.equal(opened.host, 'powerpoint');
  assert.match(opened.ticket, /^[a-f0-9]{64}$/);
  assert.equal(opened.editorUrl, `equationlab://word-edit/${opened.ticket}`);

  const read = await nativeSessionOperation('native-read', {ticket: opened.ticket});
  assert.equal(read.host, 'powerpoint');
  assert.equal(read.insertion, undefined);
  assert.equal(read.acknowledgement, true);
  assert.equal(read.native, initialNative.toString('base64'));

  const completed = await nativeSessionOperation('native-complete', {
    ticket: opened.ticket,
    session,
    native: updatedNative.toString('base64'),
    ...preview,
  });
  assert.deepEqual(completed, {ok: true, checked: true, state: 'complete'});

  const polled = await nativeSessionOperation('native-poll', {ticket: opened.ticket, session});
  assert.equal(polled.state, 'complete');
  assert.equal(polled.native, updatedNative.toString('base64'));
  assert.equal(polled.docx, undefined);
  assert.equal(polled.width, preview.width);
  assert.equal(polled.height, preview.height);
  assert.equal(oleLatex(wrapNative(Buffer.from(polled.native, 'base64'))), 'y^{2}+3');

  const statusBeforeAck = await nativeSessionOperation('native-status', {ticket: opened.ticket});
  assert.equal(statusBeforeAck.state, 'delivered');

  const acked = await nativeSessionOperation('native-ack', {ticket: opened.ticket, session, ok: true});
  assert.equal(acked.state, 'committed');
});

test('PowerPoint native-insert-open requires no Word document snapshot and completes without DOCX fragment', async () => {
  const createdOle = makeNewOle('\\sum_{i=1}^{n} i');
  const createdNative = inspectOle(createdOle).native;
  const preview = await nativePdf(createdOle, {forWord: true});
  const session = sessionId();

  const opened = await nativeSessionOperation('native-insert-open', {
    session,
    host: 'powerpoint',
    acknowledgement: true,
  });
  assert.equal(opened.host, 'powerpoint');
  assert.equal(opened.insertionReplay, undefined);

  const read = await nativeSessionOperation('native-read', {ticket: opened.ticket});
  assert.equal(read.host, 'powerpoint');
  assert.equal(read.insertion, true);
  assert.equal(read.layout, undefined);
  assert.equal(read.document, undefined);

  await assert.rejects(
    nativeSessionOperation('native-complete', {
      ticket: opened.ticket,
      session,
      native: createdNative.toString('base64'),
      ...preview,
      docx: Buffer.from('PK').toString('base64'),
    }),
    /PowerPoint insertion completion does not accept a DOCX fragment/,
  );

  const completed = await nativeSessionOperation('native-complete', {
    ticket: opened.ticket,
    session,
    native: createdNative.toString('base64'),
    ...preview,
  });
  assert.equal(completed.state, 'complete');

  await assert.rejects(
    nativeSessionOperation('native-poll', {ticket: opened.ticket, session, insertionReplay: true}),
    /Only Word insertions can replay delivery/,
  );

  const polled = await nativeSessionOperation('native-poll', {ticket: opened.ticket, session});
  assert.equal(polled.state, 'complete');
  assert.equal(polled.docx, undefined);
  assert.equal(polled.native, createdNative.toString('base64'));

  const acked = await nativeSessionOperation('native-ack', {ticket: opened.ticket, session, ok: true});
  assert.equal(acked.state, 'committed');
});

test('PowerPoint sessions reject Word-specific fields and support clean cancellation', async () => {
  const session = sessionId();
  await assert.rejects(
    nativeSessionOperation('native-insert-open', {
      session,
      host: 'powerpoint',
      acknowledgement: true,
      layout: {mode: 'inline'},
    }),
    /PowerPoint sessions do not accept Word document or numbering options/,
  );

  await assert.rejects(
    nativeSessionOperation('native-insert-open', {
      session,
      host: 'excel',
      acknowledgement: true,
    }),
    /Invalid native session host/,
  );

  const opened = await nativeSessionOperation('native-insert-open', {
    session,
    host: 'powerpoint',
    acknowledgement: true,
  });
  const cancelled = await nativeSessionOperation('native-cancel', {ticket: opened.ticket});
  assert.deepEqual(cancelled, {ok: true, state: 'cancelled'});
  const polled = await nativeSessionOperation('native-poll', {ticket: opened.ticket, session});
  assert.deepEqual(polled, {state: 'cancelled'});
});

test('PowerPoint sessions accept lightweight presentation name metadata while rejecting Word OOXML document options', async () => {
  const ole = makeNewOle('a^{2}+b^{2}=c^{2}');
  const native = inspectOle(ole).native.toString('base64');

  const openedEdit = await nativeSessionOperation('native-open', {
    session: sessionId(),
    host: 'powerpoint',
    acknowledgement: true,
    native,
    document: {name: 'Lecture 04.pptx'},
  });
  const readEdit = await nativeSessionOperation('native-read', {ticket: openedEdit.ticket});
  assert.equal(readEdit.host, 'powerpoint');
  assert.deepEqual(readEdit.document, {name: 'Lecture 04.pptx'});
  assert.equal(readEdit.documentContext.state, 'missing');
  await nativeSessionOperation('native-cancel', {ticket: openedEdit.ticket});

  const openedInsert = await nativeSessionOperation('native-insert-open', {
    session: sessionId(),
    host: 'powerpoint',
    acknowledgement: true,
    document: {name: 'Defense Deck.pptx'},
  });
  const readInsert = await nativeSessionOperation('native-read', {ticket: openedInsert.ticket});
  assert.equal(readInsert.host, 'powerpoint');
  assert.deepEqual(readInsert.document, {name: 'Defense Deck.pptx'});
  await nativeSessionOperation('native-cancel', {ticket: openedInsert.ticket});

  await assert.rejects(
    nativeSessionOperation('native-open', {
      session: sessionId(),
      host: 'powerpoint',
      acknowledgement: true,
      native,
      document: {name: 'bad.pptx', ooxml: '<pkg/>', index: 0},
    }),
    /PowerPoint sessions do not accept Word document or numbering options/,
  );
});

test('P0-3 & P0-4: PowerPoint sessions validate bound SlideID/dimensions, activationMatch, and failed insert reason', async () => {
  const createdOle = makeNewOle('a+b');
  const createdNative = inspectOle(createdOle).native;
  const preview = await nativePdf(createdOle, {forWord: true});
  const sid = sessionId();
  const openedInsert = await nativeSessionOperation('native-insert-open', {
    session: sid,
    host: 'powerpoint',
    acknowledgement: true,
    document: {
      name: 'DeckA.pptx',
      identity: 'ppt:/tmp/DeckA.pptx',
      slideId: 257,
      slideIndex: 1,
      slideWidthPt100: 96000,
      slideHeightPt100: 54000,
    },
  });
  const readInsert = await nativeSessionOperation('native-read', {ticket: openedInsert.ticket});
  assert.deepEqual(readInsert.document, {
    name: 'DeckA.pptx',
    identity: 'ppt:/tmp/DeckA.pptx',
    slideId: 257,
    slideIndex: 1,
    slideWidthPt100: 96000,
    slideHeightPt100: 54000,
  });
  await nativeSessionOperation('native-complete', {
    ticket: openedInsert.ticket,
    session: sid,
    native: createdNative.toString('base64'),
    ...preview,
  });
  await nativeSessionOperation('native-poll', {ticket: openedInsert.ticket, session: sid});
  await nativeSessionOperation('native-ack', {
    ticket: openedInsert.ticket,
    session: sid,
    ok: false,
    reason: 'target-presentation-closed',
  });
  const status = await nativeSessionOperation('native-status', {ticket: openedInsert.ticket});
  assert.deepEqual(status, {state: 'failed', reason: 'target-presentation-closed'});

  const reqId = 'e'.repeat(64);
  const editSid = sessionId();
  const openedEdit = await nativeSessionOperation('native-open', {
    session: editSid,
    host: 'powerpoint',
    acknowledgement: true,
    native: createdNative.toString('base64'),
    document: {
      name: 'DeckA.pptx',
      identity: 'ppt:/tmp/DeckA.pptx',
      requestId: reqId,
      slideId: 257,
      shapeId: 42,
      activationMatch: 'verified',
    },
  });
  const readEdit = await nativeSessionOperation('native-read', {ticket: openedEdit.ticket});
  assert.equal(readEdit.document.activationMatch, 'verified');
  assert.equal(readEdit.document.slideId, 257);
  assert.equal(readEdit.document.shapeId, 42);
  await nativeSessionOperation('native-cancel', {ticket: openedEdit.ticket});

  await assert.rejects(
    nativeSessionOperation('native-open', {
      session: sessionId(),
      host: 'powerpoint',
      acknowledgement: true,
      native: createdNative.toString('base64'),
      document: {name: 'DeckA.pptx', activationMatch: 'bogus'},
    }),
    /Invalid PowerPoint activation verification state/,
  );
});

test('PowerPoint RPC uses the unscaled PDF width for wide inserts and edits',async t=>{
 const {desktopRequest}=await import('../src/desktop-rpc.mjs');
 const {createDocx}=await import('../src/document.mjs');
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
 const {join}=await import('node:path');
 const {tmpdir}=await import('node:os');
 const dir=await mkdtemp(join(tmpdir(),'el-wide-')),input=join(dir,'original.docx');
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const ole=makeNewOle('x'),ticket='a'.repeat(64),native=inspectOle(ole).native.toString('base64');
 await writeFile(input,await createDocx([{ole}]));
 const latex='x+'.repeat(31)+'x',wide=makeNewOle(latex);
 const expected=await nativePdf(wide),clamped=await nativePdf(wide,{forWord:true});
 assert.ok(expected.width>clamped.width);
 let insertion,received;
 t.mock.method(globalThis,'fetch',async(url,{body})=>{
  if(url.endsWith('/native-read'))return {ok:true,json:async()=>({host:'powerpoint',ticket,session:'5',path:input,native,insertion})};
  assert.ok(url.endsWith('/native-complete'));
  received=JSON.parse(body);
  return {ok:true,json:async()=>({ok:true})};
 });
 for(insertion of [true,false]){
  const payload={ticket,input,latex,...insertion?{}:{mode:'rebuild',index:0}};
  await desktopRequest({action:insertion?'wordSessionInsert':'wordSessionSave',payload});
  assert.equal(received.width,expected.width);
  assert.equal(received.height,expected.height);
 }
});
