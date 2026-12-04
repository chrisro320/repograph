export interface ManageNotice {
  message: string;
  undoable: boolean;
  rehomeTarget?: { id: string; label: string; sources?: string[] };
  queueHref?: string;
  queueLabel?: string;
  tone?: 'default' | 'error';
  durationMs?: number;
}
