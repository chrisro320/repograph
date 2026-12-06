import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, DragEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent, ReactNode } from 'react';
import { observeElementOffset, useVirtualizer } from '@tanstack/react-virtual';
import { Copy, FolderInput, FolderOpen, FolderPlus, Layers3, ListChecks } from 'lucide-react';
import type { AssetItem, PlannedItem, ReviewField, SetRef, TaxNode } from '@contract';
import { assetPageSize, errorMessage, useAssetWindow, useMeta } from '../../api/hooks';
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
import { GallerySelection, onlyPlans } from './gallerySelection';
import type { PathSelection } from './gallerySelection';
import { SelectionBar } from './SelectionBar';
import { CreateSet } from './CreateSet';
import type { FolderSetSeed } from './CreateSet';
import { AddToSet } from './AddToSet';
import { SetPlate } from './SetPlate';
import { buildMovePayload } from './taxonomyManage';
import type { AssetDragPayload, DragPayload } from './taxonomyManage';

type CardMove = { payload: AssetDragPayload; revision: string; trigger: HTMLElement };

function cardContext(
  open: (x: number, y: number, el: HTMLElement) => void, move?: (el: HTMLElement) => void,
) {
  return {
    onContextMenu(event: MouseEvent<HTMLElement>) {
      if (shouldUseNativeContextMenu(event.target)) return;
      event.preventDefault();
      open(event.clientX, event.clientY, event.currentTarget);
    },
    onContextKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
      const el = event.currentTarget;
      if (move && isMoveShortcut(event)) {
        event.preventDefault();
        move(el);
        return;
      }
      if (!isContextMenuKey(event)) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      open(rect.left + Math.min(rect.width * 0.5, 120), rect.bottom, el);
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
  openMove: (payload: AssetDragPayload, trigger: HTMLElement) => void;
  toggleAsset: (path: string, index: number, chunk: readonly AssetItem[], range: boolean) => void;
};

const GalleryTile = memo(function GalleryTile({ asset, set, stamp, reviewFields, current, writable, canApprove, dragging, index,
  chunk, picked, disabled, actions }: {
  asset: AssetItem; set: SetRef | null; stamp: CardStamp | null; reviewFields: ReviewField[];
  current: boolean; writable: boolean; canApprove: boolean; dragging: boolean; index: number;
  chunk?: readonly AssetItem[]; picked: boolean; disabled: boolean; actions: TileActions;
}) {
  const { assetUrl, setUrl, rememberOrigin, openAssetContextMenu, openSetContextMenu, confirm, assetDrag, onStartAssetDrag, onEndDrag, toggleAsset, openMove } = actions;
  const payload = (): AssetDragPayload => set ? {
    kind: 'assets',
    ...buildMovePayload({ sets: [set.id], singleLabel: set.title, sourceOfSet: () => asset.category ?? UNCATEGORIZED }),
    setSize: set.size,
  } : assetDrag(asset);
  const drag = writable ? { dragging, onEnd: onEndDrag, onStart(event: DragEvent<HTMLElement>) {
    const target = payload();
    startCardDrag(event, target);
    onStartAssetDrag(target);
  } } : undefined;
  const move = writable && !chunk ? (trigger: HTMLElement) => openMove(payload(), trigger) : undefined;
  const menu = (trigger: HTMLElement) => {
    const rect = trigger.getBoundingClientRect();
    if (set) openSetContextMenu(set, rect.left, rect.bottom, trigger);
    else openAssetContextMenu(asset, rect.left, rect.bottom, trigger);
  };
  if (set) {
    return <SetPlate set={set} cover={asset} href={setUrl(set.id)} previewHref={assetUrl(asset.path, true, set.id)}
      approve={canApprove ? () => void confirm(set) : undefined} current={current} rememberOrigin={rememberOrigin} drag={drag} move={move} menu={menu}
      {...cardContext((x, y, el) => openSetContextMenu(set, x, y, el), move)} />;
  }
  return <AssetPlate asset={asset} stamp={stamp} reviewFields={reviewFields} navigation={{ href: assetUrl(asset.path), current, rememberOrigin }}
    previewHref={assetUrl(asset.path, true)} choice={chunk ? { picked, disabled, toggle: range => toggleAsset(asset.path, index, chunk, range) } : null}
    drag={drag} move={move} menu={menu} {...cardContext((x, y, el) => openAssetContextMenu(asset, x, y, el), move)} />;
});

export function GalleryWall({ query, plans, revision, readonlyReason, stamp, selected, assetUrl, planUrl, setUrl, rememberOrigin,
  categories, nodes, maxLeaf, reviewFields, tools, filterPanel, density, arrange, tagClearHref, page: collapsedPage, pages, onOpenSet,
  taxonomyEditable, drag, clearSelectionSignal, onStartAssetDrag, onEndDrag, onSelectionActiveChange, onManageAction, onSelectFiles, hash, filterKey }: {
  hash: string; filterKey: string; onSelectFiles: () => string;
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
  const [setDialog, setSetDialog] = useState<'create' | 'join' | { kind: 'folder'; seed: FolderSetSeed } | { kind: 'join'; paths: string[] } | null>(null);
  const [moveOpenSignal, setMoveOpenSignal] = useState(0);
  const [moving, setMoving] = useState(false);
  const [contextMenu, setContextMenu] = useState<
    | { kind: 'asset'; x: number; y: number; paths: string[]; asset: AssetItem; trigger: HTMLElement; batch: boolean }
    | { kind: 'set'; x: number; y: number; set: SetRef; trigger: HTMLElement }
    | null
  >(null);
  const [cardMove, setCardMove] = useState<CardMove | null>(null);
  const dismissCardMove = useCallback(() => setCardMove(null), []);
  const openSelectionMove = useCallback(() => setMoveOpenSignal(count => count + 1), []);
  const { meta, refresh } = useMeta();
  const selectionScope = useRef(filterKey);
  const selectionToggle = useRef<HTMLButtonElement>(null);
  const pendingSelection = useRef<{ hash: string; offset: number } | null>(null);
  const [selection] = useState(() => new GallerySelection(api, () => selectionScope.current));
  const state = useSyncExternalStore(selection.subscribe, selection.snapshot, selection.snapshot);
  const { resource, retry } = pages;
  const page = collapsedPage;
  useLayoutEffect(() => {
    selectionScope.current = filterKey;
    selection.reset();
  }, [filterKey, selection]);
  useLayoutEffect(dismissCardMove, [dismissCardMove, revision, selected, clearSelectionSignal]);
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
      selection.clear();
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
  const firstByPath = useMemo(() => new Map(page?.items.map(item => [item.path, item])), [page]);
  useLayoutEffect(() => {
    if (!state.draft || state.working === 'submit' || !revision || state.draft.revision === revision || page?.revision !== revision) return;
    const controller = new AbortController();
    void selection.reconcile(revision, firstByPath, page.total > page.items.length, query, controller.signal);
    return () => controller.abort();
  }, [selection, state.draft, state.working, revision, page, firstByPath, query]);
  const generation = page?.generation;
  const { cached } = pages;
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
  const openMove = useCallback((payload: AssetDragPayload, trigger: HTMLElement) => {
    if (canMove && revision !== null) setCardMove({ payload, revision, trigger });
  }, [canMove, revision]);
  async function handleMove(destination: { category: string | null } | { label: string; parent: string | null }, direct?: CardMove) {
    const target = direct ?? selection.moveDraft();
    if (!canMove || !target || target.revision !== revision || ('label' in destination && !taxonomyEditable)) return;
    setMoving(true);
    try {
      const payload = 'payload' in target ? target.payload : selectionPayload(target);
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
      if (!direct) {
        selection.clear();
        selectionToggle.current?.focus({ preventScroll: true });
      }
      onManageAction(notice);
    } catch (error) {
      onManageAction({ message: errorMessage(error), undoable: false, tone: 'error', durationMs: 5000 });
    } finally {
      setMoving(false);
    }
  }
  const openAssetContextMenu = useCallback((asset: AssetItem, x: number, y: number, trigger: HTMLElement) => {
    const resolved = resolveAssetContextTarget(asset.path, selection.snapshot().draft?.paths);
    setContextMenu({ kind: 'asset', x, y, paths: resolved.paths, asset, trigger,
      batch: resolved.preserveSelection });
  }, [selection]);
  const openSetContextMenu = useCallback((set: SetRef, x: number, y: number, trigger: HTMLElement) => {
    setContextMenu({ kind: 'set', x, y, set, trigger });
  }, []);
  const closeContextMenu = useCallback((restoreFocus: boolean) => {
    setContextMenu(current => {
      if (restoreFocus && current) {
        window.requestAnimationFrame(() => {
          if (current.trigger?.isConnected) {
            current.trigger.focus({ preventScroll: true });
            return;
          }
          const selector = current.kind === 'asset'
            ? `[data-plate-path="${CSS.escape(current.asset.path)}"]`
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
      const { set: targetSet, trigger } = contextMenu;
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
          disabled: !canMove,
          title: readonlyReason ?? undefined,
          onSelect: () => openMove({ kind: 'assets', ...buildMovePayload({
            sets: [targetSet.id], singleLabel: targetSet.title,
          }) }, trigger),
        },
      ];
    }
    const { paths, asset, trigger, batch } = contextMenu;
    const count = paths.length;
    const canFolderSet = asset.path.includes('/') && !asset.set;
    return [
      {
        id: 'move-assets',
        label: count > 1 ? `移動 ${number.format(count)} 件到類別…` : '移到類別…',
        icon: <FolderInput size={15} aria-hidden="true" />,
        disabled: !canMove,
        title: readonlyReason ?? undefined,
        onSelect: () => {
          if (batch) openSelectionMove();
          else openMove({ kind: 'assets', ...buildMovePayload({
            paths: [asset.path], singleLabel: asset.name, sourceOfPath: () => asset.category ?? UNCATEGORIZED,
          }) }, trigger);
        },
      },
      ...(canFolderSet ? [{
        id: 'create-folder-set',
        label: '從同資料夾建立素材組…',
        icon: <Layers3 size={15} aria-hidden="true" />,
        disabled: !canMove,
        title: readonlyReason ?? undefined,
        onSelect: () => setSetDialog({ kind: 'folder', seed: { path: asset.path, selectedPaths: paths } }),
      }] : []),
      {
        id: 'join-set',
        label: count > 1 ? `將 ${number.format(count)} 件加入素材組…` : '加入素材組…',
        icon: <FolderPlus size={15} aria-hidden="true" />,
        disabled: !canMove,
        title: readonlyReason ?? undefined,
        onSelect: () => setSetDialog(batch ? 'join' : { kind: 'join', paths }),
      },
      {
        id: 'copy-path',
        label: count > 1 ? `複製相對路徑（${number.format(count)} 筆）` : '複製相對路徑',
        icon: <Copy size={15} aria-hidden="true" />,
        separated: true,
        onSelect: () => { void copyRelativePaths(paths); },
      },
    ];
  }, [contextMenu, canMove, onOpenSet, openMove, openSelectionMove, readonlyReason]);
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
    const offset = pendingSelection.current?.hash === hash ? pendingSelection.current.offset : 0;
    if (scroller.current) scroller.current.scrollTop = offset;
    readOffset.current?.(offset, false);
  }, [filterKey, hash]);
  useLayoutEffect(() => {
    if (pendingSelection.current?.hash !== hash || !revision || !page) return;
    pendingSelection.current = null;
    selection.enter(revision);
    selectionToggle.current?.focus({ preventScroll: true });
  }, [hash, revision, page, selection]);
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
  const assetWindow = useAssetWindow(query, page, indices);
  const { get } = assetWindow;
  useEffect(() => {
    if (last < 0) return;
    for (let i = from; i <= to; i++) {
      const item = get(i);
      if (item && meta) void prepareGalleryThumbnail(item, !!query.sets, meta.repo_root);
    }
  }, [get, from, to, last, query.sets, meta?.repo_root]);
  const reportedErrors = new Set<number>();

  const toggleAsset = useCallback((path: string, index: number, chunk: readonly AssetItem[], range: boolean) => {
    const anchor = selection.snapshot().draft?.anchor;
    if (range && anchor && !chunk.some(item => item.path === anchor)) {
      void selection.toggleRange(query, path);
    } else {
      selection.toggle(chunk, index % assetPageSize, range);
    }
  }, [query, selection]);
  const assetDrag = useCallback((asset: AssetItem): AssetDragPayload => {
    const { draft } = selection.snapshot();
    if (draft?.paths.has(asset.path)) return { kind: 'assets', fromSelection: true, ...selectionPayload(draft) };
    return { kind: 'assets', ...buildMovePayload({
      paths: [asset.path], singleLabel: asset.name, sourceOfPath: () => asset.category ?? UNCATEGORIZED,
    }) };
  }, [selection, selectionPayload]);
  const actions = useMemo<TileActions>(() => ({
    assetUrl, setUrl, rememberOrigin, confirm, openAssetContextMenu, openSetContextMenu, assetDrag, onStartAssetDrag, onEndDrag, toggleAsset, openMove,
  }), [assetUrl, setUrl, rememberOrigin, confirm, openAssetContextMenu, openSetContextMenu, assetDrag, onStartAssetDrag, onEndDrag, toggleAsset, openMove]);
  const writable = readonlyReason === null;
  const assetDragging = drag?.kind === 'assets' ? drag : null;

  const activeCardMove = canMove && cardMove?.revision === revision ? cardMove : null;
  const movePicker = (direct?: CardMove) => <TreePicker
    label="移到類別" placeholder="移到類別…" shortcut="M" triggerClassName="button"
    nodes={nodes} maxLeaf={maxLeaf} value={null} clearLabel="未分類"
    disabled={!canMove || (!direct && !hasSelectedItems)} openSignal={direct ? undefined : moveOpenSignal}
    anchor={direct?.trigger} onDismiss={direct ? dismissCardMove : undefined}
    onChange={category => void handleMove({ category }, direct)}
    onCreate={taxonomyEditable ? (label, parent) => void handleMove({ label, parent }, direct) : undefined}
  />;

  return <div className="wall-host">
    <div className="wall-caption" aria-label="畫廊工具列">{tools}</div>
    {filterPanel}
    {setDialog === 'create' && state.draft && <CreateSet count={state.draft.paths.size} nodes={nodes} maxLeaf={maxLeaf} writable={selectionWritable && !moving}
      taxonomyEditable={taxonomyEditable} initialCategory={query.category?.length === 1 && categories.has(query.category[0]) ? query.category[0] : null}
      onClose={() => setSetDialog(null)} onCreate={async (title, resolve) => {
        const snapshot = window.location.hash;
        const set = await selection.create(title, null, revision, async (input, token) => {
          const { category, revision: current } = await resolve(token!);
          return api.createSet({ ...input, category }, current);
        });
        if (set) {
          setSetDialog(null);
          selection.enter(set.revision);
          onManageAction({ message: `已建立素材組「${set.title}」（${number.format(set.members.length)} 件）`, undoable: true });
          onOpenSet(set.id, snapshot);
        }
      }} />}
    {setDialog && typeof setDialog === 'object' && setDialog.kind === 'folder' && <CreateSet key={setDialog.seed.path} count={setDialog.seed.selectedPaths.length}
      folder={setDialog.seed} nodes={nodes} maxLeaf={maxLeaf} writable={canMove} taxonomyEditable={taxonomyEditable}
      initialCategory={query.category?.length === 1 && categories.has(query.category[0]) ? query.category[0] : null}
      onClose={() => setSetDialog(null)} onCreate={async (title, resolve, pickedPaths, previewRevision) => {
        if (!previewRevision) throw new Error('正在讀取圖錄版本，請稍候再試。');
        if (!pickedPaths || pickedPaths.length < 2) throw new Error('請至少勾選 2 件素材。');
        const snapshot = window.location.hash;
        const { category, revision: current } = await resolve(previewRevision);
        const { item: set } = await api.createSet({ title, category, paths: pickedPaths }, current);
        setSetDialog(null);
        selection.clear();
        onManageAction({ message: `已建立素材組「${set.title}」（${number.format(set.members.length)} 件）`, undoable: true });
        onOpenSet(set.id, snapshot);
      }} />}
    {(setDialog === 'join' && state.draft || setDialog && typeof setDialog === 'object' && setDialog.kind === 'join') && <AddToSet
      count={typeof setDialog === 'object' ? setDialog.paths.length : state.draft!.paths.size} writable={canMove}
      onClose={() => setSetDialog(null)} onAdd={async id => {
        const snapshot = window.location.hash;
        const set = typeof setDialog === 'object'
          ? revision && (await api.patchSet(id, { add: setDialog.paths }, revision)).item
          : await selection.join(id, revision, api.patchSet);
        if (set) {
          setSetDialog(null);
          if (setDialog === 'join') selection.enter(set.revision);
          onManageAction({ message: `已加入素材組「${set.title}」`, undoable: true });
          onOpenSet(set.id, snapshot);
        }
      }} />}
    {activeCardMove && movePicker(activeCardMove)}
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
          const asset = assetWindow.get(i);
          const plan = i >= assetCount ? plans[i - assetCount] : undefined;
          let plate: ReactNode;
          if (asset) {
            const set = query.sets ? asset.set : null;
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
            const error = assetWindow.error(i);
            const offset = Math.floor(i / assetPageSize);
            if (!reportedErrors.has(offset)) {
              reportedErrors.add(offset);
              plate = <div className="atlas-card plate plate-retry">{error
                ? <Failure error={error} retry={() => assetWindow.retry(i)} />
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
    {!onlyPlans(query) && <div className="gallery-sort-dock">
      {!state.draft && !state.notice && <span className="gallery-sort-help">{readonlyReason ? '選取素材以查看範圍。' : '拖到左側改類別，拖到另一張卡上成組。'}</span>}
      <SelectionBar state={state} readonlyReason={readonlyReason} revalidating={revalidating || moving} hasMedia={!!page?.total} reviewFields={reviewFields}
        collect={() => void selection.collect(query)} clear={() => selection.clear()}
        submit={() => void selection.submit(selectionWritable, revision)} dismiss={selection.reset}
        create={() => setSetDialog('create')} join={() => setSetDialog('join')} move={movePicker()} />
      <button ref={selectionToggle} type="button" className={`button selection-toggle${state.draft ? ' quiet' : ' primary'}`} data-selection={state.draft ? 'cancel' : 'enter'}
        aria-expanded={!!state.draft} aria-controls={state.draft ? 'gallery-selection' : undefined}
        disabled={!!state.working || moving || (!state.draft && (!revision || !page?.total))}
        onClick={() => {
          if (state.draft) selection.reset();
          else if (query.sets) {
            const offset = scroller.current?.scrollTop ?? 0;
            pendingSelection.current = { hash: onSelectFiles(), offset };
          }
          else selection.enter(revision);
        }}>
        <ListChecks size={16} aria-hidden="true" />{state.draft ? '完成選取' : query.sets ? '選取單檔' : '選取素材'}</button>
    </div>}
  </div>;
}
