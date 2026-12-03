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
