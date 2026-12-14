import assert from 'node:assert/strict';
import test from 'node:test';
import type { AssetItem, CoverageCounts, DocSummary, SetSummary, Taxonomy } from '@contract';
import { api as http } from '../src/api/fetch';
import { captionHeight, columnCount, plateHeight, stableColumns, wallLayout } from '../src/features/assets/galleryLayout';
import { assetRow, decide, docRow } from '../src/features/assets/inboxItems';
import { pendingRoundEntry } from '../src/features/assets/inboxRound';
import type { ReviewRound } from '../src/features/assets/inboxRound';
import { inboxCounts } from '../src/shared/inboxCounts';

const count: CoverageCounts = { total: 51, none: 20, suggested_sets: 2, suggested: 19, needs_vision: 7, agent: 0, human: 10, rule: 21, set: 0 };
const taxonomy: Taxonomy = { assets: [], docs: [], tags: [], guide: false, max_leaf: null, counts: { assets: count, docs: { ...count, suggested: 3 } } };
const categories = new Map([['a', [{ id: 'a', label: '建築' }]]]);
const suggestion = { category: 'a', tags: ['館藏'], needs_vision: false, maturity: 'settled' as const, reason: '文件提及沿革', confidence: .8, at: '', by: '', sha256: null };
const asset: AssetItem = { path: 'media/front.png', name: 'front.png', kind: 'image', size: 1000, ext: 'png', mtime: '', width: 100, height: 200, status: 'in_review', content_changed: false,
  category: null, category_source: null, category_unknown: false, suggestion, unit: null, zone: null, set: null, tags: [], cleanup: null, inbound: 0, fields: {}, protect: [], has_provenance: false, dup_group: null };
const set: SetSummary = { id: 'set-00000001', title: '塔樓四面', state: 'proposed', category: null, cover: asset.path, size: 4, kinds: ['image'], reason: '同一座塔樓', confidence: .9, by: '', updated_at: '', created_at: '', note: '' };
const sets = new Map([[set.id, set]]);

test('header count uses collapsed proposals, pending documents and actual review files only', () => {
  assert.deepEqual(inboxCounts(taxonomy, 6), { assets: 2, docs: 3, review: 6, total: 11 });
});
test('group proposal describes the set itself, not a possibly contradictory suggestion on its cover', () => {
  const cover = { ...asset, set: { id: set.id, title: set.title, state: set.state, size: 4, previews: [], kinds: set.kinds, role: 'render' as const } };
  const row = assetRow(cover, 'assets', categories, sets)!;
  assert.deepEqual([row.kind, row.id, row.title, row.context, row.reason], ['set', set.id, set.title, '4 件一組', set.reason]);
  assert.ok(!row.context.includes('建築'));
  assert.equal(assetRow(cover, 'review', categories, sets)?.id, cover.path);
  assert.equal(assetRow(cover, 'assets', categories, new Map()), null);
  assert.equal(assetRow(asset, 'assets', categories, sets)?.context, '建築 · 定案 · 館藏');
});
test('document suggestions keep maturity and category, then disappear after processing', () => {
  const doc: DocSummary = { path: '訪談.md', title: '訪談', mtime: '', size: 123, zone: null, category: null, category_source: null, category_unknown: false,
    unit: null, excerpt: '訪談紀要', headings: 1, broken: 0, outbound: 0, maturity: null, maturity_source: null, suggestion };
  assert.equal(docRow(doc, categories)?.context, '建築 · 定案 · 館藏');
  assert.equal(docRow({ ...doc, suggestion: null }, categories), null);
});
test('one-click decisions carry the visible revision; skipped suggestions never report success', async t => {
  const requests: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (address: string, init: RequestInit) => {
    const url = new URL(address, 'http://localhost');
    requests.push([url.pathname, new Headers(init.headers).get('If-Match'), init.body ? JSON.parse(String(init.body)) : null]);
    return Response.json({ revision: 'r2', item: { skipped: [{ path: asset.path, reason: 'no_suggestion' }] } });
  });
  const review = assetRow(asset, 'review', categories, sets)!;
  await decide(http, review, 'accept', 'r1'); await decide(http, review, 'dismiss', 'r2');
  await decide(http, { ...review, kind: 'set', id: set.id }, 'accept', 'r3');
  await assert.rejects(decide(http, { ...review, kind: 'suggestion' }, 'dismiss', 'r4'), /已沒有/);
  assert.deepEqual(requests, [['/api/catalog/asset', 'r1', { status: 'approved' }], ['/api/catalog/asset', 'r2', { status: 'rejected' }],
    ['/api/set/confirm', 'r3', {}], ['/api/suggestions/dismiss', 'r4', { paths: [asset.path] }]]);
});
test('three densities use increasing cell sizes; masonry follows each original aspect while standard cards align', () => {
  assert.deepEqual((['large', 'medium', 'small'] as const).map(d => columnCount(1220, d)), [3, 4, 6]);
  assert.equal(columnCount(120, 'large'), 1);
  assert.equal(plateHeight(202, 1.65, 'grid', 1000), plateHeight(202, 1.65, 'grid', 1500));
  assert.equal(plateHeight(202, 1.65, 'masonry', 1500), 300 + captionHeight + 2);
  assert.equal(plateHeight(202, 1.65, 'masonry', 0), plateHeight(202, 1.65, 'grid'));
});

test('masonry keeps left-to-right reading order across minor height differences while still balancing tall columns', () => {
  const ratios = [1153, 1157, 1077, 1067, 1038, 1038, 1038, 1038, 1038, 1038, 1153, 1157, 1077, 1067];
  const widths = [236, 230, 208, 208, 208, 208, 208, 208, 208, 208, 236, 230, 208, 208];
  const icons = wallLayout({ width: 1520, density: 'medium', arrange: 'masonry', aspect: 1.65, count: ratios.length, ratios, widths, pixelRatio: 1 });
  assert.equal(icons.rowCapacity, 9);
  assert.deepEqual(icons.cells.slice(9).map(cell => Math.round(cell.x)), icons.cells.slice(0, 5).map(cell => Math.round(cell.x)));

  const tallFirst = wallLayout({
    width: 1000,
    density: 'medium',
    arrange: 'masonry',
    aspect: 1.65,
    count: 6,
    ratios: [2200, 600, 600, 600, 600, 600],
    widths: [1000, 1000, 1000, 1000, 1000, 1000],
    pixelRatio: 1,
  });
  assert.equal(tallFirst.cells[3].x, tallFirst.cells[1].x);
  assert.equal(tallFirst.cells[4].x, tallFirst.cells[2].x);
  assert.equal(tallFirst.cells[5].x, tallFirst.cells[1].x);

  const mixed = wallLayout({
    width: 1520,
    density: 'medium',
    arrange: 'masonry',
    aspect: 1.65,
    count: 10,
    ratios: [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 600, 1000],
    widths: [208, 208, 208, 208, 208, 208, 208, 208, 1376, 208],
    pixelRatio: 1,
  });
  const tracks = mixed.cells.slice(0, 8).map(cell => cell.x).concat(mixed.cells[9].x);
  for (const cell of mixed.cells) assert.ok(tracks.some(track => Math.abs(cell.x - track) < 0.01));
  assert.equal(mixed.cells[9].y, 0);
});

test('resizing within one column count keeps every card in the same lane and reading order', () => {
  const ratios = Array.from({ length: 24 }, (_, i) => [460, 792, 625, 397, 1000, 1333, 750][i % 7]);
  const widths = Array.from({ length: 24 }, (_, i) => [1152, 960, 1440, 1400, 512, 768, 1024][i % 7]);
  const lanesAt = (width: number) => wallLayout({ width, density: 'medium', arrange: 'masonry', aspect: 1.65, count: ratios.length, ratios, widths, pixelRatio: 1 })
    .cells.map(cell => cell.lane);
  const reference = new Map<number, number[]>();
  for (let width = 760; width <= 1500; width++) {
    const columns = columnCount(width, 'medium');
    const lanes = lanesAt(width);
    if (!reference.has(columns)) reference.set(columns, lanes);
    assert.deepEqual(lanes, reference.get(columns), `width ${width}`);
  }
});

test('column count holds near a boundary instead of flipping back and forth', () => {
  const boundary = 4 * (240 + 14) - 14;
  assert.equal(columnCount(boundary, 'medium'), 4);
  assert.equal(columnCount(boundary - 1, 'medium'), 3);
  assert.equal(stableColumns(4, boundary - 10, 'medium'), 4);
  assert.equal(stableColumns(3, boundary + 10, 'medium'), 3);
  assert.equal(stableColumns(4, boundary - 20, 'medium'), 3);
  assert.equal(stableColumns(3, boundary + 20, 'medium'), 4);
  assert.equal(stableColumns(null, boundary - 1, 'medium'), 3);
  assert.equal(stableColumns(1, boundary + 10, 'medium'), 4);
  assert.equal(stableColumns(6, boundary - 10, 'medium'), 3);
});

test('a review round wraps in both directions, skips finished entries, and does not repeat the same item', () => {
  const entries = ['draft.png', 'pose.png', 'cover.png', 'detail.png'].map(path => ({ path, id: path, kind: 'suggestion' as const }));
  const round: ReviewRound = { scope: 'assets|character', kind: 'suggestion', entries, completed: new Set(['pose.png']) };
  assert.equal(pendingRoundEntry(round, 'draft.png', 1)?.path, 'cover.png');
  assert.equal(pendingRoundEntry(round, 'detail.png', 1), null);
  assert.equal(pendingRoundEntry(round, 'detail.png', 1, true)?.path, 'draft.png');
  assert.equal(pendingRoundEntry(round, 'draft.png', -1, true)?.path, 'detail.png');
  assert.equal(pendingRoundEntry({ ...round, completed: new Set(['detail.png', 'pose.png']) }, 'draft.png', -1, true)?.path, 'cover.png');
  assert.equal(pendingRoundEntry({ ...round, completed: new Set(['draft.png', 'pose.png', 'cover.png']) }, 'detail.png', 1, true), null);
});
