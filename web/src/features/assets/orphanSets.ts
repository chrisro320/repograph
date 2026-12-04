import { useEffect, useState } from 'react';
import { api } from '../../api';
import type { AssetQuery } from '../../api';
import type { OrphanClass } from './galleryQuery';
import { matchesGroup } from './gallerySelection';
import type { OrphanGroups } from './gallerySelection';

export function useOrphanSetIds(query: AssetQuery, group: OrphanClass | null, groups: OrphanGroups, revision: string | null) {
  const [attempt, setAttempt] = useState(0);
  const [sample, setSample] = useState<{
    query: AssetQuery; group: OrphanClass; groups: OrphanGroups; revision: string; attempt: number;
    ids?: ReadonlySet<string>; error?: unknown;
  } | null>(null);
  useEffect(() => {
    if (!query.sets || !group || !groups || revision === null) return;
    const control = new AbortController();
    const key = { query, group, groups, revision, attempt };
    // A cover need not be the orphan. Check the matching file paths before treating the set as one card.
    api.collectAssetMemberships(query, control.signal).then(items => {
      const ids = new Set<string>();
      for (const { path, set } of items) if (set && matchesGroup(path, group, groups)) ids.add(set);
      setSample({ ...key, ids });
    }).catch(error => { if (!control.signal.aborted) setSample({ ...key, error }); });
    return () => control.abort();
  }, [query, group, groups, revision, attempt]);
  // Keep this filter's previous matches visible while the new index is sampled.
  const sameFilter = sample?.query === query && sample.group === group ? sample : null;
  const current = sameFilter?.groups === groups && sameFilter?.revision === revision && sameFilter?.attempt === attempt;
  return { ids: sameFilter?.ids ?? null, error: current ? sample?.error : null, retry: () => setAttempt(value => value + 1) };
}
