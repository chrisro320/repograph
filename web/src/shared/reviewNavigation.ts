import type { AssetItem, AssetMeta } from '@contract';
import type { ComponentType } from 'react';
import type { ManageNotice } from './manageNotice';
import type { CategoryIndex } from './taxonomy';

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

export function galleryReviewAddress(params: URLSearchParams) {
  const setId = params.get('set') || '';
  const quick = params.get('quick') || '';
  const preview = params.get('preview');
  const legacyPath = params.get('path') || '';
  const path = quick || legacyPath || (setId && preview && preview !== '1' ? preview : '');
  return { path, setId, showSet: !!setId && !quick && !legacyPath && !preview, planId: path || setId ? '' : params.get('plan') || '' };
}

export function wrappedReviewIndex(index: number, length: number, direction: -1 | 1) {
  return length > 1 && index >= 0 && index < length ? (index + direction + length) % length : undefined;
}

export async function afterMemberRemoval(navigation: ReviewNavigation, dissolves: boolean, detach: (() => void) | undefined, close: () => void) {
  if (!navigation.inSet) return detach;
  if (dissolves) return (await navigation.inbox?.afterDecision()) ?? detach ?? close;
  return (await navigation.find(1)) ?? detach ?? close;
}

export interface SetReviewPanelProps {
  id: string; writable: boolean; moveShortcutBlocked?: boolean; blockedReason?: string;
  categories: CategoryIndex; activePath?: string;
  openPreview: (path: string) => void;
  memberUrl: (path: string) => string; onClose: () => void; onDiscard?: () => void; findNext?: () => Promise<(() => void) | null>; noNext?: () => void;
  onManageAction: (notice: ManageNotice) => void;
  settle?: (write: () => Promise<ManageNotice>) => void;
  embedded?: boolean; onBusy?: (busy: boolean) => void;
  beforeWrite?: () => Promise<boolean>;
}

export interface FileReviewProps {
  path: string;
  writable: boolean;
  expanded: boolean;
  setPage: boolean;
  quickLook?: boolean;
  showSet?: boolean;
  setId?: string;
  setPanel: ComponentType<SetReviewPanelProps>;
  memberUrl?: (path: string, setId: string) => string;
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
