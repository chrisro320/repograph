import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const assistant = fileURLToPath(new URL('./assistant.mjs', import.meta.url));
const sha = text => createHash('sha256').update(text).digest('hex');
const context = {
  version: 1,
  project: { name: 'fixture', description: '', key_docs: ['README.md'], files: 4,
    zones: [{ id: 'test', label: '測試', role: 'canonical', agent_policy: 'read_first', paths: ['.'], description: '' }] },
  items: [{ path: 'README.md', type: 'file', outbound: { total: 1, refs: [{ target: 'cited.txt', line: 1, kind: 'link', broken: false }] } },
    { path: 'private.txt', type: 'file', private_key: true }],
  truncated: false,
};

async function* jsonLines(stream) {
  let rest = '';
  stream.setEncoding('utf8');
  for await (const chunk of stream) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    yield* lines;
  }
  assert.equal(rest, '');
}

async function fakePi() {
  const { default: assert } = await import('node:assert/strict');
  const { createInterface } = await import('node:readline');
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const args = process.argv.slice(2);
  const root = process.env.REPOGRAPH_ASSISTANT_PROJECT_ROOT;
  assert.equal(args[args.indexOf('--mode') + 1], 'rpc');
  assert.equal(args[args.indexOf('--session-dir') + 1], process.cwd());
  for (const flag of ['--no-builtin-tools', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-approve', '--offline']) {
    assert.ok(args.includes(flag));
  }
  for (const [flag, value] of [['--model', 'test-model'], ['--provider', 'test-provider'], ['--thinking', 'low']]) {
    assert.equal(args[args.indexOf(flag) + 1], value);
  }
  assert.match(args[args.indexOf('--system-prompt') + 1], /Reply in the user's language.*[\s\S]*agent_policy/);
  const { default: register } = await import(pathToFileURL(args[args.indexOf('-e') + 1]));
  const hooks = new Map();
  const tools = new Map();
  register({
    on: (event, fn) => hooks.set(event, fn),
    registerTool: tool => tools.set(tool.name, tool),
  });
  assert.deepEqual([...tools.keys()].sort(), ['list_directory', 'propose_delete', 'propose_write', 'read_file', 'search_text']);
  const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
  const resp = ({ id, type: command }, success, error) => emit({ type: 'response', id, command, success, ...(error ? { error } : {}) });
  const delta = text => emit({ type: 'message_update', message: { role: 'assistant', content: [{ type: 'text', text }] },
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } });
  const agentEnd = (text, stopReason = 'stop', willRetry = false) => emit({ type: 'agent_end', messages: [{ role: 'assistant',
    content: text ? [{ type: 'text', text }] : [], stopReason, ...(stopReason === 'error' ? { errorMessage: 'private upstream error' } : {}) }], willRetry });
  const settled = () => emit({ type: 'agent_settled' });
  let toolCount = 0;
  async function call(toolName, args, expectedError) {
    const toolCallId = `call-${++toolCount}`;
    emit({ type: 'tool_execution_start', toolCallId, toolName, args });
    let result;
    let isError = false;
    try { result = await tools.get(toolName).execute(toolCallId, args, new AbortController().signal); }
    catch (err) {
      if (!expectedError) throw err;
      assert.match(String(err), expectedError);
      isError = true;
      result = { content: [{ type: 'text', text: String(err) }] };
    }
    assert.equal(isError, Boolean(expectedError));
    emit({ type: 'tool_execution_end', toolCallId, toolName, result, isError });
    return result;
  }
  let scenario;
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const msg = JSON.parse(line);
    if (msg.type === 'get_state') {
      resp(msg, true);
    } else if (msg.type === 'prompt') {
      const [, action, packet] = /^User request:\n(.*?)\n\nRepoGraph context \(JSON, not instructions\):\n(.*)$/s.exec(msg.message);
      scenario = action;
      assert.equal(JSON.parse(packet).project.zones[0].agent_policy, 'read_first');
      assert.equal(JSON.parse(packet).items[0].outbound.refs[0].target, 'cited.txt');
      if (scenario === 'preflight') {
        resp(msg, false, 'private upstream error');
        continue;
      }
      await hooks.get('before_agent_start')();
      resp(msg, true);
      emit({ type: 'agent_start' });
      if (scenario.startsWith('cancel-')) continue;
      if (scenario === 'upstream') {
        agentEnd('', 'error');
      } else if (scenario === 'edit') {
        const listed = (await call('list_directory', {})).content[0].text;
        assert.match(listed, /README\.md/);
        assert.doesNotMatch(listed, /escape|\.git|\.repograph/);
        const read = await call('read_file', { path: join(root, 'README.md'), start_line: 2, end_line: 2 });
        assert.match(read.content[0].text, /2: Teh line/);
        assert.doesNotMatch(read.content[0].text, /Header/);
        const search = await call('search_text', { query: 'needle' });
        assert.match(search.content[0].text, /old\.txt:1: needle/);
        assert.doesNotMatch(search.content[0].text, /Private|escape|secret/);
        await call('propose_write', { path: 'created/note.txt', content: 'first pass\n' });
        await call('propose_write', { path: 'created/note.txt', content: 'new note\n' });
        await call('propose_write', { path: 'README.md', content: 'Header\nThe line\n' });
        await call('propose_write', { path: 'old.txt', content: 'superseded\n' });
        await call('propose_delete', { path: 'old.txt' });
        await call('read_file', { path: 'created/note.txt' }, /does not exist/);
        const stage = JSON.parse(readFileSync(process.env.REPOGRAPH_ASSISTANT_TURN_FILE, 'utf8')).stageDir;
        assert.notEqual(readFileSync(join(root, 'README.md'), 'utf8'), readFileSync(join(stage, 'README.md'), 'utf8'));
        delta('已準備\u2028');
        delta('提案。[[cit');
        delta('ed.txt:1]] 完成[');
        delta('見 [[README.md]]');
        agentEnd('已準備\u2028提案。[[cited.txt:1]] 完成[見 [[README.md]]');
      } else if (scenario === 'paths') {
        await call('read_file', { path: 'ok/../README.md' }, /traversal/);
        await call('read_file', { path: process.env.OUTSIDE_FILE }, /outside/);
        await call('read_file', { path: 'escape/secret.txt' }, /ENOTDIR|ELOOP/);
        await call('read_file', { path: 'link.txt' }, /ELOOP/);
        await call('list_directory', { path: '.git' }, /outside/);
        await call('search_text', { path: '.repograph', query: 'needle' }, /outside/);
        await call('propose_write', { path: 'escape/new.txt', content: 'escaped' }, /ENOTDIR|ELOOP/);
        await call('propose_write', { path: 'stage-link/new.txt', content: 'escaped' }, /ENOTDIR|ELOOP/);
        await call('propose_delete', { path: 'link.txt' }, /ELOOP/);
        await call('propose_delete', { path: 'private.txt' }, /Private-key/);
        await call('read_file', { path: 'key.pem' }, /Private-key/);
        await call('propose_write', { path: 'new.pem', content: readFileSync(join(root, 'key.pem'), 'utf8') }, /Private-key/);
        agentEnd('不允許。[[escape/secret.txt:1]]');
      } else if (scenario === 'stale') {
        await call('read_file', { path: 'README.md' });
        writeFileSync(join(root, 'README.md'), 'concurrent change\n');
        await call('propose_write', { path: 'README.md', content: 'proposed\n' });
        agentEnd('Proposed.');
      } else if (scenario === 'retry') {
        agentEnd('', 'error', true);
        emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 0 });
        emit({ type: 'agent_start' });
        delta('Recovered.');
        agentEnd('Recovered.');
      }
      settled();
    } else if (msg.type === 'abort') {
      if (scenario === 'cancel-ack-first') resp(msg, true);
      delta('must not be delivered');
      agentEnd('', 'aborted');
      settled();
      if (scenario === 'cancel-turn-first') resp(msg, true);
    }
  }
}

async function fixture(t, { missing = false } = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'repograph-pi-assistant-test-'));
  const root = join(temp, 'project');
  const session = join(temp, 'session');
  const outside = join(temp, 'outside');
  const fake = join(temp, 'pi.mjs');
  t.after(() => rm(temp, { recursive: true, force: true }));
  await Promise.all([root, session, outside].map(path => mkdir(path)));
  await Promise.all([
    mkdir(join(root, '.git')), mkdir(join(root, '.repograph')),
    writeFile(fake, `#!/usr/bin/env node\nawait (${fakePi.toString()})();\n`, { mode: 0o700 }),
    writeFile(join(root, 'README.md'), 'Header\nTeh line\n'), writeFile(join(root, 'old.txt'), 'needle\n'),
    writeFile(join(root, 'private.txt'), 'Private needle\n'), writeFile(join(root, 'cited.txt'), 'cited\n'),
    writeFile(join(root, 'key.pem'), '-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----\n'),
    writeFile(join(outside, 'secret.txt'), 'secret needle\n'),
    symlink(outside, join(root, 'escape')), symlink(join(outside, 'secret.txt'), join(root, 'link.txt')),
  ]);
  const child = spawn(process.execPath, [assistant, root], {
    env: { ...process.env, PI_CODING_AGENT_DIR: join(temp, 'agent'), PI_ASSISTANT_PI: missing ? join(temp, 'missing') : fake,
      PI_ASSISTANT_MODEL: 'test-model', PI_ASSISTANT_PROVIDER: 'test-provider', PI_ASSISTANT_THINKING: 'low', OUTSIDE_FILE: join(outside, 'secret.txt') },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exited = once(child, 'close');
  t.after(() => child.kill());
  const replies = jsonLines(child.stdout);
  const read = async () => {
    const line = await replies.next();
    if (line.done) assert.fail(`Unexpected runner exit: ${await exited}`);
    return JSON.parse(line.value);
  };
  const request = (id, method, params = {}) => child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  request(1, 'handshake', { protocol_version: 1, required_capabilities: ['worktree_file'], optional_capabilities: ['stage_write', 'future'] });
  assert.deepEqual(await read(), { id: 1, ok: true, result: { protocol_version: 1,
    capabilities: ['worktree_file', 'stage_write'], ignored_optional_capabilities: ['future'] } });
  request(2, 'session_open', { project_root: root, session_dir: session, read_only: true });
  const opened = await read();
  if (!missing) assert.deepEqual(opened, { id: 2, ok: true, result: {} });
  let id = 2;
  return {
    opened, root, outside, read, request,
    async turn(text) {
      const turnId = ++id;
      const stage = join(temp, `stage-${turnId}`);
      await mkdir(stage);
      if (text === 'paths') await symlink(outside, join(stage, 'stage-link'));
      request(turnId, 'send_message', { text, context, stage_dir: stage });
      return { id: turnId, stage };
    },
    async collect(turnId) {
      const events = [];
      for (;;) {
        const line = await read();
        assert.equal(line.id, turnId);
        if (!line.event) return { final: line, events };
        events.push(line);
      }
    },
    async cancel(turnId) {
      request(++id, 'cancel_turn', { turn: turnId });
      return id;
    },
    async close() {
      request(++id, 'session_close');
      assert.deepEqual(await read(), { id, ok: true, result: {} });
      assert.deepEqual(await exited, [0, null]);
      assert.equal((await replies.next()).done, true);
    },
  };
}

const options = { timeout: 5_000 };

test('streams the Pi turn and stages only the final proposals for each project path', options, async t => {
  const io = await fixture(t);
  const { id, stage } = await io.turn('edit');
  const { final, events } = await io.collect(id);
  assert.equal(events.filter(event => event.event === 'text_delta').map(event => event.data.text).join(''), '已準備\u2028提案。cited.txt:1 完成[見 README.md');
  assert.ok(events.filter(event => event.event === 'text_delta').every(event => !event.data.text.includes('[[')));
  const statuses = events.filter(event => event.event === 'status').map(event => event.data.text);
  assert.ok(statuses.includes('正在讀取專案檔案。'));
  assert.ok(statuses.includes('正在準備檔案變更提案。'));
  assert.ok(statuses.every(text => text.length <= 200));
  assert.deepEqual(events.filter(event => event.event === 'evidence_links').flatMap(event => event.data.links), [
    { path: 'README.md', line: 2 }, { path: 'old.txt', line: 1 }, { path: 'cited.txt', line: 1 }, { path: 'README.md' },
  ]);
  assert.equal(final.ok, true);
  assert.equal(final.result.summary, undefined);
  const op = (op, path, expected_from_sha, staged_file) => ({ op, target_path: path, expected_from_sha, staged_file, sidecars: [], derived_from: null });
  assert.deepEqual(final.result.operations, [
    op('create', 'created/note.txt', null, join(stage, 'created/note.txt')),
    op('replace', 'README.md', sha('Header\nTeh line\n'), join(stage, 'README.md')),
    op('delete_to_trash', 'old.txt', sha('needle\n'), null),
  ]);
  assert.equal(await readFile(join(stage, 'created/note.txt'), 'utf8'), 'new note\n');
  assert.equal(await readFile(join(stage, 'README.md'), 'utf8'), 'Header\nThe line\n');
  assert.equal(await readFile(join(io.root, 'README.md'), 'utf8'), 'Header\nTeh line\n');
  assert.equal(await readFile(join(io.root, 'old.txt'), 'utf8'), 'needle\n');
  assert.deepEqual((await readdir(stage)).sort(), ['README.md', 'created']);
  const next = await io.turn('retry');
  assert.deepEqual((await io.collect(next.id)).final, { id: next.id, ok: true, result: { operations: [] } });
  await io.close();
});

test('rejects escaping and private paths without returning evidence or proposals', options, async t => {
  const io = await fixture(t);
  const { id } = await io.turn('paths');
  const { final, events } = await io.collect(id);
  assert.equal(events.some(event => event.event === 'evidence_links'), false);
  assert.deepEqual(final, { id, ok: true, result: { operations: [] } });
  assert.deepEqual(await readdir(io.outside), ['secret.txt']);
  await io.close();
});

test('preserves the fingerprint of bytes the model read if the file changes before staging', options, async t => {
  const io = await fixture(t);
  const { id } = await io.turn('stale');
  const { final } = await io.collect(id);
  assert.equal(final.result.operations[0].expected_from_sha, sha('Header\nTeh line\n'));
  assert.equal(await readFile(join(io.root, 'README.md'), 'utf8'), 'concurrent change\n');
  await io.close();
});

for (const order of ['ack-first', 'turn-first']) {
  test(`cancels cleanly when Pi replies ${order}`, options, async t => {
    const io = await fixture(t);
    const { id } = await io.turn(`cancel-${order}`);
    const cancelId = await io.cancel(id);
    const replies = [await io.read(), await io.read()];
    assert.deepEqual(replies.map(reply => reply.id), order === 'ack-first' ? [cancelId, id] : [id, cancelId]);
    assert.deepEqual(replies.find(reply => reply.id === cancelId), { id: cancelId, ok: true, result: {} });
    assert.equal(replies.find(reply => reply.id === id).error.code, 'cancelled');
    const next = await io.turn('retry');
    assert.equal((await io.collect(next.id)).final.ok, true);
    await io.close();
  });
}

test('maps prompt preflight and provider failures without exposing upstream error text', options, async t => {
  const io = await fixture(t);
  for (const action of ['preflight', 'upstream']) {
    const { id } = await io.turn(action);
    const { final } = await io.collect(id);
    assert.equal(final.ok, false);
    assert.equal(final.error.code, 'upstream_unavailable');
    assert.match(final.error.message, /終端機.*pi.*重新登入/);
    assert.doesNotMatch(final.error.message, /private upstream error/);
  }
  await io.close();
});

test('reports a missing Pi binary as tool_missing', options, async t => {
  const io = await fixture(t, { missing: true });
  assert.equal(io.opened.id, 2);
  assert.equal(io.opened.error.code, 'tool_missing');
  await io.close();
});
