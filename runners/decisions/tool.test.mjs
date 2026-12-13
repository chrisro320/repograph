import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { chatProvider, enableBundledJudge, judgeSettingsDir, linux, mockCloud, modelSourceProvider, serverEnvironment } from './mock.mjs';

const runner = fileURLToPath(new URL('./judge.mjs', import.meta.url));
const key = 'sk-or-local-redaction-canary';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'judge-tool-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, '.config/repograph'); mkdirSync(dir, { recursive: true });
  const file = join(dir, 'decisions.json');
  async function run(args, input = {}, status = 0, nodeArgs = []) {
    const child = spawn(process.execPath, [...nodeArgs, runner, ...args], { env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = ''; child.stdout.on('data', c => { out += c; }); child.stderr.on('data', c => { err += c; });
    child.stdin.end(JSON.stringify(input));
    const [code] = await once(child, 'close');
    assert.ok(!out.includes(key) && !err.includes(key), 'credential exposed on stdout or stderr');
    assert.equal(code, status, `unexpected exit for ${args[0]}: ${out} ${err}`);
    return out;
  }
  const call = async (...args) => {
    const reply = JSON.parse(await run(...args));
    if (reply && typeof reply === 'object' && 'source_presets' in reply) {
      assert.deepEqual(reply.source_presets.map(p => [p.kind, p.key]), [['ollama', 'none'], ['google', 'required'], ['openrouter', 'required'], ['openai', 'required'], ['compatible', 'optional']]);
      delete reply.source_presets;
    }
    return reply;
  };
  return { home, dir, file, call, run };
}

test('初次安裝沒有模型來源，讀取設定不建立檔案', async t => {
  const { file, call } = fixture(t);
  const desc = await call(['describe']);
  assert.ok(desc.capabilities.includes('rehome'));
  assert.ok(desc.capabilities.includes('model_sources'));
  assert.equal(desc.version, '1.4');
  assert.equal(desc.settings_schema.model_order, 'ordered_model_ids');
  const cfg = await call(['config', 'get']);
  assert.deepEqual(cfg, { key_status: 'missing', model_order: [], sources: [] });
  assert.deepEqual(await call(['models']), { models: [], catalog_status: 'complete' });
  assert.deepEqual(await call(['config', 'set'], { model_order: cfg.model_order, key_file: key }, 1), { error: 'invalid_request' });
  assert.deepEqual(await call(['config', 'get'], { api_key: key }, 1), { error: 'invalid_request' });
  assert.deepEqual(await call(['config', 'set'], { model_order: [], remove_source: 'openai' }, 1), { error: 'invalid_request' });
  assert.equal(existsSync(file), false);
});

test('tool requests select their locale without changing the config payload', async t => {
  const { call } = fixture(t);
  assert.equal((await call(['describe'])).name, '素材與文件判讀');
  assert.equal((await call(['describe'], { locale: 'en' })).name, 'Asset and document classification');
  assert.equal((await call(['describe'], { locale: 'zh-CN' })).name, '素材与文档分类');
  const result = await call(['config', 'set'], { locale: 'en', model_order: [] });
  assert.deepEqual(result.model_order, []);
});

test('新增、移除與復原來源，金鑰不出現在回應或設定', async t => {
  const { home, file, call } = fixture(t);
  const requests = [];
  const provider = modelSourceProvider({
    '/google/v1beta/openai/models': req => {
      requests.push(req.headers.authorization === `Bearer ${key}`);
      return { data: [{ id: 'models/gemini-mock', name: key }, { id: `models/${key}` }] };
    },
    '/catalog/api/v1/models': req => {
      assert.equal(req.headers.authorization, undefined);
      return { data: [{ id: 'google/gemini-mock', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
        context_length: 10000, pricing: { prompt: '0.000001', completion: '0.000002' } }] };
    },
  }, () => { throw new Error(); });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  t.after(() => new Promise(resolve => provider.close(resolve)));
  const nodeArgs = mockCloud(`http://127.0.0.1:${provider.address().port}`, {
    'https://generativelanguage.googleapis.com': '/google', 'https://openrouter.ai': '/catalog',
  });
  const config = (input, status = 0) => call(['config', 'set'], input, status, nodeArgs);
  const list = () => call(['models'], {}, 0, nodeArgs);
  const base = 'https://generativelanguage.googleapis.com/v1beta/openai';
  const added = await config({ add_source: { kind: 'google', base: `${base}/`, key } });
  const google = { id: 'google', kind: 'google', label: 'Google AI Studio', base, key_status: 'configured', local: false };
  assert.deepEqual(added, { key_status: 'missing', model_order: [], sources: [google] });
  const secretFile = join(home, 'keys/google.key');
  if (process.platform !== 'win32') assert.equal(statSync(secretFile).mode & 0o777, 0o600);
  assert.ok(readFileSync(secretFile, 'utf8') === key);
  assert.ok(!readFileSync(file, 'utf8').includes(key));
  const id = 'google:gemini-mock';
  assert.deepEqual(await list(), { catalog_status: 'complete', source_status: { google: 'complete' }, models: [
    { id, label: 'gemini-mock', api: 'google', is_free: false, modalities: ['text', 'image'], note: null, context_length: 10000 },
  ] });
  assert.deepEqual((await config({ model_order: [id], expected_order: [] })).model_order, [id]);
  const removed = await config({ remove_source: 'google' });
  assert.deepEqual(removed, { key_status: 'missing', model_order: [], sources: [], removed: 'google' });
  assert.ok(existsSync(secretFile));
  assert.deepEqual(await list(), { catalog_status: 'complete', models: [] });
  assert.deepEqual(await config({ remove_source: 'google' }, 1), { error: 'unknown_source' });
  assert.equal((await config({ add_source: { kind: 'google' } })).sources[0].id, 'google-2');
  const restored = await config({ restore_source: 'google' });
  assert.deepEqual(restored.model_order, []);
  assert.deepEqual(restored.sources[1], google);
  assert.deepEqual((await config({ model_order: [], expected_order: [] })).model_order, []);
  assert.deepEqual(requests, [true, true]);
  const replacement = 'replacement-test-secret';
  const changed = await config({ update_source: { id: 'google', base, key: replacement } });
  assert.equal(changed.sources.find(source => source.id === 'google').key_status, 'configured');
  assert.equal(readFileSync(secretFile, 'utf8'), replacement);
  if (process.platform !== 'win32') assert.equal(statSync(secretFile).mode & 0o777, 0o600);
  assert.ok(!readFileSync(file, 'utf8').includes(replacement));
  assert.ok(!readFileSync(`${file}.before-settings`, 'utf8').includes(key));
});

test('直接來源列出未定價聊天模型，更新網址和金鑰並加入手動模型', async t => {
  const { dir, file, call, run } = fixture(t);
  const oldKey = 'sk-old-test-secret', newKey = 'new-test-secret', calls = [];
  const provider = modelSourceProvider({
    '/openai/v1/models': req => {
      calls.push(req.headers.authorization === `Bearer ${oldKey}`);
      return { data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-unpriced' },
        { id: 'embedding-only', architecture: { input_modalities: ['text'], output_modalities: ['embedding'] } }] };
    },
    '/updated/v1/models': req => {
      calls.push(req.headers.authorization === `Bearer ${newKey}`);
      return { data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-unpriced' }] };
    },
    '/catalog/api/v1/models': () => ({ data: [] }),
  }, () => { throw new Error(); });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  t.after(() => new Promise(resolve => provider.close(resolve)));
  const nodeArgs = mockCloud(`http://127.0.0.1:${provider.address().port}`, {
    'https://api.openai.com': '/openai', 'https://updated.example.test': '/updated', 'https://openrouter.ai': '/catalog',
  });
  writeFileSync(join(dir, 'legacy.env'), `OPENAI_API_KEY=${oldKey}\n`);
  writeFileSync(file, JSON.stringify({ providers: [{ api: 'openai', model: 'original', key_file: 'legacy.env' }] }));
  const listing = await call(['models'], { source: 'openai' }, 0, nodeArgs);
  assert.equal(listing.status, 'complete');
  assert.ok(listing.models.some(model => model.id === 'gpt-4o-mini'));
  assert.equal(listing.models.find(model => model.id === 'gpt-unpriced').note, '查不到價格');
  assert.equal(listing.models.some(model => model.id === 'embedding-only'), false);
  const image = join(dir, 'probe.png'); writeFileSync(image, png);
  assert.deepEqual(await call(['test', '--image', image], {}, 1, nodeArgs), { error: 'model_unavailable' });
  const updated = await run(['config', 'set'], { update_source: { id: 'openai', base: 'https://updated.example.test/v1', key: newKey } }, 0, nodeArgs);
  assert.ok(!updated.includes(oldKey) && !updated.includes(newKey));
  assert.ok(!readFileSync(file, 'utf8').includes(newKey));
  assert.equal((await call(['models'], { source: 'openai' }, 0, nodeArgs)).status, 'complete');
  assert.ok(calls.length >= 2 && calls.every(Boolean));
  const order = ['openai:original', 'openai:manual-chat'];
  const saved = await call(['config', 'set'], { model_order: order, expected_order: order.slice(0, 1), manual_model: order[1] }, 0, nodeArgs);
  assert.deepEqual(saved.model_order, order);
  assert.ok((await call(['models'], { source: 'openai' }, 0, nodeArgs)).models.some(model => model.id === 'manual-chat'));
  const reordered = [order[1], order[0]];
  await call(['config', 'set'], { model_order: reordered, expected_order: order }, 0, nodeArgs);
  assert.deepEqual(await call(['test', '--image', image], {}, 1, nodeArgs), { error: 'model_unavailable' });
  const plan = await call(['estimate'], { work: 'classify', assets: 0, docs: 1, lanes: 1 }, 0, nodeArgs);
  assert.equal(plan.paid, null);
});

test('live catalog, persisted primary/fallback, one-model connection test, key redaction and conditional undo', async t => {
  const { home, dir, file, call } = fixture(t);
  const calls = []; let refusal = false, offline = false;
  const answer = choice => ({ type: 'choice', choice, confidence: 1, probabilities: { [choice]: 1 } });
  const provider = createServer(async (req, res) => {
    if (req.url === '/api/v1/models') {
      assert.equal(req.headers.authorization, undefined);
      if (offline) return res.writeHead(503).end(key);
      return res.end(JSON.stringify({ data: [
        { id: 'new:free', name: 'Free Image', architecture: { input_modalities: ['image'], output_modalities: ['decisions'] } },
        { id: 'metered', pricing: { prompt: '0', completion: '0', image: '0.02' } },
        { id: 'zero', pricing: { prompt: '0', completion: '0', image: '0' } },
        { id: 'wrong', architecture: { input_modalities: ['text'] } },
      ] }));
    }
    assert.equal(req.url, '/api/alpha/decisions');
    assert.ok(req.headers.authorization === `Bearer ${key}`, 'test should use the configured local credential');
    const chunks = []; for await (const c of req) chunks.push(c);
    const data = JSON.parse(Buffer.concat(chunks)); calls.push(data.model);
    assert.ok(data.state.some(part => part?.image_url?.url.startsWith('data:image/png;base64,')));
    if (refusal) return res.writeHead(401).end(key);
    if (data.questions.side) return res.end(JSON.stringify({ model: data.model, answers: { side: answer('left') } }));
    if (data.model === 'new:free') return res.writeHead(404).end(key);
    res.end(JSON.stringify({ model: data.model, answers: { category: answer('keep'), reason: answer('subject') } }));
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening'); t.after(() => new Promise(resolve => provider.close(resolve)));
  const base = `http://127.0.0.1:${provider.address().port}`;
  const original = { providers: [{ api: 'openrouter', model: 'original:free', key_env: 'CUSTOM_KEY', key_file: '~/.config/repograph/key.env', base, rpm: 900 }], retained: 'keep this field' };
  writeFileSync(file, JSON.stringify(original));
  writeFileSync(join(dir, 'key.env'), `CUSTOM_KEY="${key}"\nNOT_RUN=$(touch ${join(home, 'executed')})\n`);
  const saved = await call(['config', 'get']);
  assert.deepEqual(saved, { key_status: 'configured', model_order: ['openrouter:original:free'], sources: [
    { id: 'openrouter', kind: 'openrouter', label: 'OpenRouter', base: `${base}/api/v1`, key_status: 'configured', local: true },
  ] });
  assert.deepEqual(JSON.parse(readFileSync(file)), original);
  const menu = await call(['models']); assert.equal(menu.catalog_status, 'complete');
  assert.equal(menu.models.find(m => m.id === 'openrouter:new:free').label, 'Free Image');
  assert.equal(menu.models.find(m => m.id === 'openrouter:metered').is_free, false);
  assert.equal(menu.models.find(m => m.id === 'openrouter:zero').is_free, true);
  assert.equal(menu.models.some(m => m.id === 'openrouter:wrong'), false);
  const order = ['openrouter:new:free', ...saved.model_order];
  assert.deepEqual(await call(['config', 'set'], { model_order: order, expected_order: saved.model_order }), { ...saved, model_order: order });
  const disk = JSON.parse(readFileSync(file)); assert.equal(disk.retained, original.retained);
  assert.equal(disk.providers[1].key_env, 'CUSTOM_KEY'); assert.equal(disk.providers[1].rpm, 900); assert.equal(disk.providers[1].base, base);
  assert.deepEqual(JSON.parse(readFileSync(`${file}.before-settings`)), original);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(await call(['config', 'set'], { model_order: saved.model_order, expected_order: saved.model_order }, 1), { error: 'conflict' });
  assert.deepEqual(await call(['config', 'set'], { model_order: [key] }, 1), { error: 'invalid_order' });
  const image = join(home, 'test.png'); writeFileSync(image, png);
  assert.deepEqual(await call(['test', '--image', image]), { ok: true }); assert.deepEqual(calls.splice(0), ['new:free']);
  refusal = true; assert.deepEqual(await call(['test', '--image', image], {}, 1), { error: 'unauthorized' });
  assert.deepEqual(calls.splice(0), ['new:free'], 'a test must never fall back to another model'); refusal = false;
  const item = { target: { id: 'art', label: 'Art', note: '' }, note: '', item: { path: 'piece.png', sha256: 'a'.repeat(64), current: null } };
  assert.deepEqual(await call(['rehome', '--image', image], item), { decision: 'keep' });
  assert.deepEqual(calls.splice(0), ['new:free', 'original:free']);
  offline = true; assert.equal((await call(['models'])).catalog_status, 'local_only');
  assert.deepEqual(await call(['config', 'set'], { model_order: saved.model_order, expected_order: order }), saved);
  assert.deepEqual(await call(['rehome', '--image', image], item), { decision: 'keep' });
  assert.deepEqual(calls, ['original:free']);
  rmSync(join(dir, 'key.env')); assert.deepEqual(await call(['test', '--image', image], {}, 1), { error: 'missing_key' });
  assert.equal(existsSync(join(home, 'executed')), false);
});

test('saved text-only primary uses a text probe; rehome sends its image only to the visual fallback', async t => {
  const { home, dir, file, call } = fixture(t);
  const rows = ['words', 'visual'].map(id => ({ id, architecture: { input_modalities: id === 'words' ? ['text'] : ['text', 'image'], output_modalities: ['text'] } }));
  const calls = [];
  const answer = choice => ({ type: 'choice', choice, confidence: 1, probabilities: { [choice]: 1 } });
  const provider = chatProvider(rows, ({ model, messages }) => {
    const content = messages[1].content;
    calls.push({ model, questions: JSON.parse(content[0].text).questions.map(q => q.name), images: content.filter(p => p.type === 'image_url').length });
    return { result: { probe: answer('yes'), side: answer('left'), category: answer('keep'), reason: answer('subject') } };
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening'); t.after(() => new Promise(resolve => provider.close(resolve)));
  const base = `http://127.0.0.1:${provider.address().port}`;
  writeFileSync(join(dir, 'key'), 'sk-or-local-mock');
  writeFileSync(file, JSON.stringify({ providers: [{ api: 'openrouter', model: 'words', key_file: 'key', base }] }));
  const model_order = ['openrouter:words', 'openrouter:visual'];
  await call(['config', 'set'], { model_order, expected_order: ['openrouter:words'] });
  rows.length = 0;
  const image = join(home, 'probe.png');
  assert.deepEqual(await call(['test', '--image', image]), { ok: true });
  writeFileSync(image, png);
  const input = { target: { id: 'art', label: '圖', note: '' }, note: '', item: { path: 'a.png', sha256: '1'.repeat(64), current: null } };
  assert.deepEqual(await call(['rehome', '--image', image], input), { decision: 'keep' });
  await call(['config', 'set'], { model_order: [...model_order].reverse(), expected_order: model_order });
  assert.deepEqual(await call(['test', '--image', image]), { ok: true });
  assert.deepEqual(calls, [{ model: 'words', questions: ['probe'], images: 0 }, { model: 'visual', questions: ['category', 'reason'], images: 1 }, { model: 'visual', questions: ['side'], images: 1 }]);
});

test('rehome localizes model instructions and the returned reason', async t => {
  const { home, dir, file, call } = fixture(t);
  const rows = [{ id: 'visual', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } }];
  const calls = [];
  const answer = choice => ({ type: 'choice', choice, confidence: 1, probabilities: { [choice]: 1 } });
  const provider = chatProvider(rows, ({ messages }) => {
    calls.push(messages);
    return { result: { category: answer('target'), reason: answer('subject') } };
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening'); t.after(() => new Promise(resolve => provider.close(resolve)));
  const base = `http://127.0.0.1:${provider.address().port}`;
  writeFileSync(join(dir, 'key'), 'sk-or-local-mock');
  writeFileSync(file, JSON.stringify({ providers: [{ api: 'openrouter', model: 'visual', key_file: 'key', base }] }));
  const image = join(home, 'probe.png'); writeFileSync(image, png);
  const input = { target: { id: 'art', label: 'Art', note: '' }, note: '', item: { path: 'a.png', sha256: '1'.repeat(64), current: null } };
  const english = await call(['rehome', '--image', image], { ...input, locale: 'en' });
  assert.match(english.reason, /main subject.*Art/);
  assert.match(calls.at(-1)[0].content, /notes, reasons, newly drafted category names, and replies in English/);
  const simplified = await call(['rehome', '--image', image], { ...input, locale: 'zh-CN' });
  assert.match(simplified.reason, /缩略图.*Art/);
  assert.match(calls.at(-1)[0].content, /简体中文及大陆用语/);
});

test('runner settings: HTTP save, primary probe, reload and undo use the same tool-owned file', { timeout: 10_000 }, async t => {
  const { home, dir: legacyDir } = fixture(t);
  const id = linux ? 'local' : 'decisions';
  const dir = linux ? legacyDir : judgeSettingsDir(home);
  mkdirSync(dir, { recursive: true });
  const repo = join(home, 'repo'); mkdirSync(repo);
  if (linux) writeFileSync(join(dir, 'tools.toml'), `[tools.local]\npath=${JSON.stringify(runner)}\n`);
  const used = [];
  const provider = createServer(async (req, res) => {
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'a' }, { id: 'b' }] }));
    assert.equal(req.url, '/v1/decisions');
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    used.push(body.model);
    assert.ok(body.input[0].content.some(p => p.type === 'input_image' && p.image_url.startsWith('data:image/png;base64,')));
    res.end(JSON.stringify({ model: body.model, answers: [{ name: 'side', type: 'choice', choice: 'left', confidence: 1, probabilities: [{ value: 'left', probability: 1 }] }] }));
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  const base = `http://127.0.0.1:${provider.address().port}`;
  writeFileSync(join(dir, 'decisions.json'), JSON.stringify({ providers: ['a', 'b'].map(model => ({ api: 'openai', model, key_file: '~/.config/repograph/probe.env', base })),
    model_order: ['openai:a', 'openai:b'] }));
  writeFileSync(join(dir, 'probe.env'), `OPENAI_API_KEY=${key}\n`);
  const bin = process.env.REPOGRAPH_BIN ?? fileURLToPath(new URL('../../target/debug/repograph', import.meta.url));
  const child = spawn(bin, ['serve', repo, '--no-open', '--port', '0'], { env: serverEnvironment(home), stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stderr.on('data', chunk => { log += chunk; });
  try {
    const [server] = await once(createInterface({ input: child.stdout }), 'line', { signal: t.signal });
    if (!linux) await enableBundledJudge(server, t.signal);
    const request = async (path, method = 'GET', body) => {
      const reply = await fetch(`${server}/api/tools${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
      const text = await reply.text();
      assert.ok(!text.includes(key), 'response exposed a credential'); assert.equal(reply.status, 200, text); return JSON.parse(text);
    };
    assert.deepEqual((await request('')).tools, [id]); assert.equal((await request(`/${id}`)).name, '素材與文件判讀');
    const models = (await request(`/${id}/models`)).models; assert.equal(models.find(m => m.id === 'openai:b').is_free, false);
    const config = `/${id}/config`, test = `/${id}/test`;
    const initial = await request(config), order = [...initial.model_order].reverse();
    const saved = await request(config, 'PUT', { model_order: order, expected_order: initial.model_order });
    assert.deepEqual(await request(config), saved); assert.equal(saved.key_status, 'configured');
    assert.deepEqual(await request(test, 'POST', {}), { ok: true });
    assert.deepEqual(await request(config, 'PUT', { model_order: initial.model_order, expected_order: order }), initial);
    await request(test, 'POST', {}); assert.deepEqual(used, ['b', 'a']);
    if (linux) {
      const legacyPackage = join(home, 'legacy-package'); mkdirSync(legacyPackage);
      for (const module of ['judge.mjs', 'tool.mjs', 'model-settings.mjs', 'model-settings-shared.mjs', 'work.mjs', 'work-models.mjs', 'i18n.mjs', 'cli-messages.mjs', 'server-paths.mjs']) {
        copyFileSync(fileURLToPath(new URL(module, import.meta.url)), join(legacyPackage, module));
      }
      writeFileSync(join(legacyPackage, 'plugin.toml'), `id = "decisions"
name = "素材與文件判讀"
description = "建議素材類別"
author = "Repograph contributors"
version = "1.3"
api_version = 1
extensions = [{ point = "judge", version = 1, commands = ["rehome"] }]
program = "judge.mjs"
permissions = [{ kind = "read", target = "模型設定", purpose = "取得模型順序" }, { kind = "network", target = "localhost", purpose = "測試連線" }]
`);
      const installed = await fetch(`${server}/api/plugins`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: legacyPackage }),
      });
      const detail = await installed.json();
      assert.equal(installed.status, 201, JSON.stringify(detail));
      assert.equal(detail.enabled, false);
      const enabled = await fetch(`${server}/api/plugins/${detail.id}/enabled`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, revision: detail.revision }),
      });
      assert.equal(enabled.status, 200, await enabled.text());
      assert.ok((await request(`/${detail.id}`)).capabilities.includes('rehome'));
      const pluginDir = judgeSettingsDir(home);
      mkdirSync(pluginDir, { recursive: true });
      writeFileSync(join(pluginDir, 'decisions.json'), JSON.stringify({
        providers: [{ api: 'openai', model: 'sandbox', key_file: '~/.config/repograph/probe.env' }],
      }));
      const separate = await request(`/${detail.id}/config`);
      assert.equal(separate.key_status, 'missing');
      assert.deepEqual(separate.model_order, ['openai:sandbox']);
      assert.deepEqual(await request(config), initial);
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) { const closed = once(child, 'close'); child.kill(); await closed; }
    await new Promise(resolve => provider.close(resolve));
  }
  assert.ok(!log.includes(key), 'server logged a credential');
});
