import { t } from '../../i18n';
import { useState, useSyncExternalStore } from 'react';

export const densityLabels = [['small', t.assets.gallery.small], ['medium', t.assets.gallery.medium], ['large', t.assets.gallery.large]] as const;
export type Density = typeof densityLabels[number][0];
export type Arrangement = 'grid' | 'masonry';
export const minCardWidth = { small: 168, medium: 240, large: 338 };
export const galleryGap = 14;
export const captionHeight = 40;

export function columnCount(width: number, density: Density) {
  return Math.max(1, Math.floor((width + galleryGap) / (minCardWidth[density] + galleryGap)));
}

const columnHysteresis = 16;

export function stableColumns(previous: number | null, width: number, density: Density) {
  const next = columnCount(width, density);
  if (previous === null || Math.abs(next - previous) !== 1) return next;
  const boundary = Math.max(next, previous) * (minCardWidth[density] + galleryGap) - galleryGap;
  return Math.abs(width - boundary) < columnHysteresis ? previous : next;
}

export function plateHeight(width: number, aspect: number, arrange: Arrangement, ratio = 0) {
  return arrange === 'masonry' && ratio
    ? Math.max(1, Math.round((width - 2) * ratio / 1000)) + captionHeight + 2
    : Math.max(captionHeight + 40, Math.round(width / aspect));
}

const fullSpan: Record<Density, number> = { small: 2, medium: 3, large: 4 };
const smallestSpan = 2;
const upscaleLimit = 1.1;

export interface WallCell { x: number; y: number; width: number; height: number; lane: number }
export interface Wall { cells: WallCell[]; height: number; lanes: number; unit: number; rowCapacity: number }

interface WallOptions {
  width: number;
  density: Density;
  arrange: Arrangement;
  aspect: number;
  count: number;
  ratios?: readonly number[];
  widths?: readonly number[];
  pixelRatio: number;
  columns?: number;
}

type WallSize = Pick<WallOptions, 'width' | 'columns'>;

function gridGeometry(width: number, columns: number, aspect: number) {
  const unit = Math.max(1, (width - (columns - 1) * galleryGap) / columns);
  return { unit, height: plateHeight(unit, aspect, 'grid') };
}

function masonryUnit(width: number, lanes: number) {
  return Math.max(1, (width - (lanes - 1) * galleryGap) / lanes);
}

function masonryTile(span: number, unit: number) {
  return span * unit + (span - 1) * galleryGap;
}

interface MasonryGeometry { full: number; lanes: number; widest: number; reference: number; smallView: boolean }

function masonryGeometry(width: number, columns: number, density: Density): MasonryGeometry {
  const full = fullSpan[density], lanes = columns * full;
  const widest = Math.max(width, (columns + 1) * (minCardWidth[density] + galleryGap) - galleryGap - 1);
  return { full, lanes, widest, reference: masonryUnit(widest, lanes), smallView: false };
}

function markSmallViews(shapes: MasonryGeometry[], { widths, count, pixelRatio }: Pick<WallOptions, 'widths' | 'count' | 'pixelRatio'>) {
  if (!widths || widths.length * 2 <= count) return;
  const probes = shapes.filter(shape => shape.full > smallestSpan)
    .map(shape => ({ shape, cutoff: masonryTile(smallestSpan + 1, shape.reference) * pixelRatio }))
    .filter(({ cutoff }) => !Number.isNaN(cutoff))
    .sort((a, b) => a.cutoff - b.cutoff);
  if (!probes.length) return;
  const bins = new Array<number>(probes.length).fill(0);
  const end = Math.min(count, widths.length);
  for (let i = 0; i < end; i++) {
    const native = widths[i];
    if (!native) continue;
    const limit = native * upscaleLimit;
    let lo = 0, hi = probes.length;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (probes[mid].cutoff > limit) hi = mid;
      else lo = mid + 1;
    }
    if (lo < bins.length) bins[lo]++;
  }
  let small = 0;
  for (let i = 0; i < probes.length; i++) {
    small += bins[i];
    probes[i].shape.smallView = small * 2 > count;
  }
}

export function wallLayout({ width, density, arrange, aspect, count, ratios, widths, pixelRatio, columns: fixed }: WallOptions): Wall {
  const columns = fixed ?? columnCount(width, density);
  const cells: WallCell[] = new Array(count);
  if (arrange === 'grid' || !ratios) {
    const { unit, height } = gridGeometry(width, columns, aspect);
    const tops = new Array<number>(columns).fill(0);
    for (let i = 0; i < count; i++) {
      let lane = 0;
      for (let n = 1; n < columns; n++) if (tops[n] < tops[lane]) lane = n;
      cells[i] = { x: lane * (unit + galleryGap), y: tops[lane], width: unit, height, lane };
      tops[lane] += height + galleryGap;
    }
    return { cells, height: count ? Math.max(...tops) - galleryGap : 0, lanes: columns, unit, rowCapacity: columns };
  }
  const shape = masonryGeometry(width, columns, density);
  markSmallViews([shape], { widths, count, pixelRatio });
  const { place, tops, lanes, unit, rowCapacity } = masonryPlacer(width, columns, aspect, ratios, widths, pixelRatio, shape);
  for (let i = 0; i < count; i++) place(i, cells);
  return { cells, height: count ? Math.max(...tops) - galleryGap : 0, lanes, unit, rowCapacity };
}

function masonryPlacer(width: number, columns: number, aspect: number, ratios: readonly number[], widths: readonly number[] | undefined,
  pixelRatio: number, { full, lanes, widest, reference, smallView }: MasonryGeometry) {
  const fit = (i: number, unit: number, limit: number) => {
    const native = widths?.[i] ?? 0;
    let span = limit;
    if (native) while (span > smallestSpan && masonryTile(span, unit) * pixelRatio > native * upscaleLimit) span--;
    return span;
  };
  if (smallView) {
    lanes = Math.max(smallestSpan, smallestSpan * Math.round(lanes / smallestSpan));
    reference = masonryUnit(widest, lanes);
  }
  const feature = smallestSpan * Math.ceil(full / smallestSpan);
  const step = smallView ? smallestSpan : full;
  const planned = new Array<number>(lanes).fill(0);
  const unit = masonryUnit(width, lanes);
  const tops = new Array<number>(lanes).fill(0);
  function place(i: number, cells?: WallCell[]) {
    const fitted = !smallView ? fit(i, reference, full) : widths?.[i] ? fit(i, reference, feature) : smallestSpan;
    const slot = Math.min(lanes, smallView ? fitted - fitted % smallestSpan : full);
    const drawn = Math.min(slot, fitted);
    const cellWidth = masonryTile(drawn, reference);
    const height = plateHeight(cellWidth, aspect, 'masonry', ratios[i]);
    const tolerance = Math.max(24, Math.round(Math.min(height, cellWidth) * 0.5));
    let minTop = Infinity;
    for (let x = 0; x + slot <= lanes; x += step) {
      let y = 0;
      for (let n = x; n < x + slot; n++) if (planned[n] > y) y = planned[n];
      if (y < minTop) minTop = y;
    }
    let at = 0, top = 0;
    for (let x = 0; x + slot <= lanes; x += step) {
      let y = 0;
      for (let n = x; n < x + slot; n++) if (planned[n] > y) y = planned[n];
      if (y <= minTop + tolerance) { top = y; at = x; break; }
    }
    for (let n = at; n < at + slot; n++) planned[n] = top + height + galleryGap;
    const actualWidth = masonryTile(drawn, unit);
    const actualHeight = plateHeight(actualWidth, aspect, 'masonry', ratios[i]);
    let y = 0;
    for (let n = at; n < at + slot; n++) if (tops[n] > y) y = tops[n];
    if (cells) cells[i] = { x: at * (unit + galleryGap) + (masonryTile(slot, unit) - actualWidth) / 2, y, width: actualWidth, height: actualHeight, lane: at };
    for (let n = at; n < at + slot; n++) tops[n] = y + actualHeight + galleryGap;
    return y;
  }
  return { place, tops, lanes, unit, rowCapacity: smallView ? Math.floor(lanes / smallestSpan) : columns };
}

export function wallViewportPrefix(options: Omit<WallOptions, keyof WallSize>, height: number, sizes: readonly WallSize[]) {
  const { density, arrange, aspect, count, ratios, widths, pixelRatio } = options;
  if (!count || !(height > 0)) return 0;
  const candidates = sizes.map(({ width, columns }) => ({ width, columns: columns ?? columnCount(width, density) }));
  let prefix = 0;
  if (arrange === 'grid' || !ratios) {
    for (const { width, columns } of candidates) {
      const pitch = gridGeometry(width, columns, aspect).height + galleryGap;
      const visible = Number.isNaN(pitch) ? 1 : columns * (pitch === Infinity ? 1 : Math.ceil(height / pitch));
      prefix = Math.max(prefix, Math.min(count, visible));
    }
    return prefix;
  }
  const shapes = candidates.map(({ width, columns }) => masonryGeometry(width, columns, density));
  markSmallViews(shapes, options);
  for (let n = 0; n < candidates.length && prefix < count; n++) {
    const { width, columns } = candidates[n];
    const { place, tops } = masonryPlacer(width, columns, aspect, ratios, widths, pixelRatio, shapes[n]);
    for (let i = 0; i < count; i++) {
      if (place(i) < height) prefix = Math.max(prefix, i + 1);
      else if (tops.every(top => top >= height)) break;
    }
  }
  return prefix;
}

function watchPixelRatio(notify: () => void) {
  let query: MediaQueryList | null = null;
  const change = () => { watch(); notify(); };
  const watch = () => {
    query?.removeEventListener('change', change);
    query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener('change', change);
  };
  watch();
  return () => query?.removeEventListener('change', change);
}

export function usePixelRatio() {
  return useSyncExternalStore(watchPixelRatio, () => window.devicePixelRatio);
}

export function galleryLayoutPreference(): { density: Density; arrange: Arrangement } {
  return {
    density: densityLabels.find(([v]) => v === localStorage.getItem('repograph.gallery.density'))?.[0] ?? 'medium',
    arrange: localStorage.getItem('repograph.gallery.arrange') === 'masonry' ? 'masonry' : 'grid',
  };
}

export function useGalleryLayout() {
  const [layout, changeLayout] = useState(galleryLayoutPreference);
  return { ...layout,
    setDensity(density: Density) { changeLayout(layout => ({ ...layout, density })); localStorage.setItem('repograph.gallery.density', density); },
    setArrange(arrange: Arrangement) { changeLayout(layout => ({ ...layout, arrange })); localStorage.setItem('repograph.gallery.arrange', arrange); },
  };
}
