import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent, RefObject } from 'react';
import { FileText, Folder } from 'lucide-react';
import type { DocSummary } from '@contract';
import { useRead } from '../../api/hooks';
import { t } from '../../i18n';
import { href } from '../../routes';
import { useCategoryPreviewLayer } from '../../shared/CategoryPreviewPopover';
import type { MaturityKey } from '../../shared/documentMaturity';
import { docPageQuery, shelfCount, shelfKey } from './groups';
import type { DocSection } from './groups';
import './docDirectoryPreview.css';

interface Target { group: DocSection; key: string; anchor: HTMLElement }
interface ActiveTarget extends Target { maturity: MaturityKey | null; shelf: string; sections: DocSection[] }

export interface DocDirectoryPreviewController {
  active: Target | null;
  enter: (target: Target, event: Pick<PointerEvent, 'pointerType' | 'buttons'>) => void;
  scheduleClose: (delay?: number) => void;
  keepOpen: () => void;
  dismiss: () => void;
  focus: () => void;
  blur: () => void;
}

function directPreviewCount(group: DocSection, maturity: MaturityKey | null) {
  if (!group.scope) return 0;
  const total = shelfCount(group.counts, maturity);
  return group.scope.scope === 'category'
    ? Math.max(0, total - group.children.reduce((sum, child) => sum + shelfCount(child.counts, maturity), 0))
    : total;
}

function previewItems(group: DocSection, maturity: MaturityKey | null, docs: DocSummary[], pending: boolean) {
  const children = group.children.filter(child => shelfCount(child.counts, maturity) > 0);
  const docSlots = children.length ? pending ? 2 : Math.min(2, docs.length) : 4;
  return { children: children.slice(0, 4 - docSlots), docs: docs.slice(0, 4 - Math.min(children.length, 4 - docSlots)) };
}

export function useDocDirectoryPreview(maturity: MaturityKey | null, shelf: string, sections: DocSection[]): DocDirectoryPreviewController {
  const [selected, setSelected] = useState<ActiveTarget | null>(null);
  const active = selected && selected.maturity === maturity && selected.shelf === shelf && selected.sections === sections ? selected : null;
  const activeRef = useRef(active);
  activeRef.current = active;
  const openTimer = useRef(0);
  const closeTimer = useRef(0);
  const focused = useRef(false);
  const clearTimers = useCallback(() => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    openTimer.current = closeTimer.current = 0;
  }, []);
  const dismiss = useCallback(() => {
    clearTimers();
    focused.current = false;
    setSelected(null);
  }, [clearTimers]);
  useEffect(() => clearTimers, [clearTimers]);
  useEffect(() => dismiss(), [dismiss, maturity, shelf, sections]);

  const scheduleClose = useCallback((delay = 220) => {
    clearTimers();
    if (!activeRef.current) return;
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = 0;
      if (!focused.current) setSelected(null);
    }, delay);
  }, [clearTimers]);
  const enter = useCallback((target: Target, event: Pick<PointerEvent, 'pointerType' | 'buttons'>) => {
    if (event.pointerType === 'touch' || event.buttons !== 0) return;
    clearTimers();
    if (!shelfCount(target.group.counts, maturity) || (!target.group.scope && !target.group.children.some(child => shelfCount(child.counts, maturity)))) {
      scheduleClose();
      return;
    }
    if (activeRef.current?.anchor === target.anchor) return;
    openTimer.current = window.setTimeout(() => {
      openTimer.current = 0;
      if (target.anchor.isConnected) setSelected({ ...target, maturity, shelf, sections });
    }, 260);
  }, [clearTimers, scheduleClose, maturity, shelf, sections]);
  const keepOpen = useCallback(() => clearTimers(), [clearTimers]);
  const focus = useCallback(() => { focused.current = true; clearTimers(); }, [clearTimers]);
  const blur = useCallback(() => { focused.current = false; scheduleClose(); }, [scheduleClose]);
  return { active, enter, scheduleClose, keepOpen, dismiss, focus, blur };
}

export function DocDirectoryPreview({ controller, maturity, containerRef }: {
  controller: DocDirectoryPreviewController; maturity: MaturityKey | null; containerRef: RefObject<HTMLElement | null>;
}) {
  const { active, dismiss, keepOpen, scheduleClose, focus, blur } = controller;
  const group = active?.group;
  const directCount = group ? directPreviewCount(group, maturity) : 0;
  const page = useRead('docPage', active && group?.scope && directCount > 0
    ? [docPageQuery(group.scope, { maturity, shelf: active.key, view: null })] : null);
  const docs = page.resource.state === 'ready' ? page.resource.data.docs : [];
  const items = group ? previewItems(group, maturity, docs, directCount > 0 && page.resource.state === 'loading') : null;
  const visible = !!(active && items && (items.children.length || items.docs.length));
  const popupRef = useCategoryPreviewLayer(visible && active ? active.anchor : null, dismiss, containerRef, 'right');

  useEffect(() => {
    const popup = popupRef.current;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss(); };
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!(event.target instanceof Node && popup?.contains(event.target))) dismiss();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [dismiss, popupRef]);

  return <div ref={popupRef} popover="manual" role="region" className="category-preview-popover doc-directory-preview"
    data-doc-directory-preview="" aria-label={group ? t.shared.categoryPreviewPopover.namedPreview(group.label) : undefined}
    onPointerEnter={keepOpen} onPointerLeave={() => scheduleClose(140)} onFocusCapture={focus}
    onBlurCapture={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) blur(); }}>
    {visible && active && group && items && <>
      <header className="category-preview-head"><div className="category-preview-title-row">
        <strong>{group.label}</strong><span className="category-preview-meta">{t.docs.count(shelfCount(group.counts, maturity))}</span>
      </div></header>
      <div className="doc-directory-preview-grid">
        {items.children.map(child => <a key={child.id} className="doc-directory-preview-card" data-doc-preview-category={child.id}
          href={href('docs', { shelf: shelfKey(active.key, child.id), maturity })} onClick={dismiss}>
          <span className="doc-directory-preview-card-meta"><Folder size={16} aria-hidden="true" />{t.docs.count(shelfCount(child.counts, maturity))}</span>
          <strong>{child.label}</strong>
        </a>)}
        {items.docs.map(doc => {
          const excerpt = doc.excerpt.trim();
          return <a key={doc.path} className="doc-directory-preview-card" data-doc-preview-path={doc.path} data-doc-path={doc.path}
            href={href('docs', { path: doc.path, shelf: active.key, maturity })} onClick={dismiss}>
            <span className="doc-directory-preview-card-meta"><FileText size={16} aria-hidden="true" /></span>
            <strong>{doc.title}</strong>
            {excerpt && excerpt !== doc.title.trim() && excerpt !== doc.path && <span className="doc-directory-preview-excerpt">{excerpt}</span>}
          </a>;
        })}
      </div>
    </>}
  </div>;
}
