import assert from 'node:assert/strict';
import test from 'node:test';
import { assetPageSize } from '../src/api/hooks';
import { columnCount, galleryGap, minCardWidth, wallLayout, wallViewportPrefix } from '../src/features/assets/galleryLayout';
import { prepareGallery } from '../src/features/assets/galleryPreparation';

const densities = ['small', 'medium', 'large'] as const;
const arrangements = ['grid', 'masonry'] as const;
const mixedWidths = [0, 92, 350, 960, 208, 2400, 168];
const mixedRatios = [0, 460, 1850, 1100, 625, 2700, 300];

function fullPrefix(cells: ReadonlyArray<{ y: number }>, height: number) {
  return cells.findLastIndex(cell => cell.y < height) + 1;
}

test('viewport prefix agrees with full layout across densities, pixel ratios and column boundaries', () => {
  for (const density of densities) for (const arrange of arrangements) for (const pixelRatio of [1, 1.25, 2, 3]) {
    const boundary = 4 * (minCardWidth[density] + galleryGap) - galleryGap;
    const sizes = [{ width: 1 }, { width: boundary - 1 }, { width: boundary }, { width: boundary + 1 }, { width: boundary - 8, columns: 4 }, { width: boundary + 8, columns: 3 }];
    for (const count of [0, 1, assetPageSize - 1, assetPageSize * 2 + 17]) {
      const widths = Array.from({ length: count }, (_, i) => mixedWidths[i % mixedWidths.length]);
      const ratios = Array.from({ length: count }, (_, i) => mixedRatios[i % mixedRatios.length]);
      const options = { density, arrange, aspect: 1.65, count, pixelRatio, ratios, widths };
      const walls = sizes.map(size => wallLayout({ ...options, ...size }).cells);
      const heights = [0, 1, 600, 1079.5, 4096, ...walls.at(-1)!.slice(1, 8).flatMap(({ y }) => [y, y + 0.25])];
      for (const height of heights) {
        const expected = walls.map(cells => fullPrefix(cells, height));
        const label = `${arrange}/${density}, DPR ${pixelRatio}, ${count} items, height ${height}`;
        assert.equal(wallViewportPrefix(options, height, sizes), Math.max(...expected), label);
        for (const [i, size] of sizes.entries()) assert.equal(wallViewportPrefix(options, height, [size]), expected[i], `${label}, size ${i}`);
      }
    }
  }
});

test('late widths change the initial layout only when narrow assets form a strict majority', () => {
  const size = { width: 1002 };
  const options = { density: 'medium', arrange: 'masonry', aspect: 1.65, count: 24, ratios: new Array<number>(24).fill(1000), pixelRatio: 1 } as const;
  const tied = new Array<number>(24).fill(2400).fill(96, 12);
  const majority = tied.slice().fill(96, 11);
  assert.equal(wallLayout({ ...options, ...size, widths: tied }).rowCapacity, 4);
  assert.equal(wallLayout({ ...options, ...size, widths: majority }).rowCapacity, 6);
  assert.equal(wallViewportPrefix({ ...options, widths: tied }, 1, [size]), 4);
  assert.equal(wallViewportPrefix({ ...options, widths: majority }, 1, [size]), 3);
  assert.equal(wallViewportPrefix({ ...options, widths: majority.slice(0, 12) }, 1, [size]), 4);
});

test('the same native widths can form a majority for one column count or pixel ratio but not another', () => {
  const sizes = [{ width: 240 }, { width: 748 }];
  const options = { density: 'medium', arrange: 'masonry', aspect: 1.65, count: 40,
    ratios: new Array<number>(40).fill(600), widths: new Array<number>(40).fill(350) } as const;
  for (const [pixelRatio, capacities] of [[1, [2, 3]], [2, [2, 5]]] as const) {
    const walls = sizes.map(size => wallLayout({ ...options, ...size, pixelRatio }));
    assert.deepEqual(walls.map(wall => wall.rowCapacity), capacities);
    for (const height of [1, 120, 260, 500]) {
      const expected = Math.max(...walls.map(wall => fullPrefix(wall.cells, height)));
      assert.equal(wallViewportPrefix({ ...options, pixelRatio }, height, sizes), expected);
      assert.equal(wallViewportPrefix({ ...options, pixelRatio }, height, [...sizes].reverse()), expected);
    }
  }
  const threshold = { ...options, pixelRatio: 1.1, widths: new Array<number>(40).fill(493) };
  assert.equal(wallViewportPrefix(threshold, 1, [sizes[0]]), 1);
  assert.equal(wallViewportPrefix({ ...threshold, widths: threshold.widths.map(width => width - 1) }, 1, [sizes[0]]), 2);
});

test('masonry prefix can include invisible earlier cells and uses actual, not reference, heights', () => {
  const ratios = [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 600, 1000];
  const widths = [208, 208, 208, 208, 208, 208, 208, 208, 1376, 208];
  const options = { density: 'medium', arrange: 'masonry', aspect: 1.65, count: 10, pixelRatio: 1, ratios, widths } as const;
  const size = { width: 1520 };
  const cells = wallLayout({ ...options, ...size }).cells;
  assert.ok(cells[8].y > 0);
  assert.equal(cells[9].y, 0);
  assert.equal(wallViewportPrefix(options, 1, [size]), 10);

  const narrow = { width: 160 }, tall = { ...options, density: 'small', count: 4, widths: undefined, ratios: [1000, 1000, 1000, 1000] } as const;
  const secondTop = wallLayout({ ...tall, ...narrow }).cells[1].y;
  assert.equal(secondTop, 214);
  assert.equal(wallViewportPrefix(tall, secondTop, [narrow]), 1);
  assert.equal(wallViewportPrefix(tall, secondTop + 0.25, [narrow]), 2);
});

test('absent ratios use grid geometry; partial ratios and widths stay in full-layout order', () => {
  const size = { width: 900 };
  const options = { density: 'medium', arrange: 'masonry', aspect: 1.65, count: assetPageSize * 2, pixelRatio: 1.5 } as const;
  for (const ratios of [undefined, [], [0, 2000, 500]]) for (const widths of [undefined, [], [0, 80, 1800]]) {
    const cells = wallLayout({ ...options, ...size, ratios, widths }).cells;
    for (const height of [0, 1, 160, 481, 915.25]) {
      assert.equal(wallViewportPrefix({ ...options, ratios, widths }, height, [size]), fullPrefix(cells, height));
    }
  }
});

test('masonry stops reading ratios once every actual lane is below the viewport', () => {
  const count = 10_000;
  let reads = 0;
  const ratios = new Proxy(new Array<number>(count).fill(1000), {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const options = { density: 'medium', arrange: 'masonry', aspect: 1.65, count, pixelRatio: 1, ratios } as const;
  assert.equal(wallViewportPrefix(options, 480, [{ width: 1002 }]), 8);
  assert.ok(reads < 30, `read ${reads} ratios for ${count} cells`);
});

test('gallery preparation fetches only pages intersecting the prefix and preloads only its thumbnails', async t => {
  const width = 8 * (minCardWidth.small + galleryGap) - galleryGap;
  const viewport = { innerHeight: 0, devicePixelRatio: 1 };
  const thumbnails: string[] = [];
  Object.assign(globalThis, {
    window: viewport,
    document: { body: { clientWidth: width }, documentElement: {} },
    localStorage: { getItem: (key: string) => key.endsWith('.density') ? 'small' : 'masonry' },
    getComputedStyle: () => ({ getPropertyValue: () => '1.65' }),
    Image: class {
      set src(url: string) { thumbnails.push(new URL(url, 'https://gallery.test').searchParams.get('path')!); }
      async decode() {}
    },
  });
  assert.equal(columnCount(width, 'small'), 8);
  const pages: [number, string | null][] = [];
  let total = 260;
  t.mock.method(globalThis, 'fetch', async (address: string) => {
    const url = new URL(address, 'https://gallery.test');
    if (url.pathname === '/api/assets') {
      const offset = Number(url.searchParams.get('offset') ?? '0');
      const layout = url.searchParams.get('layout');
      if (url.searchParams.get('category') === 'direct') assert.equal(url.searchParams.get('descendants'), '0');
      pages.push([offset, layout]);
      const items = Array.from({ length: Math.min(assetPageSize, total - offset) }, (_, i) => ({
        kind: 'image', path: `${url.searchParams.get('q')}/${offset + i}.png`, size: 1000, mtime: '2026-01-01T00:00:00Z', set: null,
      }));
      return Response.json({ total, items, ...(layout === '1' && { layout: new Array<number>(total).fill(1), layout_width: new Array<number>(total).fill(400) }) });
    }
    return Response.json(url.pathname === '/api/catalog/planned' ? { items: [], revision: 'r1' } : {});
  });
  for (const [name, height, expected] of [['exact-page', 855, 120], ['next-page', 856, 128], ['three-pages', 1711, 248], ['empty', 856, 0]] as const) {
    total = name === 'empty' ? 0 : 260;
    viewport.innerHeight = height;
    pages.length = thumbnails.length = 0;
    await prepareGallery(new URLSearchParams({ q: name, sets: 'files' }), '/fixture', new AbortController().signal);
    assert.deepEqual(pages, Array.from({ length: Math.max(1, Math.ceil(expected / assetPageSize)) }, (_, i) => [i * assetPageSize, i === 0 ? '1' : null]));
    assert.deepEqual(thumbnails, Array.from({ length: expected }, (_, i) => `${name}/${i}.png`));
  }
  total = 260;
  pages.length = 0;
  await prepareGallery(new URLSearchParams('category=direct&descendants=0&sets=files'), '/fixture', new AbortController().signal);
  assert.deepEqual(pages, [[0, '1'], [assetPageSize, null]]);
});
