import { useSyncExternalStore } from 'react';
import { parseHash } from '../routes';

function subscribe(update: () => void) {
  window.addEventListener('hashchange', update);
  return () => window.removeEventListener('hashchange', update);
}
const snapshot = () => window.location.hash;
export function useRoute() {
  const hash = useSyncExternalStore(subscribe, snapshot);
  return { hash, ...parseHash(hash) };
}
