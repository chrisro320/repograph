import { useEffect, useRef, useState } from 'react';
import { usePresenceMotion } from '../design/motion';
import { ArrowRight, CircleAlert, Sparkles, Undo2, X } from 'lucide-react';
import type { ManageNotice } from './manageNotice';
import { isUndoShortcut, shortcutLabel } from './shortcuts';
import { SelectionOutcome } from './SelectionOutcome';
import './undoBar.css';

const DEFAULT_DURATION_MS = 8000;

export function UndoBar({
  notice,
  canUndo,
  canJudge,
  undoing,
  onUndo,
  onDismiss,
  onRehome,
}: {
  notice: ManageNotice | null;
  canUndo: boolean;
  canJudge: boolean;
  undoing: boolean;
  onUndo: () => void;
  onDismiss: () => void;
  onRehome?: (target: { id: string; label: string; sources?: string[] }) => void;
}) {
  const [paused, setPaused] = useState(false);
  const onUndoRef = useRef(onUndo);
  onUndoRef.current = onUndo;
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const exit = usePresenceMotion<HTMLDivElement>();

  useEffect(() => {
    if (!canUndo || notice?.basket && !notice.undoable) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isUndoShortcut(event)) return;
      event.preventDefault();
      onUndoRef.current();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [canUndo, notice]);

  useEffect(() => {
    if (!notice || notice.basket || paused || undoing) return;
    const ms = notice.durationMs ?? DEFAULT_DURATION_MS;
    const timer = window.setTimeout(() => onDismissRef.current(), ms);
    return () => window.clearTimeout(timer);
  }, [notice, paused, undoing]);

  if (!notice) return null;

  return (
    <div
      ref={exit}
      className={`manage-undo-bar${notice.tone === 'error' ? ' is-error' : ''}`}
      role={notice.tone === 'error' ? 'alert' : 'status'}
      aria-live="polite"
      data-manage-bar="true"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused(false);
      }}
    >
      <span className="manage-undo-text">
        {notice.tone === 'error' && <CircleAlert size={15} aria-hidden="true" />}
        {notice.message}
      </span>
      <div className="manage-undo-actions">
        {notice.rehomeTarget && canJudge && onRehome && (
          <button
            type="button"
            className="button quiet manage-undo-rehome"
            disabled={undoing}
            onClick={() => onRehome(notice.rehomeTarget!)}
          >
            <Sparkles size={14} aria-hidden="true" />
            請模型重新歸位
          </button>
        )}
        {notice.queueHref && (
          <a className="button primary manage-undo-link" href={notice.queueHref} onClick={onDismiss}>
            {notice.queueLabel ?? '前往審閱'}
            <ArrowRight size={14} aria-hidden="true" />
          </a>
        )}
        {notice.undoable && canUndo && (
          <button
            type="button"
            className="button manage-undo-btn"
            disabled={undoing}
            onClick={onUndo}
            data-manage-undo="true"
          >
            <Undo2 size={14} aria-hidden="true" />
            {undoing ? '復原中…' : <>復原 <kbd>{shortcutLabel('Z')}</kbd></>}
          </button>
        )}
        <button type="button" className="icon-button manage-undo-close" aria-label="關閉提示" onClick={onDismiss}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>
      {notice.basket && <SelectionOutcome outcome={notice.basket} />}
    </div>
  );
}
