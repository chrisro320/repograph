import type { AssetItem, AssetMeta } from '@contract';
import type { ManageNotice } from './manageNotice';

export interface ReviewRoundProgress {
  total: number;
  nextLabel: string | null;
  starting: boolean;
  startNext: () => void;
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

export interface FileReviewProps {
  path: string;
  writable: boolean;
  expanded: boolean;
  setPage: boolean;
  onClose: () => void;
  onExpand: (open: boolean) => void;
  onOpenSet: (id: string) => void;
  onSaved: (path: string, meta: AssetMeta, revision: string, stamped: boolean) => void;
  navigation: ReviewNavigation;
  moveShortcutBlocked: boolean;
  onManageAction: (notice: ManageNotice) => void;
  notice: ManageNotice | null;
  undoing: boolean;
  onUndo: () => void;
}
