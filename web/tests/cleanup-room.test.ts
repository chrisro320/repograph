import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window } from 'happy-dom';
import { act, createElement, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CleanupSkip, Meta, TrashBatch, TrashItem } from '@contract';
import { api as transport } from '../src/api/fetch';
import { state as apiState } from '../src/api/runtime';
import { PurgeConfirm } from '../src/features/cleanup/Confirm';
import { CleanupRoom, ReceiptView, RoomFrame } from '../src/features/cleanup/RoomFrame';
import { Trash } from '../src/features/cleanup/Trash';
import { cleanupLock, freezePurge, newestFirst, purgeBatches, restoreInput, skipReasons } from '../src/features/cleanup/model';
import { AccessNote, accessIssue } from '../src/shared/AccessNote';
import { readVersion, sessionFor } from '../src/features/cleanup/session';
import type { Outcome } from '../src/features/cleanup/session';

const hash = 'a'.repeat(64);
const unexpected = () => assert.fail('rendering must not perform an action');
function item(path: string, extra: Partial<TrashItem> = {}): TrashItem {
  return { path, sha256: hash, size: 1234, git: 'untracked', sidecars: [], acknowledged_reasons: [], ...extra };
}
function batch(): TrashBatch {
  return { id: 'tr-20300102-121314-abcd', created_at: '2030-01-02T12:13:14Z', reason: '退役圖版', bytes: 3456,
    items: [item('lab/甲.png', { sidecars: ['lab/甲.png.import', 'lab/甲.png.uid'] }), item('lab/乙.png'), item('lab/丙.png')], restored: ['lab/丙.png'] };
}

test('trash uses the shared access notice and renders no staging tabs', () => {
  const previous = apiState.scan.getSnapshot;
  try {
    for (const [read_only, catalog_writable] of [[true, true], [true, false], [false, false], [false, true]]) {
      const meta = { read_only, catalog_writable, switchable: false } as Meta;
      const issue = accessIssue(meta);
      assert.equal(cleanupLock(meta), issue);
      const notice = renderToStaticMarkup(createElement(AccessNote, { meta, 'data-cleanup': 'read-only' }));
      if (issue) assert.ok(notice.includes(issue));
      else assert.equal(notice, '');
      apiState.scan.getSnapshot = () => ({ meta, error: null, rescanning: false, rescanError: null });
      const html = renderToStaticMarkup(createElement(RoomFrame, { status: '', lock: issue,
        state: { pending: null, consumed: null, receipt: null }, retry: unexpected, panel: null, children: null }));
      assert.equal((html.match(/data-cleanup="read-only"/g) ?? []).length, issue ? 1 : 0);
      assert.match(html, /回收區/);
      assert.doesNotMatch(html, /role="tablist"|role="tab"/);
    }
  } finally { apiState.scan.getSnapshot = previous; }
});

test('restore receipts retain every restored and skipped path', () => {
  const reasons: CleanupSkip['reason'][] = ['changed', 'protected', 'missing', 'not_in_basket', 'occupied', 'missing_in_trash'];
  const skipped = reasons.map((reason, i) => ({ reason, path: `art/略過-${i}.png` }));
  const restored = ['art/還原-1.png', 'art/還原-2.png'];
  const html = renderToStaticMarkup(createElement(ReceiptView, { receipt: { kind: 'restore', batch: batch().id, result: { restored, skipped } }, retry: unexpected }));
  for (const { path, reason } of skipped) { assert.ok(html.includes(path)); assert.ok(html.includes(skipReasons[reason])); }
  for (const path of restored) assert.ok(html.includes(path));
  assert.match(html, /未覆寫/);
});

test('purge confirmation summarizes remaining files without a typed identifier', () => {
  const source = batch();
  const sheet = freezePurge([source], false);
  assert.deepEqual(sheet, { ids: [source.id], bytes: 3456, count: 2, all: false });
  source.items.push(item('later.png'));
  assert.equal(sheet.count, 2);
  const html = renderToStaticMarkup(createElement(PurgeConfirm, { sheet, blocked: null, close: unexpected, refresh: unexpected, submit: unexpected }));
  assert.match(html, /永久清除這個批次/);
  assert.match(html, /2 件/);
  assert.match(html, /3\.4 KB/);
  assert.match(html, /取消/);
  assert.match(html, /永久刪除/);
  assert.doesNotMatch(html, /<input|disabled|tr-20300102/);
  const all = renderToStaticMarkup(createElement(PurgeConfirm, { sheet: { ...sheet, all: true }, blocked: null, close: unexpected, refresh: unexpected, submit: unexpected }));
  assert.match(all, /清空回收區/);
  const stale = renderToStaticMarkup(createElement(PurgeConfirm, { sheet, blocked: '已更新', close: unexpected, refresh: unexpected, submit: unexpected }));
  assert.match(stale, /role="alert"/);
  assert.match(stale, /data-cleanup="purge" disabled/);
});

test('purging a frozen selection sends automatic confirmations sequentially and stops on failure', async () => {
  const first = batch(), second = { ...batch(), id: 'second', bytes: 999, restored: [] }, third = { ...batch(), id: 'third' };
  const sheet = freezePurge([first, second, third], true);
  assert.deepEqual(sheet, { ids: [first.id, second.id, third.id], bytes: 7911, count: 7, all: true });
  const requests: unknown[] = [];
  const gate = Promise.withResolvers<void>();
  const error = new Error('purge failed');
  const pending = purgeBatches(sheet, async input => {
    requests.push(input);
    if (input.batch_id === first.id) await gate.promise;
    else throw error;
  });
  assert.deepEqual(requests, [{ batch_id: first.id, confirm: first.id }]);
  gate.resolve();
  await assert.rejects(pending, error);
  assert.deepEqual(requests, [{ batch_id: first.id, confirm: first.id }, { batch_id: second.id, confirm: second.id }]);
});

test('restore targets a batch or exactly one original remaining file', () => {
  const source = batch();
  assert.deepEqual(restoreInput(source), { batch_id: source.id });
  assert.deepEqual(restoreInput(source, 'lab/甲.png'), { batch_id: source.id, paths: ['lab/甲.png'] });
  for (const path of ['lab/丙.png', 'lab/甲.png.import', 'lab/遺失.png', '']) assert.equal(restoreInput(source, path), null, path);
  assert.equal(restoreInput({ ...source, restored: source.items.map(item => item.path) }), null);
  const older = { ...source, id: 'older', created_at: '2030-01-02T12:30:00+01:00' }, list = [older, source];
  assert.deepEqual(newestFirst(list).map(item => item.id), [source.id, 'older']);
  assert.deepEqual(list.map(item => item.id), ['older', source.id]);
});

test('a pending or consumed write cannot replay across a rescan unmount', async () => {
  const session = sessionFor('/test/cleanup/one'), another = sessionFor('/test/cleanup/two');
  const version = readVersion(batch(), 1);
  let calls = 0;
  const { promise, resolve } = Promise.withResolvers<Outcome>();
  const perform = () => { calls++; return promise; };
  const release = session.subscribe(() => {});
  const inFlight = session.run('restore', version, perform);
  release();
  assert.equal(sessionFor('/test/cleanup/one').getSnapshot().pending, 'restore');
  assert.equal(another.getSnapshot().pending, null);
  await session.run('restore', version, perform);
  await session.run('restore', readVersion(batch(), 2), perform);
  assert.equal(calls, 1);
  const receipt: Outcome = { kind: 'restore', batch: batch().id, result: { restored: ['a.png'], skipped: [] } };
  resolve(receipt); await inFlight;
  assert.deepEqual(session.getSnapshot(), { pending: null, consumed: version, receipt });
  await session.run('restore', version, perform);
  assert.equal(calls, 1);
  const fresh = readVersion(batch(), 2), error = new Error('conflict');
  await session.run('purge', fresh, async () => { throw error; });
  assert.deepEqual(session.getSnapshot().receipt, { kind: 'failure', action: 'purge', error });
  assert.equal(session.canStart(readVersion(batch(), 3)), true);
});

test('trash routes select batches and empty trash refreshes after a partial failure', async t => {
  const win = new Window({ url: 'http://localhost/#/cleanup' });
  win.document.documentElement.dataset.motion = 'off';
  Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, NodeFilter: win.NodeFilter,
    MutationObserver: win.MutationObserver, ResizeObserver: win.ResizeObserver, HTMLDialogElement: win.HTMLDialogElement,
    getComputedStyle: win.getComputedStyle.bind(win), requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win), IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperties(win.HTMLElement.prototype, { getAnimations: { value: () => [] }, animate: { value: () => ({ cancel() {} }) } });
  const previousSnapshot = apiState.scan.getSnapshot, previousTrash = transport.trash, previousPurge = transport.purgeTrash;
  const meta = { repo_root: '/test/trash/interactive', read_only: false, catalog_writable: true, scan: { version: 12 }, review_fields: [] } as Meta;
  const snapshot = { meta, error: null, rescanning: false, rescanError: null };
  apiState.scan.getSnapshot = () => snapshot;
  const first = batch(), second = { ...batch(), id: 'second', reason: '第二批', created_at: '2030-01-01T00:00:00Z' };
  let batches = [first, second], reads = 0, fail = true;
  const calls: unknown[] = [];
  transport.trash = async () => { reads++; return { batches: structuredClone(batches), bytes: batches.reduce((sum, entry) => sum + entry.bytes, 0) }; };
  transport.purgeTrash = async input => {
    calls.push(input);
    if (input.batch_id === second.id && fail) throw new Error('partial failure');
    batches = batches.filter(entry => entry.id !== input.batch_id);
    return { purged: input.batch_id };
  };
  const session = sessionFor(meta.repo_root);
  function TestTrash({ params }: { params: URLSearchParams }) {
    const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
    return createElement(CleanupRoom, { children: createElement(Trash, {
      session, state, lock: cleanupLock(meta), generation: meta.scan.version, batchId: params.get('batch'),
    }) });
  }
  const mount = win.document.createElement('div');
  win.document.body.append(mount);
  const root = createRoot(mount as unknown as HTMLElement);
  t.after(async () => {
    await act(async () => root.unmount());
    apiState.scan.getSnapshot = previousSnapshot; transport.trash = previousTrash; transport.purgeTrash = previousPurge;
    await win.close();
  });
  const render = async (params: string) => act(async () => root.render(createElement(TestTrash, { params: new URLSearchParams(params) })));
  const settle = async (condition: () => boolean) => {
    for (let attempt = 0; attempt < 40 && !condition(); attempt++) await act(async () => { await setImmediate(); });
    assert.ok(condition(), mount.innerHTML);
  };
  const click = async (selector: string) => {
    const button = mount.querySelector<HTMLButtonElement>(selector);
    assert.ok(button, selector);
    assert.equal(button.disabled, false);
    await act(async () => button.click());
  };
  await render('');
  await settle(() => !!mount.querySelector('[data-cleanup-batch]'));
  assert.equal(mount.querySelector('[data-cleanup-batch]')?.getAttribute('data-cleanup-batch'), first.id);
  await render(`tab=trash&batch=${second.id}`);
  assert.equal(mount.querySelector('[data-cleanup-batch]')?.getAttribute('data-cleanup-batch'), second.id);
  await render('');
  await click('[data-cleanup="open-purge"]');
  assert.match(mount.querySelector('[data-cleanup="purge-dialog"]')?.textContent ?? '', /2 件/);
  assert.equal(mount.querySelector('[data-cleanup="purge-dialog"] input'), null);
  const cancel = [...mount.querySelectorAll<HTMLButtonElement>('[data-cleanup="purge-dialog"] button')].find(button => button.textContent === '取消');
  assert.ok(cancel);
  await act(async () => cancel.click());
  assert.deepEqual(calls, []);
  await click('[data-cleanup="open-purge-all"]');
  assert.match(mount.querySelector('[data-cleanup="purge-dialog"]')?.textContent ?? '', /4 件/);
  assert.equal(mount.querySelector('[data-cleanup="purge-dialog"] input'), null);
  const before = reads;
  await click('[data-cleanup="purge"]');
  await settle(() => !!mount.querySelector('[data-cleanup="receipt"][role="alert"]') && reads > before);
  assert.deepEqual(calls, [{ batch_id: first.id, confirm: first.id }, { batch_id: second.id, confirm: second.id }]);
  await settle(() => mount.querySelectorAll('[data-cleanup-select]').length === 1);
  assert.equal(mount.querySelector('[data-cleanup-select]')?.getAttribute('data-cleanup-select'), second.id);
  fail = false;
  await click('[data-cleanup="open-purge-all"]');
  await click('[data-cleanup="purge"]');
  await settle(() => !!mount.textContent?.includes('回收區是空的'));
  assert.equal(mount.querySelector('[data-cleanup="open-purge-all"]'), null);
  assert.equal(mount.querySelector('a[href="#/assets"]')?.textContent?.includes('資產畫廊'), true);
  assert.deepEqual(calls.at(-1), { batch_id: second.id, confirm: second.id });
});
