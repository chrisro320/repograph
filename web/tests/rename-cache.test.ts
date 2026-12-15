import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApiState } from '../src/api/cache';
import { api as transport } from '../src/api/mock';

test('rename queues catalog writes against the new revision and refreshes the file scan', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3000);
  let metaReads = 0;
  const state = createApiState({ ...transport, meta: async signal => { metaReads++; return transport.meta(signal); } });
  const oldPath = 'design/studies/previews/receiver-front.jpg';
  const newPath = 'design/studies/previews/receiver-renamed.jpg';
  const initial = await state.api.planned();
  const rename = state.api.renameAsset({ path: oldPath, name: 'receiver-renamed' }, initial.revision);
  const patch = state.api.patchAsset(newPath, { review_note: 'after rename' }, initial.revision);
  const [renamed, updated] = await Promise.all([rename, patch]);
  assert.equal(renamed.item.path, newPath);
  assert.notEqual(updated.revision, renamed.revision);
  assert.equal((await transport.asset(newPath)).meta?.review_note, 'after rename');
  assert.ok(metaReads >= 1);
  assert.equal((await state.api.undo(updated.revision)).files, false);
  assert.equal((await state.api.undo(renamed.revision)).files, true);
  assert.ok((await transport.asset(oldPath)).path === oldPath);
});
