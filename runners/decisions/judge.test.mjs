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
