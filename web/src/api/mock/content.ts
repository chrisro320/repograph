import type { AssetMeta, DocMeta, Suggestion } from '@contract';
import { fingerprints } from '../../../mock/snapshot/cleanup';
import { sourceOf } from './files';

export const contentHash = (path: string) => fingerprints[sourceOf(path) ?? ''] ?? null;
const differs = (path: string, saved: string | null) => {
  const current = contentHash(path);
  return saved != null && current != null && saved !== current;
};
export const contentChanged = (path: string, entry?: AssetMeta) => entry?.status === 'approved' && differs(path, entry.status_sha256);
export const pendingSuggestion = (path: string, s?: Suggestion | null) => s && !differs(path, s.sha256) ? s : null;
export function secondOpinion(path: string, meta?: Pick<AssetMeta, 'suggestion' | 'second_opinion'>) {
  const second = meta?.second_opinion;
  if (!second || second.sha256 !== contentHash(path)) return;
  const first = meta?.suggestion ?? second.accepted_first;
  return first?.at === second.suggestion_at && first.sha256 === second.sha256 ? second : undefined;
}
export function visibleMeta<T extends AssetMeta | DocMeta>(path: string, meta: T): T {
  const result = structuredClone({ ...meta, suggestion: pendingSuggestion(path, meta.suggestion) });
  if ('second_opinion' in result && !secondOpinion(path, result)) delete result.second_opinion;
  return result;
}
