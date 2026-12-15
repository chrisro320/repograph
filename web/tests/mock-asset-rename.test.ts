import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setSamples } from '../mock/scenarios';
import { RequestError } from '../src/api/client';
import { api } from '../src/api/mock';

test('rename carries the set, metadata, file tree and sidecar through one undo', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3000);
  const set = setSamples[0];
  const path = set.cover!;
  const created = await api.createSet({ title: set.title, paths: set.members }, (await api.planned()).revision);
  const configured = await api.patchSet(created.item.id, { cover: path, roles: { [path]: 'render' } }, created.revision);
  const updated = await api.patchAsset(path, { review_note: 'kept' }, configured.revision);
  const renamed = await api.renameAsset({ path, name: 'renamed.png' }, updated.revision);
  const next = path.replace(/receiver-front\.jpg$/, 'renamed.png.jpg');
  assert.equal(renamed.item.path, next);
  const detail = await api.set(created.item.id);
  assert.ok(detail.members.includes(next));
  assert.ok(!detail.members.includes(path));
  assert.equal(detail.cover, next);
  assert.equal(detail.roles[next], 'render');
  assert.equal((await api.asset(next)).meta?.review_note, 'kept');
  assert.ok((await api.tree('design/studies/previews')).children.some(node => node.path === next));
  const undo = await api.undo(renamed.revision);
  assert.equal(undo.files, true);
  const restored = await api.set(created.item.id);
  assert.ok(restored.members.includes(path));
  assert.equal(restored.cover, path);
  assert.equal(restored.roles[path], 'render');
  assert.equal((await api.asset(path)).meta?.review_note, 'kept');
  const revision = (await api.planned()).revision;
  const sidecar = await api.renameAsset({ path: 'reference/pier-chart.png', name: 'pier-chart-renamed' }, revision);
  const tree = await api.tree('reference');
  assert.ok(tree.children.some(node => node.path === 'reference/pier-chart-renamed.png.import'));
  assert.equal((await api.text('reference/pier-chart-renamed.png.import')).path, 'reference/pier-chart-renamed.png.import');
  assert.equal((await api.undo(sidecar.revision)).files, true);
  assert.ok((await api.tree('reference')).children.some(node => node.path === 'reference/pier-chart.png.import'));
});

test('rename rejects reserved names, occupied destinations and stale revisions', async () => {
  const path = 'reference/pier-chart.png';
  const revision = (await api.planned()).revision;
  for (const name of ['', '..', 'a/b', 'a\\b', 'CON', 'a\n']) {
    await assert.rejects(api.renameAsset({ path, name }, revision), error => error instanceof RequestError && error.status === 400);
  }
  await assert.rejects(api.renameAsset({ path, name: 'pier-chart-markup' }, revision), error => error instanceof RequestError && error.status === 409);
  await assert.rejects(api.renameAsset({ path, name: 'next' }, 'stale'), error => error instanceof RequestError && error.status === 409);
});
