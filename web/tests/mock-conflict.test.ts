import assert from 'node:assert/strict';
import test from 'node:test';

test('403 leaves catalog untouched; 409 exposes the concurrent edit until explicit reread/refill', async t => {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://mock/?mockScenario=conflict&mockReadOnly=1') });
  // Mock transport reads the page query at module initialization.
  const { api, mockControls } = await import('../src/api/mock');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3000);
  const path = 'docs/art/review-batch/key-art/candidate-A-last-stand.jpg';
  const patch = { review_note: '保留我的草稿。' };
  const base = await api.planned();
  const initial = await api.asset(path);
  assert.equal((await api.meta()).catalog_writable, false);
  await assert.rejects(api.patchAsset(path, patch, base.revision), { status: 403, code: 'read_only' });
  assert.deepEqual(await api.planned(), base);
  assert.deepEqual(await api.asset(path), initial);
  mockControls.toggleReadOnly();

  const conflict = { status: 409, code: 'conflict' };
  await assert.rejects(api.patchAsset(path, patch, base.revision), conflict);
  await assert.rejects(api.patchAsset(path, patch, base.revision), conflict);
  const fresh = await api.planned();
  const external = await api.asset(path);
  assert.notEqual(fresh.revision, base.revision);
  assert.notEqual(external.meta?.review_note, initial.meta?.review_note);
  assert.notEqual(external.meta?.review_note, patch.review_note);
  const saved = await api.patchAsset(path, patch, fresh.revision);
  assert.notEqual(saved.revision, fresh.revision);
  assert.equal((await api.asset(path)).meta?.review_note, patch.review_note);
});
