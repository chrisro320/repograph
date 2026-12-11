import assert from 'node:assert/strict';
import test from 'node:test';
import { api } from '../src/api/mock';

test('default transport retains the curated wall and does not leak paging-only files', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  t.mock.timers.tick(3000);
  const page = await api.assets();
  assert.equal(page.total, 55);
  assert.equal(page.items.filter(row => row.kind === 'image').length, 52);
  assert.equal(page.items.filter(row => row.kind === 'model').length, 1);
  assert.equal(page.items.filter(row => row.kind === 'video').length, 1);
  assert.equal(page.items.filter(row => row.kind === 'audio').length, 1);
  assert.equal((await api.hygiene()).state, 'ready');
  const summary = await api.gitSummary();
  assert.equal(summary.changed, 0);
  assert.equal(summary.untracked, 0);
  assert.deepEqual(await api.gitStatus(), { changes: [] });
  const extra = 'viewer/public/swatches/swatches-001.webp';
  await assert.rejects(api.asset(extra), { status: 404, code: 'not_found' });
  assert.ok(!(await api.tree('viewer/public/swatches')).children.some(node => node.path === extra));
});
