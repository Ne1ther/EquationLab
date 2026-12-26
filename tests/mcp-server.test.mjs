import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { startMcpServer } from '../src/mcp-server.mjs';
import { makeNewOle } from '../src/new-formula.mjs';

const latest = '2025-06-18';
const request = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
const initialize = (protocolVersion = latest) => request(0, 'initialize', {
  protocolVersion, capabilities: {}, clientInfo: { name: 'test', version: '1' },
});
const ready = request(undefined, 'notifications/initialized');
const call = (id, name, args = {}) => request(id, 'tools/call', { name: 'equationlab_' + name, arguments: args });
const lines = (...messages) => messages.map(message => JSON.stringify(message) + '\n').join('');
const parseLines = buffer => buffer.toString().trimEnd().split('\n').map(line => JSON.parse(line));

async function run(chunks) {
  const replies = [];
  const output = new Writable({ write(chunk, _, done) { replies.push(chunk); done(); } });
  await startMcpServer({ input: Readable.from(chunks), output });
  return Buffer.concat(replies);
}

async function calls(...messages) {
  const [init, ...replies] = parseLines(await run([lines(initialize(), ready, ...messages)]));
  assert.equal(init.result.protocolVersion, latest);
  assert.deepEqual(replies.map(response => response.id), messages.map(message => message.id));
  return replies;
}

function data(reply) {
  assert.equal(reply.result?.isError, false, JSON.stringify(reply.error ?? reply.result?.content[0].text));
  assert.deepEqual(reply.result.structuredContent, JSON.parse(reply.result.content[0].text));
  return reply.result.structuredContent;
}

test('bin/equationlab mcp writes only JSON-RPC replies, with closed tool schemas', () => {
  const command = fileURLToPath(new URL('../bin/equationlab', import.meta.url));
  const child = spawnSync(process.execPath, [command, 'mcp'], {
    input: lines(initialize(), ready, request('ping', 'ping'), request(2, 'tools/list'), call(3, 'doctor')),
    timeout: 30000, encoding: 'utf8',
  });
  assert.equal(child.status, 0, child.stderr);
  const replies = parseLines(child.stdout);
  assert.deepEqual(replies.map(message => message.id), [0, 'ping', 2, 3]);
  assert.ok(replies.every(message => message.jsonrpc === '2.0'));
  assert.equal(replies[0].result.capabilities.tools.listChanged, false);
  assert.deepEqual(replies[1].result, {});
  const tools = replies[2].result.tools;
  assert.deepEqual(tools.map(t => t.name).sort(), [
    'audit_docx', 'convert_omml', 'create_docx', 'doctor', 'edit_docx', 'export_tex', 'format_docx', 'inspect_document', 'migrate_tex',
    'number_docx', 'recognize_formula_image', 'render_formula', 'validate_formula',
  ].map(name => 'equationlab_' + name));
  for (const tool of tools) {
    assert.ok(tool.description);
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.ok(!Object.hasOwn(tool, 'command'));
  }
  assert.equal(data(replies[3]).version, replies[0].result.serverInfo.version);
});

test('invalid initialize requests leave tools locked and allow a corrected handshake', async () => {
  const { params } = initialize();
  const invalid = [
    undefined, null, [], 'invalid', {},
    ...[undefined, 1, '', '  '].map(protocolVersion => ({ ...params, protocolVersion })),
    ...[undefined, null, [], false].map(capabilities => ({ ...params, capabilities })),
    ...[undefined, null, [], {}, { name: 1 }, { name: ' ' }, { name: 'test', version: 1 }]
      .map(clientInfo => ({ ...params, clientInfo })),
  ];
  const messages = invalid.flatMap((value, i) => [
    request(2 * i, 'initialize', value), call(2 * i + 1, 'validate_formula', { latex: 'x' }),
  ]);
  const replies = parseLines(await run([lines(...messages,
    request('retry', 'initialize', { ...params, clientInfo: { name: 'test' } }), ready, request('list', 'tools/list'),
  )]));
  for (const [i, message] of messages.entries()) {
    assert.equal(replies[i].id, message.id);
    assert.equal(replies[i].error?.code, i % 2 ? -32002 : -32602, JSON.stringify(message));
  }
  assert.equal(replies.at(-2).result.protocolVersion, latest);
  assert.ok(replies.at(-1).result.tools.length);
});

test('negotiates legacy versions, handles March batches and offers the latest supported fallback', async () => {
  for (const version of ['2024-11-05', '2025-03-26', '2099-12-31']) {
    const batch = [request(10, 'ping'), ready, request(11, 'ping')];
    const [init, doctor, response] = parseLines(await run([lines(initialize(version), ready, call(1, 'doctor'), batch)]));
    assert.equal(init.result.protocolVersion, version === '2099-12-31' ? latest : version);
    assert.equal(JSON.parse(doctor.result.content[0].text).version, init.result.serverInfo.version);
    if (version === '2025-03-26') assert.deepEqual(response.map(r => r.id), [10, 11]);
    else assert.equal(response.error.code, -32600);
  }
});

test('Content-Length counts UTF-8 bytes across arbitrary splits and back-to-back frames', async () => {
  function frame(message) {
    const body = JSON.stringify(message, null, 2);
    return 'Content-Length: ' + Buffer.byteLength(body) + '\r\nContent-Type: application/json\r\n\r\n' + body;
  }
  const wire = Buffer.from(frame(initialize()) + frame(ready) + frame(request('中文🙂', 'ping')) + lines(request(2, 'ping')));
  for (const chunks of [[wire], Array.from(wire, byte => Buffer.of(byte))]) {
    let response = await run(chunks);
    for (const id of [0, '中文🙂']) {
      const end = response.indexOf('\r\n\r\n') + 4;
      const length = Number(response.subarray(0, end).toString().match(/^Content-Length: (\d+)/i)[1]);
      assert.equal(JSON.parse(response.subarray(end, end + length)).id, id);
      response = response.subarray(end + length);
    }
    assert.deepEqual(parseLines(response), [{ jsonrpc: '2.0', id: 2, result: {} }]);
  }
  const incomplete = await run(['Content-Length: 7\r\n\r\n{}']);
  assert.equal(JSON.parse(incomplete.toString().split('\r\n\r\n')[1]).error.code, -32700);
});

test('bad JSON and protocol errors do not prevent subsequent calls', async () => {
  const replies = parseLines(await run(['{oops\n', lines(
    null, request(0, 'tools/list'), initialize(), ready, request(1, 'unknown'), call(2, 'unknown'),
    call(3, 'doctor', { extra: true }), call(4, 'inspect_document', { input: 'a.pptx', index: -1 }),
    call(5, 'validate_formula', { latex: ' ' }), call(6, 'render_formula', { latex: 'y', dpi: '72' }),
    call(7, 'create_docx', { out: 'new.docx', formulas: [{ latex: 'x', mode: 'bad' }] }),
    call(8, 'edit_docx', { input: 'a.docx', out: 'b.docx', sourceSha256: 'a'.repeat(64), edits: [{ index: 0, latex: 'x' }] }),
    request(9, 'ping'),
  )]));
  assert.deepEqual(replies.map(reply => reply.error?.code), [
    -32700, -32600, -32002, undefined, -32601, -32602, -32602, -32602, -32602, -32602, -32602, -32602, undefined,
  ]);
  assert.match(replies.at(-2).error.message, /edits\[0\].nativeSha256/);
});

test('formula errors are tool results and the next render can stay in memory', async () => {
  const [invalid, render] = await calls(
    call(1, 'validate_formula', { latex: '\\frac{' }), call(2, 'render_formula', { latex: 'x' }),
  );
  assert.equal(invalid.result.isError, true);
  assert.ok(invalid.result.structuredContent.error);
  assert.match(data(render).svg, /<svg\b/);
});

test('inspect_document routes PPTX summary, query and index and denies DOCX edits on slides', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'el-mcp-deck-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, 'slides.PPTX');
  const zip = new JSZip();
  const ns = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const link = target => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="r1" Target="' + target + '"/></Relationships>';
  zip.file('ppt/presentation.xml', '<p:presentation ' + ns + '><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>');
  zip.file('ppt/_rels/presentation.xml.rels', link('slides/slide1.xml'));
  zip.file('ppt/slides/slide1.xml', '<p:sld ' + ns + '><p:graphicFrame><p:oleObj progId="Equation.DSMT4" r:id="r1"/></p:graphicFrame></p:sld>');
  zip.file('ppt/slides/_rels/slide1.xml.rels', link('../embeddings/oleObject1.bin'));
  zip.file('ppt/embeddings/oleObject1.bin', makeNewOle('y+1'));
  await writeFile(input, await zip.generateAsync({ type: 'nodebuffer' }));
  const [summary, rows, detail, write] = await calls(
    call(1, 'inspect_document', { input, summary: true, slide: 1 }),
    call(2, 'inspect_document', { input, query: 'y+1' }),
    call(3, 'inspect_document', { input, index: 0 }),
    call(4, 'format_docx', { input, sourceSha256: '0'.repeat(64), out: join(dir, 'copy.docx'), size: 12 }),
  );
  assert.equal(data(summary).matchedCount, 1);
  assert.equal(data(rows).equations[0].slideNumber, 1);
  assert.equal(data(detail).equation.latex, 'y+1');
  assert.equal(write.error.code, -32602);
  assert.equal((await readdir(dir)).length, 1);
});

test('the tools validate, render, inspect, preflight, audit and edit a hash-bound copy', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'el-mcp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, '公式.docx'), out = join(dir, 'edited.docx'), svg = join(dir, 'preview.svg');
  const latex = 'x+1';
  const create = { out: input, formulas: [latex, { latex: 'x+2', mode: 'numbered-right' }], mode: 'inline', preset: 'ieee', compactInline: true };
  const [validation, render, created, duplicate, inventory, audit] = await calls(
    call(1, 'validate_formula', { latex }),
    call(2, 'render_formula', { latex, out: svg }),
    call(3, 'create_docx', create), call(4, 'create_docx', create),
    call(5, 'inspect_document', { input }), call(6, 'audit_docx', { input }),
  );
  assert.equal(data(validation).ok, true);
  data(render);
  assert.match(await readFile(svg, 'utf8'), /<svg\b/);
  assert.equal(duplicate.result.isError, true);
  const { sourceSha256, equations } = data(inventory);
  assert.equal(data(created).outputSha256, sourceSha256);
  assert.equal(data(audit).sourceSha256, sourceSha256);
  assert.equal(equations.length, 2);
  const source = await readFile(input);
  const edit = { input, out, sourceSha256, edits: [{ index: 0, nativeSha256: equations[0].nativeSha256, latex: 'x+3' }] };
  const badHash = '0'.repeat(64);
  const [format, number, stale, wrong, conflict] = await calls(
    call(7, 'format_docx', { input, sourceSha256, size: 12, dryRun: true }),
    call(8, 'number_docx', { input, sourceSha256, format: '(#E1)', dryRun: true }),
    call(9, 'edit_docx', { ...edit, sourceSha256: badHash }),
    call(10, 'edit_docx', { ...edit, edits: [{ ...edit.edits[0], nativeSha256: badHash }] }),
    call(11, 'edit_docx', { ...edit, out: input }),
  );
  assert.equal(data(format).dryRun, true);
  assert.equal(data(number).dryRun, true);
  for (const reply of [stale, wrong, conflict]) assert.equal(reply.result.isError, true);
  assert.match(wrong.result.structuredContent.hint, /equationlab_inspect_document/);
  assert.equal((await readdir(dir)).length, 2);
  const [edited, verified, styled, numbered] = await calls(
    call(12, 'edit_docx', edit), call(13, 'inspect_document', { input: out }),
    call(14, 'format_docx', { input, out: join(dir, 'style.docx'), sourceSha256, size: 12, font: 'Times New Roman' }),
    call(15, 'number_docx', { input, out: join(dir, 'number.docx'), sourceSha256, format: '[#E1]', allowSkipped: true }),
  );
  assert.equal(data(edited).outputSha256, data(verified).sourceSha256);
  assert.equal(data(verified).equations[0].latex, 'x+3');
  assert.equal(data(verified).equations[1].nativeSha256, equations[1].nativeSha256);
  assert.equal(data(styled).changed, true);
  assert.equal(data(numbered).changed, true);
  assert.deepEqual(await readFile(input), source);
});

test('MCP verifies macOS families for create, edit and format, including individual native style slots', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'el-fonts-mcp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'first.docx'), second = join(dir, 'second.docx'), third = join(dir, 'third.docx');
  const [created, firstRead] = await calls(
    call(1, 'create_docx', { out: first, formulas: ['x+1'], font: 'Avenir Next' }),
    call(2, 'inspect_document', { input: first, index: 0 }),
  );
  assert.equal(data(firstRead).equation.typography.styles[2].font, 'Avenir Next');
  const edit = { index: 0, nativeSha256: data(firstRead).equation.nativeSha256,
    typography: { styles: { 3: { font: 'Georgia' }, 12: { font: 'PingFang SC' } } } };
  const [edited, secondRead] = await calls(
    call(3, 'edit_docx', { input: first, out: second, sourceSha256: data(created).outputSha256, edits: [edit] }),
    call(4, 'inspect_document', { input: second, index: 0 }),
  );
  const styles = data(secondRead).equation.typography.styles;
  assert.equal(styles[2].font, 'Georgia');
  assert.equal(styles[11].font, 'PingFang SC');
  const opts = { input: second, out: third, sourceSha256: data(edited).outputSha256 };
  const [unsafe, formatted, lastRead] = await calls(
    call(5, 'format_docx', { ...opts, font: 'Unverified Font' }),
    call(6, 'format_docx', { ...opts, font: 'Avenir Next' }),
    call(7, 'inspect_document', { input: third, index: 0 }),
  );
  assert.equal(unsafe.result.isError, true);
  assert.equal(data(formatted).summary.ready, 1);
  assert.equal(data(lastRead).equation.typography.styles[2].font, 'Avenir Next');
});

test('MCP keeps ping responsive with 17 inspections and rejects overflow without losing replies',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'el-mcp-overload-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const input=join(dir,'source.docx');
  await calls(call(999,'create_docx',{out:input,formulas:['x']}));
  const work=Array.from({length:17},(_,i)=>call(i+1,'inspect_document',{input}));
  const [, ...replies]=parseLines(await run([lines(initialize(),...work,request('ping','ping'))]));
  assert.equal(replies.length,18);
  assert.equal(replies.find(r=>r.id===17).error.code,-32000);
  assert.ok(replies.findIndex(r=>r.id==='ping')<replies.findIndex(r=>r.id===1));
  assert.equal(replies.filter(r=>r.result?.structuredContent?.equationCount===1).length,16);
});

test('MCP March batches have both a request count and a cumulative response budget', async()=>{
  const init=initialize('2025-03-26');
  const batch=Array.from({length:33},(_,i)=>request(i,'ping'));
  const [,count]=parseLines(await run([lines(init,batch)]));
  assert.match(count.error.message,/32/);
  const large=Array.from({length:32},()=>request('x'.repeat(512*1024-4096),'tools/list'));
  const [,size]=parseLines(await run([lines(init,large)]));
  assert.match(size.error.message,/response exceeds 16 MiB/);
});

test('MCP accepts full typography, create size and inspect-bound character and ruler edits', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'el-mcp-typography-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const input=join(dir,'source.docx'),out=join(dir,'edited.docx');
  const [created,inspect]=await calls(call(1,'create_docx',{out:input,formulas:['x'],size:17}),call(2,'inspect_document',{input,index:0}));
  const {equation,sourceSha256}=data(inspect);
  assert.equal(data(created).outputSha256,sourceSha256);
  assert.equal(equation.typography.sizes[0].value,'17');
  const typography={fullSize:19,styles:{3:{style:3}},sizes:{1:{unit:'%',value:'56'}},
    spaces:{0:{unit:'%',value:135}},extraSizes:{2:{unit:'pt',value:'1.25'}}};
  const ruler=[{position:512,type:2}],replacements={[equation.characters[0].offset]:'y'};
  const [plan,edit,detail]=await calls(
    call(3,'format_docx',{input,sourceSha256,typography,dryRun:true}),
    call(4,'edit_docx',{input,sourceSha256,out,edits:[{index:0,nativeSha256:equation.nativeSha256,replacements,ruler,typography}]}),
    call(5,'inspect_document',{input:out,index:0}));
  assert.equal(data(plan).summary.ready,1);
  assert.equal(data(edit).outputSha256,data(detail).sourceSha256);
  const result=data(detail).equation;
  assert.deepEqual(result.ruler,ruler);
  assert.equal(result.characters[0].char,'y');
  assert.equal(result.typography.sizes[0].value,'19');
  assert.equal(result.typography.spaces[0].value,'135');
  assert.equal(result.typography.extraSizes[2].value,'1.25');
});
