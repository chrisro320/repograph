import { useEffect } from 'react';

export function useBackgroundRead(pending: boolean, retry: () => void) {
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(retry, 1200);
    return () => window.clearInterval(timer);
  }, [pending, retry]);
}
