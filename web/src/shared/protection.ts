import type { ProtectReason, ReviewField } from '@contract';

const reasonText = {
  used: '有正式內容直接引用這個檔案',
  approved: '審閱已通過',
  protected_zone: '位於正式文件區、正式素材或程式工程分區',
} as const;

export function protectionText(reasons: readonly ProtectReason[], fields: readonly ReviewField[]): string {
  return reasons.map(reason => {
    if (reason in reasonText) return reasonText[reason as keyof typeof reasonText];
    const id = reason.slice('field:'.length);
    const field = fields.find(spec => spec.id === id);
    return field?.protect_label || field?.label || `欄位 ${id} 啟用了保護`;
  }).join('；');
}

export function protectionGuidance(reasons: readonly ProtectReason[], fields: readonly ReviewField[]): string {
  return reasons.map(reason => {
    if (reason === 'used') return '請先移除正式內容對此檔案的引用。';
    if (reason === 'approved') return '請先在審閱資料中將「通過」改為其他狀態。';
    if (reason === 'protected_zone') return '正式分區的檔案不能清理；若是工作稿，請先移到實驗或過程資料夾。';
    const id = reason.slice('field:'.length);
    return `請先在審閱資料中清除「${fields.find(field => field.id === id)?.label ?? id}」。`;
  }).join('');
}
