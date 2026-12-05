import type { AssetItem, BulkAssetResult, FolderSetPreview, SetDetail, WriteResult } from '@contract';
import { RequestError } from '../../api';
import type { api, AssetQuery } from '../../api';
import { errorMessage } from '../../api/hooks';
export const onlyPlans = (query: AssetQuery) => query.status?.length === 1 && query.status[0] === 'planned';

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

/** Subject folders preselect all ungrouped files; collection folders keep only the clicked/selected item(s) checked so users explicitly pick members. */
export function initialFolderSetSelection(
  preview: Pick<FolderSetPreview, 'subject_folder'> & { items: readonly Pick<AssetItem, 'path'>[] },
  selectedPaths: readonly string[],
): Set<string> {
  if (preview.subject_folder) {
    return new Set(preview.items.map(item => item.path));
  }
  const seeded = new Set(selectedPaths);
  return new Set(preview.items.map(item => item.path).filter(path => seeded.has(path)));
}

interface Draft extends PathSelection { route: string; revision: string }
type Operation = 'collect' | 'submit';
type Notice = { kind: 'result'; result: BulkAssetResult } | { kind: 'stale' | 'denied'; text: string }
  | { kind: 'error'; operation: Operation; text: string };
export interface SelectionState { draft: Draft | null; working: Operation | null; notice: Notice | null }
const idle: SelectionState = { draft: null, working: null, notice: null };
const stale: Notice = { kind: 'stale', text: '素材索引或圖錄已更新，已清除選取。請重新檢視後再選取。' };

/** One wall owns one session. Only an explicit submit writes; a retired request cannot publish into a new session. */
export class GallerySelection {
  private state = idle;
  private listeners = new Set<() => void>();
  private collection: AbortController | null = null;
  constructor(private client: Pick<typeof api, 'collectAssetPaths' | 'patchAssets'>, private route: () => string) {}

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
    this.set(notice ? { ...idle, notice } : idle);
  }
  reset = () => this.end();
  private currentDraft() {
    // location.hash changes before the navigation event is delivered.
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
  /** Advance the write token only after checking membership against the refreshed filter. */
  async reconcile(revision: string, visible: Pick<ReadonlySet<string>, 'has'>, partial: boolean, query: AssetQuery, signal: AbortSignal) {
    const draft = this.currentDraft();
    if (!draft || revision === draft.revision || this.state.working === 'submit') return;
    if (this.collection) {
      this.collection.abort();
      this.collection = null;
      this.set({ ...idle, draft });
    }
    let matches = visible;
    // Full-filter selections can include unloaded pages. Do not drop those paths, or silently rebase them.
    if (partial && [...draft.paths].some(path => !visible.has(path))) {
      try {
        matches = new Set(await this.client.collectAssetPaths(query, signal));
      } catch (error) {
        if (!signal.aborted && this.currentDraft() === draft) this.failed(error, 'collect', draft);
        return;
      }
    }
    if (signal.aborted || this.currentDraft() !== draft) return;
    const paths = new Set([...draft.paths].filter(path => matches.has(path)));
    const anchor = draft.anchor !== null && matches.has(draft.anchor) ? draft.anchor : null;
    this.set({ ...idle, draft: { ...draft, revision, paths, anchor } });
  }
  clear() {
    const draft = this.currentDraft();
    if (!draft || this.state.working === 'submit') return;
    this.collection?.abort();
    this.collection = null;
    this.set({ ...idle, draft: { ...draft, ...emptyPathSelection } });
  }
  toggle(ordered: readonly Pick<AssetItem, 'path'>[], index: number, range: boolean) {
    const draft = this.currentDraft();
    if (!draft || this.state.working) return;
    this.set({ ...idle, draft: { ...draft, ...togglePathSelection(draft, ordered, index, range) } });
  }
  selectOnly(path: string, revision: string | null) {
    if (this.state.working) return;
    const draft = this.currentDraft();
    const token = draft?.revision ?? revision;
    if (token === null) return;
    this.set({ ...idle, draft: { route: this.route(), revision: token, paths: new Set([path]), anchor: path } });
  }
  moveDraft(expected?: PathSelection | null) {
    const draft = this.currentDraft();
    return draft?.paths.size && !this.state.working && (expected === undefined || expected === draft) ? draft : null;
  }
  private failed(error: unknown, operation: Operation, draft: Draft) {
    if (operation === 'collect' && error instanceof Error && error.name === 'AbortError') {
      // A newer catalog sample superseded the read; keep the last verified paths until it arrives.
      this.set({ ...idle, draft });
    } else if (error instanceof RequestError && error.status === 409 || error instanceof Error && error.name === 'AbortError') {
      this.end(stale);
    } else if (error instanceof RequestError && error.code === 'read_only') {
      this.end({ kind: 'denied', text: '伺服器不允許寫入圖錄，未加入清理籃。' });
    } else {
      this.set({ draft, working: null, notice: { kind: 'error', operation, text: errorMessage(error) } });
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
      const all = await this.client.collectAssetPaths(query, controller.signal);
      if (this.state !== pending || !this.currentDraft()) return;
      this.set({ ...idle, draft: { ...draft, ...select(draft, all) } });
    } catch (error) {
      if (this.state === pending && this.currentDraft()) this.failed(error, 'collect', draft);
    } finally {
      if (this.collection === controller) this.collection = null;
    }
  }
  async submit(writable: boolean, revision: string | null) {
    if (!writable) return;
    const draft = this.writeDraft(revision);
    if (!draft?.paths.size) return;
    const pending: SelectionState = { draft, working: 'submit', notice: null };
    this.set(pending);
    try {
      const { item } = await this.client.patchAssets({ paths: [...draft.paths], patch: { cleanup: 'to_clean' } }, draft.revision);
      if (this.state === pending && this.currentDraft()) this.end({ kind: 'result', result: item });
    } catch (error) {
      if (this.state === pending && this.currentDraft()) this.failed(error, 'submit', draft);
    }
  }

  async create(title: string, category: string | null, revision: string | null, createSet: typeof api.createSet): Promise<SetDetail | null> {
    const name = title.trim();
    return name ? this.writeSet(2, revision, (paths, token) => createSet({ title: name, category, paths }, token)) : null;
  }

  join(id: string, revision: string | null, patchSet: typeof api.patchSet): Promise<SetDetail | null> {
    return this.writeSet(1, revision, (paths, token) => patchSet(id, { add: paths }, token));
  }

  private async writeSet(minimum: number, revision: string | null,
    write: (paths: string[], revision: string) => Promise<WriteResult<SetDetail | null>>): Promise<SetDetail | null> {
    const draft = this.writeDraft(revision);
    if (!draft || draft.paths.size < minimum) return null;
    const pending: SelectionState = { draft, working: 'submit', notice: null };
    this.set(pending);
    try {
      const { item } = await write([...draft.paths], draft.revision);
      if (this.state !== pending || !this.currentDraft()) return null;
      this.end();
      return item;
    } catch (error) {
      if (this.state === pending && this.currentDraft()) {
        if (error instanceof RequestError && error.status === 409) this.end(stale);
        else this.set({ ...idle, draft });
      }
      throw error;
    }
  }
}

export function watchSelectionScope(selection: GallerySelection, navigation: EventTarget) {
  navigation.addEventListener('hashchange', selection.reset);
  navigation.addEventListener('popstate', selection.reset);
  return () => {
    navigation.removeEventListener('hashchange', selection.reset);
    navigation.removeEventListener('popstate', selection.reset);
    selection.reset();
  };
}
