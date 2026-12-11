import { t } from '../../i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AssetMeta, EffectiveStatus } from '@contract';
import { api, RequestError } from '../../api';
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
  | { kind: 'readonly'; error: string }
  | Conflict
  | { kind: 'reviewed' | 'saved'; action: SaveAction | null };

export interface ReviewEditor {
  copy: WorkingCopy | null;
  dirty: boolean;
  stamp: { action: StampAction; revision: string } | null;
  notice: Notice | null;
  conflict: Conflict | null;
  pending: boolean;
  locked: boolean;
  edit: (fields: Fields, tagInput: string) => void;
  discard: () => void;
  save: (action: SaveAction) => Promise<boolean>;
  refreshConflict: () => Promise<void>;
  resolve: (field: Field, useLatest: boolean) => void;
  confirm: () => void;
}

export function useReviewEditor(path: string, observed: Snapshot | null,
  onSaved: (path: string, meta: AssetMeta, revision: string, stamped: boolean) => void): ReviewEditor {
  const [local, setLocal] = useState<WorkingCopy | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [stamp, setStamp] = useState<{ action: StampAction; revision: string } | null>(null);
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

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
  const pending = notice?.kind === 'saving' || !!(notice?.kind === 'conflict' && notice.refreshing);
  const locked = pending || !!conflict || observed === null;
  const current = useRef({ copy, observed, conflict });
  useLayoutEffect(() => { current.current = { copy, observed, conflict }; });

  useEffect(() => {
    if (local && local.awaitingRevision !== undefined && observed &&
      (observed.revision === local.revision || observed.revision !== local.awaitingRevision) && notice?.kind !== 'conflict') {
      setLocal(current => current !== local ? current : !dirty && !current.tagInput ? null : { ...current, awaitingRevision: undefined });
    }
  }, [local, observed, dirty, notice?.kind]);

  function edit(fields: Fields, tagInput: string) {
    if (!copy || locked || busy.current) return;
    const clean = !tagInput && !Object.keys(changes(copy.base, fields)).length;
    const failed = notice?.kind === 'failed' || notice?.kind === 'readonly';
    setLocal(clean && observed?.revision === copy.revision && !failed ? null : { ...copy, draft: fields, tagInput });
    if (!failed) setNotice(null);
  }

  function discard() {
    current.current = { copy: observedCopy, observed, conflict: null };
    setLocal(null);
    setNotice(null);
  }

  async function save(action: SaveAction) {
    const { copy, observed, conflict } = current.current;
    if (!copy || !observed || conflict || busy.current) return false;
    const patch = reviewPatch(action, copy.base, withPendingTags(copy.draft, copy.tagInput));
    if (!Object.keys(patch).length) return false;
    busy.current = true;
    setLocal(copy);
    setNotice({ kind: 'saving', action });
    let result;
    try {
      result = await api.patchAsset(path, patch, copy.revision);
    } catch (error) {
      if (alive.current) {
        if (error instanceof RequestError && (error.status === 409 || error.code === 'conflict')) setNotice({ kind: 'conflict', action, reason: errorMessage(error) });
        else if (error instanceof RequestError && error.code === 'read_only') setNotice({ kind: 'readonly', error: errorMessage(error) });
        else setNotice({ kind: 'failed', action, error: errorMessage(error) });
      }
      return false;
    } finally { busy.current = false; }
    const { item, revision } = result;
    if (alive.current) {
      const base = fieldsOf(item);
      const next = action === 'fields' ? base : { ...base, ...changes(copy.base, copy.draft) };
      const saved = { revision, status: isStamp(action) ? item.status : copy.status, base, draft: next,
        tagInput: action === 'fields' ? '' : copy.tagInput, awaitingRevision: observed.revision };
      current.current = { copy: saved, observed, conflict: null };
      setLocal(saved);
      setNotice({ kind: 'saved', action });
      setStamp(isStamp(action) ? { action, revision } : null);
    }
    onSaved(path, item, revision, isStamp(action));
    return true;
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
    setNotice({ kind: 'reviewed', action: notice.action });
  }

  return { copy, dirty, stamp, notice, conflict, pending, locked, edit, discard, save, refreshConflict, resolve, confirm };
}
export const actionName = (action: SaveAction) => action === 'fields' ? t.review.saveDetails : actions[action];
