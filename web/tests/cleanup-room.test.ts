import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CleanupCandidate, CleanupPlan, CleanupSkip, Meta, TrashBatch } from '@contract';
import { PurgeConfirm } from '../src/features/cleanup/Confirm';
import { ReceiptView, RoomFrame } from '../src/features/cleanup/RoomFrame';
import { cleanupLock, freezePurge, groupPlan, moveInput, newestFirst, pickKey, purgeInput, restoreInput, skipReasons } from '../src/features/cleanup/model';
import { AccessNote, accessIssue } from '../src/shared/AccessNote';
import { state as apiState } from '../src/api/runtime';
import { readVersion, sessionFor } from '../src/features/cleanup/session';
import type { Outcome } from '../src/features/cleanup/session';

const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
function item(path: string, extra: Partial<CleanupCandidate> = {}): CleanupCandidate {
  return { path, sha256: a, size: 1234, kind: 'image', zone: 'lab', role: 'experiment', git: 'untracked', risk: 'safe',
    reasons: [], evidence: { hard: [], hard_total: 0, soft: [], soft_total: 0, via_dir: 0 },
    notes: ['不在 Git 中，永久清除後無法取回。'], sidecars: [], duplicates: [], ...extra };
}
function batch(): TrashBatch {
  return { id: 'tr-20300102-121314-abcd', created_at: '2030-01-02T12:13:14Z', reason: '退役圖版', bytes: 3456,
    items: [item('lab/甲.png', { sidecars: ['lab/甲.png.import', 'lab/甲.png.uid'] }), item('lab/乙.png'), item('lab/丙.png')], restored: ['lab/丙.png'] };
}

test('cleanup uses the shared access notice and the same lock reasons', () => {
  for (const [read_only, catalog_writable] of [[true, true], [true, false], [false, false], [false, true]]) {
    const meta = { read_only, catalog_writable, switchable: false } as Meta;
    const issue = accessIssue(meta);
    assert.equal(cleanupLock(meta), issue);
    const html = renderToStaticMarkup(createElement(AccessNote, { meta, 'data-cleanup': 'read-only' }));
    if (issue) {
      assert.match(html, /class="access-note /);
      assert.match(html, /data-cleanup="read-only"/);
      assert.match(html, /<svg[^>]*aria-hidden="true"/);
      assert.ok(html.includes(issue));
    } else assert.equal(html, '');
  }
});

test('both cleanup tabs render one shared notice for read-only or unwritable catalogs', () => {
  const previous = apiState.scan.getSnapshot;
  try {
    for (const tab of ['basket', 'trash'] as const) {
      for (const [read_only, catalog_writable] of [[true, true], [false, false], [false, true]]) {
        const meta = { read_only, catalog_writable, switchable: true } as Meta;
        apiState.scan.getSnapshot = () => ({ meta, error: null, rescanning: false, rescanError: null });
        const html = renderToStaticMarkup(createElement(RoomFrame, { tab, status: '', lock: cleanupLock(meta),
          state: { pending: null, consumed: null, receipt: null }, retry: unexpected, panel: null, children: null }));
        const notices = html.match(/data-cleanup="read-only"/g) ?? [];
        assert.equal(notices.length, read_only || !catalog_writable ? 1 : 0);
        if (notices.length) {
          assert.match(html, /class="access-note /);
          assert.ok(html.includes(accessIssue(meta)!));
          assert.equal(html.includes('解除唯讀'), read_only);
        }
      }
    }
  } finally {
    apiState.scan.getSnapshot = previous;
  }
});

test('a protected pick acknowledges exactly the reasons and formal links it showed, and a new link voids the pick', () => {
  const kept = item('release/hero.png', { risk: 'protected', reasons: ['used', 'protected_zone'],
    evidence: { hard: [], hard_total: 2, soft: [], soft_total: 0, via_dir: 0 } });
  assert.deepEqual(moveInput([kept]).items, [{ path: 'release/hero.png', sha256: a, acknowledge_reasons: ['used', 'protected_zone'], acknowledge_hard_refs: 2 }]);
  assert.notEqual(pickKey(kept), pickKey({ ...kept, evidence: { ...kept.evidence, hard_total: 3 } }));
  assert.notEqual(pickKey(kept), pickKey({ ...kept, reasons: ['used', 'approved', 'protected_zone'] }));
});
const unexpected = () => assert.fail('rendering a confirmation or receipt must not perform an action');

test('protected files stay out of the movable groups; a move sends only the selected original path and hash', () => {
  const first = item('lab/甲 #1.png', { sidecars: ['lab/甲 #1.png.import', 'lab/甲 #1.png.uid'] });
  const second = item('lab/乙.png', { sha256: b, risk: 'review', size: 4321, duplicates: ['art/乙.png'] });
  const plan: CleanupPlan = { items: [first, item('release/locked.png', { risk: 'protected' }), second,
    item('release/in-use.png', { reasons: ['used', 'approved', 'field:keep', 'protected_zone'] })], bytes: 5555, protected: 2 };
  const grouped = groupPlan(plan);
  assert.deepEqual(Object.values(grouped.groups).map(items => items.map(item => item.path)),
    [[first.path], [second.path], ['release/locked.png', 'release/in-use.png']]);
  const input = moveInput([second]);
  const observed = readVersion(plan, 4, 'rev1');
  assert.notEqual(readVersion({ ...plan }, 4, 'rev1'), observed);
  assert.notEqual(readVersion(plan, 5, 'rev1'), observed);
  assert.notEqual(readVersion(plan, 4, 'rev2'), observed);
  second.path = 'lab/substituted.png'; second.sha256 = c;
  assert.deepEqual(input.items, [{ path: 'lab/乙.png', sha256: b }]);
});

test('an all-skipped apply receipt explains every path individually; restored and skipped paths both survive in a restore receipt', () => {
  const reasons: CleanupSkip['reason'][] = ['changed', 'protected', 'missing', 'not_in_basket', 'occupied', 'missing_in_trash'];
  const skipped = reasons.map((reason, i) => ({ reason, path: `art/略過-${i}.png` }));
  const html = renderToStaticMarkup(createElement(ReceiptView, { receipt: { kind: 'apply', result: { batch: null, skipped } }, retry: unexpected, reviewFields: [] }));
  assert.match(html, /沒有檔案移入回收區/);
  for (const { path, reason } of skipped) { assert.ok(html.includes(path), path); assert.ok(html.includes(skipReasons[reason]), reason); }
  assert.equal(new Set(Object.values(skipReasons)).size, 6);
  assert.match(html, /未覆寫/);
  const restored = ['art/還原-1.png', 'art/還原-2.png'];
  const receipt = renderToStaticMarkup(createElement(ReceiptView, { receipt: { kind: 'restore', batch: batch().id, result: { restored, skipped } }, retry: unexpected, reviewFields: [] }));
  for (const text of [...restored, ...skipped.map(item => item.path)]) assert.ok(receipt.includes(text), text);
  const applied = renderToStaticMarkup(createElement(ReceiptView, { receipt: { kind: 'apply', result: { batch: batch(), skipped: [] } }, retry: unexpected, reviewFields: [] }));
  assert.match(applied, /#\/cleanup\?tab=trash&amp;batch=tr-20300102-121314-abcd/);
});

test('only an exact, explicitly entered purge ID works; already-restored files are not proposed for destruction', () => {
  const source = batch(), sheet = freezePurge(source);
  assert.deepEqual(sheet.held.map(item => item.path), ['lab/甲.png', 'lab/乙.png']);
  source.items[0].sidecars.length = 0;
  for (const typed of ['', ' ', sheet.id + ' ', ' ' + sheet.id, sheet.id.toUpperCase(), 'tr-other']) assert.equal(purgeInput(sheet, typed), null);
  assert.deepEqual(purgeInput(sheet, sheet.id), { batch_id: sheet.id, confirm: sheet.id });
  const html = renderToStaticMarkup(createElement(PurgeConfirm, { sheet, blocked: null, close: unexpected, refresh: unexpected, submit: unexpected }));
  assert.match(html, /data-cleanup="purge-confirm"[^>]*value=""/);
  assert.match(html, /<button\b(?=[^>]*data-cleanup="purge")(?=[^>]*disabled)[^>]*>/);
  for (const text of [sheet.id, '永久刪除', 'lab/甲.png.import', 'lab/甲.png.uid']) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /lab\/丙\.png/);
});

test('restore uses the batch contract or exactly one original file, never a sidecar, missing path or already-restored file', () => {
  const source = batch();
  assert.deepEqual(restoreInput(source), { batch_id: source.id });
  assert.deepEqual(restoreInput(source, 'lab/甲.png'), { batch_id: source.id, paths: ['lab/甲.png'] });
  for (const path of ['lab/丙.png', 'lab/甲.png.import', 'lab/遺失.png', '']) assert.equal(restoreInput(source, path), null, path);
  assert.equal(restoreInput({ ...source, restored: source.items.map(item => item.path) }), null);
  const older = { ...source, id: 'older', created_at: '2030-01-02T12:30:00+01:00' }, list = [older, source];
  assert.deepEqual(newestFirst(list).map(item => item.id), [source.id, 'older']);
  assert.deepEqual(list.map(item => item.id), ['older', source.id]);
});

test('a pending or consumed write cannot replay across a rescan unmount, and the remounted repo receives the final receipt', async () => {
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
  assert.deepEqual(sessionFor('/test/cleanup/one').getSnapshot(), { pending: null, consumed: version, receipt });
  await session.run('restore', version, perform);
  assert.equal(calls, 1);
  const fresh = readVersion(batch(), 2);
  const error = new Error('conflict');
  await session.run('purge', fresh, async () => { throw error; });
  assert.deepEqual(session.getSnapshot().receipt, { kind: 'failure', action: 'purge', error });
  await session.run('purge', fresh, perform);
  assert.equal(calls, 1);
  assert.equal(session.canStart(readVersion(batch(), 3)), true);
});
