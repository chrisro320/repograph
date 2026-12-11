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
  if (previous === null || next === previous) return next;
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

export function wallLayout({ width, density, arrange, aspect, count, ratios, widths, pixelRatio, columns: fixed }: { width: number; density: Density;
  arrange: Arrangement; aspect: number; count: number; ratios?: readonly number[]; widths?: readonly number[]; pixelRatio: number; columns?: number }): Wall {
  const columns = fixed ?? columnCount(width, density);
  const cells: WallCell[] = new Array(count);
  if (arrange === 'grid' || !ratios) {
    const unit = Math.max(1, (width - (columns - 1) * galleryGap) / columns);
    const tops = new Array<number>(columns).fill(0);
    for (let i = 0; i < count; i++) {
      let lane = 0;
      for (let n = 1; n < columns; n++) if (tops[n] < tops[lane]) lane = n;
      const height = plateHeight(unit, aspect, arrange, ratios?.[i]);
      cells[i] = { x: lane * (unit + galleryGap), y: tops[lane], width: unit, height, lane };
      tops[lane] += height + galleryGap;
    }
    return { cells, height: count ? Math.max(...tops) - galleryGap : 0, lanes: columns, unit, rowCapacity: columns };
  }
  const full = fullSpan[density];
  const tile = (span: number, unit: number) => span * unit + (span - 1) * galleryGap;
  const unitAt = (span: number, lanes: number) => Math.max(1, (span - (lanes - 1) * galleryGap) / lanes);
  const widest = Math.max(width, (columns + 1) * (minCardWidth[density] + galleryGap) - galleryGap - 1);
  const fit = (i: number, unit: number, limit: number) => {
    const native = widths?.[i] ?? 0;
    let span = limit;
    if (native) while (span > smallestSpan && tile(span, unit) * pixelRatio > native * upscaleLimit) span--;
    return span;
  };
  let lanes = columns * full, reference = unitAt(widest, lanes);
  let small = 0;
  for (let i = 0; i < count; i++) if (fit(i, reference, full) === smallestSpan) small++;
  const smallView = full > smallestSpan && small * 2 > count;
  if (smallView) {
    lanes = Math.max(smallestSpan, smallestSpan * Math.round(lanes / smallestSpan));
    reference = unitAt(widest, lanes);
  }
  const feature = smallestSpan * Math.ceil(full / smallestSpan);
  const step = smallView ? smallestSpan : full;
  const plan: { at: number; slot: number; drawn: number }[] = new Array(count);
  const planned = new Array<number>(lanes).fill(0);
  for (let i = 0; i < count; i++) {
    const fitted = !smallView ? fit(i, reference, full) : widths?.[i] ? fit(i, reference, feature) : smallestSpan;
    const slot = Math.min(lanes, smallView ? fitted - fitted % smallestSpan : full);
    const drawn = Math.min(slot, fitted);
    const cellWidth = tile(drawn, reference);
    const height = plateHeight(cellWidth, aspect, arrange, ratios[i]);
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
    plan[i] = { at, slot, drawn };
    for (let n = at; n < at + slot; n++) planned[n] = top + height + galleryGap;
  }
  const unit = unitAt(width, lanes);
  const tops = new Array<number>(lanes).fill(0);
  for (let i = 0; i < count; i++) {
    const { at, slot, drawn } = plan[i];
    const cellWidth = tile(drawn, unit);
    const height = plateHeight(cellWidth, aspect, arrange, ratios[i]);
    let top = 0;
    for (let n = at; n < at + slot; n++) if (tops[n] > top) top = tops[n];
    cells[i] = { x: at * (unit + galleryGap) + (tile(slot, unit) - cellWidth) / 2, y: top, width: cellWidth, height, lane: at };
    for (let n = at; n < at + slot; n++) tops[n] = top + height + galleryGap;
  }
  return { cells, height: count ? Math.max(...tops) - galleryGap : 0, lanes, unit, rowCapacity: smallView ? Math.floor(lanes / smallestSpan) : columns };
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
