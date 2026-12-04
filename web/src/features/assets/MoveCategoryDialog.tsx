import { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import type { TaxNode } from '@contract';
import { Dialog } from '../../design/ui';
import { TreePicker } from '../../shared/TreePicker';

export function MoveCategoryDialog({
  title,
  description,
  nodes,
  maxLeaf,
  editable,
  readonlyReason,
  busy,
  onClose,
  onMove,
  onCreate,
}: {
  title: string;
  description: string;
  nodes: TaxNode[];
  maxLeaf: number | null;
  editable: boolean;
  readonlyReason: string | null;
  busy: boolean;
  onClose: () => void;
  onMove: (category: string | null) => void;
  onCreate: (label: string) => void;
}) {
  const [openSignal, setOpenSignal] = useState(0);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => setOpenSignal(count => count + 1));
    return () => window.cancelAnimationFrame(id);
  }, []);

  return (
    <Dialog title={title} open onClose={() => { if (!busy) onClose(); }}>
      <div className="move-category-dialog" data-move-dialog="true">
        <p className="move-category-note">{description}</p>
        <div className="move-category-picker">
          <TreePicker
            label="目標類別"
            placeholder="搜尋或選擇目標類別…"
            nodes={nodes}
            maxLeaf={maxLeaf}
            value={null}
            clearable
            clearLabel="未分類"
            disabled={!!readonlyReason || busy}
            openSignal={openSignal}
            onChange={category => {
              onClose();
              onMove(category);
            }}
            onCreate={editable ? label => {
              onClose();
              onCreate(label);
            } : undefined}
          />
        </div>
        {readonlyReason && <p className="move-category-readonly"><Lock size={14} aria-hidden="true" />{readonlyReason}</p>}
        <div className="move-category-actions">
          <button type="button" className="button" onClick={onClose} disabled={busy}>取消</button>
        </div>
      </div>
    </Dialog>
  );
}
