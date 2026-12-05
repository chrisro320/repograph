import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

export interface Shown<T> { item: T; key: string; leaving: boolean }
interface Presence<T> { scope: string; signature: string; shown: Shown<T>[] }

const exitMs = 240;

export function usePresence<T>(items: T[] | null, keyOf: (item: T) => string, scope: string): Shown<T>[] {
  const signature = items ? items.map(keyOf).join('\n') : null;
  const [state, setState] = useState<Presence<T>>(() => ({ scope, signature: signature ?? '', shown: (items ?? []).map(item => ({ item, key: keyOf(item), leaving: false })) }));
  let current = state;
  if (state.scope !== scope || (signature !== null && signature !== state.signature)) {
    const next = (items ?? []).map(item => ({ item, key: keyOf(item), leaving: false }));
    const present = new Set(next.map(entry => entry.key));
    const merged: Shown<T>[] = [];
    if (state.scope === scope) {
      let cursor = 0;
      for (const entry of state.shown) {
        if (!present.has(entry.key)) { merged.push({ ...entry, leaving: true }); continue; }
        while (cursor < next.length) {
          const fresh = next[cursor++];
          merged.push(fresh);
          if (fresh.key === entry.key) break;
        }
      }
      merged.push(...next.slice(cursor));
    }
    current = { scope, signature: signature ?? '', shown: state.scope === scope ? merged : next };
    setState(current);
  }
  const leaving = current.shown.some(entry => entry.leaving);
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setState(value => ({ ...value, shown: value.shown.filter(entry => !entry.leaving) })), exitMs);
    return () => window.clearTimeout(timer);
  }, [leaving, current.signature]);
  return current.shown;
}

function spring(name: 'snappy' | 'smooth') {
  const style = getComputedStyle(document.documentElement);
  return { easing: style.getPropertyValue(`--spring-${name}`).trim(), duration: parseFloat(style.getPropertyValue(`--spring-${name}-time`)) };
}

function translateY(element: HTMLElement) {
  const transform = getComputedStyle(element).transform;
  return transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42;
}

export interface Highlight { key: string; top: number; height: number; glide: boolean }

export function useListMotion(list: RefObject<HTMLElement | null>, scope: string, selectedKey: string) {
  const tops = useRef<{ scope: string; positions: Map<string, number> }>({ scope, positions: new Map() });
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  useLayoutEffect(() => {
    const root = list.current;
    const memory = tops.current;
    if (!root) { memory.positions = new Map(); return; }
    const settled = memory.scope === scope && memory.positions.size > 0;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const move = spring('snappy'), enter = spring('smooth');
    const positions = new Map<string, number>();
    for (const row of root.querySelectorAll<HTMLElement>(':scope > li[data-key]')) {
      const key = row.dataset.key!;
      const top = row.offsetTop;
      positions.set(key, top);
      if (!settled || still) continue;
      const before = memory.positions.get(key);
      if (before === undefined) {
        row.animate([{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], enter);
        continue;
      }
      if (before === top) continue;
      const running = row.getAnimations().find(animation => animation.id === 'reflow');
      const delta = before + (running ? translateY(row) : 0) - top;
      if (Math.abs(delta) < .5) continue;
      running?.cancel();
      row.animate([{ transform: `translateY(${delta}px)` }, { transform: 'none' }], { ...move, id: 'reflow' });
    }
    tops.current = { scope, positions };
    const selected = selectedKey ? root.querySelector<HTMLElement>(`:scope > li[data-key="${CSS.escape(selectedKey)}"]`) : null;
    const departing = selected ? [...root.querySelectorAll<HTMLElement>(':scope > li[data-leaving]')].filter(row => row !== selected && row.offsetTop < selected.offsetTop) : [];
    setHighlight(previous => {
      if (!selected) return null;
      const top = departing.reduce((settledTop, row) => settledTop - row.offsetHeight, selected.offsetTop), height = selected.offsetHeight;
      if (previous && previous.key === selectedKey && previous.top === top && previous.height === height) return previous;
      return { key: selectedKey, top, height, glide: previous?.key === selectedKey && settled && !still };
    });
  });
  return highlight;
}
