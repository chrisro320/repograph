import { t } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { usePresenceMotion } from '../design/motion';
import { ArrowRight, CircleAlert, Undo2, X } from 'lucide-react';
import { ClassificationIcon } from './ClassificationIcon';
import type { ManageNotice } from './manageNotice';
import { useReflow } from './listMotion';
import { shortcutLabel } from './shortcuts';
import { usePageUndo } from './pageUndo';
import { sectionLevel, useCommandSection } from './commandRegistry';
import { SelectionOutcome } from './SelectionOutcome';
import './undoBar.css';

const DEFAULT_DURATION_MS = 8000;
const KEPT_LIMIT = 3;

function mustBeRead(notice: ManageNotice) {
  return notice.tone === 'error' || !!notice.basket?.rejected.length;
}

interface Kept { key: number; notice: ManageNotice }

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
  const [shown, setShown] = useState(notice);
  const [slot, setSlot] = useState(0);
  const [kept, setKept] = useState<Kept[]>([]);
  if (shown !== notice) {
    setShown(notice);
    if (shown && notice && mustBeRead(shown) && shown.message !== notice.message) {
      setKept(list => [...list, { key: slot, notice: shown }].slice(-KEPT_LIMIT));
      setSlot(slot + 1);
    }
  }
  const stack = useRef<HTMLDivElement>(null);
  useReflow(stack, ':scope > .manage-undo-bar', false);
  const owner = usePageUndo(notice, canUndo && !(notice?.basket && !notice.undoable), () => { if (!undoing) onUndo(); }, notice?.undoable ? notice.message : null);
  useCommandSection(owner.active ? { title: t.shared.undoBar.edit, shortcuts: [{ keys: [shortcutLabel('Z')], label: t.shared.undoBar.undoLastStep }] } : null, sectionLevel.page);

  return (
    <div ref={stack} className="manage-undo-stack" style={notice && !owner.visible ? { display: 'none' } : undefined}>
      {kept.map(entry => <NoticeBar key={entry.key} notice={entry.notice}
        onDismiss={() => setKept(list => list.filter(item => item !== entry))} />)}
      {notice && <NoticeBar key={slot} notice={notice} alternate={owner.alternate} held={undoing || !owner.visible} onDismiss={onDismiss}
        rehome={notice.rehomeTarget && canJudge && onRehome && (
          <button
            type="button"
            className="button quiet manage-undo-rehome"
            disabled={undoing}
            onClick={() => onRehome(notice.rehomeTarget!)}
          >
            <ClassificationIcon />
            {t.shared.undoBar.askModelReset}
          </button>
        )}
        undo={(notice.undoable && owner.active || owner.alternate) && (
          <button
            type="button"
            className="button manage-undo-btn"
            disabled={owner.active && undoing}
            aria-label={owner.alternate ? t.shared.undoBar.undoNamed(owner.alternate) : undefined}
            onClick={owner.undo}
            data-manage-undo="true"
          >
            <Undo2 size={14} aria-hidden="true" />
            {owner.active && undoing ? t.shared.undoBar.undoInProgress : t.shared.undoBar.undoShortcut(<kbd key="shortcut">{shortcutLabel('Z')}</kbd>)}
          </button>
        )} />}
    </div>
  );
}

function NoticeBar({ notice, held = false, onDismiss, rehome, undo, alternate }: {
  notice: ManageNotice;
  held?: boolean;
  onDismiss: () => void;
  rehome?: ReactNode;
  undo?: ReactNode;
  alternate?: string | null;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const exit = usePresenceMotion<HTMLDivElement>();

  useEffect(() => {
    if (notice.basket || hovered || focused || held) return;
    const timer = window.setTimeout(() => onDismissRef.current(), notice.durationMs ?? DEFAULT_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [notice, hovered, focused, held]);

  const error = notice.tone === 'error';
  return (
    <div
      ref={exit}
      className={`manage-undo-bar${error ? ' is-error' : ''}`}
      role={error ? 'alert' : 'status'}
      data-manage-bar="true"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <span className="manage-undo-text">
        {error && <CircleAlert size={16} aria-hidden="true" />}
        <span>{notice.message}{alternate && <><br /><small>{t.shared.undoBar.canUndoNamed(alternate)}</small></>}</span>
      </span>
      <div className="manage-undo-actions">
        {rehome}
        {notice.queueHref && (
          <a className="button primary manage-undo-link" href={notice.queueHref} onClick={onDismiss}>
            {notice.queueLabel ?? t.shared.undoBar.goToReview}
            <ArrowRight size={14} aria-hidden="true" />
          </a>
        )}
        {undo}
        <button type="button" className="icon-button manage-undo-close" aria-label={t.shared.undoBar.dismissNotice} onClick={onDismiss}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      {notice.basket && <SelectionOutcome outcome={notice.basket} />}
    </div>
  );
}
