import { hashKey, QueriesObserver, QueryCache, QueryClient, QueryObserver, notifyManager } from '@tanstack/query-core';
import type { QueryFunctionContext, QueryKey } from '@tanstack/query-core';
import type { AssetItem, AssetPage, PreviewerDescription, PreviewSwapList, PreviewWriteResult } from '@contract';
import { RequestError } from './client';
import type { AssetQuery, Client, ReadArgs, ReadData, ReadMethod } from './client';
import { ScanStore } from './scan';

type Scope = 'catalog' | 'hygiene' | 'trash';
const dependencies: Record<string, Partial<Record<Scope, true>> | undefined> = {
  planned: { catalog: true }, hygiene: { hygiene: true },
  cleanupPlan: { catalog: true, hygiene: true }, trash: { trash: true },
  overview: { catalog: true, hygiene: true }, asset: { catalog: true, hygiene: true },
  assets: { catalog: true, hygiene: true }, assetPages: { catalog: true, hygiene: true }, review: { catalog: true, hygiene: true },
  sets: { catalog: true, hygiene: true }, set: { catalog: true, hygiene: true }, setSimilar: { catalog: true, hygiene: true }, setFolder: { catalog: true, hygiene: true },
  taxonomy: { catalog: true }, docs: { catalog: true }, doc: { catalog: true }, unit: { catalog: true, hygiene: true },
  docShelves: { catalog: true }, docPage: { catalog: true },
};
type Readers = { [M in ReadMethod]: (args: ReadArgs<M>, signal: AbortSignal) => Promise<ReadData<M>> };

export type CatalogPage = AssetPage & { revision: string | null; generation: number };
export interface PreviewTarget {
  path: string;
  previewer: string;
  description: PreviewerDescription;
  scenes: [string, ...string[]];
}
type PageAddress = Pick<AssetQuery, 'offset' | 'limit' | 'layout' | 'path_at' | 'set_at'>;

export function createApiState(transport: Client) {
  const queries = new QueryCache();
  const cache = new QueryClient({ queryCache: queries, defaultOptions: { queries: {
    retry: false, networkMode: 'always', structuralSharing: false, staleTime: Infinity,
    refetchOnMount: query => queries.get(query.queryHash) === query ? true : 'always',
  } } });
  let revision: string | null = null;
  let assetGeneration = 0;
  let plannedEpoch = new AbortController();
  let detailEpoch = new AbortController();
  const samplingRevision = new Map<QueryKey, AbortSignal>();

  function invalidate(scope: Scope | 'scan', { observedPlan = false, hygiene = false } = {}) {
    if (scope !== 'trash') {
      assetGeneration++;
      detailEpoch.abort();
      detailEpoch = new AbortController();
      if (scope === 'scan' || (scope === 'catalog' && !observedPlan)) {
        plannedEpoch.abort();
        plannedEpoch = new AbortController();
      }
    }
    notifyManager.batch(() => {
      const affected = queries.findAll({ predicate: ({ queryKey }) => {
        const name = String(queryKey[0]);
        if (observedPlan && (name === 'planned' || samplingRevision.has(queryKey))) return false;
        return scope === 'scan' || !!dependencies[name]?.[scope] || (hygiene && !!dependencies[name]?.hygiene);
      } });
      const observers = affected.flatMap(query => query.observers);
      for (const query of affected) {
        const name = query.queryKey[0];
        const keep = query.getObserversCount() && name !== 'cleanupPlan' && name !== 'trash' &&
          (scope !== 'catalog' || name !== 'setSimilar');
        const { data, dataUpdatedAt } = query.state;
        queries.remove(query);
        if (keep && data !== undefined) {
          cache.setQueryData(query.queryKey, data, { updatedAt: dataUpdatedAt });
          void cache.invalidateQueries({ queryKey: query.queryKey, exact: true, refetchType: 'none' });
        }
      }
      for (const observer of observers) observer.setOptions(observer.options);
    });
  }

  const scan = new ScanStore(transport, (meta, previous) => {
    const catalog = (meta.catalog_version !== previous?.catalog_version || meta.catalog_revision !== previous?.catalog_revision)
      && meta.catalog_revision !== revision;
    const hygiene = !!previous && previous.hygiene.state !== meta.hygiene.state;
    if (catalog) revision = meta.catalog_revision;
    if (meta.scan.version !== (previous?.scan.version ?? 0)) invalidate('scan');
    else if (catalog) invalidate('catalog', { hygiene });
    else if (hygiene) invalidate('hygiene');
    if (previous && previous.read_only !== meta.read_only) void cache.invalidateQueries({ queryKey: ['previewSwaps'] });
  });
  const readers: Readers = {
    overview: (_, signal) => transport.overview(signal),
    tree: ([path, noise], signal) => transport.tree(path, noise, signal),
    text: ([path], signal) => transport.text(path, signal),
    refs: ([path], signal) => transport.refs(path, signal),
    assets: ([query], signal) => transport.assets(query, signal),
    asset: ([path], signal) => transport.asset(path, signal),
    sets: ([query], signal) => transport.sets(query, signal),
    set: ([id], signal) => transport.set(id, signal),
    setSimilar: ([id, limit], signal) => transport.setSimilar(id, limit, signal),
    setFolder: ([path], signal) => transport.setFolder(path, signal),
    taxonomy: (_, signal) => transport.taxonomy(signal),
    planned: async (_, signal) => {
      const list = await transport.planned(signal);
      signal.throwIfAborted();
      if (revision !== list.revision) {
        revision = list.revision;
        invalidate('catalog', { observedPlan: true });
      }
      return list;
    },
    cleanupPlan: (_, signal) => transport.cleanupPlan(signal),
    trash: (_, signal) => transport.trash(signal),
    docs: (_, signal) => transport.docs(signal),
    docShelves: (_, signal) => transport.docShelves(signal),
    docPage: ([query], signal) => transport.docPage(query, signal),
    doc: ([path], signal) => transport.doc(path, signal),
    units: (_, signal) => transport.units(signal),
    unit: ([type, id], signal) => transport.unit(type, id, signal),
    hygiene: (_, signal) => transport.hygiene(signal),
    gitSummary: (_, signal) => transport.gitSummary(signal),
    gitStatus: (_, signal) => transport.gitStatus(signal),
    gitLog: ([query], signal) => transport.gitLog(query, signal),
    gitCommit: ([sha], signal) => transport.gitCommit(sha, signal),
    gitDiff: ([path, rev], signal) => transport.gitDiff(path, rev, signal),
    judgeTools: (_, signal) => transport.judgeTools(signal),
    judgeTool: ([id], signal) => transport.judgeTool(id, signal),
    judgeModels: ([id], signal) => transport.judgeModels(id, signal),
    judgeConfig: ([id], signal) => transport.judgeConfig(id, signal),
    previewStatus: (_, signal) => transport.previewStatus(signal),
    previewScenes: ([path], signal) => transport.previewScenes(path, signal),
    previewCandidates: ([target, q], signal) => transport.previewCandidates(target, q, signal),
    previewSwaps: ([target], signal) => transport.previewSwaps(target, signal),
  };

  function options<M extends ReadMethod>(name: M, args: ReadArgs<M>) {
    const live = name === 'asset' || name === 'planned' || name === 'cleanupPlan' || name === 'trash' || name === 'gitSummary' || name === 'gitStatus' ||
      name === 'setSimilar' || name === 'setFolder' || name === 'gitLog' || (name === 'gitDiff' && (!args[1] || args[1] === 'WORKTREE')) ||
      name === 'judgeTools' || name === 'judgeTool' || name === 'judgeModels' || name === 'judgeConfig' || name === 'previewStatus' ||
      name === 'previewScenes' || name === 'previewCandidates' || name === 'previewSwaps';
    return { queryKey: [name, ...args], queryFn: ({ signal }: QueryFunctionContext) => readers[name](args, signal),
      staleTime: live ? 0 : name !== 'set' && dependencies[name]?.catalog ? 15_000 : Infinity };
  }

  async function planned(caller?: AbortSignal) {
    const signal = caller ? AbortSignal.any([caller, plannedEpoch.signal]) : plannedEpoch.signal;
    signal.throwIfAborted();
    const request = options('planned', []);
    const pin = new QueryObserver(cache, { ...request, enabled: false });
    const release = pin.subscribe(() => {});
    signal.addEventListener('abort', release, { once: true });
    try {
      const list = await cache.query(request);
      signal.throwIfAborted();
      return list;
    } finally {
      signal.removeEventListener('abort', release);
      release();
    }
  }

  function reviewOptions(path: string) {
    return { queryKey: ['review', path], staleTime: 0, queryFn: async ({ signal, queryKey }: QueryFunctionContext) => {
      samplingRevision.set(queryKey, signal);
      let base: string;
      try {
        base = (await planned(signal)).revision;
      } finally {
        if (samplingRevision.get(queryKey) === signal) samplingRevision.delete(queryKey);
      }
      signal.throwIfAborted();
      return { revision: base, asset: await transport.asset(path, signal) };
    } };
  }

  function write<A extends unknown[], T extends { revision: string }>(operation: (...args: A) => Promise<T>, editsConfig = false) {
    return async (...args: A) => {
      try {
        const before = revision;
        const result = await operation(...args);
        if (revision !== result.revision || (editsConfig && before === revision)) {
          revision = result.revision;
          invalidate('catalog');
        }
        return result;
      } catch (error) {
        if (error instanceof RequestError && (error.status === 409 || error.code === 'protected')) invalidate('catalog');
        throw error;
      }
    };
  }

  async function collectAssets<T>(query: AssetQuery, caller: AbortSignal, select: (item: AssetItem) => T) {
    const signal = AbortSignal.any([caller, detailEpoch.signal]);
    const filters = { ...query, limit: 500 };
    function checkScan() {
      signal.throwIfAborted();
      const { meta, rescanning } = scan.getSnapshot();
      if (rescanning || (meta && meta.scan.state !== 'ready')) throw new Error('專案正在重新建立索引，請稍後重新選取。');
    }
    async function sampleRevision() {
      const list = await transport.planned(signal);
      checkScan();
      const changed = revision !== null && revision !== list.revision;
      revision = list.revision;
      if (changed) {
        invalidate('catalog');
        throw new Error('圖錄已變更，請重新選取。');
      }
      return list.revision;
    }
    checkScan();
    await sampleRevision();
    const paths = new Set<string>();
    const items: T[] = [];
    let total: number | undefined;
    do {
      checkScan();
      const offset = paths.size;
      const page = await transport.assets({ ...filters, offset }, signal);
      checkScan();
      for (const item of page.items) { paths.add(item.path); items.push(select(item)); }
      if (page.offset !== offset || (total !== undefined && total !== page.total) || paths.size > page.total ||
        paths.size !== offset + page.items.length || (!page.items.length && offset < page.total)) {
        throw new Error('篩選結果已變更，請重新選取。');
      }
      total = page.total;
    } while (paths.size < total);
    const token = await sampleRevision();
    checkScan();
    return { items, revision: token };
  }

  function assetPageOptions(query: AssetQuery, address: PageAddress) {
    return {
      queryKey: ['assetPages', hashKey([query]), address],
      queryFn: async ({ signal }: QueryFunctionContext): Promise<CatalogPage> => {
        const base = revision, generation = assetGeneration;
        return { ...await transport.assets({ ...query, ...address }, signal), revision: base, generation };
      },
    };
  }

  async function publishPreviewWrite(result: PreviewWriteResult) {
    const { swap } = result;
    const queryKey = ['previewSwaps', swap.target];
    await cache.cancelQueries({ queryKey, exact: true });
    cache.setQueryData<PreviewSwapList>(queryKey, previous => {
      const swaps = previous?.swaps;
      return { swaps: swaps?.some(entry => entry.id === swap.id) ? swaps.map(entry => entry.id === swap.id ? swap : entry)
        : [swap, ...(swaps?.slice(0, 19) ?? [])] };
    });
    void cache.invalidateQueries({ queryKey, exact: true });
    if (result.refreshed) void scan.filesChanged();
    return result;
  }

  function loadRead<M extends ReadMethod>(name: M, args: ReadArgs<M>) {
    return cache.fetchQuery({ ...options(name, args), staleTime: Infinity });
  }

  async function loadPreviewTarget(path: string, signal?: AbortSignal): Promise<PreviewTarget | null> {
    const ext = /[^/.]\.([^/.]+)$/.exec(path)?.[1].toLowerCase();
    if (!ext || signal?.aborted) return null;
    try {
      const { previewers } = await loadRead('previewStatus', []);
      const supports = (item: typeof previewers[number]) => item.enabled &&
        item.description?.target_extensions.some(value => value.replace(/^\./, '').toLowerCase() === ext);
      if (signal?.aborted || !previewers.some(supports)) return null;
      const { previewer, using: [first, ...rest] } = await loadRead('previewScenes', [path]);
      const description = previewers.find(item => item.id === previewer && supports(item))?.description;
      return first && description && !signal?.aborted ? { path, previewer, description, scenes: [first, ...rest] } : null;
    } catch { return null; }
  }

  return {
    scan,
    read: <M extends ReadMethod>(name: M, args: ReadArgs<M>) => new QueryObserver(cache, options(name, args)),
    loadRead, loadPreviewTarget,
    review: (path: string) => new QueryObserver(cache, reviewOptions(path)),
    loadReview: (path: string) => cache.fetchQuery({ ...reviewOptions(path), staleTime: Infinity }),
    assetPage: (query: AssetQuery, address: PageAddress = {}) => new QueryObserver(cache, assetPageOptions(query, address)),
    loadAssetPage: (query: AssetQuery, address: PageAddress) => cache.fetchQuery(assetPageOptions(query, address)),
    assetWindow: (query: AssetQuery) => {
      const observer = new QueriesObserver(cache, []);
      const key = hashKey([query]);
      return { observer, setOffsets: (offsets: number[]) => observer.setQueries(offsets.map(offset => assetPageOptions(query, { offset }))),
        offsetAt: (index: number) => (observer.getObservers()[index]?.options.queryKey[2] as PageAddress | undefined)?.offset,
        cachedAt: (offset: number) => cache.getQueryData<CatalogPage>(['assetPages', key, { offset }]) };
    },
    cachedAssetPages: (query: AssetQuery, generation: number) =>
      cache.getQueriesData<CatalogPage>({ queryKey: ['assetPages', hashKey([query])] })
        .flatMap(([, page]) => page?.generation === generation && page.items.length ? [page] : []),
    api: {
      planned,
      collectAssetPaths: async (query: AssetQuery, signal: AbortSignal) =>
        (await collectAssets(query, signal, item => item.path)).items,
      collectAssetSuggestions: (query: AssetQuery, signal: AbortSignal) =>
        collectAssets({ ...query, suggested: true }, signal, ({ path, suggestion, set }) => ({ path, suggestion, set })),
      collectAssetMemberships: async (query: AssetQuery, signal: AbortSignal) =>
        (await collectAssets({ ...query, sets: undefined, suggested: undefined, suggestion: undefined }, signal,
          ({ path, set }) => ({ path, set: set?.id ?? null }))).items,
      asset: async (path: string, signal?: AbortSignal) => {
        const current = signal ? AbortSignal.any([signal, detailEpoch.signal]) : detailEpoch.signal;
        current.throwIfAborted();
        const asset = await transport.asset(path, current);
        current.throwIfAborted();
        return asset;
      },
      set: (id: string) => cache.fetchQuery(options('set', [id])),
      addPlan: write(transport.addPlan), patchPlan: write(transport.patchPlan),
      createSet: write(transport.createSet), patchSet: write(transport.patchSet),
      stackSet: write(transport.stackSet),
      confirmSet: write(transport.confirmSet), deleteSet: write(transport.deleteSet),
      deletePlan: write(transport.deletePlan), patchAsset: write(transport.patchAsset),
      patchAssets: write(transport.patchAssets),
      patchDoc: write(transport.patchDoc),
      docSuggestionPaths: transport.docSuggestionPaths,
      moveUnit: async (...args: Parameters<Client['moveUnit']>) => {
        const result = await transport.moveUnit(...args);
        await scan.filesChanged();
        return result;
      },
      acceptSuggestions: write(transport.acceptSuggestions), dismissSuggestions: write(transport.dismissSuggestions),
      createAssetCategory: write(transport.createAssetCategory, true),
      patchAssetCategory: write(transport.patchAssetCategory, true),
      deleteAssetCategory: write(transport.deleteAssetCategory, true),
      moveAssets: write(transport.moveAssets),
      undo: write(transport.undo, true),
      startRehome: transport.startRehome,
      judge: transport.judge,
      enablePreviewer: async (input: Parameters<Client['enablePreviewer']>[0]) => {
        const queryKey = ['previewStatus'];
        const result = await transport.enablePreviewer(input);
        await cache.cancelQueries({ queryKey, exact: true });
        cache.setQueryData(queryKey, result);
        void cache.invalidateQueries({ queryKey: ['previewScenes'], refetchType: 'none' });
        return result;
      },
      openPreview: transport.openPreview,
      previewSession: transport.previewSession,
      closePreview: transport.closePreview,
      previewTrial: transport.previewTrial,
      selectPreview: transport.selectPreview,
      previewFrame: transport.previewFrame,
      applyPreview: async (input: Parameters<Client['applyPreview']>[0]) => publishPreviewWrite(await transport.applyPreview(input)),
      undoPreview: async (input: Parameters<Client['undoPreview']>[0]) => publishPreviewWrite(await transport.undoPreview(input)),
      refreshCatalog: () => invalidate('catalog'),
      applyCleanup: async (input: Parameters<Client['applyCleanup']>[0]) => {
        const result = await transport.applyCleanup(input);
        await scan.filesChanged();
        return result;
      },
      restoreTrash: async (input: Parameters<Client['restoreTrash']>[0]) => {
        const result = await transport.restoreTrash(input);
        await scan.filesChanged();
        return result;
      },
      purgeTrash: async (input: Parameters<Client['purgeTrash']>[0]) => {
        const result = await transport.purgeTrash(input);
        invalidate('trash');
        return result;
      },
      fileUrl: (path: string, version?: string | number) => transport.fileUrl(path, version ?? scan.getSnapshot().meta?.scan.version),
      blobUrl: transport.blobUrl, fileBlob: transport.fileBlob,
      thumbUrl: (path: string, width: number, mtime: string) => {
        if (!mtime) throw new TypeError('縮圖缺少檔案版本。');
        return transport.thumbUrl(path, width, mtime);
      },
    },
  };
}
