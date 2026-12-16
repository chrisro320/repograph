import { useEffectEvent, useLayoutEffect } from 'react';
import type { RefObject } from 'react';

export function useBlankCommit(root: RefObject<HTMLElement | null>, enabled: boolean, commit: () => void) {
  const finish = useEffectEvent(commit);
  useLayoutEffect(() => {
    if (!enabled) return;
    function outside(event: PointerEvent) {
      const target = event.target;
      if (event.button !== 0 || event.defaultPrevented || !(target instanceof Element) || !root.current || root.current.contains(target)) return;
      if (target.closest('a, button, input, textarea, select, label, summary, [contenteditable="true"], [role="button"], [role="menuitem"], [role="treeitem"], [role="option"], [role="tab"]')) return;
      event.preventDefault();
      finish();
    }
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  }, [enabled, root]);
}
