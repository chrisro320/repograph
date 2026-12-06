import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { spring } from '../design/motion';
import { ResizeHandle } from '../design/ui';
import './atlas.css';

export function AtlasDirectory({ id, open, action, children }: { id: string; open: boolean; action?: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const shown = useRef(open);
  useLayoutEffect(() => {
    const element = ref.current;
    if (shown.current === open || !element) return;
    shown.current = open;
    if (open && !element.getAnimations().length) element.animate([{ translate: '-100% 0' }, { translate: '0 0' }], spring('smooth'));
  }, [open]);
  return <aside id={id} ref={ref} className="atlas-directory" hidden={!open} aria-label="圖鑑目錄">
    {open && <ResizeHandle property="--atlas-width" storageKey="repograph.gallery.rail-width" min={180} max={480} reserve={560} label="調整圖鑑目錄寬度" />}
    <header className="atlas-directory-heading"><h2>圖鑑目錄</h2>{action}</header>
    {children}
  </aside>;
}
