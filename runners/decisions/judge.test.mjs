import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { enableBundledJudge, judgeSettingsDir, linux, serverEnvironment } from './mock.mjs';
import { canonicalDir, sameCanonicalPath } from './server-paths.mjs';

const red = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const blue = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC', 'base64');
const runner = fileURLToPath(new URL('judge.mjs', import.meta.url));
const isolated = serverEnvironment;

test('Windows server paths match native drive and UNC paths without accepting other projects', () => {
  const server = String.raw`\\?\C:\Users\Runner Admin\Repo`;
  const long = String.raw`C:\Users\Runner Admin\Repo`;
  const short = String.raw`C:\Users\RUNNER~1\Repo`;
  const unc = String.raw`\\host\share\repo`;
  const realpath = input => {
    assert.ok([long, short, unc].includes(input), `Unexpected native path: ${input}`);
    return input === short ? long : input;
  };
  assert.equal(canonicalDir(server, 'win32', realpath), long);
  assert.equal(canonicalDir(short, 'win32', realpath), long);
  assert.equal(canonicalDir(String.raw`\\?\UNC\host\share\repo`, 'win32', realpath), unc);
  const sameFile = () => ({ dev: 1n, ino: 2n });
  assert.ok(sameCanonicalPath(long, long.toLowerCase(), 'win32', sameFile));
  assert.ok(!sameCanonicalPath(long, `${long}-other`, 'win32', sameFile));
  assert.ok(!sameCanonicalPath('/Project', '/project', 'darwin', path => ({ dev: 1n, ino: path === '/Project' ? 2n : 3n })));
});

test('blind second judgements keep the original proposal and make agreement reviewable outside the queue', async t => {
  const tmp = mkdtempSync(join(tmpdir(), 'repograph-second-'));
  const repo = join(tmp, 'repo');
  mkdirSync(repo);
  const config = join(repo, 'repograph.toml');
  writeFileSync(config, "[taxonomy]\nassets=[{id='art',label='美術'},{id='ref',label='參考'}]\n");
  const catalog = join(tmp, 'catalog.json'), results = join(tmp, 'results.jsonl'), settings = join(tmp, 'settings.json');
  const bin = process.env.REPOGRAPH_BIN ?? fileURLToPath(new URL('../../target/debug/repograph', import.meta.url));
  const env = { ...isolated(tmp), REPOGRAPH_BIN: bin };
  const sha256 = createHash('sha256').update(red).digest('hex');
  const paths = ['a.png', 'b.png'];
  for (const path of paths) writeFileSync(join(repo, path), red);
  const proposals = paths.map(path => ({ path, sha256, category: 'art', confidence: 0.74, reason: 'original-only' }));
  const submit = spawnSync(bin, ['classify', 'submit', '--catalog', catalog, '--by', 'first-only', repo],
    { input: JSON.stringify({ items: proposals }), encoding: 'utf8', env });
  assert.equal(submit.status, 0, submit.stderr);
  const original = JSON.parse(readFileSync(catalog));
  const items = paths.map(path => ({ path, name: path, ext: 'png', suggestion: original.assets[path].suggestion,
    mtime: new Date(Math.floor(statSync(join(repo, path)).mtimeMs)).toISOString() }));
  const requests = [];
  const server = createServer(async (req, res) => {
    const send = data => res.end(JSON.stringify(data));
    if (req.url.startsWith('/api/assets?')) return send({ items, total: items.length });
    if (req.url === '/api/taxonomy') return send({ assets: ['art', 'ref'].map(id => ({ id, label: id, children: [] })) });
    if (req.method === 'GET') { res.setHeader('Content-Type', 'image/png'); return res.end(red); }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks));
    requests.push(payload);
    const older = payload.state[1].includes('b.png');
    const answer = choice => ({ type: 'choice', choice, confidence: 0.91, probabilities: { [choice]: 1 } });
    send({ model: 'vision-test', answers: { category: answer(older ? 'art' : 'ref'), ...(!older && { basis: answer('reference') }) } });
  });
  t.after(() => { server.close(); rmSync(tmp, { recursive: true, force: true }); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(join(tmp, 'key'), 'sk-or-test');
  writeFileSync(settings, JSON.stringify({ providers: [{ api: 'openrouter', model: 'vision:free', key_file: 'key', base }] }));
  const start = Date.now();
  const run = await runNode([runner, 'run', '--settings', settings, '--server', base, '--out', results], env);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(requests.length, 2);
  for (const { state, questions } of requests) {
    assert.doesNotMatch(JSON.stringify(state), /original-only|first-only|suggestion/);
    assert.ok(questions.category && questions.basis);
  }
  const result = await runNode([runner, 'apply', '--repo', repo, '--catalog', catalog, '--config', config, '--results', results, '--yes'], env);
  assert.equal(result.status, 0, result.stderr);
  const { assets } = JSON.parse(readFileSync(catalog));
  const second = assets['a.png'].second_opinion;
  assert.deepEqual(assets['a.png'].suggestion, original.assets['a.png'].suggestion);
  assert.equal(second.category, 'ref');
  assert.equal(second.model, 'vision-test');
  assert.equal(second.reason, requests[0].questions.basis.criteria.reference);
  assert.ok(Date.parse(second.judged_at) >= start && Date.parse(second.judged_at) <= Date.now());
  assert.equal(assets['b.png'].second_opinion.reason, null);
  assert.deepEqual(assets['b.png'].second_opinion.accepted_first, original.assets['b.png'].suggestion);
  assert.equal(assets['b.png'].suggestion, null);
  assert.equal(assets['b.png'].category, 'art');
});

test('a gallery judgment is not attached to a replaced image; the next suggestion still lands', { timeout: 15_000 }, async t => {
  const bin = process.env.REPOGRAPH_BIN ?? fileURLToPath(new URL('../../target/debug/repograph', import.meta.url));
  accessSync(bin, constants.X_OK);
  const tmp = mkdtempSync(join(tmpdir(), 'repograph-rehome-'));
  const repo = join(tmp, 'repo');
  const catalog = join(tmp, 'catalog.json');
  const local = linux ? join(tmp, '.config/repograph') : judgeSettingsDir(tmp);
  mkdirSync(local, { recursive: true });
  const settings = join(local, 'decisions.json');
  if (linux) writeFileSync(join(local, 'tools.toml'), `[tools.decisions]\npath=${JSON.stringify(runner)}\n`);
  const seen = [];
  const model = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { state: [, evidence, image] } = JSON.parse(Buffer.concat(chunks));
      const { path } = JSON.parse(evidence);
      assert.match(image.image_url.url, /^data:image\/(webp|png|jpeg);base64,/);
      seen.push(path);
      if (path === 'changed.png') writeFileSync(join(repo, 'changed.png'), blue);
      const answer = choice => ({ type: 'choice', choice, confidence: 1, probabilities: { [choice]: 1 } });
      res.end(JSON.stringify({ model: 'test', answers: { category: answer('target'), reason: answer('subject') } }));
    } catch (error) {
      res.writeHead(400).end(error.message);
    }
  });
  let app;
  t.after(async () => {
    if (app && app.exitCode === null && app.signalCode === null) {
      const exited = once(app, 'exit');
      app.kill();
      await exited;
    }
    if (model.listening) await new Promise(resolve => model.close(resolve));
    rmSync(tmp, { recursive: true, force: true });
  });
  mkdirSync(repo);
  writeFileSync(join(repo, 'repograph.toml'), "[[taxonomy.assets]]\nid='art'\nlabel='Art'\n");
  for (const path of ['changed.png', 'steady.png']) writeFileSync(join(repo, path), red);
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  writeFileSync(join(local, 'key'), 'sk-or-local-test');
  writeFileSync(settings, JSON.stringify({ providers: [{ api: 'openrouter', model: 'test', key_file: 'key', base: `http://127.0.0.1:${model.address().port}` }] }));
  app = spawn(bin, ['serve', repo, '--catalog', catalog, '--no-open', '--port', '0'], {
    env: isolated(tmp), stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [url] = await once(createInterface({ input: app.stdout }), 'line', { signal: t.signal });
  if (!linux) await enableBundledJudge(url, t.signal);
  const start = await fetch(`${url}/api/judge/rehome`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target: 'art', sources: ['_none'] }) });
  assert.equal(start.status, 202, await start.text());
  let job;
  do {
    await delay(15, undefined, { signal: t.signal });
    job = await (await fetch(`${url}/api/judge`, { signal: t.signal })).json();
  } while (job.state === 'running');
  assert.equal(job.state, 'done', job.error);
  assert.deepEqual(seen, ['changed.png', 'steady.png']);
  assert.deepEqual([job.done, job.total, job.suggested], [2, 2, 1]);
  const { assets } = JSON.parse(readFileSync(catalog));
  assert.equal(assets['changed.png']?.suggestion ?? null, null);
  assert.equal(assets['steady.png'].suggestion.category, 'art');
  assert.equal(assets['steady.png'].suggestion.sha256, createHash('sha256').update(red).digest('hex'));
  assert.equal(assets['steady.png'].category ?? null, null);
  const undo = await fetch(`${url}/api/undo`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
  assert.equal(undo.status, 200);
  assert.equal(existsSync(catalog), false);
});

test('installed judges are sandboxed on Linux and unbundled judges are refused elsewhere', { timeout: 12_000 }, async t => {
  const bin = process.env.REPOGRAPH_BIN ?? fileURLToPath(new URL('../../target/debug/repograph', import.meta.url));
  const home = mkdtempSync(join(tmpdir(), 'repograph-package-'));
  const repo = join(home, 'project');
  const pkg = join(home, 'package');
  const catalog = join(home, 'catalog.json');
  mkdirSync(repo);
  mkdirSync(pkg);
  writeFileSync(join(repo, 'repograph.toml'), "[[taxonomy.assets]]\nid='art'\nlabel='圖像'\n");
  for (const name of ['a.png', 'b.png']) writeFileSync(join(repo, name), red);
  writeFileSync(join(pkg, 'plugin.toml'), `
id = "local-demo"
name = "縮圖分類"
description = "依縮圖推薦類別。"
author = "測試作者"
version = "1"
api_version = 1
extensions = [{ point = "judge", version = 1 }]
permissions = [{ kind = "read", target = "縮圖", purpose = "判別類別" }, { kind = "network", target = "localhost", purpose = "測試連線限制" }]
program = "tool.cjs"
timeout_ms = 4000
`);
  writeFileSync(join(pkg, 'tool.cjs'), `#!/usr/bin/env node
const fs = require('node:fs');
const http = require('node:http');
const { createInterface } = require('node:readline');
const send = value => console.log(JSON.stringify(value));
if (process.argv[2] === 'describe') {
  send({name:'分類',version:'1',capabilities:['list_models','rehome'],settings_schema:null});
} else if (process.argv[2] === 'models') {
  const proxy = new URL(process.env.HTTPS_PROXY);
  const request = http.request({hostname:proxy.hostname,port:proxy.port,method:'CONNECT',path:'localhost:443'});
  request.on('connect', (res, socket) => {
    socket.destroy();
    if (res.statusCode !== 403) process.exit(1);
    send({models:[],catalog_status:'local_only'});
  });
  request.end();
} else if (process.argv[2] === 'rehome') {
  (async () => {
    for await (const line of createInterface({input:process.stdin})) {
      const {item,note} = JSON.parse(line);
      if (!fs.statSync(process.argv[4]).size || fs.existsSync(${JSON.stringify(repo)})) process.exit(1);
      if (item.path === 'b.png' && note === '等待') await new Promise(r => setTimeout(r, 10000));
      send({decision:'suggest',confidence:0.9,reason:'符合目標'});
    }
  })();
} else process.exit(1);
`, { mode: 0o700 });
  const launch = () => spawn(bin, ['serve', repo, '--catalog', catalog, '--judge', 'local-demo', '--no-open', '--port', '0'], { env: isolated(home), stdio: ['ignore', 'pipe', 'inherit'] });
  const apps = [launch()];
  t.after(async () => {
    for (const app of apps) if (app.exitCode === null && app.signalCode === null) {
      const closed = once(app, 'exit');
      app.kill();
      await closed;
    }
    rmSync(home, { recursive: true, force: true });
  });
  const address = async app => (await once(createInterface({ input: app.stdout }), 'line', { signal: t.signal }))[0];
  const url = await address(apps[0]);
  if (!linux) {
    const response = await fetch(`${url}/api/plugins`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: pkg }), signal: t.signal,
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'sandbox_unavailable');
    return;
  }
  const api = async (path, method = 'GET', body, base = url) => {
    const response = await fetch(`${base}/api/${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: t.signal });
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result;
  };
  const jobUntil = async predicate => {
    for (;;) {
      const job = await api('judge');
      if (predicate(job) || job.state !== 'running') return job;
      await delay(10, undefined, { signal: t.signal });
    }
  };
  const { revision } = await api('plugins', 'POST', { path: pkg });
  const enabled = (on, base) => api('plugins/local-demo/enabled', 'PUT', { revision, enabled: on }, base);
  const start = note => api('judge/rehome', 'POST', { target: 'art', sources: ['_none'], note });
  await enabled(true);
  assert.equal((await api('tools/local-demo/models')).catalog_status, 'local_only');
  await start('');
  const first = await jobUntil(job => job.state === 'done');
  assert.equal(first.suggested, 2, first.error);
  const saved = JSON.parse(readFileSync(catalog)).assets['a.png'];
  assert.equal(saved.suggestion.by, 'local-demo');
  assert.equal(saved.category ?? null, null);
  await api('undo', 'POST');
  await start('等待');
  assert.equal((await jobUntil(job => job.done === 1)).state, 'running');
  const other = launch();
  apps.push(other);
  await enabled(false, await address(other));
  assert.match((await jobUntil(job => job.state === 'error')).error, /停用/);
  assert.equal(existsSync(catalog), false);
});

test('offline review does not restamp a legacy or stale judgment with the latest suggestion hash', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'repograph-apply-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const sha256 = createHash('sha256').update(red).digest('hex');
  const catalog = join(tmp, 'catalog.json');
  const results = join(tmp, 'results.jsonl');
  const assets = {};
  const rows = ['legacy.png', 'stale.png', 'current.png'].map(path => {
    const file = join(tmp, path);
    writeFileSync(file, red);
    const at = '2026-01-02T15:00:00Z';
    assets[path] = { suggestion: { category: 'old', sha256, at } };
    const mtime = new Date(Math.floor(statSync(file).mtimeMs)).toISOString();
    const row = { path, mtime, suggestion_at: at, provider: 'openrouter', model: 'test', suggested: 'old', choice: 'art', confidence: 1, status: 'ok' };
    if (path !== 'legacy.png') row.sha256 = path === 'stale.png' ? createHash('sha256').update(blue).digest('hex') : sha256;
    return JSON.stringify(row);
  });
  writeFileSync(catalog, JSON.stringify({ version: 3, assets }));
  writeFileSync(results, rows.join('\n'));
  const run = spawnSync(process.execPath, [runner, 'apply', '--repo', tmp, '--config', join(tmp, 'repograph.toml'), '--catalog', catalog, '--results', results], { encoding: 'utf8', env: { ...process.env, REPOGRAPH_LANG: 'zh-TW' } });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /legacy\.png.*缺少工單的 sha256/);
  assert.match(run.stderr, /stale\.png.*內容已變更/);
  assert.match(run.stdout, /保留兩方意見 1 筆、維持原樣 2 筆/, run.stderr);
});

function runNode(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env: { ...env, REPOGRAPH_LANG: 'zh-TW' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
}

test('run-candidates inspects all 5 images of a small subject folder, splits subject vs category, and apply-candidates is idempotent', { timeout: 20_000 }, async t => {
  const bin = process.env.REPOGRAPH_BIN ?? fileURLToPath(new URL('../../target/debug/repograph', import.meta.url));
  accessSync(bin, constants.X_OK);
  const tmp = mkdtempSync(join(tmpdir(), 'repograph-candidates-'));
  const repo = join(tmp, 'repo');
  const catalog = join(tmp, 'catalog.json');
  const settings = join(tmp, 'settings.json');
  const results = join(tmp, 'candidates.jsonl');
  const seenBatches = [];
  const model = createServer(async (req, res) => {
    if (req.url === '/api/v1/models') return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const images = payload.state.filter(part => part?.type === 'image_url');
    const evidenceText = payload.state[1];
    seenBatches.push({ model: payload.model, imageCount: images.length, evidenceText });
    const isOwl = evidenceText.includes('White_OWL');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      model: 'perplexity/pplx-decider-v1.3-mock:free',
      answers: {
        same_subject: isOwl
          ? { type: 'choice', choice: 'yes', confidence: 0.94, probabilities: { yes: 0.94, no: 0.04, unclear: 0.02 } }
          : { type: 'choice', choice: 'unclear', confidence: 0.7, probabilities: { yes: 0.2, no: 0.1, unclear: 0.7 } },
        category: { type: 'choice', choice: 'unclear', confidence: 0.55, probabilities: { art: 0.45, unclear: 0.55 } },
      },
    }));
  });
  let app;
  t.after(async () => {
    model.close();
    if (app && app.exitCode === null) {
      app.kill();
      await once(app, 'exit');
    }
    rmSync(tmp, { recursive: true, force: true });
  });
  mkdirSync(join(repo, 'UserSpace/pic/char/White_OWL'), { recursive: true });
  mkdirSync(join(repo, 'UserSpace/pic/char/Red_Golem'), { recursive: true });
  writeFileSync(join(repo, 'repograph.toml'), "use=['visual-assets']\n[[taxonomy.assets]]\nid='art'\nlabel='Art'\n");
  const owlPaths = [
    'UserSpace/pic/char/White_OWL/Layer 0.png',
    'UserSpace/pic/char/White_OWL/Layer 0 2.png',
    'UserSpace/pic/char/White_OWL/Layer 0 3.png',
    'UserSpace/pic/char/White_OWL/Pasted Image.png',
    'UserSpace/pic/char/White_OWL/tool-2026-11-28-4069-turnaround.png',
  ];
  for (const path of owlPaths) writeFileSync(join(repo, path), red);
  for (const path of ['UserSpace/pic/char/Red_Golem/Layer 0.png', 'UserSpace/pic/char/Red_Golem/Pasted Image.png']) {
    writeFileSync(join(repo, path), blue);
  }
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  writeFileSync(join(tmp, 'free.env'), 'sk-or-local-free');
  writeFileSync(join(tmp, 'paid.env'), 'sk-local-paid');
  writeFileSync(settings, JSON.stringify({
    providers: [
      { api: 'openrouter', model: 'perplexity/pplx-decider-v1.3:free', key_file: 'free.env', base: `http://127.0.0.1:${model.address().port}` },
      { api: 'openai', model: 'gpt-6-luna', key_file: 'paid.env', base: `http://127.0.0.1:${model.address().port}` },
    ],
  }));
  app = spawn(bin, ['serve', repo, '--catalog', catalog, '--read-only', '--no-open', '--port', '0'], {
    env: isolated(tmp), stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [url] = await once(createInterface({ input: app.stdout }), 'line', { signal: t.signal });

  const childEnv = { ...process.env, REPOGRAPH_BIN: bin };
  const run1 = await runNode([
    runner, 'run-candidates', '--server', url, '--repo', repo, '--catalog', catalog,
    '--settings', settings, '--out', results,
  ], childEnv);
  assert.equal(run1.status, 0, run1.stderr);
  const owlCall = seenBatches.find(batch => batch.evidenceText.includes('White_OWL'));
  assert.ok(owlCall, 'expected White_OWL to be judged');
  assert.equal(owlCall.imageCount, 5, 'model must see all 5 images of White_OWL');
  const rows = readFileSync(results, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const owlRow = rows.find(row => row.key === 'white owl');
  assert.equal(owlRow.inspected_count, 5);
  assert.equal(owlRow.inspected_all, true);
  assert.equal(owlRow.inspected_paths.length, 5);

  const apply1 = await runNode([
    runner, 'apply-candidates', '--results', results, '--repo', repo, '--catalog', catalog, '--yes',
  ], childEnv);
  assert.equal(apply1.status, 0, apply1.stderr);
  const catAfter1 = JSON.parse(readFileSync(catalog, 'utf8'));
  const setsAfter1 = Object.values(catAfter1.sets);
  assert.equal(setsAfter1.length, 1, 'only White_OWL should be proposed; uncertain Red_Golem stays loose');
  assert.equal(setsAfter1[0].title, 'White_OWL');
  assert.equal(setsAfter1[0].state, 'proposed');
  assert.equal(setsAfter1[0].category, null, 'uncertain category must still allow proposed set with null category');
  assert.equal(setsAfter1[0].members.length, 5);
  assert.match(setsAfter1[0].reason, /全部 5 張縮圖/);

  const apply2 = await runNode([
    runner, 'apply-candidates', '--results', results, '--repo', repo, '--catalog', catalog, '--yes',
  ], childEnv);
  assert.equal(apply2.status, 0, apply2.stderr);
  assert.match(apply2.stdout, /實際結果：提案成組 0 組/);
  assert.equal(Object.keys(JSON.parse(readFileSync(catalog, 'utf8')).sets).length, 1);

  const seenBefore = seenBatches.length;
  const run2 = await runNode([
    runner, 'run-candidates', '--server', url, '--repo', repo, '--catalog', catalog,
    '--settings', settings, '--out', results,
  ], childEnv);
  assert.equal(run2.status, 0, run2.stderr);
  assert.equal(seenBatches.length, seenBefore, 'already-proposed White_OWL and already-judged Red_Golem must not rerun');
});

test('run-candidates free-only mode reports retryable failure without falling back to paid providers', { timeout: 15_000 }, async t => {
  const bin = process.env.REPOGRAPH_BIN ?? fileURLToPath(new URL('../../target/debug/repograph', import.meta.url));
  accessSync(bin, constants.X_OK);
  const tmp = mkdtempSync(join(tmpdir(), 'repograph-free-only-'));
  const repo = join(tmp, 'repo');
  const catalog = join(tmp, 'catalog.json');
  const settings = join(tmp, 'settings.json');
  const results = join(tmp, 'candidates.jsonl');
  let paidCalls = 0;
  const model = createServer(async (req, res) => {
    for await (const _ of req) {}
    if (req.url.includes('/v1/decisions')) {
      paidCalls++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ model: 'gpt-6-luna', answers: [] }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'free model unavailable' }));
  });
  let app;
  t.after(async () => {
    model.close();
    if (app && app.exitCode === null) {
      app.kill();
      await once(app, 'exit');
    }
    rmSync(tmp, { recursive: true, force: true });
  });
  mkdirSync(join(repo, 'UserSpace/pic/char/White_OWL'), { recursive: true });
  writeFileSync(join(repo, 'repograph.toml'), "use=['visual-assets']\n[[taxonomy.assets]]\nid='art'\nlabel='Art'\n");
  writeFileSync(join(repo, 'UserSpace/pic/char/White_OWL/Layer 0.png'), red);
  writeFileSync(join(repo, 'UserSpace/pic/char/White_OWL/Pasted Image.png'), red);
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  writeFileSync(join(tmp, 'free.env'), 'sk-or-local-free');
  writeFileSync(join(tmp, 'paid.env'), 'sk-local-paid');
  writeFileSync(settings, JSON.stringify({
    providers: [
      { api: 'openrouter', model: 'perplexity/pplx-decider-v1.3:free', key_file: 'free.env', base: `http://127.0.0.1:${model.address().port}` },
      { api: 'openai', model: 'gpt-6-luna', key_file: 'paid.env', base: `http://127.0.0.1:${model.address().port}` },
    ],
  }));
  app = spawn(bin, ['serve', repo, '--catalog', catalog, '--read-only', '--no-open', '--port', '0'], {
    env: isolated(tmp), stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [url] = await once(createInterface({ input: app.stdout }), 'line', { signal: t.signal });

  const run = await runNode([
    runner, 'run-candidates', '--server', url, '--repo', repo, '--catalog', catalog,
    '--settings', settings, '--out', results,
  ], { ...process.env, REPOGRAPH_BIN: bin });
  assert.equal(run.status, 2, `expected retryable exit code 2, got ${run.status}: ${run.stderr}`);
  assert.equal(paidCalls, 0, 'free-only mode must NEVER fall back to paid openai provider');
  assert.match(run.stderr, /待重試/);
  const [row] = readFileSync(results, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(row.status, 'error');
  assert.equal(row.retryable, true);
});

const bmp1x1 = Buffer.from(
  '424d3a0000000000000036000000280000000100000001000000010018000000000004000000130b0000130b000000000000000000000000ff00',
  'hex',
);

test('run-candidates verifies server repo_root and config, works without asset taxonomy, judges BMP files, creates missing catalog parent, and rejects same-size content swaps', { timeout: 20_000 }, async t => {
  const bin = process.env.REPOGRAPH_BIN ?? fileURLToPath(new URL('../../target/debug/repograph', import.meta.url));
  accessSync(bin, constants.X_OK);
  const tmp = mkdtempSync(join(tmpdir(), 'repograph-candidates-p1-'));
  const repo = join(tmp, 'repo');
  const otherRepo = join(tmp, 'other-repo');
  const catalog = join(tmp, 'nested', 'dir', 'catalog.json');
  const otherConfig = join(tmp, 'other.toml');
  const settings = join(tmp, 'settings.json');
  const results = join(tmp, 'candidates.jsonl');
  const seenQuestions = [];
  let modelCalls = 0;
  const model = createServer(async (req, res) => {
    if (req.url === '/api/v1/models') return res.writeHead(404).end();
    modelCalls++;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seenQuestions.push({
      keys: Object.keys(body.questions ?? {}),
      imageCount: (body.state ?? []).filter(part => part?.type === 'image_url').length,
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      model: 'perplexity/pplx-decider-v1.3-mock:free',
      answers: {
        same_subject: { type: 'choice', choice: 'yes', confidence: 0.93, probabilities: { yes: 0.93, no: 0.04, unclear: 0.03 } },
      },
    }));
  });
  let app;
  t.after(async () => {
    model.close();
    if (app && app.exitCode === null) {
      app.kill();
      await once(app, 'exit');
    }
    rmSync(tmp, { recursive: true, force: true });
  });
  mkdirSync(join(repo, 'UserSpace/pic/char/Iron_Owl'), { recursive: true });
  writeFileSync(join(repo, 'repograph.toml'), "use=['visual-assets']\n");
  mkdirSync(join(otherRepo, 'UserSpace/pic/char/Iron_Owl'), { recursive: true });
  writeFileSync(otherConfig, "[[taxonomy.assets]]\nid='art'\nlabel='Art'\n");
  const bmpA = join(repo, 'UserSpace/pic/char/Iron_Owl/Layer 0.bmp');
  const bmpB = join(repo, 'UserSpace/pic/char/Iron_Owl/Pasted Image.bmp');
  writeFileSync(bmpA, bmp1x1);
  writeFileSync(bmpB, bmp1x1);
  writeFileSync(join(otherRepo, 'UserSpace/pic/char/Iron_Owl/Layer 0.bmp'), bmp1x1);
  writeFileSync(join(otherRepo, 'UserSpace/pic/char/Iron_Owl/Pasted Image.bmp'), bmp1x1);

  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  writeFileSync(join(tmp, 'free.env'), 'sk-or-local-free');
  writeFileSync(settings, JSON.stringify({
    providers: [
      { api: 'openrouter', model: 'perplexity/pplx-decider-v1.3:free', key_file: 'free.env', base: `http://127.0.0.1:${model.address().port}` },
    ],
  }));
  app = spawn(bin, ['serve', repo, '--catalog', catalog, '--read-only', '--no-open', '--port', '0'], {
    env: isolated(tmp), stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [url] = await once(createInterface({ input: app.stdout }), 'line', { signal: t.signal });
  const childEnv = { ...process.env, REPOGRAPH_BIN: bin };

  const mismatch = await runNode([
    runner, 'run-candidates', '--server', url, '--repo', otherRepo, '--catalog', join(tmp, 'other-cat.json'),
    '--settings', settings, '--out', join(tmp, 'mismatch.jsonl'),
  ], childEnv);
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /不一致/);
  assert.equal(modelCalls, 0);

  const cfgMismatch = await runNode([
    runner, 'run-candidates', '--server', url, '--repo', repo, '--config', otherConfig,
    '--catalog', catalog, '--settings', settings, '--out', join(tmp, 'cfg-mismatch.jsonl'),
  ], childEnv);
  assert.notEqual(cfgMismatch.status, 0);
  assert.match(cfgMismatch.stderr, /不一致/);
  assert.equal(modelCalls, 0);

  const run = await runNode([
    runner, 'run-candidates', '--server', url, '--repo', repo, '--catalog', catalog,
    '--settings', settings, '--out', results,
  ], childEnv);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(seenQuestions.length, 1);
  assert.deepEqual(seenQuestions[0].keys, ['same_subject']);
  assert.equal(seenQuestions[0].imageCount, 2, 'BMP thumbnails must be sent to the model');
  const [row] = readFileSync(results, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(row.choice, null);
  assert.equal(row.same_subject.choice, 'yes');
  assert.equal(row.inspected_all, true);
  assert.equal(Object.keys(row.hashes).length, 2);

  const { statSync, utimesSync } = await import('node:fs');
  const origStat = statSync(bmpB);
  const alteredBmp = Buffer.from(bmp1x1);
  alteredBmp[alteredBmp.length - 2] = 0x00;
  writeFileSync(bmpB, alteredBmp);
  utimesSync(bmpB, origStat.atime, origStat.mtime);
  const skippedSwap = await runNode([
    runner, 'apply-candidates', '--results', results, '--repo', repo, '--catalog', catalog, '--yes',
  ], childEnv);
  assert.equal(skippedSwap.status, 0, skippedSwap.stderr);
  assert.match(skippedSwap.stdout, /實際結果：提案成組 0 組/);

  writeFileSync(bmpB, bmp1x1);
  utimesSync(bmpB, origStat.atime, origStat.mtime);
  const applied = await runNode([
    runner, 'apply-candidates', '--results', results, '--repo', repo, '--catalog', catalog, '--yes',
  ], childEnv);
  assert.equal(applied.status, 0, applied.stderr);
  const sets = Object.values(JSON.parse(readFileSync(catalog, 'utf8')).sets);
  assert.equal(sets.length, 1);
  assert.equal(sets[0].category, null);
  assert.match(sets[0].reason, /尚未設定素材類別樹/);
});
