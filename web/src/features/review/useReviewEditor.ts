import { useEffect, useRef, useState } from 'react';
import type { AssetMeta, EffectiveStatus, ReviewField } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage } from '../../api/hooks';
import { protectionText } from '../../shared/protection';
import { actions, changes, fieldsOf, isStamp, reconcile, reviewPatch, withPendingTags } from './catalog';
import type { Field, Fields, SaveAction, Snapshot, StampAction } from './catalog';

interface WorkingCopy {
  revision: string;
  status: EffectiveStatus;
  base: Fields;
  draft: Fields;
  tagInput: string;
  // While the observable refreshes after a write/reload, it may still show the old revision.
  awaitingRevision?: string | null;
}
interface Comparison { fields: Fields; conflicts: Field[]; revision: string; status: EffectiveStatus }
interface Conflict { kind: 'conflict'; action: SaveAction | null; refreshing?: boolean; error?: string; latest?: Comparison }
export type Notice =
  | { kind: 'saving'; action: SaveAction }
  | { kind: 'failed'; action: SaveAction; error: string }
  | { kind: 'readonly' }
  | { kind: 'protected'; reason: string }
  | Conflict
  | { kind: 'reviewed' | 'saved'; action: SaveAction | null };

export interface ReviewEditor {
  copy: WorkingCopy | null;
  dirty: boolean;
  metadataDirty: boolean;
  stamp: { action: StampAction; revision: string } | null;
  notice: Notice | null;
  conflict: Conflict | null;
  pending: boolean;
  readOnly: boolean;
  locked: boolean;
  basketReason: string | null;
  edit: (fields: Fields, tagInput: string) => void;
  save: (action: SaveAction, category?: Fields['category']) => Promise<void>;
  refreshConflict: () => Promise<void>;
  resolve: (field: Field, useLatest: boolean) => void;
  confirm: () => void;
}

export function useReviewEditor(path: string, observed: Snapshot | null, writable: boolean, reviewFields: ReviewField[],
  onSaved: (path: string, meta: AssetMeta, revision: string, stamped: boolean) => void): ReviewEditor {
  const [local, setLocal] = useState<WorkingCopy | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [stamp, setStamp] = useState<{ action: StampAction; revision: string } | null>(null);
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    // Once the shell observes the denial it owns the gate again. A later grant
    // must unlock this same draft rather than forcing the user to reopen it.
    if (!writable && notice?.kind === 'readonly') setNotice(null);
  }, [writable, notice?.kind]);

  const initial = !local && observed ? fieldsOf(observed.asset.meta) : null;
  const copy: WorkingCopy | null = local ?? (observed && initial && {
    revision: observed.revision, status: observed.asset.status, base: initial, draft: initial, tagInput: '',
  });
  const draft = copy && withPendingTags(copy.draft, copy.tagInput);
  const pendingFields = copy && draft ? Object.keys(changes(copy.base, draft)) : [];
  const dirty = pendingFields.length > 0;
  const metadataDirty = pendingFields.some(field => field !== 'category');
  const advanced = !!(observed && local && observed.revision !== local.revision &&
    observed.revision !== local.awaitingRevision);
  const conflict = notice?.kind === 'conflict' ? notice : advanced ? { kind: 'conflict' as const, action: null } : null;
  const pending = notice?.kind === 'saving' || !!(notice?.kind === 'conflict' && notice.refreshing);
  const readOnly = !writable || notice?.kind === 'readonly';
  const locked = readOnly || pending || !!conflict || observed === null;
  const draftProtection = reviewFields.filter(field => {
    const value = copy?.draft.fields[field.id];
    return field.protects && (value === true || (typeof value === 'string' && value.trim() !== ''));
  });
  const basketReason = !observed ? '正在核對檔案保護狀態。' : observed.asset.protect.length ? `受保護：${protectionText(observed.asset.protect, reviewFields)}。`
    : copy?.status === 'approved' && !observed.asset.content_changed ? '受保護：審閱已通過。'
    : draftProtection.length ? `編輯中的資料啟用了保護：${draftProtection.map(field => field.protect_label || field.label).join('；')}。` : null;

  // Keep a baseline while a draft/operation needs it, never a shadow AssetDetail cache.
  // Release the post-write baseline once the observable delivers a fresh result.
  useEffect(() => {
    if (local && local.awaitingRevision !== undefined && observed &&
      (observed.revision === local.revision || observed.revision !== local.awaitingRevision) && notice?.kind !== 'conflict') {
      setLocal(current => current !== local ? current : !dirty && !current.tagInput ? null : { ...current, awaitingRevision: undefined });
    }
  }, [local, observed, dirty, notice?.kind]);

  function edit(fields: Fields, tagInput: string) {
    if (!copy || locked || busy.current) return;
    const clean = !tagInput && !Object.keys(changes(copy.base, fields)).length;
    setLocal(clean && observed?.revision === copy.revision && notice?.kind !== 'failed' ? null : { ...copy, draft: fields, tagInput });
    if (notice?.kind !== 'failed') setNotice(null);
  }

  async function save(action: SaveAction, category?: Fields['category']) {
    if (!copy || !draft || locked || busy.current) return;
    if (action === 'basket' && copy.base.cleanup === 'to_clean') return;
    const working = action === 'category' && category !== undefined ? { ...copy, draft: { ...copy.draft, category } } : copy;
    const patch = reviewPatch(action, copy.base, action === 'category' ? working.draft : draft);
    if (patch.cleanup === 'to_clean' && basketReason) { setNotice({ kind: 'protected', reason: basketReason }); return; }
    if (!Object.keys(patch).length) {
      if (working !== copy && copy.draft.category !== working.draft.category) {
        setLocal(working);
        setNotice(null);
      }
      return;
    }
    busy.current = true;
    setLocal(working);
    setNotice({ kind: 'saving', action });
    let result;
    try {
      result = await api.patchAsset(path, patch, copy.revision);
    } catch (error) {
      if (alive.current) {
        if (error instanceof RequestError && (error.status === 409 || error.code === 'conflict')) setNotice({ kind: 'conflict', action });
        else if (error instanceof RequestError && error.code === 'read_only') setNotice({ kind: 'readonly' });
        else if (error instanceof RequestError && error.code === 'protected') setNotice({ kind: 'protected', reason: error.message });
        else setNotice({ kind: 'failed', action, error: errorMessage(error) });
      }
      return;
    } finally { busy.current = false; }
    const { item, revision } = result;
    if (alive.current) {
      const base = fieldsOf(item);
      const next = action === 'fields' ? { ...base, category: copy.draft.category } : { ...base, ...changes(working.base, working.draft) };
      if (action === 'category') next.category = base.category;
      if (action === 'basket') next.cleanup = base.cleanup;
      setLocal({ revision, status: isStamp(action) ? item.status : copy.status, base, draft: next, tagInput: action === 'fields' ? '' : copy.tagInput,
        awaitingRevision: observed?.revision ?? null });
      setNotice({ kind: 'saved', action });
      setStamp(isStamp(action) ? { action, revision } : null);
    }
    onSaved(path, item, revision, isStamp(action));
  }

  async function refreshConflict() {
    if (!copy || !draft || !conflict || busy.current) return;
    const action = conflict.action;
    busy.current = true;
    setNotice({ kind: 'conflict', action, refreshing: true });
    try {
      // Read revision first: an intervening edit may make If-Match stale, never too new.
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
    if (!copy || notice?.kind !== 'conflict' || !notice.latest || readOnly) return;
    const latest = notice.latest;
    if (useLatest) setLocal({ ...copy, draft: { ...copy.draft, [field]: latest.fields[field] } });
    setNotice({ ...notice, latest: { ...latest, conflicts: latest.conflicts.filter(key => key !== field) } });
  }

  function confirm() {
    if (notice?.kind !== 'conflict' || !notice.latest || notice.latest.conflicts.length || readOnly) return;
    setNotice({ kind: 'reviewed', action: notice.action });
  }

  return { copy, dirty, metadataDirty, stamp, notice, conflict, pending, readOnly, locked, basketReason, edit, save, refreshConflict, resolve, confirm };
}
export const actionName = (action: SaveAction) => action === 'fields' ? '儲存資料' : action === 'basket' ? '加入清理籃'
  : action === 'category' ? '儲存類別' : actions[action];
