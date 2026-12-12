import type { RefHit } from '@contract';
import { href } from '../routes';

export function referenceHref(ref: Pick<RefHit, 'from' | 'line'> & Partial<Pick<RefHit, 'source'>>) {
  return href('tree', { path: ref.from, line: ref.line, noise: ref.source === 'ephemeral' ? 1 : null });
}

export function referenceGroup(hit: RefHit) {
  return hit.match === 'exact' && hit.source === 'ephemeral' ? 'process' : hit.match;
}

export function referenceGroups(hits: readonly RefHit[]) {
  const groups: Record<ReturnType<typeof referenceGroup>, RefHit[]> = { exact: [], process: [], via_dir: [], inside: [] };
  for (const hit of hits) groups[referenceGroup(hit)].push(hit);
  return groups;
}
