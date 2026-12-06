import { createContext, useContext, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { Layers3 } from 'lucide-react';
import type { StackItem } from '@contract';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';
import type { ManageNotice } from '../../shared/manageNotice';
import { pointerDropLabel, usePointerDrop } from '../../shared/pointerDrag';
import type { AssetDragPayload } from './taxonomyManage';
import './stack.css';

type Card = { path: string; title: string } | { set: string; title: string; size: number };
export interface StackSession { card: Card; revision: string }

export function stackSession(drag: AssetDragPayload, revision?: string): StackSession | undefined {
  if (!revision || drag.count !== 1) return;
  const id = drag.sets[0];
  if (id) {
    if (drag.setSize !== undefined) return { card: { set: id, title: drag.singleLabel ?? id, size: drag.setSize }, revision };
  } else if (drag.paths[0]) {
    const path = drag.paths[0];
    return { card: { path, title: drag.singleLabel ?? path.slice(path.lastIndexOf('/') + 1) }, revision };
  }
}

function ref(card: Card): StackItem { return 'set' in card ? { set: card.set } : { path: card.path }; }
function hint(source: Card, target: Card) {
  if ('path' in source) {
    return 'set' in target ? pointerDropLabel({ action: 'merge', target: target.title })
      : source.path === target.path ? null : pointerDropLabel({ action: 'group', target: target.title });
  }
  if ('path' in target) return pointerDropLabel({ action: 'merge', item: target.title, target: source.title });
  if (source.set === target.set) return null;
  return source.size > target.size ? pointerDropLabel({ action: 'merge', item: target.title, target: source.title })
    : pointerDropLabel({ action: 'merge', target: target.title });
}
const StackContext = createContext<{ source: Card; receive: (card: Card) => void } | null>(null);

export function StackGallery({ session, notice, children }: {
  session?: StackSession; notice: (value: ManageNotice) => void; children: ReactNode;
}) {
  const active = useMemo(() => {
    if (!session) return null;
    const source = session.card;
    return { source, async receive(target: Card) {
      try {
        const { item } = await api.stackSet({ source: ref(source), target: ref(target) }, session.revision);
        const absorbed = 'set' in source && source.set === item.id ? target.title : source.title;
        notice({ message: `已將「${absorbed}」併入「${item.title}」`, undoable: true });
      } catch (error) {
        notice({ message: errorMessage(error), undoable: false, tone: 'error' });
      }
    } };
  }, [session, notice]);
  return <StackContext.Provider value={active}>
    <div className="gallery-grid">{children}</div>
  </StackContext.Provider>;
}

export function StackPlate({ card, className, children }: { card: Card; className: string; children: ReactNode }) {
  const active = useContext(StackContext);
  const plate = useRef<HTMLElement>(null);
  const label = active && hint(active.source, card);
  usePointerDrop(plate, () => { if (label) active?.receive(card); });
  return <article ref={plate} role="listitem" className={className} data-pointer-zone=""
    data-pointer-drop={label ? 'stack' : undefined}>
    {children}
    {label && <span className="stack-drop-hint" role="status" data-pointer-feedback><Layers3 size={15} aria-hidden="true" /><span>{label}</span></span>}
  </article>;
}
