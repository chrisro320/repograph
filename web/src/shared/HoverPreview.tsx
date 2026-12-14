import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { FocusEvent, PointerEvent, ReactNode, RefObject } from 'react';
import { AudioLines, Box, FileText } from 'lucide-react';
import type { MediaKind } from '@contract';
import { ModelThumbnail } from './ModelThumbnail';
import { ContactImage } from './previews';
import { dockFrame, mediaFrame } from './hoverGeometry';
import { sharedPreviewHold } from './sharedMediaTransition';
import type { Placement } from './hoverGeometry';
import './hoverPreview.css';

export const hoverPreviewDelay = 1000;

export type HoverMedia = { path: string; kind: MediaKind | 'doc'; mtime: string; size?: number };

export function useHoverPreview<T extends HTMLElement = HTMLElement>(enabled = true, delay = hoverPreviewDelay, handoff = false) {
  const surface = useRef<HTMLDivElement>(null);
  const blocked = useRef<T | null>(null);
  const returning = useRef<T | null>(null);
  const leaveClock = useRef(0);
  const session = useRef<{ anchor: T; stop: () => void; open: boolean; held?: boolean } | null>(null);
  const [preview, setPreview] = useState<{ anchor: T; open: boolean } | null>(null);
  const dismiss = useCallback(() => {
    clearTimeout(leaveClock.current);
    const running = session.current;
    if (running?.held) return;
    running?.stop();
    session.current = null;
    if (running?.open) setPreview({ anchor: running.anchor, open: false });
  }, []);
  useLayoutEffect(() => { if (!enabled) dismiss(); }, [enabled, dismiss]);
  function hold() {
    const running = session.current;
    if (!running?.open || running.held) return;
    running.held = true;
    returning.current = running.anchor;
    running.stop();
    return () => {
      if (session.current !== running) return;
      session.current = null;
      setPreview(null);
    };
  }
  useLayoutEffect(() => () => {
    clearTimeout(leaveClock.current);
    session.current?.stop();
    session.current = null;
  }, []);

  const begin = (anchor: T, event?: PointerEvent<T>) => {
    if (!enabled || event?.pointerType === 'touch' || event?.buttons || (event && blocked.current === anchor)) return;
    const previous = session.current;
    if (previous?.held || previous?.anchor === anchor) { clearTimeout(leaveClock.current); return; }
    if (event) returning.current = null;
    const group = handoff ? anchor.closest('.hover-preview[data-expanded]') : null;
    const transfer = !event || (!!group && !!previous?.open && !previous.held && group.contains(previous.anchor));
    let clientX = event?.clientX ?? -1, clientY = event?.clientY ?? -1;
    dismiss();
    const controller = new AbortController();
    const { signal } = controller;
    let clock = 0;
    const running = { anchor, open: transfer, stop: () => { clearTimeout(clock); controller.abort(); } };
    session.current = running;
    if (transfer) setPreview({ anchor, open: true });
    else clock = window.setTimeout(() => {
      if (!anchor.isConnected) { dismiss(); return; }
      running.open = true;
      setPreview({ anchor, open: true });
    }, delay);
    const dismissHeld = () => {
      const box = anchor.getBoundingClientRect();
      if (clientX >= box.left && clientX < box.right && clientY >= box.top && clientY < box.bottom) blocked.current = anchor;
      dismiss();
    };
    const inside = (target: EventTarget | null) => target instanceof Node && !!surface.current?.contains(target);
    window.addEventListener('scroll', event => { if (!inside(event.target)) dismissHeld(); }, { capture: true, passive: true, signal });
    window.addEventListener('wheel', event => {
      if (!running.open) return;
      const scroller = event.target instanceof Element && event.target.closest<HTMLElement>('[data-hover-preview-scroll]');
      if (!event.ctrlKey && scroller && inside(scroller) &&
        (event.deltaY < 0 ? scroller.scrollTop > 0 : event.deltaY > 0 && scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1)) return;
      dismissHeld();
    }, { capture: true, passive: true, signal });
    window.addEventListener('pointerdown', event => {
      if (inside(event.target)) return;
      if (running.open && event.button === 0 && anchor.matches('[data-shared-media]') && event.target instanceof Node && anchor.contains(event.target)) return;
      dismiss();
    }, { capture: true, signal });
    window.addEventListener('pointermove', event => { ({ clientX, clientY } = event); }, { passive: true, signal });
    window.addEventListener('pointercancel', dismiss, { signal });
    window.addEventListener('focusin', event => {
      const dialog = event.target instanceof Element && event.target.closest('dialog[open]');
      if (dialog && !dialog.contains(anchor)) dismiss();
    }, { signal });
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      if (running.open) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      dismissHeld();
    }, { capture: true, signal });
    window.addEventListener('hashchange', dismiss, { signal });
    window.addEventListener('blur', dismiss, { signal });
  };
  const trigger = (event: PointerEvent<T>) => begin(event.currentTarget, event);
  const focus = (event: FocusEvent<T>) => {
    const restored = returning.current === event.currentTarget;
    returning.current = null;
    if (!restored && event.currentTarget.matches(':focus-visible')) begin(event.currentTarget);
  };
  const leave = (event: PointerEvent<HTMLElement> | FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && surface.current?.contains(next)) return;
    if (event.currentTarget === blocked.current) blocked.current = null;
    const running = session.current;
    if (handoff && running?.open && running.anchor === event.currentTarget && next instanceof Node &&
      running.anchor.closest('.hover-preview[data-expanded]')?.contains(next)) {
      clearTimeout(leaveClock.current);
      leaveClock.current = window.setTimeout(dismiss, 180);
      return;
    }
    dismiss();
  };
  const closed = useCallback(() => setPreview(current => current?.open ? current : null), []);
  return { preview, surface, trigger, focus, leave, hold, closed };
}

function position(node: HTMLDivElement, anchor: HTMLElement, placement: Placement | 'set' | 'dock') {
  const gutter = 12;
  const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  const clamp = (value: number, lo: number, hi: number) => Math.max(lo, Math.min(value, hi));
  const box = anchor.getBoundingClientRect();
  if (placement === 'dock') {
    const group = anchor.closest<HTMLElement>('.hover-preview[data-expanded]');
    const frame = group && dockFrame(group.getBoundingClientRect(), vw, vh);
    node.style.visibility = frame ? '' : 'hidden';
    if (!frame) return;
    node.style.width = `${frame.width}px`;
    node.style.height = `${frame.height}px`;
    node.style.left = `${frame.x}px`;
    node.style.top = `${frame.y}px`;
    return;
  }
  if (placement !== 'set') {
    const img = anchor.querySelector('img');
    const ratio = img?.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 4 / 3;
    const frame = mediaFrame(box, vw, vh, placement, ratio);
    const start = Math.min(box.width / frame.width, box.height / frame.height, .94);
    node.style.width = `${frame.width}px`;
    node.style.height = `${frame.height}px`;
    node.style.left = `${frame.x}px`;
    node.style.top = `${frame.y}px`;
    node.style.setProperty('--zoom-start', `${start}`);
    node.style.setProperty('--zoom-x', `${box.left + box.width / 2 - frame.x - frame.width / 2}px`);
    node.style.setProperty('--zoom-y', `${box.top + box.height / 2 - frame.y - frame.height / 2}px`);
    return;
  }
  node.style.setProperty('--hover-anchor-height', `${box.height}px`);
  const { offsetWidth: width, offsetHeight: height } = node;
  const x = clamp(box.left + (box.width - width) / 2, gutter, vw - width - gutter);
  const y = clamp(box.top + (box.height - height) / 2, gutter, vh - height - gutter);
  node.style.left = `${x}px`;
  node.style.top = `${y}px`;
  node.style.setProperty('--hover-origin', `${clamp(box.left + box.width / 2 - x, 0, width)}px ${clamp(box.top + box.height / 2 - y, 0, height)}px`);
}

export function HoverPreview({ anchor, open = true, surface, onPointerLeave, onClosed, media, children, beside = false, dock = false, label }: {
  anchor: HTMLElement; open?: boolean; surface?: RefObject<HTMLDivElement | null>; onClosed?: () => void;
  onPointerLeave?: (event: PointerEvent<HTMLElement>) => void;
  media?: HoverMedia; children?: ReactNode; beside?: boolean; dock?: boolean; label?: string;
}) {
  const local = useRef<HTMLDivElement>(null);
  const ref = surface ?? local;
  const expanded = !media;
  const placement = expanded ? 'set' : beside ? 'beside' : dock ? 'dock' : 'center';
  const [present, setPresent] = useState(open);
  useLayoutEffect(() => {
    if (!open && !present) onClosed?.();
  }, [open, present, onClosed]);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (!open) {
      let active = true;
      const close = () => {
        if (!active) return;
        if (node.matches(':popover-open')) node.hidePopover();
        const animations = node.getAnimations();
        if (!animations.length) { setPresent(false); return; }
        void Promise.allSettled(animations.map(animation => animation.finished)).then(() => { if (active) setPresent(false); });
      };
      const held = sharedPreviewHold(node);
      if (held) void held.then(close);
      else close();
      return () => { active = false; };
    }
    node.removeAttribute('data-shared-handoff');
    const place = () => position(node, anchor, placement);
    if (placement !== 'set') place();
    if (!node.matches(':popover-open')) node.showPopover();
    if (placement === 'set') place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    observer.observe(anchor);
    const group = placement === 'dock' && anchor.closest<HTMLElement>('.hover-preview[data-expanded]');
    if (group) observer.observe(group);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [anchor, placement, open, present, ref]);
  if (open && !present) setPresent(true);
  if (!present) return null;
  const thumbnail = placement === 'dock' ? anchor.querySelector<HTMLImageElement>('img')?.currentSrc : undefined;
  return <div ref={ref} key={placement} className="hover-preview" popover="manual" data-expanded={expanded || undefined} data-placement={placement}
    data-shared-preview={media?.kind === 'image' ? media.path : undefined}
    aria-hidden={!expanded || undefined} aria-label={label} role={expanded ? 'region' : undefined} inert={!open} onPointerLeave={onPointerLeave}>
    {media ? <HoverPreviewMedia media={media} thumbnail={thumbnail} /> : <div className="hover-preview-content">{children}</div>}
    {beside && media && <span className="hover-preview-caption">{label ?? media.path.split('/').at(-1)}</span>}
  </div>;
}

function HoverPreviewMedia({ media: { kind, path, mtime, size = 0 }, thumbnail }: { media: HoverMedia; thumbnail?: string }) {
  const Icon = kind === 'model' ? Box : kind === 'audio' ? AudioLines : FileText;
  const fallback = <span className="hover-preview-fallback"><Icon size={32} strokeWidth={1.5} /><span>{path.split('/').at(-1)}</span></span>;
  return <div className="hover-preview-media">
    {thumbnail && (kind === 'image' || kind === 'video') && <img className="hover-preview-thumbnail" src={thumbnail} alt="" />}
    {kind === 'image' || kind === 'video' ? <ContactImage path={path} kind={kind} mtime={mtime} w={1024} eager />
      : kind === 'model' ? <ModelThumbnail path={path} mtime={mtime} size={size} fallback={fallback} eager /> : fallback}
  </div>;
}
