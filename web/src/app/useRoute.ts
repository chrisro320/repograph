import { startTransition, useEffect, useState } from 'react';
import { parseHash } from '../routes';

export function useRoute() {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const update = () => startTransition(() => setHash(window.location.hash));
    window.addEventListener('hashchange', update);
    update();
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return { hash, ...parseHash(hash) };
}
