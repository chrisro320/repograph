import type { ReactNode } from 'react';
import { ResizeHandle } from '../design/ui';
import './atlas.css';

/** Both collections keep the same width, including the reader's previous gallery preference. */
export function AtlasDirectory({ open, action, children }: { open: boolean; action?: ReactNode; children: ReactNode }) {
  return <aside id="atlas-directory" className="atlas-directory" hidden={!open} aria-label="圖鑑目錄">
    {open && <ResizeHandle property="--atlas-width" storageKey="repograph.gallery.rail-width" min={180} max={480} reserve={560} label="調整圖鑑目錄寬度" />}
    <header className="atlas-directory-heading"><h2>圖鑑目錄</h2>{action}</header>
    {children}
  </aside>;
}
