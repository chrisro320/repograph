import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { isUndoShortcut } from './shortcuts';
import type { ShortcutEventLike } from './shortcuts';

type Entry = { order: number; label: string | null; enabled: boolean; undo: () => void };
const empty = { foreground: null as symbol | null, action: null as symbol | null, actionLabel: null as string | null };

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
      const priority = entry.label ? entry.order : 0;
      if (entry.enabled && priority >= actionOrder) { action = owner; actionOrder = priority; }
    }
    const actionLabel = action && owners.get(action)!.label;
    if (foreground === snapshot.foreground && action === snapshot.action && actionLabel === snapshot.actionLabel) return;
    snapshot = { foreground, action, actionLabel };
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
    register(owner: symbol, receipt: object | null, enabled: boolean, run: () => void, label: string | null) {
      const order = receipt ? issued.get(receipt) ?? ++sequence : 0;
      if (receipt) issued.set(receipt, order);
      owners.set(owner, { order, label, enabled, undo: run });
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

export function usePageUndo(receipt: object | null, enabled: boolean, run: () => void, label: string | null) {
  const owner = useRef<symbol>(null);
  if (!owner.current) owner.current = Symbol();
  const latest = useRef(run);
  useLayoutEffect(() => { latest.current = run; }, [run]);
  useLayoutEffect(() => {
    if (receipt || enabled) return pageUndo.register(owner.current!, receipt, enabled, () => latest.current(), label);
  }, [receipt, enabled, label]);
  const snapshot = useSyncExternalStore(pageUndo.subscribe, pageUndo.snapshot, serverSnapshot);
  return presentPageUndo(snapshot, owner.current, enabled, pageUndo.undo);
}

export function presentPageUndo({ foreground, action, actionLabel }: typeof empty, owner: symbol, enabled: boolean, undo: () => void) {
  return {
    visible: foreground === null || foreground === owner,
    active: enabled && (action === null || action === owner),
    alternate: foreground === owner && action !== owner ? actionLabel : null,
    undo,
  };
}
