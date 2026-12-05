import type { ReactNode } from 'react';
import { ResizeHandle } from '../design/ui';
import './atlas.css';

export function AtlasDirectory({ id, open, action, children }: { id: string; open: boolean; action?: ReactNode; children: ReactNode }) {
  return <aside id={id} className="atlas-directory" hidden={!open} aria-label="圖鑑目錄">
    {open && <ResizeHandle property="--atlas-width" storageKey="repograph.gallery.rail-width" min={180} max={480} reserve={560} label="調整圖鑑目錄寬度" />}
    <header className="atlas-directory-heading"><h2>圖鑑目錄</h2>{action}</header>
    {children}
  </aside>;
}
