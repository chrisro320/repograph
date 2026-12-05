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
export const risks = { safe: '安全', review: '需確認', protected: '受保護' } satisfies Record<CleanupRisk, string>;
export const gitStates = { tracked: 'Git 已追蹤', untracked: 'Git 未追蹤', ignored: 'Git 已忽略' } satisfies Record<GitFileState, string>;
export const skipReasons = {
  changed: '檔案內容已變更，與核對的指紋不同。', protected: '檔案目前受保護，不能移動。',
  missing: '原路徑已找不到檔案。', not_in_basket: '檔案已不在清理籃內。',
  occupied: '原路徑已有檔案，未覆寫。', missing_in_trash: '回收區內已找不到檔案。',
} satisfies Record<CleanupSkip['reason'], string>;

interface GroupedPlan {
  groups: Record<CleanupRisk, CleanupCandidate[]>;
  eligible: number;
  bytes: number;
  sidecars: number;
}
export function groupPlan(plan: CleanupPlan): GroupedPlan {
  const groups: Record<CleanupRisk, CleanupCandidate[]> = { safe: [], review: [], protected: [] };
  let bytes = 0, sidecars = 0;
  for (const item of plan.items) {
    const risk = item.reasons.length ? 'protected' : item.risk;
    groups[risk].push(item);
    if (risk !== 'protected') { bytes += item.size; sidecars += item.sidecars.length; }
  }
  return { groups, eligible: groups.safe.length + groups.review.length, bytes, sidecars };
}

export interface MoveSheet { items: CleanupCandidate[]; bytes: number; sidecars: number; protectedCount: number }
export function freezeMove(plan: GroupedPlan): MoveSheet {
  const items = structuredClone([...plan.groups.safe, ...plan.groups.review]);
  return { items, bytes: plan.bytes, sidecars: plan.sidecars, protectedCount: plan.groups.protected.length };
}

export function moveInput(sheet: MoveSheet, reason: string, chosen?: ReadonlySet<string>): CleanupApplyInput {
  const items = chosen ? sheet.items.filter(item => chosen.has(item.path)) : sheet.items;
  return { items: items.map(({ path, sha256 }) => ({ path, sha256 })), reason: reason.trim() || '清理籃整理' };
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
