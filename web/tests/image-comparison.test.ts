import assert from 'node:assert/strict';
import test from 'node:test';
import { fitComparison, fittedView, positionComparison, sameImageSize, zoomComparison } from '../src/shared/comparisonView';

const pane = { width: 600, height: 400 };
const large = { width: 1200, height: 800 };
const small = { width: 300, height: 200 };
const pair = [large, small];

test('the differently sized images start fitted at the same actual magnification', () => {
  assert.equal(fitComparison(pane, pair), .5);
  assert.equal(fitComparison(pane, [small]), 1);
  assert.equal(sameImageSize(large, small), false);
  assert.equal(sameImageSize(large, { ...large }), true);
});

test('zooming around the pointer keeps the point under it fixed and shares one pan after swapping sides', () => {
  const zoom = zoomComparison(fittedView, pane, pair, 2, 100, -60);
  assert.deepEqual(zoom, { zoom: 1, x: -100, y: 60 });
  const pan = positionComparison(zoom, pane, [small, large], 1, 40, 15);
  assert.deepEqual(pan, { zoom: 1, x: -60, y: 75 });
  assert.deepEqual(positionComparison(pan, pane, pair, 1, 3000, -5000), { zoom: 1, x: 300, y: -200 });
});
