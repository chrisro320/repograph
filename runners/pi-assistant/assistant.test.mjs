import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const assistant = fileURLToPath(new URL('./assistant.mjs', import.meta.url));
const sha = text => createHash('sha256').update(text).digest('hex');
const windows = process.platform === 'win32';
const extensionRoot = join(sep, 'opt', 'pi');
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
  const { appendFileSync, existsSync, readFileSync, writeFileSync } = await import('node:fs');
  const { basename, join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const args = process.argv.slice(2);
  const root = process.env.REPOGRAPH_ASSISTANT_PROJECT_ROOT;
  assert.equal(args[args.indexOf('--mode') + 1], 'rpc');
  assert.equal(args[args.indexOf('--session-dir') + 1], process.cwd());
  const conversation = process.env.FIXTURE_CONVERSATION || 'repograph-assistant';
  const file = join(process.cwd(), `2026-12-01T01-02-03-000Z_${conversation}.jsonl`);
  if (existsSync(file)) {
    assert.equal(args.includes('--session-id'), false);
    assert.equal(args[args.indexOf('--session') + 1], file);
  } else {
    assert.equal(args.includes('--session'), false);
    assert.equal(args[args.indexOf('--session-id') + 1], conversation);
  }
  const extensions = args.flatMap((arg, i) => arg === '-e' ? [args[i + 1]] : []);
  assert.equal(basename(extensions[0]), 'staged-tools.mjs');
  const sourceFile = process.env.REPOGRAPH_PI_MODEL_FILE;
  const source = sourceFile ? JSON.parse(readFileSync(sourceFile, 'utf8')) : null;
  const own = source ? 1 : 0;
  if (source) {
    assert.equal(basename(extensions[1]), 'model-provider.mjs');
    assert.equal(Object.hasOwn(source, 'key'), false);
    assert.ok(process.env.REPOGRAPH_ASSISTANT_KEY);
    assert.ok(!args.some(arg => arg.includes(process.env.REPOGRAPH_ASSISTANT_KEY)));
    const { default: registerProvider } = await import(pathToFileURL(extensions[1]));
    let registration;
    registerProvider({ registerProvider: (name, config) => { registration = { name, config }; } });
    assert.deepEqual(registration, {
      name: `repograph-${source.id}`,
      config: {
        baseUrl: source.base, apiKey: '$REPOGRAPH_ASSISTANT_KEY', api: 'openai-completions',
        models: [{
          id: process.env.REPOGRAPH_PI_MODEL_ID, name: process.env.REPOGRAPH_PI_MODEL_ID,
          reasoning: Boolean((process.env.REPOGRAPH_PI_THINKING || process.env.PI_ASSISTANT_THINKING)
            && (process.env.REPOGRAPH_PI_THINKING || process.env.PI_ASSISTANT_THINKING) !== 'off'),
          input: ['text'], contextWindow: 128000, maxTokens: 4096,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        }],
      },
    });
  } else {
    assert.equal(process.env.REPOGRAPH_ASSISTANT_KEY, undefined);
  }
  const listed = process.env.PI_ASSISTANT_EXTENSIONS?.split(':').filter(Boolean) ?? [];
  assert.deepEqual(extensions.slice(1 + own, 1 + own + listed.length), listed);
  const remote = extensions.slice(1 + own + listed.length);
  assert.deepEqual(remote, remote.length ? [process.env.PI_ASSISTANT_REMOTE_COMPACTION] : []);
  appendFileSync(process.env.FIXTURE_SPAWNS, JSON.stringify(remote.length > 0) + '\n');
  appendFileSync(process.env.FIXTURE_LAUNCHES, JSON.stringify({
    args, source, keyMatches: source ? process.env.REPOGRAPH_ASSISTANT_KEY === 'fake-test-api-key' : null,
  }) + '\n');
  for (const flag of ['--no-builtin-tools', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-approve', '--offline']) {
    assert.ok(args.includes(flag));
  }
  for (const [flag, value] of [
    ['--model', source ? process.env.REPOGRAPH_PI_MODEL_ID : process.env.PI_ASSISTANT_MODEL],
    ['--provider', source ? `repograph-${source.id}` : process.env.PI_ASSISTANT_PROVIDER],
  ]) {
    if (value) assert.equal(args[args.indexOf(flag) + 1], value);
    else assert.equal(args.includes(flag), false);
  }
  assert.match(args[args.indexOf('--system-prompt') + 1], /Reply in the user's language.*[\s\S]*agent_policy/);
  const { default: register } = await import(pathToFileURL(args[args.indexOf('-e') + 1]));
  const hooks = new Map();
  const tools = new Map();
  register({
    on: (event, fn) => hooks.set(event, fn),
    registerTool: tool => tools.set(tool.name, tool),
  });
  assert.deepEqual([...tools.keys()].sort(), ['list_directory', 'propose_delete', 'propose_write', 'read_file', 'search_text', 'view_image']);
  const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
  const resp = ({ id, type: command }, success, error) => emit({ type: 'response', id, command, success, ...(error ? { error } : {}) });
  const model = { provider: source ? `repograph-${source.id}` : process.env.FIXTURE_MODEL_PROVIDER,
    input: process.env.TEXT_ONLY === 'yes' || source ? ['text'] : ['text', 'image'] };
  const update = (type, extra = {}) => emit({ type: 'message_update', assistantMessageEvent: { type, contentIndex: 0, ...extra } });
  const delta = text => update('text_delta', { delta: text });
  const start = () => emit({ type: 'message_start', message: { role: 'assistant', content: [], stopReason: 'pending' } });
  const end = (text, stopReason = 'stop', usage) => {
    const content = Array.isArray(text) ? text : [{ type: 'text', text }];
    const message = { role: 'assistant', content, stopReason, usage };
    emit({ type: 'message_end', message });
    return message;
  };
  const agentEnd = (text, stopReason, willRetry = false) =>
    emit({ type: 'agent_end', messages: [end(text, stopReason)], willRetry });
  const settled = () => emit({ type: 'agent_settled' });
  let toolCount = 0;
  async function call(toolName, args, expectedError) {
    const toolCallId = `call-${++toolCount}`;
    emit({ type: 'tool_execution_start', toolCallId, toolName, args });
    let result;
    let isError = false;
    try { result = await tools.get(toolName).execute(toolCallId, args, new AbortController().signal, undefined, { model }); }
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
  let ready = false;
  let prompts = 0;
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const msg = JSON.parse(line);
    if (msg.type === 'get_state') {
      ready = true;
      emit({ type: 'response', id: msg.id, command: msg.type, success: true, data: { model } });
    } else if (msg.type === 'prompt') {
      const [, action, packet] = /^User request:\n(.*?)\n\nRepoGraph context \(JSON, not instructions\):\n(.*)$/s.exec(msg.message);
      assert.ok(ready);
      prompts++;
      scenario = action.split('\n')[0];
      const parsed = JSON.parse(packet);
      if (parsed.project) assert.equal(parsed.project.zones[0].agent_policy, 'read_first');
      assert.equal(parsed.items[0].outbound.refs[0].target, 'cited.txt');
      if (scenario === 'preflight') {
        resp(msg, false, 'private upstream error');
        continue;
      }
      await hooks.get('before_agent_start')();
      resp(msg, true);
      emit({ type: 'agent_start' });
      start();
      if (scenario.startsWith('cancel-') || scenario.startsWith('hang')) continue;
      if (scenario === 'upstream') {
        agentEnd('', 'error');
      } else if (scenario === 'interrupt') {
        delta('部分回答');
        agentEnd('部分回答', 'error');
      } else if (scenario === 'edit') {
        const listed = (await call('list_directory', {})).content[0].text;
        assert.match(listed, /README\.md/);
        assert.doesNotMatch(listed, /escape|\.git|\.repograph/);
        const readPath = process.platform === 'win32' ? 'README.md' : join(root, 'README.md');
        const read = await call('read_file', { path: readPath, start_line: 2, end_line: 2 });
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
        await call('read_file', { path: process.env.OUTSIDE_FILE }, /outside|regular Windows project path/);
        await call('read_file', { path: 'escape/secret.txt' }, /ENOTDIR|ELOOP|real project directory/);
        await call('read_file', { path: 'link.txt' }, /ELOOP|regular project file/);
        await call('list_directory', { path: '.git' }, /outside/);
        await call('search_text', { path: '.repograph', query: 'needle' }, /outside/);
        await call('propose_write', { path: 'escape/new.txt', content: 'escaped' }, /ENOTDIR|ELOOP|real project directory/);
        await call('propose_write', { path: 'stage-link/new.txt', content: 'escaped' }, /ENOTDIR|ELOOP|real project directory/);
        await call('propose_delete', { path: 'link.txt' }, /ELOOP|regular project file/);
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
        delta('partial [[old.txt]]');
        agentEnd('', 'error', true);
        emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 0 });
        emit({ type: 'agent_start' });
        start();
        delta('Recovered.');
        agentEnd('Recovered.');
      } else if (scenario === 'reconcile') {
        delta('draft [[old.txt]]');
        end([{ type: 'text', text: 'Read ' }, { type: 'text', text: '[[README.md]]' }], 'toolUse',
          { input: 10, output: 12, cacheRead: 3, cacheWrite: 2 });
        start();
        update('thinking_start');
        update('thinking_delta', { delta: 'hidden' });
        update('toolcall_start', { toolName: 'read_file' });
        update('toolcall_start', { toolName: 'propose_write', contentIndex: 1 });
        update('toolcall_delta', { contentIndex: 1, delta: '{}' });
        delta('wrong');
        end('Final [[cited.txt:2]]', 'length', { input: 1, output: 2, cacheRead: 4, cacheWrite: 5 });
      } else if (scenario === 'remote-fold') {
        agentEnd('', 'error');
        emit({ type: 'compaction_start', reason: 'overflow' });
        emit({ type: 'compaction_end', reason: 'overflow', aborted: true, willRetry: false });
      } else if (scenario === 'remote-fold-late') {
        delta('Answered.');
        agentEnd('Answered.');
        emit({ type: 'compaction_start', reason: 'threshold' });
        emit({ type: 'compaction_end', reason: 'threshold', aborted: true, willRetry: false });
      } else if (scenario.startsWith('compact-')) {
        end('keep [[README.md]]', 'toolUse');
        start();
        delta('remove [[old.txt]]');
        agentEnd('remove [[old.txt]]', scenario === 'compact-error' ? 'error' : 'length', false);
        emit({ type: 'compaction_start', reason: 'overflow' });
        emit({ type: 'summarization_retry_scheduled' });
        emit({ type: 'compaction_end', willRetry: true });
        start();
        agentEnd('retry');
      } else if (scenario === 'chunk') {
        const text = 'a'.repeat(15_999) + '🌿' + 'b'.repeat(23_999);
        delta(text);
        agentEnd(text);
      } else if (scenario === 'quiet') {
        await new Promise(resolve => setTimeout(resolve, 1_300));
        agentEnd('Done.');
      } else if (scenario === 'crash-key') {
        await new Promise(resolve => process.stderr.write('key ' + process.env.REPOGRAPH_ASSISTANT_KEY.slice(0, 8), resolve));
        await new Promise(resolve => process.stderr.write(process.env.REPOGRAPH_ASSISTANT_KEY.slice(8) + ' end', resolve));
        process.exit(17);
      } else if (scenario === 'crash') {
        const header = { type: 'session', version: 3, id: conversation, cwd: root, timestamp: '2026-12-01T01:02:03.000Z' };
        writeFileSync(file, JSON.stringify(header) + '\n');
        writeFileSync(join(process.cwd(), `2026-12-02T00-00-00-000Z_other_${conversation}.jsonl`),
          JSON.stringify({ ...header, id: `other_${conversation}` }) + '\n');
        await new Promise(resolve => process.stderr.write('discarded prefix' + 'a'.repeat(5_000), resolve));
        await new Promise(resolve => process.stderr.write('b'.repeat(5_000) + 'private crash detail', resolve));
        process.exit(17);
      } else if (scenario === 'images') {
        const files = ['first.bin', 'second.bin'];
        assert.deepEqual(msg.images, files.map((name, index) => ({ type: 'image', data: readFileSync(join(root, name), 'base64'),
          mimeType: ['image/jpeg', 'image/png'][index] })));
        assert.match(action, /\n1\. 第一張\n2\. 第二張/);
        agentEnd('Both images received.');
      } else if (scenario === 'view') {
        for (const [path, mimeType] of [['first.bin', 'image/jpeg'], ['second.bin', 'image/png'], ['third.bin', 'image/gif'], ['fourth.bin', 'image/webp']]) {
          const result = await call('view_image', { path });
          assert.deepEqual(result, { content: [{ type: 'text', text: path },
            { type: 'image', mimeType, data: readFileSync(join(root, path), 'base64') }], details: { links: [{ path }] } });
        }
        await call('view_image', { path: 'old.txt' }, /Only PNG, JPEG, WebP and GIF/);
        await call('view_image', { path: 'private.txt' }, /Private-key/);
        await call('view_image', { path: '../outside' }, /traversal/);
        await call('view_image', { path: 'link.txt' }, /ELOOP|regular project file/);
        agentEnd('Viewed.');
      } else if (scenario === 'text-only') {
        assert.equal(prompts, 1);
        await call('view_image', { path: 'second.bin' }, /The current model cannot view images\./);
        agentEnd('Text works.');
      } else if (scenario === 'overview') {
        agentEnd(JSON.stringify({ name: parsed.project?.name, note: action.includes('(Project overview unchanged since earlier in this conversation.)'),
          selected: parsed.items.at(-1).path }));
      } else {
        assert.fail(`Unexpected prompt: ${scenario}`);
      }
      settled();
    } else if (msg.type === 'abort') {
      if (scenario === 'hang-ignore') continue;
      if (scenario === 'cancel-ack-first') resp(msg, true);
      delta('must not be delivered');
      agentEnd('', 'aborted');
      settled();
      if (scenario === 'cancel-turn-first') resp(msg, true);
    }
  }
}

async function fixture(t, { missing = false, silence = 600, textOnly = false, conversation, extensions = '', openError = false,
  provider = 'test-provider', modelProvider = provider, remote = '', source = null, sourceModel = 'selected/model',
  thinking, fallbackModel = 'test-model', fallbackThinking = 'low', direct = false, locale } = {}) {
  const temp = realpathSync.native(await mkdtemp(join(tmpdir(), 'repograph-pi-assistant-test-')));
  const root = join(temp, 'project');
  const session = join(temp, 'session');
  const outside = join(temp, 'outside');
  const nodePackage = join(temp, 'node_modules', '@earendil-works', 'pi-coding-agent');
  const fake = windows ? join(nodePackage, 'dist', 'cli.js') : join(temp, 'pi.mjs');
  let child, exited;
  t.after(async () => {
    if (child?.exitCode === null && child?.signalCode === null) child.kill();
    await exited;
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await Promise.all([root, session, outside].map(path => mkdir(path)));
  if (windows) {
    await mkdir(join(nodePackage, 'dist'), { recursive: true });
    await writeFile(join(nodePackage, 'package.json'), '{"type":"module"}');
  }
  await Promise.all([
    mkdir(join(root, '.git')), mkdir(join(root, '.repograph')),
    ...missing ? [] : [writeFile(fake, `#!/usr/bin/env node\nawait (${fakePi.toString()})();\n`, { mode: 0o700 })],
    writeFile(join(root, 'README.md'), 'Header\nTeh line\n'), writeFile(join(root, 'old.txt'), 'needle\n'),
    writeFile(join(root, 'private.txt'), 'Private needle\n'), writeFile(join(root, 'cited.txt'), 'cited\n'),
    writeFile(join(root, 'key.pem'), '-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----\n'),
    writeFile(join(root, 'first.bin'), Buffer.from('ffd8ffe0', 'hex')), writeFile(join(root, 'second.bin'), Buffer.from('89504e470d0a1a0a', 'hex')),
    writeFile(join(root, 'third.bin'), 'GIF89a'), writeFile(join(root, 'fourth.bin'), 'RIFF1234WEBP'),
    writeFile(join(outside, 'secret.txt'), 'secret needle\n'),
    symlink(outside, join(root, 'escape'), windows ? 'junction' : 'dir'), symlink(join(outside, 'secret.txt'), join(root, 'link.txt'), 'file'),
    writeFile(join(temp, 'pi-settings.json'), JSON.stringify({ sources: source ? [source] : [], removed_sources: [],
      model: source ? { source: source.id, id: sourceModel } : null, thinking: thinking ?? null }), { mode: 0o600 }),
  ]);
  if (direct && !windows && !missing) await symlink(fake, join(temp, 'pi'));
  const runnerEnv = { ...process.env, PI_CODING_AGENT_DIR: join(temp, 'agent'), PI_ASSISTANT_PI: missing ? join(temp, 'missing') : fake,
    ...(direct || windows && !missing ? { PATH: temp, REPOGRAPH_PI_DIRECT: '1' } : {}),
    PI_ASSISTANT_SILENCE_SEC: String(silence), TEXT_ONLY: textOnly ? 'yes' : 'no',
    FIXTURE_CONVERSATION: conversation ?? '', PI_ASSISTANT_EXTENSIONS: extensions, PI_ASSISTANT_REMOTE_COMPACTION: remote,
    FIXTURE_MODEL_PROVIDER: modelProvider, FIXTURE_SPAWNS: join(temp, 'spawns.log'), FIXTURE_LAUNCHES: join(temp, 'launches.log'),
    PI_ASSISTANT_MODEL: fallbackModel, PI_ASSISTANT_PROVIDER: provider, PI_ASSISTANT_THINKING: fallbackThinking,
    PI_ASSISTANT_SETTINGS: join(temp, 'pi-settings.json'),
    REPOGRAPH_ASSISTANT_KEY: undefined, OUTSIDE_FILE: join(outside, 'secret.txt').split(sep).join('/') };
  child = spawn(process.execPath, [assistant, root], {
    env: runnerEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', text => { diagnostics += text; });
  exited = once(child, 'close');
  const replies = jsonLines(child.stdout);
  const read = async () => {
    const line = await replies.next();
    if (line.done) assert.fail(`Unexpected runner exit: ${await exited}\n${diagnostics}`);
    return JSON.parse(line.value);
  };
  const request = (id, method, params = {}, requestLocale = locale) => child.stdin.write(JSON.stringify({ id, method, params, ...(requestLocale && { locale: requestLocale }) }) + '\n');
  request(1, 'handshake', { protocol_version: 1, required_capabilities: ['worktree_file'], optional_capabilities: ['stage_write', 'future'] });
  assert.deepEqual(await read(), { id: 1, ok: true, result: { protocol_version: 1,
    capabilities: ['worktree_file', 'stage_write'], ignored_optional_capabilities: ['future'] } });
  request(2, 'session_open', { project_root: root, session_dir: session, conversation, read_only: true });
  const opened = await read();
  if (!missing && !openError) assert.deepEqual(opened, { id: 2, ok: true, result: {} }, diagnostics);
  let id = 2;
  return {
    opened, root, outside, session, read, request, temp, runnerEnv,
    spawns: async () => (await readFile(join(temp, 'spawns.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)),
    launches: async () => (await readFile(join(temp, 'launches.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)),
    diagnostics: () => diagnostics,
    async turn(text, params = {}, requestLocale) {
      const turnId = ++id;
      const stage = join(temp, `stage-${turnId}`);
      await mkdir(stage);
      if (text === 'paths') await symlink(outside, join(stage, 'stage-link'), windows ? 'junction' : 'dir');
      request(turnId, 'send_message', { text, context, stage_dir: stage, ...params }, requestLocale);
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

async function tool(io, args, input = {}) {
  const child = spawn(process.execPath, [assistant, ...args], { env: io.runnerEnv, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.setEncoding('utf8').on('data', text => { out += text; });
  child.stderr.setEncoding('utf8').on('data', text => { err += text; });
  const exited = once(child, 'close');
  child.stdin.end(JSON.stringify(input));
  const [code] = await exited;
  assert.equal(err, '');
  assert.equal(out.includes('fake-test-api-key'), false);
  assert.equal(out.includes('new-test-key'), false);
  return { code, result: JSON.parse(out) };
}

const options = { timeout: 5_000 };

test('the assistant keeps its session locale in prompts and status messages', options, async t => {
  for (const [locale, directive, thinking] of [
    ['en', /notes, reasons, newly drafted category names, and replies in English/, 'Thinking.'],
    ['zh-CN', /简体中文及大陆用语/, '正在思考。'],
  ]) {
    const io = await fixture(t, { locale });
    const [launch] = await io.launches();
    assert.match(launch.args[launch.args.indexOf('--system-prompt') + 1], directive);
    assert.equal((await tool(io, ['describe'], { locale })).result.name, locale === 'en' ? 'Pi project assistant' : 'Pi 项目助手');
    const config = (await tool(io, ['config', 'get'], { locale })).result;
    assert.equal(config.source_presets.find(preset => preset.kind === 'compatible').label, locale === 'en' ? 'OpenAI compatible' : 'OpenAI 兼容');
    const { events } = await io.collect((await io.turn('reconcile', {}, locale === 'en' ? 'zh-CN' : 'en')).id);
    assert.ok(events.some(event => event.event === 'status' && event.data.text === thinking));
    await io.close();
  }
});

test('registers the selected source without exposing its key', options, async t => {
  const source = { id: 'local-2', kind: 'compatible', base: 'http://127.0.0.1:12345/v1', key: 'fake-test-api-key' };
  const io = await fixture(t, { source, sourceModel: 'team/chat', thinking: 'high' });
  const [launch] = await io.launches();
  assert.deepEqual(launch.source, { id: source.id, kind: source.kind, base: source.base });
  assert.equal(launch.keyMatches, true);
  assert.equal(launch.args[launch.args.indexOf('--provider') + 1], 'repograph-local-2');
  assert.equal(launch.args[launch.args.indexOf('--model') + 1], 'team/chat');
  assert.equal(launch.args[launch.args.indexOf('--thinking') + 1], 'high');
  assert.equal(JSON.stringify(launch).includes(source.key), false);
  assert.equal((await exchange(io, 'crash-key')).final.ok, false);
  await io.close();
  assert.equal(io.diagnostics(), 'key [redacted] end');
});

test('starts a keyless source with a non-secret Pi credential', options, async t => {
  const source = { id: 'local', kind: 'compatible', base: 'http://127.0.0.1:12345/v1' };
  const io = await fixture(t, { source, thinking: 'off' });
  const [launch] = await io.launches();
  assert.deepEqual(launch.source, source);
  assert.equal(launch.keyMatches, false);
  assert.equal(launch.args[launch.args.indexOf('--thinking') + 1], 'off');
  assert.equal((await exchange(io, 'retry')).final.ok, true);
  await io.close();
});

test('does not assume reasoning for a source model without an explicit level', options, async t => {
  const source = { id: 'local', kind: 'compatible', base: 'http://127.0.0.1:12345/v1' };
  const io = await fixture(t, { source, fallbackThinking: '' });
  const [launch] = await io.launches();
  assert.equal(launch.args.includes('--thinking'), false);
  assert.equal((await exchange(io, 'retry')).final.ok, true);
  await io.close();
});

test('falls back through environment and Pi defaults independently of thinking', options, async t => {
  for (const [config, flags] of [
    [{ thinking: 'high' }, { '--provider': 'test-provider', '--model': 'test-model', '--thinking': 'high' }],
    [{ provider: '', fallbackModel: '', fallbackThinking: '', thinking: 'medium' }, { '--thinking': 'medium' }],
    [{ provider: '', fallbackModel: '', fallbackThinking: '' }, {}],
  ]) {
    const io = await fixture(t, config);
    const [launch] = await io.launches();
    assert.equal(launch.source, null);
    for (const flag of ['--provider', '--model', '--thinking']) {
      if (flags[flag]) assert.equal(launch.args[launch.args.indexOf(flag) + 1], flags[flag]);
      else assert.equal(launch.args.includes(flag), false);
    }
    await io.close();
  }
});

test('restarts Pi on the next turn after settings change and preserves the conversation', options, async t => {
  const source = { id: 'first', kind: 'compatible', base: 'https://first.example/v1', key: 'fake-test-api-key' };
  const io = await fixture(t, { source, sourceModel: 'first-model', conversation: 'topic_change' });
  assert.equal((await exchange(io, 'retry')).final.ok, true);
  const saved = join(io.session, '2026-12-01T01-02-03-000Z_topic_change.jsonl');
  await writeFile(saved, JSON.stringify({ type: 'session', version: 3, id: 'topic_change', cwd: io.root }) + '\n');
  const pending = await io.turn('quiet');
  const answer = io.collect(pending.id);
  assert.equal((await tool(io, ['config', 'set'], { add_source: {
    kind: 'compatible', base: 'https://second.example/v1', key: 'fake-test-api-key',
  } })).code, 0);
  assert.equal((await tool(io, ['config', 'set'], { model: { source: 'compatible', id: 'second-model' }, thinking: 'high' })).code, 0);
  assert.equal((await answer).final.ok, true);
  assert.equal((await io.launches()).length, 1);
  assert.equal((await exchange(io, 'retry')).final.ok, true);
  const [first, second] = await io.launches();
  assert.equal(first.args[first.args.indexOf('--model') + 1], 'first-model');
  assert.equal(second.args[second.args.indexOf('--provider') + 1], 'repograph-compatible');
  assert.equal(second.args[second.args.indexOf('--model') + 1], 'second-model');
  assert.equal(second.args[second.args.indexOf('--thinking') + 1], 'high');
  assert.equal(second.args[second.args.indexOf('--session') + 1], saved);
  assert.equal((await tool(io, ['config', 'set'], { model: null, thinking: 'medium' })).code, 0);
  assert.equal((await exchange(io, 'retry')).final.ok, true);
  const third = (await io.launches())[2];
  assert.equal(third.source, null);
  assert.equal(third.args[third.args.indexOf('--provider') + 1], 'test-provider');
  assert.equal(third.args[third.args.indexOf('--thinking') + 1], 'medium');
  await io.close();
});

test('manages private assistant sources and discovers models through the tool protocol', options, async t => {
  let requestPath, authorized = false;
  const server = createServer((request, response) => {
    requestPath = request.url;
    authorized = request.headers.authorization === 'Bearer fake-test-api-key';
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ data: [
      { id: 'chat-alpha', name: 'Alpha', context_length: 32000,
        architecture: { input_modalities: ['text', 'image'] }, pricing: { prompt: '0', completion: '0' } },
      { id: 'fake-test-api-key', name: 'hidden' },
    ] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const io = await fixture(t);
  const description = await tool(io, ['describe']);
  assert.deepEqual(description.result.capabilities, ['settings', 'list_models', 'model_sources']);
  assert.deepEqual((await tool(io, ['config', 'get'])).result.model, null);
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  const added = await tool(io, ['config', 'set'], { add_source: { kind: 'compatible', base, key: 'fake-test-api-key' } });
  assert.equal(added.code, 0);
  assert.equal(added.result.sources[0].key_status, 'configured');
  if (!windows) assert.equal((await stat(io.runnerEnv.PI_ASSISTANT_SETTINGS)).mode & 0o777, 0o600);
  const catalog = await tool(io, ['models'], { source: 'compatible' });
  assert.equal(catalog.result.status, 'complete');
  assert.equal(requestPath, '/v1/models');
  assert.equal(authorized, true);
  assert.deepEqual(catalog.result.models, [{ id: 'chat-alpha', label: 'Alpha', api: 'compatible', is_free: true,
    modalities: ['text', 'image'], note: null, context_length: 32000 }]);
  assert.equal((await tool(io, ['config', 'set'], { model: { source: 'compatible', id: 'manual-model' }, thinking: 'low' })).code, 0);
  const rejected = await tool(io, ['config', 'set'], { model: { source: 'compatible', id: 'fake-test-api-key' } });
  assert.equal(rejected.code, 1);
  assert.equal(rejected.result.error, 'invalid_request');
  const updated = await tool(io, ['config', 'set'], { update_source: { id: 'compatible', base: `${base}/proxy` } });
  assert.equal(updated.result.sources[0].base, `${base}/proxy`);
  const rekeyed = await tool(io, ['config', 'set'], { update_source: { id: 'compatible', key: 'new-test-key' } });
  assert.equal(rekeyed.result.sources[0].key_status, 'configured');
  const removed = await tool(io, ['config', 'set'], { remove_source: 'compatible' });
  assert.equal(removed.result.removed, 'compatible');
  assert.deepEqual(removed.result.model, { source: 'compatible', id: 'manual-model' });
  assert.equal((await exchange(io, 'retry')).final.ok, true);
  assert.equal((await io.launches()).at(-1).source, null);
  const restored = await tool(io, ['config', 'set'], { restore_source: 'compatible' });
  assert.equal(restored.result.sources.length, 1);
  assert.deepEqual(restored.result.model, { source: 'compatible', id: 'manual-model' });
  assert.equal(JSON.stringify(restored.result).includes('new-test-key'), false);
  assert.equal((await exchange(io, 'retry')).final.ok, true);
  const afterRestore = (await io.launches()).at(-1);
  assert.equal(afterRestore.args[afterRestore.args.indexOf('--provider') + 1], 'repograph-compatible');
  assert.equal(afterRestore.args[afterRestore.args.indexOf('--model') + 1], 'manual-model');
  await io.close();
});

test('rejects malformed selected sources without returning their contents', options, async t => {
  const source = { id: 'broken', kind: 'compatible', base: 'file:///private', key: 'fake-test-api-key' };
  const io = await fixture(t, { source, openError: true });
  assert.equal(io.opened.error.code, 'upstream_unavailable');
  assert.equal(JSON.stringify(io.opened).includes(source.key), false);
  await io.close();
});


test('streams the Pi turn and stages only the final proposals for each project path', options, async t => {
  const io = await fixture(t);
  const { id, stage } = await io.turn('edit');
  const { final, events } = await io.collect(id);
  assert.equal(final.ok, true, io.diagnostics());
  assert.equal(events.filter(event => event.event === 'text_delta').map(event => event.data.text).join(''), '已準備\u2028提案。cited.txt:1 完成[見 README.md');
  assert.ok(events.filter(event => event.event === 'text_delta').every(event => !event.data.text.includes('[[')));
  const statuses = events.filter(event => event.event === 'status').map(event => event.data.text);
  assert.ok(statuses.includes('正在讀取專案檔案。'));
  assert.ok(statuses.includes('正在準備檔案變更提案。'));
  assert.ok(statuses.every(text => text.length <= 200));
  assert.deepEqual(events.filter(event => event.event === 'evidence_links').flatMap(event => event.data.links), [
    { path: 'README.md', line: 2 }, { path: 'old.txt', line: 1 }, { path: 'cited.txt', line: 1 }, { path: 'README.md' },
  ]);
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
    const replies = [];
    while (replies.length < 2) {
      const record = await io.read();
      if (record.event) assert.equal(record.event, 'status');
      else replies.push(record);
    }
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
  const { id } = await io.turn('interrupt');
  const { final } = await io.collect(id);
  assert.equal(final.error.code, 'upstream_unavailable');
  assert.match(final.error.message, /中途中斷/);
  await io.close();
});

test('reports a missing Pi binary as tool_missing', options, async t => {
  const io = await fixture(t, { missing: true });
  assert.equal(io.opened.id, 2);
  assert.equal(io.opened.error.code, 'tool_missing');
  await io.close();
});

test('direct Pi reports setup when missing and can use the runner Node without system Node', options, async t => {
  const missing = await fixture(t, { direct: true, missing: true });
  assert.equal(missing.opened.error.code, 'tool_missing');
  assert.match(missing.opened.error.message, /Install Pi/);
  await missing.close();
  const io = await fixture(t, { direct: true });
  const blocked = await io.turn('paths');
  assert.deepEqual((await io.collect(blocked.id)).final.result.operations, []);
  assert.deepEqual(await readdir(io.outside), ['secret.txt']);
  const proposal = await io.turn('edit');
  const result = (await io.collect(proposal.id)).final;
  assert.equal(result.ok, true, io.diagnostics());
  assert.equal(result.result.operations.length, 3);
  assert.equal(await readFile(join(proposal.stage, 'created/note.txt'), 'utf8'), 'new note\n');
  await io.close();
});

function replyText(events) {
  let text = '';
  for (const { event, data } of events) {
    if (event === 'text_delta') text += data.text;
    if (event === 'text_rewind') {
      assert.ok(data.length < text.length);
      text = text.slice(0, data.length);
    }
  }
  return text;
}

async function exchange(io, scenario, params) {
  return io.collect((await io.turn(scenario, params)).id);
}

test('retry retracts partial text and discards its citations', options, async t => {
  const io = await fixture(t);
  const { final, events } = await exchange(io, 'retry');
  assert.equal(final.ok, true);
  assert.deepEqual(events.filter(e => e.event.startsWith('text_')).map(e => [e.event, e.data]), [
    ['text_delta', { text: 'partial old.txt' }], ['text_rewind', { length: 0 }], ['text_delta', { text: 'Recovered.' }],
  ]);
  assert.equal(replyText(events), 'Recovered.');
  assert.ok(events.some(e => e.data.text === '連線不穩，正在重試（第 1/3 次）。'));
  assert.ok(!events.some(e => e.event === 'evidence_links'));
  await io.close();
});

test('reconciles authoritative messages, separates them, reports length and sums final usage', options, async t => {
  const io = await fixture(t);
  const { final, events } = await exchange(io, 'reconcile');
  assert.equal(replyText(events), 'Read README.md\n\nFinal cited.txt:2');
  assert.deepEqual(events.filter(e => e.event === 'text_rewind').map(e => e.data.length), [0, 'Read README.md'.length]);
  assert.deepEqual(events.filter(e => e.event === 'evidence_links').flatMap(e => e.data.links), [{ path: 'README.md' }, { path: 'cited.txt', line: 2 }]);
  assert.deepEqual(final.result, { operations: [], incomplete: true, usage: { input: 11, output: 14, cache_read: 7, cache_write: 7 } });
  assert.deepEqual(events.filter(e => e.event === 'status').map(e => e.data.text), [
    '正在等待模型回應。', '正在思考。', '正在決定下一步。', '正在撰寫修改內容。',
  ]);
  await io.close();
});

for (const reason of ['error', 'length']) {
  test(`overflow recovery replaces ${reason} despite agent_end.willRetry being false`, options, async t => {
    const io = await fixture(t);
    const { final, events } = await exchange(io, `compact-${reason}`);
    assert.deepEqual(final.result, { operations: [] });
    assert.equal(replyText(events), 'keep README.md\n\nretry');
    assert.deepEqual(events.filter(e => e.event === 'text_rewind').map(e => e.data), [{ length: 'keep README.md'.length }]);
    assert.deepEqual(events.filter(e => e.event === 'evidence_links').flatMap(e => e.data.links), [{ path: 'README.md' }]);
    assert.ok(events.some(e => e.data.text === '對話太長，正在整理對話記憶。'));
    await io.close();
  });
}

test('loads remote compaction only for ChatGPT sign-in models', options, async t => {
  const remote = join(extensionRoot, 'codex-compact');
  for (const [config, expected] of [
    [{ provider: '', modelProvider: 'openai-codex', remote }, [false, true]],
    [{ provider: 'openai-codex', remote }, [true]],
    [{ provider: '', modelProvider: 'openai', remote }, [false]],
    [{ provider: '', modelProvider: 'openai-codex' }, [false]],
  ]) {
    const io = await fixture(t, config);
    assert.equal((await exchange(io, 'retry')).final.ok, true);
    assert.deepEqual(await io.spawns(), expected, JSON.stringify(config));
    await io.close();
  }
  const io = await fixture(t, { remote: 'relative/codex-compact', openError: true });
  assert.match(io.opened.error.message, /PI_ASSISTANT_REMOTE_COMPACTION/);
  await io.close();
});

for (const [scenario, ok] of [['remote-fold', false], ['remote-fold-late', true]]) {
  test(`a cancelled remote compaction switches the conversation to Pi's own compaction (${scenario})`, options, async t => {
    const io = await fixture(t, { provider: '', modelProvider: 'openai-codex', remote: join(extensionRoot, 'codex-compact'), conversation: 'topic_7' });
    const { final } = await exchange(io, scenario);
    if (ok) assert.equal(final.ok, true);
    else assert.deepEqual(final.error, { code: 'upstream_unavailable', message: '遠端整理對話記憶失敗，已改用一般整理方式。這次回答沒有完成，請再問一次。' });
    assert.equal((await exchange(io, 'retry')).final.ok, true);
    assert.deepEqual(await io.spawns(), [false, true, false]);
    assert.ok((await readdir(io.session)).includes('topic_7.native-compaction'));
    await io.close();
  });
}

test('bounds large deltas without splitting surrogate pairs', options, async t => {
  const io = await fixture(t);
  const { final, events } = await exchange(io, 'chunk');
  const chunks = events.filter(e => e.event === 'text_delta').map(e => e.data.text);
  assert.equal(final.ok, true);
  assert.equal(chunks.join(''), 'a'.repeat(15_999) + '🌿' + 'b'.repeat(23_999));
  assert.ok(chunks.every(text => text.length <= 16_000 && !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(text)));
  await io.close();
});

test('repeats the active status while the provider is quiet', options, async t => {
  const io = await fixture(t, { silence: 2 });
  const { final, events } = await exchange(io, 'quiet');
  assert.equal(final.ok, true);
  assert.ok(events.filter(e => e.event === 'status' && e.data.text === '正在等待模型回應。').length >= 3);
  await io.close();
});

for (const scenario of ['hang', 'hang-ignore']) {
  test(`silence aborts a turn and permits the next prompt (${scenario})`, { timeout: 9_000 }, async t => {
    const io = await fixture(t, { silence: 0.3 });
    const { final, events } = await exchange(io, scenario);
    assert.deepEqual(final.error, { code: 'upstream_unavailable', message: '模型超過 0.3 秒沒有任何回應，已停止這次回答。可以再問一次。' });
    assert.equal(replyText(events), '');
    assert.equal((await exchange(io, 'retry')).final.ok, true);
    await io.close();
  });
}

test('reopens the saved conversation by file, preserves extension order, and reports only the crash stderr tail', options, async t => {
  const io = await fixture(t, { conversation: 'topic_42', extensions: ['b', 'a'].map(name => join(extensionRoot, name)).join(':') });
  const { final } = await exchange(io, 'crash');
  assert.deepEqual(final.error, { code: 'upstream_unavailable', message: '模型程式意外結束，這次回答沒有完成。再問一次會接續原本的對話。' });
  assert.equal(replyText((await exchange(io, 'retry')).events), 'Recovered.');
  await io.close();
  assert.equal(io.diagnostics(), ('a'.repeat(5_000) + 'b'.repeat(5_000) + 'private crash detail').slice(-8192));
});

test('rejects invalid conversation IDs and relative extension paths before starting Pi', options, async t => {
  for (const config of [{ conversation: '../wrong' }, { extensions: `${join(extensionRoot, 'a')}:relative` }]) {
    const io = await fixture(t, { ...config, openError: true });
    assert.equal(io.opened.error.code, 'upstream_unavailable');
    assert.match(io.opened.error.message, config.conversation ? /對話識別碼/ : /絕對路徑/);
    await io.close();
  }
});

function images(root) {
  return [{ file: join(root, 'first.bin'), mime: 'image/jpeg', label: '第一張' }, { file: join(root, 'second.bin'), mime: 'image/png', label: '第二張' }];
}

test('forwards labeled images as ordered base64 blocks', options, async t => {
  const io = await fixture(t);
  const { final, events } = await exchange(io, 'images', { images: images(io.root) });
  assert.equal(final.ok, true);
  assert.equal(replyText(events), 'Both images received.');
  await io.close();
});

test('rejects image input without prompting a text-only model, including project image reads', options, async t => {
  const io = await fixture(t, { textOnly: true });
  const { final } = await exchange(io, 'unexpected', { images: images(io.root) });
  assert.deepEqual(final.error, { code: 'unsupported_input', message: '目前的模型看不到圖片。請在 Pi 換成支援圖片的模型，或移除圖片後再問。' });
  assert.equal((await exchange(io, 'text-only')).final.ok, true);
  await io.close();
});

test('views project images by signature and rejects non-images, traversal, symlinks and private paths', options, async t => {
  const io = await fixture(t);
  const { final, events } = await exchange(io, 'view');
  assert.equal(final.ok, true);
  assert.ok(events.some(e => e.data.text === '正在查看圖片。'));
  assert.deepEqual(events.filter(e => e.event === 'evidence_links').flatMap(e => e.data.links).map(l => l.path),
    ['first.bin', 'second.bin', 'third.bin', 'fourth.bin']);
  await io.close();
});

test('sends the project overview again only after it changes, preserving current items', options, async t => {
  const io = await fixture(t);
  const overview = async packet => JSON.parse(replyText((await exchange(io, 'overview', { context: packet })).events));
  assert.deepEqual(await overview(context), { name: 'fixture', note: false, selected: 'private.txt' });
  const changedItems = { ...context, items: [...context.items, { path: 'old.txt' }] };
  assert.deepEqual(await overview(changedItems), { note: true, selected: 'old.txt' });
  assert.deepEqual(await overview({ ...changedItems, project: { ...context.project, name: 'changed' } }),
    { name: 'changed', note: false, selected: 'old.txt' });
  await io.close();
});
