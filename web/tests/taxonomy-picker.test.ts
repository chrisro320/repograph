import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import type { TaxNode } from '@contract';
import { ALL_CATEGORIES, categoryMatches, categoryPath, categoryRows, indexCategories, matchingText, pickerChange, pickerKey, pickerOptions, UNCATEGORIZED } from '../src/shared/taxonomy';

function node(id: string, label: string, children: TaxNode[] = []): TaxNode {
  return { id, label, children, count: 2, suggested: 1, note: '', oversized: false, cover: null };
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
