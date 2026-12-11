import type { CleanupApplyInput, CleanupCandidate, CleanupPlan, CleanupRisk, CleanupSkip, GitFileState, Meta, PurgeInput, RestoreInput, TrashBatch, TrashItem } from '@contract';
import { t } from '../../i18n';

const legacyCleanupReason = '\u6e05\u7406\u7c43\u6574\u7406';

export const cleanupPageSize = 16;

export function cleanupTab(params: URLSearchParams) {
  return params.get('tab') === 'trash' ? 'trash' : 'basket';
}

export function cleanupLock(meta: Pick<Meta, 'read_only' | 'catalog_writable'>) {
  return meta.read_only ? t.cleanup.lockReadOnly
    : !meta.catalog_writable ? t.cleanup.lockCatalog : null;
}

export const riskOrder = ['safe', 'review', 'protected'] as const;
export const risks = t.cleanup.risks satisfies Record<CleanupRisk, string>;
export const gitStates = t.cleanup.gitStates satisfies Record<GitFileState, string>;
export const skipReasons = t.cleanup.skipReasons satisfies Record<CleanupSkip['reason'], string>;

export function displayCleanupReason(reason: string | null | undefined) {
  return !reason || reason === legacyCleanupReason ? t.cleanup.trashView.defaultReason : reason;
}

interface GroupedPlan {
  groups: Record<CleanupRisk, CleanupCandidate[]>;
}
export function groupPlan(plan: CleanupPlan): GroupedPlan {
  const groups: Record<CleanupRisk, CleanupCandidate[]> = { safe: [], review: [], protected: [] };
  for (const item of plan.items) {
    const risk = item.reasons.length ? 'protected' : item.risk;
    groups[risk].push(item);
  }
  return { groups };
}

export function pickKey({ sha256, reasons, evidence }: CleanupCandidate) {
  return `${sha256}|${reasons.join(',')}|${evidence.hard_total}`;
}

export function moveInput(items: readonly CleanupCandidate[]): CleanupApplyInput {
  return { items: items.map(({ path, sha256, reasons, evidence }) => reasons.length
    ? { path, sha256, acknowledge_reasons: reasons, acknowledge_hard_refs: evidence.hard_total } : { path, sha256 }), reason: legacyCleanupReason };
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

export interface PurgeSheet { id: string; bytes: number; held: TrashItem[] }
export function freezePurge(batch: TrashBatch): PurgeSheet {
  const restored = new Set(batch.restored);
  return { id: batch.id, bytes: batch.bytes, held: structuredClone(batch.items.filter(item => !restored.has(item.path))) };
}
export function purgeInput(sheet: PurgeSheet, typed: string): PurgeInput | null {
  return sheet.id !== '' && typed === sheet.id ? { batch_id: sheet.id, confirm: typed } : null;
}
