import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { AssetItem, AssetPage, JobState, Meta } from '@contract';
import { planning } from '../mock/planning';
import { createApiState } from '../src/api/cache';
import type { AssetQuery } from '../src/api/client';
import { api as http } from '../src/api/fetch';

const items: AssetItem[] = Array.from({ length: 623 }, (_, i) => {
  const size = 623 - i, path = `草稿/第 ${size} 張.png`;
  return { path, name: path, kind: 'image', ext: 'png', size, mtime: '2026-12-03T12:00:00Z', zone: 'art',
    width: 1, height: 1, status: 'unreviewed', content_changed: false, category: null, tags: [], cleanup: i === 502 ? 'to_clean' : null, inbound: 0,
    dup_group: null, has_provenance: false, protect: i === 505 ? ['used'] : [], category_unknown: false, category_source: null, fields: {}, suggestion: null, unit: null, set: null };
});
const query: AssetQuery = { kind: ['image'], zone: ['art', 'archive'], q: '草稿', ref: ['orphan'],
  include_noise: false, sort: '-size', limit: 120, offset: 120 };

test('select all starts at zero, preserves every filter and server order, requests <=500 at a time and no per-file details', async () => {
  const calls: (string | AssetQuery)[] = [];
  const state = createApiState({ ...http,
    planned: async signal => { assert.ok(signal); calls.push('revision'); return { revision: 'same', items: [] }; },
    assets: async (page, signal) => {
      assert.ok(signal); assert.ok(page); calls.push(page);
      const offset = page.offset!;
      return { offset, total: items.length, items: items.slice(offset, offset + page.limit!) };
    },
    asset: async () => assert.fail('not one detail request per checked path'),
    patchAssets: async () => assert.fail('enumeration does not write'),
  });
  const selected = await state.api.collectAssetSelection(query, new AbortController().signal);
  assert.deepEqual(selected, items.map(({ path, cleanup, protect, category }) => ({ path, cleanup, protect, category })));
  assert.deepEqual(calls, ['revision', { ...query, limit: 500, offset: 0 }, { ...query, limit: 500, offset: 500 }, 'revision']);
  assert.equal(query.offset, 120); assert.equal(query.limit, 120);
});

for (const change of ['scan', 'completed scan', 'hygiene', 'catalog write', 'external catalog', 'caller leaves'] as const) {
  test(`${change} across the visible 120 boundary cannot submit a stale selection, even if the old GET completes`, async t => {
    const stale = Promise.withResolvers<AssetPage>(), offsets: number[] = [];
    const controller = new AbortController(); let revision = 'before', scan: JobState = 'ready', hygiene: JobState = 'running';
    let inFlight: AbortSignal | undefined, submissions = 0, version = 1;
    const state = createApiState({ ...http,
      meta: async (): Promise<Meta> => ({ version: '1', repo_name: 'test', project_name: 'test', repo_root: '/test', read_only: false,
        catalog_path: '/catalog', config_path: null, config_source: 'inferred', cache_dir: '/cache', catalog_writable: true,
        catalog_version: revision === 'before' ? 1 : 2, catalog_revision: revision, packs: [], set_roles: [], review_fields: [], reference_patterns: [],
        planning,
        composition: { files: 121, media: 121, docs: 0, code: 0 },
        taxonomy_editable: false, judge: false,
        git_available: false, scan: { state: scan, version, carried: 0, files: 121, bytes: 121, duration_ms: null, completed_at: '2026-12-03T12:00:00Z', error: null },
        watch: { state: 'active', error: null, since: null }, checks: { running: false, finished: 0, plugins: [] }, extracts: { running: false, finished: 0, plugins: [] }, panels: [], previewers: [], file_actions: [], importers: [],
        hygiene: { state: hygiene, done: 0, total: 121, error: null } }),
      planned: async () => ({ revision, items: [] }),
      deletePlan: async () => ({ revision: revision = 'after' }),
      assets: async (page, signal) => {
        offsets.push(page!.offset!);
        if (page!.offset === 0) return { offset: 0, total: 121, items: items.slice(0, 120) };
        inFlight = signal; return stale.promise;
      },
      patchAssets: async () => { submissions++; return { revision, item: { updated: [], rejected: [] } }; },
    });
    t.after(state.scan.subscribe(() => {})); await settle();
    const attempt = state.api.collectAssetPaths(query, controller.signal).then(paths => state.api.patchAssets({ paths, patch: { cleanup: 'to_clean' } }));
    const rejected = assert.rejects(attempt, change === 'external catalog' ? /圖錄已變更/ :
      change === 'scan' ? /正在重新建立索引/ : { name: 'AbortError' });
    await settle(); assert.deepEqual(offsets, [0, 120]);
    switch (change) {
      case 'catalog write': await state.api.deletePlan('obsolete'); break;
      case 'external catalog': revision = 'after'; break;
      case 'scan': scan = 'running'; state.scan.refresh(); break;
      case 'completed scan': version++; state.scan.refresh(); break;
      case 'hygiene': hygiene = 'ready'; state.scan.refresh(); break;
      case 'caller leaves': controller.abort(); break;
    }
    await settle();
    assert.ok(inFlight); assert.equal(inFlight.aborted, change !== 'external catalog' && change !== 'scan');
    stale.resolve({ offset: 120, total: 121, items: items.slice(120, 121) });
    await rejected;
    assert.equal(submissions, 0); assert.deepEqual(offsets, [0, 120]);
    assert.equal(state.scan.getSnapshot().meta?.scan.version, change === 'completed scan' ? 2 : 1);
  });
}

test('empty, overlapping or shifted pages do not silently produce a partial selection', async () => {
  for (const next of [{ offset: 1, total: 2, items: [] }, { offset: 1, total: 2, items: [items[0]] },
    { offset: 0, total: 2, items: [items[1]] }, { offset: 1, total: 3, items: [items[1]] }]) {
    const state = createApiState({ ...http, planned: async () => ({ revision: 'r', items: [] }),
      assets: async page => page?.offset ? next : { offset: 0, total: 2, items: [items[0]] },
    });
    await assert.rejects(state.api.collectAssetPaths({}, new AbortController().signal), /篩選結果已變更/);
  }
});

test('suggestion preview is just a revision-pinned read across all pages of the active filters', async () => {
  const suggestion = { category: 'building/tower', tags: [], maturity: null, needs_vision: true, reason: '外觀相符', confidence: 0.8, by: '分類者', at: '2026-12-03T12:00:00Z', sha256: null };
  const found = items.map(item => ({ ...item, suggestion }));
  const filters = { ...query, category: ['building'], suggestion: 'building/tower', tag: ['equipment', 'pickable'] };
  const reads: AssetQuery[] = [];
  const state = createApiState({ ...http, planned: async () => ({ revision: 'current', items: [] }),
    assets: async page => {
      assert.ok(page);
      reads.push(page);
      return { total: found.length, offset: page.offset!, items: found.slice(page.offset, page.offset! + page.limit!) };
    },
    acceptSuggestions: async () => assert.fail('preview must not write'),
  });
  const preview = await state.api.collectAssetSuggestions(filters, new AbortController().signal);
  assert.equal(preview.revision, 'current');
  assert.deepEqual(preview.items, found.map(({ path }) => ({ path, suggestion, set: null })));
  assert.deepEqual(reads, [0, 500].map(offset => ({ ...filters, suggested: true, limit: 500, offset })));
});
