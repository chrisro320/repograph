import { createHash } from 'node:crypto';
import type { TestContext } from 'node:test';
import { demoSource } from './demoFixture';

export async function openCleanup(t: TestContext, options = '') {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL(`http://mock/?mockScenario=cleanup&${options}`) });
  const transport = await import('../src/api/mock');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3000);
  return transport;
}

export const map = 'reference/pier-chart.png';
export const annotated = 'reference/pier-chart-markup.png';
export const study = 'design/studies/previews/receiver-front.jpg';
export const beacon = 'design/studies/previews/beacon-side.jpg';
export const previousBatch = 'tr-20261202-093500-4a2f';
export const mapHash = createHash('sha256').update(demoSource(map)).digest('hex');
export const annotatedHash = createHash('sha256').update(demoSource(annotated)).digest('hex');
