import { useLayoutEffect } from 'react';
import type { PointerEvent } from 'react';
import { File } from 'lucide-react';
import type { PreviewSession } from '@contract';
import { dragCardStyle, usePointerDrag } from '../../shared/pointerDrag';
import { canDragPreview, fileName, previewDrop } from './scenePreviewState';
import type { PreviewRow } from './scenePreviewState';

export interface PreviewRowDrag {
  source: string | undefined;
  over: string | undefined;
  hint: { valid: boolean; text: string } | null;
  canDrag: (row: PreviewRow) => boolean;
  start: (event: PointerEvent<HTMLAnchorElement>, candidate: PreviewRow) => void;
}

function rowData(row: HTMLElement): PreviewRow {
  return { path: row.dataset.previewPath!, type: row.dataset.previewDirectory ? 'dir' : 'file' };
}

function measureCard(element: HTMLElement, originX: number): DOMRect {
  const row = element.getBoundingClientRect();
  const name = element.querySelector('.tree-name')!.getBoundingClientRect();
  const padding = parseFloat(getComputedStyle(element).paddingInlineEnd);
  const width = Math.min(row.width, name.right - row.left + padding);
  const left = Math.max(row.left, Math.min(row.right - width, originX - width / 2));
  return new DOMRect(left, row.top, width, row.height);
}

export function usePreviewDrag(session: PreviewSession | null, drop: (candidate: PreviewRow, target: PreviewRow) => void) {
  const { drag, over, card, start, cancelCurrent } = usePointerDrag<PreviewRow, HTMLElement>();
  useLayoutEffect(() => { cancelCurrent.current?.(); }, [session?.id, cancelCurrent]);
  const rowDrag: PreviewRowDrag = {
    source: drag?.item.path, over: over?.dataset.previewPath,
    hint: session && drag && over ? previewDrop(drag.item, rowData(over), session) : null,
    canDrag: row => !!session && canDragPreview(row, session),
    start: (event, candidate) => start(event, candidate,
      element => element?.closest<HTMLElement>('[data-preview-path]') ?? null,
      target => drop(candidate, rowData(target)), measureCard),
  };
  const overlay = drag && <div className="scene-drag-overlay" aria-hidden="true">
    <div className="scene-drag-card" ref={card} style={dragCardStyle(drag)}><File size={16} /><span>{fileName(drag.item.path)}</span></div>
  </div>;
  return { rowDrag, overlay };
}
