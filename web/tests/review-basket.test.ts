import assert from 'node:assert/strict';
import { test } from 'node:test';
import { basketChoices, basketCount, basketNotice, changeBasket } from '../src/shared/objectBasket';
import { openCleanup } from './mockCleanupFixture';

test('one undo restores the exact basket, including prior archive and protected marks', async t => {
  const { api } = await openCleanup(t, 'mockReadOnly=0');
  const files = ['art-lab/buildings-v1/previews/beacon-d1.jpg', 'art-lab/buildings-v1/previews/barricade-d1.jpg', 'art-lab/buildings-v1/overview.jpg'];
  const items = () => Promise.all(files.map(path => api.asset(path)));
  await api.patchAsset(files[0], { cleanup: 'to_clean' });
  await api.patchAsset(files[1], { cleanup: 'to_archive' });
  const original = await items(), revision = (await api.planned()).revision;
  assert.deepEqual(basketChoices(original), { removeFirst: false, both: true });
  const added = await changeBasket(api, original, false, revision);
  assert.deepEqual(added.item, { updated: [files[1]], rejected: [{ path: files[2], reasons: ['used'] }] });
  assert.equal(basketCount(await items()), 2);
  assert.deepEqual(basketChoices(await items()), { removeFirst: true, both: false });
  await api.undo();
  assert.deepEqual(await items(), original);
  const removed = await changeBasket(api, original, true, revision);
  assert.deepEqual(removed.item, { updated: [files[0]], rejected: [] });
  assert.deepEqual((await items()).map(item => item.cleanup), [null, 'to_archive', original[2].cleanup]);
  await api.undo();
  assert.deepEqual(await items(), original);
  const blocked = await changeBasket(api, [original[2]], false, revision);
  const notice = basketNotice(blocked.item, false, blocked.revision !== revision, []);
  assert.equal(notice.undoable, false);
  assert.deepEqual(notice.basket?.rejected, [{ path: files[2], reasons: ['used'] }]);
});
