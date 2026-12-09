import { useEffect, useId, useRef, useState } from 'react';
import { Bookmark, Check, ChevronDown, Pencil, Plus } from 'lucide-react';
import { Button, Dialog } from '../design/ui';
import { href, parseHash } from '../routes';
import { findMatchingSavedView, hasSavableFilters, normalizeSavedParams, savedViewHref, savedViewNameError, suggestSavedViewName, summarizeSavedView, useSavedViews } from './savedViews';
import type { SavedView, SavedViewLabels, SavedViewTarget } from './savedViews';
import { SlidingSelection } from './SlidingSelection';
import './savedViews.css';

export function SaveViewDialog({ name, summary, rename = false, onSave, onClose }: {
  name: string; summary: string; rename?: boolean; onSave: (name: string) => void | Promise<void>; onClose: () => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(name);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [writeError, setWriteError] = useState('');
  const error = writeError || (submitted ? savedViewNameError(value) : '');
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const close = () => { if (!saving) onClose(); };
  return <Dialog title={rename ? '重新命名篩選條件' : '儲存篩選條件'} open onClose={close}>
    <form className="saved-view-form" onSubmit={event => {
      event.preventDefault();
      if (saving) return;
      setSubmitted(true);
      if (savedViewNameError(value)) { input.current?.focus(); return; }
      setSaving(true);
      setWriteError('');
      void Promise.resolve(onSave(value.trim())).catch(failure => {
        setWriteError(failure instanceof Error ? failure.message : '無法儲存篩選條件，請稍後再試。');
      }).finally(() => setSaving(false));
    }}>
      <p id={`${id}-summary`} className="saved-view-conditions">{summary}</p>
      <label htmlFor={id}>名稱</label>
      <input id={id} ref={input} value={value} disabled={saving} aria-invalid={!!error || undefined}
        aria-describedby={`${id}-summary${error ? ` ${id}-error` : ''}`} onChange={event => { setValue(event.target.value); setWriteError(''); }} />
      {error && <p className="saved-view-error" id={`${id}-error`} role="alert">{error}</p>}
      <div className="saved-view-form-actions"><Button className="quiet" disabled={saving} onClick={close}>取消</Button>
        <Button className="primary" type="submit" disabled={saving}>{saving ? '儲存中…' : rename ? '儲存名稱' : '儲存'}</Button></div>
    </form>
  </Dialog>;
}

export function useSavedViewControls({ repoRoot, target, params, activeId, labels, onNotice }: {
  repoRoot: string; target: SavedViewTarget; params: URLSearchParams; activeId?: string | null; labels?: SavedViewLabels; onNotice: (message: string) => void;
}) {
  const { views, saveView, renameView } = useSavedViews(repoRoot);
  const lists = views.filter(view => view.target === target);
  const preferred = activeId ? lists.find(view => view.id === activeId) : undefined;
  const match = (preferred && findMatchingSavedView([preferred], target, params)) ?? findMatchingSavedView(lists, target, params);
  const [edit, setEdit] = useState<{ view: Pick<SavedView, 'target' | 'params'>; name: string; id?: string } | null>(null);
  const pickerId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const savable = hasSavableFilters(target, params);
  function create() {
    const view = { target, params: normalizeSavedParams(target, params) };
    setEdit({ view, name: suggestSavedViewName(target, view.params, labels) });
  }
  function closePicker() {
    picker.current?.hidePopover();
    trigger.current?.focus();
  }
  const savedPicker = lists.length > 0 && <div className="saved-view-controls"><div className="saved-view-picker">
      <button type="button" className="button saved-view-trigger" ref={trigger} popoverTarget={pickerId} aria-label={match ? `已存篩選：${match.name}` : '已存篩選'}>
        <Bookmark size={14} aria-hidden="true" /><span>{match?.name ?? '已存篩選'}</span><ChevronDown size={14} aria-hidden="true" /></button>
      <div className="saved-view-picker-sheet" id={pickerId} ref={picker} popover="auto">
        <SlidingSelection as="nav" aria-label="已存篩選" options=".select-row"><ul>{lists.map(view => <li key={view.id}><a className="select-row" href={savedViewHref(view)}
          aria-current={view.id === match?.id ? 'page' : undefined} onClick={closePicker}>
          {view.name}{view.id === match?.id && <Check size={14} aria-hidden="true" />}</a></li>)}</ul></SlidingSelection>
        {match && <div className="saved-view-picker-actions">
          <Button className="quiet" onClick={() => { closePicker(); setEdit({ view: match, name: match.name, id: match.id }); }}><Pencil size={14} aria-hidden="true" />重新命名</Button>
        </div>}
      </div>
    </div></div>;
  const saveAction = <div className="saved-filter-footer">
    <Button className="quiet" disabled={!savable} onClick={event => {
      event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
      create();
    }}><Plus size={14} aria-hidden="true" />存成常用篩選</Button>
  </div>;
  const dialog = edit && <SaveViewDialog name={edit.name} summary={summarizeSavedView(edit.view, labels)} rename={!!edit.id} onClose={() => setEdit(null)}
      onSave={async name => {
        if (edit.id) {
          await renameView(edit.id, name);
          onNotice(`已將篩選條件重新命名為「${name}」`);
        } else {
          const saved = await saveView(edit.view.target, edit.view.params, name);
          const current = parseHash(window.location.hash);
          if (current.view === target) {
            current.params.set('view', saved.id);
            window.location.replace(href(target, current.params));
          }
          window.requestAnimationFrame(() => trigger.current?.focus());
          onNotice(`已儲存篩選條件「${name}」`);
        }
        setEdit(null);
      }} />;
  return { picker: savedPicker, saveAction, dialog };
}
