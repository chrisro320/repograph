import { t } from '../../i18n';
import type { Cleanup, EffectiveStatus, MediaKind, PlannedItem, ZoneSummary } from '@contract';
import type { AssetQuery } from '../../api';
import { assetPageSize } from '../../api/hooks';
import { categoryMatches } from '../../shared/taxonomy';
import { planningLabel, withoutPlanningStatus } from '../../shared/planning';

const fileStatuses = { unreviewed: t.assets.gallery.notReviewed, in_review: t.assets.gallery.pendingReview, draft: t.assets.gallery.draft, approved: t.assets.gallery.approved2, rejected: t.assets.shared.sendBack, archived: t.assets.gallery.archived } as const;
export const statusOptions: Record<EffectiveStatus, string> = { planned: planningLabel, ...fileStatuses };
export const galleryStatusOptions = (label: string | null): Record<string, string> => label === null ? fileStatuses : { planned: label, ...fileStatuses };
export const kindOptions: Record<MediaKind, string> = { image: t.assets.gallery.images, model: t.assets.gallery.label3dModel, video: t.assets.gallery.video, audio: t.assets.gallery.audio };
export const refOptions = { referenced: t.assets.gallery.used, orphan: t.assets.gallery.orphanedAssets, duplicate: t.assets.gallery.duplicateAssets } as const;
export const cleanupOptions: Record<Cleanup | 'any', string> = { any: t.assets.gallery.anyCleanupTag2, to_clean: t.assets.gallery.toCleanUp, to_archive: t.assets.gallery.toArchive };
export const sortOptions: Record<NonNullable<AssetQuery['sort']>, string> = { '-mtime': t.assets.gallery.recentlyModified, mtime: t.assets.gallery.oldestModified, path: t.assets.gallery.pathAZ, '-path': t.assets.gallery.pathZA, '-size': t.assets.gallery.largestFirst, size: t.assets.gallery.smallestFirst, '-inbound': t.assets.gallery.mostReferencedFirst, inbound: t.assets.gallery.leastReferencedFirst };
export const filterKeys = ['q', 'kind', 'zone', 'status', 'category', 'tag', 'suggested', 'suggestion', 'ref', 'cleanup', 'sort', 'orphan'] as const;
export const galleryQueryKeys = [...filterKeys, 'sets', 'archived', 'descendants'] as const;
const visibleStatuses = (Object.keys(statusOptions) as EffectiveStatus[]).filter(status => status !== 'archived');
const visibleFileStatuses = visibleStatuses.filter(status => status !== 'planned');
export type OrphanClass = 'silent' | 'indirect';

function validList<T extends string>(value: string | null, values: Record<T, string>): T[] {
  return [...new Set((value ?? '').split(',').map(item => item.trim()).filter((item): item is T => Object.hasOwn(values, item)))];
}
export function readQuery(params: URLSearchParams): AssetQuery {
  const sort = params.get('sort');
  const q = params.get('q')?.trim() || undefined;
  return {
    q,
    descendants: !q && params.get('category') && params.get('descendants') === '0' ? false : undefined,
    kind: validList(params.get('kind'), kindOptions), status: validList(params.get('status'), statusOptions),
    ref: validList(params.get('ref'), refOptions), cleanup: validList(params.get('cleanup'), cleanupOptions),
    zone: (params.get('zone') ?? '').split(',').map(v => v.trim()).filter(Boolean), category: (params.get('category') ?? '').split(',').map(v => v.trim()).filter(Boolean),
    tag: [...new Set((params.get('tag') ?? '').split(',').map(value => value.trim()).filter(Boolean))],
    suggested: params.get('suggested') === '1' || undefined,
    suggestion: params.get('suggestion')?.trim() || undefined,
    sets: params.get('sets') === 'files' ? undefined : 'collapse',
    include_noise: false,
    sort: sort && Object.hasOwn(sortOptions, sort) ? sort as AssetQuery['sort'] : '-mtime',
  };
}

export function galleryRequest(query: AssetQuery, showArchived: boolean, planning = true): AssetQuery {
  return query.status?.length || showArchived ? query : { ...query, status: planning ? visibleStatuses : visibleFileStatuses };
}

export function galleryFilterParams(params: URLSearchParams, planning = true) {
  const filters = new URLSearchParams();
  for (const key of galleryQueryKeys) {
    const raw = params.get(key);
    const value = key === 'status' && !planning ? withoutPlanningStatus(raw) : raw;
    if (value) filters.set(key, value);
  }
  return filters;
}

export function galleryPageQuery(query: AssetQuery, filters: URLSearchParams, planning: boolean) {
  const group = filters.get('orphan');
  const orphanClass: OrphanClass | null = query.ref?.includes('orphan') && (group === 'silent' || group === 'indirect') ? group : null;
  const request = { ...galleryRequest(query, filters.get('archived') === '1', planning), limit: assetPageSize, orphan_class: orphanClass ?? undefined };
  return { request, orphanClass };
}

export function activeFilters(query: AssetQuery) {
  const fields: (typeof filterKeys)[number][] = (['kind', 'zone', 'status', 'category', 'tag', 'ref', 'cleanup'] as const).filter(key => !!query[key]?.length);
  if (query.suggested) fields.push('suggested');
  if (query.suggestion) fields.push('suggestion');
  return fields;
}

const mediaExtensions: Record<MediaKind, Set<string>> = {
  image: new Set('png jpg jpeg webp gif bmp tga svg avif'.split(' ')), model: new Set('glb gltf fbx obj blend'.split(' ')),
  video: new Set('mp4 webm mov m4v'.split(' ')), audio: new Set('wav mp3 ogg flac m4a'.split(' ')),
};
export function plannedKind(path: string): MediaKind | undefined {
  const ext = path.split('.').at(-1)?.toLowerCase() ?? '';
  return (Object.keys(mediaExtensions) as MediaKind[]).find(key => mediaExtensions[key].has(ext));
}

export function filteredPlans(items: PlannedItem[], query: AssetQuery, zones: ZoneSummary[]) {
  if (query.ref?.length || query.cleanup?.length || query.tag?.length || query.suggested || query.suggestion) return [];
  const needle = query.q?.toLocaleLowerCase();
  const prefixes = query.zone?.length ? zones.flatMap(zone => zone.paths.map(path => ({ path, id: zone.id })))
    .sort((a, b) => b.path.length - a.path.length) : [];
  return items.filter(item => {
    if (query.status?.length && !query.status.includes(item.status)) return false;
    if (query.kind?.length && !query.kind.some(kind => kind === plannedKind(item.target_path))) return false;
    if (query.category?.length && !query.category.some(filter => categoryMatches(item.category, filter, query.descendants))) return false;
    if (query.zone?.length && !query.zone.includes(prefixes.find(p => item.target_path === p.path || item.target_path.startsWith(`${p.path}/`))?.id ?? '_unzoned')) return false;
    return !needle || [item.target_path, item.category, item.title, item.note, item.prompt_brief, item.used_in_hint].some(v => v?.toLocaleLowerCase().includes(needle));
  }).sort((a, b) => {
    if (query.sort === 'mtime' || query.sort === '-mtime') return a.updated_at.localeCompare(b.updated_at) * (query.sort === 'mtime' ? 1 : -1);
    return a.target_path.localeCompare(b.target_path) * (query.sort === '-path' ? -1 : 1);
  });
}
