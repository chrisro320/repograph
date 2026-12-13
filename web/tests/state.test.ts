import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AssetDetail, AssetItem, AssetMeta, AssetPage, DocList, Hygiene, JobState, Meta, Overview, PlannedList } from '@contract';
import { planning } from '../mock/planning';
import { createApiState } from '../src/api/cache';
import { RequestError } from '../src/api/client';
import { api as http } from '../src/api/fetch';
import { GallerySelection } from '../src/features/assets/gallerySelection';
import { selectPreviewFrame } from '../src/features/review/previewFrame';

function requests<T>() {
  const calls: Array<PromiseWithResolvers<T> & { signal: AbortSignal }> = [];
  return { calls, send: (signal?: AbortSignal) => {
    assert.ok(signal instanceof AbortSignal);
    const pending = Promise.withResolvers<T>();
    calls.push({ ...pending, signal });
    return pending.promise;
  } };
}

function meta(scan: JobState, hygiene: JobState, version = scan === 'ready' ? 1 : 0): Meta {
  return { version: '1', build_commit: null, build_dirty: null, build_date: '2026-12-03',
    repo_root: '/project', repo_name: 'project', project_name: 'project', read_only: false, config_source: 'inferred',
    config_path: null, catalog_path: '/catalog', catalog_writable: true, taxonomy_editable: false, judge: false, cache_dir: '/cache', git_available: false, packs: [], set_roles: [], review_fields: [], reference_patterns: [],
    catalog_version: 0, catalog_revision: 'empty',
    planning,
    composition: version ? { files: 0, media: 0, docs: 0, code: 0 } : null,
    scan: { state: scan, version, carried: 0, files: 0, bytes: 0, duration_ms: null, completed_at: version ? '2026-12-03T12:00:00Z' : null, error: null },
    watch: { state: 'active', error: null, since: null }, checks: { running: false, finished: 0, plugins: [] }, extracts: { running: false, finished: 0, plugins: [] }, panels: [], previewers: [], file_actions: [], importers: [],
    hygiene: { state: hygiene, done: 0, total: 1, error: hygiene === 'error' ? '無法雜湊' : null } };
}
function item(path: string): AssetItem {
  return { path, name: path, kind: 'image', ext: 'png', size: 1, mtime: '2026-01-01T00:00:00Z', zone: null,
    width: 1, height: 1, status: 'unreviewed', content_changed: false, category: null, tags: [], cleanup: null, inbound: 0,
    dup_group: null, has_provenance: false, protect: [], category_source: null, category_unknown: false, fields: {}, suggestion: null, unit: null, set: null };
}
function detail(path: string, revision: string): AssetDetail {
  return { ...item(path), tags: [revision], meta: null, refs: [], duplicates: [], git_last: null };
}
function page(offset: number, path: string, total = 1): AssetPage {
  return { offset, total, items: [item(path)] };
}
function overview(name: string): Overview {
  return { project: { name, description: '', key_docs: [] },
    totals: { files: 0, bytes: 0, kinds: { image: 0, model: 0, video: 0, audio: 0, doc: 0, code: 0, data: 0, other: 0 } },
    zones: [], health: { hygiene_state: 'ready', broken_refs: 0, duplicate_groups: 0, duplicate_wasted_bytes: 0,
      orphan_assets: 0, naming_violations: 0, format_mismatches: 0, bloat: [] }, git: null,
    catalog: { planned: 0, planned_fulfilled: 0, by_status: { planned: 0, draft: 0, in_review: 0, approved: 0,
      rejected: 0, archived: 0, unreviewed: 0 } } };
}
const metadata: AssetMeta = { status: 'approved', sha256: null, status_sha256: null, category: null, review_note: '', tags: [], cleanup: null,
  provenance: null, category_source: null, fields: {}, suggestion: null, updated_at: '2026-01-01T00:00:00Z' };

test('expanded preview retains the full previous frame until both target detail and image are ready', () => {
  const first = { revision: '1', asset: { ...detail('first.png', '1'), category: 'illustration' } };
  const target = { revision: '2', asset: { ...detail('target.png', '2'), category: 'icons' } };
  const firstImage = { src: '/first.png', image: {} as HTMLImageElement, fullSize: true };
  const targetImage = { src: '/target.png', image: {} as HTMLImageElement, fullSize: true };
  const frame = selectPreviewFrame(null, first, firstImage.src, firstImage);
  assert.deepEqual(frame, { snapshot: first, original: firstImage });

  assert.equal(selectPreviewFrame(frame, null, null, firstImage), frame, 'detail request cannot blank the current preview');
  assert.equal(selectPreviewFrame(frame, target, targetImage.src, firstImage), frame, 'new metadata cannot get ahead of the image');
  const updated = selectPreviewFrame(frame, target, targetImage.src, targetImage);
  assert.deepEqual(updated, { snapshot: target, original: targetImage });

  const audio = { revision: '2', asset: { ...detail('sound.ogg', '2'), kind: 'audio' as const, category: 'music' } };
  assert.deepEqual(selectPreviewFrame(updated, audio, null, targetImage), { snapshot: audio, original: null });
  const brokenOriginal = { ...targetImage, image: null, fullSize: false };
  assert.deepEqual(selectPreviewFrame(updated, target, targetImage.src, brokenOriginal), { snapshot: target, original: brokenOriginal });
});

test('catalog polls refresh mounted gallery, review and plans once; current matching selections survive', async t => {
  let version = 1;
  const gets = { gallery: 0, review: 0, planned: 0, tree: 0 };
  const receipt = Promise.withResolvers<void>();
  const state = createApiState({ ...http,
    meta: async () => ({ ...meta('ready', 'ready'), catalog_version: version, catalog_revision: String(version) }),
    planned: async () => { gets.planned++; return { revision: String(version), items: [] }; },
    asset: async path => { gets.review++; return detail(path, String(version)); },
    assets: async () => {
      gets.gallery++;
      const items = (version === 1 ? ['keep.png', 'removed.png'] : ['keep.png']).map(item);
      return { offset: 0, total: items.length, items };
    },
    tree: async () => { gets.tree++; return { path: '', children: [] }; },
    patchAsset: async () => {
      const next = ++version;
      if (next === 3) await receipt.promise;
      return { revision: String(next), item: metadata };
    },
  });
  const poll = async () => { state.scan.refresh(); await settle(); };
  t.after(state.scan.retain()); await settle();
  const wall = state.assetPage({}), plans = state.read('planned', []), review = state.review('keep.png');
  for (const reader of [wall, plans, review, state.read('tree', [''])]) t.after(reader.subscribe(() => {}));
  await settle();
  const old = wall.getCurrentResult().data!;
  const selection = new GallerySelection(state.api, () => '#/assets');
  selection.enter(old.revision); selection.toggle(old.items, 0, false); selection.toggle(old.items, 1, true);
  await poll();
  assert.deepEqual(gets, { gallery: 1, review: 1, planned: 1, tree: 1 });

  version++; await poll();
  const fresh = wall.getCurrentResult().data!;
  assert.equal(fresh.revision, plans.getCurrentResult().data?.revision);
  await selection.reconcile(fresh.revision!, new Map(fresh.items.map(i => [i.path, i])), false, {}, new AbortController().signal);
  assert.deepEqual(selection.snapshot().draft, {
    route: '#/assets', revision: '2', anchor: 'keep.png', paths: new Set(['keep.png']),
  });
  assert.deepEqual(review.getCurrentResult().data?.asset.tags, ['2']);
  await poll();
  assert.deepEqual(gets, { gallery: 2, review: 2, planned: 2, tree: 1 });

  const write = state.api.patchAsset('keep.png', { status: 'approved' }, '2');
  await poll();
  receipt.resolve(); await write; await poll();
  assert.deepEqual(gets, { gallery: 3, review: 3, planned: 3, tree: 1 });
  await state.api.patchAsset('keep.png', { status: 'approved' }, '3');
  await poll();
  assert.deepEqual(gets, { gallery: 4, review: 4, planned: 4, tree: 1 });
});

test('writes, 409s and externally observed revisions update mounted classification readers', async t => {
  let version = 1, planGets = 0, docGets = 0;
  const state = createApiState({ ...http,
    planned: async () => { planGets++; return { revision: String(version), items: [] }; },
    asset: async path => detail(path, String(version)), assets: async () => page(0, String(version)),
    overview: async () => overview(String(version)), docs: async () => {
      docGets++;
      return { docs: [{ path: 'guide.md', title: String(version), category: null, category_source: null,
        category_unknown: false, maturity: null, maturity_source: null, suggestion: null, unit: null, zone: null,
        size: 1, mtime: '2026-01-01T00:00:00Z', headings: 0, outbound: 0, broken: 0 }] };
    },
    patchAsset: async (_path, _patch, base) => {
      if (base !== String(version)) throw new RequestError(409, 'conflict', '衝突');
      return { revision: String(++version), item: metadata };
    },
  });
  const plans = state.read('planned', []), search = state.read('assets', [{ q: 'flag', limit: 8 }]);
  const screen = state.read('overview', []), asset = state.read('asset', ['a']), review = state.review('a');
  const docs = state.read('docs', []);
  for (const observer of [plans, search, screen, asset, review, docs]) t.after(observer.subscribe(() => {}));
  const check = () => {
    assert.equal(plans.getCurrentResult().data?.revision, String(version));
    assert.equal(search.getCurrentResult().data?.items[0].path, String(version));
    assert.equal(screen.getCurrentResult().data?.project.name, String(version));
    assert.deepEqual(asset.getCurrentResult().data?.tags, [String(version)]);
    assert.equal(review.getCurrentResult().data?.revision, String(version));
    assert.deepEqual(review.getCurrentResult().data?.asset.tags, [String(version)]);
    assert.equal(docs.getCurrentResult().data?.docs[0].title, String(version));
  };
  await settle(); check();
  await state.api.patchAsset('a', { status: 'approved' }, '1');
  await settle(); check();
  version = 3;
  await assert.rejects(state.api.patchAsset('a', {}, '2'), { status: 409 });
  await settle(); check();
  version = 4;
  await state.api.planned();
  await settle(); check();
  assert.equal(planGets, 4, 'each planned GET is shared and does not refetch itself');
  const refreshedDocGets = docGets;
  const another = state.read('docs', []);
  t.after(another.subscribe(() => {}));
  assert.equal(another.getCurrentResult().data, docs.getCurrentResult().data);
  assert.equal(docGets, refreshedDocGets, 'fresh document classifications are shared on a new mount');
});

test('rapid writes from one client run in order and chain revisions; an outside change still conflicts', async () => {
  let server = 'r1';
  const sent: (string | undefined)[] = [];
  const replies: PromiseWithResolvers<void>[] = [];
  const state = createApiState({ ...http,
    planned: async () => ({ revision: server, items: [] }),
    patchAsset: async (_path, _patch, base) => {
      sent.push(base);
      const reply = Promise.withResolvers<void>();
      replies.push(reply);
      await reply.promise;
      if (base !== server) throw new RequestError(409, 'conflict', '衝突');
      server = `r${Number(server.slice(1)) + 1}`;
      return { revision: server, item: metadata };
    },
  });
  await state.api.planned();
  const first = state.api.patchAsset('a.png', { status: 'approved' }, 'r1');
  const second = state.api.patchAsset('b.png', { status: 'rejected' }, 'r1');
  await settle();
  assert.deepEqual(sent, ['r1'], 'the second write waits for the first');
  replies[0].resolve();
  assert.equal((await first).revision, 'r2');
  await settle();
  assert.deepEqual(sent, ['r1', 'r2'], 'a revision this client superseded itself is sent as its newest one');
  replies[1].resolve();
  assert.equal((await second).revision, 'r3');
  server = 'r9';
  const stale = state.api.patchAsset('c.png', { status: 'approved' }, 'r3');
  await settle();
  replies[2].resolve();
  await assert.rejects(stale, { status: 409 });
  assert.equal(sent[2], 'r3', 'an outside change is never hidden');
});

test('doc conflict reloads the displayed revision and suggestion without replaying the decision', async t => {
  let revision = 'viewed';
  let docGets = 0;
  const submitted: (string | undefined)[] = [];
  const state = createApiState({ ...http, doc: async path => {
    docGets++;
    return { path, revision, title: '交付說明', markdown: '', headings: [], links: [], inbound: [], unit: null,
      category: null, category_unknown: false, category_source: null, maturity: null, maturity_source: null,
      suggestion: { category: revision, tags: [], maturity: null, needs_vision: false, reason: '', confidence: 1, by: '編輯', at: '', sha256: null } };
  }, acceptSuggestions: async (_paths, base) => {
    submitted.push(base);
    if (base !== revision) throw new RequestError(409, 'conflict', '衝突');
    return { revision, item: { accepted: [], skipped: [] } };
  } });
  const reader = state.read('doc', ['guide.md']);
  t.after(reader.subscribe(() => {}));
  await settle();
  const viewed = reader.getCurrentResult().data!;
  assert.equal(viewed.suggestion?.category, 'viewed');
  revision = 'changed';
  await assert.rejects(state.api.acceptSuggestions([viewed.path], viewed.revision), { status: 409 });
  await settle();
  const refreshed = reader.getCurrentResult().data!;
  assert.equal(refreshed.revision, 'changed');
  assert.equal(refreshed.suggestion?.category, 'changed');
  assert.equal(docGets, 2);
  assert.deepEqual(submitted, ['viewed']);
});

for (const change of ['write', 'conflict', 'external revision', 'hygiene', 'rescan'] as const) {
  test(`${change} refreshes only mounted offsets and ignores a retired response`, async t => {
    let revision = 'old', job: JobState = 'running', version = 1;
    const pages = requests<AssetPage>(), offsets: number[] = [];
    const state = createApiState({ ...http,
      assets: (query, signal) => { offsets.push(query?.offset ?? 0); return pages.send(signal); },
      planned: async () => ({ revision, items: [] }), deletePlan: async () => {
        if (change === 'conflict') throw new RequestError(409, 'conflict', '衝突');
        return { revision };
      }, meta: async () => meta('ready', job, version),
    });
    t.after(state.scan.subscribe(() => {}));
    await settle(); await state.api.planned();
    const query = { limit: 1 };
    const wall = state.assetPage(query, { layout: true }), window = state.assetWindow(query);
    const other = window.observer;
    window.setOffsets([5]);
    t.after(wall.subscribe(() => {})); t.after(other.subscribe(() => {}));
    assert.deepEqual(offsets, [0, 5], 'a jump must not fetch intervening pages');
    pages.calls[0].resolve({ ...page(0, 'old A', 10), layout: Array(10).fill(1000) });
    pages.calls[1].resolve(page(5, 'old F', 10)); await settle();
    const oldGeneration = wall.getCurrentResult().data!.generation;
    assert.equal(other.getCurrentResult()[0].data?.generation, oldGeneration);
    const late = state.assetPage(query, { offset: 8 });
    t.after(late.subscribe(() => {}));
    assert.deepEqual(offsets, [0, 5, 8]);
    revision = 'new';
    switch (change) {
      case 'write': await state.api.deletePlan('p', 'old'); break;
      case 'conflict': await assert.rejects(state.api.deletePlan('p', 'old'), { status: 409 }); break;
      case 'external revision': await state.api.planned(); break;
      case 'hygiene': job = 'ready'; state.scan.refresh(); break;
      case 'rescan': version++; state.scan.refresh(); break;
    }
    await settle();
    assert.ok(pages.calls[2].signal.aborted);
    assert.equal(wall.getCurrentResult().data?.items[0].path, 'old A');
    assert.equal(other.getCurrentResult()[0].data?.items[0].path, 'old F');
    assert.deepEqual(offsets, [0, 5, 8, 0, 5, 8]);
    pages.calls[3].resolve({ ...page(0, 'new A', 10), layout: Array(10).fill(1500) }); await settle();
    const newGeneration = wall.getCurrentResult().data!.generation;
    assert.notEqual(newGeneration, oldGeneration);
    assert.equal(other.getCurrentResult()[0].data?.generation, oldGeneration, 'a slow page belongs to its original generation');
    pages.calls[4].resolve(page(5, 'new F', 10));
    pages.calls[5].reject(new Error('未能讀取分頁'));
    pages.calls[2].resolve(page(8, 'late old I', 10)); await settle();
    assert.equal(other.getCurrentResult()[0].data?.items[0].path, 'new F');
    assert.equal(other.getCurrentResult()[0].data?.generation, newGeneration);
    assert.equal(late.getCurrentResult().data, undefined);
    assert.equal(late.getCurrentResult().isError, true);
    void late.refetch();
    assert.equal(offsets.at(-1), 8);
    pages.calls.at(-1)!.resolve(page(8, 'new I', 10)); await settle();
    assert.equal(late.getCurrentResult().data?.items[0].path, 'new I');
  });
}

test('sliding the asset window keeps shared offset requests alive and cancels removed offsets', async t => {
  const pages = requests<AssetPage>(), offsets: number[] = [];
  const state = createApiState({ ...http,
    assets: (query, signal) => { offsets.push(query?.offset ?? 0); return pages.send(signal); },
  });
  const window = state.assetWindow({ limit: 120 });
  t.after(window.observer.subscribe(() => {}));
  window.setOffsets([120, 240]);
  window.setOffsets([240, 360]);
  assert.deepEqual(offsets, [120, 240, 360]);
  assert.equal(pages.calls[0].signal.aborted, true);
  assert.equal(pages.calls[1].signal.aborted, false);
  assert.equal(window.offsetAt(0), 240);
  pages.calls[1].resolve(page(240, 'still mounted', 500)); await settle();
  assert.equal(window.observer.getCurrentResult()[0].data?.items[0].path, 'still mounted');
});

test('a review samples revision before starting fresh detail; a stale draft never gets a newer If-Match', async t => {
  const plans = requests<PlannedList>(), assets = requests<AssetDetail>();
  let sent: string | undefined;
  const state = createApiState({ ...http, planned: plans.send, asset: (_path, signal) => assets.send(signal),
    patchAsset: async (_path, _patch, base) => { sent = base; throw new RequestError(409, 'conflict', '衝突'); } });
  const raw = state.read('asset', ['a']);
  const unmountRaw = raw.subscribe(() => {});
  const prime = state.api.planned(); plans.calls[0].resolve({ revision: 'one', items: [] }); await prime;
  const oldDetail = assets.calls.at(-1)!;
  const review = state.review('a'); t.after(review.subscribe(() => {}));
  assert.equal(assets.calls.at(-1), oldDetail, 'detail must not start before the fresh planned GET');
  plans.calls[1].resolve({ revision: 'one', items: [] }); await settle();
  const fresh = assets.calls.at(-1)!;
  assert.notEqual(fresh, oldDetail, 'do not join a detail read that predates the revision');
  oldDetail.resolve(detail('a', 'old cache')); await settle();
  assert.ok(review.getCurrentResult().isPending);
  unmountRaw();
  fresh.resolve(detail('a', 'one')); await settle();
  const draftBase = review.getCurrentResult().data!;
  void review.refetch(); plans.calls[2].resolve({ revision: 'one', items: [] }); await settle();
  const stale = assets.calls.at(-1)!;
  const observed = state.api.planned(); plans.calls[3].resolve({ revision: 'two', items: [] }); await observed;
  await settle();
  assert.ok(stale.signal.aborted);
  assert.equal(review.getCurrentResult().data, draftBase, 'keep the entire old pair until the new detail exists');
  assets.calls.at(-1)!.resolve(detail('a', 'two')); await settle();
  stale.resolve(detail('a', 'one')); await settle();
  assert.deepEqual(review.getCurrentResult().data, { revision: 'two', asset: detail('a', 'two') });
  await assert.rejects(state.api.patchAsset('a', { review_note: '舊草稿' }, draftBase.revision), { status: 409 });
  assert.equal(sent, 'one');
  assert.equal(plans.calls.length, 5, '409 starts a new revision sample, without rebasing the draft');
  plans.calls[4].resolve({ revision: 'two', items: [] }); await settle();
  assets.calls.at(-1)!.resolve(detail('a', 'two')); await settle();
  const forced = state.api.asset('a');
  assets.calls.at(-1)!.resolve(detail('a', 'discovered during conflict reconciliation'));
  assert.deepEqual((await forced).tags, ['discovered during conflict reconciliation']);
});

test('only the last reader aborts an overlapping GET, including the planned GET nested in review', async () => {
  const plans = requests<PlannedList>(), docs = requests<DocList>();
  const state = createApiState({ ...http, docs: docs.send, planned: plans.send });
  const first = state.read('docs', []).subscribe(() => {}), second = state.read('docs', []).subscribe(() => {});
  first(); assert.equal(docs.calls.length, 1); assert.equal(docs.calls[0].signal.aborted, false);
  second(); assert.ok(docs.calls[0].signal.aborted);
  const review = state.review('a').subscribe(() => {}), planned = state.read('planned', []).subscribe(() => {});
  review(); assert.equal(plans.calls.length, 1); assert.equal(plans.calls[0].signal.aborted, false);
  planned(); assert.ok(plans.calls[0].signal.aborted);
  docs.calls[0].resolve({ docs: [] }); plans.calls[0].resolve({ revision: 'obsolete', items: [] }); await settle();
  assert.equal(state.read('planned', []).getCurrentResult().data, undefined);
});

test('meta polling shares one request, retries, slows down after settlement and stops on last leave', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const polls = requests<Meta>();
  const { scan } = createApiState({ ...http, meta: polls.send });
  const first = scan.subscribe(() => {}), second = scan.subscribe(() => {});
  assert.equal(polls.calls.length, 1);
  polls.calls[0].resolve(meta('running', 'pending')); await settle();
  t.mock.timers.tick(999); assert.equal(polls.calls.length, 1);
  t.mock.timers.tick(1); assert.equal(polls.calls.length, 2);
  t.mock.timers.tick(5000); scan.refresh(); assert.equal(polls.calls.length, 2);
  polls.calls[1].reject(new Error('離線')); await settle(); assert.ok(scan.getSnapshot().error);
  t.mock.timers.tick(1000); polls.calls[2].resolve(meta('ready', 'running')); await settle();
  assert.equal(scan.getSnapshot().error, null);
  t.mock.timers.tick(1000); polls.calls[3].resolve(meta('ready', 'error')); await settle();
  t.mock.timers.tick(1999); assert.equal(polls.calls.length, 4);
  t.mock.timers.tick(1); assert.equal(polls.calls.length, 5);
  polls.calls[4].resolve(meta('ready', 'error')); await settle();
  t.mock.timers.tick(3999); assert.equal(polls.calls.length, 5);
  t.mock.timers.tick(1); assert.equal(polls.calls.length, 6);
  first(); assert.equal(polls.calls[5].signal.aborted, false);
  second(); assert.ok(polls.calls[5].signal.aborted);
  polls.calls[5].resolve(meta('running', 'pending')); await settle();
  t.mock.timers.tick(5000); assert.equal(polls.calls.length, 6);
  assert.equal(scan.getSnapshot().meta?.hygiene.state, 'error');
});

test('a paused or recovering watcher polls each second even with settled jobs, then returns to idle polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ready = meta('ready', 'ready');
  const paused: Meta = { ...ready, watch: { state: 'paused', since: ready.scan.completed_at, error: '找不到要監看的路徑。' } };
  const polls = requests<Meta>();
  const { scan } = createApiState({ ...http, meta: polls.send,
    rescan: async () => ({ ...paused, watch: { ...paused.watch, state: 'recovering' } }) });
  t.after(scan.subscribe(() => {}));
  polls.calls[0].resolve(paused); await settle();
  t.mock.timers.tick(999); assert.equal(polls.calls.length, 1);
  t.mock.timers.tick(1); assert.equal(polls.calls.length, 2);
  scan.rescan(); await settle();
  assert.ok(polls.calls[1].signal.aborted);
  assert.equal(scan.getSnapshot().meta?.watch.state, 'recovering');
  t.mock.timers.tick(999); assert.equal(polls.calls.length, 2);
  t.mock.timers.tick(1); polls.calls[2].resolve(ready); await settle();
  assert.deepEqual(scan.getSnapshot().meta?.watch, ready.watch);
  t.mock.timers.tick(1999); assert.equal(polls.calls.length, 3);
  t.mock.timers.tick(1); assert.equal(polls.calls.length, 4);
});

test('manual and unseen external scans refetch mounted readers once per published version, in place', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const polls = requests<Meta>(), docs = requests<DocList>(), assets = requests<AssetPage>();
  const post = Promise.withResolvers<Meta>(); let posts = 0;
  const state = createApiState({ ...http, meta: polls.send, rescan: () => { posts++; return post.promise; },
    docs: docs.send, assets: (_query, signal) => assets.send(signal) });
  t.after(state.scan.subscribe(() => {}));
  polls.calls[0].resolve(meta('ready', 'ready')); await settle();
  const searchDocs = state.read('docs', []), searchAssets = state.read('assets', [{ q: 'ui', limit: 8 }]);
  t.after(searchDocs.subscribe(() => {})); t.after(searchAssets.subscribe(() => {}));
  t.after(state.read('assets', [{ limit: 8, q: 'ui' }]).subscribe(() => {}));
  docs.calls[0].resolve({ docs: [] }); assets.calls[0].resolve(page(0, 'old')); await settle();
  void searchDocs.refetch(); void searchAssets.refetch(); state.scan.refresh();
  state.scan.rescan(); state.scan.rescan();
  assert.equal(posts, 1); assert.ok(state.scan.getSnapshot().rescanning); assert.ok(polls.calls[1].signal.aborted);
  const returned = meta('running', 'ready', 1); post.resolve(returned); await settle();
  assert.equal(state.scan.getSnapshot().meta, returned);
  assert.equal(state.scan.getSnapshot().rescanning, false);
  assert.ok(!docs.calls[1].signal.aborted && !assets.calls[1].signal.aborted);
  const old = searchAssets.getCurrentResult().data;
  assert.equal(old?.items[0].path, 'old');
  polls.calls[1].resolve(meta('ready', 'ready', 99)); await settle();
  assert.equal(state.scan.getSnapshot().meta, returned, 'a late GET cannot undo the POST');
  t.mock.timers.tick(1000); polls.calls[2].resolve(meta('ready', 'ready', 2)); await settle();
  assert.ok(docs.calls[1].signal.aborted && assets.calls[1].signal.aborted);
  assert.equal(searchAssets.getCurrentResult().data, old);
  docs.calls[2].resolve({ docs: [] }); assets.calls[2].resolve(page(0, 'new'));
  docs.calls[1].resolve({ docs: [] }); assets.calls[1].resolve(page(0, 'late')); await settle();
  assert.equal(searchAssets.getCurrentResult().data?.items[0].path, 'new');
  t.mock.timers.tick(2000); polls.calls[3].resolve(meta('ready', 'ready', 2)); await settle();
  assert.equal(docs.calls.length, 3); assert.equal(assets.calls.length, 3);
  t.mock.timers.tick(4000); polls.calls[4].resolve(meta('ready', 'ready', 4)); await settle();
  assert.equal(docs.calls.length, 4); assert.equal(assets.calls.length, 4);
  assert.equal(searchAssets.getCurrentResult().data?.items[0].path, 'new');
  docs.calls[3].resolve({ docs: [] }); assets.calls[3].resolve(page(0, 'external')); await settle();
  assert.equal(searchAssets.getCurrentResult().data?.items[0].path, 'external');
});

test('the index loader is only rendered before the first published version', async () => {
  const css = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  try {
    const { ScanContent, ScanIndicator, WatchDetails } = await import('../src/app/Scan');
    const pane = (meta: Meta) => renderToStaticMarkup(createElement(ScanContent,
      { meta, refresh() {}, rescan() {}, error: null, title: '文件閱覽', children: '目前閱讀中的文件' }));
    assert.match(pane(meta('running', 'pending', 0)), /<progress aria-label="掃描進度"/);
    for (const state of ['running', 'ready', 'error'] as const) {
      assert.equal(pane(meta(state, 'ready', 1)), '目前閱讀中的文件');
    }
    assert.match(renderToStaticMarkup(createElement(ScanIndicator, { meta: meta('running', 'ready', 1) })), /偵測到變更，更新中…/);
    const moved = meta('ready', 'ready', 2);
    moved.scan.carried = 3;
    assert.match(renderToStaticMarkup(createElement(ScanIndicator, { meta: moved })), /已延續 3 件搬移檔案的原紀錄/);
    const details = (rescanning = false) => renderToStaticMarkup(createElement(WatchDetails, { meta: moved, rescan() {}, rescanning, error: null }));
    assert.match(details(), /<time[^>]+datetime="2026-12-03T12:00:00Z"[^>]*>\d\d:\d\d:\d\d.*<button[^>]*>立即掃描<\/button>/is);
    moved.watch = { state: 'paused', error: '監看已中斷。', since: moved.scan.completed_at };
    assert.match(details(true), /自動更新暫停.*<details><summary>查看原因<\/summary><p>監看已中斷。.*<button[^>]+disabled=""[^>]*>掃描中/s);
    moved.watch.state = 'recovering';
    assert.match(details(), /正在恢復自動更新.*立即掃描/s);
  } finally { css.deregister(); }
});

test('hygiene transitions retain partial findings, refresh ordinary assets, and publish a terminal job error', async t => {
  const reports = requests<Hygiene>(); let job: JobState = 'running', assetGets = 0;
  const state = createApiState({ ...http, meta: async () => meta('ready', job), hygiene: reports.send,
    assets: async () => { assetGets++; return page(0, job); } });
  t.after(state.scan.subscribe(() => {})); await settle();
  const health = state.read('hygiene', []), assets = state.read('assets', []);
  t.after(health.subscribe(() => {})); t.after(assets.subscribe(() => {}));
  const partial: Hygiene = { state: 'running', progress: meta('ready', job).hygiene, hotspots: [], duplicates: [],
    naming_enabled: false,
    duplicate_wasted_bytes: 0, orphans: [{ path: 'unused.png', size: 50, kind: 'image', zone: null, role: null,
      via_dir: 0, ephemeral_refs: 0, noise: false }], broken: [], naming: [], format_mismatches: [],
    ref_scope: { analysed: [], skipped: [] } };
  reports.calls[0].resolve(partial); await settle();
  job = 'error'; state.scan.refresh(); await settle();
  assert.ok(health.getCurrentResult().isFetching); assert.equal(health.getCurrentResult().data, partial);
  reports.calls[1].resolve({ ...partial, state: job, progress: meta('ready', job).hygiene }); await settle();
  assert.equal(health.getCurrentResult().data?.progress.error, '無法雜湊');
  assert.equal(assets.getCurrentResult().data?.items[0].path, 'error'); assert.equal(assetGets, 2);
});

test('a failed rescan exposes its own error without committing a generation; retry clears it', async t => {
  const error = new Error('無法重新掃描'); let fail = true;
  const state = createApiState({ ...http, meta: async () => meta('ready', 'ready'), rescan: async () => {
    if (fail) throw error;
    return meta('running', 'ready', 1);
  } });
  t.after(state.scan.subscribe(() => {})); await settle();
  const previous = state.scan.getSnapshot().meta;
  state.scan.rescan(); await settle();
  assert.deepEqual(state.scan.getSnapshot(), { meta: previous, rescanning: false, error: null, rescanError: error });
  fail = false; state.scan.rescan(); assert.equal(state.scan.getSnapshot().rescanError, null); await settle();
  assert.equal(state.scan.getSnapshot().meta?.scan.version, 1);
});

test('HTTP reads carry AbortSignal after omitted optional arguments, not in the URL', async t => {
  const urls: string[] = [], signals: Array<AbortSignal | null | undefined> = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    urls.push(url); signals.push(init.signal); return Response.json({});
  });
  const state = createApiState(http);
  const reads = [state.read('tree', ['art']), state.read('gitDiff', ['model']), state.read('assets', []), state.read('gitLog', [])];
  for (const read of reads) t.after(read.subscribe(() => {}));
  await settle();
  assert.deepEqual(urls, ['/api/tree?path=art&include_noise=0', '/api/git/diff?path=model&rev=WORKTREE', '/api/assets', '/api/git/log']);
  assert.ok(signals.every(s => s instanceof AbortSignal));
});

test('a fulfilled old GET queued for cache publication cannot win a concurrent write', async t => {
  const assets = requests<AssetPage>(), write = Promise.withResolvers<{ revision: string }>();
  const state = createApiState({ ...http, assets: (_query, signal) => assets.send(signal), deletePlan: () => write.promise });
  const reader = state.read('assets', []);
  const published: string[] = [];
  t.after(reader.subscribe(result => { if (result.data) published.push(result.data.items[0].path); }));
  const mutation = state.api.deletePlan('p');
  assets.calls[0].resolve(page(0, 'obsolete'));
  write.resolve({ revision: 'new' });
  await mutation; await settle();
  assert.deepEqual(published, []);
  assert.equal(assets.calls.length, 2);
  assets.calls[1].resolve(page(0, 'current')); await settle();
  assert.deepEqual(published, ['current']);
});

test('a prefetched review is reused without refetching until catalog invalidation clears cachedReview', async t => {
  let version = 1, plannedGets = 0, assetGets = 0;
  const state = createApiState({ ...http,
    planned: async () => { plannedGets++; return { revision: String(version), items: [] }; },
    asset: async path => { assetGets++; return detail(path, String(version)); },
    patchAsset: async () => ({ revision: String(++version), item: metadata }),
  });
  assert.equal(state.cachedReview('a.png'), undefined);
  await state.loadReview('a.png');
  assert.equal(plannedGets, 1);
  assert.equal(assetGets, 1);
  assert.equal(state.cachedReview('a.png')?.revision, '1');

  const observer = state.review('a.png');
  const unsubscribe = observer.subscribe(() => {});
  await settle();
  assert.equal(plannedGets, 1);
  assert.equal(assetGets, 1);
  assert.deepEqual(observer.getCurrentResult().data?.asset.tags, ['1']);
  unsubscribe();

  await state.api.patchAsset('a.png', { status: 'approved' }, '1');
  assert.equal(state.cachedReview('a.png'), undefined);
  await state.loadReview('a.png');
  assert.equal(plannedGets, 2);
  assert.equal(assetGets, 2);
  assert.deepEqual(state.cachedReview('a.png')?.asset.tags, ['2']);
});
