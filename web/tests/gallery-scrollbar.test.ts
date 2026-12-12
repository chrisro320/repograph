import { strict as assert } from 'node:assert';
import test from 'node:test';
import { scrollTopForDrag, thumbSize } from '../src/design/ScrollRail';

test('dragging to or past the end of the gallery track reaches the maximum scroll offset', () => {
  const range = 900;
  const travel = 300;
  const start = 150;
  const toEnd = travel - (start / range) * travel;
  assert.equal(scrollTopForDrag(start, toEnd, range, travel), range);
  assert.equal(scrollTopForDrag(start, toEnd + 40, range, travel), range);
  assert.equal(scrollTopForDrag(start, -60, range, travel), 0);
});

test('a short document has no handle, and the track excludes the fixed window header', () => {
  assert.equal(thumbSize(840, 0), 0);
  assert.equal(thumbSize(840, 840), 420);
  assert.equal(thumbSize(240, 24000), 30);
  assert.equal(thumbSize(25, 300), 25);
  assert.equal(scrollTopForDrag(10, 20, 300, 0), 10);
});

test('a resized rail preserves fractional grip and can reach either end', () => {
  const height = 751.5, range = 9780;
  const travel = height - thumbSize(height, range);
  const start = 0.25 * range;
  assert.equal(scrollTopForDrag(start, -travel / 4, range, travel), 0);
  assert.equal(scrollTopForDrag(start, travel, range, travel), range);
});
