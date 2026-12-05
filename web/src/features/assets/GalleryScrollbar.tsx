import { useId, useLayoutEffect, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';

const minThumbHeight = 30;

export function scrollTopForDrag(start: number, dy: number, range: number, travel: number): number {
  const target = travel > 0 ? start + dy * range / travel : start;
  return Math.min(range, Math.max(0, target));
}

export function GalleryScroller({ scroller, children }: { scroller: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const id = useId();
  const frame = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const viewport = scroller.current;
    const host = frame.current;
    const body = content.current;
    const probe = gutter.current;
    const probeContent = probe?.firstElementChild;
    const rail = track.current;
    const handle = thumb.current;
    if (!viewport || !host || !body || !probe || !probeContent || !rail || !handle) return;

    let contentHeight = 0, range = 0, travel = 0, thumbHeight = 0, trackTop = 0;
    let reportedValue = 0;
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
      // At the end let the browser clamp to its actual maximum; DOM heights are rounded.
      viewport.scrollTop = target === range ? contentHeight : target;
      // Paint from the pointer's unrounded target, not the browser's scroll offset.
      paint(target);
    };
    const stopDrag = () => {
      drag = null;
      handle.removeAttribute('data-dragging');
      syncScroll();
    };
    const measure = () => {
      // Preserve the previous thin native gutter, including zero-width overlay scrollbars.
      const gutterWidth = probe.getBoundingClientRect().width - probeContent.getBoundingClientRect().width;
      host.style.setProperty('--gallery-scrollbar-gutter', `${gutterWidth}px`);
      const { clientHeight, scrollHeight } = viewport;
      const { height, top } = viewport.getBoundingClientRect();
      const nextRange = Math.max(0, scrollHeight - clientHeight);
      const nextThumbHeight = nextRange > 0 ? Math.min(height, Math.max(minThumbHeight, height * clientHeight / scrollHeight)) : 0;
      const changed = nextRange !== range || nextThumbHeight !== thumbHeight || height - nextThumbHeight !== travel || top !== trackTop;
      contentHeight = scrollHeight;
      range = nextRange;
      thumbHeight = nextThumbHeight;
      travel = height - thumbHeight;
      trackTop = top;
      rail.hidden = range === 0;
      handle.style.height = `${thumbHeight}px`;
      if (drag && rail.hidden) {
        const { pointerId } = drag;
        stopDrag();
        if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      } else if (drag && changed) {
        // Rebase to the resized track without changing the point held on the thumb.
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
        viewport.scrollTop += (event.clientY < thumbTop ? -1 : 1) * viewport.clientHeight;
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

    const listeners = new AbortController();
    const { signal } = listeners;
    viewport.addEventListener('scroll', syncScroll, { passive: true, signal });
    rail.addEventListener('pointerdown', onPointerDown, { signal });
    handle.addEventListener('pointermove', onPointerMove, { signal });
    handle.addEventListener('pointerup', onPointerUp, { signal });
    handle.addEventListener('pointercancel', onCaptureLost, { signal });
    handle.addEventListener('lostpointercapture', onCaptureLost, { signal });
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(viewport);
    sizes.observe(body);
    sizes.observe(probe);
    return () => { listeners.abort(); sizes.disconnect(); };
  }, [scroller]);

  return <div className="gallery-scroll-frame" ref={frame}>
    <div id={id} className="gallery-scroller" ref={scroller} tabIndex={0} aria-label="資產圖版">
      <div className="gallery-scroll-content" ref={content}>{children}</div>
    </div>
    <div className="gallery-scroll-gutter" ref={gutter} aria-hidden="true"><div /></div>
    <div className="gallery-scrollbar" ref={track} hidden role="scrollbar" aria-label="資產圖版捲軸"
      aria-controls={id} aria-orientation="vertical" aria-valuenow={0}>
      <div className="gallery-scroll-thumb" ref={thumb} />
    </div>
  </div>;
}
