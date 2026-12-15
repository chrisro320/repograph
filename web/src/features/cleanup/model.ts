import type { CleanupSkip, GitFileState, Meta, PurgeInput, RestoreInput, TrashBatch } from '@contract';
import { t } from '../../i18n';
import { accessIssue } from '../../shared/AccessNote';

const legacyCleanupReason = '\u6e05\u7406\u7c43\u6574\u7406';

export const cleanupPageSize = 16;

export function cleanupLock(meta: Pick<Meta, 'read_only' | 'catalog_writable'>) {
  return accessIssue(meta);
}

export const gitStates = t.cleanup.gitStates satisfies Record<GitFileState, string>;
export const skipReasons = t.cleanup.skipReasons satisfies Record<CleanupSkip['reason'], string>;

export function displayCleanupReason(reason: string | null | undefined) {
  return !reason || reason === legacyCleanupReason ? t.cleanup.trashView.defaultReason : reason;
}

export function newestFirst(batches: TrashBatch[]) {
  return [...batches].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

export function restoreInput(batch: TrashBatch, path?: string): RestoreInput | null {
  const restored = new Set(batch.restored);
  if (path !== undefined) return !restored.has(path) && batch.items.some(item => item.path === path)
    ? { batch_id: batch.id, paths: [path] } : null;
  return batch.items.some(item => !restored.has(item.path)) ? { batch_id: batch.id } : null;
}

export interface PurgeSheet { ids: string[]; bytes: number; count: number; all: boolean }
export function freezePurge(batches: readonly TrashBatch[], all: boolean): PurgeSheet {
  return {
    ids: batches.map(batch => batch.id),
    bytes: batches.reduce((sum, batch) => sum + batch.bytes, 0),
    count: batches.reduce((sum, batch) => {
      const restored = new Set(batch.restored);
      return sum + batch.items.filter(item => !restored.has(item.path)).length;
    }, 0),
    all,
  };
}

export async function purgeBatches(sheet: PurgeSheet, purge: (input: PurgeInput) => Promise<unknown>) {
  for (const id of sheet.ids) await purge({ batch_id: id, confirm: id });
}
