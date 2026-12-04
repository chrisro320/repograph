import assert from 'node:assert/strict';
import test from 'node:test';
import { annotated, annotatedHash, beacon, openCleanup, previousBatch, study } from './mockCleanupFixture';

test('occupied image and occupied sidecar are never overwritten or partially restored, including after purge', async t => {
  const { api } = await openCleanup(t, 'mockRace=occupied&mockReadOnly=0');
  const original = (await api.trash()).batches[0];
  assert.equal(original.id, previousBatch);
  assert.equal(original.items.find(item => item.path === annotated)?.sha256, annotatedHash);
  const occupied = await api.asset(beacon);
  assert.equal(api.fileUrl(beacon), api.fileUrl(study));
  const sidecar = await api.text(`${annotated}.import`);
  assert.match(sidecar.content, /source_file="[^"\n]+\/map_blp\.png"/);
  const result = await api.restoreTrash({ batch_id: original.id });
  assert.deepEqual(result.skipped, [{ path: annotated, reason: 'occupied' }, { path: beacon, reason: 'occupied' }]);
  assert.deepEqual(result.restored, ['art-lab/buildings-v1/previews/barracks-d2.jpg']);
  t.mock.timers.tick(2000); // Duplicate evidence belongs to the replacement scan's hygiene job.
  assert.deepEqual(await api.asset(beacon), occupied);
  await assert.rejects(api.asset(annotated), { status: 404 });
  assert.deepEqual(await api.text(`${annotated}.import`), sidecar);
  const partial = (await api.trash()).batches[0];
  assert.equal(partial.bytes, partial.items.filter(item => !partial.restored.includes(item.path)).reduce((sum, item) => sum + item.size, 0));
  assert.deepEqual(result.restored, partial.restored);
  assert.deepEqual((await api.restoreTrash({ batch_id: partial.id })).restored, []);
  assert.deepEqual(await api.purgeTrash({ batch_id: partial.id, confirm: partial.id }), { purged: partial.id });
  assert.deepEqual(await api.trash(), { batches: [], bytes: 0 });
  t.mock.timers.tick(2000);
  assert.deepEqual(await api.asset(beacon), occupied);
  assert.deepEqual(await api.text(`${annotated}.import`), sidecar);
  assert.equal((await api.asset(result.restored[0])).cleanup, 'to_clean');
});
