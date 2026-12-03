import assert from 'node:assert/strict';
import test from 'node:test';
import { annotatedHash, map, mapHash, openCleanup } from './mockCleanupFixture';

test('external edit between confirmation and apply skips changed bytes; a fresh plan moves and restores the new bytes', async t => {
  const { api } = await openCleanup(t, 'mockRace=changed&mockReadOnly=0');
  const before = (await api.cleanupPlan()).items.find(item => item.path === map)!;
  const trash = await api.trash();
  const url = api.fileUrl(map);
  assert.equal(before.sha256, mapHash);
  assert.deepEqual(await api.applyCleanup({ items: [before], reason: '舊計畫' }), { batch: null, skipped: [{ path: map, reason: 'changed' }] });
  assert.deepEqual(await api.trash(), trash);
  assert.notEqual(api.fileUrl(map), url);
  const after = (await api.cleanupPlan()).items.find(item => item.path === map)!;
  assert.equal(after.sha256, annotatedHash);
  assert.notEqual(after.size, before.size);
  const changedUrl = api.fileUrl(map);
  const moved = await api.applyCleanup({ items: [after], reason: '重新確認內容' });
  assert.equal(moved.batch?.items[0].sha256, after.sha256);
  assert.deepEqual(moved.skipped, []);
  assert.deepEqual(await api.restoreTrash({ batch_id: moved.batch!.id }), { restored: [map], skipped: [] });
  assert.equal(api.fileUrl(map), changedUrl);
  assert.deepEqual((await api.cleanupPlan()).items.find(item => item.path === map), after);
});
