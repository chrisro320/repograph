import { useEffect, useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';

type Theme = 'paper' | 'stone';
const media = window.matchMedia('(prefers-color-scheme: dark)');
const key = 'repograph.theme';
export const themeNames = { paper: '暖紙', stone: '深石' };

export function useTheme() {
  const [choice, setChoice] = useState<Theme | null>(() => {
    try {
      const stored = localStorage.getItem(key);
      return stored === 'paper' || stored === 'stone' ? stored : null;
    } catch { return null; }
  });
  const [dark, setDark] = useState(media.matches);
  useEffect(() => {
    const update = (event: MediaQueryListEvent) => setDark(event.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const theme = choice ?? (dark ? 'stone' : 'paper');
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (root.dataset.theme === theme) return;
    root.setAttribute('data-theme-switching', '');
    root.dataset.theme = theme;
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => root.removeAttribute('data-theme-switching')); });
    return () => {
      cancelAnimationFrame(frame);
      root.removeAttribute('data-theme-switching');
    };
  }, [theme]);
  const toggle = () => {
    const next = theme === 'paper' ? 'stone' : 'paper';
    try { localStorage.setItem(key, next); } catch {}
    if (typeof document.startViewTransition !== 'function') { setChoice(next); return; }
    document.startViewTransition(() => flushSync(() => setChoice(next)));
  };
  return { theme, toggle };
}
