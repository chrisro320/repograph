import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { isUndoShortcut } from './shortcuts';
import type { ShortcutEventLike } from './shortcuts';

type Entry = { order: number; priority: number; enabled: boolean; undo: () => void };
const empty = { foreground: null as symbol | null, action: null as symbol | null };

export function createPageUndo() {
  const owners = new Map<symbol, Entry>();
  const issued = new WeakMap<object, number>();
  const subscribers = new Set<() => void>();
  let sequence = 0;
  let snapshot = empty;

  function publish() {
    let foreground: symbol | null = null, action: symbol | null = null;
    let noticeOrder = 0, actionOrder = -Infinity;
    for (const [owner, entry] of owners) {
      if (entry.order > noticeOrder) { foreground = owner; noticeOrder = entry.order; }
      if (entry.enabled && entry.priority >= actionOrder) { action = owner; actionOrder = entry.priority; }
    }
    if (foreground === snapshot.foreground && action === snapshot.action) return;
    snapshot = { foreground, action };
    for (const notify of subscribers) notify();
  }
  function undo() {
    if (snapshot.action !== null) owners.get(snapshot.action)!.undo();
  }
  function keydown(event: ShortcutEventLike & { repeat?: boolean; preventDefault(): void }) {
    if (snapshot.action === null || event.repeat || !isUndoShortcut(event)) return;
    event.preventDefault();
    undo();
  }
  return {
    snapshot: () => snapshot, undo, keydown,
    subscribe(notify: () => void) {
      subscribers.add(notify);
      return () => { subscribers.delete(notify); };
    },
    register(owner: symbol, receipt: object | null, enabled: boolean, run: () => void, explicit = !!receipt) {
      const order = receipt ? issued.get(receipt) ?? ++sequence : 0;
      if (receipt) issued.set(receipt, order);
      owners.set(owner, { order, priority: explicit ? order : 0, enabled, undo: run });
      if (owners.size === 1 && typeof window !== 'undefined') window.addEventListener('keydown', keydown);
      publish();
      return () => {
        owners.delete(owner);
        if (!owners.size && typeof window !== 'undefined') window.removeEventListener('keydown', keydown);
        publish();
      };
    },
  };
}

const pageUndo = createPageUndo();
const serverSnapshot = () => empty;

export function usePageUndo(receipt: object | null, enabled: boolean, run: () => void, explicit = !!receipt) {
  const owner = useRef<symbol>(null);
  if (!owner.current) owner.current = Symbol();
  const latest = useRef(run);
  useLayoutEffect(() => { latest.current = run; }, [run]);
  useLayoutEffect(() => {
    if (receipt || enabled) return pageUndo.register(owner.current!, receipt, enabled, () => latest.current(), explicit);
  }, [receipt, enabled, explicit]);
  const { foreground, action } = useSyncExternalStore(pageUndo.subscribe, pageUndo.snapshot, serverSnapshot);
  return { visible: foreground === null || foreground === owner.current, active: enabled && (action === null || action === owner.current), undo: pageUndo.undo };
}
