import type { ClassifyScope, JudgeDispute, SetDetail, SetRef, Suggestion } from '@contract';
import type { api, AssetSuggestionPreview } from '../../api';
import { categoryMatches } from '../../shared/taxonomy';

type Entry = AssetSuggestionPreview['items'][number];
type BatchApi = Pick<typeof api, 'decideSuggestionBatch'>;

export interface BatchTargets { proposals: SetRef[]; files: Map<string, Suggestion>; skipped: number }
export function splitSuggestionBatch(entries: Entry[], collapsed: boolean, acceptCategory?: string | null | true): BatchTargets {
  const proposals = new Map<string, SetRef>();
  const files = new Map<string, Suggestion>();
  const skipped = new Set<string>();
  for (const { set, suggestion, path, disagreement } of entries) {
    const key = collapsed && set ? `set:${set.id}` : `file:${path}`;
    if (acceptCategory !== undefined && (disagreement || ((!collapsed || !set) && acceptCategory !== true && suggestion?.category !== acceptCategory))) {
      skipped.add(key);
      continue;
    }
    if (!collapsed || !set) {
      if (suggestion) files.set(path, suggestion);
    } else if (set.state === 'proposed') {
      proposals.set(set.id, set);
    }
  }
  return { proposals: [...proposals.values()], files, skipped: skipped.size };
}

export function includeSetSuggestions(batch: BatchTargets, sets: SetDetail[], category: string) {
  for (const set of sets) for (const member of set.items) {
    if (member.suggestion && (!category || categoryMatches(member.suggestion.category, category))) {
      batch.files.set(member.path, member.suggestion);
    }
  }
}

export async function applySuggestionBatch(client: BatchApi, batch: BatchTargets, action: 'accept' | 'dismiss', revision: string) {
  const result = await client.decideSuggestionBatch({ action, sets: batch.proposals.map(set => set.id), paths: [...batch.files.keys()] }, revision);
  return { receipt: result.item, revision: result.revision };
}

export async function collectDisputes(client: Pick<typeof api, 'judgeDisputes'>, kind?: ClassifyScope) {
  const limit = 500;
  const items = new Map<string, JudgeDispute>();
  const first = await client.judgeDisputes({ kind, limit, offset: 0 });
  const add = (page: JudgeDispute[]) => { for (const item of page) items.set(`${item.kind}:${item.path}`, item); };
  add(first.items);
  for (let offset = limit; offset < first.total; offset += limit) {
    const page = await client.judgeDisputes({ kind, limit, offset });
    add(page.items);
  }
  return { items: [...items.values()], total: Math.max(first.total, items.size) };
}
