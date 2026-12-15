import { t } from '../i18n';
export interface ManageNotice {
  message: string;
  undoable: boolean;
  affectsItem?: false;
  rehomeTarget?: { id: string; label: string; sources?: string[] };
  queueHref?: string;
  queueLabel?: string;
  tone?: 'default' | 'error';
  durationMs?: number;
  rename?: { from: string; to: string };
}

export function categoryCreatedNotice(id: string, label: string, parent: string | null): ManageNotice {
  return {
    message: t.shared.manageNotice.createdCategory(label),
    undoable: true,
    affectsItem: false,
    rehomeTarget: parent === null ? undefined : { id, label, sources: [parent] },
  };
}
