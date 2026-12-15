import { loadRead } from '../../api';

export async function prepareCleanup(_params: URLSearchParams, _repoRoot: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await Promise.allSettled([loadRead('trash', [])]);
}
