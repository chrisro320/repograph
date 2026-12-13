import { useEffect } from 'react';

export function useBackgroundRead(pending: boolean, retry: () => void) {
  useEffect(() => {
    if (!pending) return;
    let timer: number | undefined;
    const stop = () => {
      window.clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      stop();
      if (!document.hidden) timer = window.setInterval(retry, 1200);
    };
    const wake = () => {
      if (document.hidden) return;
      retry();
      start();
    };
    const visibilityChanged = () => {
      if (document.hidden) stop();
      else wake();
    };
    start();
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('focus', wake);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('focus', wake);
    };
  }, [pending, retry]);
}
