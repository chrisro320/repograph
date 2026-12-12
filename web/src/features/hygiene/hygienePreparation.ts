import { currentMeta, loadRead } from '../../api';
import { prepareDuplicates } from './duplicateData';
import { managedEntries, partitionOrphans, selectPage } from './model';
import { readRoute } from './route';

export async function prepareHygiene(params: URLSearchParams, _repoRoot: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const route = readRoute(params);
  const report = loadRead('hygiene', []).then(async hygiene => {
    if (signal.aborted) return;
    if (route.section === 'duplicates') {
      const { items } = managedEntries(hygiene.duplicates, route.noise);
      const { selection } = selectPage(items, item => item.hash, route);
      if (!selection) return;
      const planned = await loadRead('planned', []).catch(() => undefined);
      if (!signal.aborted) await prepareDuplicates(selection, { scanVersion: currentMeta()?.scan.version ?? 0, revision: planned?.revision ?? null });
      return;
    }
    if (route.section !== 'orphans' || route.orphan !== 'indirect') return;
    const { indirect } = partitionOrphans(hygiene.orphans, route.noise);
    const { selection } = selectPage(indirect, item => item.path, route);
    if (selection) return loadRead('refs', [selection.path]);
  });
  const level = route.section === 'hotspots' ? loadRead('hygieneSpace', [route.dir, route.noise]) : undefined;
  await Promise.allSettled([report, level, loadRead('overview', [])]);
}
