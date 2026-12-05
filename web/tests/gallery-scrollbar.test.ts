import { strict as assert } from 'node:assert';
import test from 'node:test';
import { scrollTopForDrag } from '../src/features/assets/GalleryScrollbar';

test('dragging to or past the end of the gallery track reaches the maximum scroll offset', () => {
  const range = 900;
  const travel = 300;
  const start = 150;
  const toEnd = travel - (start / range) * travel;
  assert.equal(scrollTopForDrag(start, toEnd, range, travel), range);
  assert.equal(scrollTopForDrag(start, toEnd + 40, range, travel), range);
  assert.equal(scrollTopForDrag(start, -60, range, travel), 0);
});
