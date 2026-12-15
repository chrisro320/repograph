import { t } from '../../i18n';
import { UserFacingError } from '../../api';
import type { WallCell } from './galleryLayout';

export interface MarqueeBounds { left: number; right: number; top: number; bottom: number }

export function isMarqueeBackground(target: EventTarget | null, viewport: HTMLElement, wall: HTMLElement) {
  if (target instanceof Element && target === viewport.closest('.gallery-page')) return true;
  if (!(target instanceof Element) || !viewport.contains(target)) return false;
  if (target.closest('.plate-cell, .gallery-folder-card, [popover], a, button, input, textarea, select, option, label, summary, iframe, video[controls], audio[controls], [contenteditable]:not([contenteditable="false"]), [role="button"], [role="checkbox"], [role="combobox"], [role="link"], [role="menu"], [role^="menuitem"], [role="option"], [role="radio"], [role="slider"], [role="spinbutton"], [role="switch"], [role="tab"], [role="textbox"], [role="treeitem"]')) return false;
  const focusable = target.closest('[tabindex]');
  return !focusable || focusable === viewport || focusable === wall;
}

export function marqueeFolderIds(area: MarqueeBounds, wall: HTMLElement, region: HTMLElement | null) {
  if (!region) return [];
  const base = wall.getBoundingClientRect();
  const ids: string[] = [];
  for (const card of region.querySelectorAll<HTMLElement>('.gallery-folder-card')) {
    const link = card.querySelector<HTMLElement>('[data-folder-id]');
    if (!link || !card.querySelector('[data-folder-select]')) continue;
    const rect = link.getBoundingClientRect();
    if (intersectsMarquee(area, { x: rect.left - base.left, y: rect.top - base.top, width: rect.width, height: rect.height })) {
      ids.push(link.dataset.folderId!);
    }
  }
  return ids;
}

export async function expandMarqueeItems<T, U>(items: readonly T[], expand: (item: T) => Promise<readonly U[]>, signal: AbortSignal) {
  const expanded: (readonly U[])[] = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(items.length, 8) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      expanded[index] = await expand(items[index]);
      signal.throwIfAborted();
    }
  }));
  return expanded.flat();
}

export function marqueeBounds(x1: number, y1: number, x2: number, y2: number): MarqueeBounds {
  return { left: Math.min(x1, x2), right: Math.max(x1, x2), top: Math.min(y1, y2), bottom: Math.max(y1, y2) };
}

export function intersectsMarquee(area: MarqueeBounds, cell: Pick<WallCell, 'x' | 'y' | 'width' | 'height'>) {
  return area.left < cell.x + cell.width && area.right > cell.x && area.top < cell.y + cell.height && area.bottom > cell.y;
}

export function edgeVelocity(y: number, top: number, bottom: number) {
  const reach = Math.min(64, (bottom - top) / 4);
  const distance = Math.min(y - top, bottom - y);
  if (distance >= reach) return 0;
  return (y - top < bottom - y ? -1 : 1) * 1.4 * (1 - Math.max(0, distance) / reach) ** 2;
}

export async function marqueeItems<T>(area: MarqueeBounds, cells: readonly WallCell[], count: number, size: number,
  cached: (index: number) => readonly T[] | undefined, load: (offset: number) => Promise<readonly T[]>, signal: AbortSignal) {
  const hits: T[] = [];
  let page: readonly T[] = [], offset = -1;
  for (let i = 0; i < count; i++) {
    if (!intersectsMarquee(area, cells[i])) continue;
    if (offset < 0 || i >= offset + size) {
      offset = i - i % size;
      page = cached(i) ?? await load(offset);
      signal.throwIfAborted();
    }
    const item = page[i - offset];
    if (item === undefined) throw new UserFacingError(t.assets.shared.theAssetListChangedSelectTheAreaAgain);
    hits.push(item);
  }
  return hits;
}
