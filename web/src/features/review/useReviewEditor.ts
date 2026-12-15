import { t } from '../../i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AssetMeta, EffectiveStatus } from '@contract';
import { api, currentMeta, RequestError } from '../../api';
import { errorMessage } from '../../api/hooks';
import { actions, changes, fieldsOf, isStamp, reconcile, reviewPatch, withPendingTags } from './catalog';
import type { Field, Fields, SaveAction, Snapshot, StampAction } from './catalog';

interface WorkingCopy {
  revision: string;
  status: EffectiveStatus;
  base: Fields;
  draft: Fields;
  tagInput: string;
  awaitingRevision?: string | null;
}
interface Comparison { fields: Fields; conflicts: Field[]; revision: string; status: EffectiveStatus }
interface Conflict { kind: 'conflict'; action: SaveAction | null; reason?: string; refreshing?: boolean; error?: string; latest?: Comparison }
export type Notice =
  | { kind: 'saving'; action: SaveAction }
  | { kind: 'failed'; action: SaveAction; error: string }
  | { kind: 'readonly'; action: SaveAction; error: string }
  | Conflict
  | { kind: 'reviewed' | 'saved'; action: SaveAction | null };

interface EditorState { copy: WorkingCopy | null; observed: Snapshot | null; conflict: Conflict | null }
interface Handoff { state: { current: EditorState }; notice: { current: Notice | null }; settled: Promise<boolean> }
const handoffs = new Map<string, Handoff>();

export interface ReviewEditor {
  copy: WorkingCopy | null;
  dirty: boolean;
  stamp: { action: StampAction; revision: string } | null;
  notice: Notice | null;
  conflict: Conflict | null;
  pending: boolean;
  locked: boolean;
  edit: (fields: Fields, tagInput: string, immediate?: boolean) => void;
  discard: () => void;
  flush: () => void;
  save: (action: SaveAction) => Promise<boolean>;
  refreshConflict: () => Promise<void>;
  resolve: (field: Field, useLatest: boolean) => void;
  confirm: () => void;
}

export function useReviewEditor(path: string, observed: Snapshot | null,
  onSaved: (path: string, meta: AssetMeta, revision: string, stamped: boolean) => void): ReviewEditor {
  const handoffKey = useRef(`${currentMeta()?.repo_root ?? ''}\0${path}`).current;
  const prior = useRef(handoffs.get(handoffKey) ?? null);
  const inheritedInput = useRef(prior.current?.state.current.copy?.tagInput);
  const inheritedNotice = prior.current?.notice.current;
  const [local, setLocal] = useState<WorkingCopy | null>(() => prior.current?.state.current.copy ?? null);
  const [notice, setNotice] = useState<Notice | null>(() =>
    inheritedNotice?.kind === 'failed' || inheritedNotice?.kind === 'readonly' || inheritedNotice?.kind === 'conflict' ? inheritedNotice : null);
  const [stamp, setStamp] = useState<{ action: StampAction; revision: string } | null>(null);
  const busy = useRef(false);
  const alive = useRef(true);
  const failed = useRef(notice?.kind === 'failed' || notice?.kind === 'readonly' || notice?.kind === 'conflict');
  const adopting = useRef<Promise<boolean> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const writing = useRef<Promise<boolean> | null>(null);
  const latestNotice = useRef(notice);

  const initial = observed ? fieldsOf(observed.asset.meta) : null;
  const observedCopy: WorkingCopy | null = observed && initial && {
    revision: observed.revision, status: observed.asset.status, base: initial, draft: initial, tagInput: '',
  };
  const copy = local ?? observedCopy;
  const draft = copy && withPendingTags(copy.draft, copy.tagInput);
  const dirty = !!(copy && draft && Object.keys(changes(copy.base, draft)).length);
  const advanced = !!(dirty && observed && local && observed.revision !== local.revision &&
    observed.revision !== local.awaitingRevision);
  const conflict = notice?.kind === 'conflict' ? notice : advanced ? { kind: 'conflict' as const, action: null } : null;
  const pending = (notice?.kind === 'saving' && notice.action !== 'fields') || !!(notice?.kind === 'conflict' && notice.refreshing);
  const locked = pending || !!conflict || observed === null;
  const current = useRef<EditorState>({ copy, observed, conflict });
  useLayoutEffect(() => { current.current = { copy, observed, conflict }; latestNotice.current = notice; });

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimer();
      const settled = failed.current ? Promise.resolve(false) : persist('fields', true);
      const handoff = { state: current, notice: latestNotice, settled };
      handoffs.set(handoffKey, handoff);
      void settled.then(ok => { if (ok && handoffs.get(handoffKey) === handoff) handoffs.delete(handoffKey); });
    };
  }, [path, handoffKey]);

  useEffect(() => {
    if (prior.current && observed) void adopt();
  }, [observed]);

  useEffect(() => {
    if (local && local.awaitingRevision !== undefined && observed &&
      (observed.revision === local.revision || observed.revision !== local.awaitingRevision) && notice?.kind !== 'conflict') {
      setLocal(current => current !== local ? current : !dirty && !current.tagInput ? null : { ...current, awaitingRevision: undefined });
    }
  }, [local, observed, dirty, notice?.kind]);

  function updateNotice(next: Notice | null) {
    latestNotice.current = next;
    if (alive.current) setNotice(next);
  }

  function clearTimer() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }

  async function adopt() {
    if (!prior.current) return true;
    if (adopting.current) return adopting.current;
    const handoff = prior.current;
    const task = (async () => {
      const ok = await handoff.settled;
      const { copy, observed } = current.current;
      if (!copy || !observed) return false;
      prior.current = null;
      if (!ok) {
        failed.current = true;
        const notice = handoff.notice.current;
        if (notice?.kind === 'conflict') current.current = { copy, observed, conflict: notice };
        if (notice) updateNotice(notice);
        return false;
      }
      const previous = handoff.state.current.copy;
      if (!previous) return true;
      let draft = reconcile(copy.base, withPendingTags(copy.draft, copy.tagInput), previous.base).draft;
      let tagInput = copy.tagInput;
      if (tagInput === inheritedInput.current) tagInput = '';
      else {
        const pending = withPendingTags(copy.draft, tagInput).tags.filter(tag => !copy.draft.tags.includes(tag));
        draft = { ...draft, tags: draft.tags.filter(tag => !pending.includes(tag)) };
      }
      const next = { ...copy, revision: previous.revision, status: previous.status, base: previous.base, draft, tagInput,
        awaitingRevision: observed.revision };
      current.current = { copy: next, observed, conflict: null };
      if (alive.current) setLocal(next);
      return true;
    })();
    adopting.current = task;
    const ok = await task;
    if (adopting.current === task) adopting.current = null;
    return ok;
  }

  function schedule(immediate = false) {
    clearTimer();
    if (failed.current || current.current.conflict) return;
    if (immediate) void persist('fields', false);
    else timer.current = window.setTimeout(() => {
      timer.current = undefined;
      if (!failed.current) void persist('fields', false);
    }, 700);
  }

  function edit(fields: Fields, tagInput: string, immediate = false) {
    const { copy, observed, conflict } = current.current;
    if (!copy || !observed || conflict || (busy.current && latestNotice.current?.kind === 'saving')) return;
    const next = { ...copy, draft: fields, tagInput };
    const clean = !tagInput && !Object.keys(changes(copy.base, fields)).length;
    current.current = { copy: next, observed, conflict: null };
    setLocal(clean && observed.revision === copy.revision && !failed.current && !writing.current ? null : next);
    if (!failed.current && latestNotice.current?.kind !== 'reviewed') updateNotice(null);
    if (writing.current || Object.keys(changes(next.base, withPendingTags(next.draft, next.tagInput))).length) schedule(immediate);
    else clearTimer();
  }

  function discard() {
    clearTimer();
    failed.current = false;
    current.current = { copy: observedCopy, observed, conflict: null };
    setLocal(null);
    updateNotice(null);
  }

  async function write(action: SaveAction, copy: WorkingCopy, observed: Snapshot) {
    const sent = withPendingTags(copy.draft, copy.tagInput);
    const patch = reviewPatch(action, copy.base, sent);
    busy.current = true;
    if (alive.current) setLocal(copy);
    if (action !== 'fields') updateNotice({ kind: 'saving', action });
    else if (latestNotice.current?.kind === 'failed' || latestNotice.current?.kind === 'readonly') updateNotice(null);
    let result;
    try {
      result = await api.patchAsset(path, patch, copy.revision);
    } catch (error) {
      failed.current = true;
      clearTimer();
      if (error instanceof RequestError && (error.status === 409 || error.code === 'conflict')) {
        const next: Conflict = { kind: 'conflict', action, reason: errorMessage(error) };
        current.current = { ...current.current, conflict: next };
        updateNotice(next);
      } else if (error instanceof RequestError && error.code === 'read_only') updateNotice({ kind: 'readonly', action, error: errorMessage(error) });
      else updateNotice({ kind: 'failed', action, error: errorMessage(error) });
      return false;
    } finally { busy.current = false; }
    failed.current = false;
    const { item, revision } = result;
    const latest = current.current.copy ?? copy;
    const latestObserved = current.current.observed ?? observed;
    const base = fieldsOf(item);
    let next: Fields;
    let tagInput = latest.tagInput;
    if (action === 'fields') {
      next = reconcile(sent, withPendingTags(latest.draft, latest.tagInput), base).draft;
      if (latest.tagInput === copy.tagInput) tagInput = '';
      else {
        const pending = withPendingTags(latest.draft, latest.tagInput).tags.filter(tag => !latest.draft.tags.includes(tag));
        next = { ...next, tags: next.tags.filter(tag => !pending.includes(tag)) };
      }
    } else next = reconcile(copy.base, latest.draft, base).draft;
    const saved = { revision, status: isStamp(action) ? item.status : latest.status, base, draft: next,
      tagInput, awaitingRevision: latestObserved.revision };
    current.current = { copy: saved, observed: latestObserved, conflict: null };
    if (alive.current) {
      setLocal(saved);
      if (action !== 'fields') {
        updateNotice({ kind: 'saved', action });
        setStamp(isStamp(action) ? { action, revision } : null);
      }
    }
    onSaved(path, item, revision, isStamp(action));
    return true;
  }

  async function persist(action: SaveAction, drain: boolean): Promise<boolean> {
    clearTimer();
    if (prior.current && !(await adopt())) return false;
    for (;;) {
      if (writing.current) {
        if (!(await writing.current)) return false;
        if (!drain && timer.current !== undefined) return true;
        continue;
      }
      const { copy, observed, conflict } = current.current;
      if (!copy || !observed || conflict || busy.current) return false;
      if (!Object.keys(reviewPatch(action, copy.base, withPendingTags(copy.draft, copy.tagInput))).length) return action === 'fields';
      const task = write(action, copy, observed);
      writing.current = task;
      const ok = await task;
      if (writing.current === task) writing.current = null;
      if (!ok || !drain || action !== 'fields') return ok;
    }
  }

  function save(action: SaveAction) {
    return persist(action, true);
  }

  function flush() {
    void persist('fields', false);
  }

  async function refreshConflict() {
    if (!copy || !draft || !conflict || busy.current) return;
    const action = conflict.action;
    busy.current = true;
    setNotice({ kind: 'conflict', action, refreshing: true });
    try {
      const { revision } = await api.planned();
      const asset = await api.asset(path);
      if (!alive.current) return;
      const base = fieldsOf(asset.meta);
      const compared = reconcile(copy.base, draft, base);
      setLocal({ base, draft: compared.draft, tagInput: '', revision, status: asset.status, awaitingRevision: observed?.revision ?? null });
      setStamp(null);
      setNotice({ kind: 'conflict', action, latest: { fields: base, conflicts: compared.conflicts, revision, status: asset.status } });
    } catch (error) {
      if (alive.current) setNotice({ kind: 'conflict', action, error: errorMessage(error) });
    } finally { busy.current = false; }
  }

  function resolve(field: Field, useLatest: boolean) {
    if (!copy || notice?.kind !== 'conflict' || !notice.latest) return;
    const latest = notice.latest;
    if (useLatest) setLocal({ ...copy, draft: { ...copy.draft, [field]: latest.fields[field] } });
    setNotice({ ...notice, latest: { ...latest, conflicts: latest.conflicts.filter(key => key !== field) } });
  }

  function confirm() {
    if (notice?.kind !== 'conflict' || !notice.latest || notice.latest.conflicts.length) return;
    failed.current = false;
    current.current = { ...current.current, conflict: null };
    updateNotice({ kind: 'reviewed', action: notice.action });
    if (dirty) schedule();
  }

  return { copy, dirty, stamp, notice, conflict, pending, locked, edit, discard, flush, save, refreshConflict, resolve, confirm };
}
export const actionName = (action: SaveAction) => action === 'fields' ? t.review.saveDetails : actions[action];
