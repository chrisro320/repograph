import type { ProtectReason } from '@contract';

const reasonText: Record<ProtectReason, string> = {
  used: '有正式內容直接引用這個檔案',
  approved: '審閱已通過',
  steam_disclosed: '已列入 Steam AI 內容申報',
  protected_zone: '位於權威、正式素材或程式工程分區',
};

export function protectionText(reasons: readonly ProtectReason[]): string {
  return reasons.map(reason => reasonText[reason]).join('；');
}
