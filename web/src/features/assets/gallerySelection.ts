import { t } from '../../i18n';
import type { AssetItem } from '@contract';
import type { KeyboardEvent, MouseEvent } from 'react';
import { RequestError } from '../../api';
import type { api, AssetQuery } from '../../api';
import { errorMessage } from '../../api/hooks';
export const onlyPlans = (query: AssetQuery) => query.status?.length === 1 && query.status[0] === 'planned';

const keyboardEnter = new WeakSet<HTMLAnchorElement>();

export function markCardKeyDown(event: KeyboardEvent<HTMLAnchorElement>) {
  if (event.key === 'Enter') keyboardEnter.add(event.currentTarget);
}

export function clearCardKeyUp(event: KeyboardEvent<HTMLAnchorElement>) {
  if (event.key === 'Enter') keyboardEnter.delete(event.currentTarget);
}

export function toggleCardClick(event: MouseEvent<HTMLAnchorElement>, active: boolean, disabled: boolean, toggle: (range: boolean) => void) {
  const enter = event.detail === 0 && keyboardEnter.has(event.currentTarget);
  keyboardEnter.delete(event.currentTarget);
  if (!active || enter) return false;
  event.preventDefault();
  event.stopPropagation();
  if (!disabled) toggle(event.shiftKey);
  return true;
}

export interface PathSelection {
  paths: ReadonlySet<string>;
  anchor: string | null;
}

export const emptyPathSelection: PathSelection = { paths: new Set(), anchor: null };

export function togglePathSelection(selection: PathSelection, ordered: readonly Pick<AssetItem, 'path'>[], index: number, range: boolean): PathSelection {
  const { path } = ordered[index];
  const paths = new Set(selection.paths);
  const from = range && selection.anchor !== null ? ordered.findIndex(item => item.path === selection.anchor) : -1;
  if (from >= 0) {
    for (let i = Math.min(from, index); i <= Math.max(from, index); i++) paths.add(ordered[i].path);
    return { paths, anchor: selection.anchor };
  }
  if (!paths.delete(path)) paths.add(path);
  return { paths, anchor: path };
}

export function extendPathSelection(selection: PathSelection, members: readonly Pick<AssetItem, 'path'>[]): PathSelection {
  const paths = new Set(selection.paths);
  for (const { path } of members) paths.add(path);
  return { paths, anchor: null };
}

export function memberSelection(paths: ReadonlySet<string>, members: readonly string[]): boolean | 'mixed' {
  const count = members.reduce((total, path) => total + Number(paths.has(path)), 0);
  return count === 0 ? false : count === members.length ? true : 'mixed';
}


interface Draft extends PathSelection { route: string; revision: string }
type Operation = 'collect' | 'submit';
type Notice = { kind: 'stale' | 'error' | 'marquee'; text: string };
type SelectedItem = Pick<AssetItem, 'path' | 'cleanup' | 'protect' | 'category'>;
export interface SelectionState { draft: Draft | null; working: Operation | null; notice: Notice | null }
const idle: SelectionState = { draft: null, working: null, notice: null };
const stale: Notice = { kind: 'stale', text: t.assets.selection.theAssetIndexOrCatalogChangedSoTheSelectionWasClearedReviewAndSelectAgain };

export class GallerySelection {
  private state = idle;
  private listeners = new Set<() => void>();
  private collection: AbortController | null = null;
  private facts = new Map<string, SelectedItem>();
  constructor(private client: Pick<typeof api, 'collectAssetSelection'>, private route: () => string) {}

  selectedItems(draft: PathSelection) {
    return Array.from(draft.paths, path => this.facts.get(path)!);
  }
  categoryOf(path: string) { return this.facts.get(path)?.category; }

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private set(next: SelectionState) {
    if (this.state === next) return;
    this.state = next;
    this.listeners.forEach(listener => listener());
  }
  private end(notice: Notice | null = null) {
    this.collection?.abort();
    this.collection = null;
    this.facts.clear();
    this.set(notice ? { ...idle, notice } : idle);
  }
  reset = () => this.end();
  private currentDraft() {
    if (this.state.draft && this.state.draft.route !== this.route()) this.reset();
    return this.state.draft;
  }
  enter(revision: string | null) {
    if (revision === null || this.state.draft) return;
    this.set({ ...idle, draft: { route: this.route(), revision, ...emptyPathSelection } });
  }
  private writeDraft(revision: string | null) {
    const draft = this.currentDraft();
    if (!draft || this.state.working) return null;
    if (revision === draft.revision) return draft;
    this.end(stale);
    return null;
  }
  async reconcile(revision: string, visible: ReadonlyMap<string, SelectedItem>, partial: boolean, query: AssetQuery, signal: AbortSignal,
    resolve?: (signal: AbortSignal) => Promise<readonly SelectedItem[]>) {
    const draft = this.currentDraft();
    if (!draft || revision === draft.revision || this.state.working === 'submit') return;
    if (this.collection) {
      this.collection.abort();
      this.collection = null;
      this.set({ ...idle, draft });
    }
    let matches = visible;
    if (partial && [...draft.paths].some(path => !visible.has(path))) {
      try {
        matches = new Map((await (resolve ? resolve(signal) : this.client.collectAssetSelection(query, signal))).map(item => [item.path, item]));
      } catch (error) {
        if (!signal.aborted && this.currentDraft() === draft) this.failed(error, draft);
        return;
      }
    }
    if (signal.aborted || this.currentDraft() !== draft) return;
    const paths = new Set([...draft.paths].filter(path => matches.has(path)));
    this.facts = new Map(Array.from(paths, path => [path, matches.get(path)!]));
    const anchor = draft.anchor !== null && matches.has(draft.anchor) ? draft.anchor : null;
    this.set({ ...idle, draft: { ...draft, revision, paths, anchor } });
  }
  clear() {
    const draft = this.currentDraft();
    if (!draft || this.state.working === 'submit') return;
    this.collection?.abort();
    this.collection = null;
    this.facts.clear();
    this.set({ ...idle, draft: { ...draft, ...emptyPathSelection } });
  }
  toggle(ordered: readonly SelectedItem[], index: number, range: boolean) {
    const draft = this.currentDraft();
    if (!draft || this.state.working) return;
    const picked = togglePathSelection(draft, ordered, index, range);
    const item = ordered[index];
    if (!picked.paths.has(item.path)) this.facts.delete(item.path);
    else if (!range) this.facts.set(item.path, item);
    else for (const row of ordered) if (picked.paths.has(row.path)) this.facts.set(row.path, row);
    this.set({ ...idle, draft: { ...draft, ...picked } });
  }
  async selectMembers(revision: string, resolve: (signal: AbortSignal) => Promise<readonly SelectedItem[]>, toggle = false) {
    this.enter(revision);
    const draft = this.writeDraft(revision);
    if (!draft) return;
    const controller = this.collection = new AbortController();
    const pending: SelectionState = { draft, working: 'collect', notice: null };
    this.set(pending);
    try {
      const items = await resolve(controller.signal);
      if (this.state !== pending || !this.currentDraft()) return;
      const paths = toggle ? new Set(draft.paths) : new Set<string>();
      if (!toggle) this.facts.clear();
      const remove = toggle && items.length > 0 && items.every(item => paths.has(item.path));
      for (const item of items) {
        if (remove) { paths.delete(item.path); this.facts.delete(item.path); }
        else { paths.add(item.path); this.facts.set(item.path, item); }
      }
      if (!paths.size) this.end();
      else this.set({ ...idle, draft: { ...draft, paths, anchor: null } });
    } catch (error) {
      if (this.state === pending && this.currentDraft()) {
        if (error instanceof RequestError && error.status === 409) this.end(stale);
        else this.set({ draft: draft.paths.size ? draft : null, working: null, notice: { kind: 'marquee', text: errorMessage(error) } });
      }
    } finally {
      if (this.collection === controller) this.collection = null;
    }
  }
  async selectArea(revision: string, add: boolean, resolve: (signal: AbortSignal) => Promise<readonly SelectedItem[]>) {
    this.enter(revision);
    const draft = this.writeDraft(revision);
    if (!draft) return;
    const controller = this.collection = new AbortController();
    const pending: SelectionState = { draft, working: 'collect', notice: null };
    this.set(pending);
    try {
      const items = await resolve(controller.signal);
      if (this.state !== pending || !this.currentDraft()) return;
      if (!add) this.facts.clear();
      for (const item of items) this.facts.set(item.path, item);
      const picked = extendPathSelection(add ? draft : emptyPathSelection, items);
      this.set({ ...idle, draft: { ...draft, ...picked } });
    } catch (error) {
      if (this.state === pending && this.currentDraft()) this.set({ draft, working: null,
        notice: { kind: 'marquee', text: t.assets.selection.marqueeError(errorMessage(error)) } });
    } finally {
      if (this.collection === controller) this.collection = null;
    }
  }
  private failed(error: unknown, draft: Draft) {
    if (error instanceof Error && error.name === 'AbortError') {
      this.set({ ...idle, draft });
    } else if (error instanceof RequestError && error.status === 409) {
      this.end(stale);
    } else {
      this.set({ draft, working: null, notice: { kind: 'error', text: errorMessage(error) } });
    }
  }
  collect(query: AssetQuery) {
    return this.gather(query, (_draft, ordered) => ({ paths: new Set(ordered), anchor: null }));
  }

  toggleRange(query: AssetQuery, path: string) {
    return this.gather(query, (draft, ordered) => {
      const index = ordered.indexOf(path);
      if (index < 0) return draft;
      const from = draft.anchor === null ? -1 : ordered.indexOf(draft.anchor);
      if (from < 0) return togglePathSelection(draft, [{ path }], 0, false);
      const paths = new Set(draft.paths);
      for (let i = Math.min(from, index); i <= Math.max(from, index); i++) paths.add(ordered[i]);
      return { paths, anchor: draft.anchor };
    });
  }

  private async gather(query: AssetQuery, select: (draft: Draft, ordered: string[]) => PathSelection) {
    const draft = this.currentDraft();
    if (!draft || this.state.working || onlyPlans(query)) return;
    const controller = this.collection = new AbortController();
    const pending: SelectionState = { draft, working: 'collect', notice: null };
    this.set(pending);
    try {
      const items = await this.client.collectAssetSelection(query, controller.signal);
      if (this.state !== pending || !this.currentDraft()) return;
      const picked = select(draft, items.map(item => item.path));
      for (const item of items) if (picked.paths.has(item.path)) this.facts.set(item.path, item);
      this.set({ ...idle, draft: { ...draft, ...picked } });
    } catch (error) {
      if (this.state === pending && this.currentDraft()) this.failed(error, draft);
    } finally {
      if (this.collection === controller) this.collection = null;
    }
  }
  async perform<T>(revision: string | null, expected: PathSelection, write: () => Promise<T>): Promise<T | null> {
    const draft = this.writeDraft(revision);
    if (!draft?.paths.size || draft !== expected) return null;
    const pending: SelectionState = { draft, working: 'submit', notice: null };
    this.set(pending);
    try {
      const result = await write();
      if (this.state !== pending || !this.currentDraft()) return null;
      this.end();
      return result;
    } catch (error) {
      if (this.state === pending && this.currentDraft()) {
        if (error instanceof RequestError && error.status === 409) this.end(stale);
        else this.set({ ...idle, draft });
      }
      throw error;
    }
  }
}

export function watchSelectionScope(selection: GallerySelection, navigation: EventTarget, resetOnEvent = () => true) {
  const reset = () => { if (resetOnEvent()) selection.reset(); };
  navigation.addEventListener('hashchange', reset);
  navigation.addEventListener('popstate', reset);
  return () => {
    navigation.removeEventListener('hashchange', reset);
    navigation.removeEventListener('popstate', reset);
    selection.reset();
  };
}
