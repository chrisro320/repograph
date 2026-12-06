import { useCallback, useLayoutEffect, useRef } from 'react';
import type { ComponentPropsWithoutRef, MouseEvent } from 'react';
import { slideMotion } from './motion';

const optionSelector = ':scope > :is(button, a)';
const selectedState = ':is([aria-pressed="true"], [aria-current]:not([aria-current="false"]), [data-row-selected])';
const confirmationLimit = 3000;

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

function reveal(track: HTMLElement, box: Box) {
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

interface Choice {
  option: HTMLElement;
  passed: Set<HTMLElement>;
  timer: number;
}

type Look = 'row' | 'chip' | 'underline';

type SlidingSelectionProps = ComponentPropsWithoutRef<'div'> & { as?: 'div' | 'nav'; look?: Look; scrollSelection?: boolean };

export function SlidingSelection({ as: Track = 'div', look = 'row', className, children, scrollSelection = false, onClick, ...props }: SlidingSelectionProps) {
  const track = useRef<HTMLElement | null>(null);
  const capsule = useRef<HTMLSpanElement>(null);
  const previous = useRef<Placement | null>(null);
  const animation = useRef<Animation | null>(null);
  const choice = useRef<Choice | null>(null);
  const attach = useCallback((node: HTMLElement | null) => { track.current = node; }, []);

  const release = useCallback(() => {
    if (choice.current) window.clearTimeout(choice.current.timer);
    choice.current = null;
  }, []);

  const place = useCallback((slide: boolean, settle = false) => {
    const container = track.current!;
    const indicator = capsule.current!;
    const current = container.querySelector<HTMLElement>(`${optionSelector}${selectedState}`);
    const chosen = choice.current;
    if (chosen && (chosen.option === current || chosen.option.parentElement !== container || (current && !chosen.passed.has(current)))) release();
    const option = choice.current?.option ?? current;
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
      sameBox(last.box, layoutBox(last.option)) && !sameBox(last.box, box)) {
      const running = animation.current?.playState === 'running';
      const style = running ? getComputedStyle(indicator) : capsuleStyle(last.box);
      const from = { translate: style.translate, width: style.width, height: style.height };
      animation.current?.cancel();
      animation.current = indicator.animate([from, next], slideMotion());
    } else {
      animation.current?.cancel();
      animation.current = null;
    }
    Object.assign(indicator.style, next);
    indicator.hidden = false;
    previous.current = { option, box, count, trackWidth, trackHeight };
    if (scrollSelection) reveal(container, box);
  }, [release, scrollSelection]);

  const choose = (event: MouseEvent<HTMLDivElement>) => {
    onClick?.(event);
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const container = track.current!;
    const option = (event.target as Element).closest<HTMLElement>('button, a');
    if (!option || option.parentElement !== container || option.matches(`${selectedState}, :disabled, [aria-disabled="true"], [popovertarget]`)) return;
    const passed = new Set(choice.current?.passed);
    const settled = container.querySelector<HTMLElement>(`${optionSelector}${selectedState}`);
    if (settled) passed.add(settled);
    if (choice.current) passed.add(choice.current.option);
    release();
    choice.current = { option, passed, timer: window.setTimeout(() => { choice.current = null; place(true); }, confirmationLimit) };
    place(true);
  };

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
      release();
    };
  }, [place, release]);

  useLayoutEffect(() => place(true));

  return <Track {...props} className={className ? `sliding-selection ${className}` : 'sliding-selection'} data-look={look === 'row' ? undefined : look}
    ref={attach} onClick={choose}>
    <span className="sliding-capsule" ref={capsule} aria-hidden="true" hidden />
    {children}
  </Track>;
}
