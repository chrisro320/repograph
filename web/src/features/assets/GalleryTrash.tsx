import { useRef } from 'react';
import { Trash2 } from 'lucide-react';
import { t } from '../../i18n';
import { api, UserFacingError } from '../../api';
import { errorMessage } from '../../api/hooks';
import type { ManageNotice } from '../../shared/manageNotice';
import { discardObjects } from '../../shared/objectDiscard';
import { usePointerDrop } from '../../shared/pointerDrag';
import type { AssetDragPayload, DragPayload } from './taxonomyManage';
import './stack.css';

async function discardDraggedAssets(payload: AssetDragPayload, revision?: string): Promise<ManageNotice> {
  const sets = await Promise.all(payload.sets.map(id => api.set(id)));
  if (revision && sets.some(set => set.revision !== revision)) throw new UserFacingError(t.errors.catalogChanged);
  const paths = [...new Set([...payload.paths, ...sets.flatMap(set => set.members)])];
  const reason = sets.length === 1 && !payload.paths.length ? payload.singleLabel ?? sets[0].title
    : !sets.length && paths.length === 1 ? payload.singleLabel ?? paths[0].split('/').at(-1) ?? '' : '';
  return discardObjects(api, { paths, reason });
}

export function GalleryTrash({ drag, writable, revision, onNotice, onDiscarded }: {
  drag: DragPayload | null; writable: boolean; revision?: string;
  onNotice: (notice: ManageNotice) => void; onDiscarded: () => void;
}) {
  const zone = useRef<HTMLDivElement>(null);
  usePointerDrop(zone, () => {
    if (!writable || drag?.kind !== 'assets') return;
    void discardDraggedAssets(drag, revision).then(notice => {
      onDiscarded();
      onNotice(notice);
    }).catch(error => onNotice({ message: errorMessage(error), undoable: false, tone: 'error', durationMs: 5000 }));
  });
  if (!writable || drag?.kind !== 'assets') return null;
  return <div ref={zone} className="gallery-trash-zone" role="status" data-pointer-zone="" data-pointer-drop="trash">
    <span data-pointer-feedback><Trash2 size={20} aria-hidden="true" />{t.shared.objectDiscard.action(false)}</span>
  </div>;
}
