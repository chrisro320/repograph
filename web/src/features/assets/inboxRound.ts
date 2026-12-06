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

export function roundWindow(round: ReviewRound, id: string, ahead: number, behind: number) {
  const walk = (direction: -1 | 1, limit: number) => {
    const found: RoundEntry[] = [];
    for (let entry = pendingRoundEntry(round, id, direction); entry && found.length < limit; entry = pendingRoundEntry(round, entry.id, direction)) found.push(entry);
    return found;
  };
  const after = walk(1, ahead), before = walk(-1, behind);
  return Array.from({ length: Math.max(after.length, before.length) }, (_, index) => [after[index], before[index]])
    .flat().filter((entry): entry is RoundEntry => !!entry);
}

export const roundNames: Record<RoundKind, string> = { set: '確認素材組', suggestion: '核對分類建議', review: '判定素材是否通過' };
