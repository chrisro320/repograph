import { useLayoutEffect, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { t } from '../i18n';
import { motionEnabled, setMotionEnabled } from './motion';

export type Theme = 'paper' | 'stone';
export type Skin = 'solid' | 'satin' | 'glass' | 'smoked' | 'crystal';
export type Accent = keyof typeof t.settings.accents;
export const defaultAccent: Accent = 'coral';
export const accents = Object.keys(t.settings.accents) as Accent[];
export const motionChoices = ['system', 'on', 'off'] as const;
type Motion = typeof motionChoices[number];
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const motionKey = 'repograph.motion';
const media = window.matchMedia('(prefers-color-scheme: dark)');
const themeKey = 'repograph.theme';
const skinKey = 'repograph.skin';
const accentKey = 'repograph.accent';
export const themeNames: Record<Theme, string> = t.design.themes;
export const skinNames: Record<Skin, string> = t.design.skins;
const skins = Object.keys(skinNames) as Skin[];
const translucent: ReadonlySet<Skin> = new Set(['glass', 'smoked', 'crystal']);

function stored<T extends string>(key: string, values: readonly T[]): T | null {
  try {
    const value = localStorage.getItem(key);
    return values.find(candidate => candidate === value) ?? null;
  } catch { return null; }
}

let appearance = {
  choice: stored<Theme>(themeKey, ['paper', 'stone']),
  dark: media.matches,
  skin: stored<Skin>(skinKey, skins) ?? 'solid',
  accent: stored(accentKey, accents) ?? defaultAccent,
  motion: stored(motionKey, motionChoices) ?? 'system',
};
const listeners = new Set<() => void>();
function update(next: Partial<typeof appearance>) {
  appearance = { ...appearance, ...next };
  listeners.forEach(listener => listener());
}
media.addEventListener('change', event => update({ dark: event.matches }));
function applyMotion(choice: Motion) {
  setMotionEnabled(choice === 'system' ? !reducedMotion.matches : choice === 'on');
}
applyMotion(appearance.motion);
reducedMotion.addEventListener('change', () => applyMotion(appearance.motion));
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => appearance;

function persist(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch {}
}
function transition(apply: () => void) {
  if (!motionEnabled() || typeof document.startViewTransition !== 'function') { apply(); return; }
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
export function chooseAccent(accent: Accent) {
  persist(accentKey, accent);
  update({ accent });
}
export function chooseMotion(motion: Motion) {
  persist(motionKey, motion);
  applyMotion(motion);
  update({ motion });
}

export function useAppearance() {
  const { choice, dark, skin, accent, motion } = useSyncExternalStore(subscribe, snapshot);
  const theme: Theme = choice ?? (dark ? 'stone' : 'paper');
  return { theme, skin, accent, motion };
}

export function useTheme() {
  const { theme, skin, accent } = useAppearance();
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (root.dataset.theme === theme && root.dataset.skin === skin && root.dataset.accent === accent) return;
    root.setAttribute('data-theme-switching', '');
    root.dataset.theme = theme;
    root.dataset.skin = skin;
    root.dataset.accent = accent;
    root.toggleAttribute('data-translucent', translucent.has(skin));
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => root.removeAttribute('data-theme-switching')); });
    return () => {
      cancelAnimationFrame(frame);
      root.removeAttribute('data-theme-switching');
    };
  }, [theme, skin, accent]);
  return { theme, skin, toggle: () => chooseTheme(theme === 'paper' ? 'stone' : 'paper') };
}
