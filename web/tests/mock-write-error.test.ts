import assert from 'node:assert/strict';
import test from 'node:test';

test('first authorized catalog write stays pending for 600 ms, fails atomically, then retries normally', async t => {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://mock/?mockScenario=write-error&mockReadOnly=0') });
  // Mock transport reads the page query at module initialization.
  const { api } = await import('../src/api/mock');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  t.mock.timers.tick(3000);
  const base = await api.planned();
  const input = { title: '渡口塔樓', target_path: 'docs/art/ford-tower.png' };
  let rejected = false;
  const writing = api.addPlan(input, base.revision).catch(error => { rejected = true; throw error; });
  const failure = assert.rejects(writing, { status: 500, code: 'internal' });
  t.mock.timers.tick(599);
  assert.deepEqual(await api.planned(), base);
  assert.equal(rejected, false);
  t.mock.timers.tick(1);
  await failure;
  assert.deepEqual(await api.planned(), base);
  const saved = await api.addPlan(input, base.revision);
  assert.notEqual(saved.revision, base.revision);
  const fresh = await api.planned();
  assert.equal(fresh.revision, saved.revision);
  assert.deepEqual(fresh.items, [...base.items, saved.item]);
});
