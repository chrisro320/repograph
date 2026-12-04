import { hashKey } from '@tanstack/query-core';
import type { QueryObserverResult } from '@tanstack/query-core';
import type { AssetItem } from '@contract';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { RequestError } from './client';
import type { AssetQuery, ReadArgs, ReadData, ReadMethod } from './client';
import { state } from './runtime';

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
  return useSyncExternalStore(subscribe, () => observer?.getCurrentResult() ?? null);
}

export function useRead<M extends ReadMethod>(name: M, args: ReadArgs<M> | null) {
  const key = hashKey([name, args]);
  const observer = useMemo(() => args === null ? null : state.read(name, args), [key]);
  const result = useResult(observer);
  const retry = useCallback(() => { void observer?.refetch({ cancelRefetch: false }); }, [observer]);
  return { resource: resource<ReadData<M>>(result), retry };
}

export function useReview(path: string | null) {
  const observer = useMemo(() => path === null ? null : state.review(path), [path]);
  const result = useResult(observer);
  const retry = useCallback(() => { void observer?.refetch({ cancelRefetch: false }); }, [observer]);
  return { resource: resource(result), retry };
}

interface AssetPages {
  resource: Resource<{ items: AssetItem[]; total: number; revision: string | null }>;
  hasNext: boolean;
  loadingNext: boolean;
  errorNext: unknown;
  more: () => void;
  retry: () => void;
}

export function useAssetPages(query: AssetQuery | null): AssetPages {
  const key = hashKey([query]);
  const observer = useMemo(() => query === null ? null : state.pages(query), [key]);
  const result = useResult(observer);
  const more = useCallback(() => {
    if (!observer) return;
    const current = observer.getCurrentResult();
    if (current.hasNextPage && !current.isFetching) void observer.fetchNextPage({ cancelRefetch: false });
  }, [observer]);
  const retry = useCallback(() => {
    if (observer?.getCurrentResult().isFetchNextPageError) more();
    else void observer?.refetch({ cancelRefetch: false });
  }, [observer, more]);
  return {
    resource: result?.isFetchNextPageError ? { state: 'ready' as const, data: result.data } : resource(result),
    hasNext: result?.hasNextPage ?? false, loadingNext: result?.isFetchingNextPage ?? false,
    errorNext: result?.isFetchNextPageError ? result.error : null, more, retry,
  };
}

export function useMeta() {
  const { meta, error } = useSyncExternalStore(state.scan.subscribe, state.scan.getSnapshot);
  return { meta, error, refresh: state.scan.refresh };
}

export function useScanVersion() {
  return useSyncExternalStore(state.scan.subscribe, () => state.scan.getSnapshot().meta?.scan.version ?? 0, () => 0);
}

export function useRescan() {
  const { rescanning, rescanError } = useSyncExternalStore(state.scan.subscribe, state.scan.getSnapshot);
  return { rescan: state.scan.rescan, rescanning, error: rescanError };
}

export function errorMessage(error: unknown) {
  if (error instanceof RequestError) {
    const labels: Partial<Record<RequestError['code'], string>> = {
      read_only: '目前為唯讀模式，無法寫入圖錄。',
      conflict: '圖錄已被更新。請重新讀取後再試一次。',
      scanning: '仍在掃描專案，請稍候再試。',
      git_unavailable: '這個專案沒有可用的 Git 資料。',
    };
    return labels[error.code] ?? error.message;
  }
  if (error instanceof TypeError) return '無法連線到本機服務。';
  return error instanceof Error ? error.message : '未能完成操作。';
}
