import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// Two different 1×1 RGB PNGs. Only the model is simulated; orders, thumbnails and writes use the server.
const red = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const blue = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC', 'base64');
const runner = fileURLToPath(new URL('judge.mjs', import.meta.url));

test('a gallery judgment is not attached to a replaced image; the next suggestion still lands', { timeout: 15_000 }, async t => {
  const bin = process.env.REPOGRAPH_BIN ?? fileURLToPath(new URL('../../target/debug/repograph', import.meta.url));
  accessSync(bin, constants.X_OK);
  const tmp = mkdtempSync(join(tmpdir(), 'repograph-rehome-'));
  const repo = join(tmp, 'repo');
  const catalog = join(tmp, 'catalog.json');
  const settings = join(tmp, 'settings.json');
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
  writeFileSync(join(tmp, 'key'), 'sk-or-local-test');
  writeFileSync(settings, JSON.stringify({ providers: [{ api: 'openrouter', model: 'test', key_file: 'key', base: `http://127.0.0.1:${model.address().port}` }] }));
  app = spawn(bin, ['serve', repo, '--catalog', catalog, '--no-open', '--port', '0', '--judge', `${process.execPath} ${runner} rehome --settings ${settings}`], {
    env: { ...process.env, XDG_CACHE_HOME: join(tmp, 'cache') }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [url] = await once(createInterface({ input: app.stdout }), 'line', { signal: t.signal });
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
    assets[path] = { suggestion: { category: 'old', sha256 } };
    const mtime = new Date(Math.floor(statSync(file).mtimeMs)).toISOString();
    const row = { path, mtime, suggested: 'old', choice: 'art', confidence: 1, status: 'ok' };
    if (path !== 'legacy.png') row.sha256 = path === 'stale.png' ? createHash('sha256').update(blue).digest('hex') : sha256;
    return JSON.stringify(row);
  });
  writeFileSync(catalog, JSON.stringify({ version: 3, assets }));
  writeFileSync(results, rows.join('\n'));
  const run = spawnSync(process.execPath, [runner, 'apply', '--repo', tmp, '--config', join(tmp, 'repograph.toml'), '--catalog', catalog, '--results', results], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /legacy\.png.*缺少工單的 sha256/);
  assert.match(run.stderr, /stale\.png.*內容已變更/);
  assert.match(run.stdout, /重送人工審閱 1 筆、維持原樣 2 筆/, run.stderr);
});

function runNode(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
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
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const images = payload.state.filter(part => part?.type === 'image_url');
    const evidenceText = payload.state[1];
    seenBatches.push({ model: payload.model, imageCount: images.length, evidenceText });
    // White_OWL: confident same_subject='yes', uncertain category='unclear' -> must STILL propose with category: null.
    // Red_Golem: same_subject='unclear' -> must stay loose files (not proposed).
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
  writeFileSync(join(repo, 'repograph.toml'), "[[taxonomy.assets]]\nid='art'\nlabel='Art'\n");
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
  app = spawn(bin, ['serve', repo, '--catalog', catalog, '--no-open', '--port', '0'], {
    env: { ...process.env, XDG_CACHE_HOME: join(tmp, 'cache') }, stdio: ['ignore', 'pipe', 'inherit'],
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

  // Idempotency check 1: re-running apply-candidates writes 0 duplicate sets.
  const apply2 = await runNode([
    runner, 'apply-candidates', '--results', results, '--repo', repo, '--catalog', catalog, '--yes',
  ], childEnv);
  assert.equal(apply2.status, 0, apply2.stderr);
  assert.match(apply2.stdout, /實際結果：提案成組 0 組/);
  assert.equal(Object.keys(JSON.parse(readFileSync(catalog, 'utf8')).sets).length, 1);

  // Idempotency check 2: re-running run-candidates does not re-propose White_OWL.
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
  writeFileSync(join(repo, 'repograph.toml'), "[[taxonomy.assets]]\nid='art'\nlabel='Art'\n");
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
  app = spawn(bin, ['serve', repo, '--catalog', catalog, '--no-open', '--port', '0'], {
    env: { ...process.env, XDG_CACHE_HOME: join(tmp, 'cache') }, stdio: ['ignore', 'pipe', 'inherit'],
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

// Minimal valid 1x1 24-bit BMP image.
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
  // Repo with NO [[taxonomy.assets]] and two BMP images in a subject folder.
  mkdirSync(join(repo, 'UserSpace/pic/char/Iron_Owl'), { recursive: true });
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
  app = spawn(bin, ['serve', repo, '--catalog', catalog, '--no-open', '--port', '0'], {
    env: { ...process.env, XDG_CACHE_HOME: join(tmp, 'cache') }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [url] = await once(createInterface({ input: app.stdout }), 'line', { signal: t.signal });
  const childEnv = { ...process.env, REPOGRAPH_BIN: bin };

  // Mismatched --repo vs --server must fail fast before any model call.
  const mismatch = await runNode([
    runner, 'run-candidates', '--server', url, '--repo', otherRepo, '--catalog', join(tmp, 'other-cat.json'),
    '--settings', settings, '--out', join(tmp, 'mismatch.jsonl'),
  ], childEnv);
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /不一致/);
  assert.equal(modelCalls, 0);

  // Mismatched --config vs --server must fail fast before any model call.
  const cfgMismatch = await runNode([
    runner, 'run-candidates', '--server', url, '--repo', repo, '--config', otherConfig,
    '--catalog', catalog, '--settings', settings, '--out', join(tmp, 'cfg-mismatch.jsonl'),
  ], childEnv);
  assert.notEqual(cfgMismatch.status, 0);
  assert.match(cfgMismatch.stderr, /不一致/);
  assert.equal(modelCalls, 0);

  // Empty asset taxonomy + BMP files must judge same_subject independently using both BMP thumbnails.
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

  // Same-size replacement with preserved mtime must be detected and skipped instead of attaching stale judgment.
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

  // Restore exact reviewed bytes and verify first-time apply succeeds even when catalog parent dir did not exist initially.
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
