import { useCallback, useLayoutEffect, useRef } from 'react';
import type { ComponentPropsWithoutRef, KeyboardEvent, MouseEvent, Ref } from 'react';
import { useReflow } from './listMotion';
import { nextTabIndex } from './tablist';
import { layoutBox, slideMotion, spring } from '../design/motion';
import type { Box } from '../design/motion';

const selectedState = ':is([aria-pressed="true"], [aria-current]:not([aria-current="false"]), [aria-selected="true"], [data-row-selected], [data-selected], :has(> [aria-current]:not([aria-current="false"])), .select-row-host[aria-current]:not([aria-current="false"]) > *)';
const selectionAttributes = ['aria-pressed', 'aria-current', 'aria-selected', 'data-row-selected', 'data-selected'];
const confirmationLimit = 3000;
const handoffs = new Map<string, DOMRect>();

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
}

interface Choice {
  option: HTMLElement;
  passed: Set<HTMLElement>;
  timer: number;
}

type Look = 'row' | 'chip' | 'underline' | 'ring';

function transformedBox(element: HTMLElement, track: HTMLElement): Box {
  const box = layoutBox(element, track);
  const { m41, m42 } = new DOMMatrixReadOnly(getComputedStyle(element).transform);
  return { ...box, x: box.x + m41, y: box.y + m42 };
}

function halt(animations: Animation[]) {
  for (const running of animations) running.cancel();
  animations.length = 0;
}

type SlidingSelectionProps = ComponentPropsWithoutRef<'div'> & {
  as?: 'div' | 'nav';
  look?: Look;
  options?: string;
  reflow?: string;
  measure?: 'layout' | 'transform';
  scrollSelection?: boolean;
  continuity?: string;
  ref?: Ref<HTMLDivElement>;
};

export function SlidingSelection({ as: Track = 'div', look = 'row', options, reflow, measure = 'layout', className, children, scrollSelection = false, continuity, onClick, onKeyDown, ref,
  ...props }: SlidingSelectionProps) {
  const track = useRef<HTMLElement | null>(null);
  const capsule = useRef<HTMLSpanElement>(null);
  const previous = useRef<Placement | null>(null);
  const animation = useRef<Animation[]>([]);
  const choice = useRef<Choice | null>(null);
  const attach = useCallback((node: HTMLElement | null) => {
    track.current = node;
    if (!node) return;
    const release = typeof ref === 'function' ? ref(node as HTMLDivElement) : undefined;
    if (ref && typeof ref !== 'function') ref.current = node as HTMLDivElement;
    return () => {
      track.current = null;
      if (typeof ref !== 'function') {
        if (ref) ref.current = null;
      } else if (typeof release === 'function') release();
      else ref(null);
    };
  }, [ref]);
  useReflow(track, reflow);
  const boxOf = useCallback((element: HTMLElement) => measure === 'transform' ? transformedBox(element, track.current!) : layoutBox(element, track.current!), [measure]);

  const isOption = useCallback((element: Element | null) => {
    const container = track.current!;
    if (!(element instanceof HTMLElement)) return false;
    if (!options) return element.parentElement === container && element.matches('button, a');
    return element.matches(options) && element.closest('.sliding-selection') === container;
  }, [options]);

  const allOptions = useCallback(() => {
    const container = track.current!;
    const found = options ? container.querySelectorAll<HTMLElement>(options) : container.children;
    return [...found].filter((element): element is HTMLElement => isOption(element));
  }, [isOption, options]);

  const release = useCallback(() => {
    if (choice.current) window.clearTimeout(choice.current.timer);
    choice.current = null;
  }, []);

  const place = useCallback((animate: boolean, settle = false) => {
    const container = track.current!;
    const indicator = capsule.current!;
    const list = allOptions();
    const current = list.find(option => option.matches(selectedState)) ?? null;
    const chosen = choice.current;
    if (chosen && (chosen.option === current || !chosen.option.isConnected || !container.contains(chosen.option) || (current && !chosen.passed.has(current)))) release();
    const option = choice.current?.option ?? current;
    const last = previous.current;
    const handoff = !last && continuity ? handoffs.get(continuity) : undefined;
    if (handoff) handoffs.delete(continuity!);
    const box = option && boxOf(option);
    if (!option || !box?.width || !box.height) {
      indicator.hidden = true;
      previous.current = null;
      halt(animation.current);
      return;
    }

    const count = list.length;
    const trackWidth = container.clientWidth;
    if (last && last.option === option && sameBox(last.box, box) && last.trackWidth === trackWidth) {
      if (settle) {
        halt(animation.current);
      }
      return;
    }

    const next = capsuleStyle(box);
    const steady = !!last && last.trackWidth === trackWidth && (!!options || last.count === count);
    const switched = !!last && last.option !== option && last.option.isConnected && container.contains(last.option) &&
      (!!options || sameBox(last.box, boxOf(last.option)));
    const shifted = !!last && last.option === option && !!reflow;
    const follow = last && last.option === option && !sameBox(last.box, box) ? option.getAnimations().find(running => running.id === 'reflow') : undefined;
    const timing = follow?.effect?.getTiming();
    const motion = timing ? { duration: Number(timing.duration), easing: timing.easing }
      : animate && steady && !sameBox(last!.box, box) ? switched ? slideMotion() : shifted ? spring('snappy') : null : null;
    if (motion) {
      const running = animation.current.some(current => current.playState === 'running');
      const style = running ? getComputedStyle(indicator) : capsuleStyle(last!.box);
      const from = { translate: style.translate, width: style.width, height: style.height };
      halt(animation.current);
      animation.current.push(indicator.animate([{ translate: from.translate }, { translate: next.translate }], motion),
        indicator.animate([{ width: from.width, height: from.height }, { width: next.width, height: next.height }], motion));
      if (follow?.currentTime != null) for (const current of animation.current) current.currentTime = follow.currentTime;
    } else {
      halt(animation.current);
    }
    Object.assign(indicator.style, next);
    indicator.dataset.tone = option.dataset.tone ?? '';
    indicator.hidden = false;
    if (handoff) {
      const landed = indicator.getBoundingClientRect();
      const dx = handoff.left - landed.left, dy = handoff.top - landed.top, dw = handoff.width - landed.width, dh = handoff.height - landed.height;
      if (dx || dy || dw || dh) {
        const motion = slideMotion();
        animation.current.push(indicator.animate([{ translate: `${box.x + dx}px ${box.y + dy}px` }, { translate: next.translate }], motion),
          indicator.animate([{ width: `${box.width + dw}px`, height: `${box.height + dh}px` }, { width: next.width, height: next.height }], motion));
      }
    }
    previous.current = { option, box, count, trackWidth };
    if (scrollSelection) reveal(container, box);
  }, [allOptions, boxOf, continuity, options, reflow, release, scrollSelection]);

  const choose = (event: MouseEvent<HTMLDivElement>) => {
    onClick?.(event);
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const container = track.current!;
    const hit = (event.target as Element).closest<HTMLElement>('a[href], button');
    if (!hit || !container.contains(hit)) return;
    const owner = options && hit.matches('a[href], [data-row-primary]') ? hit.parentElement?.closest(options) ?? null : null;
    const option = isOption(hit) ? hit : isOption(owner) ? owner as HTMLElement : null;
    if (!option || option.matches(`${selectedState}, :disabled, [aria-disabled="true"], [popovertarget]`)) return;
    const passed = new Set(choice.current?.passed);
    const settled = allOptions().find(item => item.matches(selectedState));
    if (settled) passed.add(settled);
    if (choice.current) passed.add(choice.current.option);
    release();
    choice.current = { option, passed, timer: window.setTimeout(() => { choice.current = null; place(true); }, confirmationLimit) };
    place(true);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || props.role !== 'tablist' || event.nativeEvent.isComposing) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const enabled = allOptions().filter(option => option.getAttribute('role') === 'tab' && !option.matches(':disabled, [aria-disabled="true"]'));
    const active = document.activeElement instanceof HTMLElement ? enabled.indexOf(document.activeElement) : -1;
    const next = nextTabIndex(active, enabled.length, event.key, props['aria-orientation'] === 'vertical');
    if (next === null || next === active) return;
    event.preventDefault();
    const target = enabled[next];
    target.focus();
    target.click();
  };

  useLayoutEffect(() => {
    const container = track.current!;
    const resize = new ResizeObserver(() => place(false));
    const observeOptions = () => {
      resize.disconnect();
      resize.observe(container);
      if (measure === 'transform') return;
      for (const option of allOptions()) resize.observe(option, { box: 'border-box' });
    };
    const changes = new MutationObserver(records => {
      if (records.some(record => record.type === 'childList')) observeOptions();
      place(true);
    });
    observeOptions();
    changes.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: selectionAttributes });
    const settle = () => place(false, true);
    window.addEventListener('resize', settle);
    return () => {
      const indicator = capsule.current;
      if (continuity && indicator && !indicator.hidden) {
        handoffs.set(continuity, indicator.getBoundingClientRect());
        queueMicrotask(() => handoffs.delete(continuity));
      }
      resize.disconnect();
      changes.disconnect();
      window.removeEventListener('resize', settle);
      halt(animation.current);
      release();
    };
  }, [allOptions, continuity, measure, place, release]);

  useLayoutEffect(() => place(true));

  return <Track {...props} className={className ? `sliding-selection ${className}` : 'sliding-selection'} data-look={look === 'row' ? undefined : look}
    data-nested={options ? '' : undefined} ref={attach} onClick={choose} onKeyDown={handleKeyDown}>
    <span className="sliding-capsule" ref={capsule} aria-hidden="true" hidden />
    {children}
  </Track>;
}
