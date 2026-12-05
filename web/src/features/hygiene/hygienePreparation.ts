import { loadRead } from '../../api';
import { partitionOrphans, selectPage } from './model';
import { readRoute } from './route';

export async function prepareHygiene(params: URLSearchParams, _repoRoot: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const route = readRoute(params);
  const report = loadRead('hygiene', []).then(hygiene => {
    if (signal.aborted || route.section !== 'orphans' || route.orphan !== 'indirect') return;
    const { indirect } = partitionOrphans(hygiene.orphans, route.noise);
    const { selection } = selectPage(indirect, item => item.path, route);
    if (selection) return loadRead('refs', [selection.path]);
  });
  await Promise.allSettled([report, loadRead('overview', [])]);
}
