import assert from 'node:assert/strict';
import test from 'node:test';

test('a canceled scan wait consumes no fault; a timed-out read gets 503 and can retry', async t => {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://mock/?mockScenario=scanning&mockReadOnly=0') });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  // Mock transport reads the page query at module initialization.
  const { api } = await import('../src/api/mock');
  assert.equal((await api.meta()).scan.version, 0);

  const canceled = new AbortController();
  const page = api.assets({}, canceled.signal);
  canceled.abort();
  await assert.rejects(page, { name: 'AbortError' });
  const failure = assert.rejects(api.assets(), { status: 503, code: 'scanning' });
  const sibling = assert.rejects(api.tree(''), { status: 503, code: 'scanning' });
  t.mock.timers.tick(120);
  await Promise.all([failure, sibling]);
  assert.equal((await api.meta()).scan.state, 'running');
  const retry = api.assets();
  t.mock.timers.tick(1000);
  assert.equal((await retry).total, 66);
  assert.equal((await api.meta()).scan.version, 1);

  const rebuilding = await api.rescan();
  assert.equal(rebuilding.scan.state, 'running');
  assert.equal(rebuilding.scan.version, 1);
  assert.equal((await api.assets()).total, 66, 'does not wait for the second scan');
  t.mock.timers.tick(1000);
  assert.equal((await api.meta()).scan.version, 2);
  const ctrl = new AbortController();
  const s = ctrl.signal;
  ctrl.abort();
  const pending = [api.overview(s), api.tree('', undefined, s), api.text('DECISIONS.md', s), api.refs('', s),
    api.assets(undefined, s), api.asset('example', s), api.planned(s), api.docs(s), api.doc('DECISIONS.md', s),
    api.taxonomy(s), api.units(s), api.unit('missing', 'missing', s),
    api.hygiene(s), api.gitSummary(s), api.gitStatus(s), api.gitLog(undefined, s), api.gitCommit('missing', s),
    api.gitDiff('missing', undefined, s)];
  await Promise.all([...pending, api.meta(s), api.asset('example', s)].map(promise => assert.rejects(promise, { name: 'AbortError' })));
});
