import { useLayoutEffect, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';

export type Theme = 'paper' | 'stone';
export type Skin = 'solid' | 'satin' | 'glass' | 'smoked' | 'crystal';
const media = window.matchMedia('(prefers-color-scheme: dark)');
const themeKey = 'repograph.theme';
const skinKey = 'repograph.skin';
export const themeNames: Record<Theme, string> = { paper: '暖紙', stone: '深石' };
export const skinNames: Record<Skin, string> = { solid: '實色', satin: '緞面', glass: '毛玻璃', smoked: '煙燻玻璃', crystal: '水晶' };
const skins = Object.keys(skinNames) as Skin[];
const translucent: ReadonlySet<Skin> = new Set(['glass', 'smoked', 'crystal']);

function stored<T extends string>(key: string, values: readonly T[]): T | null {
  try {
    const value = localStorage.getItem(key);
    return values.find(candidate => candidate === value) ?? null;
  } catch { return null; }
}

let appearance = { choice: stored<Theme>(themeKey, ['paper', 'stone']), dark: media.matches, skin: stored<Skin>(skinKey, skins) ?? 'solid' };
const listeners = new Set<() => void>();
function update(next: Partial<typeof appearance>) {
  appearance = { ...appearance, ...next };
  listeners.forEach(listener => listener());
}
media.addEventListener('change', event => update({ dark: event.matches }));
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => appearance;

function persist(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch {}
}
function transition(apply: () => void) {
  if (typeof document.startViewTransition !== 'function') { apply(); return; }
  document.startViewTransition(() => flushSync(apply));
}
export function chooseTheme(next: Theme) {
  persist(themeKey, next);
  transition(() => update({ choice: next }));
}
export function chooseSkin(next: Skin) {
  persist(skinKey, next);
  transition(() => update({ skin: next }));
}

export function useAppearance() {
  const { choice, dark, skin } = useSyncExternalStore(subscribe, snapshot);
  const theme: Theme = choice ?? (dark ? 'stone' : 'paper');
  return { theme, skin };
}

export function useTheme() {
  const { theme, skin } = useAppearance();
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (root.dataset.theme === theme && root.dataset.skin === skin) return;
    root.setAttribute('data-theme-switching', '');
    root.dataset.theme = theme;
    root.dataset.skin = skin;
    root.toggleAttribute('data-translucent', translucent.has(skin));
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => root.removeAttribute('data-theme-switching')); });
    return () => {
      cancelAnimationFrame(frame);
      root.removeAttribute('data-theme-switching');
    };
  }, [theme, skin]);
  return { theme, skin, toggle: () => chooseTheme(theme === 'paper' ? 'stone' : 'paper') };
}
