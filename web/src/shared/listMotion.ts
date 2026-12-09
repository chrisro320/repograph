import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';
import { layoutBox, spring } from '../design/motion';
import type { Box } from '../design/motion';

const largestList = 600;

function translation(element: HTMLElement) {
  const [x = '0', y = '0'] = getComputedStyle(element).translate.split(' ');
  return { x: parseFloat(x) || 0, y: parseFloat(y) || 0 };
}

type Positions = Map<HTMLElement | string, { element: HTMLElement; box: Box }>;

function measure(root: HTMLElement, rows: string, viewport = false) {
  const boxes: Positions = new Map();
  for (const element of root.querySelectorAll<HTMLElement>(rows)) {
    if (element.classList.contains('sliding-capsule')) continue;
    const box = viewport ? element.getBoundingClientRect() : layoutBox(element, root);
    if (box.width || box.height) boxes.set(element.dataset.flip ?? element, { element, box });
  }
  return boxes;
}

function playReflow(last: Positions, now: Positions, enter: boolean, viewport = false) {
  if (now.size > largestList || (!viewport && ![...now.keys()].some(key => last.has(key)))) return;
  const move = spring('snappy'), arrive = enter ? spring('smooth') : null;
  for (const [key, { element, box }] of now) {
    const before = last.get(key);
    if (!before) {
      if (arrive) element.animate([{ opacity: viewport ? .35 : 0, translate: '0 8px' }, { opacity: 1, translate: '0 0' }], { ...arrive, id: 'enter' });
      continue;
    }
    const running = element.getAnimations().find(animation => animation.id === 'reflow');
    const offset = running && (viewport || before.element === element) ? translation(element) : { x: 0, y: 0 };
    const dx = before.box.x + offset.x - box.x, dy = before.box.y + offset.y - box.y;
    if (Math.abs(dx) < .5 && Math.abs(dy) < .5) continue;
    running?.cancel();
    element.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { ...move, id: 'reflow' });
  }
}

export function captureReflow(root: HTMLElement, rows: string) {
  const last = measure(root, rows, true);
  const { top, bottom } = root.getBoundingClientRect();
  for (const [key, { box }] of last) {
    if (box.y + box.height <= top || box.y >= bottom) last.delete(key);
  }
  const width = root.clientWidth;
  return () => {
    if (root.isConnected && root.clientWidth === width) playReflow(last, measure(root, rows, true), true, true);
  };
}

export function useReflow(ref: RefObject<HTMLElement | null>, rows: string | undefined, enter = true) {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || !rows) return;
    let last = measure(root, rows);
    let width = root.clientWidth;
    const sizes = new ResizeObserver(() => {
      last = measure(root, rows);
      width = root.clientWidth;
    });
    const watch = () => {
      sizes.disconnect();
      sizes.observe(root);
      for (const { element } of last.values()) sizes.observe(element);
    };
    const changes = new MutationObserver(records => {
      if (!records.some(record => record.type === 'childList')) return;
      const now = measure(root, rows);
      if (root.clientWidth === width) playReflow(last, now, enter);
      last = now;
      width = root.clientWidth;
      watch();
    });
    watch();
    changes.observe(root, { childList: true, subtree: true });
    return () => {
      changes.disconnect();
      sizes.disconnect();
    };
  }, [ref, rows, enter]);
}
