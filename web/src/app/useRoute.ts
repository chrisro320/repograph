import { useSyncExternalStore } from 'react';
import { parseHash } from '../routes';

function subscribe(update: () => void) {
  window.addEventListener('hashchange', update);
  return () => window.removeEventListener('hashchange', update);
}
const snapshot = () => window.location.hash;
export const useRoute = () => parseHash(useSyncExternalStore(subscribe, snapshot));
