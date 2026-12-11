import { t } from '../i18n';
import { useCallback, useRef, useState } from 'react';
import { ListMinus, ShoppingBasket } from 'lucide-react';
import type { FileKind } from '@contract';
import { api } from '../api';
import { errorMessage, useMeta, useRead } from '../api/hooks';
import { Button } from '../design/ui';
import type { ManageNotice } from './manageNotice';
import { basketNotice, changeBasket } from './objectBasket';
import { UndoBar } from './UndoBar';

export type BasketChange = { revision: string; removed: boolean };
type Report = (notice: ManageNotice, change?: BasketChange) => void;

export const basketable = (kind: FileKind | null | undefined) => kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'model';

export async function undoBasketChange(change: BasketChange): Promise<ManageNotice> {
  if ((await api.planned()).revision !== change.revision) return { message: t.shared.basketAction.basketChanged, undoable: false, tone: 'error' };
  await api.undo();
  return { message: change.removed ? t.shared.basketAction.undoBasketRemoval : t.shared.basketAction.undoBasketAddition, undoable: false };
}

export function useBasketNotices() {
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  const [undoing, setUndoing] = useState(false);
  const change = useRef<BasketChange | undefined>(undefined);
  const report = useCallback<Report>((next, made) => { change.current = made; setNotice(next); }, []);
  async function undo() {
    const made = change.current;
    if (undoing || !made) return;
    setUndoing(true);
    try {
      change.current = undefined;
      setNotice(await undoBasketChange(made));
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

export function BasketAction({ path, onNotice, className = 'quiet' }: { path: string; onNotice: Report; className?: string }) {
  const { meta } = useMeta();
  const writable = !!meta && meta.catalog_writable && !meta.read_only;
  const asset = useRead('asset', writable ? [path] : null).resource;
  const [busy, setBusy] = useState(false);
  if (!writable || asset.state === 'error') return null;
  const item = asset.state === 'ready' ? asset.data : null;
  const remove = item?.cleanup === 'to_clean';
  const fields = meta.review_fields;
  async function change() {
    if (!item || busy) return;
    setBusy(true);
    try {
      const { revision } = await api.planned();
      const result = await changeBasket(api, [item], remove, revision);
      const changed = result.revision !== revision;
      onNotice(basketNotice(result.item, remove, changed, fields,
        paths => api.patchAssets({ paths, patch: { cleanup: 'to_clean', allow_protected: true } }, result.revision)),
        changed ? { revision: result.revision, removed: remove } : undefined);
    } catch (error) {
      onNotice({ message: errorMessage(error), undoable: false, tone: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return <Button className={className} disabled={!item || busy} onClick={() => void change()}>
    {remove ? <ListMinus size={16} aria-hidden="true" /> : <ShoppingBasket size={16} aria-hidden="true" />}{remove ? t.shared.basketAction.removeFromBasket : t.shared.basketAction.addToBasket}
  </Button>;
}
