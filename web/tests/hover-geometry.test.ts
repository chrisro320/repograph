import assert from 'node:assert/strict';
import test from 'node:test';
import { mediaFrame } from '../src/shared/hoverGeometry';

const box = { left: 640, top: 460, width: 160, height: 100 };

test('centered previews enlarge around the thumbnail rather than the viewport', () => {
  const frame = mediaFrame(box, 1200, 900, 'center', 1.5);
  assert.equal(frame.x + frame.width / 2, 720);
  assert.equal(frame.y + frame.height / 2, 510);
  assert.ok(frame.width > box.width && frame.height > box.height);
});

test('comparison keeps the thumbnail visible and flips near the top edge', () => {
  const top = mediaFrame(box, 1200, 900, 'above', 1);
  assert.equal(top.y + top.height, box.top - 8);
  const low = mediaFrame({ ...box, top: 12 }, 1200, 900, 'above', 1);
  assert.equal(low.y, 12 + box.height + 8);
});

test('search hugs the thumbnail and flips left only when needed', () => {
  const thumb = { left: 32, top: 210, width: 36, height: 36 };
  const right = mediaFrame(thumb, 320, 600, 'beside', 1);
  assert.equal(right.x, 76);
  assert.equal(right.y + right.height / 2, 228);
  const left = mediaFrame({ ...thumb, left: 270 }, 320, 600, 'beside', 1);
  assert.equal(left.x + left.width, 262);
});

test('frames stay within viewport gutters for wide, tall and clipped sources', () => {
  for (const placement of ['center', 'above', 'beside'] as const) {
    for (const ratio of [.1, .75, 1, 1.78, 6]) {
      for (const left of [-40, 85, 275]) for (const top of [-45, 120, 330]) {
        const frame = mediaFrame({ ...box, top, left }, 340, 390, placement, ratio);
        assert.ok(frame.x >= 12 && frame.x + frame.width <= 328);
        assert.ok(frame.y >= 12 && frame.y + frame.height <= 378);
      }
    }
  }
});
