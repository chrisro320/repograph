import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { KeyDoc } from '@contract';
import { createApiState } from '../src/api/cache';
import { api as http } from '../src/api/fetch';
import { api as mock } from '../src/api/mock';
import { setFileSource } from '../src/api/mock/files';

async function until(condition: () => boolean) {
  for (let attempt = 0; attempt < 40 && !condition(); attempt++) await settle();
  assert.ok(condition());
}

test('pinned documents retain independent maturity and replacement statuses through live refresh, missing targets and pin changes', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  t.mock.timers.tick(1100);
  await mock.meta();
  const state = createApiState({ ...http, ...mock });
  const overview = state.read('overview', []);
  t.after(overview.subscribe(() => {}));
  const path = 'docs/decisions.md', newer = 'docs/design/overview.md';
  const rows = () => overview.getCurrentResult().data?.project.key_docs ?? [];
  const row = () => rows().find(item => item.path === path) as KeyDoc | undefined;
  await until(() => !!row());
  const originalPins = rows().map(item => item.path);
  assert.equal(row()?.maturity, 'settled');
  assert.equal(row()?.has_newer_version, false);

  await state.api.patchDoc(path, { maturity: 'archived' });
  await until(() => row()?.maturity === 'archived');
  assert.deepEqual(rows().map(item => item.path), originalPins);
  assert.equal(row()?.has_newer_version, false);

  await state.api.patchDoc(path, { replaced_by: newer });
  await until(() => row()?.has_newer_version === true);
  assert.equal(row()?.maturity, 'archived');
  assert.equal(row()?.newer_version_missing, false);
  assert.deepEqual(rows().map(item => item.path), originalPins);

  setFileSource(newer, null);
  await mock.rescan();
  t.mock.timers.tick(1100);
  await state.scan.filesChanged();
  await until(() => row()?.newer_version_missing === true);
  assert.equal(row()?.has_newer_version, true);
  assert.equal(row()?.maturity, 'archived');
  assert.deepEqual(rows().map(item => item.path), originalPins);
  assert.equal(rows().find(item => item.path === newer)?.exists, false);
  assert.equal(rows().find(item => item.path === newer)?.title, 'overview.md');
  await assert.rejects(state.api.setKeyDocs({ paths: [...originalPins, 'not-found.md'] }), { status: 400 });
  assert.deepEqual(rows().map(item => item.path), originalPins);

  await state.api.patchDoc(path, { replaced_by: null });
  await until(() => row()?.has_newer_version === false);
  assert.equal(row()?.maturity, 'archived');
  assert.deepEqual(rows().map(item => item.path), originalPins);

  await state.api.setKeyDocs({ paths: originalPins.filter(item => item !== path) });
  await until(() => !row());
  await state.api.setKeyDocs({ paths: originalPins });
  await until(() => !!row());
  assert.equal(row()?.maturity, 'archived');
  assert.equal(row()?.has_newer_version, false);
  assert.deepEqual(rows().map(item => item.path), originalPins);
});
