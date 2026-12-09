import { useCallback, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';

export type SpringName = 'snappy' | 'smooth' | 'bouncy';

export interface Timing {
  easing: string;
  duration: number;
}

export function cssTime(value: string) {
  const text = value.trim();
  return parseFloat(text) * (text.endsWith('ms') ? 1 : 1000);
}

export function spring(name: SpringName): Timing {
  const style = getComputedStyle(document.documentElement);
  return { easing: style.getPropertyValue(`--spring-${name}`).trim(), duration: cssTime(style.getPropertyValue(`--spring-${name}-time`)) };
}

export function slideMotion() {
  const style = getComputedStyle(document.documentElement);
  return { easing: style.getPropertyValue('--slide-easing').trim(), duration: cssTime(style.getPropertyValue('--slide-time')) };
}

export function switchIn(element: HTMLElement, direction = 0, scaled = true) {
  const origin = direction > 0 ? 'right center' : direction < 0 ? 'left center' : 'center top';
  switchBoxes(element, origin, scaled, spring('smooth'));
}

function switchBoxes(element: HTMLElement, transformOrigin: string, scaled: boolean, timing: Timing) {
  const style = getComputedStyle(element);
  if (style.display === 'none') return;
  if (style.display === 'contents') {
    for (const child of element.children) {
      if (child instanceof HTMLElement) switchBoxes(child, transformOrigin, scaled, timing);
    }
    return;
  }
  const running = element.getAnimations().filter(animation => animation.id === 'switch');
  const start = running.length ? { opacity: style.opacity, scale: style.scale }
    : { opacity: '.35', scale: String(scaled ? 1 - Math.min(.03, 24 / Math.max(element.offsetWidth, 1)) : 1) };
  for (const animation of running) animation.cancel();
  element.animate([{ ...start, transformOrigin }, { opacity: 1, scale: 1, transformOrigin }], { ...timing, id: 'switch' });
}

export function useSwitchMotion(ref: RefObject<HTMLElement | null>, key: unknown, order?: number, scaled = true) {
  const shown = useRef({ key, order });
  useLayoutEffect(() => {
    const previous = shown.current;
    if (Object.is(previous.key, key)) return;
    shown.current = { key, order };
    const element = ref.current;
    if (element) switchIn(element, order === undefined || previous.order === undefined ? 0 : Math.sign(order - previous.order), scaled);
  }, [ref, key, order, scaled]);
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function layoutBox(element: HTMLElement, ancestor: HTMLElement): Box {
  let x = 0, y = 0;
  let node: HTMLElement | null = element;
  while (node && node !== ancestor) {
    x += node.offsetLeft;
    y += node.offsetTop;
    const parent = node.offsetParent as HTMLElement | null;
    if (parent && parent !== ancestor) {
      x += parent.clientLeft;
      y += parent.clientTop;
    }
    node = parent && ancestor.contains(parent) ? parent : null;
  }
  return { x, y, width: element.offsetWidth, height: element.offsetHeight };
}

interface Snapshot {
  pin: DOMRect | null;
  width: number;
  height: number;
  scrolled: [Element, number, number][];
}

function snapshot(node: HTMLElement): Snapshot {
  const scrolled: [Element, number, number][] = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
  for (let element: Node | null = node; element; element = walker.nextNode()) {
    const { scrollTop, scrollLeft } = element as Element;
    if (scrollTop || scrollLeft) scrolled.push([element as Element, scrollTop, scrollLeft]);
  }
  const pin = getComputedStyle(node).position === 'fixed' ? node.getBoundingClientRect() : null;
  return { pin, width: node.offsetWidth, height: node.offsetHeight, scrolled };
}

function finite(animation: Animation) {
  return (animation.timeline == null || animation.timeline === document.timeline) && animation.effect?.getComputedTiming().endTime !== Infinity;
}

function leave(node: HTMLElement, parent: Node | null, next: Node | null, saved: Snapshot) {
  queueMicrotask(() => {
    if (node.isConnected || !parent?.isConnected) return;
    for (const element of [node, ...node.querySelectorAll('[id]')]) element.removeAttribute('id');
    node.inert = true;
    node.style.transition = 'none';
    if (saved.pin) {
      const { style } = node;
      style.setProperty('inset', `${saved.pin.top}px auto auto ${saved.pin.left}px`);
      style.setProperty('inline-size', `${saved.width}px`);
      style.setProperty('block-size', `${saved.height}px`);
      style.setProperty('margin', '0');
      style.setProperty('transform', 'none');
      style.setProperty('position-area', 'none');
    }
    if (node instanceof HTMLDialogElement && node.open) node.close();
    parent.insertBefore(node, next?.parentNode === parent ? next : null);
    if (node instanceof HTMLDialogElement || node.hasAttribute('popover')) {
      node.setAttribute('popover', 'manual');
      node.showPopover();
    }
    for (const [element, top, left] of saved.scrolled) {
      element.scrollTop = top;
      element.scrollLeft = left;
    }
    node.removeAttribute('data-entering');
    node.setAttribute('data-leaving', '');
    const running = node.getAnimations({ subtree: true }).filter(finite);
    if (!running.length) { node.remove(); return; }
    void Promise.allSettled(running.map(animation => animation.finished)).then(() => node.remove());
  });
}

function enter(node: HTMLElement) {
  node.setAttribute('data-entering', '');
  const running = node.getAnimations({ subtree: true }).filter(animation => animation instanceof CSSAnimation && finite(animation));
  if (!running.length) { node.removeAttribute('data-entering'); return; }
  void Promise.allSettled(running.map(animation => animation.finished)).then(() => node.removeAttribute('data-entering'));
}

export function usePresenceMotion<T extends HTMLElement>(ref?: RefObject<T | null>, shouldLeave?: () => boolean) {
  return useCallback((node: T | null) => {
    if (!node) return;
    if (ref) ref.current = node;
    enter(node);
    return () => {
      if (ref?.current === node) ref.current = null;
      if (node.isConnected && (!shouldLeave || shouldLeave())) leave(node, node.parentNode, node.nextSibling, snapshot(node));
    };
  }, [ref, shouldLeave]);
}
