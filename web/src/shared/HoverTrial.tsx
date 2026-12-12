import { createContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { t } from '../i18n';
import { isTypingTarget } from './shortcuts';
import './hoverTrial.css';

const modes = ['A', 'B', 'C'] as const;
export type HoverMode = typeof modes[number];
export const HoverModeContext = createContext<HoverMode>('A');

function readMode() {
  const value = new URLSearchParams(location.search).get('hover')?.toUpperCase();
  return modes.find(mode => mode === value) ?? 'A';
}

function choose(mode: HoverMode) {
  const url = new URL(location.href);
  url.searchParams.set('hover', mode);
  history.replaceState(history.state, '', url);
  return mode;
}

export function HoverTrial({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState(readMode);
  const [gallery, setGallery] = useState(() => location.hash.startsWith('#/assets'));
  useEffect(() => {
    const sync = () => {
      setGallery(location.hash.startsWith('#/assets'));
      setMode(readMode());
    };
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);
  useEffect(() => {
    if (!gallery) return;
    const compare = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.isComposing ||
        isTypingTarget(event.target) || document.querySelector('dialog[open], .gallery-selection-bar')) return;
      const next = modes.find(key => key === event.key.toUpperCase());
      if (next) setMode(choose(next));
    };
    window.addEventListener('keydown', compare);
    return () => window.removeEventListener('keydown', compare);
  }, [gallery]);
  const labels = t.app.hoverTrial;
  return <HoverModeContext.Provider value={mode}>
    {children}
    {gallery && <div className="hover-trial" role="group" aria-label={labels.title}>
      {modes.map(key => <button key={key} type="button" aria-pressed={key === mode} aria-keyshortcuts={key} onClick={() => setMode(choose(key))}>
        <kbd>{key}</kbd>{labels[key]}
      </button>)}
    </div>}
  </HoverModeContext.Provider>;
}
