import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import type { TaxNode } from '@contract';
import { ALL_CATEGORIES, categoryMatches, categoryPath, categoryRows, indexCategories, matchingText, pickerChange, pickerKey, pickerOptions, UNCATEGORIZED } from '../src/shared/taxonomy';
import { buildCategoryPreview, shouldShowCategoryPreview, taxonomyHasVisuals } from '../src/shared/categoryPreview';

function node(id: string, label: string, children: TaxNode[] = []): TaxNode {
  return { id, label, children, count: 2, suggested: 1, note: '', oversized: false, cover: null, previews: [] };
}
const nodes = [node('building', '建築', [node('building/tower', '塔樓'), node('building/home', '民宅')]), node('props', '道具')];
const all = { id: ALL_CATEGORIES, label: '所有類別', parent: null, depth: 0 };
const shortcuts = [
  { id: UNCATEGORIZED, label: '未分類', parent: null, depth: 0 },
];
const rows = (open: string[] = [], needle = '', collapsed: string[] = []) =>
  pickerOptions(categoryRows(nodes, needle, new Set(open), new Map(collapsed.map(id => [id, false])), label => `全部「${label}」`), needle, all, shortcuts).rows;

test('label or full ID matches keep their ancestors and highlight the matching portion', () => {
  for (const needle of ['塔', 'tower']) {
    deepEqual(categoryRows(nodes, needle, new Set()).map(row => row.id), ['building', 'building/tower']);
  }
  deepEqual(matchingText('Building/Tower', 'tower'), ['Building/', 'Tower', '']);
  deepEqual(matchingText('塔樓', '塔'), ['', '塔', '樓']);
  deepEqual(categoryRows(nodes, '不存在', new Set()), []);
  equal(categoryPath(indexCategories(nodes), 'building/tower'), '建築 › 塔樓');
});

test('arrow traversal, expand/collapse, Home/End, Enter and Escape work over visible rows', () => {
  deepEqual(pickerKey('ArrowDown', rows(), ALL_CATEGORIES), { kind: 'move', id: 'building' });
  deepEqual(pickerKey('ArrowUp', rows(), 'building'), { kind: 'move', id: ALL_CATEGORIES });
  deepEqual(pickerKey('ArrowRight', rows(), 'building'), { kind: 'expand', id: 'building' });
  deepEqual(pickerKey('ArrowRight', rows(['building']), 'building'), { kind: 'move', id: '@level/building' });
  deepEqual(pickerKey('ArrowLeft', rows(['building']), 'building/tower'), { kind: 'move', id: 'building' });
  deepEqual(pickerKey('ArrowLeft', rows([], '塔'), 'building'), { kind: 'collapse', id: 'building' });
  deepEqual(rows([], '塔', ['building']).map(row => row.id), ['building']);
  deepEqual(pickerKey('Home', rows(), 'building'), { kind: 'move', id: ALL_CATEGORIES });
  deepEqual(pickerKey('End', rows(), 'building'), { kind: 'move', id: UNCATEGORIZED });
  deepEqual(pickerKey('Enter', rows(), 'building'), { kind: 'expand', id: 'building' });
  deepEqual(pickerKey(' ', rows(['building']), 'building'), { kind: 'collapse', id: 'building' });
  deepEqual(pickerKey('Enter', rows(['building']), '@level/building'), { kind: 'select', id: '@level/building' });
  deepEqual(pickerKey('Escape', rows(), 'building'), { kind: 'close' });
});

test('search arrow traversal never falls through to global shortcuts, which return when cleared', () => {
  const matches = rows([], '塔樓');
  deepEqual(matches.map(row => row.id), ['building', '@level/building', 'building/tower']);
  deepEqual(pickerKey('ArrowDown', matches, 'building/tower'), { kind: 'move', id: 'building/tower' });
  deepEqual(pickerKey('Enter', matches, 'building/tower'), { kind: 'select', id: 'building/tower' });
  deepEqual(rows([], '無符合項目'), []);
  deepEqual(rows().map(row => row.id), [ALL_CATEGORIES, 'building', 'props', UNCATEGORIZED]);
});

test('a directly matching parent can be opened to choose its own level or a child', () => {
  const closed = rows([], '建築');
  deepEqual(closed.map(row => row.id), ['building']);
  deepEqual(pickerKey('Enter', closed, 'building'), { kind: 'expand', id: 'building' });
  const open = categoryRows(nodes, '建築', new Set(), new Map([['building', true]]), label => `全部「${label}」`);
  deepEqual(open.map(row => row.id), ['building', '@level/building', 'building/tower', 'building/home']);
  equal(pickerChange(open[1]), 'building');
  equal(pickerChange(all), null);
  equal(categoryMatches('building', 'building'), true);
  equal(categoryMatches('building/tower', 'building'), true);
  equal(categoryMatches('buildings/tower', 'building'), false);
  equal(categoryMatches(null, 'building'), false);
  equal(categoryMatches(null, UNCATEGORIZED), true);
});

test('two-tier category preview shows child covers with optional direct tile for groups and up to four direct images for leaves', () => {
  const img = (path: string) => ({ path, mtime: '2026-12-07T00:00:00Z' });
  const leafTwo: TaxNode = { ...node('props/inter', '互動道具'), count: 2, cover: img('a.png'), previews: [img('a.png'), img('b.png')] };
  const leafFive: TaxNode = { ...node('props/other', '其他'), count: 5, cover: img('1.png'), previews: [img('1.png'), img('2.png'), img('3.png'), img('4.png'), img('5.png')] };
  const parent: TaxNode = { ...node('props', '道具', [leafTwo, leafFive]), count: 9, cover: img('d1.png'), previews: [img('d1.png'), img('d2.png')] };
  equal(taxonomyHasVisuals([parent]), true);
  equal(taxonomyHasVisuals([node('doc', '文件')]), false);

  const groupPlan = buildCategoryPreview(parent);
  equal(groupPlan.kind, 'group');
  if (groupPlan.kind === 'group') {
    deepEqual(groupPlan.entries.map(e => [e.id, e.label, e.count, e.direct, e.cover?.path]), [
      ['props', '本層', 2, true, 'd1.png'],
      ['props/inter', '互動道具', 2, false, 'a.png'],
      ['props/other', '其他', 5, false, '1.png'],
    ]);
  }

  const directPlan = buildCategoryPreview(parent, 'direct');
  equal(directPlan.kind, 'leaf');
  if (directPlan.kind === 'leaf') {
    deepEqual(directPlan.images.map(i => i.path), ['d1.png', 'd2.png']);
    equal(directPlan.directOnly, true);
  }

  const leafPlan = buildCategoryPreview(leafTwo);
  equal(leafPlan.kind, 'leaf');
  if (leafPlan.kind === 'leaf') deepEqual(leafPlan.images.map(i => i.path), ['a.png', 'b.png']);

  const cappedPlan = buildCategoryPreview(leafFive);
  equal(cappedPlan.kind, 'leaf');
  if (cappedPlan.kind === 'leaf') equal(cappedPlan.images.length, 4);

  const emptyLeaf = node('empty', '空類');
  equal(shouldShowCategoryPreview(buildCategoryPreview(emptyLeaf)), false);
  equal(shouldShowCategoryPreview(buildCategoryPreview({ ...emptyLeaf, note: '說明' })), true);
});
