import { t } from '../../i18n';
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
  const { entries } = round;
  const index = entries.findIndex(item => item.id === id);
  const start = index < 0 ? direction === 1 ? -1 : entries.length : index;
  const limit = index < 0 ? entries.length : entries.length - 1;
  for (let step = 1; step <= limit; step++) {
    const next = start + step * direction;
    if (!wrap && (next < 0 || next >= entries.length)) break;
    const candidate = entries[(next + entries.length) % entries.length];
    if (!round.completed.has(candidate.id)) return candidate;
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

export const roundNames: Record<RoundKind, string> = { set: t.assets.inbox.reviewAssetSets, suggestion: t.assets.inbox.reviewCategorySuggestions, review: t.assets.inbox.decideWhetherToApproveAssets };
