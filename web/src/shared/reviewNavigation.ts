import type { AssetItem, AssetMeta } from '@contract';
import type { ManageNotice } from './manageNotice';

export interface ReviewNavigation {
  previous: boolean;
  next: boolean;
  neighbours: AssetItem[];
  inSet: boolean;
  find: (direction: -1 | 1) => Promise<(() => void) | null>;
  findNextSet: (id: string) => Promise<(() => void) | null>;
  choose: (path: string, setId?: string) => void;
  retry: () => void;
}

/** The gallery owns routes, scope and undo; the file editor owns the current draft. */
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
