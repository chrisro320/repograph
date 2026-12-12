import { t } from '../../i18n';
import type { CoverPreview, Overview, ZoneRole, ZoneSummary } from '@contract';
import { href } from '../../routes';
import { zoneLabel } from '../../shared/zones';

interface Bounds { x: number; y: number; w: number; h: number }

export function layoutTreemap<T extends { weight: number }>(items: readonly T[], aspectRatio: number): (T & Bounds)[] {
  const sorted = items.filter(item => Number.isFinite(item.weight) && item.weight > 0).sort((a, b) => b.weight - a.weight);
  const aspect = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  const tiles: (T & Bounds)[] = [];
  let remaining = sorted.reduce((sum, item) => sum + item.weight, 0);
  let x = 0, y = 0;
  for (let first = 0; first < sorted.length;) {
    const width = (100 - x) * aspect, height = 100 - y;
    const column = width >= height;
    const side = remaining * (column ? height / width : width / height);
    const largest = sorted[first].weight;
    const worst = (sum: number, smallest: number) => Math.max(side * largest / (sum * sum), sum * sum / (side * smallest));
    let end = first + 1, sum = largest, score = worst(sum, largest);
    while (end < sorted.length) {
      const next = sorted[end].weight, nextScore = worst(sum + next, next);
      if (nextScore > score) break;
      end++;
      sum += next;
      score = nextScore;
    }
    const start = column ? x : y;
    const edge = end === sorted.length ? 100 : Math.min(100, start + (100 - start) * (sum / remaining));
    const cross = column ? y : x;
    let used = 0, previous = cross;
    for (let i = first; i < end; i++) {
      used += sorted[i].weight;
      const next = i === end - 1 ? 100 : Math.min(100, cross + (100 - cross) * (used / sum));
      tiles.push({ ...sorted[i], ...(column ? { x, y: previous, w: edge - x, h: next - previous }
        : { x: previous, y, w: next - previous, h: edge - y }) });
      previous = next;
    }
    if (column) x = edge; else y = edge;
    remaining -= sum;
    first = end;
  }
  return tiles;
}

type TileKind = 'image' | 'arch-code' | 'arch-doc' | 'muted';
export type SpaceLens = 'size' | 'structure' | 'heat';
export const spaceLenses: readonly SpaceLens[] = ['size', 'structure', 'heat'];
export const spaceLens = (value: string | null): SpaceLens => value === 'structure' || value === 'heat' ? value : 'size';
export const lensParam = (lens: SpaceLens) => lens === 'size' ? undefined : lens;
export interface SpaceTile {
  id: string | null; label: string; role: ZoneRole | null; kind: TileKind; cover: CoverPreview | null;
  files: number; bytes: number; recent: number; weight: number; share: number; to: string;
}
export interface HiddenRemainder { count: number; files: number; bytes: number; recent: number; share: number }
export interface OverviewSpace {
  lens: SpaceLens; active: ZoneSummary[]; hidden: ZoneSummary[]; remainder: ZoneSummary[];
  allHidden: boolean; activeBytes: number; activeFiles: number; activeRecent: number; ranked: number; tiles: SpaceTile[];
  hiddenRemainder: HiddenRemainder | null;
}

const visualFiles = (z: ZoneSummary) => z.kinds.image + z.kinds.model;
export const hiddenZone = (z: ZoneSummary) => z.role === 'ephemeral' || z.agent_policy === 'ignore_by_default';
export function zoneHref(z: ZoneSummary) {
  if (hiddenZone(z)) {
    return href('tree', { path: z.files ? z.paths[0] : undefined, zone: z.id, noise: 1 });
  }
  const visual = visualFiles(z);
  if (visual > 0 && visual >= z.files * .4) return href('assets', { zone: z.id });
  if (z.kinds.doc > 0 && z.kinds.doc === z.files) return href('docs');
  return href('tree', { path: z.files ? z.paths[0] : undefined, zone: z.id });
}
function tileKind(z: ZoneSummary): TileKind {
  if (z.role === 'code' || z.role === 'tool') return 'arch-code';
  const visual = visualFiles(z);
  if (z.cover && visual > 0 && visual > z.kinds.code && visual >= z.kinds.doc) return 'image';
  if (z.role === 'canonical' || (z.files > 0 && z.kinds.doc >= z.files * .5) || z.kinds.doc > z.kinds.code) return 'arch-doc';
  if (z.kinds.code > 0 && z.kinds.code >= z.kinds.doc) return 'arch-code';
  return 'muted';
}

export function planOverviewSpace(zones: readonly ZoneSummary[], lens: SpaceLens = 'size'): OverviewSpace {
  const hidden = zones.filter(hiddenZone);
  const managed = zones.filter(z => !hiddenZone(z));
  const allHidden = !managed.length && hidden.length > 0;
  const active = allHidden ? [...hidden] : managed;
  let activeBytes = 0, activeFiles = 0, activeRecent = 0;
  for (const z of active) {
    activeBytes += z.bytes; activeFiles += z.files; activeRecent += z.recent_files;
  }
  const size = (z: ZoneSummary) => activeBytes ? z.bytes : activeFiles ? z.files : 1;
  const weight = lens === 'heat' ? (z: ZoneSummary) => z.recent_files : lens === 'structure' ? (z: ZoneSummary) => activeFiles ? z.files : 1 : size;
  active.sort((a, b) => size(b) - size(a));
  const ranked = lens === 'heat' ? active.filter(z => z.recent_files > 0) : [...active];
  if (lens !== 'size') ranked.sort((a, b) => weight(b) - weight(a));
  const total = ranked.reduce((sum, z) => sum + weight(z), 0);
  const limit = ranked.length <= 7 ? ranked.length : 6;
  let keep = 0;
  while (keep < limit && (keep === 0 || ranked.length <= 2 || weight(ranked[keep]) >= total * .03)) keep++;
  const remainder = ranked.slice(keep);
  const tiles: SpaceTile[] = ranked.slice(0, keep).map(z => {
    const kind = tileKind(z);
    return { id: z.id, label: zoneLabel(z), role: z.role, kind, cover: kind === 'image' ? z.cover : null,
      files: z.files, bytes: z.bytes, recent: z.recent_files, weight: weight(z), share: weight(z) / total * 100, to: zoneHref(z) };
  });
  let hiddenRemainder: HiddenRemainder | null = null;
  if (remainder.length) {
    let files = 0, bytes = 0, recent = 0, tailWeight = 0;
    for (const z of remainder) {
      files += z.files; bytes += z.bytes; recent += z.recent_files; tailWeight += weight(z);
    }
    const share = tailWeight / total * 100;
    if (share >= 4.5) {
      tiles.push({ files, bytes, recent, weight: tailWeight, id: null, label: t.overview.remainingZonesRaw(remainder.length), role: null,
        kind: 'muted', cover: null, share, to: href('overview', { zones: 'rest', lens: lensParam(lens) }) });
    } else {
      hiddenRemainder = { count: remainder.length, files, bytes, recent, share };
    }
  }
  return { lens, active, hidden, allHidden, activeBytes, activeFiles, activeRecent, ranked: ranked.length, tiles, remainder, hiddenRemainder };
}

export function compositionSegments({ files, kinds: k }: Overview['totals']) {
  if (!files) return [];
  return ([
    { kind: 'media', label: t.overview.mediaFiles, count: k.image + k.model + k.audio + k.video },
    { kind: 'doc', label: t.overview.doc, count: k.doc },
    { kind: 'code', label: t.overview.code, count: k.code },
    { kind: 'data', label: t.overview.dataOther, count: k.data + k.other },
  ] as const).filter(segment => segment.count > 0).map(segment => ({ ...segment, share: segment.count / files * 100 }));
}
