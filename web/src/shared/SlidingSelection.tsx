import { useCallback, useLayoutEffect, useRef } from 'react';
import type { ComponentPropsWithoutRef } from 'react';
import { reducedMotion, spring } from './motion';
import './slidingSelection.css';

const currentOption = ':scope > :is(button, a):is([aria-pressed="true"], [aria-current]:not([aria-current="false"]))';

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

function layoutBox(option: HTMLElement): Box {
  return { x: option.offsetLeft, y: option.offsetTop, width: option.offsetWidth, height: option.offsetHeight };
}

function sameBox(a: Box, b: Box) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function capsuleStyle({ x, y, width, height }: Box) {
  return { translate: `${x}px ${y}px`, width: `${width}px`, height: `${height}px` };
}

function reveal(track: HTMLDivElement, box: Box) {
  const { scrollPaddingLeft, scrollPaddingRight } = getComputedStyle(track);
  const start = box.x - (parseFloat(scrollPaddingLeft) || 0);
  const end = box.x + box.width + (parseFloat(scrollPaddingRight) || 0) - track.clientWidth;
  if (start < track.scrollLeft) track.scrollLeft = start;
  else if (end > track.scrollLeft) track.scrollLeft = end;
}

interface Placement {
  option: HTMLElement;
  box: Box;
  count: number;
  trackWidth: number;
  trackHeight: number;
}

export function SlidingSelection({ className, children, scrollSelection = false, ...props }: ComponentPropsWithoutRef<'div'> & { scrollSelection?: boolean }) {
  const track = useRef<HTMLDivElement>(null);
  const capsule = useRef<HTMLSpanElement>(null);
  const previous = useRef<Placement | null>(null);
  const animation = useRef<Animation | null>(null);

  const place = useCallback((slide: boolean, settle = false) => {
    const container = track.current!;
    const indicator = capsule.current!;
    const option = container.querySelector<HTMLElement>(currentOption);
    const last = previous.current;
    const box = option && layoutBox(option);
    if (!option || !box?.width || !box.height) {
      indicator.hidden = true;
      previous.current = null;
      animation.current?.cancel();
      animation.current = null;
      return;
    }

    const count = container.childElementCount;
    const trackWidth = container.clientWidth;
    const trackHeight = container.clientHeight;
    const sameLayout = last && last.count === count && last.trackWidth === trackWidth && last.trackHeight === trackHeight;
    if (sameLayout && last.option === option && sameBox(last.box, box)) {
      if (settle) {
        animation.current?.cancel();
        animation.current = null;
      }
      return;
    }

    const next = capsuleStyle(box);
    if (slide && sameLayout && last.option !== option && last.option.parentElement === container &&
      sameBox(last.box, layoutBox(last.option)) && !sameBox(last.box, box) && !reducedMotion()) {
      const running = animation.current?.playState === 'running';
      const style = running ? getComputedStyle(indicator) : capsuleStyle(last.box);
      const from = { translate: style.translate, width: style.width, height: style.height };
      animation.current?.cancel();
      animation.current = indicator.animate([from, next], { duration: 200, easing: spring('smooth').easing });
    } else {
      animation.current?.cancel();
      animation.current = null;
    }
    Object.assign(indicator.style, next);
    indicator.hidden = false;
    previous.current = { option, box, count, trackWidth, trackHeight };
    if (scrollSelection) reveal(container, box);
  }, [scrollSelection]);

  useLayoutEffect(() => {
    const container = track.current!;
    const resize = new ResizeObserver(() => place(false));
    const observeOptions = () => {
      resize.disconnect();
      resize.observe(container);
      for (const option of container.children) {
        if (option !== capsule.current) resize.observe(option, { box: 'border-box' });
      }
    };
    const options = new MutationObserver(() => {
      observeOptions();
      place(false);
    });
    observeOptions();
    options.observe(container, { childList: true });
    const settle = () => place(false, true);
    window.addEventListener('resize', settle);
    return () => {
      resize.disconnect();
      options.disconnect();
      window.removeEventListener('resize', settle);
      animation.current?.cancel();
    };
  }, [place]);

  useLayoutEffect(() => place(true));

  return <div {...props} className={className ? `sliding-selection ${className}` : 'sliding-selection'} ref={track}>
    <span className="sliding-capsule" ref={capsule} aria-hidden="true" hidden />
    {children}
  </div>;
}
