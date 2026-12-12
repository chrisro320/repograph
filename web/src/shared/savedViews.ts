import { t } from '../i18n';
import { useSyncExternalStore } from 'react';
import type { DocSummary, Hygiene, PlannedItem, TaxNode, UnitType, ZoneSummary } from '@contract';
import { UserFacingError } from '../api';
import type { AssetQuery } from '../api';
import { href } from '../routes';
import { maturityLabels } from './documentMaturity';
import { orphanLabels } from './format';
import { planningLabel, withoutPlanningStatus } from './planning';
import { categoryMatches, indexCategories } from './taxonomy';

export type SavedViewTarget = 'assets' | 'docs';
export interface SavedView {
  id: string;
  name: string;
  target: SavedViewTarget;
  params: Record<string, string>;
  created_at: string;
}

type Params = URLSearchParams | Readonly<Record<string, string>>;
export interface SavedViewLabels {
  category?: (id: string) => string;
  zone?: (id: string) => string;
  tag?: (id: string) => string;
  shelf?: (key: string) => string | undefined;
  planned?: string | null;
}

const keys = {
  assets: ['q', 'kind', 'zone', 'status', 'category', 'tag', 'suggested', 'suggestion', 'ref', 'cleanup', 'sort', 'orphan', 'sets', 'archived', 'descendants'],
  docs: ['maturity', 'shelf'],
} as const;
const lists = { kind: true, zone: true, status: true, category: true, tag: true, ref: true, cleanup: true };
const statuses = { planned: planningLabel, unreviewed: t.shared.general.statuses.unreviewed, in_review: t.shared.general.statuses.in_review, draft: t.shared.general.statuses.draft, approved: t.shared.general.statuses.approved, rejected: t.shared.general.statuses.rejected, archived: t.shared.general.statuses.archived } as const;
const kinds = { image: t.shared.general.image, model: t.shared.savedViews.threeDModel, video: t.shared.general.video, audio: t.shared.general.audio } as const;
const refs = { referenced: t.shared.savedViews.used, orphan: t.shared.savedViews.orphanAsset, duplicate: t.shared.savedViews.duplicateAsset } as const;
const cleanups = { any: t.shared.savedViews.anyCleanupMarker, to_clean: t.shared.savedViews.toClean, to_archive: t.shared.savedViews.toArchive } as const;
const sorts = { '-mtime': t.shared.savedViews.recentlyModified, mtime: t.shared.savedViews.earliestModified, path: t.shared.savedViews.pathAscending, '-path': t.shared.savedViews.pathDescending, '-size': t.shared.savedViews.sizeDescending, size: t.shared.savedViews.sizeAscending, '-inbound': t.shared.savedViews.refsDescending, inbound: t.shared.savedViews.refsAscending } as const;
const visibleStatuses = (Object.keys(statuses) as Array<keyof typeof statuses>).filter(status => status !== 'archived');
const visibleFileStatuses = visibleStatuses.filter(status => status !== 'planned');
const split = (value?: string) => (value ?? '').split(',').map(part => part.trim()).filter(Boolean);
const known = <K extends string>(value: string, choices: Record<K, string>): value is K => Object.hasOwn(choices, value);
const bounded = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && value.length <= limit && !!value.trim() && !/\p{Cc}/u.test(value);

export function normalizeSavedParams(target: SavedViewTarget, params: Params): SavedView['params'] {
  const normalized: SavedView['params'] = {};
  for (const key of keys[target]) {
    const raw = params instanceof URLSearchParams ? params.get(key) : params[key];
    if (raw == null) continue;
    let value = key === 'shelf' ? raw : raw.trim();
    if (Object.hasOwn(lists, key)) {
      let items = split(value);
      if (key === 'kind') items = items.filter(part => known(part, kinds));
      if (key === 'status') items = items.filter(part => known(part, statuses));
      if (key === 'ref') items = items.filter(part => known(part, refs));
      if (key === 'cleanup') items = items.filter(part => known(part, cleanups));
      value = [...new Set(items)].sort().join(',');
    }
    if (key === 'sort' && (value === '-mtime' || !known(value, sorts))) continue;
    if (key === 'sets' && value !== 'files') continue;
    if (key === 'descendants' && (value !== '0' || !normalized.category || normalized.q)) continue;
    if ((key === 'suggested' || key === 'archived') && value !== '1') continue;
    if (key === 'orphan' && !known(value, orphanLabels)) continue;
    if (key === 'maturity' && !known(value, maturityLabels)) continue;
    if (value.trim()) normalized[key] = value;
  }
  return normalized;
}

export function hasSavableFilters(target: SavedViewTarget, params: Params) {
  return Object.keys(normalizeSavedParams(target, params)).length > 0;
}

export const savedViewHref = (view: SavedView) => href(view.target, { ...view.params, view: view.id });

export function findMatchingSavedView(views: readonly SavedView[], target: SavedViewTarget, params: Params) {
  const key = JSON.stringify(normalizeSavedParams(target, params));
  return views.find(view => view.target === target && JSON.stringify(normalizeSavedParams(target, view.params)) === key);
}

function conditions(target: SavedViewTarget, input: Params, labels: SavedViewLabels) {
  const p = normalizeSavedParams(target, input);
  const maturity = p.maturity && known(p.maturity, maturityLabels) ? maturityLabels[p.maturity] : '';
  if (target === 'docs') return [p.shelf && (labels.shelf?.(p.shelf) ?? t.shared.savedViews.specifiedShelf), maturity].filter(Boolean);
  const named = (value: string, lookup: (id: string) => string) => t.shared.savedViews.joinFilterTerms(split(value).map(lookup));
  const from = <K extends string>(value: string, lookup: Record<K, string>) => named(value, id => known(id, lookup) ? lookup[id] : id);
  const category = labels.category ?? (id => id === '_none' ? t.shared.general.uncategorized : id);
  const status = labels.planned === null ? withoutPlanningStatus(p.status) : p.status;
  return [p.category && named(p.category, category), p.descendants === '0' ? t.assets.gallery.thisCategoryOnly : '',
    from(status, { ...statuses, planned: labels.planned ?? planningLabel }),
    p.suggestion ? t.shared.savedViews.suggestedCategory(category(p.suggestion)) : p.suggested && t.shared.savedViews.suggestionsToReview,
    from(p.kind, kinds), p.zone && named(p.zone, labels.zone ?? (id => id)),
    p.tag && named(p.tag, id => `#${labels.tag?.(id) ?? id}`), from(p.ref, refs),
    p.orphan && from(p.orphan, orphanLabels), from(p.cleanup, cleanups), p.q && t.shared.savedViews.searchQuery(p.q),
    p.archived && t.shared.savedViews.includeArchived, p.sets && t.shared.savedViews.expandIndividualFiles, p.sort && from(p.sort, sorts)].filter(Boolean);
}

export function suggestSavedViewName(target: SavedViewTarget, params: Params, labels: SavedViewLabels = {}) {
  const parts = conditions(target, params, labels);
  const name = target === 'docs' && parts.length === 1 && !normalizeSavedParams(target, params).shelf
    ? t.shared.savedViews.filteredDocuments(parts[0]) : parts.slice(0, 2).join(' · ');
  const fallback = target === 'docs' ? t.shared.savedViews.documentList : t.shared.savedViews.assetList;
  const trimmed = (name || fallback).replace(/\p{Cc}/gu, ' ').trim();
  return trimmed.length > 80 ? `${trimmed.slice(0, 79).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…` : trimmed;
}

export function summarizeSavedView(view: Pick<SavedView, 'target' | 'params'>, labels: SavedViewLabels = {}) {
  return conditions(view.target, view.params, labels).join(' · ') || t.shared.savedViews.noFiltersApplied;
}

export function assetQueryFromSavedParams(params: Params, planning = true): AssetQuery {
  const p = normalizeSavedParams('assets', params);
  const status = split(planning ? p.status : withoutPlanningStatus(p.status)).filter(value => known(value, statuses));
  return {
    q: p.q, kind: split(p.kind).filter(value => known(value, kinds)), zone: split(p.zone),
    status: status.length || p.archived ? status : planning ? visibleStatuses : visibleFileStatuses,
    category: split(p.category), descendants: p.descendants === '0' ? false : undefined,
    tag: split(p.tag), suggested: p.suggested ? true : undefined, suggestion: p.suggestion,
    ref: split(p.ref).filter(value => known(value, refs)), cleanup: split(p.cleanup).filter(value => known(value, cleanups)),
    sort: p.sort && known(p.sort, sorts) ? p.sort : '-mtime', sets: p.sets === 'files' ? undefined : 'collapse', include_noise: false,
  };
}

const extensions = {
  image: /^(png|jpg|jpeg|webp|gif|bmp|tga|svg|avif)$/,
  model: /^(glb|gltf|fbx|obj|blend)$/,
  video: /^(mp4|webm|mov|m4v)$/,
  audio: /^(wav|mp3|ogg|flac|m4a)$/,
};

export function includesSavedPlans(query: AssetQuery) {
  return (!query.status?.length || query.status.some(status => status !== 'unreviewed')) &&
    !query.ref?.length && !query.cleanup?.length && !query.tag?.length && !query.suggested && !query.suggestion;
}

export function countMatchingPlans(items: readonly PlannedItem[], query: AssetQuery, zones: readonly ZoneSummary[]) {
  if (!includesSavedPlans(query)) return 0;
  const prefixes = query.zone?.length ? zones.flatMap(zone => zone.paths.map(path => ({ path, id: zone.id })))
    .sort((a, b) => b.path.length - a.path.length) : [];
  const needle = query.q?.toLocaleLowerCase();
  let count = 0;
  for (const item of items) {
    if (query.status?.length && !query.status.includes(item.status)) continue;
    if (query.kind?.length) {
      const ext = item.target_path.split('.').at(-1)?.toLowerCase() ?? '';
      if (!query.kind.some(kind => extensions[kind].test(ext))) continue;
    }
    if (query.category?.length && !query.category.some(id => categoryMatches(item.category, id, query.descendants))) continue;
    if (query.zone?.length && !query.zone.includes(prefixes.find(p => item.target_path === p.path || item.target_path.startsWith(`${p.path}/`))?.id ?? '_unzoned')) continue;
    if (needle && ![item.target_path, item.category, item.title, item.note, item.prompt_brief, item.used_in_hint].some(value => value?.toLocaleLowerCase().includes(needle))) continue;
    count++;
  }
  return count;
}

export function countMatchingOrphans(
  members: readonly { path: string; set: string | null }[], orphans: Hygiene['orphans'],
  group: 'silent' | 'indirect', collapse: boolean, shown?: readonly { path: string; set: string | null }[],
) {
  const matching = new Set(orphans.filter(item => (item.via_dir || item.ephemeral_refs ? 'indirect' : 'silent') === group).map(item => item.path));
  const sets = new Set<string>();
  let count = 0;
  if (collapse) for (const member of members) {
    if (member.set && matching.has(member.path)) sets.add(member.set);
  }
  if (shown) {
    for (const { path, set } of shown) if (collapse && set ? sets.has(set) : matching.has(path)) count++;
  } else {
    count = sets.size;
    for (const { path, set } of members) if ((!collapse || !set) && matching.has(path)) count++;
  }
  return count;
}

type DocScope = { label: string; weight: (doc: DocSummary) => number };

function docShelf(key: string, categories: readonly TaxNode[], types: readonly UnitType[]): DocScope | undefined {
  const [root, child, leaf, ...rest] = key.split('/');
  const isPart = (part: string | undefined, id: string) => encodeURIComponent(id) === part;
  if (root === 'uncategorized' && child === undefined) {
    return { label: t.shared.general.uncategorized, weight: doc => Number(!doc.unit && doc.category === null) };
  }
  if (root === 'uncategorized' && child && leaf === undefined) {
    let group: string;
    try { group = decodeURIComponent(child); } catch { return undefined; }
    if (group.startsWith('suggested:') && group.length > 'suggested:'.length) {
      const id = group.slice('suggested:'.length);
      const label = indexCategories(categories).get(id)?.at(-1)?.label ?? id;
      return { label: t.shared.savedViews.suggestedCategory(label), weight: doc => Number(!doc.unit && doc.category === null && doc.suggestion?.category === id) };
    }
  }
  if (root === 'removed' && leaf === undefined && child !== '') {
    const knownCategories = indexCategories(categories);
    let label = t.shared.savedViews.removedCategory;
    if (child) { try { label = decodeURIComponent(child); } catch { return undefined; } }
    return { label, weight: doc => Number(!doc.unit && doc.category !== null && !knownCategories.has(doc.category) && (!child || isPart(child, doc.category))) };
  }
  const type = types.find(value => isPart(root, `type:${value.id}`));
  if (type) {
    if (rest.length) return undefined;
    const group = child === undefined ? undefined : type.groups.find(value => isPart(child, value.id));
    if (child !== undefined && !group) return undefined;
    const unit = leaf === undefined ? undefined : group?.units.find(value => isPart(leaf, value.id));
    if (leaf !== undefined && !unit) return undefined;
    const weights = new Map<string, number>();
    for (const candidate of unit ? [unit] : group ? group.units : type.groups.flatMap(value => value.units)) {
      weights.set(candidate.id, (weights.get(candidate.id) ?? 0) + 1);
    }
    return { label: unit?.title ?? group?.label ?? type.label, weight: doc => doc.unit?.type === type.id ? weights.get(doc.unit.id) ?? 0 : 0 };
  }
  let node: TaxNode | undefined;
  let nodes = categories;
  for (const part of key.split('/')) {
    node = nodes.find(value => isPart(part, `category:${value.id}`));
    if (!node) return undefined;
    nodes = node.children;
  }
  if (!node) return undefined;
  const descendants = indexCategories([node]);
  return { label: node.label, weight: doc => Number(!doc.unit && doc.category !== null && descendants.has(doc.category)) };
}

export const savedDocShelfLabel = (key: string, categories: readonly TaxNode[], types: readonly UnitType[]) => docShelf(key, categories, types)?.label || undefined;

export function countMatchingDocs(docs: readonly DocSummary[], params: Params, docCategories: readonly TaxNode[], unitTypes: readonly UnitType[]) {
  const { maturity, shelf } = normalizeSavedParams('docs', params);
  if (!shelf && !maturity) return docs.length;
  const scope = shelf ? docShelf(shelf, docCategories, unitTypes) : null;
  if (scope === undefined) return 0;
  let count = 0;
  for (const doc of docs) if (!maturity || (doc.maturity ?? 'none') === maturity) count += scope?.weight(doc) ?? 1;
  return count;
}

export type SavedViewMutation =
  | { kind: 'save'; view: SavedView }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'delete'; id: string }
  | { kind: 'restore'; view: SavedView; index: number };
export interface SavedViewMutationResult {
  ok: boolean;
  views?: unknown;
  removed?: { view: SavedView; index: number } | null;
  error?: string;
}
interface ProjectViewsBridge {
  read(): unknown;
  refresh?(): Promise<unknown>;
  mutate(op: SavedViewMutation): Promise<SavedViewMutationResult>;
}
interface SavedViewsHost {
  repographProjectViews?: ProjectViewsBridge;
  localStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  navigator?: { locks?: { request<T>(name: string, callback: () => Promise<T> | T): Promise<T> } };
  addEventListener(type: 'storage' | 'focus', listener: (event: Event) => void): void;
  removeEventListener(type: 'storage' | 'focus', listener: (event: Event) => void): void;
}
declare global { interface Window { repographProjectViews?: ProjectViewsBridge } }

const empty: readonly SavedView[] = [];
const maxViews = 30;
const maxSize = 32 * 1024;
const plain = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const size = (text: string) => new TextEncoder().encode(text).length;
interface SavedViewsStore {
  snapshot(): readonly SavedView[];
  subscribe(listener: () => void): () => void;
  saveView(target: SavedViewTarget, params: Params, name: string): Promise<SavedView>;
  renameView(id: string, name: string): Promise<void>;
  deleteView(id: string): Promise<{ view: SavedView; index: number } | null>;
  restoreView(removed: { view: SavedView; index: number }): Promise<void>;
}
function validatedViews(raw: unknown): readonly SavedView[] {
  if (!Array.isArray(raw) || raw.length > maxViews) return empty;
  const views: SavedView[] = [], ids = new Set<string>();
  for (const item of raw) {
    if (!plain(item)) return empty;
    const { id, name, target, params, created_at } = item;
    if (!bounded(id, 128) || ids.has(id) || typeof name !== 'string' || /\p{Cc}/u.test(name) || !bounded(name.trim(), 80) ||
        !bounded(created_at, 128) || (target !== 'assets' && target !== 'docs') || !plain(params)) return empty;
    const pairs = Object.entries(params);
    const allow: readonly string[] = keys[target];
    if (pairs.some(([key, value]) => !allow.includes(key) || !bounded(value, 1024))) return empty;
    ids.add(id);
    views.push({ id, name: name.trim(), target, params: Object.fromEntries(pairs) as SavedView['params'], created_at });
  }
  return size(JSON.stringify(views)) <= maxSize ? views : empty;
}

function parseStorage(value: string | null) {
  if (!value || size(value) > maxSize) return empty;
  try { return validatedViews(JSON.parse(value)); } catch { return empty; }
}

export function savedViewNameError(name: string) {
  if (!name.trim()) return t.shared.savedViews.enterFilterName;
  if (name.trim().length > 80) return t.shared.savedViews.filterNameTooLong;
  if (/\p{Cc}/u.test(name)) return t.shared.savedViews.filterNameInvalid;
  return '';
}

export function createSavedViewsStore(repoRoot: string, host?: SavedViewsHost): SavedViewsStore {
  const storage = `repograph.views.v1:${repoRoot}`;
  const bridge = host?.repographProjectViews;
  const listeners = new Set<() => void>();
  let queue: Promise<unknown> = Promise.resolve();
  let mutationSeq = 0;
  function read() {
    try { return bridge ? validatedViews(bridge.read()) : parseStorage(host?.localStorage.getItem(storage) ?? null); }
    catch { return empty; }
  }
  let views = read();
  function publish(next: readonly SavedView[]) {
    if (JSON.stringify(next) === JSON.stringify(views)) return;
    views = next;
    listeners.forEach(listener => listener());
  }
  function syncBridge() {
    if (!bridge?.refresh) return;
    const seq = mutationSeq;
    void Promise.resolve(bridge.refresh()).then(raw => {
      if (seq === mutationSeq) publish(validatedViews(raw));
    }).catch(() => {});
  }
  function onStorage(event: Event) {
    const storageEvent = event as StorageEvent;
    if (storageEvent.key !== null && storageEvent.key !== storage) return;
    try { if (storageEvent.storageArea !== host?.localStorage) return; } catch { return; }
    publish(read());
  }
  function onFocus() {
    if (bridge) syncBridge();
    else publish(read());
  }
  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1 && host) {
      if (bridge) {
        host.addEventListener('focus', onFocus);
        syncBridge();
      } else {
        host.addEventListener('storage', onStorage);
        publish(read());
      }
    }
    return () => {
      listeners.delete(listener);
      if (!listeners.size && host) {
        if (bridge) host.removeEventListener('focus', onFocus);
        else host.removeEventListener('storage', onStorage);
      }
    };
  }
  function nameFor(input: string) {
    const error = savedViewNameError(input);
    if (error) throw new UserFacingError(error);
    return input.trim();
  }
  function applyBrowser(current: readonly SavedView[], op: SavedViewMutation) {
    let next: SavedView[];
    let removed: { view: SavedView; index: number } | null | undefined;
    if (op.kind === 'save') {
      if (current.some(item => item.id === op.view.id)) throw new UserFacingError(t.shared.savedViews.duplicateFilterId);
      next = [...current, op.view];
    } else if (op.kind === 'rename') {
      const item = current.find(entry => entry.id === op.id);
      if (!item) throw new UserFacingError(t.shared.savedViews.filterNotFound);
      if (item.name === op.name) return { next: [...current], changed: false, removed };
      next = current.map(entry => entry === item ? { ...entry, name: op.name } : entry);
    } else if (op.kind === 'delete') {
      const index = current.findIndex(entry => entry.id === op.id);
      if (index === -1) return { next: [...current], changed: false, removed: null };
      removed = { view: current[index], index };
      next = current.filter((_, i) => i !== index);
    } else {
      if (current.some(item => item.id === op.view.id)) return { next: [...current], changed: false, removed };
      next = [...current];
      next.splice(Math.min(op.index, next.length), 0, op.view);
    }
    if (next.length > maxViews) throw new UserFacingError(t.shared.savedViews.tooManyFilters);
    const json = JSON.stringify(next);
    if (size(json) > maxSize) throw new UserFacingError(t.shared.savedViews.filterStorageFull);
    try {
      if (next.length) host?.localStorage.setItem(storage, json);
      else host?.localStorage.removeItem(storage);
    } catch { throw new UserFacingError(t.shared.general.saveFilterFailed); }
    return { next, changed: true, removed };
  }
  function mutate(op: SavedViewMutation): Promise<{ removed?: { view: SavedView; index: number } | null }> {
    const run = async () => {
      mutationSeq++;
      if (bridge) {
        let result: SavedViewMutationResult;
        try { result = await bridge.mutate(op); } catch {
          throw new UserFacingError(t.shared.general.saveFilterFailed);
        }
        if (!result?.ok) throw result?.error ? new Error(result.error) : new UserFacingError(t.shared.general.saveFilterFailed);
        publish(validatedViews(result.views));
        return { removed: result.removed };
      }
      const execute = () => {
        const latest = read();
        const { next, removed } = applyBrowser(latest, op);
        publish(next);
        return { removed };
      };
      const locks = host?.navigator?.locks;
      return locks ? locks.request(storage, execute) : execute();
    };
    const next = queue.then(run, run);
    queue = next.catch(() => {});
    return next;
  }
  return {
    snapshot: () => views, subscribe,
    async saveView(target: SavedViewTarget, input: Params, name: string) {
      const params = normalizeSavedParams(target, input);
      if (!Object.keys(params).length) throw new UserFacingError(t.shared.savedViews.applyFilterFirst);
      if (Object.values(params).some(value => !bounded(value, 1024))) throw new UserFacingError(t.shared.savedViews.filterInvalid);
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
      const view = { id, name: nameFor(name), target, params, created_at: new Date().toISOString() };
      await mutate({ kind: 'save', view });
      return view;
    },
    async renameView(id: string, input: string) {
      await mutate({ kind: 'rename', id, name: nameFor(input) });
    },
    async deleteView(id: string) {
      const { removed } = await mutate({ kind: 'delete', id });
      return removed ?? null;
    },
    async restoreView({ view, index }: { view: SavedView; index: number }) {
      await mutate({ kind: 'restore', view, index });
    },
  };
}

const stores = new Map<string, SavedViewsStore>();
const serverStore = createSavedViewsStore('');
const emptySnapshot = () => empty;

function savedViewsStore(repoRoot: string) {
  if (typeof window === 'undefined') return serverStore;
  let store = stores.get(repoRoot);
  if (!store) stores.set(repoRoot, store = createSavedViewsStore(repoRoot, window));
  return store;
}

export const savedViewsSnapshot = (repoRoot: string) => savedViewsStore(repoRoot).snapshot();

export function useSavedViews(repoRoot: string) {
  const store = savedViewsStore(repoRoot);
  const views = useSyncExternalStore(store.subscribe, store.snapshot, emptySnapshot);
  return { views, saveView: store.saveView, renameView: store.renameView, deleteView: store.deleteView, restoreView: store.restoreView };
}
