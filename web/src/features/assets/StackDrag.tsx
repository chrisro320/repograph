import { createContext, useContext, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Layers3 } from 'lucide-react';
import type { StackItem } from '@contract';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';
import { number } from '../../shared/format';
import type { ManageNotice } from '../../shared/manageNotice';
import { pointerDropLabel, usePointerDrop } from '../../shared/pointerDrag';
import type { AssetDragPayload } from './taxonomyManage';
import './stack.css';

type FileCard = { path: string; title: string; category?: string | null; memberOf?: { id: string; title: string } | null };
type Card = FileCard | { set: string; title: string; size: number };
type StackSession = { revision: string } & ({ source: Card } | { paths: string[] }) | { reason: string };

export function stackSession(drag: AssetDragPayload, revision?: string): StackSession {
  if (!revision) return { reason: '尚未讀到圖錄版本，請稍後再試。' };
  if (!drag.sets.length && drag.paths.length > 1) return { paths: drag.paths, revision };
  const id = drag.sets[0];
  if (id && drag.sets.length === 1 && !drag.paths.length && drag.setSize !== undefined) {
    return { source: { set: id, title: drag.singleLabel ?? id, size: drag.setSize }, revision };
  }
  if (!id && drag.paths.length === 1) {
    const path = drag.paths[0];
    return { source: { path, title: drag.singleLabel ?? path.slice(path.lastIndexOf('/') + 1) }, revision };
  }
  return { reason: '一次只能拖曳多件檔案或一個素材組。' };
}

function ref(card: Card): StackItem { return 'set' in card ? { set: card.set } : { path: card.path }; }
function destination(paths: string[], target: Card) {
  return 'set' in target ? { id: target.set, title: target.title } : !paths.includes(target.path) ? target.memberOf : null;
}

function hint(session: StackSession, target: Card) {
  if ('reason' in session) return session.reason;
  if ('paths' in session) {
    const set = destination(session.paths, target);
    if (set) return `加入「${set.title}」`;
    const count = number.format(session.paths.length);
    return 'path' in target && session.paths.includes(target.path) ? `將 ${count} 件素材組成一組`
      : `將 ${count} 件素材與「${target.title}」組成一組`;
  }
  const { source } = session;
  if ('path' in source) {
    return 'set' in target ? pointerDropLabel({ action: 'merge', target: target.title })
      : source.path === target.path ? '已在同一張卡片。' : pointerDropLabel({ action: 'group', target: target.title });
  }
  if ('path' in target) return pointerDropLabel({ action: 'merge', item: target.title, target: source.title });
  if (source.set === target.set) return '已在同一素材組。';
  return source.size > target.size ? pointerDropLabel({ action: 'merge', item: target.title, target: source.title })
    : pointerDropLabel({ action: 'merge', target: target.title });
}

const StackContext = createContext<{ session: StackSession; receive: (card: Card) => Promise<void> } | null>(null);

export function StackGallery({ session, notice, children }: {
  session?: StackSession; notice: (value: ManageNotice) => void; children: ReactNode;
}) {
  const active = useMemo(() => {
    if (!session) return null;
    return { session, async receive(target: Card) {
      if ('reason' in session) throw new Error(session.reason);
      if ('paths' in session) {
        const { paths, revision } = session;
        const set = destination(paths, target);
        if (set) {
          const result = await api.patchSet(set.id, { add: paths }, revision);
          notice(result.revision === revision
            ? { message: `素材已在「${set.title}」內`, undoable: false }
            : { message: `已加入素材組「${result.item?.title ?? set.title}」`, undoable: true });
        } else if ('path' in target) {
          const title = target.title.replace(/(.+)\.[^.]+$/, '$1').trim() || target.title;
          const { item } = await api.createSet({ title, paths: [...new Set([target.path, ...paths])], category: target.category }, revision);
          notice({ message: `已建立素材組「${item.title}」（${number.format(item.members.length)} 件）`, undoable: true });
        }
        return;
      }
      const { source, revision } = session;
      if ('path' in source && 'path' in target && source.path === target.path ||
          'set' in source && 'set' in target && source.set === target.set) {
        notice({ message: hint(session, target), undoable: false });
        return;
      }
      const { item } = await api.stackSet({ source: ref(source), target: ref(target) }, revision);
      const absorbed = 'set' in source && source.set === item.id ? target.title : source.title;
      notice({ message: `已將「${absorbed}」併入「${item.title}」`, undoable: true });
    } };
  }, [session, notice]);
  return <StackContext.Provider value={active}>
    <div className="gallery-grid">{children}</div>
  </StackContext.Provider>;
}

export function StackPlate({ card, className, children }: { card: Card; className: string; children: ReactNode }) {
  const active = useContext(StackContext);
  const plate = useRef<HTMLElement>(null);
  const [error, setError] = useState('');
  const label = active && hint(active.session, card);
  usePointerDrop(plate, () => {
    if (!active) return;
    setError('');
    void active.receive(card).catch(reason => setError(errorMessage(reason)));
  });
  return <article ref={plate} role="listitem" className={className} data-pointer-zone=""
    data-pointer-drop={label ? 'stack' : undefined}>
    {children}
    {label && <span className="stack-drop-hint" role="status" data-pointer-feedback><Layers3 size={16} aria-hidden="true" /><span>{label}</span></span>}
    {!active && error && <span className="stack-drop-hint" style={{ display: 'flex' }} role="alert">{error}</span>}
  </article>;
}
