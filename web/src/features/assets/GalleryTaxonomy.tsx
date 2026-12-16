import { t } from '../../i18n';
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, FormEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { useBlankCommit } from '../../shared/blankCommit';
import { ArrowUpToLine, FolderInput, GripVertical, LoaderCircle, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import type { JudgeJob, Taxonomy, TaxNode } from '@contract';
import { AtlasDirectory, AtlasDirectoryCount, AtlasDirectoryDisclosure, AtlasDirectorySearch } from '../../shared/AtlasDirectory';
import { ClassificationIcon } from '../../shared/ClassificationIcon';
import { CategoryCounts, TreePicker } from '../../shared/TreePicker';
import { assetFolderParams, categoryRows, UNCATEGORIZED } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { ContextMenu } from '../../shared/ContextMenu';
import { isContextMenuKey, shouldUseNativeContextMenu } from '../../shared/contextMenuSupport';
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
  const formRef = useRef<HTMLFormElement>(null);
  useBlankCommit(formRef, !saving, () => {
    if (label.trim()) void handleSubmit();
    else onCancel();
  });

  useEffect(() => {
    inputRef.current?.focus();
    if (initialLabel) inputRef.current?.select();
  }, [initialLabel]);

  async function handleSubmit(event?: FormEvent) {
    event?.preventDefault();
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
      setError(reason instanceof Error ? reason.message : t.assets.taxonomy.couldNotSaveTheCategory);
      setSaving(false);
    }
  }

  return (
    <form
      className="category-inline-form"
      ref={formRef}
      style={{ '--category-depth': depth } as CSSProperties}
      onSubmit={handleSubmit}
      onKeyDown={event => { if (event.key === 'Escape' && !saving && !event.nativeEvent.isComposing) { event.stopPropagation(); onCancel(); } }}
      data-category-inline-form="true"
    >
      <div className="category-inline-head">{heading}</div>
      <input
        ref={inputRef}
        type="text"
        value={label}
        disabled={saving}
        placeholder={placeholder}
        aria-label={t.assets.shared.categoryName}
        aria-invalid={nameError || undefined}
        aria-describedby={nameError ? nameErrorId : undefined}
        onChange={event => { setLabel(event.target.value); setNameError(false); }}
      />
      {nameError && <p id={nameErrorId} className="category-inline-error" role="alert">{t.assets.shared.enterAName}</p>}
      <input
        type="text"
        value={note}
        disabled={saving}
        placeholder={t.assets.taxonomy.descriptionOptional}
        aria-label={t.assets.taxonomy.categoryDescription}
        onChange={event => setNote(event.target.value)}
      />
      {error && <p className="category-inline-error" role="alert">{error}</p>}
      <div className="category-inline-foot">
        <div className="category-inline-btns">
          <button type="button" className="button quiet" disabled={saving} onClick={onCancel}>{t.common.cancel}</button>
          <button type="submit" className="button primary" disabled={saving}>{saving ? t.assets.taxonomy.saving : submitLabel}</button>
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
          railRef.current?.querySelector<HTMLElement>(`[data-category-id="${CSS.escape(current.node.id)}"] [data-row-primary]`)?.focus({ preventScroll: true });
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
    setContextMenu({ node, depth, x: rect.left, y: rect.bottom, trigger: el });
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
    className="atlas-directory-shortcut select-row"
    data-category-id={id ?? ''}
    href={categoryUrl(params, id)}
    aria-current={value === id ? 'location' : undefined}
    data-pointer-drop={dropLabel && id !== null ? id : undefined}
  >
    <span className="atlas-directory-label" title={label}>{label}</span>
    <AtlasDirectoryCount count={count} />
    {dropLabel && <span className="category-drop-label" data-pointer-feedback>{dropLabel}</span>}
  </a>;

  return <AtlasDirectory id="assets-directory" open={open} action={editable && (
        <button type="button"
          className="button quiet category-rail-add"
          data-category-add="root"
          onClick={() => { setContextMenu(null); setEditor({ kind: 'create', parent: null, depth: 0 }); }}
        >
          <Plus size={14} aria-hidden="true" />
          {t.assets.shared.newCategory}
        </button>
      )}>
    <nav ref={railRef} className="atlas-directory-content category-rail" aria-label={t.assets.taxonomy.assetCategories} data-pointer-zone="">
    <AtlasDirectorySearch label={t.assets.taxonomy.assetCategories} nodes={taxonomy.assets} maxLeaf={taxonomy.max_leaf}
      value={value} filter={{ none: counts.none }} clearLabel={t.assets.taxonomy.allAssets} onCreate={createInPicker} onChange={id => { window.location.hash = categoryUrl(params, id); }} />
    {editable && editor?.kind === 'create' && editor.parent === null && (
      <InlineCategoryForm
        heading={t.assets.taxonomy.newTopLevelCategory}
        submitLabel={t.assets.taxonomy.create}
        placeholder={t.assets.shared.categoryName}
        onCancel={() => setEditor(null)}
        onSubmit={async (label, note) => {
          await onCreateCategory(null, label, note);
          setEditor(null);
        }}
      />
    )}
    <div className="category-rail-guide" aria-live="polite">
      {canDropRoot && <div className="category-root-drop" data-pointer-drop="">
        <ArrowUpToLine size={14} aria-hidden="true" /><span data-pointer-feedback>{resolveCategoryDropParent(drag.id, null) === undefined ? t.assets.taxonomy.keepInPlace : pointerDropLabel({ action: 'top' })}</span></div>}
    </div>
    <SlidingSelection className="atlas-directory-scroll" data-pointer-scroll="" options=".select-row" reflow=":scope > *">
      {option(null, t.assets.taxonomy.allAssets, counts.total)}
      {rows.map(row => {
        const node = row.node!;
        const isDraggingSelf = drag?.kind === 'category' && drag.id === row.id;
        const categoryDrag = editable && drag?.kind === 'category' ? drag : null;
        const invalidDescendant = !!categoryDrag && row.id.startsWith(`${categoryDrag.id}/`);
        const dropLabel = assetCount !== undefined ? pointerDropLabel({ action: 'rehome', target: row.label, count: assetCount })
          : invalidDescendant ? t.assets.taxonomy.cannotMoveIntoItsOwnSubcategory
          : categoryDrag ? resolveCategoryDropParent(categoryDrag.id, row.id) === undefined ? t.assets.taxonomy.keepInPlace : pointerDropLabel({ action: 'nest', target: row.label }) : undefined;
        const activeJob = judgeJob?.state === 'running' && judgeJob.target === row.id ? judgeJob : null;
        const isMenuOpen = contextMenu?.node.id === row.id;
        const editingHere = editor?.kind === 'rename' && editor.node.id === row.id;
        const creatingChildHere = editor?.kind === 'create' && editor.parent === row.id;

        return <Fragment key={row.id}>
          <div
            className="atlas-directory-row select-row"
            style={{ '--atlas-depth': row.depth } as CSSProperties}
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
              const focusTarget = event.currentTarget.querySelector<HTMLElement>('[data-row-primary]') ?? event.currentTarget;
              setContextMenu({ node, depth: row.depth, x: event.clientX, y: event.clientY, trigger: focusTarget });
            } : undefined}
          >
            {editable && (
              <span className="category-rail-grip" aria-hidden="true">
                <GripVertical size={14} />
              </span>
            )}
            {row.expandable && <AtlasDirectoryDisclosure label={row.label} expanded={row.expanded ?? false} onToggle={() => toggleRow(row.id)} />}
            <a className="atlas-directory-link" data-row-primary draggable={false} href={categoryUrl(params, row.id)}
              onClick={event => {
                preview.dismiss();
                if (!row.expandable || event.currentTarget.hash !== window.location.hash || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                toggleRow(row.id);
              }}
              onKeyDown={editable && !editingHere ? event => handleNodeContextKey(event, node, row.depth) : undefined}
              aria-current={value === row.id ? 'location' : undefined} title={!visuals && node.note ? `${row.label} — ${node.note}` : undefined}>
              <span className="category-rail-label">
                <span className="atlas-directory-label" title={visuals || node.note ? undefined : row.label}>{row.label}</span>
                {activeJob && (
                  <span className="category-rail-job" title={t.assets.taxonomy.theModelIsRehomingAssetsInTheBackground}>
                    <LoaderCircle size={14} className="spinning" aria-hidden="true" />
                    {activeJob.total > 0 ? `${activeJob.done}/${activeJob.total}` : t.assets.taxonomy.rehoming}
                  </span>
                )}
              </span>
              <AtlasDirectoryCount count={node.count} title={node.oversized && taxonomy.max_leaf !== null ? t.assets.taxonomy.oversized(taxonomy.max_leaf) : undefined} />
            </a>
            {editable && (
              <button
                type="button"
                className="atlas-directory-action"
                aria-label={t.assets.taxonomy.actions(row.label)}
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
              heading={t.assets.taxonomy.edit(node.label)}
              initialLabel={node.label}
              initialNote={node.note}
              submitLabel={t.common.save}
              placeholder={t.assets.shared.categoryName}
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
              heading={t.assets.taxonomy.addUnder(row.label)}
              submitLabel={t.assets.taxonomy.create}
              placeholder={t.assets.taxonomy.subcategoryName}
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
        <span>{t.assets.taxonomy.noCategoriesHaveBeenCreated}</span>
        <button type="button" className="button quiet category-rail-add" data-category-add="first"
          onClick={() => { setContextMenu(null); setEditor({ kind: 'create', parent: null, depth: 0 }); }}>
          <Plus size={14} aria-hidden="true" />{t.assets.taxonomy.createTheFirstCategory}</button>
      </div> : <p className="category-rail-empty">{writable ? t.assets.taxonomy.noCategoriesHaveBeenCreatedConfigurationIsNotWritable : t.assets.taxonomy.noCategoriesHaveBeenCreated}</p>)}
      <div className="category-rail-footer">
        {option(UNCATEGORIZED, t.assets.shared.unsorted, counts.none, assetCount === undefined ? undefined
          : pointerDropLabel({ action: 'rehome', target: t.assets.shared.unsorted, count: assetCount }))}
      </div>
    </SlidingSelection>
    {visuals && <CategoryPreviewPopover controller={preview} containerRef={railRef} preferSide="right"
      onSelect={entry => { window.location.hash = categoryUrl(params, entry.id); }} />}
    {editable && moveCategory && <TreePicker label={t.assets.taxonomy.move(moveCategory.node.label)}
      nodes={withoutBranch(taxonomy.assets, moveCategory.node.id)} maxLeaf={taxonomy.max_leaf} value={null}
      anchor={moveCategory.trigger} clearable={moveCategory.node.id.includes('/')} clearLabel={t.assets.taxonomy.moveToTopLevel} onDismiss={dismissMoveCategory} onCreate={createInPicker}
      onChange={parent => {
        const next = resolveCategoryDropParent(moveCategory.node.id, parent);
        if (next === undefined) return;
        if (next) setExpanded(previous => new Set([...previous, next]));
        void onReparentCategory(moveCategory.node.id, moveCategory.node.label, next);
      }} />}
    {open && editable && contextMenu && createPortal(
      <ContextMenu
        label={t.assets.taxonomy.actions(contextMenu.node.label)}
        x={contextMenu.x}
        y={contextMenu.y}
        testId={`category-${contextMenu.node.id}`}
        onClose={closeContextMenu}
        items={[
          {
            id: 'add-child',
            label: t.assets.taxonomy.newSubcategory,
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
            label: t.assets.taxonomy.nameAndDescription,
            icon: <Pencil size={14} aria-hidden="true" />,
            onSelect: () => {
              const { node: target, depth } = contextMenu;
              setContextMenu(null);
              setEditor({ kind: 'rename', node: target, depth });
            },
          },
          {
            id: 'move-category',
            label: t.assets.taxonomy.moveToAnotherCategory,
            icon: <FolderInput size={14} aria-hidden="true" />,
            onSelect: () => { if (contextMenu.trigger) setMoveCategory({ node: contextMenu.node, trigger: contextMenu.trigger }); },
          },
          ...(canJudge ? [{
            id: 'rehome',
            label: t.assets.taxonomy.askTheModelToRehomeAssets,
            icon: <ClassificationIcon />,
            onSelect: () => onOpenRehome(contextMenu.node),
          }] : []),
          {
            id: 'delete',
            label: t.assets.taxonomy.deleteCategoryMoveAssetsToParent,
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
  return galleryUrl(params, { ...gallerySelectionClear, ...assetFolderParams(category), suggested: null, suggestion: null, view: null });
}

