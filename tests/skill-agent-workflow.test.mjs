import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const skill = join(root, 'skills/equation-lab');
const shellOnly = { skip: process.platform === 'win32' && 'The Mac Skill launcher uses /bin/sh' };

async function workspace(t) {
  const temp = await mkdtemp(join(tmpdir(), 'Equation Lab agent-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const cwd = join(temp, '第 2 章');
  await mkdir(cwd);
  return { temp, cwd };
}

function invoke(command, args, { cwd, env, input, status = 0 }) {
  const child = spawnSync(command, args, { cwd, env, input, encoding: 'utf8', timeout: 30000 });
  if (child.error) throw child.error;
  assert.equal(child.status, status, [command, ...args, child.stderr, child.stdout].join(' '));
  return child.stdout;
}

test('Mac setup uses the integration cards and never recommends an unmanaged CLI symlink', async () => {
  const guide = await readFile(join(skill, 'references/installing.md'), 'utf8');
  for (const label of ['AI 与 Agent 接入中心', '安装 CLI', '~/.local/bin/equationlab', '复制配置',
    'Claude Code', 'Codex CLI', 'AI 客户端 Skill', '安装并链接']) {
    assert.ok(guide.includes(label), label);
  }
  assert.doesNotMatch(guide, /Install or Export Skill|\bln\s+-s\b|\bequationlab cli\b/i);
});

test('App, shared Skill and chained CLI links use the bound runtime, including clean MCP stdio', shellOnly, async t => {
  const { temp, cwd } = await workspace(t);
  const resources = join(temp, 'Moved App/Equation Lab.app/Contents/Resources');
  const appSkill = join(resources, 'skills/equation-lab');
  const home = join(temp, 'Test User');
  const shared = join(home, '.agents/skills/equation-lab');
  const cli = join(home, '.local/bin/equationlab');
  const node = join(resources, 'runtime/bin/node');
  await mkdir(dirname(node), { recursive: true });
  await mkdir(dirname(cli), { recursive: true });
  await cp(skill, appSkill, { recursive: true });
  await cp(skill, shared, { recursive: true });
  await symlink(root, join(resources, 'engine'), 'dir');
  await writeFile(join(shared, '.equation-lab-resources'), resources + '\n');
  await symlink(join(shared, 'scripts/run'), join(home, 'linked launcher'));
  await symlink(relative(dirname(cli), join(home, 'linked launcher')), cli);
  // Confirm each invocation went through this runtime, even on a Mac with a separate App installed.
  await writeFile(node, '#!/bin/sh\necho used >> "$HOME/runtime.log"\nexec "$TEST_NODE" "$@"\n', { mode: 0o755 });
  const env = { HOME: home, TEST_NODE: process.execPath, PATH: '/usr/bin:/bin' };
  for (const command of [join(appSkill, 'scripts/run'), join(shared, 'scripts/run'), cli]) {
    const report = JSON.parse(invoke(command, ['doctor'], { cwd, env }));
    assert.equal(report.ok, true, report.error);
    assert.equal(report.engineReady, true);
    assert.equal(report.headless, true);
    assert.equal(report.cliPath, command);
    assert.equal(report.skillInstalled, true);
    assert.equal(typeof report.wordLiveBridge.connected, 'boolean');
  }

  const input = [
    { id: 1, method: 'initialize', params: {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'skill-test', version: '1' },
    } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'equationlab_doctor', arguments: {} } },
  ].map(message => JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n').join('');
  const stream = invoke(cli, ['mcp'], { cwd, env, input });
  const messages = stream.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(messages.map(({ id }) => id), [1, 2, 3]);
  const guide = await readFile(join(shared, 'SKILL.md'), 'utf8');
  const documented = new Set([...guide.matchAll(/`(equationlab_[a-z_]+)`/g)].map(match => match[1]));
  assert.deepEqual(documented, new Set(messages[1].result.tools.map(tool => tool.name)));
  assert.equal(JSON.parse(messages[2].result.content[0].text).cliPath, cli);
  assert.equal(await readFile(join(home, 'runtime.log'), 'utf8'), 'used\n'.repeat(4));
});

test('Skill rejects cli forwarding and accepts the same request through edit-batch', shellOnly, async t => {
  const { cwd } = await workspace(t);
  const launcher = join(skill, 'scripts/run');
  const created = JSON.parse(invoke(launcher, ['create', '--latex', 'x_j', '--out', 'in.docx'], { cwd }));
  await writeFile(join(cwd, 'edits.json'), JSON.stringify({
    sourceSha256: created.outputSha256,
    edits: [{ index: 0, expectedNativeSha256: created.equations[0].nativeSha256, latex: 'x_i', compactInline: true }],
  }));
  const batch = ['edit-batch', 'in.docx', 'edits.json', 'out.docx'];
  invoke(launcher, ['cli', ...batch], { cwd, status: 2 });
  assert.deepEqual((await readdir(cwd)).sort(), ['edits.json', 'in.docx']);
  const written = JSON.parse(invoke(launcher, batch, { cwd }));
  const after = JSON.parse(invoke(launcher, ['inspect', 'out.docx'], { cwd }));
  assert.equal(after.sourceSha256, written.outputSha256);
  assert.equal(after.equations[0].latex, 'x_{i}');
});

test('stdin workflow binds duplicates by index, keeps references and rejects a stale package hash', shellOnly, async t => {
  const { cwd } = await workspace(t);
  const launcher = join(skill, 'scripts/run');
  const run = (args, data) => JSON.parse(invoke(launcher, args, { cwd, input: JSON.stringify(data) }));
  const source = 'original formula.docx';
  const output = 'updated formula.docx';
  const validation = run(['validate', '--stdin'], ['x+1', 'x+2']);
  assert.deepEqual(validation.map(item => item.roundtripLatex), ['x+1', 'x+2']);

  const created = run(['create', '--stdin', '--out', source], {
    equations: [{ latex: 'x+1' }, { latex: 'x+1', layout: { mode: 'numbered-right' } }],
    references: [{ target: 1, prefix: 'See equation ' }],
  });
  const original = await readFile(join(cwd, source));
  const inventory = run(['inspect', source, '--query', 'x+1']);
  assert.equal(inventory.sourceSha256, created.outputSha256);
  const [first, second] = inventory.equations;
  assert.equal(first.nativeSha256, second.nativeSha256);
  const edit = {
    sourceSha256: inventory.sourceSha256,
    edits: [{ index: second.index, nativeSha256: second.nativeSha256, latex: 'x+2' }],
  };
  const written = run(['edit', source, '--stdin', '--out', output], edit);
  const after = run(['inspect', output]);
  assert.equal(after.sourceSha256, written.outputSha256);
  assert.equal(after.equations[0].nativeSha256, first.nativeSha256);
  assert.equal(after.equations[1].latex, 'x+2');
  assert.equal(after.equations[1].layout.bookmarkName, second.layout.bookmarkName);
  const audit = run(['audit', output]);
  assert.equal(audit.references[0].state, 'resolved');
  assert.equal(audit.references[0].bookmark, second.layout.bookmarkName);

  // The untouched row still matches the old Native hash. Only sourceSha256 detects the stale inventory.
  edit.edits[0].index = first.index;
  invoke(launcher, ['edit', output, '--stdin', '--out', 'stale.docx'], { cwd, input: JSON.stringify(edit), status: 3 });
  assert.deepEqual(await readFile(join(cwd, source)), original);
  assert.deepEqual((await readdir(cwd)).sort(), [source, output].sort());
});
