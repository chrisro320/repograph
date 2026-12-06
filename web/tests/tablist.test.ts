import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextTabIndex } from '../src/shared/tablist.ts';

test('horizontal tablist arrows wrap around and support Home/End', () => {
  assert.equal(nextTabIndex(0, 3, 'ArrowRight'), 1);
  assert.equal(nextTabIndex(2, 3, 'ArrowRight'), 0);
  assert.equal(nextTabIndex(0, 3, 'ArrowLeft'), 2);
  assert.equal(nextTabIndex(1, 3, 'ArrowLeft'), 0);
  assert.equal(nextTabIndex(1, 3, 'Home'), 0);
  assert.equal(nextTabIndex(0, 3, 'End'), 2);
  assert.equal(nextTabIndex(1, 3, 'ArrowDown'), null);
  assert.equal(nextTabIndex(1, 3, 'ArrowUp'), null);
});

test('vertical tablist uses ArrowUp and ArrowDown and rejects invalid bounds', () => {
  assert.equal(nextTabIndex(0, 4, 'ArrowDown', true), 1);
  assert.equal(nextTabIndex(3, 4, 'ArrowDown', true), 0);
  assert.equal(nextTabIndex(0, 4, 'ArrowUp', true), 3);
  assert.equal(nextTabIndex(1, 4, 'ArrowRight', true), null);
  assert.equal(nextTabIndex(-1, 3, 'ArrowRight'), null);
  assert.equal(nextTabIndex(0, 0, 'ArrowRight'), null);
});
