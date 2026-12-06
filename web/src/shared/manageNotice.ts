import type { BulkAssetResult, ReviewField } from '@contract';

export interface ManageNotice {
  message: string;
  undoable: boolean;
  basket?: { rejected: BulkAssetResult['rejected']; fields: ReviewField[] };
  rehomeTarget?: { id: string; label: string; sources?: string[] };
  queueHref?: string;
  queueLabel?: string;
  tone?: 'default' | 'error';
  durationMs?: number;
}
