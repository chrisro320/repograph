import type { SetDetail, SetRef, Suggestion, SuggestionAcceptResult } from '@contract';
import type { api, AssetSuggestionPreview } from '../../api';
import { setExceptions } from '../../shared/assetSets';

type Entry = AssetSuggestionPreview['items'][number];
type BatchApi = Pick<typeof api, 'confirmSet' | 'deleteSet' | 'acceptSuggestions' | 'dismissSuggestions'>;

export interface BatchTargets { proposals: SetRef[]; files: Map<string, Suggestion> }
export function splitSuggestionBatch(entries: Entry[], collapsed: boolean, matchingFiles: ReadonlySet<string>, confirmedSets: ReadonlyMap<string, SetDetail>): BatchTargets {
  const proposals = new Map<string, SetRef>();
  const files = new Map<string, Suggestion>();
  const visited = new Set<string>();
  for (const { set, suggestion, path } of entries) {
    if (!collapsed || !set) {
      if (suggestion) files.set(path, suggestion);
    } else if (set.state === 'proposed') {
      proposals.set(set.id, set);
    } else if (!visited.has(set.id)) {
      visited.add(set.id);
      const detail = confirmedSets.get(set.id);
      if (detail) for (const exception of setExceptions(detail)) {
        if (matchingFiles.has(exception.path)) files.set(exception.path, exception.suggestion);
      }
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
      const { item } = await (action === 'accept' ? client.acceptSuggestions : client.dismissSuggestions)(paths, token);
      receipt.files = ('accepted' in item ? item.accepted : item.dismissed).length;
      receipt.skipped = item.skipped;
    }
    return { receipt };
  } catch (error) {
    return { receipt, error };
  }
}
