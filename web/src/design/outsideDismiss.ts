import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

const interactive = [
  'a[href]', 'button', 'input', 'select', 'textarea', 'label', 'summary', 'video[controls]', 'audio', '[contenteditable]:not([contenteditable="false"])',
  '[draggable="true"]', '[data-pointer-source]', '[role="button"]', '[role="link"]', '[role="menuitem"]', '[role="option"]',
  '[role="tab"]', '[role="treeitem"]', '[role="checkbox"]', '[role="radio"]', '[role="switch"]', '[role="slider"]', '[role="separator"]', '[role="scrollbar"]',
].join(', ');
const overlay = 'dialog, [popover], [role="menu"], [role="listbox"], [data-overlay]';
const travel = 6;

interface Entry { order: number; region: () => Element | null; dismiss: () => void }

const entries = new Set<Entry>();
let press: { x: number; y: number } | null = null;
let mounted = 0;

function onScrollbar(event: PointerEvent) {
  const target = event.target;
  return target instanceof Element && (event.offsetX >= target.clientWidth && target.scrollHeight > target.clientHeight
    || event.offsetY >= target.clientHeight && target.scrollWidth > target.clientWidth);
}

function pressed(event: PointerEvent) {
  const plain = event.isPrimary && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
  press = plain && !onScrollbar(event) && !document.querySelector('[role="menu"], :popover-open') ? { x: event.clientX, y: event.clientY } : null;
}

function clicked(event: MouseEvent) {
  const start = press;
  press = null;
  if (!start || event.detail === 0 || event.defaultPrevented) return;
  if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > travel) return;
  const target = event.target;
  if (!(target instanceof Element) || !target.isConnected || target.closest(interactive) || target.closest(overlay)) return;
  if (!document.getSelection()?.isCollapsed) return;
  let top: { entry: Entry; region: Element; layer: number } | null = null;
  for (const entry of entries) {
    const region = entry.region();
    if (!region) continue;
    const layer = region.matches('[data-overlay]') ? 1 : 0;
    if (!top || layer > top.layer || layer === top.layer && entry.order > top.entry.order) top = { entry, region, layer };
  }
  if (!top || top.region.contains(target)) return;
  top.entry.dismiss();
}

export function focusInOverlay() {
  return !!document.activeElement?.closest('[data-overlay]');
}

export interface FocusOrigin { element: HTMLElement; visible: boolean }

export function focusOrigin(element: Element | null | undefined): FocusOrigin | null {
  if (!(element instanceof HTMLElement)) return null;
  return { element, visible: !!document.activeElement?.matches(':focus-visible') };
}

export function returnFocus(origin: FocusOrigin | null | undefined, element: HTMLElement | null | undefined = origin?.element) {
  if (!origin || !element?.isConnected) return false;
  const options: FocusOptions & { focusVisible?: boolean } = { preventScroll: true, focusVisible: origin.visible };
  if (document.activeElement === element && element.matches(':focus-visible') !== origin.visible) element.blur();
  element.focus(options);
  return document.activeElement === element;
}

export function useOutsideDismiss(ref: RefObject<HTMLElement | null>, dismiss: (() => void) | undefined) {
  const [order] = useState(() => ++mounted);
  const latest = useRef(dismiss);
  latest.current = dismiss;
  const enabled = !!dismiss;
  useEffect(() => {
    if (!enabled) return;
    const entry: Entry = {
      order,
      region: () => ref.current?.closest('.panel, [data-overlay]') ?? ref.current?.parentElement ?? null,
      dismiss: () => latest.current?.(),
    };
    if (!entries.size) {
      document.addEventListener('pointerdown', pressed, true);
      document.addEventListener('click', clicked);
    }
    entries.add(entry);
    return () => {
      entries.delete(entry);
      if (entries.size) return;
      document.removeEventListener('pointerdown', pressed, true);
      document.removeEventListener('click', clicked);
      press = null;
    };
  }, [ref, enabled, order]);
}
