import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, DragEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent, ReactNode } from 'react';
import { observeElementOffset, useVirtualizer } from '@tanstack/react-virtual';
import { Copy, FolderInput, FolderOpen, FolderPlus, Layers3, ListChecks, X } from 'lucide-react';
import type { AssetItem, PlannedItem, ReviewField, SetRef, TaxNode } from '@contract';
import { assetPageSize, errorMessage, useAssetPage, useAssetWindow, useMeta } from '../../api/hooks';
import type { AssetPageRead, CatalogPage } from '../../api/hooks';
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
import { TreePicker } from '../../shared/TreePicker';
import { copyRelativePaths, isContextMenuKey, resolveAssetContextTarget, shouldUseNativeContextMenu } from '../../shared/contextMenu';
import { plannedKind } from './galleryQuery';
import { captionHeight, columnCount, galleryGap, plateHeight } from './galleryLayout';
import type { Arrangement, Density } from './galleryLayout';
import { prepareGalleryThumbnail } from './galleryPreparation';

import { AssetPlate, PlannedPlate } from './GalleryPlates';
import type { CardStamp } from './GalleryPlates';
import { GalleryScroller } from './GalleryScrollbar';
import { GallerySelection, onlyPlans, watchSelectionScope } from './gallerySelection';
import type { PathSelection } from './gallerySelection';
import { SelectionBar } from './SelectionBar';
import { CreateSet } from './CreateSet';
import type { FolderSetSeed } from './CreateSet';
import { AddToSet } from './AddToSet';
import { SetPlate } from './SetPlate';
import { buildMovePayload } from './taxonomyManage';
import type { AssetDragPayload, DragPayload } from './taxonomyManage';

type SetMove = { set: SetRef; revision: string; trigger: HTMLElement };

function cardContext(
  open: (x: number, y: number, el: HTMLElement) => void,
) {
  return {
    onContextMenu(event: MouseEvent<HTMLElement>) {
      if (shouldUseNativeContextMenu(event.target)) return;
      event.preventDefault();
      open(event.clientX, event.clientY, event.currentTarget);
    },
    onContextKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
      if (!isContextMenuKey(event)) return;
      event.preventDefault();
      const el = event.currentTarget;
      const rect = el.getBoundingClientRect();
      open(rect.left + Math.min(rect.width * 0.5, 120), rect.top + 36, el);
    },
  };
}

function startCardDrag(event: DragEvent<HTMLElement>, payload: AssetDragPayload) {
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('application/x-repograph-assets', JSON.stringify({ paths: payload.paths, sets: payload.sets }));
  event.dataTransfer.setData('text/plain', payload.singleLabel ?? `${payload.count} 件素材`);
}

type TileActions = {
  assetUrl: (path: string, preview?: boolean, fromSet?: string | null) => string;
  setUrl: (id: string) => string;
  rememberOrigin: (event: MouseEvent<HTMLAnchorElement>) => void;
  confirm: (set: SetRef) => Promise<void>;
  openAssetContextMenu: (asset: AssetItem, x: number, y: number, trigger: HTMLElement) => void;
  openSetContextMenu: (set: SetRef, x: number, y: number, trigger: HTMLElement) => void;
  assetDrag: (asset: AssetItem) => AssetDragPayload;
  onStartAssetDrag: (payload: AssetDragPayload) => void;
  onEndDrag: () => void;
  toggleAsset: (path: string, index: number, chunk: readonly AssetItem[], range: boolean) => void;
};

const GalleryTile = memo(function GalleryTile({ asset, set, stamp, reviewFields, current, writable, canApprove, dragging, index,
  chunk, picked, disabled, actions }: {
  asset: AssetItem; set: SetRef | null; stamp: CardStamp | null; reviewFields: ReviewField[];
  current: boolean; writable: boolean; canApprove: boolean; dragging: boolean; index: number;
  chunk?: readonly AssetItem[]; picked: boolean; disabled: boolean; actions: TileActions;
}) {
  const { assetUrl, setUrl, rememberOrigin, openAssetContextMenu, openSetContextMenu, confirm, assetDrag, onStartAssetDrag, onEndDrag, toggleAsset } = actions;
  const drag = writable ? { dragging, onEnd: onEndDrag, onStart(event: DragEvent<HTMLElement>) {
    const payload: AssetDragPayload = set ? {
      kind: 'assets',
      ...buildMovePayload({ sets: [set.id], singleLabel: set.title, sourceOfSet: () => asset.category ?? UNCATEGORIZED }),
      setSize: set.size,
    } : assetDrag(asset);
    startCardDrag(event, payload);
    onStartAssetDrag(payload);
  } } : undefined;
  if (set) {
    return <SetPlate set={set} cover={asset} href={setUrl(set.id)} previewHref={assetUrl(asset.path, true, set.id)}
      approve={canApprove ? () => void confirm(set) : undefined} current={current} rememberOrigin={rememberOrigin} drag={drag}
      {...cardContext((x, y, el) => openSetContextMenu(set, x, y, el))} />;
  }
  return <AssetPlate asset={asset} stamp={stamp} reviewFields={reviewFields} navigation={{ href: assetUrl(asset.path), current, rememberOrigin }}
    previewHref={assetUrl(asset.path, true)} choice={chunk ? { picked, disabled, toggle: range => toggleAsset(asset.path, index, chunk, range) } : null}
    drag={drag} {...cardContext((x, y, el) => openAssetContextMenu(asset, x, y, el))} />;
});

export function GalleryWall({ query, plans, revision, readonlyReason, stamp, selected, assetUrl, planUrl, setUrl, rememberOrigin,
  categories, nodes, maxLeaf, reviewFields, tools, filterPanel, density, arrange, tagClearHref, page: collapsedPage, pages, onOpenSet,
  taxonomyEditable, drag, clearSelectionSignal, onStartAssetDrag, onEndDrag, onSelectionActiveChange, onManageAction, hash, filterKey }: {
  hash: string; filterKey: string;
  tools: ReactNode; filterPanel: ReactNode; density: Density; arrange: Arrangement; revision: string | null; readonlyReason: string | null; categories: CategoryIndex; reviewFields: ReviewField[];
  nodes: TaxNode[]; maxLeaf: number | null;
  tagClearHref: string | null;
  query: AssetQuery; plans: PlannedItem[];
  stamp: CardStamp | null; selected: string; assetUrl: (path: string, preview?: boolean, fromSet?: string | null) => string; planUrl: (id: string) => string;
  setUrl: (id: string) => string; onOpenSet: (id: string, snapshot: string) => void;
  page: CatalogPage | null;
  pages: AssetPageRead;
  rememberOrigin: (event: MouseEvent<HTMLAnchorElement>) => void;
  taxonomyEditable: boolean;
  drag: DragPayload | null;
  clearSelectionSignal: number;
  onStartAssetDrag: (payload: AssetDragPayload) => void;
  onEndDrag: () => void;
  onSelectionActiveChange: (active: boolean) => void;
  onManageAction: (notice: ManageNotice) => void;
}) {
  const [setDialog, setSetDialog] = useState<'create' | 'join' | { kind: 'folder'; seed: FolderSetSeed } | null>(null);
  const [moveOpenSignal, setMoveOpenSignal] = useState(0);
  const [moving, setMoving] = useState(false);
  const [contextMenu, setContextMenu] = useState<
    | { kind: 'asset'; x: number; y: number; paths: string[]; focusPath: string; grouped: boolean; trigger: HTMLElement; draft: PathSelection | null }
    | { kind: 'set'; x: number; y: number; set: SetRef; revision: string | null; trigger: HTMLElement }
    | null
  >(null);
  const [setMove, setSetMove] = useState<SetMove | null>(null);
  const dismissSetMove = useCallback(() => setSetMove(null), []);
  const openSelectionMove = useCallback(() => setMoveOpenSignal(count => count + 1), []);
  const { meta, refresh } = useMeta();
  const [selection] = useState(() => new GallerySelection(api, () => window.location.hash));
  const state = useSyncExternalStore(selection.subscribe, selection.snapshot, selection.snapshot);
  const selectingFiles = !!state.draft && query.sets === 'collapse' && !onlyPlans(query);
  const fileQuery = useMemo(() => query.sets ? { ...query, sets: undefined } : query, [query]);
  const filePages = useAssetPage(selectingFiles ? fileQuery : null, { layout: true });
  const filePage = filePages.resource.state === 'ready' ? filePages.resource.data : null;
  const activePages = filePage ? filePages : pages;
  const page = filePage ?? collapsedPage;
  const selectionPage = selectingFiles ? filePage : page;
  const { resource, retry } = selectingFiles ? filePages : pages;
  useLayoutEffect(() => watchSelectionScope(selection, window, () => window.location.hash === hash), [selection, hash]);
  useLayoutEffect(dismissSetMove, [dismissSetMove, revision, selected, clearSelectionSignal]);
  useLayoutEffect(() => {
    setContextMenu(null);
    setSetDialog(null);
  }, [filterKey]);
  useEffect(() => { if (state.notice?.kind === 'denied') refresh(); }, [state.notice, refresh]);
  useEffect(() => {
    if (!state.draft) setSetDialog(current => current === 'create' || current === 'join' ? null : current);
  }, [state.draft]);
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
  const revalidating = state.draft !== null && state.draft.revision !== revision;
  const selectionWritable = readonlyReason === null && !revalidating;
  const canMove = selectionWritable && state.working === null && !moving && revision !== null;
  useEffect(() => {
    if (!hasSelectedItems || !canMove) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isMoveShortcut(event)) return;
      event.preventDefault();
      openSelectionMove();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasSelectedItems, canMove, openSelectionMove]);
  const firstByPath = useMemo(() => new Map(selectionPage?.items.map(item => [item.path, item])), [selectionPage]);
  useLayoutEffect(() => {
    if (!state.draft || state.working === 'submit' || !revision || state.draft.revision === revision || selectionPage?.revision !== revision) return;
    const controller = new AbortController();
    void selection.reconcile(revision, firstByPath, selectionPage.total > selectionPage.items.length, fileQuery, controller.signal);
    return () => controller.abort();
  }, [selection, state.draft, state.working, revision, selectionPage, firstByPath, fileQuery]);
  const generation = page?.generation;
  const { cached } = activePages;
  const selectionPayload = useCallback(({ paths }: PathSelection) => {
    const onlyPath = paths.size === 1 ? paths.values().next().value : undefined;
    const found = new Map<string, AssetItem>();
    if (generation !== undefined) for (const chunk of cached(generation)) {
      for (const item of chunk.items) if (paths.has(item.path)) found.set(item.path, item);
    }
    return buildMovePayload({
      paths,
      sourceOfPath: path => found.get(path)?.category ?? UNCATEGORIZED,
      singleLabel: onlyPath === undefined ? undefined : found.get(onlyPath)?.name,
    });
  }, [cached, generation]);
  async function handleMove(destination: { category: string | null } | { label: string; parent: string | null }) {
    const target = activeSetMove ?? selection.moveDraft();
    if (!canMove || !target || target.revision !== revision || ('label' in destination && !taxonomyEditable)) return;
    setMoving(true);
    try {
      const source = 'set' in target && 'label' in destination ? (await api.set(target.set.id)).category : undefined;
      const payload = 'set' in target ? buildMovePayload({
        sets: [target.set.id], singleLabel: target.set.title, sourceOfSet: () => source,
      }) : selectionPayload(target);
      const { paths, sets, count, singleLabel, sourceCategories } = payload;
      const subject = singleLabel ? `「${singleLabel}」` : ` ${number.format(count)} 件`;
      let notice: ManageNotice;
      if ('label' in destination) {
        const { label, parent } = destination;
        const { item } = await api.createAssetCategory({ parent, label, paths, sets }, target.revision);
        notice = {
          message: `已建立「${label}」並移入${subject}`,
          undoable: true,
          rehomeTarget: { id: item.id, label, sources: sourceCategories },
        };
      } else {
        const { category } = destination;
        await api.moveAssets({ category, paths, sets }, target.revision);
        const targetLabel = category ? categoryPath(categories, category) : '未分類';
        notice = { message: `已將${subject}移至「${targetLabel}」`, undoable: true };
      }
      if (!('set' in target)) selection.reset();
      onManageAction(notice);
    } catch (error) {
      onManageAction({ message: errorMessage(error), undoable: false, tone: 'error', durationMs: 5000 });
    } finally {
      setMoving(false);
    }
  }
  const openAssetContextMenu = useCallback((asset: AssetItem, x: number, y: number, trigger: HTMLElement) => {
    const resolved = resolveAssetContextTarget(asset.path, selection.snapshot().draft?.paths);
    if (!resolved.preserveSelection) selection.selectOnly(asset.path, revision);
    const draft = selection.snapshot().draft;
    setContextMenu({ kind: 'asset', x, y, paths: resolved.paths, focusPath: asset.path, grouped: !!asset.set, trigger,
      draft: draft?.paths.has(asset.path) ? draft : null });
  }, [selection, revision]);
  const openSetContextMenu = useCallback((set: SetRef, x: number, y: number, trigger: HTMLElement) => {
    setContextMenu({ kind: 'set', x, y, set, revision, trigger });
  }, [revision]);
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
  const contextMenuItems = useMemo<ContextMenuItem[]>(() => {
    if (!contextMenu) return [];
    if (contextMenu.kind === 'set') {
      const { set: targetSet, revision: token, trigger } = contextMenu;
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
          disabled: !canMove || token !== revision,
          title: readonlyReason ?? undefined,
          onSelect: () => {
            if (token !== null) setSetMove({ set: targetSet, revision: token, trigger });
          },
        },
      ];
    }
    const { paths, focusPath } = contextMenu;
    const count = paths.length;
    const canFolderSet = focusPath.includes('/') && !contextMenu.grouped;
    return [
      {
        id: 'move-assets',
        label: count > 1 ? `移動 ${number.format(count)} 件到類別…` : '移到類別…',
        icon: <FolderInput size={15} aria-hidden="true" />,
        disabled: !canMove || !contextMenu.draft || contextMenu.draft !== state.draft,
        title: readonlyReason ?? undefined,
        onSelect: () => {
          if (selection.moveDraft(contextMenu.draft)) openSelectionMove();
        },
      },
      ...(canFolderSet ? [{
        id: 'create-folder-set',
        label: '從同資料夾建立素材組…',
        icon: <Layers3 size={15} aria-hidden="true" />,
        disabled: !canMove,
        title: readonlyReason ?? undefined,
        onSelect: () => setSetDialog({ kind: 'folder', seed: { path: focusPath, selectedPaths: paths } }),
      }] : []),
      {
        id: 'join-set',
        label: count > 1 ? `將 ${number.format(count)} 件加入素材組…` : '加入素材組…',
        icon: <FolderPlus size={15} aria-hidden="true" />,
        disabled: !canMove || !state.draft,
        title: readonlyReason ?? undefined,
        onSelect: () => setSetDialog('join'),
      },
      {
        id: 'copy-path',
        label: count > 1 ? `複製相對路徑（${number.format(count)} 筆）` : '複製相對路徑',
        icon: <Copy size={15} aria-hidden="true" />,
        separated: true,
        onSelect: () => { void copyRelativePaths(paths); },
      },
    ];
  }, [contextMenu, canMove, onOpenSet, openSelectionMove, readonlyReason, revision, selection, state.draft, state.working]);
  const scroller = useRef<HTMLDivElement>(null);
  const readOffset = useRef<(offset: number, scrolling: boolean) => void>(null);
  const lastFilter = useRef(filterKey);
  const [initialRect] = useState(() => ({ width: 0, height: window.innerHeight }));
  const [width, setWidth] = useState(0);
  const [aspect, setAspect] = useState(1.65);
  const columns = columnCount(width, density);
  const cellWidth = Math.max(1, (width - (columns - 1) * galleryGap) / columns);
  const confirming = useRef(false);
  const confirm = useCallback(async (set: SetRef) => {
    if (!revision || readonlyReason || confirming.current || set.state !== 'proposed') return;
    confirming.current = true;
    try {
      await api.confirmSet(set.id, {}, revision);
      onManageAction({ message: `已核准整套「${set.title}」`, undoable: true });
    } catch (error) {
      onManageAction({ message: errorMessage(error), undoable: false, tone: 'error' });
    } finally { confirming.current = false; }
  }, [revision, readonlyReason, onManageAction]);
  useLayoutEffect(() => {
    const host = scroller.current;
    if (!host) return;
    setAspect(Number(getComputedStyle(host).getPropertyValue('--card-aspect')));
    const adjust = () => setWidth(host.clientWidth);
    adjust();
    const observer = new ResizeObserver(adjust);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const assetCount = page?.total ?? 0;
  const plates = page ? assetCount + plans.length : 0;
  const layout = arrange === 'masonry' ? page?.layout : undefined;
  const getItemKey = useMemo(() => (i: number) => i, [cellWidth, aspect, arrange, layout]);
  const grid = useVirtualizer({ count: width ? plates : 0, lanes: columns, gap: galleryGap, laneAssignmentMode: 'estimate', getScrollElement: () => scroller.current,
    initialRect, getItemKey,
    estimateSize: i => plateHeight(cellWidth, aspect, arrange, layout?.[i]),
    observeElementOffset(instance, update) {
      readOffset.current = update;
      const release = observeElementOffset(instance, update);
      return () => { release?.(); readOffset.current = null; };
    },
    useFlushSync: false, overscan: 2 });
  useLayoutEffect(() => { grid.measure(); }, [grid, cellWidth, aspect, arrange, layout]);
  useLayoutEffect(() => {
    if (lastFilter.current === filterKey) return;
    lastFilter.current = filterKey;
    if (scroller.current) scroller.current.scrollTop = 0;
    readOffset.current?.(0, false);
  }, [filterKey]);
  const visible = grid.getVirtualItems();
  const rowHeight = arrange === 'grid' ? plateHeight(cellWidth, aspect, arrange) : 0;
  const gridBackdrop = arrange === 'grid' && width > 0 && plates >= columns ? {
    '--grid-tile': `${cellWidth}px`,
    '--grid-size': `${rowHeight}px`,
    '--grid-gap': `${galleryGap}px`,
    '--grid-image': `${rowHeight - captionHeight}px`,
    '--grid-rows': `${Math.floor(plates / columns) * (rowHeight + galleryGap) - galleryGap}px`,
  } : undefined;
  const direction = grid.scrollDirection;
  const first = visible[0]?.index ?? 0;
  const last = visible.at(-1)?.index ?? -1;
  const ahead = columns * 6;
  const from = Math.max(0, direction === 'forward' ? first : first - ahead);
  const to = Math.min(assetCount - 1, direction === 'backward' ? last : last + ahead);
  const indices = useMemo(() => {
    if (last < 0 || to < from) return [];
    const result = [from];
    for (let offset = from - from % assetPageSize + assetPageSize; offset <= to; offset += assetPageSize) result.push(offset);
    return result;
  }, [last, from, to]);
  const assetWindow = useAssetWindow(filePage ? fileQuery : query, page, indices);
  const { get } = assetWindow;
  useEffect(() => {
    if (last < 0) return;
    for (let i = from; i <= to; i++) {
      const item = get(i);
      if (item && meta) void prepareGalleryThumbnail(item, !!query.sets && !selectingFiles, meta.repo_root);
    }
  }, [get, from, to, last, query.sets, selectingFiles, meta?.repo_root]);
  const reportedErrors = new Set<number>();

  const toggleAsset = useCallback((path: string, index: number, chunk: readonly AssetItem[], range: boolean) => {
    const anchor = selection.snapshot().draft?.anchor;
    if (range && anchor && !chunk.some(item => item.path === anchor)) {
      void selection.toggleRange(fileQuery, path);
    } else {
      selection.toggle(chunk, index % assetPageSize, range);
    }
  }, [fileQuery, selection]);
  const assetDrag = useCallback((asset: AssetItem): AssetDragPayload => {
    const { draft } = selection.snapshot();
    return { kind: 'assets', ...(draft?.paths.has(asset.path) ? selectionPayload(draft) : buildMovePayload({
      paths: [asset.path], singleLabel: asset.name, sourceOfPath: () => asset.category ?? UNCATEGORIZED,
    })) };
  }, [selection, selectionPayload]);
  const actions = useMemo<TileActions>(() => ({
    assetUrl, setUrl, rememberOrigin, confirm, openAssetContextMenu, openSetContextMenu, assetDrag, onStartAssetDrag, onEndDrag, toggleAsset,
  }), [assetUrl, setUrl, rememberOrigin, confirm, openAssetContextMenu, openSetContextMenu, assetDrag, onStartAssetDrag, onEndDrag, toggleAsset]);
  const writable = readonlyReason === null;
  const waitingFiles = selectingFiles && !filePage;
  const assetDragging = drag?.kind === 'assets' ? drag : null;

  const activeSetMove = canMove && !state.draft && setMove?.revision === revision ? setMove : null;
  const movePicker = <TreePicker
    label="移到類別" placeholder="移到類別…" shortcut="M" triggerClassName="button"
    nodes={nodes} maxLeaf={maxLeaf} value={null} clearLabel="未分類"
    disabled={!canMove || (!activeSetMove && !hasSelectedItems)} openSignal={moveOpenSignal}
    anchor={activeSetMove?.trigger} onDismiss={activeSetMove ? dismissSetMove : undefined}
    onChange={category => void handleMove({ category })}
    onCreate={taxonomyEditable ? (label, parent) => void handleMove({ label, parent }) : undefined}
  />;

  return <div className="wall-host">
    <div className="wall-caption" aria-label="畫廊工具列">
      {tools}
      <button type="button" className="selection-toggle" data-selection={state.draft ? 'cancel' : 'enter'}
        aria-expanded={!!state.draft} aria-controls={state.draft ? 'gallery-selection' : undefined}
        disabled={state.working === 'submit' || (!state.draft && (!revision || !page))} title={!revision || !page ? '讀取素材與圖錄後即可選取。' : undefined}
        onClick={() => state.draft ? selection.reset() : selection.enter(revision)}>
        {state.draft ? <><X size={15} />取消選取</> : <><ListChecks size={16} />選取素材</>}</button>
    </div>
    {filterPanel}
    <SelectionBar state={state} readonlyReason={readonlyReason} revalidating={revalidating} hasMedia={!!page?.total} reviewFields={reviewFields} expandedForSelection={selectingFiles}
      collect={() => void selection.collect(fileQuery)} clear={() => selection.clear()}
      submit={() => void selection.submit(selectionWritable, revision)} dismiss={selection.reset}
      create={() => setSetDialog('create')} join={() => setSetDialog('join')}
      move={movePicker} />
    {setDialog === 'create' && state.draft && <CreateSet count={state.draft.paths.size} nodes={nodes} maxLeaf={maxLeaf} writable={selectionWritable}
      onClose={() => setSetDialog(null)} onCreate={async (title, category) => {
        const snapshot = window.location.hash;
        const set = await selection.create(title, category, revision, api.createSet);
        if (set) {
          onManageAction({ message: `已建立素材組「${set.title}」（${number.format(set.members.length)} 件）`, undoable: true });
          onOpenSet(set.id, snapshot);
        }
      }} />}
    {setDialog && typeof setDialog === 'object' && <CreateSet key={setDialog.seed.path} count={setDialog.seed.selectedPaths.length}
      folder={setDialog.seed} nodes={nodes} maxLeaf={maxLeaf} writable={readonlyReason === null}
      onClose={() => setSetDialog(null)} onCreate={async (title, category, pickedPaths, previewRevision) => {
        if (!previewRevision) throw new Error('正在讀取圖錄版本，請稍候再試。');
        if (!pickedPaths || pickedPaths.length < 2) throw new Error('請至少勾選 2 件素材。');
        const snapshot = window.location.hash;
        const { item: set } = await api.createSet({ title, category, paths: pickedPaths }, previewRevision);
        setSetDialog(null);
        selection.reset();
        onManageAction({ message: `已建立素材組「${set.title}」（${number.format(set.members.length)} 件）`, undoable: true });
        onOpenSet(set.id, snapshot);
      }} />}
    {setDialog === 'join' && state.draft && <AddToSet count={state.draft.paths.size} writable={selectionWritable}
      onClose={() => setSetDialog(null)} onAdd={async id => {
        const snapshot = window.location.hash;
        const set = await selection.join(id, revision, api.patchSet);
        if (set) onOpenSet(set.id, snapshot);
      }} />}
    {activeSetMove && movePicker}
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
    <GalleryScroller scroller={scroller}>
      {!page && (resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Loading>讀取資產…</Loading>)}
      {page && !plates && (tagClearHref
        ? <Empty title="沒有同時符合所選標籤與其他篩選的素材"><a className="gallery-empty-link" href={tagClearHref}>清除標籤篩選</a></Empty>
        : <Empty title="沒有符合條件的資產">調整上方條件，或清除篩選重新瀏覽。</Empty>)}
      <div className="plate-wall" role="list" data-layout={arrange} style={{ height: grid.getTotalSize(), ...gridBackdrop } as CSSProperties}>
        {visible.map(cell => {
          const i = cell.index;
          const asset = waitingFiles ? undefined : assetWindow.get(i);
          const plan = i >= assetCount ? plans[i - assetCount] : undefined;
          let plate: ReactNode;
          if (asset) {
            const set = query.sets && !selectingFiles ? asset.set : null;
            plate = <GalleryTile asset={asset} set={set} stamp={stamp?.path === asset.path ? stamp : null} reviewFields={reviewFields}
              current={selected === (set ? set.id : asset.path)} writable={writable} canApprove={writable && revision !== null}
              dragging={!!(set ? assetDragging?.sets.includes(set.id) : assetDragging?.paths.includes(asset.path))}
              index={i} chunk={state.draft ? assetWindow.items(i) : undefined} picked={!!state.draft?.paths.has(asset.path)}
              disabled={!!state.working} actions={actions} />;
          } else if (plan) {
            plate = <PlannedPlate key={plan.id} plan={plan} selecting={!!state.draft} navigation={{ rememberOrigin,
              href: plan.fulfilled ? (plannedKind(plan.target_path) ? assetUrl(plan.target_path) : href('tree', { path: plan.target_path })) : planUrl(plan.id),
              current: selected === (plan.fulfilled ? plan.target_path : plan.id) }} />;
          } else {
            const error = waitingFiles && resource.state === 'error' ? resource.error : assetWindow.error(i);
            const offset = waitingFiles ? 0 : Math.floor(i / assetPageSize);
            if (!reportedErrors.has(offset)) {
              reportedErrors.add(offset);
              plate = <div className="atlas-card plate plate-retry">{error
                ? <Failure error={error} retry={waitingFiles ? retry : () => assetWindow.retry(i)} />
                : <Loading>讀取資產…</Loading>}</div>;
            } else {
              plate = <div className="atlas-card plate plate-placeholder" aria-hidden="true"><span className="plate-image" /><span className="plate-caption" /></div>;
            }
          }
          return <div key={asset?.path ?? plan?.id ?? i} role="presentation" className="plate-cell" style={{ width: cellWidth, height: cell.size,
            transform: `translate(${cell.lane * (cellWidth + galleryGap)}px, ${cell.start}px)`, '--plate-height': `${cell.size - captionHeight - 2}px` } as CSSProperties}>{plate}</div>;
        })}
      </div>
    </GalleryScroller>
  </div>;
}
