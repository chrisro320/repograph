import assert from 'node:assert/strict';
import test from 'node:test';
import { coverFlightKeyframes, flightCanvasSize, flightKeyframes, intersectRect, renderedImageRect, stageImageRect, visibleCoverage } from '../src/shared/sharedMediaGeometry.ts';

test('renderedImageRect computes exact painted bounds for contain, cover, fill and scale-down', () => {
  const box = { left: 100, top: 50, width: 300, height: 200 };
  const tall = renderedImageRect(box, 100, 200, 'contain');
  assert.deepEqual(tall, { left: 200, top: 50, width: 100, height: 200 });

  const wide = renderedImageRect(box, 600, 200, 'contain');
  assert.deepEqual(wide, { left: 100, top: 100, width: 300, height: 100 });

  assert.deepEqual(renderedImageRect(box, 100, 200, 'cover'), box);
  assert.deepEqual(renderedImageRect(box, 100, 200, 'fill'), box);

  const small = renderedImageRect(box, 80, 60, 'scale-down');
  assert.deepEqual(small, { left: 210, top: 120, width: 80, height: 60 });

  assert.deepEqual(renderedImageRect(box, 0, 100, 'contain'), box);
});

test('intersectRect and visibleCoverage accurately measure viewport clipping', () => {
  const viewport = { left: 0, top: 0, width: 1600, height: 1000 };
  assert.equal(visibleCoverage({ left: 100, top: 100, width: 200, height: 200 }, viewport), 1);
  assert.equal(visibleCoverage({ left: 100, top: -150, width: 200, height: 200 }, viewport), 0.25);
  assert.equal(visibleCoverage({ left: 100, top: -50, width: 200, height: 200 }, viewport), 0.75);
  assert.equal(visibleCoverage({ left: 100, top: 1100, width: 200, height: 200 }, viewport), 0);
  assert.equal(intersectRect({ left: 0, top: 0, width: 10, height: 10 }, { left: 20, top: 0, width: 10, height: 10 }), null);
});

test('flightKeyframes maps center translation, scale ratio and border radius between source and destination', () => {
  const from = { left: 100, top: 200, width: 200, height: 150 };
  const to = { left: 400, top: 100, width: 800, height: 600 };
  const [start, end] = flightKeyframes(from, to, '10px', '0px');
  assert.equal(start.transform, 'translate(-600px, -125px) scale(0.25, 0.25)');
  assert.equal(start.borderRadius, '10px');
  assert.equal(end.transform, 'translate(0px, 0px) scale(1, 1)');
  assert.equal(end.borderRadius, '0px');
});

test('stageImageRect computes destination rect from intrinsic size or source fallback', () => {
  const stageBox = { left: 48, top: 80, width: 1000, height: 700 };
  assert.deepEqual(
    stageImageRect(stageBox, { width: 1600, height: 800 }, 320, 161),
    { left: 48, top: 180, width: 1000, height: 500 },
  );
  assert.deepEqual(
    stageImageRect(stageBox, { width: null, height: null }, 320, 320),
    { left: 198, top: 80, width: 700, height: 700 },
  );
  assert.equal(stageImageRect({ left: 0, top: 0, width: 2, height: 2 }, { width: 100, height: 100 }, 100, 100), null);
});

test('flightCanvasSize bounds bitmap buffer by larger flight rect and caps dpr at 2', () => {
  const card = { left: 0, top: 0, width: 300, height: 200 };
  const stage = { left: 100, top: 100, width: 1000, height: 700 };
  assert.deepEqual(flightCanvasSize(4000, 2000, card, stage, 1), { width: 1000, height: 500 });
  assert.deepEqual(flightCanvasSize(4000, 2000, stage, card, 1), { width: 1000, height: 500 });
  assert.deepEqual(flightCanvasSize(4000, 2000, card, stage, 3), { width: 2000, height: 1000 });
  assert.deepEqual(flightCanvasSize(320, 240, card, stage, 2), { width: 320, height: 240 });
});

test('coverFlightKeyframes preserves uniform scale and clip-path crop in both open and close directions', () => {
  const thumb = { left: 1000, top: 100, width: 100, height: 100 };
  const stage = { left: 200, top: 100, width: 800, height: 400 };
  const [openStart, openEnd] = coverFlightKeyframes(thumb, stage, '8px', '0px', 'open');
  assert.equal(openStart.transform, 'translate(450px, -150px) scale(0.25, 0.25)');
  assert.equal(openStart.clipPath, 'inset(0px 200px round 32px)');
  assert.equal(openEnd.transform, 'translate(0px, 0px) scale(1, 1)');
  assert.equal(openEnd.clipPath, 'inset(0px 0px round 0px)');
  const [closeStart, closeEnd] = coverFlightKeyframes(thumb, stage, '8px', '0px', 'close');
  assert.deepEqual(closeStart, openEnd);
  assert.deepEqual(closeEnd, openStart);
});
