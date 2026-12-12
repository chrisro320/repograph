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

export function motionEnabled() {
  return document.documentElement.dataset.motion !== 'off';
}

export function setMotionEnabled(enabled: boolean) {
  const root = document.documentElement;
  const next = enabled ? 'on' : 'off';
  const previous = root.dataset.motion;
  if (previous === next) return;
  root.dataset.motion = next;
  if (previous === 'on' && !enabled) {
    for (const animation of document.getAnimations()) {
      if (animation.playState === 'running' && animation.playbackRate && finite(animation)) animation.finish();
    }
  }
}

export function spring(name: SpringName): Timing {
  if (!motionEnabled()) return { duration: 0, easing: 'linear' };
  const style = getComputedStyle(document.documentElement);
  return { easing: style.getPropertyValue(`--spring-${name}`).trim(), duration: cssTime(style.getPropertyValue(`--spring-${name}-time`)) };
}

export function slideMotion() {
  if (!motionEnabled()) return { duration: 0, easing: 'linear' };
  const style = getComputedStyle(document.documentElement);
  return { easing: style.getPropertyValue('--slide-easing').trim(), duration: cssTime(style.getPropertyValue('--slide-time')) };
}

export function switchIn(element: HTMLElement) {
  if (motionEnabled()) switchBoxes(element, spring('smooth'));
}

function switchBoxes(element: HTMLElement, timing: Timing) {
  const style = getComputedStyle(element);
  if (style.display === 'none') return;
  if (style.display === 'contents') {
    for (const child of element.children) {
      if (child instanceof HTMLElement) switchBoxes(child, timing);
    }
    return;
  }
  const running = element.getAnimations().filter(animation => animation.id === 'switch');
  const start = running.length ? style.opacity : '.35';
  for (const animation of running) animation.cancel();
  element.animate([{ opacity: start }, { opacity: 1 }], { ...timing, id: 'switch' });
}

export function useSwitchMotion(ref: RefObject<HTMLElement | null>, key: unknown) {
  const shown = useRef(key);
  useLayoutEffect(() => {
    if (Object.is(shown.current, key)) return;
    shown.current = key;
    if (ref.current) switchIn(ref.current);
  }, [ref, key]);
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
    if (!motionEnabled() || node.isConnected || !parent?.isConnected) return;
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
    if (motionEnabled()) enter(node);
    return () => {
      if (ref?.current === node) ref.current = null;
      if (motionEnabled() && node.isConnected && (!shouldLeave || shouldLeave())) leave(node, node.parentNode, node.nextSibling, snapshot(node));
    };
  }, [ref, shouldLeave]);
}
