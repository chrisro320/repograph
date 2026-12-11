import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, FormEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { ArrowUpToLine, ChevronRight, FolderInput, GripVertical, LoaderCircle, MoreHorizontal, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import type { JudgeJob, Taxonomy, TaxNode } from '@contract';
import { AtlasDirectory } from '../../shared/AtlasDirectory';
import { CategoryCounts, TreePicker } from '../../shared/TreePicker';
import { categoryRows, UNCATEGORIZED } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { ContextMenu } from '../../shared/ContextMenu';
import { isContextMenuKey, shouldUseNativeContextMenu } from '../../shared/contextMenu';
import { pointerDropLabel, usePointerDrop } from '../../shared/pointerDrag';
import type { StartPointerDrag } from '../../shared/pointerDrag';
import { CategoryPreviewPopover, useCategoryPreview } from '../../shared/CategoryPreviewPopover';
import { taxonomyHasVisuals } from '../../shared/categoryPreview';
import { gallerySelectionClear, galleryUrl } from './galleryRoutes';
import { resolveCategoryDropParent } from './taxonomyManage';
import type { AssetDragPayload, DragPayload } from './taxonomyManage';

const expansionKey = 'repograph.gallery.expanded';
function savedExpansion(): Set<string> {
  try { return new Set(JSON.parse(sessionStorage.getItem(expansionKey) ?? '[]') as string[]); }
  catch { return new Set(); }
}

interface BaseProps {
  taxonomy: Taxonomy;
  categories: CategoryIndex;
  value: string | null;
  params: URLSearchParams;
}

interface RailProps extends BaseProps {
  open: boolean;
  editable: boolean;
  writable: boolean;
  canJudge: boolean;
  drag: DragPayload | null;
  judgeJob: JudgeJob | null;
  startDrag: StartPointerDrag<DragPayload>;
  onCreateCategory: (parent: string | null, label: string, note?: string) => Promise<string>;
  onRenameCategory: (node: TaxNode, label: string, note: string) => Promise<void>;
  onReparentCategory: (id: string, label: string, parent: string | null) => Promise<void>;
  onDeleteCategory: (node: TaxNode) => Promise<void>;
  onDropAssets: (category: string | null, payload: AssetDragPayload) => Promise<void>;
  onOpenRehome: (node: TaxNode) => void;
}


function InlineCategoryForm({
  heading,
  initialLabel = '',
  initialNote = '',
  submitLabel,
  placeholder,
  depth = 0,
  onCancel,
  onSubmit,
}: {
  heading: string;
  initialLabel?: string;
  initialNote?: string;
  submitLabel: string;
  placeholder: string;
  depth?: number;
  onCancel: () => void;
  onSubmit: (label: string, note: string) => Promise<void>;
}) {
  const [label, setLabel] = useState(initialLabel);
  const [note, setNote] = useState(initialNote);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [nameError, setNameError] = useState(false);
  const nameErrorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    if (initialLabel) inputRef.current?.select();
  }, [initialLabel]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const trimmed = label.trim();
    if (!trimmed) {
      setNameError(true);
      inputRef.current?.focus();
      return;
    }
    if (initialLabel && trimmed === initialLabel.trim() && note.trim() === initialNote.trim()) {
      onCancel();
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSubmit(trimmed, note.trim());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '無法儲存類別。');
      setSaving(false);
    }
  }

  return (
    <form
      className="category-inline-form"
      style={{ '--category-depth': depth } as CSSProperties}
      onSubmit={handleSubmit}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onCancel(); } }}
      data-category-inline-form="true"
    >
      <div className="category-inline-head">{heading}</div>
      <input
        ref={inputRef}
        type="text"
        value={label}
        disabled={saving}
        placeholder={placeholder}
        aria-label="類別名稱"
        aria-invalid={nameError || undefined}
        aria-describedby={nameError ? nameErrorId : undefined}
        onChange={event => { setLabel(event.target.value); setNameError(false); }}
      />
      {nameError && <p id={nameErrorId} className="category-inline-error" role="alert">請輸入名稱</p>}
      <input
        type="text"
        value={note}
        disabled={saving}
        placeholder="說明（選填）"
        aria-label="類別說明"
        onChange={event => setNote(event.target.value)}
      />
      {error && <p className="category-inline-error" role="alert">{error}</p>}
      <div className="category-inline-foot">
        <div className="category-inline-btns">
          <button type="button" className="button quiet" disabled={saving} onClick={onCancel}>取消</button>
          <button type="submit" className="button primary" disabled={saving}>{saving ? '儲存中…' : submitLabel}</button>
        </div>
      </div>
    </form>
  );
}

function withoutBranch(nodes: TaxNode[], id: string): TaxNode[] {
  return nodes.flatMap(node => node.id === id ? [] : node.children.length ? [{ ...node, children: withoutBranch(node.children, id) }] : [node]);
}

export function GalleryCategoryRail({
  open,
  taxonomy,
  categories,
  params,
  value,
  editable,
  writable,
  canJudge,
  drag,
  judgeJob,
  startDrag,
  onCreateCategory,
  onRenameCategory,
  onReparentCategory,
  onDeleteCategory,
  onDropAssets,
  onOpenRehome,
}: RailProps) {
  const [expanded, setExpanded] = useState(savedExpansion);
  const [editor, setEditor] = useState<
    | { kind: 'create'; parent: string | null; parentLabel?: string; depth: number }
    | { kind: 'rename'; node: TaxNode; depth: number }
    | null
  >(null);
  const [moveCategory, setMoveCategory] = useState<{ node: TaxNode; trigger: HTMLElement } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ node: TaxNode; depth: number; x: number; y: number; trigger: HTMLElement | null } | null>(null);
  const expandTimer = useRef<{ id: string; timer: number } | null>(null);
  const railRef = useRef<HTMLElement>(null);
  const dismissMoveCategory = useCallback(() => setMoveCategory(null), []);
  const visuals = useMemo(() => taxonomyHasVisuals(taxonomy.assets), [taxonomy.assets]);
  const preview = useCategoryPreview(!open || !visuals || !!drag || !!contextMenu || !!editor || !!moveCategory);

  const expandedFor = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const path = categories.get(value ?? '');
    if (!path?.length || expandedFor.current === value) return;
    expandedFor.current = value;
    setExpanded(previous => path.every(crumb => previous.has(crumb.id)) ? previous : new Set([...previous, ...path.map(crumb => crumb.id)]));
  }, [value, categories]);
  const toggleRow = (id: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  useEffect(() => { try { sessionStorage.setItem(expansionKey, JSON.stringify([...expanded])); } catch {} }, [expanded]);
  useEffect(() => { if (!editable) { setEditor(null); setMoveCategory(null); setContextMenu(null); } }, [editable]);
  useEffect(() => () => clearExpandTimer(), []);

  const closeContextMenu = useCallback((restoreFocus: boolean) => {
    setContextMenu(current => {
      if (restoreFocus && current) {
        window.requestAnimationFrame(() => {
          if (current.trigger?.isConnected) {
            current.trigger.focus({ preventScroll: true });
            return;
          }
          railRef.current?.querySelector<HTMLElement>(`[data-category-id="${CSS.escape(current.node.id)}"] .category-rail-name`)?.focus({ preventScroll: true });
        });
      }
      return null;
    });
  }, []);
  function handleNodeContextKey(event: ReactKeyboardEvent<HTMLElement>, node: TaxNode, depth: number) {
    if (!editable || !isContextMenuKey(event)) return;
    event.preventDefault();
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    setContextMenu({ node, depth, x: rect.left + Math.min(rect.width * 0.5, 110), y: rect.bottom + 2, trigger: el });
  }
  function clearExpandTimer() {
    if (expandTimer.current) {
      window.clearTimeout(expandTimer.current.timer);
      expandTimer.current = null;
    }
  }

  function scheduleExpand(id: string | null) {
    const row = id && rows.find(entry => entry.id === id);
    if (!row || !row.expandable || row.expanded) {
      clearExpandTimer();
      return;
    }
    if (expandTimer.current?.id === row.id) return;
    clearExpandTimer();
    const timer = window.setTimeout(() => {
      setExpanded(previous => previous.has(row.id) ? previous : new Set([...previous, row.id]));
      expandTimer.current = null;
    }, 500);
    expandTimer.current = { id: row.id, timer };
  }

  function dropOn(key: string) {
    if (drag?.kind === 'assets' && writable) {
      void onDropAssets(key === UNCATEGORIZED ? null : key, drag);
    } else if (drag?.kind === 'category' && editable) {
      const parent = resolveCategoryDropParent(drag.id, key || null);
      if (parent === undefined) return;
      if (parent !== null) setExpanded(previous => new Set([...previous, parent]));
      void onReparentCategory(drag.id, drag.label, parent);
    }
  }
  const counts = taxonomy.counts.assets;
  const rows = categoryRows(taxonomy.assets, '', expanded);
  const canDropRoot = editable && drag?.kind === 'category';
  const assetCount = writable && drag?.kind === 'assets' ? drag.count : undefined;
  usePointerDrop(railRef, dropOn, scheduleExpand);
  const createInPicker = editable ? (label: string, parent: string | null) => onCreateCategory(parent, label) : undefined;

  const option = (id: string | null, label: string, count: number, dropLabel?: string) => <a
    className="category-rail-choice select-row"
    href={categoryUrl(params, id)}
    aria-current={value === id ? 'true' : undefined}
    data-pointer-drop={dropLabel && id !== null ? id : undefined}
  >
    <span className="category-rail-label" title={label}>{label}</span>
    <span className="category-rail-confirmed" data-zero-count={count === 0 || undefined}><CategoryCounts count={count} maxLeaf={taxonomy.max_leaf} /></span>
    {dropLabel && <span className="category-drop-label" data-pointer-feedback>{dropLabel}</span>}
  </a>;

  return <AtlasDirectory id="assets-directory" open={open} action={editable && (
        <button type="button"
          className="button quiet category-rail-add"
          data-category-add="root"
          onClick={() => { setContextMenu(null); setEditor({ kind: 'create', parent: null, depth: 0 }); }}
        >
          <Plus size={14} aria-hidden="true" />
          新增類別
        </button>
      )}>
    <nav ref={railRef} className="category-rail" aria-label="資產類別" data-editable={editable || undefined} data-pointer-zone="">
    <div className="gallery-category-picker"><TreePicker label="資產類別" nodes={taxonomy.assets} maxLeaf={taxonomy.max_leaf}
      inlineSearch value={value} filter={{ none: counts.none }} onCreate={createInPicker} onChange={id => { window.location.hash = categoryUrl(params, id); }} /></div>
    {editable && editor?.kind === 'create' && editor.parent === null && (
      <InlineCategoryForm
        heading="新增頂層大類"
        submitLabel="建立"
        placeholder="類別名稱"
        onCancel={() => setEditor(null)}
        onSubmit={async (label, note) => {
          await onCreateCategory(null, label, note);
          setEditor(null);
        }}
      />
    )}
    <div className="category-rail-guide" aria-live="polite">
      {canDropRoot ? <div className="category-root-drop" data-pointer-drop="">
        <ArrowUpToLine size={14} aria-hidden="true" /><span data-pointer-feedback>{resolveCategoryDropParent(drag.id, null) === undefined ? '維持原位' : pointerDropLabel({ action: 'top' })}</span></div> :
        drag?.kind === 'assets' ? <span className="category-drag-hint"><FolderInput size={14} aria-hidden="true" />拖到要移入的類別</span> : null}
    </div>
    <SlidingSelection className="category-rail-tree" data-pointer-scroll="" options=".select-row" reflow=":scope > *">
      {option(null, '全部素材', counts.total)}
      {rows.map(row => {
        const node = row.node!;
        const isDraggingSelf = drag?.kind === 'category' && drag.id === row.id;
        const categoryDrag = editable && drag?.kind === 'category' ? drag : null;
        const invalidDescendant = !!categoryDrag && row.id.startsWith(`${categoryDrag.id}/`);
        const dropLabel = assetCount !== undefined ? pointerDropLabel({ action: 'rehome', target: row.label, count: assetCount })
          : invalidDescendant ? '不能移入自己的子類別'
          : categoryDrag ? resolveCategoryDropParent(categoryDrag.id, row.id) === undefined ? '維持原位' : pointerDropLabel({ action: 'nest', target: row.label }) : undefined;
        const activeJob = judgeJob?.state === 'running' && judgeJob.target === row.id ? judgeJob : null;
        const isMenuOpen = contextMenu?.node.id === row.id;
        const editingHere = editor?.kind === 'rename' && editor.node.id === row.id;
        const creatingChildHere = editor?.kind === 'create' && editor.parent === row.id;

        return <Fragment key={row.id}>
          <div
            className="category-rail-row select-row"
            style={{ '--category-depth': row.depth } as CSSProperties}
            data-category-id={row.id}
            data-dragging={isDraggingSelf || undefined}
            data-pointer-drop={dropLabel ? row.id : undefined}
            data-pointer-invalid={invalidDescendant || undefined}
            data-menu-open={isMenuOpen || undefined}
            data-pointer-source={editable && !editingHere || undefined}
            onPointerEnter={visuals && !editingHere ? event => preview.enter({ node, anchor: event.currentTarget }, event) : undefined}
            onPointerLeave={visuals && !editingHere ? event => preview.leave(event.currentTarget) : undefined}
            onPointerDown={editable && !editingHere ? event => {
              if (event.target instanceof Element && event.target.closest('button, input')) return;
              startDrag(event, () => {
                setContextMenu(null);
                return {
                  payload: { kind: 'category', id: row.id, label: row.label },
                  preview: <><GripVertical size={14} aria-hidden="true" />
                    <span className="pointer-drag-name">{row.label}</span><CategoryCounts node={node} maxLeaf={taxonomy.max_leaf} /></>,
                };
              });
            } : undefined}
            onContextMenu={editable && !editingHere ? event => {
              if (shouldUseNativeContextMenu(event.target)) return;
              event.preventDefault();
              const focusTarget = event.currentTarget.querySelector<HTMLElement>('.category-rail-name') ?? event.currentTarget;
              setContextMenu({ node, depth: row.depth, x: event.clientX, y: event.clientY, trigger: focusTarget });
            } : undefined}
          >
            {editable && (
              <span className="category-rail-grip" aria-hidden="true" title="拖曳調整階層">
                <GripVertical size={14} />
              </span>
            )}
            {row.expandable && <button type="button" className="category-rail-chevron" aria-label={`${row.expanded ? '收合' : '展開'} ${row.label}`} aria-expanded={row.expanded}
              onClick={() => toggleRow(row.id)}><ChevronRight size={14} aria-hidden="true" className="disclosure" data-open={row.expanded || undefined} /></button>}
            <a className="category-rail-name" data-row-primary draggable={false} href={categoryUrl(params, row.id)}
              onClick={event => {
                preview.dismiss();
                if (!row.expandable || event.currentTarget.hash !== window.location.hash || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                toggleRow(row.id);
              }}
              onKeyDown={editable && !editingHere ? event => handleNodeContextKey(event, node, row.depth) : undefined}
              aria-current={value === row.id ? 'true' : undefined} title={visuals ? undefined : node.note ? `${row.label} — ${node.note}` : row.label}>
              <span className="category-rail-label">
                <span className="category-rail-text">{row.label}</span>
                {activeJob && (
                  <span className="category-rail-job" title="模型正在背景重新歸位">
                    <LoaderCircle size={14} className="spinning" aria-hidden="true" />
                    {activeJob.total > 0 ? `${activeJob.done}/${activeJob.total}` : '歸位中'}
                  </span>
                )}
              </span>
              <span data-zero-count={node.count === 0 || undefined}><CategoryCounts node={node} maxLeaf={taxonomy.max_leaf} /></span>
            </a>
            {editable && (
              <button
                type="button"
                className="category-rail-more"
                aria-label={`${row.label} 類別操作`}
                aria-haspopup="menu"
                aria-expanded={isMenuOpen}
                data-category-more={row.id}
                onClick={event => {
                  event.stopPropagation();
                  const rect = event.currentTarget.getBoundingClientRect();
                  setContextMenu({ node, depth: row.depth, x: rect.left, y: rect.bottom, trigger: event.currentTarget });
                }}
              >
                <MoreHorizontal size={16} aria-hidden="true" />
              </button>
            )}
            {dropLabel && <span className="category-drop-label" data-pointer-feedback>{dropLabel}</span>}
          </div>
          {editable && editingHere && (
            <InlineCategoryForm
              heading={`改名與說明：${node.label}`}
              initialLabel={node.label}
              initialNote={node.note}
              submitLabel="儲存"
              placeholder="類別名稱"
              depth={row.depth}
              onCancel={() => setEditor(null)}
              onSubmit={async (label, note) => {
                await onRenameCategory(node, label, note);
                setEditor(null);
              }}
            />
          )}
          {editable && creatingChildHere && (
            <InlineCategoryForm
              heading={`新增至「${row.label}」`}
              submitLabel="建立"
              placeholder="子類名稱"
              depth={row.depth + 1}
              onCancel={() => setEditor(null)}
              onSubmit={async (label, note) => {
                await onCreateCategory(row.id, label, note);
                setExpanded(previous => new Set([...previous, row.id]));
                setEditor(null);
              }}
            />
          )}
        </Fragment>;
      })}
      {!rows.length && (editable ? !(editor?.kind === 'create' && editor.parent === null) && <div className="category-rail-empty">
        <span>尚未建立分類。</span>
        <button type="button" className="button quiet category-rail-add" data-category-add="first"
          onClick={() => { setContextMenu(null); setEditor({ kind: 'create', parent: null, depth: 0 }); }}>
          <Plus size={14} aria-hidden="true" />新增第一個分類</button>
      </div> : <p className="category-rail-empty">{writable ? '尚未建立分類（設定檔無法寫入）。' : '尚未建立分類。'}</p>)}
      <div className="category-rail-footer">
        {option(UNCATEGORIZED, '未分類', counts.none, assetCount === undefined ? undefined
          : pointerDropLabel({ action: 'rehome', target: '未分類', count: assetCount }))}
      </div>
    </SlidingSelection>
    {visuals && <CategoryPreviewPopover controller={preview} containerRef={railRef} preferSide="right"
      onSelect={entry => { window.location.hash = categoryUrl(params, entry.id); }} />}
    {editable && moveCategory && <TreePicker label={`將「${moveCategory.node.label}」移到另一類`}
      nodes={withoutBranch(taxonomy.assets, moveCategory.node.id)} maxLeaf={taxonomy.max_leaf} value={null}
      anchor={moveCategory.trigger} clearable={moveCategory.node.id.includes('/')} clearLabel="移到最上層" onDismiss={dismissMoveCategory} onCreate={createInPicker}
      onChange={parent => {
        const next = resolveCategoryDropParent(moveCategory.node.id, parent);
        if (next === undefined) return;
        if (next) setExpanded(previous => new Set([...previous, next]));
        void onReparentCategory(moveCategory.node.id, moveCategory.node.label, next);
      }} />}
    {open && editable && contextMenu && createPortal(
      <ContextMenu
        label={`${contextMenu.node.label} 類別操作`}
        x={contextMenu.x}
        y={contextMenu.y}
        testId={`category-${contextMenu.node.id}`}
        onClose={closeContextMenu}
        items={[
          {
            id: 'add-child',
            label: '新增子類別',
            icon: <Plus size={14} aria-hidden="true" />,
            onSelect: () => {
              const { node: target, depth } = contextMenu;
              setContextMenu(null);
              setExpanded(previous => new Set([...previous, target.id]));
              setEditor({ kind: 'create', parent: target.id, parentLabel: target.label, depth: depth + 1 });
            },
          },
          {
            id: 'rename',
            label: '改名與說明',
            icon: <Pencil size={14} aria-hidden="true" />,
            onSelect: () => {
              const { node: target, depth } = contextMenu;
              setContextMenu(null);
              setEditor({ kind: 'rename', node: target, depth });
            },
          },
          {
            id: 'move-category',
            label: '移到另一類…',
            icon: <FolderInput size={14} aria-hidden="true" />,
            onSelect: () => { if (contextMenu.trigger) setMoveCategory({ node: contextMenu.node, trigger: contextMenu.trigger }); },
          },
          ...(canJudge ? [{
            id: 'rehome',
            label: '請模型重新歸位',
            icon: <Sparkles size={14} aria-hidden="true" />,
            onSelect: () => onOpenRehome(contextMenu.node),
          }] : []),
          {
            id: 'delete',
            label: '刪除類別（素材移回上層）',
            separated: true,
            icon: <Trash2 size={14} aria-hidden="true" />,
            onSelect: () => void onDeleteCategory(contextMenu.node),
          },
        ]}
      />, document.body
    )}
    </nav>
  </AtlasDirectory>;
}

export function categoryUrl(params: URLSearchParams, category: string | null) {
  return galleryUrl(params, { ...gallerySelectionClear, category, suggested: null, suggestion: null });
}

