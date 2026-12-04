import type { Taxonomy } from '@contract';
import { useRead } from '../api/hooks';
import type { AssetQuery } from '../api';

// Count reviewed files, not planned entries or members hidden behind a set cover.
export const reviewQuery: AssetQuery = { status: ['in_review'], include_noise: false };
export function inboxCounts(taxonomy: Taxonomy, reviews: number) {
  const assets = taxonomy.counts.assets.suggested_sets, docs = taxonomy.counts.docs.suggested;
  return { assets, docs, review: reviews, total: assets + docs + reviews };
}

export function useInboxCounts(enabled = true) {
  const taxonomy = useRead('taxonomy', enabled ? [] : null);
  const review = useRead('assets', enabled ? [{ ...reviewQuery, limit: 1 }] : null);
  const counts = taxonomy.resource.state === 'ready' && review.resource.state === 'ready'
    ? inboxCounts(taxonomy.resource.data, review.resource.data.total) : null;
  return { counts, taxonomy, review };
}
