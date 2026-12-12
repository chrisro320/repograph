import { startTransition, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { parseHash } from '../routes';
import { watchHistory } from '../shared/sourceHistory';
import type { Place, SourceEntry } from '../shared/sourceHistory';

export function useRoute(project: string) {
  const [entry, setEntry] = useState<SourceEntry>(() => ({ project, hash: window.location.hash }));
  const record = useRef<((place: Place) => void) | null>(null);
  useLayoutEffect(() => {
    if (!project) return;
    const watcher = watchHistory(project, next => startTransition(() => setEntry(next)));
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    record.current = watcher.save;
    return () => { watcher.stop(); record.current = null; window.history.scrollRestoration = previous; };
  }, [project]);
  const save = useCallback((place: Place) => record.current?.(place), []);
  const hash = entry.project === project ? entry.hash : window.location.hash;
  return { hash, ...parseHash(hash), entry: entry.project === project ? entry : null, save };
}
