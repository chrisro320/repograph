import { t } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import type { JudgeToolConfig } from '@contract';
import { judgeTools, RequestError } from '../../api';
import { errorMessage } from '../../api/hooks';
import type { ManageNotice } from '../../shared/manageNotice';
import { changeOrder, readUndo, rememberUndo, sameOrder } from './order';

type Notice = ManageNotice & { conflict?: boolean };
type Pending = { order: string[]; undo: boolean; manualModel?: string };

export interface ModelOrder {
  saved: JudgeToolConfig;
  order: string[];
  edit: (change: (value: string[]) => string[], undo?: boolean, manualModel?: string) => void;
  undo: () => void;
  busy: boolean;
  notice: Notice | null;
  setNotice: (notice: Notice | null) => void;
  canUndo: boolean;
}

export function useModelOrder(tool: string, initial: JudgeToolConfig, readOnly: boolean, onSaved?: () => void): ModelOrder {
  const [saved, setSaved] = useState(initial);
  const [order, setOrder] = useState(initial.model_order);
  const [previous, setPrevious] = useState(() => readUndo(tool, initial.model_order));
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const savedRef = useRef(initial), orderRef = useRef(initial.model_order);
  const savedCallback = useRef(onSaved);
  savedCallback.current = onSaved;
  const queue = useRef<Pending[]>([]), working = useRef(false), lastRead = useRef(initial);

  useEffect(() => {
    if (lastRead.current === initial) return;
    lastRead.current = initial;
    if (working.current) return;
    savedRef.current = initial; orderRef.current = initial.model_order;
    setSaved(initial); setOrder(initial.model_order);
    setPrevious(readUndo(tool, initial.model_order));
  }, [initial, tool]);

  async function flush() {
    if (working.current) return;
    working.current = true; setBusy(true);
    while (queue.current.length) {
      const next = queue.current.shift()!;
      const before = savedRef.current;
      try {
        const update = changeOrder(before, next.order);
        if (next.manualModel) update.manual_model = next.manualModel;
        const result = await judgeTools.save(tool, update);
        savedRef.current = result; setSaved(result);
        const undo = next.undo ? null : before.model_order;
        rememberUndo(tool, undo, result.model_order); setPrevious(undo);
        if (!queue.current.length) setNotice({ message: next.undo ? t.settings.modelOrderUndone : t.settings.modelOrderSaved, undoable: !next.undo });
        if (next.manualModel) savedCallback.current?.();
      } catch (failure) {
        queue.current = []; orderRef.current = before.model_order; setOrder(before.model_order);
        const conflict = failure instanceof RequestError && failure.code === 'conflict';
        setNotice({ message: conflict ? t.settings.modelOrderChangedElsewhere : errorMessage(failure), tone: 'error', undoable: false, conflict });
        break;
      }
    }
    working.current = false; setBusy(false);
  }
  function edit(change: (value: string[]) => string[], undo = false, manualModel?: string) {
    if (readOnly) return;
    const next = change(orderRef.current);
    if (sameOrder(next, orderRef.current)) return;
    orderRef.current = next; setOrder(next); setNotice(null);
    queue.current.push({ order: next, undo, manualModel });
    void flush();
  }
  function undo() {
    if (!busy && previous) edit(() => previous, true);
  }
  return { saved, order, edit, undo, busy, notice, setNotice, canUndo: previous !== null && !busy && !readOnly };
}

