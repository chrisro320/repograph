import { useEffect, useRef } from 'react';

export const hoverIntentDelay = 80;

export function useHoverIntent(selector: string, prepare: (target: HTMLElement) => void, delay = hoverIntentDelay) {
  const latest = useRef(prepare);
  latest.current = prepare;
  useEffect(() => {
    let aimed: HTMLElement | null = null;
    let timer = 0;
    const cancel = () => {
      window.clearTimeout(timer);
      timer = 0;
      aimed = null;
    };
    const aim = (target: EventTarget | null) => {
      const element = target instanceof Element ? target.closest<HTMLElement>(selector) : null;
      if (element === aimed) return;
      cancel();
      if (!element) return;
      aimed = element;
      timer = window.setTimeout(() => {
        timer = 0;
        if (element.isConnected) latest.current(element);
      }, delay);
    };
    const over = (event: PointerEvent) => { if (event.pointerType !== 'touch') aim(event.target); };
    const out = (event: PointerEvent) => {
      if (aimed && !(event.relatedTarget instanceof Node && aimed.contains(event.relatedTarget))) cancel();
    };
    const focus = (event: FocusEvent) => aim(event.target);
    document.addEventListener('pointerover', over);
    document.addEventListener('pointerout', out);
    document.addEventListener('focusin', focus);
    return () => {
      cancel();
      document.removeEventListener('pointerover', over);
      document.removeEventListener('pointerout', out);
      document.removeEventListener('focusin', focus);
    };
  }, [selector, delay]);
}
