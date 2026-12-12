import assert from 'node:assert/strict';
import test from 'node:test';
import { dockFrame, mediaFrame } from '../src/shared/hoverGeometry';
import { pointerTooltip } from '../src/design/tooltipGeometry';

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

test('member docks prefer a full right side, then the roomier left side', () => {
  const group = { left: 400, top: 180, width: 560, height: 500 };
  const right = dockFrame(group, 1440, 900);
  assert.deepEqual(right, { x: 968, y: 290, width: 320, height: 280, side: 'right' });
  const left = dockFrame({ ...group, left: 700 }, 1440, 900);
  assert.deepEqual(left, { x: 372, y: 290, width: 320, height: 280, side: 'left' });
  const partial = dockFrame({ ...group, left: 220 }, 1000, 700);
  assert.deepEqual(partial, { x: 788, y: 290, width: 204, height: 280, side: 'right' });
});

test('narrow member docks choose available vertical space without covering the group', () => {
  const group = { left: 12, top: 12, width: 366, height: 520 };
  const below = dockFrame(group, 390, 720);
  assert.deepEqual(below, { x: 35, y: 540, width: 320, height: 172, side: 'below' });
  const above = dockFrame({ ...group, top: 188 }, 390, 720);
  assert.deepEqual(above, { x: 35, y: 8, width: 320, height: 172, side: 'above' });
  assert.equal(dockFrame({ ...group, height: 256 }, 390, 280), null);
});

test('member dock frames stay inside the viewport and clear the entire group', () => {
  for (const [vw, vh] of [[1440, 900], [1000, 700], [390, 720], [240, 320]]) {
    for (const width of [Math.min(560, vw - 24), Math.min(120, vw - 24)]) {
      for (const height of [Math.min(520, vh - 24), Math.min(120, vh - 24)]) {
        for (const left of [12, (vw - width) / 2, vw - width - 12]) {
          for (const top of [12, (vh - height) / 2, vh - height - 12]) {
            const group = { left, top, width, height };
            const frame = dockFrame(group, vw, vh);
            if (!frame) continue;
            assert.ok(frame.width >= 96 && frame.height >= 80);
            assert.ok(frame.x >= 8 && frame.x + frame.width <= vw - 8);
            assert.ok(frame.y >= 8 && frame.y + frame.height <= vh - 8);
            assert.ok(frame.x + frame.width <= left - 8 || frame.x >= left + width + 8 ||
              frame.y + frame.height <= top - 8 || frame.y >= top + height + 8);
            assert.deepEqual(frame, dockFrame(group, vw, vh));
          }
        }
      }
    }
  }
});

test('pointer tooltips track both axes, prefer above and flip below near the top', () => {
  const viewport = { width: 1000, height: 700 }, size = { width: 200, height: 40 };
  assert.deepEqual(pointerTooltip({ x: 500, y: 400 }, size, viewport), { x: 400, y: 352, maxHeight: 40 });
  assert.deepEqual(pointerTooltip({ x: 540, y: 430 }, size, viewport), { x: 440, y: 382, maxHeight: 40 });
  assert.deepEqual(pointerTooltip({ x: 15, y: 10 }, size, viewport), { x: 8, y: 18, maxHeight: 40 });
  assert.deepEqual(pointerTooltip({ x: 990, y: 690 }, size, viewport), { x: 792, y: 642, maxHeight: 40 });
});

test('oversized pointer tooltips use a clear side or the largest available vertical space', () => {
  assert.deepEqual(pointerTooltip({ x: 200, y: 350 }, { width: 100, height: 400 }, { width: 1000, height: 700 }),
    { x: 208, y: 150, maxHeight: 400 });
  assert.deepEqual(pointerTooltip({ x: 195, y: 360 }, { width: 370, height: 700 }, { width: 390, height: 720 }),
    { x: 10, y: 8, maxHeight: 344 });
  for (const point of [{ x: 0, y: 0 }, { x: 195, y: 360 }, { x: 389, y: 719 }]) {
    const size = { width: 370, height: 700 }, viewport = { width: 390, height: 720 };
    const frame = pointerTooltip(point, size, viewport);
    assert.ok(frame.x >= 8 && frame.x + size.width <= viewport.width - 8);
    assert.ok(frame.y >= 8 && frame.y + frame.maxHeight <= viewport.height - 8);
    assert.ok(frame.x + size.width <= point.x - 8 || frame.x >= point.x + 8 ||
      frame.y + frame.maxHeight <= point.y - 8 || frame.y >= point.y + 8);
  }
});
