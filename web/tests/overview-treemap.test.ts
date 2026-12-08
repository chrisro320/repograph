import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { KindCounts, ZoneSummary } from '@contract';
import { compositionSegments, layoutTreemap, planOverviewSpace } from '../src/features/overview/treemap';

const kinds: KindCounts = { image: 0, model: 0, video: 0, audio: 0, doc: 0, code: 0, data: 0, other: 0 };
const cover = { path: 'nested/cover.png', mtime: '2026-01-01T00:00:00Z' };
function zone(id: string, bytes: number, patch: Partial<ZoneSummary> = {}): ZoneSummary {
  return { id, label: id.toUpperCase(), bytes, files: 10, kinds: { ...kinds, other: 10 }, paths: [id], role: 'production',
    agent_policy: 'read_on_demand', description: '', inferred: false, recent_files: 0, review_todo: 0, cover: null, ...patch };
}

test('squarify constructs square rows using the physical aspect, rather than slicing a fixed grid', () => {
  const items = ['a', 'b', 'c', 'd'].map(id => ({ id, weight: 1 }));
  const square = layoutTreemap(items, 1);
  assert.deepEqual(square.map(({ x, y, w, h }) => [x, y, w, h]), [[0, 0, 50, 50], [0, 50, 50, 50], [50, 0, 50, 50], [50, 50, 50, 50]]);
  assert.deepEqual(layoutTreemap(items, 4).map(t => [t.w, t.h]), items.map(() => [25, 100]));
  assert.deepEqual(layoutTreemap(items, .25).map(t => [t.w, t.h]), items.map(() => [100, 25]));
  assert.deepEqual(layoutTreemap(items, 0), square);
  assert.deepEqual(layoutTreemap([], 2), []);
});

test('weighted rectangles tile the entire surface, keep exact proportions and never intersect', () => {
  for (const ratio of [.3, 1, 1.65, 3.4, 6]) {
    for (const weights of [[17], [2, 3, 1, 811, 3, 2], Array.from({ length: 37 }, (_, i) => (i * 83) % 139 + 1)]) {
      const items = weights.map((weight, id) => Object.freeze({ id, weight }));
      const result = layoutTreemap(Object.freeze(items), ratio);
      assert.deepEqual(result, layoutTreemap(items, ratio));
      assert.deepEqual(result.map(t => t.weight), [...weights].sort((a, b) => b - a));
      const total = weights.reduce((a, b) => a + b, 0);
      let area = 0;
      result.forEach((t, i) => {
        area += t.w * t.h;
        assert.ok(t.w > 0 && t.h > 0 && t.x >= 0 && t.y >= 0 && t.x + t.w <= 100 && t.y + t.h <= 100);
        assert.ok(Math.abs(t.w * t.h - t.weight / total * 10_000) < 1e-8);
        for (const other of result.slice(i + 1)) {
          const overlapX = Math.min(t.x + t.w, other.x + other.w) - Math.max(t.x, other.x);
          const overlapY = Math.min(t.y + t.h, other.y + other.h) - Math.max(t.y, other.y);
          assert.ok(overlapX < 1e-10 || overlapY < 1e-10, `overlap between ${t.id} and ${other.id}`);
        }
      });
      assert.ok(Math.abs(area - 10_000) < 1e-8);
    }
  }
  assert.deepEqual(layoutTreemap([{ weight: 0 }, { weight: -1 }, { weight: 8 }], 2), [{ weight: 8, x: 0, y: 0, w: 100, h: 100 }]);
});

test('active weight excludes hidden zones, falls back to files and keeps an all-hidden map usable', () => {
  const transient = zone('cache', 500, { role: 'ephemeral' });
  const vendor = zone('vendor', 900, { role: 'tool', agent_policy: 'ignore_by_default' });
  const a = zone('one', 40), b = zone('two', 60);
  const normal = planOverviewSpace([a, transient, vendor, b]);
  assert.deepEqual(normal.hidden, [transient, vendor]);
  assert.deepEqual(normal.tiles.map(t => [t.id, t.share]), [['two', 60], ['one', 40]]);
  assert.equal(normal.activeBytes, 100);
  const files = planOverviewSpace([{ ...a, bytes: 0, files: 1 }, transient, { ...b, bytes: 0, files: 3 }]);
  assert.deepEqual(files.tiles.map(t => [t.weight, t.share]), [[3, 75], [1, 25]]);
  const only = planOverviewSpace([transient, vendor]);
  assert.equal(only.allHidden, true);
  assert.deepEqual(only.tiles.map(t => t.id), ['vendor', 'cache']);
  assert.equal(planOverviewSpace([zone('empty', 0, { files: 0 })]).tiles[0].weight, 1);
  assert.deepEqual(planOverviewSpace([]).tiles, []);
});

test('lenses re-rank tiles by files or recent changes while the catalog order stays by size', () => {
  const zones = [zone('big', 900, { files: 2, recent_files: 1 }), zone('many', 100, { files: 30, recent_files: 0 }), zone('busy', 50, { files: 8, recent_files: 3 })];
  const structure = planOverviewSpace(zones, 'structure');
  assert.deepEqual(structure.tiles.map(t => [t.id, t.weight]), [['many', 30], ['busy', 8], ['big', 2]]);
  assert.deepEqual(structure.active.map(z => z.id), ['big', 'many', 'busy']);
  const heat = planOverviewSpace(zones, 'heat');
  assert.deepEqual(heat.tiles.map(t => [t.id, t.share]), [['busy', 75], ['big', 25]]);
  assert.equal(heat.ranked, 2);
  assert.equal(heat.activeRecent, 4);
  assert.deepEqual(planOverviewSpace(zones.map(z => ({ ...z, recent_files: 0 })), 'heat').tiles, []);
  const crowded = [...Array.from({ length: 7 }, (_, i) => zone(`z${i}`, 100, { recent_files: 10 })), zone('tiny', 1, { recent_files: 9 })];
  assert.equal(planOverviewSpace(crowded, 'heat').tiles.at(-1)?.to, '#/overview?zones=rest&lens=heat');
});

test('classifies covers and architecture independently of smart, URL-encoded tile destinations', () => {
  const values = [
    zone('visual & mixed', 9, { kinds: { ...kinds, image: 5, model: 1, code: 4 }, cover, role: 'production' }),
    zone('manual', 8, { kinds: { ...kinds, doc: 10 } }),
    zone('tool', 7, { role: 'tool', kinds: { ...kinds, image: 8, code: 2 }, cover }),
    zone('nested', 6, { paths: ['text & data'], kinds: { ...kinds, doc: 5, other: 5 } }),
    zone('archive', 5, { kinds: { ...kinds, data: 10 }, cover }),
    zone('code-with-shot', 4, { role: 'experiment', kinds: { ...kinds, code: 6, image: 4 }, cover }),
    zone('vacant', 2, { role: 'canonical', files: 0, kinds }),
  ];
  const { tiles } = planOverviewSpace(values);
  assert.deepEqual(tiles.map(t => t.kind), ['image', 'arch-doc', 'arch-code', 'arch-doc', 'muted', 'arch-code', 'arch-doc']);
  assert.deepEqual(tiles.map(t => t.to), ['#/assets?zone=visual+%26+mixed', '#/docs', '#/assets?zone=tool',
    '#/tree?path=text+%26+data&zone=nested', '#/tree?path=archive&zone=archive',
    '#/assets?zone=code-with-shot', '#/tree?zone=vacant']);
  assert.deepEqual(tiles.map(t => t.cover), [cover, null, null, null, null, null, null]);
  assert.equal(planOverviewSpace([zone('model', 7, { kinds: { ...kinds, model: 10 } })]).tiles[0].to, '#/assets?zone=model');
  assert.equal(planOverviewSpace([zone('hidden', 7, { role: 'ephemeral', kinds: { ...kinds, image: 10 } })]).tiles[0].to,
    '#/tree?path=hidden&zone=hidden&noise=1');
  assert.equal(planOverviewSpace([zone('ignored', 7, { agent_policy: 'ignore_by_default', kinds: { ...kinds, image: 10 } })]).tiles[0].to,
    '#/tree?path=ignored&zone=ignored&noise=1');
});

test('caps substantial tiles, keeps readable remainders in-map and moves sub-4.5% slivers to hiddenRemainder', () => {
  const values = Array.from({ length: 7 }, (_, i) => zone(`z${i}`, 100));
  assert.equal(planOverviewSpace(values).remainder.length, 0);
  assert.equal(planOverviewSpace(values).tiles.length, 7);
  assert.equal(planOverviewSpace(values).hiddenRemainder, null);
  const extra = zone('tiny', 1, { kinds: { ...kinds, image: 10 }, cover });
  const { tiles, remainder, hiddenRemainder } = planOverviewSpace([...values, extra]);
  assert.equal(tiles.length, 7);
  assert.deepEqual(remainder, [values[6], extra]);
  assert.equal(hiddenRemainder, null);
  assert.deepEqual(tiles.at(-1), { id: null, label: '其餘 2 區', role: null, files: 20, bytes: 101, recent: 0, weight: 101, share: 101 / 701 * 100,
    kind: 'muted', cover: null, to: '#/overview?zones=rest' });
  const skewed = planOverviewSpace([zone('main', 754), zone('plugins', 193), zone('shots', 44), zone('t1', 6), zone('t2', 2), zone('t3', 1)]);
  assert.deepEqual(skewed.tiles.map(t => t.id), ['main', 'plugins', 'shots']);
  assert.equal(skewed.remainder.length, 3);
  assert.deepEqual(skewed.hiddenRemainder, { count: 3, files: 30, bytes: 9, recent: 0, share: 9 / 1000 * 100 });
  const threshold = planOverviewSpace([zone('a', 82), zone('b', 10), ...[3, 2, 1.5, 1, .5].map((w, i) => zone(String(i), w))]);
  assert.deepEqual(threshold.tiles.map(t => t.id), ['a', 'b', '0', null]);
  assert.equal(threshold.tiles.at(-1)?.kind, 'muted');
  assert.equal(threshold.hiddenRemainder, null);
});

test('composition counts every file kind once, excludes empty segments and uses files, not bytes', () => {
  assert.deepEqual(compositionSegments({ files: 20, bytes: 740, kinds: { image: 5, audio: 1, model: 2, video: 2, doc: 2, code: 3, data: 4, other: 1 } })
    .map(s => [s.kind, s.count, s.share]), [['media', 10, 50], ['doc', 2, 10], ['code', 3, 15], ['data', 5, 25]]);
  assert.deepEqual(compositionSegments({ files: 4, bytes: 0, kinds: { ...kinds, doc: 4 } }).map(s => s.kind), ['doc']);
  assert.deepEqual(compositionSegments({ files: 0, bytes: 0, kinds }), []);
});
