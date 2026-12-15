import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setSamples } from '../mock/scenarios';

test('discarding a whole set removes it from the gallery and set listing until undo', async t => {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://mock/?mockScenario=sets&mockReadOnly=0') });
  const { api } = await import('../src/api/mock');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3000);
  const set = setSamples[1];
  const before = await api.assets({ sets: 'collapse', limit: 500 });
  assert.ok(before.items.some(item => item.set?.id === set.id));
  assert.ok((await api.sets()).items.some(item => item.id === set.id));
  const result = await api.discard({ paths: set.members, reason: set.title });
  assert.equal(result.batch?.reason, set.title);
  assert.deepEqual(result.batch?.items.map(item => item.path), set.members);
  assert.equal((await api.assets({ sets: 'collapse', limit: 500 })).items.some(item => item.set?.id === set.id), false);
  assert.equal((await api.sets()).items.some(item => item.id === set.id), false);
  assert.equal((await api.undo()).files, true);
  assert.ok((await api.assets({ sets: 'collapse', limit: 500 })).items.some(item => item.set?.id === set.id));
  assert.ok((await api.sets()).items.some(item => item.id === set.id));
});
