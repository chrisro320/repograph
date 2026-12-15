import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { AssetItem, AssetPage, CleanupPlan, JobState, Meta, TrashBatch, TrashList } from '@contract';
import { planning } from '../mock/planning';
import { createApiState } from '../src/api/cache';
import { RequestError } from '../src/api/client';
import { api as http } from '../src/api/fetch';

const path = 'frames/test.png', sha256 = 'a'.repeat(64);
const move = { items: [{ path, sha256 }], reason: '淘汰草稿' };
const batch: TrashBatch = { id: 'tr-20261203-120000-abcd', created_at: '2026-12-03T12:00:00Z', reason: move.reason,
  items: [{ path, sha256, size: 1, git: 'tracked', sidecars: [] }], restored: [], bytes: 1 };
const empty: CleanupPlan = { items: [], bytes: 0, protected: 0 };
const marked: CleanupPlan = { items: [{ ...batch.items[0], kind: 'image', risk: 'safe', zone: null,
  role: null, reasons: [], notes: [], duplicates: [] }], bytes: 1, protected: 0 };
const asset: AssetItem = { path, name: 'test.png', kind: 'image', ext: 'png', size: 1, mtime: batch.created_at,
  width: null, height: null, zone: null, status: 'unreviewed', content_changed: false, category: null, tags: [], cleanup: null,
  inbound: 0, dup_group: null, has_provenance: false, protect: [], category_unknown: false, category_source: null, fields: {}, suggestion: null, unit: null, set: null };
function meta(scan: JobState, hygiene: JobState, version = 1): Meta {
  return { version: '1', build_commit: null, build_dirty: null, build_date: '2026-12-03',
    repo_root: '/test', repo_name: 'test', project_name: 'test', read_only: false, config_source: 'inferred',
    config_path: null, catalog_path: '/catalog', catalog_writable: true, taxonomy_editable: false, judge: false, cache_dir: '/cache', git_available: true, packs: [], set_roles: [], review_fields: [], reference_patterns: [],
    catalog_version: 0, catalog_revision: 'empty',
    planning,
    composition: version ? { files: 1, media: 1, docs: 0, code: 0 } : null,
    watch: { state: 'active', error: null, since: null }, checks: { running: false, finished: 0, plugins: [] }, extracts: { running: false, finished: 0, plugins: [] }, panels: [], previewers: [], file_actions: [], importers: [],
    scan: { state: scan, version, carried: 0, files: 1, bytes: 1, duration_ms: null, completed_at: version ? batch.created_at : null, error: null }, hygiene: { state: hygiene, done: 0, total: 1, error: null } };
}
function deferredReads<T>() {
  const calls: (PromiseWithResolvers<T> & { signal: AbortSignal })[] = [];
  return { calls, get(signal?: AbortSignal) {
    assert.ok(signal instanceof AbortSignal);
    const read = Promise.withResolvers<T>();
    calls.push({ ...read, signal });
    return read.promise;
  } };
}

test('bulk success, conflict and 422 each refresh mounted basket, gallery and detail, not trash; discarded GETs never win', async t => {
  let revision = '1', inBasket = false, protectedNow = false, writes = 0, trashGets = 0, delayPlan = false;
  const delayed = deferredReads<CleanupPlan>();
  const current = (): AssetItem => ({ ...asset, cleanup: inBasket ? 'to_clean' : null, protect: protectedNow ? ['used'] : [] });
  const state = createApiState({ ...http,
    assets: async () => ({ total: 1, offset: 0, items: [current()] }),
    asset: async () => ({ ...current(), meta: null, refs: [], duplicates: [], git_last: null }),
    planned: async () => ({ revision, items: [] }),
    cleanupPlan: async signal => delayPlan ? delayed.get(signal) : inBasket ? marked : empty,
    trash: async () => { trashGets++; return { batches: [], bytes: 0 }; },
    patchAssets: async (_input, base) => {
      writes++;
      if (base !== revision) throw new RequestError(409, 'conflict', '圖錄已變更');
      inBasket = true; revision = '2';
      return { revision, item: { updated: [path], rejected: [] } };
    },
    patchAsset: async () => { writes++; throw new RequestError(422, 'protected', '受保護：正式內容引用'); },
  });
  const basket = state.read('cleanupPlan', []), gallery = state.assetPage({ limit: 120 }), detail = state.read('asset', [path]);
  const trash = state.read('trash', []), plans = state.read('planned', []);
  for (const reader of [plans, gallery, detail, basket, trash]) t.after(reader.subscribe(() => {}));
  await settle();
  delayPlan = true; void basket.refetch(); delayPlan = false;
  const patch = { paths: [path], patch: { cleanup: 'to_clean' as const } };
  assert.deepEqual(await state.api.patchAssets(patch, '1'), { revision: '2', item: { updated: [path], rejected: [] } });
  assert.ok(delayed.calls[0].signal.aborted);
  delayed.calls[0].resolve(empty);
  await settle();
  assert.equal(basket.getCurrentResult().data, marked);
  assert.equal(detail.getCurrentResult().data?.cleanup, 'to_clean');
  assert.equal(gallery.getCurrentResult().data?.items[0].cleanup, 'to_clean');
  assert.equal(plans.getCurrentResult().data?.revision, '2');
  revision = '3'; inBasket = false;
  await assert.rejects(state.api.patchAssets(patch, '2'), { status: 409 });
  await settle();
  assert.equal(basket.getCurrentResult().data, empty);
  assert.equal(detail.getCurrentResult().data?.cleanup, null);
  assert.equal(gallery.getCurrentResult().data?.items[0].cleanup, null);
  assert.equal(plans.getCurrentResult().data?.revision, '3');
  protectedNow = true;
  await assert.rejects(state.api.patchAsset(path, patch.patch, '3'), { status: 422 });
  await settle();
  assert.deepEqual(detail.getCurrentResult().data?.protect, ['used']);
  assert.deepEqual(gallery.getCurrentResult().data?.items[0].protect, ['used']);
  assert.equal(trashGets, 1); assert.equal(writes, 3);
});

test('apply and restore replace the scan exactly once, without posting rescan; fresh meta restarts hygiene polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const metaReads = deferredReads<Meta>(), oldPage = deferredReads<AssetPage>();
  let moved = false, blockGallery = false, posts = 0, assetGets = 0;
  const state = createApiState({ ...http, meta: metaReads.get,
    rescan: async () => { posts++; return meta('running', 'pending'); },
    assets: async (_query, signal) => {
      assetGets++;
      return blockGallery ? oldPage.get(signal) : { offset: 0, total: moved ? 0 : 1, items: moved ? [] : [asset] };
    },
    cleanupPlan: async () => moved ? empty : marked,
    trash: async () => ({ batches: moved ? [batch] : [], bytes: moved ? 1 : 0 }),
    applyCleanup: async () => { moved = true; return { batch, skipped: [] }; },
    restoreTrash: async () => { moved = false; return { restored: [path], skipped: [] }; },
  });
  t.after(state.scan.subscribe(() => {}));
  const initial = meta('ready', 'ready'); metaReads.calls[0].resolve(initial); await settle();
  const gallery = state.assetPage({ limit: 120 }), plan = state.read('cleanupPlan', []), trash = state.read('trash', []);
  for (const reader of [gallery, plan, trash]) t.after(reader.subscribe(() => {}));
  await settle();
  assert.equal(gallery.getCurrentResult().data?.items[0].path, path);
  blockGallery = true; void gallery.refetch(); blockGallery = false;
  state.scan.refresh();
  const applying = state.api.applyCleanup(move); await settle();
  assert.equal(state.scan.getSnapshot().meta, initial, 'do not synthesize pending meta or tear down the screen');
  assert.ok(metaReads.calls[1].signal.aborted);
  assert.equal(gallery.getCurrentResult().data?.items[0].path, path);
  metaReads.calls[1].resolve(meta('error', 'error'));
  const first = meta('ready', 'running', 2); metaReads.calls[2].resolve(first);
  assert.equal((await applying).batch, batch); await settle();
  assert.ok(oldPage.calls[0].signal.aborted);
  oldPage.calls[0].resolve({ offset: 0, total: 1, items: [asset] }); await settle();
  assert.equal(state.scan.getSnapshot().meta, first); assert.equal(assetGets, 3);
  assert.deepEqual(gallery.getCurrentResult().data?.items, []); assert.equal(plan.getCurrentResult().data, empty);
  assert.deepEqual(trash.getCurrentResult().data?.batches, [batch]);
  t.mock.timers.tick(1000); metaReads.calls[3].resolve(meta('ready', 'ready', 2)); await settle();
  assert.equal(assetGets, 4);
  const restoring = state.api.restoreTrash({ batch_id: batch.id }); await settle();
  metaReads.calls[4].resolve(meta('running', 'ready', 3));
  assert.deepEqual(await restoring, { restored: [path], skipped: [] }); await settle();
  assert.equal(state.scan.getSnapshot().meta?.scan.version, 3);
  t.mock.timers.tick(1000); metaReads.calls[5].resolve(meta('ready', 'ready', 3)); await settle();
  assert.equal(assetGets, 5, 'acknowledging this scan is not a second change');
  assert.equal(gallery.getCurrentResult().data?.items[0].path, path); assert.equal(plan.getCurrentResult().data, marked);
  assert.deepEqual(trash.getCurrentResult().data?.batches, []); assert.equal(posts, 0);
});

test('discard and file undo each refresh the scan, while catalog-only undo does not', async t => {
  let present = true, version = 1, reads = 0, fileUndo = true;
  const state = createApiState({ ...http,
    meta: async () => { reads++; return meta('ready', 'ready', version); },
    assets: async () => ({ total: Number(present), offset: 0, items: present ? [asset] : [] }),
    trash: async () => ({ batches: present ? [] : [batch], bytes: present ? 0 : 1 }),
    discard: async input => {
      assert.deepEqual(input, { paths: [path], reason: 'test.png' });
      present = false; version++;
      return { batch, skipped: [] };
    },
    undo: async () => {
      if (fileUndo) { present = true; version++; }
      return { revision: 'empty', files: fileUndo };
    },
  });
  t.after(state.scan.retain());
  await settle();
  const gallery = state.assetPage({ limit: 120 }), trash = state.read('trash', []);
  for (const reader of [gallery, trash]) t.after(reader.subscribe(() => {}));
  await settle();
  const before = reads;
  await state.api.discard({ paths: [path], reason: 'test.png' });
  await settle();
  assert.equal(reads, before + 1);
  assert.deepEqual(gallery.getCurrentResult().data?.items, []);
  assert.deepEqual(trash.getCurrentResult().data?.batches, [batch]);
  assert.equal((await state.api.undo()).files, true);
  await settle();
  assert.equal(reads, before + 2);
  assert.equal(gallery.getCurrentResult().data?.items[0].path, path);
  assert.deepEqual(trash.getCurrentResult().data?.batches, []);
  fileUndo = false;
  assert.equal((await state.api.undo()).files, false);
  assert.equal(reads, before + 2);
});

test('purge replaces only the trash listing; a failed move never triggers a scan or retries', async t => {
  const trashGets = deferredReads<TrashList>(); let plans = 0, moves = 0, metadata = 0;
  const state = createApiState({ ...http, cleanupPlan: async () => { plans++; return empty; }, trash: trashGets.get,
    meta: async () => { metadata++; return meta('ready', 'ready'); },
    applyCleanup: async () => { moves++; throw new RequestError(403, 'read_only', '唯讀'); },
    purgeTrash: async ({ batch_id }) => ({ purged: batch_id }),
  });
  const basket = state.read('cleanupPlan', []), trash = state.read('trash', []);
  for (const reader of [basket, trash]) t.after(reader.subscribe(() => {}));
  assert.equal(moves, 0);
  await assert.rejects(state.api.applyCleanup(move), { status: 403 });
  assert.deepEqual(await state.api.purgeTrash({ batch_id: batch.id, confirm: batch.id }), { purged: batch.id });
  assert.ok(trashGets.calls[0].signal.aborted);
  trashGets.calls[1].resolve({ batches: [], bytes: 0 }); trashGets.calls[0].resolve({ batches: [batch], bytes: 1 });
  await settle();
  assert.deepEqual(trash.getCurrentResult().data, { batches: [], bytes: 0 });
  assert.equal(plans, 1); assert.equal(moves, 1); assert.equal(metadata, 0); assert.equal(state.scan.getSnapshot().meta, null);
});

test('a late explicit rescan response cannot replace post-cleanup metadata', async t => {
  const old = Promise.withResolvers<Meta>(), fresh = meta('ready', 'ready', 2); let posts = 0, reads = 0;
  const state = createApiState({ ...http, meta: async () => ++reads === 1 ? meta('ready', 'ready') : fresh,
    rescan: () => { posts++; return old.promise; }, applyCleanup: async () => ({ batch: null, skipped: [] }),
  });
  t.after(state.scan.subscribe(() => {})); await settle();
  state.scan.rescan();
  await state.api.applyCleanup(move); await settle();
  old.resolve(meta('running', 'pending')); await settle();
  assert.equal(state.scan.getSnapshot().meta, fresh);
  assert.equal(posts, 1);
});
