import type { CleanupApplyInput, CleanupCandidate, CleanupPlan, CleanupRisk, CleanupSkip, GitFileState, Meta, PurgeInput, RestoreInput, TrashBatch, TrashItem } from '@contract';

export const cleanupPageSize = 16;

export function cleanupTab(params: URLSearchParams) {
  return params.get('tab') === 'trash' ? 'trash' : 'basket';
}

export function cleanupLock(meta: Pick<Meta, 'read_only' | 'catalog_writable'>) {
  return meta.read_only ? '唯讀模式：可以核對清單，不能移動、還原或永久清除檔案，也不能變更清理籃。'
    : !meta.catalog_writable ? '圖錄無法寫入，清理與回收操作已停用。請檢查圖錄目錄的權限。' : null;
}

export const riskOrder = ['safe', 'review', 'protected'] as const;
export const risks = { safe: '可移到回收區', review: '請先看過', protected: '受保護' } satisfies Record<CleanupRisk, string>;
export const gitStates = { tracked: 'Git 已追蹤', untracked: 'Git 未追蹤', ignored: 'Git 已忽略' } satisfies Record<GitFileState, string>;
export const skipReasons = {
  changed: '檔案內容已變更，與核對的指紋不同。', protected: '確認後保護狀態有變（例如多了正式引用），未移動；請重新核對。',
  missing: '原路徑已找不到檔案。', not_in_basket: '檔案已不在清理籃內。',
  occupied: '原路徑已有檔案，未覆寫。', missing_in_trash: '回收區內已找不到檔案。',
} satisfies Record<CleanupSkip['reason'], string>;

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
    ? { path, sha256, acknowledge_reasons: reasons, acknowledge_hard_refs: evidence.hard_total } : { path, sha256 }), reason: '清理籃整理' };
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
