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
    if (reason === 'used') return '移走會讓正式引用失效。';
    if (reason === 'approved') return '已通過審閱，確定不要了再加入。';
    if (reason === 'protected_zone') return '位於正式分區，確認是用不到的工作稿再加入。';
    const id = reason.slice('field:'.length);
    return `「${fields.find(field => field.id === id)?.label ?? id}」仍標記為保留。`;
  }).join('');
}
