import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { reducedMotion, spring } from './motion';
import './pointerDrag.css';

const scale = 0.6;
const threshold = 5;

interface Point { x: number; y: number }
interface DragPreview<T> { payload: T; preview: ReactNode; count?: number }
interface Drag<T> extends DragPreview<T> { rect: DOMRect; grab: Point; position: Point }
export type StartPointerDrag<T> = (event: ReactPointerEvent<HTMLElement>, prepare: (source: HTMLElement) => DragPreview<T>) => void;

interface DropZone { drop: (key: string) => void; hover?: (key: string | null) => void }
const zones = new WeakMap<HTMLElement, DropZone>();

export function usePointerDrop(ref: RefObject<HTMLElement | null>, drop: DropZone['drop'], hover?: DropZone['hover']) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    zones.set(element, { drop, hover });
    return () => { zones.delete(element); };
  });
}

function zoneFor(target?: HTMLElement | null) {
  const zone = target?.closest<HTMLElement>('[data-pointer-zone]');
  return zone ? zones.get(zone) : undefined;
}

function scrollAt(element: Element | null, y: number) {
  const region = element?.closest<HTMLElement>('[data-pointer-scroll]');
  if (!region || region.scrollHeight <= region.clientHeight) return;
  const rect = region.getBoundingClientRect();
  const edge = Math.min(40, rect.height / 4);
  const distance = y < rect.top + edge ? y - rect.top - edge : y > rect.bottom - edge ? y - rect.bottom + edge : 0;
  if (distance) region.scrollTop += Math.sign(distance) * Math.ceil(16 * Math.min(1, Math.abs(distance) / edge));
}

function place(element: HTMLDivElement, drag: Drag<unknown>) {
  element.style.translate = `${drag.position.x - drag.grab.x}px ${drag.position.y - drag.grab.y}px`;
}

export function usePointerDrag<T>() {
  const [drag, setDrag] = useState<Drag<T> | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ detach: () => void; cancel: () => void } | null>(null);
  useLayoutEffect(() => () => gesture.current?.detach(), []);
  const cancelDrag = useCallback(() => gesture.current?.cancel(), []);

  const start = useCallback<StartPointerDrag<T>>((event, prepare) => {
    if (gesture.current || event.button !== 0 || !event.isPrimary || event.pointerType === 'touch' || event.defaultPrevented) return;
    const source = event.currentTarget;
    const pointer = event.pointerId;
    const capture = document.documentElement;
    const origin = { x: event.clientX, y: event.clientY };
    const listeners = new AbortController();
    const { signal } = listeners;
    let active: Drag<T> | null = null;
    let cancelled = false;
    let frame = 0;
    let target: HTMLElement | null = null;
    let hover: DropZone['hover'];
    let feedback: HTMLElement | null = null;
    let feedbackBounds: DOMRect | undefined;

    function setTarget(next: HTMLElement | null) {
      if (target === next) return;
      target?.removeAttribute('data-pointer-over');
      target = next;
      feedback = next?.querySelector<HTMLElement>('[data-pointer-feedback]') ?? null;
      const nextHover = zoneFor(next)?.hover;
      if (!next || nextHover !== hover) hover?.(null);
      hover = nextHover;
      if (next) {
        next.setAttribute('data-pointer-over', '');
        hover?.(next.dataset.pointerDrop!);
      }
    }
    function update() {
      if (!active) return;
      const { x, y } = active.position;
      const hit = document.elementFromPoint(x, y);
      scrollAt(hit, y);
      setTarget(hit?.closest<HTMLElement>('[data-pointer-drop]') ?? null);
      const layer = ghost.current?.parentElement;
      if (layer) {
        const box = feedback?.getBoundingClientRect();
        if (box?.left !== feedbackBounds?.left || box?.top !== feedbackBounds?.top ||
          box?.right !== feedbackBounds?.right || box?.bottom !== feedbackBounds?.bottom) {
          feedbackBounds = box;
          layer.style.clipPath = box ? `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0,
            ${box.left}px ${box.top}px, ${box.right}px ${box.top}px, ${box.right}px ${box.bottom}px,
            ${box.left}px ${box.bottom}px, ${box.left}px ${box.top}px, 0 0)` : '';
        }
      }
      frame = requestAnimationFrame(update);
    }
    function move(moved: PointerEvent) {
      if (moved.pointerId !== pointer || cancelled) return;
      if (!active) {
        if (Math.hypot(moved.clientX - origin.x, moved.clientY - origin.y) < threshold) return;
        const rect = source.getBoundingClientRect();
        active = { ...prepare(source), rect, grab: { x: origin.x - rect.left, y: origin.y - rect.top },
          position: { x: moved.clientX, y: moved.clientY } };
        capture.setPointerCapture(pointer);
        setDrag(active);
        frame = requestAnimationFrame(update);
      } else {
        active.position.x = moved.clientX;
        active.position.y = moved.clientY;
        if (ghost.current) place(ghost.current, active);
      }
    }
    function stop() {
      cancelAnimationFrame(frame);
      setTarget(null);
      setDrag(null);
    }
    function detach() {
      listeners.abort();
      cancelAnimationFrame(frame);
      setTarget(null);
      gesture.current = null;
    }
    function release(up: PointerEvent) {
      if (up.pointerId !== pointer) return;
      const destination = active && !cancelled ? document.elementFromPoint(up.clientX, up.clientY)?.closest<HTMLElement>('[data-pointer-drop]') : null;
      const key = destination?.dataset.pointerDrop;
      const drop = zoneFor(destination)?.drop;
      if (active) {
        const swallow = (click: MouseEvent) => {
          if (click.detail === 0) return;
          click.preventDefault();
          click.stopImmediatePropagation();
        };
        window.addEventListener('click', swallow, true);
        window.setTimeout(() => window.removeEventListener('click', swallow, true));
        stop();
      }
      detach();
      if (key !== undefined) drop?.(key);
    }
    function cancel(lost: PointerEvent) {
      if (lost.pointerId !== pointer) return;
      stop();
      detach();
    }
    function escape(key: KeyboardEvent) {
      if (key.key !== 'Escape' || !active || cancelled) return;
      key.preventDefault();
      key.stopPropagation();
      dismiss();
    }
    function dismiss() {
      if (!active) { detach(); return; }
      cancelled = true;
      stop();
    }
    gesture.current = { detach, cancel: dismiss };
    window.addEventListener('pointermove', move, { signal });
    window.addEventListener('pointerup', release, { signal, capture: true });
    window.addEventListener('pointercancel', cancel, { signal });
    capture.addEventListener('lostpointercapture', cancel, { signal });
    window.addEventListener('keydown', escape, { signal, capture: true });
  }, []);

  return { drag, start, ghost, cancel: cancelDrag };
}

export function PointerDragOverlay({ drag, ghost, className = '' }: {
  drag: Drag<unknown> | null; ghost: RefObject<HTMLDivElement | null>; className?: string;
}) {
  useLayoutEffect(() => {
    if (!drag || !ghost.current) return;
    place(ghost.current, drag);
    if (reducedMotion()) return;
    const { easing, duration } = spring('snappy');
    ghost.current.animate([{ scale: '0.85' }, { scale: String(scale) }], { duration, easing });
  }, [drag, ghost]);
  if (!drag) return null;
  return createPortal(<div className={`pointer-drag-layer ${className}`} aria-hidden="true" inert>
    <div className="pointer-drag-ghost" ref={ghost} data-pointer-stack={drag.count !== undefined && drag.count > 1 || undefined}
      style={{ inlineSize: drag.rect.width, blockSize: drag.rect.height, transformOrigin: `${drag.grab.x}px ${drag.grab.y}px`, scale }}>
      {drag.preview}
      {drag.count !== undefined && drag.count > 1 && <span className="pointer-drag-count">{drag.count} 件</span>}
    </div>
  </div>, document.body);
}
