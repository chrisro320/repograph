import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';

const minThumbHeight = 30;

export function scrollTopForDrag(start: number, dy: number, range: number, travel: number): number {
  const target = travel > 0 ? start + dy * range / travel : start;
  return Math.min(range, Math.max(0, target));
}

export function thumbSize(height: number, range: number): number {
  return range > 0 ? Math.min(height, Math.max(minThumbHeight, height * height / (height + range))) : 0;
}

type ScrollRailProps = { className: string; controls: string; label: string } & (
  | { scroller?: never; content?: never }
  | { scroller: RefObject<HTMLElement | null>; content: RefObject<HTMLElement | null> }
);

export function ScrollRail({ className, controls, label, scroller, content }: ScrollRailProps) {
  const track = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const viewport = scroller ? scroller.current : document.documentElement;
    const body = content ? content.current : document.body;
    const rail = track.current;
    const handle = thumb.current;
    if (!viewport || !body || !rail || !handle) return;

    let contentHeight = 0, range = 0, travel = 0, thumbHeight = 0, trackTop = 0;
    let reportedValue = Number(rail.getAttribute('aria-valuenow'));
    let drag: { pointerId: number; startY: number; startScrollTop: number; y: number; grip: number } | null = null;
    const paint = (scrollTop: number) => {
      const progress = range > 0 ? Math.min(1, Math.max(0, scrollTop / range)) : 0;
      handle.style.transform = `translateY(${progress * travel}px)`;
      const value = Math.round(progress * 100);
      if (value !== reportedValue) {
        reportedValue = value;
        rail.setAttribute('aria-valuenow', String(value));
      }
    };
    const syncScroll = () => {
      if (!drag) paint(viewport.scrollTop);
    };
    const moveDrag = (y: number) => {
      if (!drag) return;
      drag.y = y;
      const target = scrollTopForDrag(drag.startScrollTop, y - drag.startY, range, travel);
      viewport.scrollTop = target === range ? contentHeight : target;
      paint(target);
    };
    const stopDrag = () => {
      drag = null;
      handle.removeAttribute('data-dragging');
      syncScroll();
    };
    const measure = () => {
      const { clientHeight, scrollHeight } = viewport;
      const nextRange = Math.max(0, scrollHeight - clientHeight);
      rail.hidden = nextRange === 0;
      const { height, top } = rail.getBoundingClientRect();
      const nextThumbHeight = thumbSize(height, nextRange);
      const changed = nextRange !== range || nextThumbHeight !== thumbHeight || height - nextThumbHeight !== travel || top !== trackTop;
      contentHeight = scrollHeight;
      range = nextRange;
      thumbHeight = nextThumbHeight;
      travel = height - thumbHeight;
      trackTop = top;
      handle.style.height = `${thumbHeight}px`;
      if (drag && rail.hidden) {
        const { pointerId } = drag;
        stopDrag();
        if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      } else if (drag && changed) {
        drag.startY = top + drag.grip * thumbHeight;
        drag.startScrollTop = 0;
        moveDrag(drag.y);
      } else {
        syncScroll();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0 || drag) return;
      event.preventDefault();
      const thumbTop = handle.getBoundingClientRect().top;
      if (event.target !== handle) {
        viewport.scrollTop += (event.clientY < thumbTop ? -1 : 1) * (travel + thumbHeight);
        return;
      }
      handle.setPointerCapture(event.pointerId);
      drag = {
        pointerId: event.pointerId,
        startY: event.clientY,
        startScrollTop: Math.min(range, viewport.scrollTop),
        y: event.clientY,
        grip: (event.clientY - thumbTop) / thumbHeight,
      };
      handle.setAttribute('data-dragging', '');
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerId === drag?.pointerId) moveDrag(event.clientY);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerId !== drag?.pointerId) return;
      moveDrag(event.clientY);
      stopDrag();
    };
    const onCaptureLost = (event: PointerEvent) => {
      if (event.pointerId === drag?.pointerId) stopDrag();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const page = travel + thumbHeight;
      switch (event.key) {
        case 'Home': viewport.scrollTop = 0; break;
        case 'End': viewport.scrollTop = contentHeight; break;
        case 'ArrowUp': viewport.scrollTop -= 40; break;
        case 'ArrowDown': viewport.scrollTop += 40; break;
        case 'PageUp': viewport.scrollTop -= page; break;
        case 'PageDown': viewport.scrollTop += page; break;
        default: return;
      }
      event.preventDefault();
      event.stopPropagation();
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.deltaY || event.ctrlKey) return;
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? viewport.clientHeight : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      viewport.scrollTop += event.deltaY * unit;
    };

    const listeners = new AbortController();
    const { signal } = listeners;
    (scroller ? viewport : document).addEventListener('scroll', syncScroll, { passive: true, signal });
    if (scroller) rail.addEventListener('wheel', onWheel, { passive: false, signal });
    else window.addEventListener('resize', measure, { signal });
    rail.addEventListener('keydown', onKeyDown, { signal });
    rail.addEventListener('pointerdown', onPointerDown, { signal });
    handle.addEventListener('pointermove', onPointerMove, { signal });
    handle.addEventListener('pointerup', onPointerUp, { signal });
    handle.addEventListener('pointercancel', onCaptureLost, { signal });
    handle.addEventListener('lostpointercapture', onCaptureLost, { signal });
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(viewport);
    sizes.observe(body);
    return () => { listeners.abort(); sizes.disconnect(); };
  }, [scroller, content]);

  return <div className={`scroll-rail ${className}`} ref={track} hidden role="scrollbar" tabIndex={0} aria-label={label}
    aria-controls={controls} aria-orientation="vertical" aria-valuenow={0}>
    <div className="scroll-thumb" ref={thumb} />
  </div>;
}
