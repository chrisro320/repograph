import { hashKey, InfiniteQueryObserver, QueriesObserver, QueryCache, QueryClient, QueryObserver, notifyManager } from '@tanstack/query-core';
import type { QueryFunctionContext, QueryKey } from '@tanstack/query-core';
import type { AssetDetail, AssetItem, AssetPage, GitLog, JudgeBatch, Meta } from '@contract';
import { t } from '../i18n';
import { RequestError, UserFacingError } from './client';
import type { AssetQuery, Client, LogQuery, ReadArgs, ReadData, ReadMethod } from './client';
import { ScanStore } from './scan';

type Scope = 'catalog' | 'hygiene' | 'trash' | 'checks' | 'extracts' | 'views';
const dependencies: Record<string, Partial<Record<Scope, true>> | undefined> = {
  planned: { catalog: true }, hygiene: { hygiene: true },
  cleanupPlan: { catalog: true, hygiene: true }, trash: { trash: true },
  overview: { catalog: true, hygiene: true }, asset: { catalog: true, hygiene: true },
  assets: { catalog: true, hygiene: true }, assetPages: { catalog: true, hygiene: true }, review: { catalog: true, hygiene: true },
  sets: { catalog: true, hygiene: true }, set: { catalog: true, hygiene: true }, setSimilar: { catalog: true, hygiene: true }, setFolder: { catalog: true, hygiene: true },
  setCandidates: { catalog: true },
  extracts: { extracts: true }, modules: { catalog: true, extracts: true }, impact: { catalog: true, extracts: true }, drift: { catalog: true, extracts: true },
  taxonomy: { catalog: true }, docs: { catalog: true }, doc: { catalog: true }, unit: { catalog: true, hygiene: true },
  docShelves: { catalog: true }, docPage: { catalog: true }, pluginChecks: { checks: true }, docContent: { extracts: true }, panels: { views: true }, preview: { views: true },
  search: { extracts: true }, searchExcerpt: { extracts: true },
  judgeBatch: { catalog: true }, judgeDisputes: { catalog: true },
};
type Readers = { [M in ReadMethod]: (args: ReadArgs<M>, signal: AbortSignal) => Promise<ReadData<M>> };

export type CatalogPage = AssetPage & { revision: string | null; generation: number };
type PageAddress = Pick<AssetQuery, 'offset' | 'limit' | 'layout' | 'path_at' | 'set_at'>;
type HistoryCursor = { skip: number; after?: string };

export function createApiState(transport: Client) {
  const queries = new QueryCache();
  const cache = new QueryClient({ queryCache: queries, defaultOptions: { queries: {
    retry: false, networkMode: 'always', structuralSharing: false, staleTime: Infinity,
    refetchOnMount: query => queries.get(query.queryHash) === query ? true : 'always',
  } } });
  let revision: string | null = null;
  let head: string | null = null;
  let lineage = new Set<string>();
  let writing: Promise<unknown> = Promise.resolve();
  let assetGeneration = 0;
  let plannedEpoch = new AbortController();
  let detailEpoch = new AbortController();
  const samplingRevision = new Map<QueryKey, AbortSignal>();
  const revisionListeners = new Set<() => void>();

  function setRevision(next: string | null) {
    if (revision === next) return;
    revision = next;
    for (const notify of revisionListeners) notify();
  }

  const expiredUndo = () => new RequestError(409, 'conflict', t.errors.expiredUndo, { cause: new UserFacingError(t.errors.expiredUndo) });

  function observe(next: string) {
    if (lineage.has(next)) return;
    lineage = new Set([next]);
    head = next;
  }

  function invalidate(scope: Scope | 'scan', { observedPlan = false, hygiene = false } = {}) {
    if (scope !== 'trash' && scope !== 'checks' && scope !== 'extracts' && scope !== 'views') {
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
    const checks = !!previous && (previous.checks.finished !== meta.checks.finished || previous.checks.plugins.join() !== meta.checks.plugins.join());
    const extracts = !!previous && (previous.extracts.finished !== meta.extracts.finished || previous.extracts.plugins.join() !== meta.extracts.plugins.join());
    const viewKey = (value: Meta) => [...value.panels, ...value.previewers].map(plugin => `${plugin.id}:${plugin.revision}`).join();
    const views = !!previous && viewKey(previous) !== viewKey(meta);
    if (catalog) {
      setRevision(meta.catalog_revision);
      if (meta.catalog_revision) observe(meta.catalog_revision);
    }
    if (meta.scan.version !== (previous?.scan.version ?? 0)) {
      invalidate('scan');
      warmPackSuggestions();
    }
    else {
      if (catalog) invalidate('catalog', { hygiene });
      else if (hygiene) invalidate('hygiene');
      if (checks) invalidate('checks');
      if (extracts) invalidate('extracts');
      if (views) invalidate('views');
    }
  });
  const fileMutation = <T, R>(mutate: (input: T) => Promise<R>) => async (input: T) => {
    const result = await mutate(input);
    await scan.filesChanged();
    return result;
  };

  const readers: Readers = {
    overview: (_, signal) => transport.overview(signal),
    tree: ([path, noise], signal) => transport.tree(path, noise, signal),
    text: ([path], signal) => transport.text(path, signal),
    structure: ([path], signal) => transport.structure(path, signal),
    refs: ([path], signal) => transport.refs(path, signal),
    extracts: ([path], signal) => transport.extracts(path, signal),
    modules: ([query], signal) => transport.modules(query, signal),
    impact: ([path, noise], signal) => transport.impact(path, noise, signal),
    drift: ([path], signal) => transport.drift(path, signal),
    panels: ([path, mount], signal) => transport.panels(path, mount, signal),
    preview: ([path, page], signal) => transport.preview(path, page, signal),
    lastChange: ([path], signal) => transport.lastChange(path, signal),
    assets: ([query], signal) => transport.assets(query, signal),
    asset: ([path], signal) => transport.asset(path, signal),
    sets: ([query], signal) => transport.sets(query, signal),
    set: ([id], signal) => transport.set(id, signal),
    setSimilar: ([id, limit], signal) => transport.setSimilar(id, limit, signal),
    setFolder: ([path], signal) => transport.setFolder(path, signal),
    setCandidates: (_, signal) => transport.setCandidates(signal),
    taxonomy: (_, signal) => transport.taxonomy(signal),
    planned: async (_, signal) => {
      const list = await transport.planned(signal);
      signal.throwIfAborted();
      observe(list.revision);
      if (revision !== list.revision) {
        setRevision(list.revision);
        invalidate('catalog', { observedPlan: true });
      }
      return list;
    },
    cleanupPlan: (_, signal) => transport.cleanupPlan(signal),
    trash: (_, signal) => transport.trash(signal),
    docs: (_, signal) => transport.docs(signal),
    docShelves: (_, signal) => transport.docShelves(signal),
    docPage: ([query], signal) => transport.docPage(query, signal),
    docContent: ([q], signal) => transport.docContent(q, signal),
    search: ([query], signal) => transport.search(query, signal),
    searchExcerpt: ([path, plugin], signal) => transport.searchExcerpt(path, plugin, signal),
    doc: ([path], signal) => transport.doc(path, signal),
    units: (_, signal) => transport.units(signal),
    unit: ([type, id], signal) => transport.unit(type, id, signal),
    hygiene: (_, signal) => transport.hygiene(signal),
    hygieneSpace: ([path, noise], signal) => transport.hygieneSpace(path, noise, signal),
    pluginChecks: (_, signal) => transport.pluginChecks(signal),
    gitSummary: (_, signal) => transport.gitSummary(signal),
    gitStatus: (_, signal) => transport.gitStatus(signal),
    gitLog: ([query], signal) => transport.gitLog(query, signal),
    gitCommit: ([sha], signal) => transport.gitCommit(sha, signal),
    gitNote: ([sha], signal) => transport.gitNote(sha, signal),
    gitDiff: ([path, rev], signal) => transport.gitDiff(path, rev, signal),
    plugins: (_, signal) => transport.plugins(signal),
    packSuggestions: async (_, signal) => {
      for (let attempt = 0; ; attempt++) {
        const result = await transport.packSuggestions(signal);
        if (!result.pending || attempt >= 10) return result;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 2000);
          signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
        });
      }
    },
    plugin: ([id], signal) => transport.plugin(id, signal),
    judgeBatch: (_, signal) => transport.judgeBatch(signal),
    judgeDisputes: ([query], signal) => transport.judgeDisputes(query, signal),
    judgeTools: (_, signal) => transport.judgeTools(signal),
    judgeTool: ([id], signal) => transport.judgeTool(id, signal),
    judgeModels: ([id], signal) => transport.judgeModels(id, signal),
    judgeConfig: ([id], signal) => transport.judgeConfig(id, signal),
  };

  const judgeReads: Partial<Record<ReadMethod, true>> = { judgeBatch: true, judgeDisputes: true };
  function options<M extends ReadMethod>(name: M, args: ReadArgs<M>) {
    const live = name === 'asset' || name === 'planned' || name === 'cleanupPlan' || name === 'trash' || name === 'gitSummary' || name === 'gitStatus' ||
      name === 'setSimilar' || name === 'setFolder' || name === 'setCandidates' || name === 'gitLog' || (name === 'gitDiff' && (!args[1] || args[1] === 'WORKTREE')) ||
      name === 'plugins' || name === 'packSuggestions' || name === 'plugin' || name === 'judgeTools' || name === 'judgeTool' || name === 'judgeModels' || name === 'judgeConfig';
    return { queryKey: [name, ...args], queryFn: ({ signal }: QueryFunctionContext) => readers[name](args, signal),
      staleTime: live || judgeReads[name] ? 0 : name !== 'set' && dependencies[name]?.catalog ? 15_000 : Infinity, retryOnMount: name !== 'text' };
  }

  function warmPackSuggestions() {
    void cache.prefetchQuery(options('packSuggestions', []));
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
    return { queryKey: ['review', path], staleTime: 15_000, queryFn: async ({ signal, queryKey }: QueryFunctionContext) => {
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

  function write<A extends unknown[], T extends { revision: string }>(
    operation: (...args: A) => Promise<T>, token: number | null, editsConfig = false, after?: (result: T) => Promise<void>,
  ) {
    return (...args: A) => {
      const run = writing.then(async () => {
        const sent = [...args] as A;
        const requested = token === null ? undefined : sent[token];
        if (token !== null && head && typeof requested === 'string' && lineage.has(requested)) sent[token] = head;
        try {
          const before = revision;
          const result = await operation(...sent);
          lineage.add(result.revision);
          head = result.revision;
          if (revision !== result.revision || (editsConfig && before === revision)) {
            setRevision(result.revision);
            invalidate('catalog');
          }
          if (after) await after(result);
          return result;
        } catch (error) {
          if (error instanceof RequestError && (error.status === 409 || error.code === 'protected')) invalidate('catalog');
          throw error;
        }
      });
      writing = run.catch(() => undefined);
      return run;
    };
  }

  async function collectAssets<T>(query: AssetQuery, caller: AbortSignal, select: (item: AssetItem) => T) {
    const signal = AbortSignal.any([caller, detailEpoch.signal]);
    const filters = { ...query, limit: 500 };
    function checkScan() {
      signal.throwIfAborted();
      const { meta, rescanning } = scan.getSnapshot();
      if (rescanning || (meta && meta.scan.state !== 'ready')) throw new UserFacingError(t.errors.rebuilding);
    }
    async function sampleRevision() {
      const list = await transport.planned(signal);
      checkScan();
      const changed = revision !== null && revision !== list.revision;
      observe(list.revision);
      setRevision(list.revision);
      if (changed) {
        invalidate('catalog');
        throw new UserFacingError(t.errors.catalogChanged);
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
        throw new UserFacingError(t.errors.filterChanged);
      }
      total = page.total;
    } while (paths.size < total);
    const token = await sampleRevision();
    checkScan();
    return { items, revision: token };
  }

  function historyOptions(query: LogQuery) {
    return {
      queryKey: ['gitLog', 'history', query],
      initialPageParam: { skip: query.skip ?? 0 } as HistoryCursor,
      staleTime: 1_000,
      queryFn: async ({ pageParam: { skip, after }, signal }: QueryFunctionContext<QueryKey, HistoryCursor>) => {
        if (!after) return transport.gitLog(query, signal);
        const page = await transport.gitLog({ ...query, skip: skip - 1, limit: (query.limit ?? 50) + 1 }, signal);
        if (page.commits[0]?.sha !== after) throw new UserFacingError(t.git.historyChanged);
        return { ...page, commits: page.commits.slice(1) };
      },
      getNextPageParam: (page: GitLog, _pages: GitLog[], cursor: HistoryCursor) => {
        const last = page.commits.at(-1);
        return page.has_more && last ? { skip: cursor.skip + page.commits.length, after: last.sha } : undefined;
      },
    };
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

  function pluginWrite<A extends unknown[], T>(operation: (...args: A) => Promise<T>) {
    return async (...args: A) => {
      const result = await operation(...args);
      await cache.invalidateQueries({ predicate: query => ['plugins', 'packSuggestions', 'plugin', 'judgeTools', 'judgeTool', 'judgeConfig', 'judgeModels'].includes(String(query.queryKey[0])) });
      warmPackSuggestions();
      scan.refresh();
      return result;
    };
  }

  function batchWrite<A extends unknown[]>(operation: (...args: A) => Promise<JudgeBatch>) {
    return async (...args: A) => {
      const batch = await operation(...args);
      const queryKey = ['judgeBatch'];
      await cache.cancelQueries({ queryKey });
      cache.setQueryData(queryKey, batch);
      if (batch.finished) scan.refresh();
      return batch;
    };
  }

  return {
    scan,
    catalogRevision: () => revision,
    subscribeCatalogRevision: (listener: () => void) => {
      revisionListeners.add(listener);
      return () => { revisionListeners.delete(listener); };
    },
    read: <M extends ReadMethod>(name: M, args: ReadArgs<M>) => new QueryObserver(cache, options(name, args)),
    loadRead: <M extends ReadMethod>(name: M, args: ReadArgs<M>) => cache.fetchQuery({ ...options(name, args), staleTime: name === 'plugins' || judgeReads[name] ? 0 : Infinity }),
    history: (query: LogQuery) => new InfiniteQueryObserver(cache, historyOptions(query)),
    loadHistory: (query: LogQuery) => cache.infiniteQuery({ ...historyOptions(query), staleTime: Infinity }),
    review: (path: string) => new QueryObserver(cache, reviewOptions(path)),
    loadReview: (path: string) => cache.fetchQuery({ ...reviewOptions(path), staleTime: Infinity }),
    cachedRead: <M extends ReadMethod>(name: M, args: ReadArgs<M>) => {
      const query = queries.get<ReadData<M>>(hashKey([name, ...args]));
      return query && !query.state.isInvalidated ? query.state.data : undefined;
    },
    cachedReview: (path: string) => {
      const query = queries.get<{ revision: string; asset: AssetDetail }>(hashKey(['review', path]));
      return query && !query.state.isInvalidated ? query.state.data : undefined;
    },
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
      rerankSearch: transport.rerankSearch,
      plugins: transport.plugins, plugin: transport.plugin,
      installPlugin: pluginWrite(transport.installPlugin), removePlugin: pluginWrite(transport.removePlugin),
      enablePlugin: pluginWrite(transport.enablePlugin), rollbackPlugin: pluginWrite(transport.rollbackPlugin),
      setPluginProgram: pluginWrite(transport.setPluginProgram), clearPluginProgram: pluginWrite(transport.clearPluginProgram),
      choosePack: pluginWrite(transport.choosePack),
      setPackSuggestion: pluginWrite(transport.setPackSuggestion),
      installPack: pluginWrite(transport.installPack),
      removePack: pluginWrite(transport.removePack),
      copyPack: pluginWrite(transport.copyPack),
      collectAssetPaths: async (query: AssetQuery, signal: AbortSignal) =>
        (await collectAssets(query, signal, item => item.path)).items,
      collectAssetSelection: async (query: AssetQuery, signal: AbortSignal) =>
        (await collectAssets(query, signal, ({ path, cleanup, protect, category, linked }) => ({ path, cleanup, protect, category, ...(linked && { linked }) }))).items,
      collectAssetSuggestions: (query: AssetQuery, signal: AbortSignal) =>
        collectAssets({ ...query, suggested: true }, signal, ({ path, suggestion, set, disagreement }) => ({ path, suggestion, set, ...(disagreement ? { disagreement } : {}) })),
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
      addPlan: write(transport.addPlan, 1), patchPlan: write(transport.patchPlan, 2),
      createSet: write(transport.createSet, 1), patchSet: write(transport.patchSet, 2),
      setCandidateDismissal: write(transport.setCandidateDismissal, 1),
      stackSet: write(transport.stackSet, 1),
      confirmSet: write(transport.confirmSet, 2), deleteSet: write(transport.deleteSet, 1),
      deletePlan: write(transport.deletePlan, 1), patchAsset: write(transport.patchAsset, 2),
      patchAssets: write(transport.patchAssets, 1),
      patchDoc: write(transport.patchDoc, 2),
      docSuggestionPaths: transport.docSuggestionPaths,
      moveUnit: async (...args: Parameters<Client['moveUnit']>) => {
        const result = await transport.moveUnit(...args);
        await scan.filesChanged();
        return result;
      },
      acceptSuggestions: write(transport.acceptSuggestions, 1), dismissSuggestions: write(transport.dismissSuggestions, 1),
      decideSuggestionBatch: write(transport.decideSuggestionBatch, 1),
      createAssetCategory: write(transport.createAssetCategory, 1, true),
      createDocCategory: write(transport.createDocCategory, 1, true),
      saveModuleGroup: write(transport.saveModuleGroup, 1, true),
      deleteModuleGroup: write(transport.deleteModuleGroup, 1, true),
      saveBoundaryRule: write(transport.saveBoundaryRule, 1, true),
      deleteBoundaryRule: write(transport.deleteBoundaryRule, 1, true),
      dismissDrift: write(transport.dismissDrift, 1),
      rewriteDrift: fileMutation((input: Parameters<Client['rewriteDrift']>[0]) => transport.rewriteDrift(input)),
      repairHygiene: fileMutation((input: Parameters<Client['repairHygiene']>[0]) => transport.repairHygiene(input)),
      repairHygieneBatch: fileMutation((input: Parameters<Client['repairHygieneBatch']>[0]) => transport.repairHygieneBatch(input)),
      deduplicate: fileMutation((input: Parameters<Client['deduplicate']>[0]) => transport.deduplicate(input)),
      setKeyDocs: async (...args: Parameters<Client['setKeyDocs']>) => {
        const result = await transport.setKeyDocs(...args);
        await scan.filesChanged();
        return result;
      },
      setLinkedMedia: fileMutation((input: Parameters<Client['setLinkedMedia']>[0]) => transport.setLinkedMedia(input)),
      includeInScan: async (...args: Parameters<Client['includeInScan']>) => {
        const result = await transport.includeInScan(...args);
        await scan.filesChanged();
        return result;
      },
      createProjectConfig: async (...args: Parameters<Client['createProjectConfig']>) => {
        const result = await transport.createProjectConfig(...args);
        await scan.filesChanged();
        return result;
      },
      patchAssetCategory: write(transport.patchAssetCategory, 2, true),
      deleteAssetCategory: write(transport.deleteAssetCategory, 1, true),
      moveAssets: write(transport.moveAssets, 1),
      renameAsset: write(transport.renameAsset, 1, false, () => scan.filesChanged()),
      importAssets: transport.importAssets && write(transport.importAssets, 1, false, () => scan.filesChanged()),
      undo: write(async (expected?: string) => {
        if (expected !== undefined && expected !== revision) throw expiredUndo();
        try {
          const result = await transport.undo(expected);
          if (result.files) await scan.filesChanged();
          return result;
        } catch (failure) {
          if (expected !== undefined && failure instanceof RequestError && failure.status === 409) {
            scan.refresh();
            throw expiredUndo();
          }
          throw failure;
        }
      }, null, true),
      startRehome: transport.startRehome,
      judge: transport.judge,
      judgeBatch: () => cache.fetchQuery(options('judgeBatch', [])),
      judgeDisputes: (query?: ReadArgs<'judgeDisputes'>[0]) => cache.fetchQuery(options('judgeDisputes', [query])),
      planJudge: transport.planJudge,
      startJudgeBatch: batchWrite(transport.startJudgeBatch),
      cancelJudgeBatch: batchWrite(transport.cancelJudgeBatch),
      resumeJudgeBatch: batchWrite(transport.resumeJudgeBatch),
      resolveDisputes: write(transport.resolveDisputes, 1),
      refreshJudgeCoverage: async (review: AssetQuery, signal?: AbortSignal) => {
        const assetsKey = ['assets', review], taxonomyKey = ['taxonomy'];
        const [taxonomy, page] = await Promise.all([transport.taxonomy(signal), transport.assets(review, signal)]);
        signal?.throwIfAborted();
        await Promise.all([
          cache.cancelQueries({ queryKey: taxonomyKey, exact: true }),
          cache.cancelQueries({ queryKey: assetsKey, exact: true }),
        ]);
        signal?.throwIfAborted();
        notifyManager.batch(() => {
          cache.setQueryData(taxonomyKey, taxonomy);
          cache.setQueryData(assetsKey, page);
        });
        return { taxonomy, reviews: page.total };
      },
      refreshCatalog: () => invalidate('catalog'),
      applyCleanup: fileMutation((input: Parameters<Client['applyCleanup']>[0]) => transport.applyCleanup(input)),
      discard: fileMutation((input: Parameters<Client['discard']>[0]) => transport.discard(input)),
      planAction: transport.planAction, planImport: transport.planImport, discardPlan: transport.discardPlan,
      openAssistant: transport.openAssistant, assistantTurn: transport.assistantTurn,
      explainCommit: async (...args: Parameters<Client['explainCommit']>) => {
        try { await transport.explainCommit(...args); }
        finally {
          await Promise.all([
            cache.invalidateQueries({ queryKey: ['gitNote', args[0]], exact: true }),
            cache.invalidateQueries({ queryKey: ['gitLog'] }),
          ]);
        }
      },
      cancelAssistant: transport.cancelAssistant, closeAssistant: transport.closeAssistant,
      assistantTopics: transport.assistantTopics, createAssistantTopic: transport.createAssistantTopic,
      renameAssistantTopic: transport.renameAssistantTopic, deleteAssistantTopic: transport.deleteAssistantTopic,
      restoreAssistantTopic: transport.restoreAssistantTopic,
      assistantMessages: transport.assistantMessages, uploadAssistantImage: transport.uploadAssistantImage,
      assistantImageUrl: transport.assistantImageUrl,
      applyPlan: fileMutation((id: string) => transport.applyPlan(id)),
      undoChange: fileMutation((batchId: string) => transport.undoChange(batchId)),
      restoreTrash: fileMutation((input: Parameters<Client['restoreTrash']>[0]) => transport.restoreTrash(input)),
      purgeTrash: async (input: Parameters<Client['purgeTrash']>[0]) => {
        try { return await transport.purgeTrash(input); }
        finally { invalidate('trash'); }
      },
      fileUrl: (path: string, version?: string | number) => transport.fileUrl(path, version ?? scan.getSnapshot().meta?.scan.version),
      blobUrl: transport.blobUrl, fileBlob: transport.fileBlob, previewFrameUrl: transport.previewFrameUrl,
      thumbUrl: (path: string, width: number, mtime: string) => {
        if (!mtime) throw new TypeError(t.errors.missingThumbnailVersion, { cause: new UserFacingError(t.errors.missingThumbnailVersion) });
        return transport.thumbUrl(path, width, mtime);
      },
    },
  };
}
