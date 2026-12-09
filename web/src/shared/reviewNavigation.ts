import type { AssetItem, AssetMeta } from '@contract';
import type { ManageNotice } from './manageNotice';

export interface ReviewRoundProgress {
  total: number;
  nextLabel: string | null;
  starting: boolean;
  startNext: () => void;
}

export interface QueueItem {
  id: string;
  kind: 'set' | 'suggestion' | 'review';
  title: string;
}

export interface ReviewQueue {
  kind: 'suggestion' | 'set' | 'review';
  label: string;
  position: number | null;
  remaining: number;
  round?: ReviewRoundProgress;
  previous: boolean;
  next: boolean;
  find: (direction: -1 | 1) => Promise<(() => void) | null>;
  afterDecision: () => Promise<(() => void) | null>;
  settle: (item: QueueItem, write: () => Promise<ManageNotice>, expected?: ManageNotice) => void;
}

export interface ReviewNavigation {
  previous: boolean;
  next: boolean;
  neighbours: AssetItem[];
  inSet: boolean;
  suggestionQueue: boolean;
  inbox?: ReviewQueue;
  find: (direction: -1 | 1) => Promise<(() => void) | null>;
  findNextSet: (id: string) => Promise<(() => void) | null>;
  choose: (path: string, setId?: string) => void;
  retry: () => void;
}

export async function afterMemberRemoval(navigation: ReviewNavigation, dissolves: boolean, detach: (() => void) | undefined, close: () => void) {
  if (detach || !navigation.inSet || !navigation.inbox) return detach;
  if (dissolves) return (await navigation.inbox.afterDecision()) ?? close;
  return (await navigation.find(1)) ?? (await navigation.find(-1)) ?? close;
}

export interface FileReviewProps {
  path: string;
  writable: boolean;
  expanded: boolean;
  setPage: boolean;
  quickLook?: boolean;
  onClose: () => void;
  onExpand: (open: boolean) => void;
  onOpenSet: (id: string) => void;
  onDetach?: () => void;
  onSaved: (path: string, meta: AssetMeta, revision: string, stamped: boolean) => void;
  navigation: ReviewNavigation;
  moveShortcutBlocked: boolean;
  onManageAction: (notice: ManageNotice) => void;
  notice: ManageNotice | null;
  undoing: boolean;
  onUndo: () => void;
}
