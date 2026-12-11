import assert from 'node:assert/strict';
import test from 'node:test';

test('a newer document with no prior record follows a move; a missing target stays pending until resolved', async t => {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://mock/?mockReadOnly=0') });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const { api } = await import('../src/api/mock');
  const { setFileSource } = await import('../src/api/mock/files');
  const old = 'docs/decisions.md', current = 'docs/schema/chart-format.md', moved = 'docs/archive/README.md';
  setFileSource(moved, null);
  t.mock.timers.tick(1100);
  await api.meta();
  await api.patchDoc(old, { replaced_by: current });
  const rescan = async () => {
    await api.rescan();
    t.mock.timers.tick(1100);
    await api.meta();
  };
  setFileSource(current, null);
  setFileSource(moved, current);
  await rescan();
  assert.equal((await api.doc(old)).replaced_by?.path, moved);
  assert.equal((await api.doc(moved)).replaces?.[0]?.path, old);
  setFileSource(moved, null);
  await rescan();
  const assertPending = async () => {
    const doc = (await api.docs()).docs.find(d => d.path === old)!;
    assert.equal(doc.pending_replaced_by, moved);
    assert.equal(doc.replaced_by, undefined);
    assert.ok(!(await api.docShelves()).current.some(d => d.path === old));
  };
  await assertPending();
  await api.patchDoc(old, { replaced_by: null });
  assert.ok((await api.docShelves()).current.some(d => d.path === old));
  await api.undo();
  await assertPending();
});
