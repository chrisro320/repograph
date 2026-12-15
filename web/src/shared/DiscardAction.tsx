import { t } from '../i18n';
import { useCallback, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { FileKind } from '@contract';
import { api } from '../api';
import { errorMessage, useMeta } from '../api/hooks';
import { Button } from '../design/ui';
import type { ManageNotice } from './manageNotice';
import { discardObjects } from './objectDiscard';
import { UndoBar } from './UndoBar';

type Report = (notice: ManageNotice) => void;

export const discardable = (kind: FileKind | null | undefined) => kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'model';

export async function undoDiscard(): Promise<ManageNotice> {
  await api.undo();
  return { message: t.shared.objectDiscard.undone, undoable: false };
}

export function useDiscardNotices() {
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  const [undoing, setUndoing] = useState(false);
  const report = useCallback<Report>(next => setNotice(next), []);
  async function undo() {
    if (undoing || !notice?.undoable) return;
    setUndoing(true);
    try {
      setNotice(await undoDiscard());
    } catch (error) {
      setNotice({ message: errorMessage(error), undoable: false, tone: 'error' });
    } finally {
      setUndoing(false);
    }
  }
  const bar = <UndoBar notice={notice} canUndo={!undoing && !!notice?.undoable} canJudge={false} undoing={undoing}
    onUndo={() => void undo()} onDismiss={() => setNotice(null)} />;
  return { report, bar };
}

export function DiscardAction({ path, onNotice, className = 'quiet' }: { path: string; onNotice: Report; className?: string }) {
  const { meta } = useMeta();
  const [busy, setBusy] = useState(false);
  if (!meta || !meta.catalog_writable || meta.read_only) return null;
  async function discard() {
    if (busy) return;
    setBusy(true);
    try {
      onNotice(await discardObjects(api, { paths: [path], reason: path.split('/').at(-1) }));
    } catch (error) {
      onNotice({ message: errorMessage(error), undoable: false, tone: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return <Button className={className} disabled={busy} onClick={() => void discard()}>
    <Trash2 size={16} aria-hidden="true" />{t.shared.objectDiscard.action(false)}
  </Button>;
}
