import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { Undo2 } from 'lucide-react';
import type { BrokenRef, CleanupSkip, DeduplicateInput, DiscardInput, DriftReport, HygieneRepairInput, Meta } from '@contract';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Button } from '../../design/ui';
import { t } from '../../i18n';
import { UndoBar } from '../../shared/UndoBar';
import type { ManageNotice } from '../../shared/manageNotice';
import { discardObjects } from '../../shared/objectDiscard';
import { linkCauses } from './model';
import type { LinkCause } from './model';
import { radarHref } from './route';
import type { RadarRoute } from './route';

interface Actions {
  writable: boolean;
  enabled: boolean;
  busy: boolean;
  cause(ref: BrokenRef): LinkCause | undefined;
  repair(input: HygieneRepairInput): Promise<boolean>;
  repairAll(items: HygieneRepairInput[]): Promise<boolean>;
  deduplicate(input: DeduplicateInput): Promise<boolean>;
  discard(input: DiscardInput): Promise<boolean>;
  undoButton: ReactNode;
}

const Context = createContext<Actions | null>(null);
export function useRadarRepairs() {
  const actions = useContext(Context);
  const unavailable = () => Promise.reject(new Error(t.hygiene.text.catalogUnavailable));
  return actions ?? { writable: false, enabled: false, busy: false, cause: () => undefined, undoButton: null,
    repair: unavailable, repairAll: unavailable, deduplicate: unavailable, discard: unavailable };
}

type Receipt = { id: string; kind: 'trash' | 'tx' | 'discard'; label: string };
interface State { busy: boolean; history: Receipt[]; notice: ManageNotice | null }

function repairSession(id: string) {
  let state: State = { busy: false, history: [], notice: null };
  const subscribers = new Set<() => void>();
  return {
    id, snapshot: () => state,
    subscribe(fn: () => void) { subscribers.add(fn); return () => { subscribers.delete(fn); }; },
    set(update: Partial<State>) {
      state = { ...state, ...update };
      for (const notify of subscribers) notify();
    },
  };
}

let session: ReturnType<typeof repairSession> | undefined;
const receipt = t.cleanup.receipt;
type Skip = { path: string; reason: string };
const cleanupSkips = (items: CleanupSkip[]): Skip[] => items.map(item => ({ path: item.path, reason: t.cleanup.skipReasons[item.reason] }));
function skipped(items: Skip[]) {
  if (!items.length) return '';
  const first = items[0];
  return ` · ${receipt.skipped(items.length)} · ${first.path} · ${first.reason}`;
}

export function RadarRepairs({ meta, route, ready, drift, retry, children }: {
  meta: Meta; route: RadarRoute; ready: boolean; drift: DriftReport | null; retry: () => void; children: ReactNode;
}) {
  const store = useMemo(() => {
    if (!session || session.id !== meta.project_session) session = repairSession(meta.project_session);
    return session;
  }, [meta.project_session]);
  const { busy, notice, history } = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const cause = useMemo(() => linkCauses(drift), [drift]);
  const writable = !meta.read_only && meta.catalog_writable;
  const enabled = writable && ready && !meta.extracts.running;
  const last = history.at(-1);
  const canUndo = writable && !!last;

  async function perform(run: () => Promise<{ change?: Receipt; message: string; skips?: Skip[]; notice?: ManageNotice }>, needsEvidence = true) {
    if (!(needsEvidence ? enabled : writable) || store.snapshot().busy) return false;
    const origin = window.location.hash;
    store.set({ busy: true, notice: null });
    try {
      const { change, message, skips = [], notice: resultNotice } = await run();
      store.set({ history: change ? [...history, change] : history,
        notice: resultNotice ?? { message: message + skipped(skips), undoable: !!change, tone: skips.length || !change ? 'error' : undefined } });
      if (change && origin === window.location.hash && route.selected) window.location.replace(radarHref(route, { selected: null }));
      return !!change;
    } catch (error) {
      store.set({ notice: { message: errorMessage(error), tone: 'error', undoable: false } });
      retry();
      return false;
    } finally { store.set({ busy: false }); }
  }

  const repair = (input: HygieneRepairInput) => perform(async () => {
    const { batch_id } = await api.repairHygiene(input);
    const message = { broken: t.hygiene.text.updatedLink, unlink: t.hygiene.text.removedLink, format: t.hygiene.text.updatedFormat }[input.kind];
    return { change: { id: batch_id, kind: 'tx', label: input.path }, message };
  });
  const repairAll = (items: HygieneRepairInput[]) => perform(async () => {
    const { batch_id, repaired, skipped: skips } = await api.repairHygieneBatch({ items });
    const counts = { broken: t.hygiene.dynamic.updatedLinks, unlink: t.hygiene.dynamic.removedLinks, format: t.hygiene.dynamic.updatedFormats };
    const message = counts[items[0]?.kind ?? 'format'](repaired);
    return { change: { id: batch_id, kind: 'tx', label: message }, message, skips };
  });
  const deduplicate = (input: DeduplicateInput) => perform(async () => {
    const { batch, skipped: skips } = await api.deduplicate(input);
    return { change: batch ? { id: batch.id, kind: 'trash', label: receipt.moved(batch.items.length) } : undefined,
      message: batch ? receipt.moved(batch.items.length) : receipt.noneMoved, skips: cleanupSkips(skips) };
  });

  const discard = (input: DiscardInput) => perform(async () => {
    const notice = await discardObjects(api, input);
    return { change: notice.undoable ? { id: '', kind: 'discard', label: notice.message } : undefined, message: notice.message, notice };
  }, false);

  async function undo() {
    if (!last || !canUndo || store.snapshot().busy || store.snapshot().history.at(-1) !== last) return;
    store.set({ busy: true });
    try {
      let message = t.hygiene.text.undone;
      if (last.kind === 'trash') {
        const result = await api.restoreTrash({ batch_id: last.id });
        message = result.restored.length ? receipt.restored(result.restored.length) : receipt.noneRestored;
        if (result.skipped.length) {
          store.set({ notice: { message: message + skipped(cleanupSkips(result.skipped)), tone: 'error', undoable: true } });
          return;
        }
      } else if (last.kind === 'discard') await api.undo();
      else await api.undoChange(last.id);
      store.set({ history: history.slice(0, -1), notice: { message, undoable: false } });
    } catch (error) {
      store.set({ notice: { message: errorMessage(error), tone: 'error', undoable: true } });
    } finally { store.set({ busy: false }); }
  }

  const undoButton = canUndo && !notice?.undoable && <Button className="quiet" data-repair-undo disabled={busy} onClick={() => void undo()}
    title={`${t.hygiene.text.undoRepair} · ${last.label}`}><Undo2 size={16} aria-hidden="true" />{t.hygiene.text.undoRepair}</Button>;
  return <Context.Provider value={{ writable, enabled, busy, repair, repairAll, deduplicate, discard, undoButton, cause }}>
    {children}
    <UndoBar notice={notice} canUndo={canUndo && !!notice?.undoable} canJudge={false} undoing={busy}
      onUndo={() => void undo()} onDismiss={() => store.set({ notice: null })} />
  </Context.Provider>;
}

export function RepairUndo() { return useRadarRepairs().undoButton; }
