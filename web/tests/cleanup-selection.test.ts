import assert from 'node:assert/strict';
import test from 'node:test';
import type { CleanupApplyResult, DiscardInput, ProtectReason } from '@contract';
import { RequestError } from '../src/api';
import { readQuery } from '../src/features/assets/galleryQuery';
import { emptyPathSelection, GallerySelection, togglePathSelection, watchSelectionScope } from '../src/features/assets/gallerySelection';
import { discardObjects } from '../src/shared/objectDiscard';

type Client = ConstructorParameters<typeof GallerySelection>[0];
const unexpected = () => assert.fail('selection must not perform implicit I/O');
function session(methods: Partial<Client> = {}, route = () => '#/assets') {
  const selection = new GallerySelection({ collectAssetSelection: unexpected, ...methods }, route);
  selection.enter('r1');
  return selection;
}
const picked = (selection: GallerySelection) => [...(selection.snapshot().draft?.paths ?? [])];
const rows = (...paths: string[]) => paths.map(path => ({ path, cleanup: null, protect: [] as ProtectReason[], category: null }));

test('click toggles; Shift adds the inclusive range in wall order across appended pages in either direction', () => {
  const order = rows(...Array.from({ length: 372 }, (_, i) => `art/frame-${372 - i}.png`));
  const s = session();
  s.toggle(order.slice(0, 120), 4, false);
  s.toggle(order, 364, true);
  assert.deepEqual(picked(s), order.slice(4, 365).map(item => item.path));
  s.toggle(order, 364, true);
  assert.equal(picked(s).length, 361, 'overlapping ranges never duplicate paths');
  s.toggle(order, 180, false);
  assert.ok(!s.snapshot().draft?.paths.has(order[180].path));
  s.clear();
  s.toggle(order, 300, false);
  s.toggle(order, 110, true);
  assert.deepEqual(s.snapshot().draft?.paths, new Set(order.slice(110, 301).map(item => item.path)));
  s.clear();
  s.toggle(order, 115, true);
  assert.deepEqual(picked(s), [order[115].path], 'clear removes the old range anchor');
  s.reset();
  assert.equal(s.snapshot().draft, null);
});

test('range selection uses current result order and treats an absent anchor as a single toggle', () => {
  const original = rows('c.png', 'a.png', 'd.png', 'b.png');
  const anchor = togglePathSelection(emptyPathSelection, original, 1, false);
  const sorted = rows('a.png', 'b.png', 'c.png', 'd.png');
  assert.deepEqual([...togglePathSelection(anchor, sorted, 2, true).paths], ['a.png', 'b.png', 'c.png']);
  const filtered = rows('d.png', 'c.png', 'b.png');
  assert.deepEqual(togglePathSelection(anchor, filtered, 1, true), {
    paths: new Set(['a.png', 'c.png']), anchor: 'c.png',
  });
});

test('select all keeps 3,672 upstream paths in sort order and forwards the orphan filter unchanged', async () => {
  const query = readQuery(new URLSearchParams('kind=image&zone=lab&status=draft,planned&category=霧&ref=orphan&q=study&sort=-size'));
  const upstream = Array.from({ length: 3672 }, (_, i) => `lab/study-${3672 - i}.png`);
  const calls: unknown[] = [];
  const s = session({ collectAssetSelection: async (actual, signal) => {
    calls.push(actual);
    assert.ok(!signal.aborted);
    if (actual.orphan_class) return rows(...upstream.filter((_, i) => (i % 3 === 0) === (actual.orphan_class === 'silent')));
    return rows(...upstream, upstream[0]);
  } });
  await s.collect(query);
  assert.deepEqual(picked(s), upstream);
  const silent = { ...query, orphan_class: 'silent' as const };
  const indirect = { ...query, orphan_class: 'indirect' as const };
  await s.collect(silent);
  assert.deepEqual(picked(s), upstream.filter((_, i) => i % 3 === 0));
  await s.collect(indirect);
  assert.deepEqual(picked(s), upstream.filter((_, i) => i % 3 !== 0));
  s.clear();
  await s.collect({ status: ['planned'] });
  assert.deepEqual(picked(s), []);
  assert.deepEqual(calls, [query, silent, indirect]);
});

test('shift selection across unloaded pages includes the whole interval in server order', async () => {
  const ordered = Array.from({ length: 310 }, (_, i) => `file-${i}.png`);
  const s = session({ collectAssetSelection: async () => rows(...ordered) });
  s.toggle(rows(ordered[31]), 0, false);
  await s.toggleRange({}, ordered[259]);
  assert.deepEqual(picked(s), ordered.slice(31, 260));
  assert.equal(s.snapshot().draft?.anchor, ordered[31]);
});

test('a partial refreshed page does not discard matching selections beyond the viewport', async () => {
  const answer = Promise.withResolvers<string[]>();
  const s = session({ collectAssetSelection: async () => rows(...await answer.promise) });
  const original = rows('a.png', 'b.png', 'c.png');
  s.toggle(original, 0, false); s.toggle(original, 2, true);
  const pending = s.reconcile('r2', new Map([[original[0].path, original[0]]]), true, {}, new AbortController().signal);
  assert.deepEqual(picked(s), ['a.png', 'b.png', 'c.png']);
  assert.equal(s.snapshot().draft?.revision, 'r1', 'no write rebase before the complete filter is known');
  answer.resolve(['a.png', 'c.png', 'new.png']); await pending;
  assert.deepEqual(picked(s), ['a.png', 'c.png']);
  assert.equal(s.snapshot().draft?.revision, 'r2');
});

test('history, filter/scan teardown, revision change and clear abort collection; late responses cannot repopulate a new selection', async () => {
  for (const boundary of ['hashchange', 'popstate', 'teardown', 'catalog', 'clear'] as const) {
    const nav = new EventTarget();
    const answer = Promise.withResolvers<string[]>();
    let signal!: AbortSignal;
    const s = session({ collectAssetSelection: async (_, current) => { signal = current; return rows(...await answer.promise); } });
    const leave = watchSelectionScope(s, nav);
    const pending = s.collect({});
    if (boundary === 'teardown') leave();
    else if (boundary === 'catalog') await s.reconcile('r2', new Map(), false, {}, new AbortController().signal);
    else if (boundary === 'clear') s.clear();
    else nav.dispatchEvent(new Event(boundary));
    assert.ok(signal.aborted, boundary);
    s.enter('r2');
    s.toggle(rows('new.png'), 0, false);
    answer.resolve(['old-scan.png']);
    await pending;
    assert.deepEqual(picked(s), ['new.png'], boundary);
    leave();
  }
});

test('stale revisions and a changed href cannot write even before hashchange delivery', async () => {
  let route = '#/assets?sort=path';
  const s = session({}, () => route);
  s.toggle(rows('art/a.png'), 0, false);
  await s.perform('r2', s.snapshot().draft!, unexpected);
  assert.equal(s.snapshot().draft, null);
  assert.equal(s.snapshot().notice?.kind, 'stale');
  s.enter('r2'); s.toggle(rows('art/b.png'), 0, false);
  route = '#/assets?sort=-path';
  await s.perform('r2', s.snapshot().draft!, unexpected);
  assert.equal(s.snapshot().draft, null);
});

test('one discard submits the whole selection and retains its undo notice across refresh', async () => {
  const writes: DiscardInput[] = [];
  const response = Promise.withResolvers<CleanupApplyResult>();
  const s = session();
  const client = { discard: (payload: DiscardInput) => { writes.push(payload); return response.promise; } };
  const files = rows('draft.png', 'protected.png', 'also-protected.png');
  files[1].protect = ['used', 'approved'];
  files[2].protect = ['protected_zone'];
  s.toggle(files, 0, false); s.toggle(files, 2, true);
  const draft = s.snapshot().draft!;
  const first = s.perform(draft.revision, draft, () => discardObjects(client, { paths: [...draft.paths] }));
  await s.perform('r1', draft, unexpected);
  s.clear();
  await s.reconcile('r2', new Map(), false, {}, new AbortController().signal);
  assert.deepEqual(writes, [{ paths: files.map(row => row.path) }]);
  response.resolve({ batch: { id: 'tr-one', created_at: '', reason: '', bytes: 3, restored: [],
    items: files.map(row => ({ path: row.path, size: 1, sha256: '', git: null, sidecars: [], acknowledged_reasons: [] })) }, skipped: [] });
  const notice = await first;
  assert.equal(notice?.message, '已移到回收區 3 件');
  assert.equal(notice?.queueHref, '#/cleanup?batch=tr-one');
  assert.equal(notice?.undoable, true);
  await s.reconcile('r2', new Map(), false, {}, new AbortController().signal);
  assert.equal(s.snapshot().draft, null);
});

test('409 discards the selection and its anchor; refreshing the revision never replays the write', async () => {
  let calls = 0;
  const s = session();
  const write = async () => { calls++; throw new RequestError(409, 'conflict', 'revision changed'); };
  s.toggle(rows('old.png'), 0, false);
  const old = s.snapshot().draft!;
  await assert.rejects(s.perform('r1', old, write), { status: 409 });
  assert.equal(s.snapshot().draft, null);
  assert.equal(s.snapshot().notice?.kind, 'stale');
  await s.reconcile('r2', new Map(), false, {}, new AbortController().signal); await s.perform('r2', old, write);
  s.enter('r2'); await s.perform('r2', old, write);
  assert.deepEqual(picked(s), []);
  assert.equal(calls, 1);
});
