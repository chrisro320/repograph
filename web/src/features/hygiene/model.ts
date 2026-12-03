import type { BrokenRef, FormatMismatch, Orphan, Progress } from '@contract';
import type { RadarRoute } from './route';

export const LIST_SIZE = 8;
export const DETAIL_SIZE = 6;

export function paginate<T>(items: readonly T[], requested: number, size: number) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const page = Math.min(pages, Math.max(1, requested));
  const start = (page - 1) * size;
  return { items: items.slice(start, start + size), start, page, pages, total: items.length };
}

/** A path/hash-only deep link opens its actual page; a vanished selection never points at a different file. */
export function selectPage<T>(items: readonly T[], key: (item: T) => string, route: RadarRoute) {
  const index = route.selected === null ? -1 : items.findIndex(item => key(item) === route.selected);
  const visible = paginate(items, index < 0 ? route.page : 1 + Math.floor(index / LIST_SIZE), LIST_SIZE);
  const selection = route.selected === null ? visible.items[0] : index < 0 ? undefined : items[index];
  return { ...visible, selection };
}

export interface BrokenSource { path: string; refs: BrokenRef[] }
export function groupBroken(refs: readonly BrokenRef[], includeNoise: boolean) {
  const sources = new Map<string, BrokenSource>();
  let noise = 0, total = 0;
  for (const ref of refs) {
    if (ref.source_noise) { noise++; if (!includeNoise) continue; }
    total++;
    let source = sources.get(ref.from);
    if (!source) { source = { path: ref.from, refs: [] }; sources.set(ref.from, source); }
    source.refs.push(ref);
  }
  const groups = Array.from(sources.values()).sort((a, b) => b.refs.length - a.refs.length || a.path.localeCompare(b.path));
  for (const source of groups) source.refs.sort((a, b) => a.line - b.line || a.col - b.col);
  return { groups, total, noise };
}

export function partitionOrphans(entries: readonly Orphan[], includeNoise: boolean) {
  const silent: Orphan[] = [], indirect: Orphan[] = [];
  let noise = 0;
  for (const item of entries) {
    if (item.noise) { noise++; if (!includeNoise) continue; }
    (item.via_dir === 0 && item.ephemeral_refs === 0 ? silent : indirect).push(item);
  }
  return { silent, indirect, noise };
}

export function eligibleFormats(entries: readonly FormatMismatch[], includeNoise: boolean) {
  const items = includeNoise ? entries : entries.filter(item => !item.noise);
  const noise = includeNoise ? entries.reduce((n, item) => n + Number(item.noise), 0) : entries.length - items.length;
  return { items, noise };
}

/** Report reads refresh at state boundaries; metadata also carries progress between those reads. */
export function jobProgress(report: Progress | undefined, live: Progress): Progress {
  if (!report || live.state === 'error') return live;
  if (report.state === 'error' || report.state === 'ready') return report;
  if (live.state === 'ready') return live;
  if (report.state === 'running' && (live.state === 'pending' || live.done <= report.done)) return report;
  return live;
}
