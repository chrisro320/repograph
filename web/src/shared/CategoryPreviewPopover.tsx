import { t } from '../i18n';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { Folder, ImageOff } from 'lucide-react';
import type { TaxNode } from '@contract';
import { number } from './format';
import { ContactImage } from './previews';
import { buildCategoryPreview, previewFilename, shouldShowCategoryPreview } from './categoryPreview';
import type { GroupPreviewEntry, PreviewMode } from './categoryPreview';
import './categoryPreview.css';

const openDelay = 260;
const leaveDelay = 220;
const popoverLeaveDelay = 140;
const warmWindow = 350;
const gap = 8;
const margin = 10;

export interface CategoryPreviewTarget {
  node: TaxNode;
  anchor: HTMLElement;
  mode?: PreviewMode;
  heading?: string;
}

export interface CategoryPreviewController {
  active: CategoryPreviewTarget | null;
  enter: (target: CategoryPreviewTarget, event?: Pick<ReactPointerEvent, 'pointerType' | 'buttons'>) => void;
  leave: (anchor?: HTMLElement) => void;
  keepOpen: () => void;
  scheduleClose: () => void;
  dismiss: () => void;
}

export function useCategoryPreview(disabled = false): CategoryPreviewController {
  const [active, setActive] = useState<CategoryPreviewTarget | null>(null);
  const activeRef = useRef<CategoryPreviewTarget | null>(null);
  activeRef.current = active;
  const openTimer = useRef(0);
  const closeTimer = useRef(0);
  const warmUntil = useRef(0);

  const clearTimers = useCallback(() => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    openTimer.current = 0;
    closeTimer.current = 0;
  }, []);

  const dismiss = useCallback(() => {
    clearTimers();
    if (activeRef.current) warmUntil.current = performance.now() + warmWindow;
    setActive(null);
  }, [clearTimers]);

  useEffect(() => {
    if (disabled) dismiss();
  }, [disabled, dismiss]);

  useEffect(() => clearTimers, [clearTimers]);

  const enter = useCallback((target: CategoryPreviewTarget, event?: Pick<ReactPointerEvent, 'pointerType' | 'buttons'>) => {
    if (disabled) return;
    if (event && (event.pointerType === 'touch' || event.buttons !== 0)) return;
    const plan = buildCategoryPreview(target.node, target.mode ?? 'auto');
    clearTimers();
    if (!shouldShowCategoryPreview(plan)) {
      if (activeRef.current) warmUntil.current = performance.now() + warmWindow;
      setActive(null);
      return;
    }
    const current = activeRef.current;
    if (current && current.node.id === target.node.id && current.mode === target.mode && current.anchor === target.anchor) return;
    if (current || performance.now() < warmUntil.current) {
      setActive(target);
      return;
    }
    openTimer.current = window.setTimeout(() => {
      openTimer.current = 0;
      if (target.anchor.isConnected) setActive(target);
    }, openDelay);
  }, [disabled, clearTimers]);

  const leave = useCallback((anchor?: HTMLElement) => {
    window.clearTimeout(openTimer.current);
    openTimer.current = 0;
    if (!activeRef.current) return;
    if (anchor && activeRef.current.anchor !== anchor) return;
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = 0;
      warmUntil.current = performance.now() + warmWindow;
      setActive(null);
    }, leaveDelay);
  }, []);

  const keepOpen = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = 0;
  }, []);

  const scheduleClose = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = 0;
      warmUntil.current = performance.now() + warmWindow;
      setActive(null);
    }, popoverLeaveDelay);
  }, []);

  return useMemo(() => ({ active, enter, leave, keepOpen, scheduleClose, dismiss }), [active, enter, leave, keepOpen, scheduleClose, dismiss]);
}

function laneBounds(anchor: HTMLElement, container?: HTMLElement | null) {
  const rect = anchor.getBoundingClientRect();
  if (container) {
    const box = container.getBoundingClientRect();
    return { rect, left: Math.min(rect.left, box.left), right: Math.max(rect.right, box.right) };
  }
  for (let element = anchor.parentElement; element; element = element.parentElement) {
    const { overflowY } = getComputedStyle(element);
    if (overflowY !== 'auto' && overflowY !== 'scroll') continue;
    const box = element.getBoundingClientRect();
    return { rect, left: Math.min(rect.left, box.left), right: Math.max(rect.right, box.right) };
  }
  return { rect, left: rect.left, right: rect.right };
}

function placePopover(
  popover: HTMLElement,
  anchor: HTMLElement,
  container: HTMLElement | null | undefined,
  preferSide: 'left' | 'right' | 'auto' | 'vertical',
) {
  const { rect, left: laneLeft, right: laneRight } = laneBounds(anchor, container);
  const width = popover.offsetWidth || 304;
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  if (preferSide === 'vertical') {
    const space = Math.max(rect.top, vh - rect.bottom) - margin - gap;
    popover.style.maxBlockSize = `${Math.max(0, Math.floor(space))}px`;
  }
  const height = popover.offsetHeight || 220;
  const maxX = Math.max(margin, vw - margin - width);
  const maxY = Math.max(margin, vh - margin - height);
  const fitsRight = preferSide !== 'vertical' && laneRight + gap + width <= vw - margin;
  const fitsLeft = preferSide !== 'vertical' && laneLeft - gap - width >= margin;

  let side: 'left' | 'right' | 'vertical' = 'vertical';
  if (preferSide === 'right' && fitsRight) side = 'right';
  else if (preferSide === 'left' && fitsLeft) side = 'left';
  else if (fitsLeft && fitsRight) {
    side = vw - laneRight >= laneLeft ? 'right' : 'left';
  } else if (fitsRight) side = 'right';
  else if (fitsLeft) side = 'left';

  let x = margin;
  let y = rect.top - 12;
  if (side === 'right') {
    x = laneRight + gap;
  } else if (side === 'left') {
    x = laneLeft - gap - width;
  } else {
    x = (rect.left + rect.right - width) / 2;
    const below = rect.bottom + gap;
    const above = rect.top - gap - height;
    y = below + height <= vh - margin ? below : above >= margin ? above : below;
  }

  const snap = (value: number, max: number) => `${Math.round(Math.max(margin, Math.min(value, max)) * devicePixelRatio) / devicePixelRatio}px`;
  popover.style.left = snap(x, maxX);
  popover.style.top = snap(y, maxY);
  popover.dataset.side = side;
}

export function useCategoryPreviewLayer(
  anchor: HTMLElement | null,
  dismiss: () => void,
  containerRef: RefObject<HTMLElement | null> | undefined,
  preferSide: 'left' | 'right' | 'auto' | 'vertical',
) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const popup = ref.current;
    return () => {
      if (!popup?.matches(':popover-open')) return;
      popup.hidePopover();
      dismiss();
    };
  }, [dismiss]);
  useLayoutEffect(() => {
    const popup = ref.current;
    if (!popup) return;
    if (!anchor) {
      if (popup.matches(':popover-open')) popup.hidePopover();
      return;
    }
    const reposition = (event?: Event) => {
      if (event && event.target instanceof Node && popup.contains(event.target)) return;
      if (!anchor.isConnected || !anchor.getClientRects().length) {
        dismiss();
        return;
      }
      if (preferSide === 'vertical' && event?.type === 'scroll') {
        const rect = anchor.getBoundingClientRect();
        if (rect.bottom <= 0 || rect.top >= window.innerHeight) {
          dismiss();
          return;
        }
      }
      if (!popup.matches(':popover-open')) popup.showPopover();
      placePopover(popup, anchor, containerRef?.current, preferSide);
    };
    popup.toggleAttribute('data-moving', popup.matches(':popover-open'));
    reposition();
    const observer = new ResizeObserver(() => reposition());
    observer.observe(popup);
    observer.observe(anchor);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [anchor, containerRef, preferSide, dismiss]);
  return ref;
}

export function CategoryPreviewPopover({
  controller,
  containerRef,
  preferSide = 'auto',
  onSelect,
}: {
  controller: CategoryPreviewController;
  containerRef?: RefObject<HTMLElement | null>;
  preferSide?: 'left' | 'right' | 'auto';
  onSelect?: (entry: GroupPreviewEntry) => void;
}) {
  const { active, keepOpen, scheduleClose, dismiss } = controller;
  const scrollRef = useRef<HTMLDivElement>(null);
  const plan = useMemo(() => active ? buildCategoryPreview(active.node, active.mode ?? 'auto') : null, [active]);
  const visible = !!(active && plan && shouldShowCategoryPreview(plan));
  const planKey = active ? `${active.node.id}:${active.mode ?? 'auto'}` : '';
  const popoverRef = useCategoryPreviewLayer(visible && active ? active.anchor : null, dismiss, containerRef, preferSide);

  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [planKey]);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [visible, dismiss]);

  const heading = active?.heading ?? (plan?.kind === 'leaf' && plan.directOnly ? t.shared.categoryPreviewPopover.levelHeading(plan.node.label) : plan?.node.label ?? '');
  const totalLabel = !plan ? ''
    : plan.kind === 'group'
      ? t.shared.categoryPreviewPopover.childCategoryCount(plan.node.children.length, plan.node.count)
      : plan.directOnly
        ? t.shared.categoryPreviewPopover.itemsAtLevel(plan.directCount)
        : t.shared.general.itemCount(plan.node.count);

  const scrollable = plan?.kind === 'group' && plan.entries.length > 4;

  return (
    <div
      ref={popoverRef}
      popover="manual"
      role="region"
      aria-label={heading ? t.shared.categoryPreviewPopover.namedPreview(heading) : t.shared.categoryPreviewPopover.categoryPreview}
      className="category-preview-popover"
      data-category-preview=""
      onPointerEnter={keepOpen}
      onPointerLeave={scheduleClose}
    >
      {visible && plan && (
        <>
          <header className="category-preview-head">
            <div className="category-preview-title-row">
              <strong>{heading}</strong>
              <span className="category-preview-meta">{totalLabel}</span>
            </div>
            {plan.node.note.trim() && <p className="category-preview-note">{plan.node.note.trim()}</p>}
          </header>
          {plan.kind === 'group' ? (
            <>
              <div
                ref={scrollRef}
                className="category-preview-grid"
                data-kind="group"
                data-scrollable={scrollable || undefined}
              >
                {plan.entries.map(entry => {
                  const key = `${entry.direct ? 'direct:' : ''}${entry.id}`;
                  const inner = (
                    <>
                      <span className="category-preview-frame">
                        {entry.cover ? (
                          <ContactImage path={entry.cover.path} kind="image" mtime={entry.cover.mtime} w={160} />
                        ) : (
                          <span className="category-preview-placeholder" aria-hidden="true">
                            <Folder size={20} />
                          </span>
                        )}
                      </span>
                      <span className="category-preview-caption">
                        <span className="category-preview-name">{entry.label}</span>
                        <span className="category-preview-count">{number.format(entry.count)}</span>
                      </span>
                    </>
                  );
                  return onSelect ? (
                    <button
                      key={key}
                      type="button"
                      className="category-preview-tile"
                      data-direct={entry.direct || undefined}
                      onClick={() => {
                        onSelect(entry);
                        dismiss();
                      }}
                    >
                      {inner}
                    </button>
                  ) : (
                    <div key={key} className="category-preview-tile" data-direct={entry.direct || undefined}>
                      {inner}
                    </div>
                  );
                })}
              </div>
              {scrollable && (
                <footer className="category-preview-foot">
                  {t.shared.categoryPreviewPopover.scrollPreview(plan.entries.length)}
                </footer>
              )}
            </>
          ) : plan.images.length > 0 ? (
            <div
              ref={scrollRef}
              className="category-preview-grid"
              data-kind="leaf"
              data-count={plan.images.length}
            >
              {plan.images.map(image => (
                <figure key={image.path} className="category-preview-shot">
                  <span className="category-preview-frame">
                    <ContactImage path={image.path} kind="image" mtime={image.mtime} w={160} />
                  </span>
                  <figcaption className="category-preview-file">{previewFilename(image.path)}</figcaption>
                </figure>
              ))}
            </div>
          ) : (
            <div className="category-preview-empty">
              <ImageOff size={16} aria-hidden="true" />
              <span>{plan.directOnly ? t.shared.categoryPreviewPopover.noDirectImages : t.shared.categoryPreviewPopover.noPreviewImages}</span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
