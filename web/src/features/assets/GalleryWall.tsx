import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, MouseEvent, ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Copy, FolderInput, FolderOpen, FolderPlus, ListChecks, LoaderCircle, X } from 'lucide-react';
import type { AssetItem, PlannedItem, ReviewField, SetRef, TaxNode } from '@contract';
import { useAssetPages, useMeta } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { api } from '../../api';
import type { AssetQuery } from '../../api';
import { Empty, Loading } from '../../design/ui';
import { Failure } from '../../shared/ui';
import { href } from '../../routes';
import { number } from '../../shared/format';
import type { CategoryIndex } from '../../shared/taxonomy';
import { categoryPath, UNCATEGORIZED } from '../../shared/taxonomy';
import type { ManageNotice } from '../../shared/manageNotice';
import { isMoveShortcut } from '../../shared/shortcuts';
import { ContextMenu } from '../../shared/ContextMenu';
import type { ContextMenuItem } from '../../shared/ContextMenu';
import { copyRelativePaths, isContextMenuKey, resolveAssetContextTarget, shouldUseNativeContextMenu } from '../../shared/contextMenu';
import { errorMessage } from '../../api/hooks';
import { plannedKind } from './galleryQuery';
import type { OrphanClass } from './galleryQuery';

import { AssetPlate, PlannedPlate } from './GalleryPlates';
import type { CardStamp } from './GalleryPlates';
import { GallerySelection, matchesGroup, onlyPlans, watchSelectionScope } from './gallerySelection';
import type { OrphanGroups } from './gallerySelection';
import { SelectionBar } from './SelectionBar';
import { CreateSet } from './CreateSet';
import { AddToSet } from './AddToSet';
import { SetPlate } from './SetPlate';
import { MoveCategoryDialog } from './MoveCategoryDialog';
import { buildMovePayload } from './taxonomyManage';
import type { AssetDragPayload, DragPayload, MoveTarget } from './taxonomyManage';

const emptyAssets: AssetItem[] = [];

export function GalleryWall({ query, plans, orphanClass, orphanGroups, revision, readonlyReason, stamp, selected, assetUrl, planUrl, setUrl, rememberOrigin,
  categories, nodes, maxLeaf, reviewFields, tools, suggestionTools, tagClearHref, page: collapsedPage, shown: collapsedShown, pages, onOpenSet,
  taxonomyEditable, drag, clearSelectionSignal, onStartAssetDrag, onEndDrag, onSelectionActiveChange, onManageAction }: {
  tools: ReactNode; suggestionTools: ReactNode; revision: string | null; readonlyReason: string | null; categories: CategoryIndex; reviewFields: ReviewField[];
  nodes: TaxNode[]; maxLeaf: number | null;
  tagClearHref: string | null;
  query: AssetQuery; plans: PlannedItem[]; orphanClass: OrphanClass | null; orphanGroups: OrphanGroups;
  stamp: CardStamp | null; selected: string; assetUrl: (path: string, preview?: boolean) => string; planUrl: (id: string) => string;
  setUrl: (id: string) => string; onOpenSet: (id: string, snapshot: string) => void;
  page: { total: number } | null; shown: AssetItem[];
  pages: { resource: Resource<unknown>; hasNext: boolean; loadingNext: boolean; errorNext: unknown; more: () => void; retry: () => void };
  rememberOrigin: (event: MouseEvent<HTMLAnchorElement>) => void;
  taxonomyEditable: boolean;
  drag: DragPayload | null;
  clearSelectionSignal: number;
  onStartAssetDrag: (payload: AssetDragPayload) => void;
  onEndDrag: () => void;
  onSelectionActiveChange: (active: boolean) => void;
  onManageAction: (notice: ManageNotice) => void;
}) {
  const [setDialog, setSetDialog] = useState<'create' | 'join' | null>(null);
  const [moveOpenSignal, setMoveOpenSignal] = useState(0);
  const [moving, setMoving] = useState(false);
  const [contextMenu, setContextMenu] = useState<
    | { kind: 'asset'; x: number; y: number; paths: string[]; focusPath: string; trigger: HTMLElement | null }
    | { kind: 'set'; x: number; y: number; set: SetRef; coverCategory: string | null; trigger: HTMLElement | null }
    | null
  >(null);
  const [moveDialog, setMoveDialog] = useState<
    | { kind: 'assets'; payload: MoveTarget }
    | { kind: 'set'; set: SetRef; sourceCategory: string }
    | null
  >(null);
  const { refresh } = useMeta();
  const [selection] = useState(() => new GallerySelection(api, () => window.location.hash));
  const state = useSyncExternalStore(selection.subscribe, selection.snapshot, selection.snapshot);
  const selectingFiles = !!state.draft && query.sets === 'collapse' && !onlyPlans(query);
  const fileQuery = useMemo(() => query.sets ? { ...query, sets: undefined } : query, [query]);
  const filePages = useAssetPages(selectingFiles ? fileQuery : null);
  const { resource, hasNext, loadingNext, errorNext, more, retry } = selectingFiles ? filePages : pages;
  const page = selectingFiles ? filePages.resource.state === 'ready' ? filePages.resource.data : null : collapsedPage;
  const files = filePages.resource.state === 'ready' ? filePages.resource.data.items : emptyAssets;
  const shown = useMemo(() => selectingFiles
    ? orphanClass ? files.filter(item => matchesGroup(item.path, orphanClass, orphanGroups)) : files
    : collapsedShown, [selectingFiles, files, orphanClass, orphanGroups, collapsedShown]);
  useLayoutEffect(() => watchSelectionScope(selection, window), [selection]);
  useLayoutEffect(() => selection.observeRevision(revision), [selection, revision, state.working]);
  useEffect(() => { if (state.notice?.kind === 'denied') refresh(); }, [state.notice, refresh]);
  useEffect(() => { if (!state.draft) setSetDialog(null); }, [state.draft]);
  const lastClearSignal = useRef(clearSelectionSignal);
  useLayoutEffect(() => {
    if (clearSelectionSignal !== lastClearSignal.current) {
      lastClearSignal.current = clearSelectionSignal;
      selection.reset();
    }
  }, [clearSelectionSignal, selection]);
  const hasSelectedItems = !!state.draft && state.draft.paths.size > 0;
  useEffect(() => {
    onSelectionActiveChange(hasSelectedItems);
    return () => onSelectionActiveChange(false);
  }, [hasSelectedItems, onSelectionActiveChange]);
  useEffect(() => {
    if (!hasSelectedItems || readonlyReason !== null || state.working !== null || moving) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isMoveShortcut(event)) return;
      event.preventDefault();
      setMoveOpenSignal(count => count + 1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasSelectedItems, readonlyReason, state.working, moving]);
  const shownByPath = useMemo(() => new Map(shown.map(item => [item.path, item])), [shown]);
  const selectionPayload = () => buildMovePayload({
    paths: state.draft ? [...state.draft.paths] : [],
    sourceOfPath: path => shownByPath.get(path)?.category ?? UNCATEGORIZED,
    singleLabel: state.draft?.paths.size === 1 ? shownByPath.get([...state.draft.paths][0])?.name : undefined,
  });
  async function handleSelectionMove(category: string | null) {
    if (!state.draft?.paths.size || readonlyReason !== null || moving) return;
    const payload = selectionPayload();
    const targetLabel = category ? categoryPath(categories, category) : '未分類';
    setMoving(true);
    try {
      await api.moveAssets({ category, paths: payload.paths, sets: payload.sets }, state.draft.revision);
      selection.reset();
      onManageAction({
        message: payload.count === 1 && payload.singleLabel
          ? `已將「${payload.singleLabel}」移至「${targetLabel}」`
          : `已將 ${number.format(payload.count)} 件移至「${targetLabel}」`,
        undoable: true,
      });
    } catch (error) {
      onManageAction({ message: errorMessage(error), undoable: false, tone: 'error', durationMs: 5000 });
    } finally {
      setMoving(false);
    }
  }
  async function handleSelectionCreateAndMove(label: string) {
    if (!state.draft?.paths.size || readonlyReason !== null || !taxonomyEditable || moving) return;
    const payload = selectionPayload();
    setMoving(true);
    try {
      const { item } = await api.createAssetCategory({ parent: null, label, paths: payload.paths, sets: payload.sets }, state.draft.revision);
      selection.reset();
      onManageAction({
        message: payload.count === 1 && payload.singleLabel
          ? `已建立「${label}」並移入「${payload.singleLabel}」`
          : `已建立「${label}」並移入 ${number.format(payload.count)} 件`,
        undoable: true,
        rehomeTarget: { id: item.id, label, sources: payload.sourceCategories },
      });
    } catch (error) {
      onManageAction({ message: errorMessage(error), undoable: false, tone: 'error', durationMs: 5000 });
    } finally {
      setMoving(false);
    }
  }
  async function executeMove(payload: MoveTarget, category: string | null, token: string | null, clearSel: boolean) {
    if (readonlyReason !== null || moving || token === null) return;
    const targetLabel = category ? categoryPath(categories, category) : '未分類';
    setMoving(true);
    try {
      await api.moveAssets({ category, paths: payload.paths, sets: payload.sets }, token);
      if (clearSel) selection.reset();
      onManageAction({
        message: payload.count === 1 && payload.singleLabel
          ? `已將「${payload.singleLabel}」移至「${targetLabel}」`
          : `已將 ${number.format(payload.count)} 件移至「${targetLabel}」`,
        undoable: true,
      });
    } catch (error) {
      onManageAction({ message: errorMessage(error), undoable: false, tone: 'error', durationMs: 5000 });
    } finally {
      setMoving(false);
    }
  }
  async function executeCreateAndMove(payload: MoveTarget, label: string, token: string | null, clearSel: boolean) {
    if (readonlyReason !== null || !taxonomyEditable || moving || token === null) return;
    setMoving(true);
    try {
      const { item } = await api.createAssetCategory({ parent: null, label, paths: payload.paths, sets: payload.sets }, token);
      if (clearSel) selection.reset();
      onManageAction({
        message: payload.count === 1 && payload.singleLabel
          ? `已建立「${label}」並移入「${payload.singleLabel}」`
          : `已建立「${label}」並移入 ${number.format(payload.count)} 件`,
        undoable: true,
        rehomeTarget: { id: item.id, label, sources: payload.sourceCategories },
      });
    } catch (error) {
      onManageAction({ message: errorMessage(error), undoable: false, tone: 'error', durationMs: 5000 });
    } finally {
      setMoving(false);
    }
  }
  function openAssetContextMenu(asset: AssetItem, x: number, y: number, trigger: HTMLElement | null) {
    const resolved = resolveAssetContextTarget(asset.path, state.draft?.paths);
    if (!resolved.preserveSelection) selection.selectOnly(asset.path, revision);
    setContextMenu({ kind: 'asset', x, y, paths: resolved.paths, focusPath: asset.path, trigger });
  }
  function openSetContextMenu(setRef: SetRef, cover: AssetItem, x: number, y: number, trigger: HTMLElement | null) {
    setContextMenu({ kind: 'set', x, y, set: setRef, coverCategory: cover.category ?? null, trigger });
  }
  const closeContextMenu = useCallback((restoreFocus: boolean) => {
    setContextMenu(current => {
      if (restoreFocus && current) {
        window.requestAnimationFrame(() => {
          if (current.trigger?.isConnected) {
            current.trigger.focus({ preventScroll: true });
            return;
          }
          const selector = current.kind === 'asset'
            ? `[data-plate-path="${CSS.escape(current.focusPath)}"]`
            : `[data-set-plate="${CSS.escape(current.set.id)}"]`;
          scroller.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
        });
      }
      return null;
    });
  }, []);
  function handleCardContextKey(event: ReactKeyboardEvent<HTMLElement>, openAt: (x: number, y: number, el: HTMLElement) => void) {
    if (!isContextMenuKey(event)) return;
    event.preventDefault();
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    openAt(rect.left + Math.min(rect.width * 0.5, 120), rect.top + 36, el);
  }
  const contextMenuItems = useMemo<ContextMenuItem[]>(() => {
    if (!contextMenu) return [];
    if (contextMenu.kind === 'set') {
      const { set: targetSet, coverCategory } = contextMenu;
      return [
        {
          id: 'open-set',
          label: '開啟素材組',
          icon: <FolderOpen size={15} aria-hidden="true" />,
          onSelect: () => onOpenSet(targetSet.id, window.location.hash),
        },
        {
          id: 'move-set',
          label: '移到類別…',
          icon: <FolderInput size={15} aria-hidden="true" />,
          disabled: readonlyReason !== null || moving || revision === null,
          title: readonlyReason ?? undefined,
          onSelect: () => setMoveDialog({ kind: 'set', set: targetSet, sourceCategory: coverCategory ?? UNCATEGORIZED }),
        },
      ];
    }
    const { paths } = contextMenu;
    const count = paths.length;
    const singleAsset = count === 1 ? shownByPath.get(paths[0]) : undefined;
    return [
      {
        id: 'move-assets',
        label: count > 1 ? `移動 ${number.format(count)} 件到類別…` : '移到類別…',
        icon: <FolderInput size={15} aria-hidden="true" />,
        disabled: readonlyReason !== null || moving || (state.draft?.revision ?? revision) === null,
        title: readonlyReason ?? undefined,
        onSelect: () => {
          const payload = buildMovePayload({
            paths,
            sourceOfPath: path => shownByPath.get(path)?.category ?? UNCATEGORIZED,
            singleLabel: singleAsset?.name,
          });
          setMoveDialog({ kind: 'assets', payload });
        },
      },
      {
        id: 'join-set',
        label: count > 1 ? `將 ${number.format(count)} 件加入素材組…` : '加入素材組…',
        icon: <FolderPlus size={15} aria-hidden="true" />,
        disabled: readonlyReason !== null || state.working !== null || !state.draft,
        title: readonlyReason ?? undefined,
        onSelect: () => setSetDialog('join'),
      },
      {
        id: 'copy-path',
        label: count > 1 ? `複製相對路徑（${number.format(count)} 筆）` : '複製相對路徑',
        icon: <Copy size={15} aria-hidden="true" />,
        separated: true,
        onSelect: () => {
          void copyRelativePaths(paths).then(ok => {
            onManageAction({
              message: ok
                ? (count > 1 ? `已複製 ${number.format(count)} 筆相對路徑` : `已複製相對路徑：${paths[0]}`)
                : '無法寫入剪貼簿。',
              undoable: false,
              tone: ok ? 'default' : 'error',
              durationMs: 3500,
            });
          });
        },
      },
    ];
  }, [contextMenu, moving, onManageAction, onOpenSet, readonlyReason, revision, shownByPath, state.draft, state.working]);
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const gap = 16;
  const columns = Math.max(1, Math.min(6, Math.floor((width + gap) / ((width < 480 ? 142 : 191) + gap))));
  const height = Math.max(88, ((width - (columns - 1) * gap) / columns) * 0.67);
  const rowHeight = height + 115;


  useLayoutEffect(() => {
    const host = scroller.current;
    if (!host) return;
    const adjust = () => setWidth(host.clientWidth);
    adjust();
    const observer = new ResizeObserver(adjust);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  // Planned work is a separate catalogue, with no file size/inbound sort keys. Its plates follow the files.
  const showPlans = !hasNext && page !== null;
  const plates = shown.length + (showPlans ? plans.length : 0);
  const rows = Math.ceil(plates / columns);
  const grid = useVirtualizer({ count: rows + (hasNext ? 1 : 0), getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight, overscan: 2 });
  useLayoutEffect(() => { grid.measure(); }, [grid, rowHeight]);
  const visible = grid.getVirtualItems();
  const lastRow = visible.at(-1)?.index ?? 0;
  useEffect(() => {
    if (hasNext && !loadingNext && errorNext == null && lastRow >= rows - 2) more();
  }, [hasNext, loadingNext, errorNext, lastRow, rows, more]);

  const suggestionMode = !!(query.suggested || query.suggestion);
  const suggestions = suggestionTools && <div className="gallery-suggestion-tools">{suggestionTools}</div>;

  return <div className="wall-host">
    {suggestionMode && !state.draft && suggestions}
    <div className="wall-caption">{!suggestionMode && <>
      <span className="wall-title">圖版索引</span>
      <span aria-live="polite">{page ? `${number.format(orphanClass ? shown.length : page.total)} ${query.sets && !selectingFiles ? '筆館藏' : '件媒體'}${orphanClass && hasNext ? '已載入' : ''}${plans.length ? ` · ${number.format(plans.length)} 筆待生需求` : ''}` : '正在編目…'}</span>
    </>}
      {tools}
      <button type="button" className="selection-toggle" data-selection={state.draft ? 'cancel' : 'enter'}
        aria-expanded={!!state.draft} aria-controls={state.draft ? 'gallery-selection' : undefined}
        disabled={state.working === 'submit' || (!state.draft && (!revision || !page))} title={!revision || !page ? '讀取素材與圖錄後即可選取。' : undefined}
        onClick={() => state.draft ? selection.reset() : selection.enter(revision)}>
        {state.draft ? <><X size={15} />取消選取</> : <><ListChecks size={16} />選取素材</>}</button>
    </div>
    {!suggestionMode && !state.draft && suggestions}
    <SelectionBar state={state} readonlyReason={readonlyReason} hasMedia={!!page?.total} reviewFields={reviewFields} expandedForSelection={selectingFiles}
      collect={() => void selection.collect(fileQuery, orphanClass, orphanGroups)} clear={() => selection.clear()}
      submit={() => void selection.submit(readonlyReason === null, revision)} dismiss={selection.reset}
      create={() => setSetDialog('create')} join={() => setSetDialog('join')}
      move={{
        nodes,
        maxLeaf,
        editable: taxonomyEditable,
        openSignal: moveOpenSignal,
        onMove: category => void handleSelectionMove(category),
        onCreate: label => void handleSelectionCreateAndMove(label),
      }} />
    {setDialog === 'create' && state.draft && <CreateSet count={state.draft.paths.size} nodes={nodes} maxLeaf={maxLeaf} writable={readonlyReason === null}
      onClose={() => setSetDialog(null)} onCreate={async (title, category) => {
        const snapshot = window.location.hash;
        const set = await selection.create(title, category, revision, api.createSet);
        if (set) onOpenSet(set.id, snapshot);
      }} />}
    {setDialog === 'join' && state.draft && <AddToSet count={state.draft.paths.size} writable={readonlyReason === null}
      onClose={() => setSetDialog(null)} onAdd={async id => {
        const snapshot = window.location.hash;
        const set = await selection.join(id, revision, api.patchSet);
        if (set) onOpenSet(set.id, snapshot);
      }} />}
    {moveDialog && (
      <MoveCategoryDialog
        title={moveDialog.kind === 'set'
          ? `將「${moveDialog.set.title}」移到類別`
          : moveDialog.payload.count > 1
            ? `移動 ${number.format(moveDialog.payload.count)} 件素材到類別`
            : '移到類別'}
        description="只更新 Repograph 的分類，不移動磁碟上的原始檔案。"
        nodes={nodes}
        maxLeaf={maxLeaf}
        editable={taxonomyEditable}
        readonlyReason={readonlyReason}
        busy={moving}
        onClose={() => setMoveDialog(null)}
        onMove={category => {
          if (moveDialog.kind === 'set') {
            const payload = buildMovePayload({
              sets: [moveDialog.set.id],
              singleLabel: moveDialog.set.title,
              sourceOfSet: () => moveDialog.sourceCategory,
            });
            void executeMove(payload, category, revision, false);
          } else {
            void executeMove(moveDialog.payload, category, state.draft?.revision ?? revision, true);
          }
        }}
        onCreate={label => {
          if (moveDialog.kind === 'set') {
            const payload = buildMovePayload({
              sets: [moveDialog.set.id],
              singleLabel: moveDialog.set.title,
              sourceOfSet: () => moveDialog.sourceCategory,
            });
            void executeCreateAndMove(payload, label, revision, false);
          } else {
            void executeCreateAndMove(moveDialog.payload, label, state.draft?.revision ?? revision, true);
          }
        }}
      />
    )}
    {contextMenu && (
      <ContextMenu
        label={contextMenu.kind === 'set' ? `${contextMenu.set.title} 素材組操作` : '素材操作'}
        x={contextMenu.x}
        y={contextMenu.y}
        items={contextMenuItems}
        onClose={closeContextMenu}
        testId={contextMenu.kind === 'set' ? 'set' : 'asset'}
      />
    )}
    <div className="gallery-scroller" ref={scroller} tabIndex={0} aria-label="資產圖版，捲動以載入更多">
      {!page && (resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Loading>讀取資產…</Loading>)}
      {page && !plates && !hasNext && (tagClearHref
        ? <Empty title="沒有同時符合所選標籤與其他篩選的素材"><a className="gallery-empty-link" href={tagClearHref}>清除標籤篩選</a></Empty>
        : <Empty title="沒有符合條件的資產">調整上方條件，或清除篩選重新瀏覽。</Empty>)}
      <div className="plate-wall" role="list" style={{ height: grid.getTotalSize(), '--cols': columns, '--plate-gap': `${gap}px`, '--plate-height': `${height}px` } as CSSProperties}>
        {visible.map(row => <div key={row.key} className="plate-row" style={{ transform: `translateY(${row.start}px)` }} role="presentation">
          {row.index === rows ? <div className="wall-next">{errorNext != null ? <Failure error={errorNext} retry={retry} /> : <span role="status"><LoaderCircle size={16} className="spinning" /> 載入下一頁…</span>}</div> :
            Array.from({ length: Math.min(columns, plates - row.index * columns) }, (_, cell) => {
              const i = row.index * columns + cell;
              const asset = shown[i];
              const writable = readonlyReason === null;
              if (asset?.set && query.sets && !selectingFiles) {
                const setRef = asset.set;
                const draggingSet = drag?.kind === 'assets' && drag.sets.includes(setRef.id);
                return <SetPlate key={setRef.id} set={setRef} cover={asset}
                  href={setUrl(setRef.id)} current={selected === setRef.id} rememberOrigin={rememberOrigin}
                  onContextMenu={event => {
                    if (shouldUseNativeContextMenu(event.target)) return;
                    event.preventDefault();
                    openSetContextMenu(setRef, asset, event.clientX, event.clientY, event.currentTarget);
                  }}
                  onContextKeyDown={event => handleCardContextKey(event, (x, y, el) => openSetContextMenu(setRef, asset, x, y, el))}
                  drag={writable ? {
                    dragging: draggingSet,
                    onStart: event => {
                      const payload = buildMovePayload({
                        sets: [setRef.id],
                        singleLabel: setRef.title,
                        sourceOfSet: () => asset.category ?? UNCATEGORIZED,
                      });
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('application/x-repograph-assets', JSON.stringify({ paths: payload.paths, sets: payload.sets }));
                      event.dataTransfer.setData('text/plain', setRef.title);
                      onStartAssetDrag({ kind: 'assets', ...payload });
                    },
                    onEnd: onEndDrag,
                  } : undefined} />;
              }
              if (asset) {
                const draggingAsset = drag?.kind === 'assets' && drag.paths.includes(asset.path);
                return <AssetPlate key={asset.path} asset={asset} stamp={stamp} categories={categories} reviewFields={reviewFields}
                  navigation={{ href: assetUrl(asset.path), current: selected === asset.path, rememberOrigin }}
                  previewHref={assetUrl(asset.path, true)}
                  choice={state.draft ? { picked: state.draft.paths.has(asset.path), disabled: !!state.working,
                    toggle: range => selection.toggle(shown, i, range) } : null}
                  onContextMenu={event => {
                    if (shouldUseNativeContextMenu(event.target)) return;
                    event.preventDefault();
                    openAssetContextMenu(asset, event.clientX, event.clientY, event.currentTarget);
                  }}
                  onContextKeyDown={event => handleCardContextKey(event, (x, y, el) => openAssetContextMenu(asset, x, y, el))}
                  drag={writable ? {
                    dragging: draggingAsset,
                    onStart: event => {
                      const useSelection = !!state.draft && state.draft.paths.has(asset.path);
                      const payload = useSelection ? selectionPayload() : buildMovePayload({
                        paths: [asset.path],
                        singleLabel: asset.name,
                        sourceOfPath: () => asset.category ?? UNCATEGORIZED,
                      });
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('application/x-repograph-assets', JSON.stringify({ paths: payload.paths, sets: payload.sets }));
                      event.dataTransfer.setData('text/plain', payload.singleLabel ?? `${payload.count} 件素材`);
                      onStartAssetDrag({ kind: 'assets', ...payload });
                    },
                    onEnd: onEndDrag,
                  } : undefined} />;
              }
              const plan = plans[i - shown.length];
              return <PlannedPlate key={plan.id} plan={plan} categories={categories} selecting={!!state.draft} navigation={{ rememberOrigin,
                href: plan.fulfilled ? (plannedKind(plan.target_path) ? assetUrl(plan.target_path) : href('tree', { path: plan.target_path })) : planUrl(plan.id),
                current: selected === (plan.fulfilled ? plan.target_path : plan.id) }} />;
            })}
        </div>)}
      </div>
    </div>
  </div>;
}
