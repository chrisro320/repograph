import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { AnchorHTMLAttributes, PointerEvent } from 'react';
import { Sparkles } from 'lucide-react';
import type { GitLogEntry } from '@contract';
import { fullDate, t } from '../../i18n';
import { Delta } from './GitState';

type Target = { anchor: HTMLAnchorElement; sha: string; pending: boolean };

function place(card: HTMLElement, anchor: HTMLElement) {
  const box = anchor.getBoundingClientRect();
  const { clientWidth: width, clientHeight: height } = document.documentElement;
  const margin = 12;
  const beside = box.right + card.offsetWidth + margin <= width;
  const above = box.top > height - box.bottom;
  const room = beside ? height - margin : above ? box.top : height - box.bottom;
  card.style.maxBlockSize = `${Math.max(0, room - margin)}px`;
  const left = beside ? box.right : Math.min(box.right, width - margin) - card.offsetWidth;
  const top = beside ? Math.min(box.top, height - margin - card.offsetHeight) : above ? box.top - card.offsetHeight : box.bottom;
  card.style.left = `${Math.max(margin, left)}px`;
  card.style.top = `${Math.max(margin, top)}px`;
}

export function useCommitPreview(commits: GitLogEntry[]) {
  const id = useId();
  const card = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const entry = target && commits.find(commit => commit.sha === target.sha);
  const dismiss = () => setTarget(null);
  useLayoutEffect(() => {
    if (!target) return;
    const { anchor, pending } = target;
    if (!entry || !anchor.isConnected) { dismiss(); return; }
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    const outside = (event: Event) => {
      if (!(event.target instanceof Node && card.current?.contains(event.target))) dismiss();
    };
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      if (!pending) { event.preventDefault(); event.stopImmediatePropagation(); }
      dismiss();
    }, options);
    window.addEventListener('blur', dismiss, { signal: controller.signal });
    window.addEventListener('resize', dismiss, options);
    window.addEventListener('pointerdown', outside, options);
    window.addEventListener('scroll', event => {
      if (!pending && anchor.matches(':focus-visible') && card.current) {
        const box = anchor.getBoundingClientRect();
        if (box.bottom > 0 && box.top < window.innerHeight) {
          place(card.current, anchor);
          return;
        }
      }
      outside(event);
    }, options);
    if (pending) {
      const timer = window.setTimeout(() => setTarget(current => current === target ? { ...target, pending: false } : current), 450);
      return () => { window.clearTimeout(timer); controller.abort(); };
    }
    const node = card.current!;
    node.showPopover();
    place(node, anchor);
    return () => { controller.abort(); node.hidePopover(); };
  }, [target, entry]);

  function leave(event: PointerEvent<HTMLElement>) {
    const to = event.relatedTarget;
    if (to instanceof Node && (card.current?.contains(to) || target?.anchor.contains(to))) return;
    dismiss();
  }
  function trigger(sha: string): AnchorHTMLAttributes<HTMLAnchorElement> {
    return {
      'aria-describedby': target?.sha === sha && !target.pending ? id : undefined,
      onPointerEnter: event => {
        if (event.pointerType === 'touch' || event.buttons || target?.anchor === event.currentTarget) return;
        setTarget({ anchor: event.currentTarget, sha, pending: true });
      },
      onPointerLeave: leave,
      onPointerCancel: dismiss,
      onFocus: event => {
        if (event.currentTarget.matches(':focus-visible')) setTarget({ anchor: event.currentTarget, sha, pending: false });
      },
      onBlur: dismiss,
    };
  }
  const preview = target && !target.pending && entry && <div id={id} ref={card} className="git-preview" popover="manual" role="tooltip" tabIndex={-1} onPointerLeave={leave}>
    <strong>{entry.subject || t.git.noCommitSubject}</strong>
    <div className="git-commit-meta"><code className="git-commit-id">{entry.short}</code>{entry.author}
      <time dateTime={entry.date}>{fullDate.format(new Date(entry.date))}</time></div>
    {entry.decorations && <code className="git-preview-refs">{entry.decorations}</code>}
    {entry.body_preview && <p>{entry.body_preview}</p>}
    {entry.cached_summary && <div className="git-preview-note"><span><Sparkles size={14} aria-hidden="true" />{t.git.cachedAiSummary}</span>
      <p>{entry.cached_summary}</p></div>}
    <div className="git-totals"><span>{t.git.commitFiles(entry.files_changed, entry.sample_paths.length)}</span>
      <Delta added={entry.insertions} deleted={entry.deletions} hints={false} /></div>
    {entry.sample_paths.length > 0 && <ul>{entry.sample_paths.map((path, i) => <li key={i}><code>{path}</code></li>)}</ul>}
  </div>;
  return { trigger, preview };
}
