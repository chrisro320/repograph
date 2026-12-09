import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chatProvider } from './mock.mjs';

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

async function setup(t, respond, order = catalog.map(m => m.id), available = catalog) {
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

test('estimate accounts for modalities, both lanes and just one multi-image draft call', async t => {
  const { run, calls } = await setup(t, () => assert.fail('estimate sent evidence'));
  const plan = { work: 'classify', assets: 2, docs: 1, lanes: 2 };
  assert.deepEqual(await run('estimate', plan, [], true), { free_models: ['text:free', 'vision:free'], distinct_free: false, paid: { label: 'paid', max_usd: 0.078608, max_usd_per_call: 0.013768 } });
  assert.equal((await run('estimate', { ...plan, assets: 0 })).distinct_free, true);
  assert.equal((await run('estimate', { ...plan, work: 'draft', docs: 0, lanes: 1 })).paid.max_usd, 0.031384);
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

test('free candidates go first, avoided model is skipped, paid fallback requires consent and sufficient remaining money', async t => {
  let failFree = false;
  const { calls, run } = await setup(t, ({ model }) => model === 'paid' ? { result: good, usage: { cost: 0.0002 } }
    : failFree ? { status: 503 } : { result: good });
  const paid = { ...item, allow_paid: true, budget_usd: 0.011768 };
  const expected = { decision: 'category', ...good, model: 'text:free', cost_usd: 0 };
  assert.deepEqual(await run('classify', paid, [], true), expected);
  assert.deepEqual(calls.splice(0).map(c => c.model), ['text:free']);
  assert.deepEqual(await run('classify', { ...paid, lane: 'second', avoid_models: ['text:free'] }), { ...expected, model: 'vision:free' });
  assert.deepEqual(calls.splice(0).map(c => c.model), ['vision:free']);
  failFree = true;
  assert.equal((await run('classify', item)).code, 'provider');
  assert.deepEqual(calls.splice(0).map(c => c.model), ['text:free', 'vision:free']);
  assert.equal((await run('classify', { ...paid, budget_usd: 0.011767 })).code, 'budget');
  assert.deepEqual(calls.splice(0).map(c => c.model), ['text:free', 'vision:free']);
  assert.deepEqual(await run('classify', paid), { ...expected, model: 'paid', cost_usd: 0.0002 });
  assert.deepEqual(calls.splice(0).map(c => c.model), ['text:free', 'vision:free', 'paid']);
  assert.equal((await run('classify', { ...item, lane: 'second', avoid_models: ['text:free', 'vision:free'] })).code, 'no_model');
  assert.equal(calls.length, 0);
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

test('metered attempts count even on invalid output; unreported spend uses pricing, not an assumed zero', async t => {
  let missingUsage = false;
  const { run, calls } = await setup(t, ({ model }) => model === 'paid' ? { result: {}, usage: { cost: 0.001 } }
    : { model: 'gpt-4o-mini-2024-07-18', result: good, usage: missingUsage ? {} : { prompt_tokens: 200, completion_tokens: 50 } }, ['paid', 'gpt-4o-mini']);
  const paid = { ...item, allow_paid: true, budget_usd: 0.1 };
  const reply = await run('classify', paid);
  assert.equal(reply.model, 'gpt-4o-mini-2024-07-18'); assert.equal(reply.cost_usd, 0.00106);
  assert.deepEqual(calls.splice(0).map(c => c.model), ['paid', 'gpt-4o-mini']);
  const blocked = await run('classify', { ...paid, budget_usd: 0.0195 });
  assert.equal(blocked.code, 'budget'); assert.equal(blocked.cost_usd, 0.001);
  assert.deepEqual(calls.splice(0).map(c => c.model), ['paid']);
  missingUsage = true;
  assert.equal((await run('classify', paid)).cost_usd, 0.0204304);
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

test('draft validates hierarchy, preserves every existing node and uses only supplied sample keys', async t => {
  let proposed = tree; const { run, dir, calls } = await setup(t, () => ({ result: proposed }), ['vision:free']);
  assert.deepEqual(await run('draft_taxonomy', draftInput, [], true), { ...tree, model: 'vision:free', cost_usd: 0 });
  const nodes = tree.nodes, leaf = { ...nodes[1], key: 'child', parent: 'guide' };
  for (const invalid of [nodes.slice(1), [...nodes, nodes[1]], [...nodes, { ...leaf, parent: 'child' }], [leaf, ...nodes],
    [...nodes, { ...leaf, parent: 'missing' }], [{ ...nodes[0], label: '別名' }, ...nodes.slice(1)],
    [...nodes.slice(1), { ...nodes[0], parent: 'guide' }], [...nodes, { ...leaf, examples: ['invented'] }],
    [...nodes, leaf, { ...leaf, key: 'deep', parent: 'child' }]]) {
    proposed = { ...tree, nodes: invalid }; assert.equal((await run('draft_taxonomy', draftInput)).code, 'provider');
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
  assert.deepEqual(await run('estimate', { work: 'classify', assets: 0, docs: 1, lanes: 2 }), { free_models: [], distinct_free: false, paid: null });
  assert.equal((await run('classify', { ...item, allow_paid: true, budget_usd: 50 })).code, 'no_model');
  assert.equal(calls.length, 0);
});

test('a direct OpenAI model missing from the built-in price list is priced from its catalog listing at its highest tier', async t => {
  const pricing = { ...catalog[0].pricing, input_cache_write: '0.0000015', overrides: [{ min_prompt_tokens: 5000, prompt: '0.000002', completion: '0.000004' }] };
  const listed = { ...catalog[0], id: 'openai/gpt-new', canonical_slug: 'openai/gpt-new-20261201', pricing };
  const { run, calls } = await setup(t, ({ model }) => model === 'gpt-new' ? { result: good, usage: { prompt_tokens: 100, completion_tokens: 10 } } : { status: 502 }, ['text:free', 'gpt-new'], [...catalog, listed]);
  assert.deepEqual(await run('estimate', { work: 'classify', assets: 0, docs: 1, lanes: 2 }), { free_models: ['text:free'], distinct_free: false, paid: { label: 'gpt-new', max_usd: 0.045072, max_usd_per_call: 0.022536 } });
  const reply = await run('classify', { ...item, allow_paid: true, budget_usd: 0.03 });
  assert.equal(reply.model, 'gpt-new'); assert.equal(reply.cost_usd, 0.00124);
  assert.deepEqual(calls.map(c => c.model), ['text:free', 'gpt-new']);
});

test('a failed paid request without usage reserves its worst case before switching models', async t => {
  const { run, calls } = await setup(t, () => ({ status: 502 }), ['paid', 'gpt-4o-mini']);
  const { paid } = await run('estimate', { work: 'classify', docs: 1, assets: 0, lanes: 2 });
  const reply = await run('classify', { ...item, allow_paid: true, budget_usd: paid.max_usd_per_call });
  assert.equal(reply.code, 'budget');
  assert.equal(reply.cost_usd, 0.011768);
  assert.deepEqual(calls.map(c => c.model), ['paid']);
});
