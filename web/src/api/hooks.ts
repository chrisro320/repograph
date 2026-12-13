import { hashKey } from '@tanstack/query-core';
import type { QueryObserverResult } from '@tanstack/query-core';
import type { CatalogPage } from './cache';
import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { AssetQuery, LogQuery, ReadArgs, ReadData, ReadMethod } from './client';
import { state } from './runtime';

export type { CatalogPage } from './cache';
export type Resource<T> = { state: 'loading' } | { state: 'error'; error: unknown } | { state: 'ready'; data: T };

function resource<T>(result: QueryObserverResult<T> | null): Resource<T> {
  if (!result || result.isPending) return { state: 'loading' };
  return result.isError ? { state: 'error', error: result.error } : { state: 'ready', data: result.data };
}

interface Observable<R> {
  subscribe(listener: () => void): () => void;
  getCurrentResult(): R;
}

function useResult<R>(observer: Observable<R> | null) {
  const subscribe = useCallback((listener: () => void) => {
    if (!observer) return () => {};
    const release = state.scan.retain();
    const unsubscribe = observer.subscribe(listener);
    return () => { unsubscribe(); release(); };
  }, [observer]);
  const snapshot = () => observer?.getCurrentResult() ?? null;
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function useRead<M extends ReadMethod>(name: M, args: ReadArgs<M> | null) {
  const key = hashKey([name, args]);
  const observer = useMemo(() => args === null ? null : state.read(name, args), [key]);
  const result = useResult(observer);
  const retry = useCallback(() => { void observer?.refetch({ cancelRefetch: false }); }, [observer]);
  return { resource: resource<ReadData<M>>(result), retry, fetching: result?.isFetching ?? false };
}

export function useGitHistory(query: LogQuery) {
  const key = hashKey([query]);
  const observer = useMemo(() => state.history(query), [key]);
  const result = useResult(observer)!;
  const pages = result.data?.pages;
  const data = useMemo(() => pages && {
    ...pages[0], commits: pages.flatMap(page => page.commits), has_more: pages.at(-1)!.has_more,
  }, [pages]);
  const retry = useCallback(() => { void observer.refetch({ cancelRefetch: false }); }, [observer]);
  const more = useCallback(() => { void observer.fetchNextPage({ cancelRefetch: false }); }, [observer]);
  return { data, error: result.error, fetching: result.isFetching, retry, more };
}

export function useCatalogRevision() {
  return useSyncExternalStore(state.subscribeCatalogRevision, state.catalogRevision, state.catalogRevision);
}

export function useReview(path: string | null) {
  const observer = useMemo(() => path === null ? null : state.review(path), [path]);
  const result = useResult(observer);
  const retry = useCallback(() => { void observer?.refetch({ cancelRefetch: false }); }, [observer]);
  return { resource: resource(result), retry };
}

export function useHeld<T>(value: Resource<T>): Resource<T> {
  const last = useRef<T | null>(null);
  useLayoutEffect(() => { if (value.state === 'ready') last.current = value.data; });
  return value.state === 'loading' && last.current !== null ? { state: 'ready', data: last.current } : value;
}

export const assetPageSize = 120;

export interface AssetPageRead {
  resource: Resource<CatalogPage>;
  error: unknown;
  retry: () => void;
  cached: (generation: number) => CatalogPage[];
}

export function useAssetPage(query: AssetQuery | null, address: Pick<AssetQuery, 'offset' | 'limit' | 'layout' | 'path_at' | 'set_at'> = {}): AssetPageRead {
  const key = hashKey([query, address]);
  const observer = useMemo(() => query === null ? null : state.assetPage(query, address), [key]);
  const result = useResult(observer);
  const retry = useCallback(() => { void observer?.refetch({ cancelRefetch: false }); }, [observer]);
  const page: Resource<CatalogPage> = result?.data ? { state: 'ready', data: result.data } : resource(result);
  const cached = useCallback((generation: number) => query ? state.cachedAssetPages(query, generation) : [], [key]);
  return { resource: page, error: result?.error, retry, cached };
}

export function useAssetWindow(query: AssetQuery, first: CatalogPage | null, indices: readonly number[]) {
  const pending = new Set<number>();
  for (const index of indices) {
    if (index >= assetPageSize && first && index < first.total) pending.add(pageOffset(index));
  }
  const offsetsKey = [...pending].join(',');
  const pages = useMemo(() => state.assetWindow(query), [query]);
  const results = useResult(pages.observer) as QueryObserverResult<CatalogPage>[] | null;
  useLayoutEffect(() => {
    pages.setOffsets(offsetsKey ? offsetsKey.split(',').map(Number) : []);
  }, [pages, offsetsKey]);
  const positions = useMemo(() => new Map(results?.map((_, i) => [pages.offsetAt(i), i])), [results, pages]);
  const items = useCallback((index: number) => {
    const offset = pageOffset(index);
    if (offset === 0) return first?.items;
    const page = results?.[positions.get(offset) ?? -1]?.data ?? pages.cachedAt(offset);
    if (page?.generation === first?.generation && page?.total === first?.total) return page?.items;
  }, [first, results, positions, pages]);
  const get = useCallback((index: number) => index >= 0 ? items(index)?.[index % assetPageSize] : undefined, [items]);
  function pageOffset(index: number) { return index - index % assetPageSize; }
  return {
    get,
    items,
    error: (index: number) => results?.[positions.get(pageOffset(index)) ?? -1]?.error,
    retry: (index?: number) => {
      for (const [i, page] of pages.observer.getObservers().entries()) {
        if (index === undefined ? page.getCurrentResult().isError : pages.offsetAt(i) === pageOffset(index)) {
          void page.refetch({ cancelRefetch: false });
        }
      }
    },
  };
}

export function useMeta() {
  const { meta, error } = useSyncExternalStore(state.scan.subscribe, state.scan.getSnapshot, state.scan.getSnapshot);
  return { meta, error, refresh: state.scan.refresh };
}

export const refreshMeta = () => state.scan.refresh();

export function getScanVersion() {
  return state.scan.getSnapshot().meta?.scan.version ?? 0;
}

export function useScanVersion() {
  return useSyncExternalStore(state.scan.subscribe, getScanVersion, () => 0);
}

export function useRescan() {
  const { rescanning, rescanError } = useSyncExternalStore(state.scan.subscribe, state.scan.getSnapshot, state.scan.getSnapshot);
  return { rescan: state.scan.rescan, rescanning, error: rescanError };
}

export { errorDetails, errorMessage } from './errors';
