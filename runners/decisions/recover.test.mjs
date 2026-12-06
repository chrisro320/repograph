import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('old completed judgements can be recovered to a new copy without fabricating a reason or date', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'repograph-restore-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const work = join(tmp, 'copy'), repo = join(tmp, 'images');
  mkdirSync(work); mkdirSync(repo);
  const sha256 = createHash('sha256').update('original').digest('hex');
  const first = { at: '2026-12-01T00:00:00Z', sha256, by: '圖錄校對', category: 'art', reason: '第一方的理由', confidence: 0.77, tags: [], needs_vision: false, maturity: null };
  const merged = { ...first, at: '2026-12-02T00:00:01Z', by: 'openrouter:visual', confidence: 0.5,
    reason: '兩個模型意見不同，保留原建議；決策模型認為是 ref（信心 0.91）。原理由：第一方的理由' };
  const catalog = () => ({ version: 3, assets: {}, docs: {}, planned: [], sets: {} });
  const before = catalog(), now = catalog();
  const log = [];
  for (const path of ['different.png', 'agreed.png', 'changed.png', 'newer.png', 'failed.png', 'revised.png']) {
    writeFileSync(join(repo, path), path === 'changed.png' ? 'replaced' : 'original');
    const accepted = path === 'agreed.png';
    const m = { status: 'unreviewed', status_sha256: null, category: null, category_source: null, fields: {}, review_note: '', updated_at: first.at, tags: [], cleanup: null, provenance: null, sha256, suggestion: first };
    before.assets[path] = m;
    now.assets[path] = { ...m, updated_at: merged.at, ...(accepted ? { suggestion: null, category: 'art', category_source: 'agent' } : { suggestion: path === 'newer.png' ? { ...merged, reason: '另一份新建議' } : merged }) };
    log.push({ path, sha256, suggestion_at: path === 'revised.png' ? merged.at : first.at, suggested: 'art', action: accepted ? 'accept' : 'submit', outcome: path === 'failed.png' ? 'not_applied' : accepted ? 'accepted' : 'submitted', reason: '不是模型理由', status: 'ok', choice: accepted ? 'art' : 'ref', provider: 'openrouter', model: 'visual', confidence: 0.91 });
  }
  const files = { 'catalog.json': JSON.stringify(now), 'catalog.json.before-judge-2026-12-02.json': JSON.stringify(before), 'judge-applied-2026-12-02.jsonl': log.map(r => JSON.stringify(r)).join('\n') };
  for (const [name, value] of Object.entries(files)) { writeFileSync(join(tmp, name), value); copyFileSync(join(tmp, name), join(work, name)); }
  const input = join(work, 'catalog.json'), out = join(work, 'restored.json');
  const recover = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./recover.mjs', import.meta.url)), '--catalog', input, '--repo', repo, ...args], { encoding: 'utf8' });
  const dry = recover('--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /可還原 2 筆，略過 4 筆/);
  t.diagnostic(dry.stdout.trim());
  assert.equal(readFileSync(input, 'utf8'), files['catalog.json']);
  assert.equal(recover('--out', out).status, 0);
  const { assets } = JSON.parse(readFileSync(out));
  assert.deepEqual(assets['different.png'].suggestion, first);
  assert.deepEqual(assets['different.png'].second_opinion, { suggestion_at: first.at, sha256, category: 'ref', provider: 'openrouter', model: 'visual', confidence: 0.91, reason: null, judged_at: null });
  assert.deepEqual(assets['agreed.png'].second_opinion.accepted_first, first);
  assert.equal(assets['agreed.png'].suggestion, null);
  for (const path of ['changed.png', 'newer.png', 'failed.png', 'revised.png']) assert.deepEqual(assets[path], now.assets[path]);
  assert.notEqual(recover('--out', input).status, 0);
  assert.equal(readFileSync(input, 'utf8'), files['catalog.json']);
});
