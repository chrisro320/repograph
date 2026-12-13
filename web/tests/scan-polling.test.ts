import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { Meta } from '@contract';
import { ScanStore } from '../src/api/scan';

class Visibility extends EventTarget {
  hidden = false;
}

function browser(t: TestContext, hidden = false) {
  const doc = new Visibility();
  const win = new EventTarget();
  doc.hidden = hidden;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  return { doc, win };
}

function metadata(): Meta {
  return { scan: { state: 'ready' }, hygiene: { state: 'ready' }, watch: { state: 'active' },
    checks: { running: false }, extracts: { running: false } } as Meta;
}

test('idle metadata polling backs off to fifteen seconds and resets for active work', async t => {
  browser(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let current = metadata(), calls = 0;
  const scan = new ScanStore({ meta: async () => { calls++; return current; }, rescan: async () => current }, () => {});
  t.after(scan.retain());
  await settle();
  assert.equal(calls, 1);
  for (const delay of [2000, 4000, 8000, 15000, 15000]) {
    const before = calls;
    t.mock.timers.tick(delay - 1);
    assert.equal(calls, before);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(calls, before + 1);
  }
  current = { ...metadata(), checks: { ...current.checks, running: true } };
  t.mock.timers.tick(15000); await settle();
  assert.equal(calls, 7);
  t.mock.timers.tick(999); assert.equal(calls, 7);
  t.mock.timers.tick(1); await settle();
  assert.equal(calls, 8);
  current = metadata();
  t.mock.timers.tick(1000); await settle();
  assert.equal(calls, 9);
  t.mock.timers.tick(1999); assert.equal(calls, 9);
  t.mock.timers.tick(1); await settle();
  assert.equal(calls, 10);
});

for (const kind of ['scan', 'hygiene', 'watch', 'checks', 'extracts'] as const) {
  test(`${kind} activity keeps metadata polling at one second`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let current = metadata(), calls = 0;
    if (kind === 'scan' || kind === 'hygiene') current[kind].state = 'running';
    else if (kind === 'watch') current.watch.state = 'recovering';
    else current[kind].running = true;
    const scan = new ScanStore({ meta: async () => { calls++; return current; }, rescan: async () => current }, () => {});
    t.after(scan.retain());
    await settle();
    t.mock.timers.tick(999); assert.equal(calls, 1);
    t.mock.timers.tick(1); await settle(); assert.equal(calls, 2);
    current = metadata();
    t.mock.timers.tick(1000); await settle(); assert.equal(calls, 3);
    t.mock.timers.tick(1999); assert.equal(calls, 3);
    t.mock.timers.tick(1); await settle(); assert.equal(calls, 4);
  });
}

test('hidden metadata polling stops and visibility or focus refreshes immediately', async t => {
  const { doc, win } = browser(t, true);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const ready = metadata();
  const scan = new ScanStore({ meta: async () => { calls++; return ready; }, rescan: async () => ready }, () => {});
  const release = scan.retain();
  assert.equal(calls, 0);
  win.dispatchEvent(new Event('focus'));
  assert.equal(calls, 0);
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange')); await settle();
  assert.equal(calls, 1);
  t.mock.timers.tick(2000); await settle();
  assert.equal(calls, 2);
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(60000); await settle();
  win.dispatchEvent(new Event('focus'));
  assert.equal(calls, 2);
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange')); await settle();
  assert.equal(calls, 3);
  t.mock.timers.tick(1999); assert.equal(calls, 3);
  t.mock.timers.tick(1); await settle();
  assert.equal(calls, 4);
  win.dispatchEvent(new Event('focus')); await settle();
  assert.equal(calls, 5);
  t.mock.timers.tick(1999); assert.equal(calls, 5);
  t.mock.timers.tick(1); await settle();
  assert.equal(calls, 6);
  release();
  win.dispatchEvent(new Event('focus'));
  doc.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(60000); await settle();
  assert.equal(calls, 6);
});

test('hiding preserves an in-flight rescan and stops subsequent polling', async t => {
  const { doc } = browser(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const post = Promise.withResolvers<Meta>();
  let calls = 0;
  const scan = new ScanStore({ meta: async () => { calls++; return metadata(); }, rescan: () => post.promise }, () => {});
  const release = scan.retain();
  await settle();
  scan.rescan();
  assert.equal(scan.getSnapshot().rescanning, true);
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  post.resolve({ ...metadata(), watch: { state: 'paused', since: null, error: null } });
  await settle();
  assert.equal(scan.getSnapshot().rescanning, false);
  assert.equal(scan.getSnapshot().meta?.watch.state, 'paused');
  t.mock.timers.tick(60000); await settle();
  assert.equal(calls, 1);
  release();
});

test('focus replaces an older in-flight poll and coalesces repeated wake events', async t => {
  const { win } = browser(t);
  const pending: Array<{ signal: AbortSignal; result: PromiseWithResolvers<Meta> }> = [];
  const scan = new ScanStore({ meta: signal => {
    assert.ok(signal);
    const result = Promise.withResolvers<Meta>();
    pending.push({ signal, result });
    return result.promise;
  }, rescan: async () => metadata() }, () => {});
  t.after(scan.retain());
  assert.equal(pending.length, 1);
  win.dispatchEvent(new Event('focus'));
  assert.ok(pending[0].signal.aborted);
  assert.equal(pending.length, 2);
  win.dispatchEvent(new Event('focus'));
  assert.equal(pending.length, 2);
  assert.equal(pending[1].signal.aborted, false);
  pending[0].result.resolve({ ...metadata(), watch: { state: 'paused', since: null, error: null } });
  pending[1].result.resolve(metadata());
  await settle();
  assert.equal(scan.getSnapshot().meta?.watch.state, 'active');
});

test('hiding aborts an automatic request so becoming visible starts a fresh one', async t => {
  const { doc } = browser(t);
  const pending: Array<{ signal: AbortSignal; result: PromiseWithResolvers<Meta> }> = [];
  const scan = new ScanStore({ meta: signal => {
    assert.ok(signal);
    const result = Promise.withResolvers<Meta>();
    pending.push({ signal, result });
    return result.promise;
  }, rescan: async () => metadata() }, () => {});
  t.after(scan.retain());
  assert.equal(pending.length, 1);
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.ok(pending[0].signal.aborted);
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(pending.length, 2);
  pending[0].result.resolve({ ...metadata(), watch: { state: 'paused', since: null, error: null } });
  pending[1].result.resolve(metadata());
  await settle();
  assert.equal(scan.getSnapshot().meta?.watch.state, 'active');
});
