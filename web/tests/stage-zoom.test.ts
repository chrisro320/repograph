import assert from 'node:assert/strict';
import test from 'node:test';
import { clampStage, closeUpZoom, fittedStage, panStage, stageZoomLimit, zoomStage } from '../src/features/review/stageZoom';
import type { StageView } from '../src/features/review/stageZoom';

const large = { pane: { width: 1000, height: 500 }, base: { width: 500, height: 500 }, natural: { width: 2000, height: 2000 } };
const small = { pane: { width: 1000, height: 500 }, base: { width: 1000, height: 500 }, natural: { width: 100, height: 50 } };
const near = (actual: StageView, expected: StageView) => {
  for (const key of ['zoom', 'x', 'y'] as const) assert.ok(Math.abs(actual[key] - expected[key]) < 1e-9, `${key}: ${actual[key]} ≠ ${expected[key]}`);
};

test('a click zooms to actual pixels or at least fills the frame', () => {
  assert.equal(closeUpZoom(large), 4);
  assert.equal(closeUpZoom(small), 2);
  assert.equal(stageZoomLimit(large), 32);
  assert.equal(stageZoomLimit(small), 4);
});

test('zooming keeps the point under the pointer still and never leaves blank edges', () => {
  const view = zoomStage(fittedStage, large, 4, 100, 50);
  near(view, { zoom: 4, x: .15, y: .075 });
  assert.ok(Math.abs(view.zoom * (100 / large.base.width - view.x) * large.base.width - 100) < 1e-9);
  near(zoomStage(fittedStage, large, 4, 200, 100), { zoom: 4, x: .25, y: .15 });
  near(clampStage({ zoom: 1.5, x: .3, y: .3 }, large), { zoom: 1.5, x: 0, y: 1 / 6 });
});

test('panning moves with the pointer and zooming out to the frame returns to the fitted view', () => {
  near(panStage({ zoom: 4, x: .15, y: .15 }, large, 100, 0), { zoom: 4, x: .1, y: .15 });
  assert.equal(panStage(fittedStage, large, 300, 300), fittedStage);
  assert.equal(zoomStage({ zoom: 4, x: .2, y: .2 }, large, .5), fittedStage);
  assert.equal(zoomStage(fittedStage, small, 99).zoom, 4);
});
