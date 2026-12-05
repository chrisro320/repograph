import type { CoverPreview, Overview, ZoneRole, ZoneSummary } from '@contract';
import { href } from '../../routes';
import { zoneLabel } from '../../shared/zones';

interface Bounds { x: number; y: number; w: number; h: number }

/** Squarify along the short side. Compare shapes in physical space, return edges in percentages. */
export function layoutTreemap<T extends { weight: number }>(items: readonly T[], aspectRatio: number): (T & Bounds)[] {
  const sorted = items.filter(item => Number.isFinite(item.weight) && item.weight > 0).sort((a, b) => b.weight - a.weight);
  const aspect = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  const tiles: (T & Bounds)[] = [];
  let remaining = sorted.reduce((sum, item) => sum + item.weight, 0);
  let x = 0, y = 0;
  for (let first = 0; first < sorted.length;) {
    const width = (100 - x) * aspect, height = 100 - y;
    const column = width >= height;
    // Squared short side in weight units. The first and last weights are the row's extrema.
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
export interface SpaceTile {
  id: string | null; label: string; role: ZoneRole | null; kind: TileKind; cover: CoverPreview | null;
  files: number; bytes: number; weight: number; share: number; to: string;
}
export interface HiddenRemainder { count: number; files: number; bytes: number; share: number }
export interface OverviewSpace {
  active: ZoneSummary[]; ephemeral: ZoneSummary[]; remainder: ZoneSummary[];
  allEphemeral: boolean; activeBytes: number; activeFiles: number; tiles: SpaceTile[];
  hiddenRemainder: HiddenRemainder | null;
}

const visualFiles = (z: ZoneSummary) => z.kinds.image + z.kinds.model;
export function zoneHref(z: ZoneSummary) {
  if (z.role === 'ephemeral' || z.agent_policy === 'ignore_by_default') {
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

export function planOverviewSpace(zones: readonly ZoneSummary[]): OverviewSpace {
  const ephemeral = zones.filter(z => z.role === 'ephemeral');
  const nonEphemeral = zones.filter(z => z.role !== 'ephemeral');
  const allEphemeral = !nonEphemeral.length && ephemeral.length > 0;
  const active = allEphemeral ? [...ephemeral] : nonEphemeral;
  const activeBytes = active.reduce((sum, z) => sum + z.bytes, 0);
  const activeFiles = active.reduce((sum, z) => sum + z.files, 0);
  const weight = (z: ZoneSummary) => activeBytes ? z.bytes : activeFiles ? z.files : 1;
  const total = activeBytes || activeFiles || active.length;
  active.sort((a, b) => weight(b) - weight(a));
  // Keep up to 7 substantial tiles (>= 3% share); pool tiny zones so no unreadable sliver enters the map.
  const limit = active.length <= 7 ? active.length : 6;
  let keep = 0;
  while (keep < limit && (keep === 0 || active.length <= 2 || weight(active[keep]) >= total * .03)) keep++;
  const remainder = active.slice(keep);
  const tiles: SpaceTile[] = active.slice(0, keep).map(z => {
    const kind = tileKind(z);
    return { id: z.id, label: zoneLabel(z), role: z.role, kind, cover: kind === 'image' ? z.cover : null,
      files: z.files, bytes: z.bytes, weight: weight(z), share: weight(z) / total * 100, to: zoneHref(z) };
  });
  let hiddenRemainder: HiddenRemainder | null = null;
  if (remainder.length) {
    let files = 0, bytes = 0, tailWeight = 0;
    for (const z of remainder) {
      files += z.files; bytes += z.bytes; tailWeight += weight(z);
    }
    const share = tailWeight / total * 100;
    if (share >= 4.5) {
      tiles.push({ files, bytes, weight: tailWeight, id: null, label: `其餘 ${remainder.length} 區`, role: null,
        kind: 'muted', cover: null, share, to: href('overview', { zones: 'rest' }) });
    } else {
      hiddenRemainder = { count: remainder.length, files, bytes, share };
    }
  }
  return { active, ephemeral, allEphemeral, activeBytes, activeFiles, tiles, remainder, hiddenRemainder };
}

export function compositionSegments({ files, kinds: k }: Overview['totals']) {
  if (!files) return [];
  return [
    { kind: 'media', label: '圖檔媒體', count: k.image + k.model + k.audio + k.video },
    { kind: 'doc', label: '文件', count: k.doc },
    { kind: 'code', label: '程式', count: k.code },
    { kind: 'data', label: '資料與其他', count: k.data + k.other },
  ].filter(segment => segment.count > 0).map(segment => ({ ...segment, share: segment.count / files * 100 }));
}
