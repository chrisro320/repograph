import type { InboxRow } from './inboxItems';

export type RoundKind = InboxRow['kind'];
export interface RoundEntry { id: string; path: string; kind: RoundKind }
export interface ReviewRound {
  scope: string;
  kind: RoundKind;
  entries: readonly RoundEntry[];
  completed: ReadonlySet<string>;
}

export function pendingRoundEntry(round: ReviewRound, id: string, direction: -1 | 1, wrap = false) {
  const index = round.entries.findIndex(item => item.id === id);
  for (let i = index + direction; i >= 0 && i < round.entries.length; i += direction) {
    if (!round.completed.has(round.entries[i].id)) return round.entries[i];
  }
  if (wrap) for (let i = 0; i < index; i++) {
    if (!round.completed.has(round.entries[i].id)) return round.entries[i];
  }
  return null;
}

export const roundNames: Record<RoundKind, string> = { set: '確認素材組', suggestion: '核對分類建議', review: '判定素材是否通過' };
