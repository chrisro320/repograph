import assert from 'node:assert/strict';
import test from 'node:test';
import { demoSource } from './demoFixture';
import { annotated, openCleanup, previousBatch } from './mockCleanupFixture';

test('a missing held sidecar leaves the primary in trash and leaves both original destinations untouched', async t => {
  const { api } = await openCleanup(t, 'mockRace=missing-in-trash&mockReadOnly=0');
  const initial = (await api.trash()).batches[0];
  const expectedSize = initial.items.reduce((sum, item) => sum + item.size, 0);
  assert.equal(initial.bytes, expectedSize - demoSource(`${annotated}.import`).length);
  const result = await api.restoreTrash({ batch_id: previousBatch, paths: [annotated, 'absent.png'] });
  assert.deepEqual(result, { restored: [], skipped: [{ path: annotated, reason: 'missing_in_trash' }, { path: 'absent.png', reason: 'missing_in_trash' }] });
  assert.deepEqual((await api.trash()).batches[0], initial);
  await assert.rejects(api.asset(annotated), { status: 404 });
  await assert.rejects(api.text(`${annotated}.import`), { status: 404 });
});
