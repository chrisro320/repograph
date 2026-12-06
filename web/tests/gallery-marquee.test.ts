import assert from 'node:assert/strict';
import { test } from 'node:test';
import { edgeVelocity, intersectsMarquee, marqueeBounds, marqueeItems } from '../src/features/assets/wallMarquee';

const cells = [
  { x: 0, y: 0, width: 100, height: 210 }, { x: 115, y: 0, width: 100, height: 90 },
  { x: 115, y: 105, width: 100, height: 120 }, { x: 0, y: 225, width: 100, height: 80 },
  { x: 115, y: 240, width: 100, height: 90 },
];

test('a backwards drag intersects a tall card and its lower neighbour without selecting a card across a gap', () => {
  const area = marqueeBounds(180, 180, 95, 105);
  assert.deepEqual(cells.map(cell => intersectsMarquee(area, cell)), [true, false, true, false, false]);
  assert.equal(cells.some(cell => intersectsMarquee(marqueeBounds(100, 95, 115, 105), cell)), false);
});

test('selection includes offscreen files, fetches only missing covered pages, and excludes trailing planned cards', async () => {
  const requested: number[] = [];
  const picked = await marqueeItems(marqueeBounds(200, 900, 95, 95), cells, 4, 2,
    index => index < 2 ? ['a', 'b'] : undefined, async offset => { requested.push(offset); return ['c', 'd']; }, new AbortController().signal);
  assert.deepEqual(picked, ['a', 'c', 'd']);
  assert.deepEqual(requested, [2]);
});

test('a missing file in a covered page fails the whole selection', async () => {
  await assert.rejects(marqueeItems(marqueeBounds(0, 0, 300, 900), cells, 4, 2,
    () => undefined, async offset => offset ? ['c'] : ['a', 'b'], new AbortController().signal), /重新框選/);
});

test('edge scrolling accelerates towards either edge and caps outside the viewport', () => {
  assert.equal(edgeVelocity(260, 100, 500), 0);
  assert.ok(edgeVelocity(110, 100, 500) < edgeVelocity(145, 100, 500));
  assert.equal(edgeVelocity(110, 100, 500), -edgeVelocity(490, 100, 500));
  assert.equal(edgeVelocity(500, 100, 500), edgeVelocity(900, 100, 500));
});
