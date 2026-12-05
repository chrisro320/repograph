import { useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { reducedMotion, spring } from './motion';

const dragScale = 0.6;
const dragThreshold = 5;

interface Dragging<T> {
  item: T;
  rect: DOMRect;
  grabX: number;
  grabY: number;
  x: number;
  y: number;
}

export function dragCardStyle(drag: Dragging<unknown>) {
  return { inlineSize: drag.rect.width, blockSize: drag.rect.height, transformOrigin: `${drag.grabX}px ${drag.grabY}px`,
    scale: dragScale, translate: `${drag.x - drag.grabX}px ${drag.y - drag.grabY}px` };
}

export function usePointerDrag<T, Over>() {
  const [drag, setDrag] = useState<Dragging<T> | null>(null);
  const [over, setOver] = useState<Over | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const detachCurrent = useRef<(() => void) | null>(null);
  const cancelCurrent = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    setDrag(null);
    setOver(null);
    return () => { detachCurrent.current?.(); };
  }, []);
  useLayoutEffect(() => {
    if (!drag || !card.current || reducedMotion()) return;
    const { easing, duration } = spring('snappy');
    card.current.animate([{ scale: '1' }, { scale: String(dragScale) }], { duration, easing });
  }, [drag]);

  function start(event: ReactPointerEvent<HTMLElement>, item: T, hit: (node: Element | null) => Over | null, drop: (over: Over) => void,
    measure?: (element: HTMLElement, originX: number) => DOMRect) {
    if (event.button !== 0 || event.pointerType === 'touch' || detachCurrent.current) return;
    const element = event.currentTarget;
    const pointer = event.pointerId;
    const originX = event.clientX, originY = event.clientY;
    let session: Dragging<T> | null = null;
    let target: Over | null = null;
    let cancelled = false;
    const follow = (moved: PointerEvent) => {
      if (moved.pointerId !== pointer) return;
      const { clientX: x, clientY: y } = moved;
      if (!session) {
        if (Math.hypot(x - originX, y - originY) < dragThreshold) return;
        const rect = measure ? measure(element, originX) : element.getBoundingClientRect();
        session = { item, rect, grabX: originX - rect.left, grabY: originY - rect.top, x, y };
        element.setPointerCapture(pointer);
        setDrag(session);
      }
      session.x = x;
      session.y = y;
      card.current?.style.setProperty('translate', `${x - session.grabX}px ${y - session.grabY}px`);
      const next = hit(document.elementFromPoint(x, y));
      if (next !== target) { target = next; setOver(next); }
    };
    const detach = () => {
      window.removeEventListener('pointermove', follow);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', escape, true);
      detachCurrent.current = cancelCurrent.current = null;
    };
    const stop = () => { setDrag(null); setOver(null); };
    const release = (up: PointerEvent) => {
      if (up.pointerId !== pointer) return;
      detach();
      if (!session) return;
      const swallow = (click: MouseEvent) => { click.preventDefault(); click.stopPropagation(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }));
      if (cancelled) return;
      stop();
      if (target !== null) drop(target);
    };
    const cancel = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      detach();
      stop();
    };
    const abandon = () => {
      if (cancelled) return;
      if (!session) { detach(); return; }
      cancelled = true;
      window.removeEventListener('pointermove', follow);
      stop();
    };
    const escape = (key: KeyboardEvent) => {
      if (key.key !== 'Escape' || !session || cancelled) return;
      key.preventDefault();
      key.stopPropagation();
      abandon();
    };
    detachCurrent.current = detach;
    cancelCurrent.current = abandon;
    window.addEventListener('pointermove', follow);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', escape, true);
  }

  return { drag, over, card, start, cancelCurrent };
}
