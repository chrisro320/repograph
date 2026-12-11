import { useLayoutEffect, useRef } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { spring } from '../design/motion';
import { ResizeHandle } from '../design/ui';
import { number } from './format';
import { TreePicker } from './TreePicker';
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

type DirectorySearchProps = Pick<ComponentProps<typeof TreePicker>, 'label' | 'nodes' | 'maxLeaf' | 'value' | 'filter' | 'clearLabel' | 'onCreate' | 'onChange'>;

export function AtlasDirectorySearch(props: DirectorySearchProps) {
  return <div className="atlas-directory-search"><TreePicker {...props} inlineSearch /></div>;
}

export function AtlasDirectoryDisclosure({ label, expanded, onToggle }: { label: string; expanded: boolean; onToggle: () => void }) {
  return <button type="button" className="atlas-directory-disclosure" aria-expanded={expanded}
    aria-label={`${expanded ? '收合' : '展開'} ${label}`} onClick={onToggle}>
    <ChevronRight size={14} aria-hidden="true" className="disclosure" data-open={expanded || undefined} />
  </button>;
}

export function AtlasDirectoryCount({ count, title }: { count: number; title?: string }) {
  return <span className="atlas-directory-count" data-zero-count={count === 0 || undefined} title={title}>{number.format(count)}</span>;
}
