import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, DragEvent, FormEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpToLine, ChevronDown, ChevronRight, FolderInput, GripVertical, LoaderCircle, MoreHorizontal, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import type { JudgeJob, Taxonomy, TaxNode } from '@contract';
import { AtlasDirectory } from '../../shared/AtlasDirectory';
import { CategoryCounts, TreePicker } from '../../shared/TreePicker';
import { categoryRows, UNCATEGORIZED } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { ContextMenu } from '../../shared/ContextMenu';
import { isContextMenuKey, shouldUseNativeContextMenu } from '../../shared/contextMenu';
import { number } from '../../shared/format';
import { galleryUrl } from './galleryRoutes';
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
  onStartCategoryDrag: (id: string, label: string) => void;
  onEndDrag: () => void;
  onCreateCategory: (parent: string | null, label: string, note: string) => Promise<void>;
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
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    if (initialLabel) inputRef.current?.select();
  }, [initialLabel]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = label.trim();
    if (!trimmed || saving) return;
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
        onChange={event => setLabel(event.target.value)}
      />
      <input
        type="text"
        value={note}
        disabled={saving}
        placeholder="說明（選填，給自己與模型看）"
        aria-label="類別說明"
        onChange={event => setNote(event.target.value)}
      />
      {error && <p className="category-inline-error" role="alert">{error}</p>}
      <div className="category-inline-foot">
        <small>Enter {submitLabel}</small>
        <div className="category-inline-btns">
          <button type="button" className="button quiet" disabled={saving} onClick={onCancel}>取消</button>
          <button type="submit" className="button primary" disabled={saving || !label.trim()}>{saving ? '儲存中…' : submitLabel}</button>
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
  onStartCategoryDrag,
  onEndDrag,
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
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const expandTimer = useRef<{ id: string; timer: number } | null>(null);
  const railRef = useRef<HTMLElement>(null);
  const dismissMoveCategory = useCallback(() => setMoveCategory(null), []);

  useEffect(() => {
    const path = categories.get(value ?? '');
    if (!path?.length) return;
    setExpanded(previous => path.every(crumb => previous.has(crumb.id)) ? previous : new Set([...previous, ...path.map(crumb => crumb.id)]));
  }, [value, categories]);
  useEffect(() => { try { sessionStorage.setItem(expansionKey, JSON.stringify([...expanded])); } catch {} }, [expanded]);
  useEffect(() => { if (!editable) { setEditor(null); setMoveCategory(null); setContextMenu(null); } }, [editable]);
  useEffect(() => {
    if (!drag) {
      setDropTarget(null);
      clearExpandTimer();
    }
  }, [drag]);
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

  function scheduleExpand(id: string, canExpand: boolean) {
    if (!canExpand) {
      clearExpandTimer();
      return;
    }
    if (expandTimer.current?.id === id) return;
    clearExpandTimer();
    const timer = window.setTimeout(() => {
      setExpanded(previous => previous.has(id) ? previous : new Set([...previous, id]));
      expandTimer.current = null;
    }, 500);
    expandTimer.current = { id, timer };
  }

  function handleRowDragOver(event: DragEvent<HTMLElement>, rowId: string, expandable: boolean, isExpanded: boolean) {
    if (!drag) return;
    if (drag.kind === 'assets') {
      if (!writable) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (dropTarget !== rowId) setDropTarget(rowId);
      scheduleExpand(rowId, expandable && !isExpanded);
      return;
    }
    if (!editable) return;
    if (resolveCategoryDropParent(drag.id, rowId) === undefined) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dropTarget !== rowId) setDropTarget(rowId);
    scheduleExpand(rowId, expandable && !isExpanded);
  }

  function handleRowDragLeave(event: DragEvent<HTMLElement>, rowId: string) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    if (dropTarget === rowId) setDropTarget(null);
    if (expandTimer.current?.id === rowId) clearExpandTimer();
  }

  function handleRowDrop(event: DragEvent<HTMLElement>, rowId: string) {
    if (!drag) return;
    event.preventDefault();
    clearExpandTimer();
    setDropTarget(null);
    if (drag.kind === 'assets') {
      if (!writable) return;
      const payload = drag;
      onEndDrag();
      void onDropAssets(rowId, payload);
      return;
    }
    if (!editable) return;
    const nextParent = resolveCategoryDropParent(drag.id, rowId);
    const { id, label } = drag;
    onEndDrag();
    if (nextParent === undefined) return;
    setExpanded(previous => new Set([...previous, rowId]));
    void onReparentCategory(id, label, nextParent);
  }

  function handleRootDragOver(event: DragEvent<HTMLElement>) {
    if (!editable || drag?.kind !== 'category') return;
    if (resolveCategoryDropParent(drag.id, 'root') === undefined) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dropTarget !== 'root') setDropTarget('root');
  }

  function handleRootDrop(event: DragEvent<HTMLElement>) {
    if (!editable || drag?.kind !== 'category') return;
    event.preventDefault();
    setDropTarget(null);
    const nextParent = resolveCategoryDropParent(drag.id, 'root');
    const { id, label } = drag;
    onEndDrag();
    if (nextParent === undefined) return;
    void onReparentCategory(id, label, null);
  }

  function handleUncatDragOver(event: DragEvent<HTMLElement>) {
    if (!writable || drag?.kind !== 'assets') return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dropTarget !== UNCATEGORIZED) setDropTarget(UNCATEGORIZED);
  }

  function handleUncatDrop(event: DragEvent<HTMLElement>) {
    if (!writable || drag?.kind !== 'assets') return;
    event.preventDefault();
    setDropTarget(null);
    const payload = drag;
    onEndDrag();
    void onDropAssets(null, payload);
  }
  const counts = taxonomy.counts.assets;
  const rows = categoryRows(taxonomy.assets, '', expanded);
  const canDropRoot = drag?.kind === 'category' && resolveCategoryDropParent(drag.id, 'root') !== undefined;

  const option = (id: string | null, label: string, count: number, extraProps?: {
    onDragOver?: (event: DragEvent<HTMLAnchorElement>) => void;
    onDragLeave?: (event: DragEvent<HTMLAnchorElement>) => void;
    onDrop?: (event: DragEvent<HTMLAnchorElement>) => void;
    dropLabel?: string;
  }) => <a
    className="category-rail-choice"
    href={categoryUrl(params, id)}
    aria-current={value === id ? 'true' : undefined}
    data-drop={extraProps?.dropLabel ? 'assets' : undefined}
    data-drop-label={extraProps?.dropLabel}
    onDragOver={extraProps?.onDragOver}
    onDragLeave={extraProps?.onDragLeave}
    onDrop={extraProps?.onDrop}
  >
    <span className="category-rail-label" title={label}>{label}</span>
    <span className="category-rail-confirmed"><CategoryCounts count={count} maxLeaf={taxonomy.max_leaf} /></span>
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
    <nav ref={railRef} className="category-rail" aria-label="資產類別" data-editable={editable || undefined}>
    {taxonomy.assets.length > 0 && <div className="gallery-category-picker"><TreePicker label="資產類別" nodes={taxonomy.assets} maxLeaf={taxonomy.max_leaf}
      inlineSearch value={value} filter={{ none: counts.none }} onChange={id => { window.location.hash = categoryUrl(params, id); }} /></div>}
    {editable && editor?.kind === 'create' && editor.parent === null && (
      <InlineCategoryForm
        heading="新增頂層大類"
        submitLabel="建立"
        placeholder="類別名稱（例如：單體）"
        onCancel={() => setEditor(null)}
        onSubmit={async (label, note) => {
          await onCreateCategory(null, label, note);
          setEditor(null);
        }}
      />
    )}
    <div className="category-rail-guide" aria-live="polite">
      {editable && drag?.kind === 'category' ? <div className="category-root-drop" data-drop-active={dropTarget === 'root' || undefined}
        onDragOver={handleRootDragOver} onDragLeave={() => setDropTarget(null)} onDrop={handleRootDrop}>
        <ArrowUpToLine size={13} aria-hidden="true" />{canDropRoot ? '放這裡移到最上層' : '放到另一類，成為子類別'}</div> :
        drag?.kind === 'assets' ? <span className="category-drag-hint"><FolderInput size={14} aria-hidden="true" />拖到要移入的類別</span> :
        <span>類別 <small>素材件數</small></span>}
    </div>
    <div className="category-rail-tree">
      {option(null, '全部素材', counts.total)}
      {rows.map(row => {
        const node = row.node!;
        const isDraggingSelf = drag?.kind === 'category' && drag.id === row.id;
        const isDropTarget = dropTarget === row.id;
        const dropKind = !isDropTarget || !drag ? undefined : drag.kind === 'assets' ? 'assets' : 'category';
        const dropLabel = dropKind === 'assets' && drag?.kind === 'assets'
          ? `移入（${number.format(drag.count)}）`
          : dropKind === 'category' ? '成為子類' : undefined;
        const activeJob = judgeJob?.state === 'running' && judgeJob.target === row.id ? judgeJob : null;
        const isMenuOpen = contextMenu?.node.id === row.id;
        const editingHere = editor?.kind === 'rename' && editor.node.id === row.id;
        const creatingChildHere = editor?.kind === 'create' && editor.parent === row.id;

        return <Fragment key={row.id}>
          <div
            className="category-rail-row"
            style={{ '--category-depth': row.depth } as CSSProperties}
            data-category-id={row.id}
            data-dragging={isDraggingSelf || undefined}
            data-drop={dropKind}
            data-drop-label={dropLabel}
            data-menu-open={isMenuOpen || undefined}
            draggable={editable && !editingHere}
            onDragStart={editable && !editingHere ? event => {
              if (event.target instanceof HTMLElement && event.target.closest('button, input')) {
                event.preventDefault();
                return;
              }
              setContextMenu(null);
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-repograph-category', row.id);
              event.dataTransfer.setData('text/plain', row.label);
              onStartCategoryDrag(row.id, row.label);
            } : undefined}
            onDragEnd={editable ? () => { clearExpandTimer(); setDropTarget(null); onEndDrag(); } : undefined}
            onDragOver={event => handleRowDragOver(event, row.id, !!row.expandable, !!row.expanded)}
            onDragLeave={event => handleRowDragLeave(event, row.id)}
            onDrop={event => handleRowDrop(event, row.id)}
            onContextMenu={editable && !editingHere ? event => {
              if (shouldUseNativeContextMenu(event.target)) return;
              event.preventDefault();
              const focusTarget = event.currentTarget.querySelector<HTMLElement>('.category-rail-name') ?? event.currentTarget;
              setContextMenu({ node, depth: row.depth, x: event.clientX, y: event.clientY, trigger: focusTarget });
            } : undefined}
          >
            {editable && (
              <span className="category-rail-grip" aria-hidden="true" title="拖曳調整階層">
                <GripVertical size={13} />
              </span>
            )}
            {row.expandable && <button type="button" className="category-rail-chevron" aria-label={`${row.expanded ? '收合' : '展開'} ${row.label}`} aria-expanded={row.expanded}
              onClick={() => setExpanded(previous => {
                const next = new Set(previous);
                if (next.has(row.id)) next.delete(row.id); else next.add(row.id);
                return next;
              })}>{row.expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}</button>}
            <a className="category-rail-name" draggable={false} href={categoryUrl(params, row.id)}
              onKeyDown={editable && !editingHere ? event => handleNodeContextKey(event, node, row.depth) : undefined}
              aria-current={value === row.id ? 'true' : undefined} title={node.note ? `${row.label} — ${node.note}` : row.label}>
              <span className="category-rail-label">
                <span className="category-rail-text">{row.label}</span>
                {activeJob && (
                  <span className="category-rail-job" title="模型正在背景重新歸位">
                    <LoaderCircle size={11} className="spinning" aria-hidden="true" />
                    {activeJob.total > 0 ? `${activeJob.done}/${activeJob.total}` : '歸位中'}
                  </span>
                )}
              </span>
              <CategoryCounts node={node} maxLeaf={taxonomy.max_leaf} />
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
                <MoreHorizontal size={15} aria-hidden="true" />
              </button>
            )}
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
      {!rows.length && <p className="category-rail-empty">此專案尚未設定類別。</p>}
      <div className="category-rail-footer">
        {option(UNCATEGORIZED, '未分類', counts.none, {
          onDragOver: handleUncatDragOver,
          onDragLeave: event => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null) && dropTarget === UNCATEGORIZED) setDropTarget(null);
          },
          onDrop: handleUncatDrop,
          dropLabel: dropTarget === UNCATEGORIZED && drag?.kind === 'assets' ? `移入（${number.format(drag.count)}）` : undefined,
        })}
      </div>
    </div>
    {editable && moveCategory && <TreePicker label={`將「${moveCategory.node.label}」移到另一類`}
      nodes={withoutBranch(taxonomy.assets, moveCategory.node.id)} maxLeaf={taxonomy.max_leaf} value={null}
      anchor={moveCategory.trigger} clearable={moveCategory.node.id.includes('/')} clearLabel="移到最上層" onDismiss={dismissMoveCategory}
      onChange={parent => {
        const next = resolveCategoryDropParent(moveCategory.node.id, parent ?? 'root');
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
  return galleryUrl(params, { category, suggested: null, suggestion: null, path: null, set: null, plan: null, preview: null });
}

