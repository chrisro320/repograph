import type { SetRef, Suggestion, SuggestionAcceptResult } from '@contract';
import type { api, AssetSuggestionPreview } from '../../api';

type Entry = AssetSuggestionPreview['items'][number];
type BatchApi = Pick<typeof api, 'confirmSet' | 'deleteSet' | 'acceptSuggestions' | 'dismissSuggestions'>;

export interface BatchTargets { proposals: SetRef[]; files: Map<string, Suggestion> }
export function splitSuggestionBatch(entries: Entry[], collapsed: boolean, acceptCategory?: string | null): BatchTargets {
  const proposals = new Map<string, SetRef>();
  const files = new Map<string, Suggestion>();
  for (const { set, suggestion, path, disagreement } of entries) {
    if (acceptCategory !== undefined && (disagreement || ((!collapsed || !set) && suggestion?.category !== acceptCategory))) continue;
    if (!collapsed || !set) {
      if (suggestion) files.set(path, suggestion);
    } else if (set.state === 'proposed') {
      proposals.set(set.id, set);
    }
  }
  return { proposals: [...proposals.values()], files };
}

export interface BatchReceipt {
  groups: number;
  files: number;
  skipped: SuggestionAcceptResult['skipped'];
}

export async function applySuggestionBatch(client: BatchApi, batch: BatchTargets, action: 'accept' | 'dismiss', revision: string) {
  let token = revision;
  const receipt: BatchReceipt = { groups: 0, files: 0, skipped: [] };
  try {
    for (const { id } of batch.proposals) {
      const result = action === 'accept' ? await client.confirmSet(id, {}, token) : await client.deleteSet(id, token);
      token = result.revision;
      receipt.groups++;
    }
    if (batch.files.size) {
      const paths = [...batch.files.keys()];
      const { item, revision: next } = await (action === 'accept' ? client.acceptSuggestions : client.dismissSuggestions)(paths, token);
      token = next;
      receipt.files = ('accepted' in item ? item.accepted : item.dismissed).length;
      receipt.skipped = item.skipped;
    }
    return { receipt, revision: token };
  } catch (error) {
    return { receipt, revision: token, error };
  }
}
