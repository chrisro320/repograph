import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { AnchorHTMLAttributes, PointerEvent } from 'react';
import { Sparkles } from 'lucide-react';
import type { GitLogEntry } from '@contract';
import { fullDate, t } from '../../i18n';
import { Delta, FileTotal } from './GitState';

type Point = { x: number; y: number };
type Target = { anchor: HTMLAnchorElement; sha: string; pending: boolean; source: 'pointer' | 'keyboard'; point: Point | null };

function place(card: HTMLElement, anchor: HTMLElement, point: Point | null) {
  const box = anchor.getBoundingClientRect();
  const width = document.documentElement.clientWidth || window.innerWidth;
  const height = document.documentElement.clientHeight || window.innerHeight;
  const margin = 12, gap = 10;
  const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));
  const x = clamp(point?.x ?? box.left + Math.min(80, box.width / 2), margin, width - margin);
  const y = clamp(point?.y ?? box.top + box.height / 2, margin, height - margin);
  card.style.maxBlockSize = `${Math.max(0, height - 2 * margin)}px`;
  const right = x + gap + card.offsetWidth <= width - margin;
  const left = x - gap - card.offsetWidth >= margin;
  if (right || left) {
    card.style.left = `${right ? Math.min(x + gap, Math.max(x, box.right)) : Math.max(x - gap - card.offsetWidth, Math.min(x, box.left) - card.offsetWidth)}px`;
    card.style.top = `${clamp(y - 20, margin, height - margin - card.offsetHeight)}px`;
    return;
  }
  const above = y - gap - margin, below = height - margin - y - gap;
  const down = below >= card.offsetHeight || below >= above;
  card.style.maxBlockSize = `${Math.max(0, down ? below : above)}px`;
  card.style.left = `${clamp(x - card.offsetWidth / 2, margin, width - margin - card.offsetWidth)}px`;
  card.style.top = `${down ? Math.min(y + gap, Math.max(y, box.bottom)) : Math.max(y - gap - card.offsetHeight, Math.min(y, box.top) - card.offsetHeight)}px`;
}

export function useCommitPreview(commits: GitLogEntry[]) {
  const id = useId();
  const card = useRef<HTMLDivElement>(null);
  const leaveClock = useRef(0);
  const [target, setTarget] = useState<Target | null>(null);
  const entry = target && commits.find(commit => commit.sha === target.sha);
  const dismiss = () => { window.clearTimeout(leaveClock.current); setTarget(null); };
  useLayoutEffect(() => () => window.clearTimeout(leaveClock.current), []);
  useLayoutEffect(() => {
    if (!target) return;
    const { anchor, pending, point, source } = target;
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
    window.addEventListener('hashchange', dismiss, { signal: controller.signal });
    window.addEventListener('resize', () => {
      if (!pending && card.current) place(card.current, anchor, point);
      else dismiss();
    }, options);
    window.addEventListener('pointerdown', outside, options);
    window.addEventListener('scroll', event => {
      if (event.target instanceof Node && card.current?.contains(event.target)) return;
      if (!pending && source === 'keyboard' && card.current && (document.activeElement === anchor || card.current.contains(document.activeElement))) {
        const box = anchor.getBoundingClientRect();
        if (box.bottom > 0 && box.top < window.innerHeight) {
          place(card.current, anchor, null);
          return;
        }
      }
      dismiss();
    }, options);
    if (pending) {
      let latest = point, origin = point;
      const open = () => setTarget(current => current === target ? { ...target, pending: false, point: latest } : current);
      let timer = window.setTimeout(open, 450);
      anchor.addEventListener('pointermove', event => {
        if (event.pointerType === 'touch') return;
        latest = { x: event.clientX, y: event.clientY };
        if (origin && Math.hypot(latest.x - origin.x, latest.y - origin.y) <= 5) return;
        origin = latest;
        window.clearTimeout(timer);
        timer = window.setTimeout(open, 450);
      }, { signal: controller.signal });
      return () => { window.clearTimeout(timer); controller.abort(); };
    }
    const node = card.current!;
    node.showPopover();
    place(node, anchor, point);
    return () => { controller.abort(); node.hidePopover(); };
  }, [target, entry]);

  function leave(event: PointerEvent<HTMLElement>) {
    const to = event.relatedTarget;
    if (to instanceof Node && (card.current?.contains(to) || target?.anchor.contains(to))) {
      window.clearTimeout(leaveClock.current);
      return;
    }
    if (target?.source === 'keyboard' && (document.activeElement === target.anchor || card.current?.contains(document.activeElement))) return;
    if (target?.pending) { dismiss(); return; }
    window.clearTimeout(leaveClock.current);
    leaveClock.current = window.setTimeout(dismiss, 240);
  }
  function trigger(sha: string): AnchorHTMLAttributes<HTMLAnchorElement> {
    return {
      'aria-describedby': target?.sha === sha && !target.pending ? id : undefined,
      onPointerEnter: event => {
        if (event.pointerType === 'touch' || event.buttons) return;
        window.clearTimeout(leaveClock.current);
        if (target?.anchor === event.currentTarget) return;
        const { currentTarget: anchor, clientX: x, clientY: y } = event;
        setTarget({ anchor, sha, pending: true, source: 'pointer', point: { x, y } });
      },
      onPointerLeave: leave,
      onPointerCancel: dismiss,
      onFocus: event => {
        if (event.currentTarget.matches(':focus-visible')) {
          window.clearTimeout(leaveClock.current);
          setTarget({ anchor: event.currentTarget, sha, pending: false, source: 'keyboard', point: null });
        }
      },
      onBlur: event => {
        if (!(event.relatedTarget instanceof Node && card.current?.contains(event.relatedTarget))) dismiss();
      },
    };
  }
  const preview = target && !target.pending && entry && <div id={id} ref={card} className="git-preview" popover="manual" role="tooltip" tabIndex={-1}
    onPointerEnter={() => window.clearTimeout(leaveClock.current)} onPointerLeave={leave} onPointerCancel={dismiss}
    onBlur={event => { if (!(event.relatedTarget instanceof Node && target.anchor.contains(event.relatedTarget))) dismiss(); }}>
    <strong>{entry.subject || t.git.noCommitSubject}</strong>
    <div className="git-commit-meta"><code className="git-commit-id">{entry.short}</code>{entry.author}
      <time dateTime={entry.date}>{fullDate.format(new Date(entry.date))}</time></div>
    {entry.decorations && <code className="git-preview-refs">{entry.decorations}</code>}
    {entry.body_preview && <p>{entry.body_preview}</p>}
    {entry.cached_summary && <div className="git-preview-note"><span role="img" aria-label={t.git.cachedAiSummary}><Sparkles size={14} aria-hidden="true" /></span>
      <p>{entry.cached_summary}</p></div>}
    <div className="git-totals"><FileTotal total={entry.files_changed} listed={entry.sample_paths.length} />
      <Delta added={entry.insertions} deleted={entry.deletions} hints={false} /></div>
    {entry.sample_paths.length > 0 && <ul>{entry.sample_paths.map((path, i) => <li key={i}><code>{path}</code></li>)}</ul>}
  </div>;
  return { trigger, preview };
}
