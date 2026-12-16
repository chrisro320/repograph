import { useId, useState } from 'react';
import { CornerDownRight, FolderSymlink, LoaderCircle } from 'lucide-react';
import type { LinkedMedia } from '@contract';
import { api } from '../../api';
import { Dialog } from '../../design/ui';
import { t } from '../../i18n';
import { Failure } from '../../shared/ui';

type Navigate = (path: string, snapshot: string) => void;

export function LinkedFolders({ folders, onBrowse, onRevoke }: {
  folders: LinkedMedia[]; onBrowse: Navigate; onRevoke: Navigate;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const busy = pending !== null;
  async function change(folder: LinkedMedia) {
    if (busy) return;
    const snapshot = window.location.hash;
    setPending(folder.path);
    setError(null);
    try {
      const result = await api.setLinkedMedia({ ...folder, enabled: !folder.enabled });
      setOpen(false);
      if (result.enabled) onBrowse(result.path, snapshot);
      else onRevoke(result.path, snapshot);
    } catch (reason) {
      setError(reason);
    } finally {
      setPending(null);
    }
  }
  return <>
    <button type="button" className="button quiet" aria-haspopup="dialog" onClick={() => { setError(null); setOpen(true); }}>
      <FolderSymlink size={16} aria-hidden="true" />{t.assets.gallery.linkedFolders}
    </button>
    {open && <Dialog title={t.assets.gallery.linkedFolders} open onClose={() => { if (!busy) setOpen(false); }}>
      {error != null && <Failure error={error} />}
      {folders.map((folder, index) => <div key={`${folder.path}\0${folder.target}`} className="linked-folder-row" aria-busy={pending === folder.path}>
        <div id={`${id}-${index}`} className="linked-folder-path" dir="ltr">
          <strong>{folder.path}</strong>
          <span className="linked-folder-target"><CornerDownRight size={14} aria-hidden="true" />{folder.target}</span>
        </div>
        <div className="linked-folder-actions">
          {folder.enabled && <button type="button" className="button" disabled={busy} aria-describedby={`${id}-${index}`}
            onClick={() => { setOpen(false); onBrowse(folder.path, window.location.hash); }}>{t.common.open}</button>}
          <button type="button" className={folder.enabled ? 'button quiet' : 'button primary'} disabled={busy}
            aria-describedby={`${id}-${index}`} onClick={() => void change(folder)}>
            {pending === folder.path && <LoaderCircle size={16} className="spinning" aria-hidden="true" />}
            {folder.enabled ? t.assets.gallery.revokeAccess : t.assets.gallery.allowReadOnly}
          </button>
        </div>
      </div>)}
    </Dialog>}
  </>;
}
