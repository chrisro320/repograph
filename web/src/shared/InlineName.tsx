import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { api, UserFacingError } from '../api';
import { errorMessage } from '../api/hooks';
import { t } from '../i18n';
import { href, parseHash } from '../routes';
import type { ManageNotice } from './manageNotice';
import { useBlankCommit } from './blankCommit';
import './inlineName.css';

export type InlineNameTarget = { kind: 'asset'; path: string } | { kind: 'set'; id: string };
export interface InlineNameOptions {
  revision: string | null;
  writable: boolean;
  onNotice: (notice: ManageNotice) => void;
  beforeWrite?: () => Promise<boolean>;
  onBusy?: (busy: boolean) => void;
}

interface RenameEvent { from: string; to: string; revision?: string }
type Entry = { element: HTMLElement; start: () => void };
const names = new Map<string, Set<Entry>>();
const targetKey = (target: InlineNameTarget) => target.kind === 'asset' ? `asset:${target.path}` : `set:${target.id}`;

export function requestInlineRename(target: InlineNameTarget, anchor: HTMLElement) {
  const dialog = anchor.closest('dialog');
  const entries = [...names.get(targetKey(target)) ?? []].filter(({ element }) => element.isConnected &&
    !element.closest('[hidden], [inert]') && element.closest('dialog') === dialog);
  const scope = anchor.closest('.set-drawer, .review-workbench, .plate-cell, .asset-review');
  const scoped = entries.filter(candidate => scope?.contains(candidate.element));
  const entry = scoped.find(candidate => candidate.element.closest('.hover-preview[data-expanded]')) ?? scoped[0] ?? entries[0];
  if (!entry) return false;
  entry.start();
  return true;
}

export function filenameParts(name: string) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? { stem: name.slice(0, dot), extension: name.slice(dot) } : { stem: name, extension: '' };
}

export function filenameStem(value: string, name: string) {
  const { extension } = filenameParts(name);
  const trimmed = value.trim();
  return extension && trimmed.toLocaleLowerCase().endsWith(extension.toLocaleLowerCase())
    ? trimmed.slice(0, -extension.length).trim() : trimmed;
}

export function followRenamedAsset(from: string, to: string, revision?: string) {
  if (from === to) return;
  window.dispatchEvent(new window.CustomEvent<RenameEvent>('repograph:asset-renamed', { detail: { from, to, revision } }));
  const { view, params } = parseHash(window.location.hash);
  let changed = false;
  for (const key of ['path', 'quick', 'preview']) {
    if (params.get(key) === from) { params.set(key, to); changed = true; }
  }
  if (changed) {
    window.history.replaceState(window.history.state, '', href(view, params));
    window.dispatchEvent(new window.Event('hashchange'));
  }
}

export async function renameObject(target: InlineNameTarget, name: string, next: string, revision: string,
  onNotice: (notice: ManageNotice) => void) {
  const title = target.kind === 'set' ? t.shared.objectActions.setTitle(name) : t.shared.objectActions.quotedName(name);
  if (target.kind === 'set') {
    const result = await api.patchSet(target.id, { title: next }, revision);
    onNotice({ message: t.shared.objectActions.renamedTitle(title, next), undoable: result.revision !== revision });
    return { name: next, revision: result.revision };
  }
  const result = await api.renameAsset({ path: target.path, name: next }, revision);
  const actual = result.item.path.split('/').at(-1) ?? next;
  followRenamedAsset(target.path, result.item.path, result.revision);
  const message = t.shared.objectActions.renamedTitle(title, actual);
  onNotice({ message: result.item.broken_refs ? `${message} · ${t.shared.documentRows.brokenLinkCount(result.item.broken_refs)}` : message,
    undoable: result.revision !== revision, affectsItem: false, rename: { from: target.path, to: result.item.path } });
  return { name: actual, revision: result.revision };
}

export function InlineName({ target, name, revision, writable, onNotice, beforeWrite, onBusy, onEditing, className = '', title }: InlineNameOptions & {
  target: InlineNameTarget; name: string; className?: string; title?: string; onEditing?: (editing: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [optimistic, setOptimistic] = useState<{ original: string; value: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const busy = useRef(false);
  const cancelled = useRef(false);
  const errorId = useId();
  const shown = optimistic && optimistic.original === name ? optimistic.value : name;
  const key = targetKey(target);
  const enabled = writable && !!revision;
  useLayoutEffect(() => {
    if (optimistic && optimistic.original !== name) setOptimistic(null);
  }, [name, optimistic]);
  useLayoutEffect(() => {
    const undo = () => setOptimistic(null);
    window.addEventListener('repograph:undo', undo);
    return () => window.removeEventListener('repograph:undo', undo);
  }, []);
  function start() {
    if (!enabled || busy.current || optimistic?.original === name) return;
    window.clearTimeout(timer.current);
    timer.current = undefined;
    cancelled.current = false;
    setDraft(shown);
    setError('');
    setEditing(true);
  }
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !enabled) return;
    const entry = { element, start };
    const bucket = names.get(key) ?? new Set<Entry>();
    bucket.add(entry);
    names.set(key, bucket);
    return () => { bucket.delete(entry); if (!bucket.size) names.delete(key); };
  });
  const reported = useRef(false);
  useLayoutEffect(() => {
    if (reported.current === editing) return;
    reported.current = editing;
    onEditing?.(editing);
  }, [editing, onEditing]);
  useLayoutEffect(() => {
    if (!editing || !input.current) return;
    input.current.focus({ preventScroll: true });
    input.current.setSelectionRange(0, target.kind === 'asset' ? filenameParts(draft).stem.length : draft.length);
  }, [editing]);
  useLayoutEffect(() => () => { window.clearTimeout(timer.current); }, []);
  useBlankCommit(root, editing && !saving, () => input.current?.blur());
  async function commit() {
    if (busy.current || cancelled.current) return;
    const next = target.kind === 'asset' ? filenameStem(draft, name) : draft.trim();
    const previous = target.kind === 'asset' ? filenameParts(name).stem : name.trim();
    if (!next || next === previous) { setEditing(false); setError(''); return; }
    busy.current = true;
    setSaving(true);
    setError('');
    onBusy?.(true);
    try {
      const route = window.location.hash;
      if (beforeWrite && !(await beforeWrite())) throw new UserFacingError(t.shared.objectActions.reviewNotSaved);
      if (route !== window.location.hash) { setEditing(false); return; }
      const token = beforeWrite ? (await api.planned()).revision : revision!;
      const result = await renameObject(target, name, next, token, onNotice);
      setOptimistic({ original: name, value: result.name });
      setEditing(false);
    } catch (reason) {
      setError(errorMessage(reason));
      requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    } finally {
      busy.current = false;
      setSaving(false);
      onBusy?.(false);
    }
  }
  function click(event: MouseEvent<HTMLSpanElement>) {
    const anchor = event.currentTarget.closest<HTMLAnchorElement>('a[href]');
    if (!anchor || !enabled || editing || event.button !== 0 || event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
    window.clearTimeout(timer.current);
    timer.current = undefined;
    if (event.detail !== 1) return;
    const route = window.location.hash;
    const { altKey, ctrlKey, metaKey, shiftKey } = event;
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      if (anchor.isConnected && window.location.hash === route) anchor.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1,
        button: 0, altKey, ctrlKey, metaKey, shiftKey }));
    }, 500);
  }
  return <span className={`inline-name ${className}`} ref={root} title={title ?? shown} onClick={click} onDoubleClick={event => {
    if (!enabled || editing) return;
    event.preventDefault(); event.stopPropagation(); start();
  }} onPointerDown={event => { if (editing) event.stopPropagation(); }}>
    {editing ? <><span className="inline-name-measure" aria-hidden="true">{shown}</span><span className="inline-name-measure" aria-hidden="true">{draft}</span><input ref={input} value={draft} aria-label={t.shared.objectActions.renameAction} aria-invalid={!!error || undefined}
      aria-describedby={error ? errorId : undefined} readOnly={saving} onChange={event => { setDraft(event.target.value); setError(''); }}
      onClick={event => { event.preventDefault(); event.stopPropagation(); }} onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') { event.preventDefault(); void commit(); }
        else if (event.key === 'Escape' && !busy.current) { event.preventDefault(); cancelled.current = true; setEditing(false); setError(''); }
      }} onBlur={() => void commit()} />{error && <span id={errorId} className="inline-name-error" role="alert">{error}</span>}</>
      : <span className="inline-name-text">{shown}</span>}
  </span>;
}
