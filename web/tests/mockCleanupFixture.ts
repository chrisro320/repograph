import type { TestContext } from 'node:test';

// Each scenario test file gets its own Node module realm, just like a fresh browser page.
export async function openCleanup(t: TestContext, options = '') {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL(`http://mock/?mockScenario=cleanup&${options}`) });
  const transport = await import('../src/api/mock');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3000);
  return transport;
}

export const map = 'ref/wc3-zombie-island/map_blp.png';
export const annotated = 'ref/wc3-zombie-island/map_blp_annotated.png';
export const study = 'art-lab/buildings-v1/previews/barracks-d1.jpg';
export const beacon = 'art-lab/buildings-v1/previews/beacon-d2.jpg';
export const previousBatch = 'tr-20261202-093500-4a2f';
// sha256sum of the original PNGs in the read-only source, NOT the retained WebP thumbnails.
export const mapHash = '2bfb09e5177dab269ec2255353ce241f13b1b55cf5b37e5f0d8b8f02299b4a9c';
export const annotatedHash = 'fac43bbead5f5f13ad56786dd7e75c2fd6ddc2bcff9c83eff7ab0bc92de4f02d';
