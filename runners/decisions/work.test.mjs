import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chatProvider, mockCloud, modelSourceProvider } from './mock.mjs';

const runner = fileURLToPath(new URL('judge.mjs', import.meta.url));
const catalog = [
  ['paid', ['text', 'image'], { prompt: '0.000001', completion: '0.000002', request: '0.001', image: '0.002' }],
  ['text:free', ['text'], { prompt: '0', completion: '0' }],
  ['vision:free', ['text', 'image'], { prompt: '0', completion: '0' }],
].map(([id, input_modalities, pricing]) => ({ id, pricing, architecture: { input_modalities, output_modalities: ['text'] }, context_length: 10000 }));
const good = { category: 'notes', confidence: 0.9, reason: '內文記錄了決定。' };
const item = { lane: 'first', avoid_models: [], allow_paid: false, budget_usd: 0,
  categories: [{ id: 'notes', label: '紀錄', note: '決定與討論', path: '紀錄' }], guide: null,
  item: { kind: 'docs', path: 'memo.md', sha256: '1'.repeat(64), title: '會議', excerpt: '同意提案', image: false } };
const sample = { key: 's', path: 'memo.md', title: '會議', excerpt: '同意提案', image: false };
const old = { id: 'notes', label: '紀錄', parent: null, note: '決定與討論' };
const draftInput = { kind: 'docs', allow_paid: false, budget_usd: 0, guide: null, existing: [old], max_leaf: 20, samples: [sample] };
const tree = { nodes: ['紀錄', '指引', '參考'].map((label, i) => ({ key: ['notes', 'guide', 'ref'][i], label, note: ['決定與討論', '說明步驟', '提供背景'][i], parent: null, existing: i === 0 ? 'notes' : null, examples: i === 0 ? ['s'] : [] })), reason: '依資料用途區分。' };
const rank = { question: '哪裡記錄了決定？', candidates: [{ key: 'm', path: 'memo.md', text: '會議決定' }] };

async function setup(t, respond, order = ['text:free', 'vision:free', 'paid'], available = catalog) {
  const dir = mkdtempSync(join(tmpdir(), 'judge-work-')), calls = [];
  const server = chatProvider(available, payload => { calls.push(payload); return respond(payload); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const base = `http://127.0.0.1:${server.address().port}`, settings = join(dir, 'settings.json');
  writeFileSync(join(dir, 'key.env'), 'OPENROUTER_API_KEY=sk-or-local-mock\nOPENAI_API_KEY=sk-or-local-mock\n');
  const providers = order.map(model => ({ api: model.startsWith('gpt-') ? 'openai' : 'openrouter', model, key_file: 'key.env', base }));
  const model_order = providers.map(p => `${p.api}:${p.model}`);
  writeFileSync(settings, JSON.stringify({ providers: providers.reverse(), model_order }));
  const env = { HOME: dir, PATH: process.env.PATH, XDG_CONFIG_HOME: join(dir, 'config'), XDG_CACHE_HOME: join(dir, 'cache'), XDG_DATA_HOME: join(dir, 'data'), XDG_STATE_HOME: join(dir, 'state') };
  const start = (cmd, flags = []) => spawn(process.execPath, [runner, cmd, '--settings', settings, ...flags], { env });
  async function run(cmd, input, flags, transcript = false) {
    const child = start(cmd, flags); let out = '', err = '';
    child.stderr.on('data', c => { err += c; }); child.stdout.on('data', c => { out += c; });
    child.stdin.end(JSON.stringify(input)); assert.equal((await once(child, 'close'))[0], 0, err);
    if (transcript) t.diagnostic(`${cmd} stdin ${JSON.stringify(input)}\n${cmd} stdout ${out.trim()}`);
    return JSON.parse(out);
  }
  return { dir, calls, start, run };
}
async function sourceSetup(t, provider, origins = {}) {
  const home = mkdtempSync(join(tmpdir(), 'judge-source-'));
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  t.after(() => new Promise(resolve => provider.close(() => { rmSync(home, { recursive: true, force: true }); resolve(); })));
  const base = `http://127.0.0.1:${provider.address().port}`;
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH };
  const nodeArgs = mockCloud(base, { ...origins, [base]: '' });
  const key = 'test-model-source-private';
  async function run(...args) {
    const input = typeof args.at(-1) === 'object' ? args.pop() : {};
    const child = spawn(process.execPath, [...nodeArgs, runner, ...args], { env });
    let out = '', err = '';
    child.stderr.on('data', c => { err += c; }); child.stdout.on('data', c => { out += c; });
    child.stdin.end(JSON.stringify(input));
    assert.equal((await once(child, 'close'))[0], 0, '模型來源命令失敗');
    assert.ok(!out.includes(key) && !err.includes(key), '金鑰出現在輸出');
    return JSON.parse(out);
  }
  return { base, key, run };
}

test('Ollama 走原生能力查詢與原生聊天，依輸入大小設定上下文且費用為零', async t => {
  const calls = [], shown = [];
  const context = { 'writer:latest': 32768, 'vision:latest': 8192, 'tiny:latest': 1024 };
  const provider = modelSourceProvider({
    '/custom/v1/models': req => {
      assert.equal(req.method, 'GET');
      assert.equal(req.headers.authorization, undefined);
      return { data: [{ id: 'writer:latest' }, { id: 'vision:latest' }, { id: 'tiny:latest' }, { id: 'embedding:latest' }] };
    },
    '/api/show': (req, { model }) => {
      assert.equal(req.method, 'POST');
      assert.equal(req.headers.authorization, undefined);
      shown.push(model);
      return { capabilities: model === 'vision:latest' ? ['completion', 'vision'] : model === 'embedding:latest' ? ['embedding'] : ['completion'],
        model_info: { 'general.architecture': 'mock', ...(context[model] && { 'mock.context_length': context[model] }) } };
    },
  }, (req, payload) => {
    assert.equal(req.url, '/api/chat');
    assert.equal(req.headers.authorization, undefined);
    assert.equal(payload.stream, false);
    assert.equal(payload.format, 'json');
    assert.equal(payload.messages[0].role, 'system');
    assert.equal(typeof payload.messages[1].content, 'string');
    calls.push([payload.model, payload.options.num_ctx, payload.options.num_predict]);
    return { result: good, usage: { prompt_tokens: 900, completion_tokens: 40 } };
  });
  const { base, run } = await sourceSetup(t, provider);
  const cfg = await run('config', 'set', { add_source: { kind: 'ollama', base: `${base}/custom/v1` } });
  assert.equal(cfg.sources[0].key_status, 'not_needed');
  assert.equal(cfg.sources[0].local, true);
  assert.deepEqual((await run('models')).models, [
    { id: 'ollama:writer:latest', api: 'ollama', label: 'writer:latest', is_free: true, modalities: ['text'], note: null, context_length: 32768 },
    { id: 'ollama:vision:latest', api: 'ollama', label: 'vision:latest', is_free: true, modalities: ['text', 'image'], note: null, context_length: 8192 },
    { id: 'ollama:tiny:latest', api: 'ollama', label: 'tiny:latest', is_free: true, modalities: ['text'], note: null, context_length: 1024 },
  ]);
  assert.deepEqual(shown.sort(), ['embedding:latest', 'tiny:latest', 'vision:latest', 'writer:latest']);
  await run('config', 'set', { model_order: ['ollama:tiny:latest'] });
  assert.equal((await run('classify', item)).code, 'no_model');
  assert.deepEqual(calls, []);
  await run('config', 'set', { model_order: ['ollama:tiny:latest', 'ollama:writer:latest'], expected_order: ['ollama:tiny:latest'] });
  assert.deepEqual(await run('classify', item), { decision: 'category', ...good, model: 'writer:latest', cost_usd: 0 });
  const long = { ...item, item: { ...item.item, excerpt: '會議決定。'.repeat(5000) } };
  assert.deepEqual(await run('classify', long), { decision: 'category', ...good, model: 'writer:latest', cost_usd: 0 });
  assert.deepEqual(calls, [['writer:latest', 8192, 384], ['writer:latest', 32768, 384]]);
  const crowded = { ...draftInput, samples: [{ ...sample, excerpt: '會議決定。'.repeat(5000) }] };
  assert.equal((await run('draft_taxonomy', crowded)).decision, 'unavailable');
  const [model, num_ctx, num_predict] = calls[2];
  assert.deepEqual([model, num_ctx], ['writer:latest', 32768]);
  assert.ok(num_predict >= 4096 && num_predict < 8192, `num_predict ${num_predict}`);
  const flooded = { ...draftInput, samples: [{ ...sample, excerpt: '會議決定。'.repeat(6000) }] };
  assert.equal((await run('draft_taxonomy', flooded)).code, 'no_model');
  assert.equal(calls.length, 3);
});

test('Google 採用指定供應商最高費率，未定價或價格不唯一的相容模型不執行', async t => {
  const calls = [];
  const google = 'https://generativelanguage.googleapis.com';
  const compatible = 'https://models.example.test';
  const pricing = { ...catalog[0].pricing, input_cache_write: '0.0000015',
    overrides: [{ min_prompt_tokens: 5000, prompt: '0.000002', completion: '0.000004' }] };
  const provider = modelSourceProvider({
    '/catalog/api/v1/models': req => {
      assert.equal(req.headers.authorization, undefined);
      return { data: [
        { ...catalog[0], id: 'google/gemini-mock', pricing },
        { ...catalog[1], id: 'other/gemini-mock' },
        { ...catalog[1], id: 'first/ambiguous' },
        { ...catalog[1], id: 'second/ambiguous' },
        { ...catalog[1], id: 'deepseek/unique' },
      ] };
    },
    '/google/v1beta/openai/models': req => {
      assert.ok(req.headers.authorization === `Bearer ${key}`);
      return { data: [{ id: 'models/gemini-mock' }] };
    },
    '/compatible/v1/models': req => {
      assert.equal(req.headers.authorization, undefined);
      return { data: [{ id: 'unlisted:free' }, { id: 'ambiguous' }, { id: 'unique' }] };
    },
  }, (req, { model, service_tier }) => {
    calls.push({ path: req.url, model });
    assert.equal(service_tier, undefined);
    if (model === 'unique') {
      assert.equal(req.headers.authorization, undefined);
      return { result: good };
    }
    assert.ok(req.headers.authorization === `Bearer ${key}`);
    return { result: good, usage: { prompt_tokens: 100, completion_tokens: 10 } };
  });
  const { key, run } = await sourceSetup(t, provider, {
    [google]: '/google', [compatible]: '/compatible', 'https://openrouter.ai': '/catalog',
  });
  await run('config', 'set', { add_source: { kind: 'google', key } });
  await run('config', 'set', { add_source: { kind: 'compatible', base: `${compatible}/v1` } });
  const { models } = await run('models');
  assert.deepEqual(models.find(m => m.api === 'google'), {
    id: 'google:gemini-mock', api: 'google', label: 'gemini-mock', is_free: false, modalities: ['text', 'image'], note: null, context_length: 10000,
  });
  assert.deepEqual(models.filter(m => m.api === 'compatible').map(({ id, is_free, note }) => [id, is_free, note]), [
    ['compatible:unlisted:free', false, '查不到價格'], ['compatible:ambiguous', false, '查不到價格'], ['compatible:unique', true, null],
  ]);
  const unknown = ['compatible:unlisted:free', 'compatible:ambiguous'];
  const plan = { work: 'classify', assets: 0, docs: 1, lanes: 2 };
  const paid = { ...item, allow_paid: true, budget_usd: 1 };
  await run('config', 'set', { model_order: unknown });
  assert.deepEqual(await run('estimate', plan), { free_models: [], paid: null });
  assert.equal((await run('classify', paid)).code, 'no_model');
  assert.deepEqual(calls, []);
  await run('config', 'set', { model_order: [...unknown, 'google:gemini-mock'] });
  assert.deepEqual((await run('estimate', plan)).paid, { label: 'gemini-mock', max_usd: 0.045072, max_usd_per_call: 0.022536 });
  assert.equal((await run('classify', item)).code, 'no_model');
  assert.equal((await run('classify', { ...paid, budget_usd: 0.003811 })).code, 'budget');
  assert.deepEqual(calls, []);
  assert.deepEqual(await run('classify', paid), { decision: 'category', ...good, model: 'gemini-mock', cost_usd: 0.00124 });
  await run('config', 'set', { model_order: ['compatible:unique'] });
  assert.deepEqual(await run('classify', item), { decision: 'category', ...good, model: 'unique', cost_usd: 0 });
  assert.deepEqual(calls, [
    { path: '/google/v1beta/openai/chat/completions', model: 'gemini-mock' },
    { path: '/compatible/v1/chat/completions', model: 'unique' },
  ]);
});

test('estimate accounts for modalities, lanes and just one multi-image draft call', async t => {
  const { run, calls } = await setup(t, () => assert.fail('estimate sent evidence'));
  const plan = { work: 'classify', assets: 2, docs: 1, lanes: 2 };
  assert.deepEqual(await run('estimate', plan, [], true), { free_models: ['text:free', 'vision:free'], paid: { label: 'paid', max_usd: 0.078608, max_usd_per_call: 0.013768 } });
  assert.equal((await run('estimate', { ...plan, work: 'draft', docs: 0, lanes: 1 })).paid.max_usd, 0.031384);
  assert.deepEqual((await run('estimate', { ...plan, item_chars: { assets: 500, docs: 2000 } })).paid, { label: 'paid', max_usd: 0.053136, max_usd_per_call: 0.009248 });
  assert.equal((await run('estimate', { ...plan, assets: 0, item_chars: { docs: 100000 } })).paid.max_usd, 0.023536);
  assert.equal((await run('estimate', { ...plan, work: 'draft', docs: 0, lanes: 1, item_chars: { assets: 300 } })).paid.max_usd, 0.02864);
  assert.equal(calls.length, 0);
});

test('the last paid fallback sets the ceiling only for kinds it can actually process', async t => {
  const extra = { ...catalog[1], id: 'expensive-text', pricing: { prompt: '0', completion: '0', request: '0.5' } };
  const { run } = await setup(t, () => assert.fail('estimate sent evidence'), ['paid', 'gpt-4o-mini', extra.id], [...catalog, extra]);
  const plan = { work: 'classify', assets: 2, docs: 1, lanes: 2 };
  const { paid } = await run('estimate', plan);
  assert.equal(paid.max_usd, 1.0777216);
  assert.equal(paid.max_usd_per_call, 0.5);
  assert.equal((await run('estimate', { work: 'draft', assets: 0, docs: 80, lanes: 1 })).paid.max_usd, 0.5);
  assert.equal((await run('estimate', { work: 'draft', assets: 2, docs: 0, lanes: 1 })).paid.max_usd, 0.031384);
});

test('models run in the user order, avoided model is skipped, paid ones need consent and sufficient remaining money', async t => {
  let failFree = false;
  const { calls, run } = await setup(t, ({ model }) => model === 'paid' ? { result: good, usage: { cost: 0.0002 } }
    : failFree ? { status: 503 } : { result: good });
  const paid = { ...item, allow_paid: true, budget_usd: 0.002406 };
  const expected = { decision: 'category', ...good, model: 'text:free', cost_usd: 0 };
  assert.deepEqual(await run('classify', paid, [], true), expected);
  assert.deepEqual(calls.splice(0).map(c => c.model), ['text:free']);
  assert.deepEqual(await run('classify', { ...paid, lane: 'second', avoid_models: ['text:free'] }), { ...expected, model: 'vision:free' });
  assert.deepEqual(calls.splice(0).map(c => c.model), ['vision:free']);
  failFree = true;
  assert.equal((await run('classify', item)).code, 'provider');
  assert.deepEqual(calls.splice(0).map(c => c.model), ['text:free', 'vision:free']);
  assert.equal((await run('classify', { ...paid, budget_usd: 0.002405 })).code, 'budget');
  assert.deepEqual(calls.splice(0).map(c => c.model), ['text:free', 'vision:free']);
  assert.deepEqual(await run('classify', paid), { ...expected, model: 'paid', cost_usd: 0.0002 });
  assert.deepEqual(calls.splice(0).map(c => c.model), ['text:free', 'vision:free', 'paid']);
  assert.equal((await run('classify', { ...item, lane: 'second', avoid_models: ['text:free', 'vision:free'] })).code, 'no_model');
  assert.equal(calls.length, 0);
});

test('a paid model placed first in the user order is used first when paying is allowed', async t => {
  const { calls, run } = await setup(t, ({ model }) => model === 'paid' ? { result: good, usage: { cost: 0.0002 } } : { result: good }, ['paid', 'text:free', 'vision:free']);
  assert.deepEqual(await run('classify', { ...item, allow_paid: true, budget_usd: 1 }), { decision: 'category', ...good, model: 'paid', cost_usd: 0.0002 });
  assert.deepEqual(calls.splice(0).map(c => c.model), ['paid']);
  assert.equal((await run('classify', item)).model, 'text:free');
  assert.deepEqual(calls.map(c => c.model), ['text:free']);
});

test('classification retries an invalid id on exactly one new candidate, never treating invalid as none', async t => {
  let valid = false;
  const { run, calls } = await setup(t, ({ model }) => ({ result: { ...good, category: valid && model === 'vision:free' ? null : 'invented' } }));
  const paid = { ...item, allow_paid: true, budget_usd: 1 };
  assert.equal((await run('classify', paid)).code, 'provider');
  assert.deepEqual(calls.splice(0).map(c => c.model), ['text:free', 'vision:free']);
  valid = true; assert.equal((await run('classify', paid)).decision, 'none');
  assert.deepEqual(calls.map(c => c.model), ['text:free', 'vision:free']);
});

test('a unique category label or path is accepted as its id; an ambiguous one is invalid', async t => {
  let answer = '紀錄';
  const { run, calls } = await setup(t, () => ({ result: { ...good, category: answer } }));
  assert.deepEqual(await run('classify', item), { decision: 'category', ...good, category: 'notes', model: 'text:free', cost_usd: 0 });
  const twins = { ...item, categories: [...item.categories, { id: 'notes-2', label: '紀錄', note: '另一份', path: '其他 / 紀錄' }] };
  calls.splice(0);
  assert.equal((await run('classify', twins)).code, 'provider');
  answer = '其他 / 紀錄';
  assert.equal((await run('classify', twins)).category, 'notes-2');
});

test('reasoning models get a low-effort hidden reasoning budget on top of the answer limit; others do not', async t => {
  const thinking = catalog.map(m => m.id === 'text:free' ? { ...m, supported_parameters: ['max_tokens', 'reasoning'] } : m);
  const { run, calls } = await setup(t, ({ model }) => ({ result: { ...good, category: model === 'text:free' ? 'invented' : 'notes' } }), ['text:free', 'vision:free'], thinking);
  assert.equal((await run('classify', item)).model, 'vision:free');
  assert.deepEqual(calls.map(c => [c.model, c.max_tokens, c.reasoning ?? null]), [['text:free', 384 + 2048, { effort: 'low', exclude: true }], ['vision:free', 384, null]]);
});

test('metered attempts count even on invalid output; unreported spend uses pricing, not an assumed zero', async t => {
  let missingUsage = false;
  const { run, calls } = await setup(t, ({ model }) => model === 'paid' ? { result: {}, usage: { cost: 0.005 } }
    : { model: 'gpt-4o-mini-2024-07-18', result: good, usage: missingUsage ? {} : { prompt_tokens: 200, completion_tokens: 50 } }, ['paid', 'gpt-4o-mini']);
  const paid = { ...item, allow_paid: true, budget_usd: 0.1 };
  const reply = await run('classify', paid);
  assert.equal(reply.model, 'gpt-4o-mini-2024-07-18'); assert.equal(reply.cost_usd, 0.00506);
  assert.deepEqual(calls.splice(0).map(c => c.model), ['paid', 'gpt-4o-mini']);
  const blocked = await run('classify', { ...paid, budget_usd: 0.0053 });
  assert.equal(blocked.code, 'budget'); assert.equal(blocked.cost_usd, 0.005);
  assert.deepEqual(calls.splice(0).map(c => c.model), ['paid']);
  missingUsage = true;
  assert.equal((await run('classify', paid)).cost_usd, 0.0053261);
});

test('streamed items reread the changing image, keep lanes blind and reject a second use of the resolved model', async t => {
  const { dir, start, calls } = await setup(t, () => ({ result: good, model: 'vision-release' }));
  const file = join(dir, 'thumb.jpg'), child = start('classify', ['--image', file]);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const asset = { ...item, item: { ...item.item, kind: 'assets', image: true, excerpt: null } };
  async function ask(input) { child.stdin.write(`${JSON.stringify(input)}\n`); return JSON.parse((await lines.next()).value); }
  try {
    const img = Buffer.from([255, 216, 255, 1]); writeFileSync(file, img);
    assert.equal((await ask(asset)).model, 'vision-release');
    img[3] = 2; writeFileSync(file, img);
    assert.equal((await ask({ ...asset, lane: 'second', avoid_models: ['vision-release'] })).code, 'no_model');
    assert.equal((await ask(asset)).decision, 'category');
    assert.deepEqual(calls.map(c => c.model), ['vision:free', 'vision:free']);
    assert.notEqual(calls[0].messages[1].content[1].image_url.url, calls[1].messages[1].content[1].image_url.url);
    assert.doesNotMatch(JSON.stringify(calls[1].messages), /avoid_models|lane|budget_usd|vision-release/);
  } finally { child.stdin.end(); await once(child, 'close'); }
});

test('draft repairs model trees, keeps every existing node and uses only supplied sample keys', async t => {
  let proposed = tree; const { run, dir, calls } = await setup(t, () => ({ result: proposed }), ['vision:free']);
  assert.deepEqual(await run('draft_taxonomy', draftInput, [], true), { ...tree, model: 'vision:free', cost_usd: 0 });
  const nodes = tree.nodes, leaf = { ...nodes[1], key: 'child', parent: 'guide' };
  for (const repaired of [nodes.slice(1), [...nodes, nodes[1]], [...nodes, { ...leaf, parent: 'child' }], [leaf, ...nodes],
    [...nodes, { ...leaf, parent: 'missing' }], [{ ...nodes[0], label: '別名' }, ...nodes.slice(1)],
    [...nodes.slice(1), { ...nodes[0], parent: 'guide' }], [...nodes, { ...leaf, examples: ['invented'] }],
    [...nodes, leaf, { ...leaf, key: 'deep', parent: 'child' }], [...nodes, { ...leaf, note: '' }, { key: 'a', parent: 'b', label: 'A' }, { key: 'b', parent: 'a', label: 'B' }]]) {
    proposed = { nodes: repaired };
    const result = await run('draft_taxonomy', draftInput), depths = new Map();
    assert.ok(Array.isArray(result.nodes), JSON.stringify(result));
    for (const n of result.nodes) {
      assert.ok(!depths.has(n.key) && (n.parent === null || depths.has(n.parent)), JSON.stringify(result));
      depths.set(n.key, n.parent === null ? 1 : depths.get(n.parent) + 1);
      assert.ok(depths.get(n.key) <= 2 && n.examples.every(s => s === 's') && typeof n.note === 'string', JSON.stringify(result));
    }
    assert.deepEqual(result.nodes.find(n => n.key === 'notes'), { ...nodes[0], examples: result.nodes.find(n => n.key === 'notes').examples });
  }
  for (const unusable of [[], [{ key: ' ', label: 'x' }], 'nodes']) {
    proposed = { ...tree, nodes: unusable }; assert.equal((await run('draft_taxonomy', draftInput)).code, 'provider');
  }
  proposed = tree; writeFileSync(join(dir, 's.jpg'), Buffer.from([255, 216, 255, 0]));
  const asset = { ...draftInput, kind: 'assets', samples: [{ ...sample, image: true }] };
  assert.equal((await run('draft_taxonomy', asset, ['--images', dir])).model, 'vision:free');
  assert.equal(calls.at(-1).messages[1].content.at(-1).type, 'image_url');
});

test('question ranking filters unknown and duplicate keys, never invoking a paid fallback', async t => {
  let fail = false;
  const { run, calls } = await setup(t, () => fail ? { status: 502 } : { result: { order: [
    { key: 'absent', reason: '無' }, { key: 'm', reason: '內容記錄會議決定。' }, { key: 'm', reason: '重複' },
  ] } });
  assert.deepEqual(await run('rerank', rank, [], true), { order: [{ key: 'm', reason: '內容記錄會議決定。' }], model: 'text:free' });
  fail = true; assert.equal((await run('rerank', { ...rank, allow_paid: true, budget_usd: 50 })).code, 'provider');
  assert.deepEqual(calls.map(c => c.model), ['text:free', 'text:free', 'vision:free']);
});

test('an unpriced model cannot spend, even with a free suffix or an approved budget', async t => {
  const { run, calls } = await setup(t, () => ({ result: good }), ['unlisted:free', 'gpt-unknown']);
  assert.deepEqual(await run('estimate', { work: 'classify', assets: 0, docs: 1, lanes: 2 }), { free_models: [], paid: null });
  assert.equal((await run('classify', { ...item, allow_paid: true, budget_usd: 50 })).code, 'no_model');
  assert.equal(calls.length, 0);
});

test('a direct OpenAI model missing from the built-in price list is priced from its catalog listing at its highest tier', async t => {
  const pricing = { ...catalog[0].pricing, input_cache_write: '0.0000015', overrides: [{ min_prompt_tokens: 5000, prompt: '0.000002', completion: '0.000004' }] };
  const listed = { ...catalog[0], id: 'openai/gpt-new', canonical_slug: 'openai/gpt-new-20261201', pricing };
  const { run, calls } = await setup(t, ({ model }) => model === 'gpt-new' ? { result: good, usage: { prompt_tokens: 100, completion_tokens: 10 } } : { status: 502 }, ['text:free', 'gpt-new'], [...catalog, listed]);
  assert.deepEqual(await run('estimate', { work: 'classify', assets: 0, docs: 1, lanes: 2 }), { free_models: ['text:free'], paid: { label: 'gpt-new', max_usd: 0.045072, max_usd_per_call: 0.022536 } });
  const reply = await run('classify', { ...item, allow_paid: true, budget_usd: 0.03 });
  assert.equal(reply.model, 'gpt-new'); assert.equal(reply.cost_usd, 0.00124);
  assert.deepEqual(calls.map(c => c.model), ['text:free', 'gpt-new']);
});

test('a failed paid request without usage reserves its request-size worst case, not the full context, before switching models', async t => {
  const { run, calls } = await setup(t, () => ({ status: 502 }), ['paid', 'gpt-4o-mini']);
  const { paid } = await run('estimate', { work: 'classify', docs: 1, assets: 0, lanes: 2, item_chars: { docs: 144 } });
  assert.equal(paid.max_usd_per_call, 0.00436);
  const reply = await run('classify', { ...item, allow_paid: true, budget_usd: 0.002406 });
  assert.equal(reply.code, 'budget');
  assert.equal(reply.cost_usd, 0.002406);
  assert.deepEqual(calls.map(c => c.model), ['paid']);
});

test('job locale controls directives and messages while no-category reasons stay empty', async t => {
  const { run, calls } = await setup(t, () => ({ result: { category: null, confidence: 0.9, reason: 'No suitable category' } }));
  const original = await run('classify', item);
  assert.equal(original.reason, '');
  const traditional = calls.at(-1).messages[0].content;
  const english = await run('classify', { ...item, locale: 'en' });
  assert.equal(english.reason, '');
  assert.ok(calls.at(-1).messages[0].content.startsWith(traditional));
  assert.match(calls.at(-1).messages[0].content, /notes, reasons, newly drafted category names, and replies in English/);
  const simplified = await run('classify', { ...item, locale: 'zh-CN' });
  assert.equal(simplified.reason, '');
  assert.ok(calls.at(-1).messages[0].content.startsWith(traditional));
  assert.match(calls.at(-1).messages[0].content, /简体中文及大陆用语/);
  const unavailable = await run('classify', { ...item, locale: 'en', avoid_models: ['text:free', 'vision:free'] });
  assert.equal(unavailable.message, 'No model matches the content type and requirements.');
});

test('streamed classification requests select locale independently', async t => {
  const { start, calls } = await setup(t, () => ({ result: good }));
  const child = start('classify'), exited = once(child, 'close');
  let diagnostics = '';
  child.stderr.on('data', chunk => { diagnostics += chunk; });
  child.stdin.end([item, { ...item, locale: 'en' }, { ...item, locale: 'zh-CN' }].map(input => JSON.stringify(input)).join('\n') + '\n');
  const replies = [];
  for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) replies.push(JSON.parse(line));
  assert.equal((await exited)[0], 0, diagnostics);
  assert.equal(replies.length, 3);
  const prompts = calls.map(call => call.messages[0].content);
  assert.ok(prompts[1].startsWith(prompts[0]));
  assert.ok(prompts[2].startsWith(prompts[0]));
  assert.match(prompts[1], /in English/);
  assert.match(prompts[2], /简体中文及大陆用语/);
});

test('drafting and ranking request job-language names and reasons', async t => {
  const { run, calls } = await setup(t, ({ messages }) => ({
    result: messages[0].content.includes('depth_request') ? tree : { order: [{ key: 'm', reason: 'Relevant' }] },
  }));
  await run('draft_taxonomy', { ...draftInput, locale: 'en' });
  assert.match(calls.at(-1).messages[0].content, /newly drafted category names, and replies in English/);
  await run('rerank', { ...rank, locale: 'zh-CN' });
  assert.match(calls.at(-1).messages[0].content, /新拟定的类别名称和回复必须使用简体中文及大陆用语/);
});
