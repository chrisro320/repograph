import { t } from '../../i18n';
import { UserFacingError } from '../../api';
import type { WallCell } from './galleryLayout';

export interface MarqueeBounds { left: number; right: number; top: number; bottom: number }

export function marqueeBounds(x1: number, y1: number, x2: number, y2: number): MarqueeBounds {
  return { left: Math.min(x1, x2), right: Math.max(x1, x2), top: Math.min(y1, y2), bottom: Math.max(y1, y2) };
}

export function intersectsMarquee(area: MarqueeBounds, cell: WallCell) {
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
