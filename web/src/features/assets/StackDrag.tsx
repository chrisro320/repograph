import { createContext, useContext, useMemo, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import { Layers3 } from 'lucide-react';
import type { StackItem } from '@contract';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';
import type { ManageNotice } from '../../shared/manageNotice';
import type { AssetDragPayload } from './taxonomyManage';
import './stack.css';

type Card = { path: string; title: string } | { set: string; title: string; size: number };
export interface StackSession { card: Card; revision: string }

/** Keep the taxonomy payload intact. Multi-selection can move to a category, not onto a card. */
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
    return 'set' in target ? `併入「${target.title}」` : source.path === target.path ? null : '疊成新組';
  }
  if ('path' in target) return `併入「${source.title}」`;
  if (source.set === target.set) return null;
  return source.size > target.size ? `「${source.title}」吃掉「${target.title}」` : `「${target.title}」吃掉「${source.title}」`;
}
const StackContext = createContext<{ source: Card; receive: (card: Card) => void } | null>(null);

export function StackGallery({ session, finish, notice, children }: {
  session?: StackSession; finish: () => void; notice: (value: ManageNotice) => void; children: ReactNode;
}) {
  const active = useMemo(() => {
    if (!session) return null;
    const source = session.card;
    return { source, async receive(target: Card) {
      finish();
      try {
        const { item } = await api.stackSet({ source: ref(source), target: ref(target) }, session.revision);
        const absorbed = 'set' in source && source.set === item.id ? target.title : source.title;
        notice({ message: `已將「${absorbed}」併入「${item.title}」`, undoable: true });
      } catch (error) {
        notice({ message: errorMessage(error), undoable: false, tone: 'error' });
      }
    } };
  }, [session, finish, notice]);
  return <StackContext.Provider value={active}>
    <div className="gallery-grid">{children}</div>
  </StackContext.Provider>;
}

export function StackPlate({ card, className, children }: { card: Card; className: string; children: ReactNode }) {
  const active = useContext(StackContext);
  const [over, setOver] = useState<Card | null>(null);
  const label = active && hint(active.source, card);
  const hovering = !!label && over === active?.source;
  function accept(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (active && over !== active.source) setOver(active.source);
  }
  return <article role="listitem" className={className} data-stack-target={!!label || undefined} data-stack-over={hovering || undefined}
    onDragStart={event => {
      // Native link/image drags can include a URL. Dropping our card on blank space must not navigate.
      if (event.dataTransfer.types.includes('application/x-repograph-assets')) {
        event.dataTransfer.clearData('text/uri-list');
        event.dataTransfer.clearData('text/html');
      }
    }}
    onDragOver={label ? accept : undefined} onDragLeave={label ? event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOver(null);
    } : undefined} onDrop={label && active ? event => {
      event.preventDefault();
      setOver(null);
      active.receive(card);
    } : undefined}>
    {children}
    {hovering && <span className="stack-drop-hint" role="status"><Layers3 size={15} aria-hidden="true" /><span>{label}</span></span>}
  </article>;
}
