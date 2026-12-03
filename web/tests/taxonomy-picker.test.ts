import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import type { TaxNode } from '@contract';
import { ALL_CATEGORIES, categoryMatches, categoryPath, categoryRows, indexCategories, matchingText, pickerChange, pickerKey, SUGGESTED, UNCATEGORIZED } from '../src/shared/taxonomy';

function node(id: string, label: string, children: TaxNode[] = []): TaxNode {
  return { id, label, children, count: 2, suggested: 1, note: '', oversized: false };
}
const nodes = [node('building', '建築', [node('building/tower', '塔樓'), node('building/home', '民宅')]), node('props', '道具')];
const rows = (open: string[] = [], needle = '', collapsed: string[] = []) => [
  { id: ALL_CATEGORIES, label: '所有類別', parent: null, depth: 0 },
  ...categoryRows(nodes, needle, new Set(open), new Set(collapsed)),
  { id: UNCATEGORIZED, label: '未分類', parent: null, depth: 0 },
  { id: SUGGESTED, label: '待確認建議', parent: null, depth: 0 },
];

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
  deepEqual(pickerKey('ArrowRight', rows(['building']), 'building'), { kind: 'move', id: 'building/tower' });
  deepEqual(pickerKey('ArrowLeft', rows(['building']), 'building/tower'), { kind: 'move', id: 'building' });
  deepEqual(pickerKey('ArrowLeft', rows([], '塔'), 'building'), { kind: 'collapse', id: 'building' });
  deepEqual(rows([], '塔', ['building']).map(row => row.id), ['', 'building', '_none', SUGGESTED]);
  deepEqual(pickerKey('Home', rows(), 'building'), { kind: 'move', id: ALL_CATEGORIES });
  deepEqual(pickerKey('End', rows(), 'building'), { kind: 'move', id: SUGGESTED });
  deepEqual(pickerKey('Enter', rows(), 'building'), { kind: 'select', id: 'building' });
  deepEqual(pickerKey('Escape', rows(), 'building'), { kind: 'close' });
});

test('clear emits null while selecting a parent filters only its subtree', () => {
  equal(pickerChange(ALL_CATEGORIES), null);
  equal(pickerChange('building'), 'building');
  equal(categoryMatches('building', 'building'), true);
  equal(categoryMatches('building/tower', 'building'), true);
  equal(categoryMatches('buildings/tower', 'building'), false);
  equal(categoryMatches(null, 'building'), false);
  equal(categoryMatches(null, UNCATEGORIZED), true);
});
