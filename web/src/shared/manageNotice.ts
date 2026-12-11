import { t } from '../i18n';
import type { BulkAssetResult, ReviewField } from '@contract';

export interface ManageNotice {
  message: string;
  undoable: boolean;
  affectsItem?: false;
  basket?: { rejected: BulkAssetResult['rejected']; fields: ReviewField[]; admit?: (paths: string[]) => Promise<unknown> };
  rehomeTarget?: { id: string; label: string; sources?: string[] };
  queueHref?: string;
  queueLabel?: string;
  tone?: 'default' | 'error';
  durationMs?: number;
}

export function categoryCreatedNotice(id: string, label: string, parent: string | null): ManageNotice {
  return {
    message: t.shared.manageNotice.createdCategory(label),
    undoable: true,
    affectsItem: false,
    rehomeTarget: parent === null ? undefined : { id, label, sources: [parent] },
  };
}
