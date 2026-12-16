import { t } from '../../i18n';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from 'react';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { Box, Check, FolderUp, Images, Layers3, Minus, SearchX, Ungroup } from 'lucide-react';
import type { AssetItem, PlannedItem, ReviewField, SetRef, TaxNode } from '@contract';
import { assetPageSize, errorMessage, useAssetWindow, useMeta, useRead } from '../../api/hooks';
import type { AssetPageRead, CatalogPage } from '../../api/hooks';
import { api, loadAssetPage, loadRead, UserFacingError } from '../../api';
import type { AssetQuery } from '../../api';
import { motionEnabled, spring, switchIn } from '../../design/motion';
import type { Timing } from '../../design/motion';
import { ArrowLink, Empty, Skeleton } from '../../design/ui';
import { Failure } from '../../shared/ui';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { href, parseHash } from '../../routes';
import type { CategoryIndex } from '../../shared/taxonomy';
import { categoryMatches, categoryPath, UNCATEGORIZED } from '../../shared/taxonomy';
import type { ManageNotice } from '../../shared/manageNotice';
import { pointerDropLabel, usePointerDrop } from '../../shared/pointerDrag';
import type { StartPointerDrag } from '../../shared/pointerDrag';
import { SetThumb } from '../../shared/SetThumb';
import { cardContext, resolveAssetContextTarget, shouldUseNativeContextMenu } from '../../shared/contextMenuSupport';
import { ContextMenu } from '../../shared/ContextMenu';
import { copyFiles, copySetFiles, isFileCopyShortcut } from '../../shared/fileClipboard';
import { isTypingTarget } from '../../shared/shortcuts';
import { registerAssistantGallerySelection } from '../../shared/assistantGalleryContext';
import { useHoverIntent } from '../../shared/hoverIntent';
import { ObjectActions } from '../../shared/ObjectActions';
import { isGalleryBackground } from './galleryContext';
import type { ActionLocation, ActionTarget } from '../../shared/ObjectActions';
import { plannedKind } from './galleryQuery';
import { captionHeight, densityLabels, galleryGap, plateHeight, stableColumns, usePixelRatio, wallLayout } from './galleryLayout';
import type { Arrangement, Density, WallCell } from './galleryLayout';
import { prepareFileDetail, prepareGalleryThumbnail } from './galleryPreparation';

import { AssetPlate, PlannedPlate } from './GalleryPlates';
import type { CardStamp, PlateDrag } from './GalleryPlates';
import { GalleryScroller } from './GalleryScrollbar';
import { GallerySelection, memberSelection, onlyPlans } from './gallerySelection';
import type { PathSelection } from './gallerySelection';
import { SelectionBar } from './SelectionBar';
import { SetPlate } from './SetPlate';
import { GalleryFolders } from './GalleryFolders';
import type { GalleryFolderList } from './GalleryFolders';
import { buildMovePayload } from './taxonomyManage';
import { draggedMemberPaths, removeSetMembers } from '../../shared/setMemberDrag';
import type { AssetDragPayload, DragPayload } from './taxonomyManage';
import { stepCell, wallMoves } from './wallKeys';
import { edgeVelocity, expandMarqueeItems, intersectsMarquee, isMarqueeBackground, marqueeBounds, marqueeFolderIds, marqueeItems } from './wallMarquee';
import type { MarqueeBounds } from './wallMarquee';

type CardMenu = { target: ActionTarget; location: ActionLocation; serial: number; draft?: PathSelection; fromSet?: string };

type TileActions = {
  assetUrl: (path: string, preview?: boolean, fromSet?: string | null) => string;
  rememberOrigin: (event: { currentTarget: HTMLAnchorElement }) => void;
  open: (item: AssetItem, set: SetRef | null, location: ActionLocation, release?: () => void, fromSet?: string) => void;
  assetDrag: (asset: AssetItem, fromSelection?: boolean) => AssetDragPayload;
  startDrag: StartPointerDrag<DragPayload>;
  toggleAsset: (path: string, index: number, chunk: readonly AssetItem[], range: boolean) => void;
  toggleSet: (set: SetRef) => void;
  toggleMember: (item: AssetItem, items: readonly AssetItem[], range: boolean) => void;
  onNotice: (notice: ManageNotice) => void;
};

const measured = { width: 0, height: 0, aspect: 1.65 };
const noPaths: ReadonlySet<string> = new Set();

class MarqueePreview {
  private area: MarqueeBounds | null = null;
  private add = false;
  private version = 0;
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  snapshot = () => this.version;
  picked(cell: Pick<WallCell, 'x' | 'y' | 'width' | 'height'>, previous: boolean | 'mixed') {
    return this.area ? intersectsMarquee(this.area, cell) ? true : this.add ? previous : false : previous;
  }
  show(area: MarqueeBounds | null, add = false) {
    this.area = area;
    this.add = add;
    this.version++;
    this.listeners.forEach(notify => notify());
  }
}

type MarqueeStart = Pick<globalThis.PointerEvent, 'pointerId' | 'clientX' | 'clientY' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'button' | 'isPrimary' |
  'pointerType' | 'target' | 'defaultPrevented' | 'preventDefault'>;

function trackMarquee(event: MarqueeStart, viewport: HTMLElement, wall: HTMLElement, frame: HTMLElement, preview: MarqueePreview,
  consumed: () => void, commit: (area: MarqueeBounds, add: boolean) => Promise<void>) {
  const { pointerId, clientX: startX, clientY: startY } = event;
  const base = wall.getBoundingClientRect();
  const start = { x: startX - base.left, y: startY - base.top };
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let x = startX, y = startY, add = event.shiftKey || event.ctrlKey || event.metaKey;
  let active = false, raf = 0, last = performance.now(), remainder = 0;
  function areaAtPointer(box = viewport.getBoundingClientRect()) {
    const base = wall.getBoundingClientRect();
    const area = marqueeBounds(start.x, start.y, Math.min(box.right, Math.max(box.left, x)) - base.left,
      Math.min(box.bottom, Math.max(box.top, y)) - base.top);
    const ratio = window.devicePixelRatio;
    const snap = (v: number) => Math.round(v * ratio) / ratio;
    const left = snap(base.left + area.left), top = snap(base.top + area.top);
    frame.style.left = `${left - base.left}px`;
    frame.style.top = `${wall.offsetTop + top - base.top}px`;
    frame.style.width = `${snap(base.left + area.right) - left}px`;
    frame.style.height = `${snap(base.top + area.bottom) - top}px`;
    preview.show(area, add);
    return area;
  }
  function paint(now: number) {
    raf = 0;
    const box = viewport.getBoundingClientRect();
    const speed = edgeVelocity(y, box.top, box.bottom);
    const scrolling = speed < 0 ? viewport.scrollTop > 0 : speed > 0 && viewport.scrollTop < viewport.scrollHeight - viewport.clientHeight - 1;
    if (scrolling) {
      const delta = speed * Math.min(32, now - last) + remainder;
      viewport.scrollTop += Math.trunc(delta);
      remainder = delta - Math.trunc(delta);
      raf = requestAnimationFrame(paint);
    } else remainder = 0;
    last = now;
    areaAtPointer(box);
    frame.setAttribute('data-active', '');
  }
  function schedule() {
    if (active && !raf) { last = performance.now(); raf = requestAnimationFrame(paint); }
  }
  function stop() {
    controller.abort();
    cancelAnimationFrame(raf);
    frame.removeAttribute('data-active');
  }
  function cancel() {
    stop();
    preview.show(null);
  }
  function point(e: globalThis.PointerEvent) {
    x = e.clientX; y = e.clientY;
    add = e.shiftKey || e.ctrlKey || e.metaKey;
    if (!active && Math.hypot(x - startX, y - startY) > 6) {
      active = true;
      consumed();
    }
  }
  viewport.setPointerCapture(pointerId);
  viewport.addEventListener('pointermove', e => {
    if (e.pointerId !== pointerId) return;
    point(e);
    schedule();
  }, options);
  viewport.addEventListener('scroll', schedule, { ...options, passive: true });
  viewport.addEventListener('pointerup', e => {
    if (e.pointerId !== pointerId) return;
    point(e);
    stop();
    if (active) void commit(areaAtPointer(), add);
  }, options);
  viewport.addEventListener('lostpointercapture', e => { if (e.pointerId === pointerId) cancel(); }, options);
  viewport.addEventListener('pointercancel', e => { if (e.pointerId === pointerId) cancel(); }, options);
  window.addEventListener('blur', cancel, options);
  const key = (e: globalThis.KeyboardEvent) => {
    if (e.key === 'Escape' && active) {
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    } else if (add !== (e.shiftKey || e.ctrlKey || e.metaKey)) {
      add = e.shiftKey || e.ctrlKey || e.metaKey;
      schedule();
    }
  };
  window.addEventListener('keydown', key, { ...options, capture: true });
  window.addEventListener('keyup', key, { ...options, capture: true });
  return cancel;
}

const GalleryTile = memo(function GalleryTile({ asset, set, stamp, reviewFields, current, writable, dragging, index,
  chunk, paths, revision, selecting, disabled, tabbable, hoverEnabled, actions, marquee, cell }: {
  asset: AssetItem; set: SetRef | null; stamp: CardStamp | null; reviewFields: ReviewField[];
  current: boolean; writable: boolean; dragging: boolean; index: number;
  chunk?: readonly AssetItem[]; paths: ReadonlySet<string>; revision: string | null; selecting: boolean;
  disabled: boolean; tabbable: boolean; hoverEnabled: boolean; actions: TileActions;
  marquee: MarqueePreview; cell: WallCell;
}) {
  const { assetUrl, rememberOrigin, open, assetDrag, startDrag, toggleAsset, toggleSet, toggleMember, onNotice } = actions;
  const detail = useRead('set', set && paths.size > 0 && !set.matching_members ? [set.id] : null).resource;
  const members = set?.matching_members ?? (detail.state === 'ready' && detail.data.revision === revision ? detail.data.items.map(item => item.path) : null);
  const prior = set ? members ? memberSelection(paths, members) : paths.has(asset.path) ? 'mixed' : false : paths.has(asset.path);
  const picked = useSyncExternalStore(marquee.subscribe, () => marquee.picked(cell, prior));
  const payload = (): AssetDragPayload => set && picked === true && members && paths.size > members.length ? assetDrag(asset, true) : set ? {
    kind: 'assets',
    ...buildMovePayload({ sets: [set.id], singleLabel: set.title, sourceOfSet: () => asset.category ?? UNCATEGORIZED }),
    setSize: set.size,
  } : assetDrag(asset);
  const drag: PlateDrag | undefined = writable ? { dragging, start(event) {
    startDrag(event, source => {
      const target = payload();
      const title = set?.title ?? asset.name;
      const image = source.querySelector('img');
      const Cover = set ? Layers3 : Box;
      return {
        payload: target, count: target.fromSelection ? target.count : set?.size ?? target.count,
        preview: <div className="gallery-drag-plate">
          <span>{image?.naturalWidth ? <img src={image.currentSrc} alt="" /> : <Cover size={32} strokeWidth={1.5} />}</span>
          <strong>{title}</strong>
        </div>,
      };
    });
  } } : undefined;
  const context = (x: number, y: number, trigger: HTMLElement, move = false) => open(asset, set, { x, y, trigger, move });
  const menu = (trigger: HTMLElement) => { const rect = trigger.getBoundingClientRect(); context(rect.left, rect.bottom, trigger); };
  const move = writable ? (el: HTMLElement) => context(0, 0, el, true) : undefined;
  return <>
    {set ? <SetPlate set={set} cover={asset} href={assetUrl(asset.path, true, set.id)} memberHref={path => assetUrl(path, true, set.id)}
      openHover={(item, location, release) => open(item ?? asset, item ? null : set, location, release, item ? set.id : undefined)}
      selection={{ active: selecting, picked, disabled, toggle: () => toggleSet(set), toggleMember, paths,
        dragMember: writable && revision && !disabled ? (event, item, allItems) => startDrag(event, () => {
          const selectedPaths = draggedMemberPaths(item.path, allItems, paths);
          return { payload: { kind: 'assets', ...buildMovePayload({ paths: selectedPaths, singleLabel: item.name,
            sourceOfPath: path => allItems.find(member => member.path === path)?.category ?? UNCATEGORIZED }),
            fromSelection: paths.has(item.path), memberSet: { id: set.id, title: set.title, revision, size: set.size } },
            count: selectedPaths.length, preview: <div className="member-drag-preview"><SetThumb item={item} kind={item.kind} /><strong>{item.name}</strong></div> };
        }) : undefined }}
      rename={{ revision, writable: writable && !disabled, onNotice }}
      tabbable={tabbable} hoverEnabled={hoverEnabled} current={current} rememberOrigin={rememberOrigin} drag={drag} menu={menu} {...cardContext(context, move)} />
      : <AssetPlate asset={asset} stamp={stamp} reviewFields={reviewFields} navigation={{ href: assetUrl(asset.path, true), current, rememberOrigin }}
        selection={{ active: selecting, disabled: disabled || !chunk, toggle: range => { if (chunk) toggleAsset(asset.path, index, chunk, range); } }}
        rename={{ revision, writable: writable && !disabled, onNotice }}
        tabbable={tabbable} hoverEnabled={hoverEnabled} drag={drag} menu={menu} {...cardContext(context, move)} />}
    <button type="button" className="plate-select" role="checkbox" aria-checked={picked}
      aria-label={t.assets.sets.selectNamed(set?.title ?? asset.name)} data-select-path={asset.path}
      data-active={selecting || undefined} disabled={disabled || (!set && !chunk)} tabIndex={tabbable ? undefined : -1}
      onClick={event => { if (set) toggleSet(set); else if (chunk) toggleAsset(asset.path, index, chunk, event.shiftKey); }}
      onKeyDown={event => {
        if (!set && chunk && event.shiftKey && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          if (!event.repeat) toggleAsset(asset.path, index, chunk, true);
        }
      }}>
      <span className="plate-check" aria-hidden="true">{picked === 'mixed' ? <Minus size={14} strokeWidth={2.5} /> : <Check size={14} strokeWidth={2.5} />}</span>
    </button>
    {!set && picked === true && <span className="marquee-pick" aria-hidden="true" />}</>;
});

export function GalleryWall({ query, plans, planLabel, revision, readonlyReason, stamp, selected, assetUrl, planUrl, rememberOrigin,
  categories, reviewFields, folders, tools, popovers, density, arrange, tagClearHref, medialess, page: collapsedPage, pages, onOpenSet,
  drag, clearSelectionSignal, startDrag, onManageAction, filterKey, imported, onRevealed }: {
  imported?: string | null;
  onRevealed?: () => void;
  filterKey: string;
  folders: GalleryFolderList | null;
  tools: ReactNode; popovers: ReactNode; density: Density; arrange: Arrangement; revision: string | null; readonlyReason: string | null; categories: CategoryIndex; reviewFields: ReviewField[];
  tagClearHref: string | null; medialess: { ignored: number } | null;
  query: AssetQuery; plans: PlannedItem[]; planLabel: string;
  stamp: CardStamp | null; selected: string; assetUrl: (path: string, preview?: boolean, fromSet?: string | null) => string; planUrl: (id: string) => string;
  onOpenSet: (id: string, snapshot: string) => void;
  page: CatalogPage | null;
  pages: AssetPageRead;
  rememberOrigin: (event: { currentTarget: HTMLAnchorElement }) => void;
  drag: DragPayload | null;
  clearSelectionSignal: number;
  startDrag: StartPointerDrag<DragPayload>;
  onManageAction: (notice: ManageNotice) => void;
}) {
  const [contextMenu, setContextMenu] = useState<CardMenu | null>(null);
  const [backgroundMenu, setBackgroundMenu] = useState<ActionLocation | null>(null);
  const menuRelease = useRef<(() => void) | null>(null);
  const menuTrigger = useRef<HTMLElement | null>(null);
  const serial = useRef(0);
  const { meta } = useMeta();
  const selectionScope = useRef(filterKey);
  const [selection] = useState(() => new GallerySelection(api, () => selectionScope.current));
  useEffect(() => registerAssistantGallerySelection(selection), [selection]);
  const state = useSyncExternalStore(selection.subscribe, selection.snapshot, selection.snapshot);
  const { resource, retry } = pages;
  const page = collapsedPage;
  useLayoutEffect(() => {
    selectionScope.current = filterKey;
    selection.reset();
  }, [filterKey, selection]);
  useLayoutEffect(() => {
    menuRelease.current?.(); menuRelease.current = null; menuTrigger.current = null;
    setContextMenu(null); setBackgroundMenu(null);
  }, [filterKey, selected, revision, clearSelectionSignal]);
  useLayoutEffect(() => () => { menuRelease.current?.(); }, []);
  const lastClearSignal = useRef(clearSelectionSignal);
  useLayoutEffect(() => {
    if (clearSelectionSignal !== lastClearSignal.current) {
      lastClearSignal.current = clearSelectionSignal;
      selection.reset();
    }
  }, [clearSelectionSignal, selection]);
  const revalidating = state.draft !== null && state.draft.revision !== revision;
  const firstByPath = useMemo(() => new Map(page?.items.map(item => [item.path, item])), [page]);
  const folderMembers = useRef(new Map<string, readonly string[]>());
  useLayoutEffect(() => { folderMembers.current.clear(); }, [filterKey, revision]);
  const setMembers = useCallback(async (set: SetRef, token: string, signal: AbortSignal) => {
    const detail = await loadRead('set', [set.id]);
    signal.throwIfAborted();
    if (detail.revision !== token) throw new UserFacingError(t.assets.shared.theAssetListChangedSelectTheAreaAgain);
    const matching = set.matching_members && new Set(set.matching_members);
    return matching ? detail.items.filter(item => matching.has(item.path)) : detail.items;
  }, []);
  const resolveAll = useCallback(async (token: string, signal: AbortSignal) => {
    const allQuery = folders && query.descendants === false ? { ...query, descendants: true } : query;
    if (!allQuery.sets) return api.collectAssetSelection(allQuery, signal);
    const firstPage = allQuery === query && page ? page : await loadAssetPage(allQuery, { offset: 0 });
    signal.throwIfAborted();
    if (firstPage.revision !== token) throw new UserFacingError(t.assets.shared.theAssetListChangedSelectTheAreaAgain);
    const items = [...firstPage.items];
    while (items.length < firstPage.total) {
      const offset = items.length;
      const next = await loadAssetPage(allQuery, { offset });
      signal.throwIfAborted();
      if (next.revision !== token || next.generation !== firstPage.generation || next.total !== firstPage.total ||
        next.offset !== offset || !next.items.length) throw new UserFacingError(t.assets.shared.theAssetListChangedSelectTheAreaAgain);
      items.push(...next.items);
    }
    const expanded: AssetItem[][] = new Array(items.length);
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(items.length, 8) }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        const item = items[index];
        expanded[index] = item.set ? await setMembers(item.set, token, signal) : [item];
      }
    }));
    signal.throwIfAborted();
    return expanded.flat();
  }, [folders, page, query, setMembers]);
  const lookup = (match: (item: AssetItem) => boolean) => {
    if (page?.generation === undefined) return undefined;
    for (const chunk of pages.cached(page.generation)) {
      const found = chunk.items.find(match);
      if (found) return found;
    }
  };
  const warmLink = (element: HTMLElement) => {
    if (!meta || !(element instanceof HTMLAnchorElement)) return;
    const { view, params } = parseHash(element.hash);
    const path = params.get('quick'), set = params.get('set');
    if (view !== 'assets' || !path) return;
    const known = firstByPath.get(path) ?? lookup(item => item.path === path);
    void prepareFileDetail(path, meta.repo_root, undefined, true, known);
    if (set) void loadRead('set', [set]).catch(() => {});
  };
  useHoverIntent('.plate-wall :is(a[data-plate-path], a[data-set-plate], a[data-set-hover-member])', warmLink);
  const warmDetail = (event: PointerEvent<HTMLElement>) => {
    const link = event.button === 0 && (event.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
    if (link) warmLink(link);
  };
  useLayoutEffect(() => {
    if (!state.draft || state.working === 'submit' || !revision || state.draft.revision === revision || page?.revision !== revision) return;
    const controller = new AbortController();
    void selection.reconcile(revision, firstByPath, page.total > page.items.length || !!query.sets || !!folders, query, controller.signal,
      query.sets || folders ? signal => resolveAll(revision, signal) : undefined);
    return () => controller.abort();
  }, [selection, state.draft, state.working, revision, page, firstByPath, query, folders, resolveAll]);
  const open = useCallback((asset: AssetItem, set: SetRef | null, location: ActionLocation, release?: () => void, fromSet?: string) => {
    if (release || menuTrigger.current !== location.trigger) {
      menuRelease.current?.();
      menuRelease.current = release ?? null;
    }
    menuTrigger.current = location.trigger;
    setBackgroundMenu(null);
    const draft = selection.snapshot().draft;
    const batch = !set && resolveAssetContextTarget(asset.path, draft?.paths).preserveSelection && draft;
    const target: ActionTarget = set ? { kind: 'set', set } : batch
      ? { kind: 'selection', items: selection.selectedItems(batch) } : { kind: 'asset', item: asset };
    setContextMenu({ target, location, draft: batch || undefined, fromSet, serial: ++serial.current });
  }, [selection]);
  const scroller = useRef<HTMLDivElement>(null);
  const removingMember = useRef(false);
  const folderRegion = useRef<HTMLDivElement>(null);
  const [folderHeight, setFolderHeight] = useState(0);
  const wall = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const lastCursor = useRef<number | null>(null);
  const pendingFocus = useRef<number | null>(null);
  const placed = useRef<{ lanes: number; unit: number; layout: unknown; pixelRatio: number; until: number; cells: Map<string, { x: number; y: number; width: number; height: number; plate: string; lane: string }> } | null>(null);
  const planned = onlyPlans(query);
  const wallView = useMemo(() => {
    const filters = new URLSearchParams(filterKey);
    filters.delete('q');
    filters.delete('sets');
    filters.delete('orphan');
    if (planned) filters.delete('status');
    return {
      filters: filters.toString(),
      order: [Number(planned), Number(!query.sets), densityLabels.findIndex(([value]) => value === density),
        Number(arrange === 'masonry'), query.orphan_class === 'silent' ? 1 : query.orphan_class === 'indirect' ? 2 : 0],
    };
  }, [filterKey, planned, query.sets, density, arrange, query.orphan_class]);
  const shownWall = useRef<typeof wallView>(null);
  useLayoutEffect(() => {
    if (!page || !scroller.current) return;
    const previous = shownWall.current;
    shownWall.current = wallView;
    if (!previous || previous === wallView) return;
    let changes = Number(previous.filters !== wallView.filters);
    for (let i = 0; i < wallView.order.length; i++) {
      if (i === 2 || i === 3 || (i === 1 && (previous.order[0] || wallView.order[0]))) continue;
      const delta = wallView.order[i] - previous.order[i];
      if (!delta) continue;
      changes++;
    }
    if (changes) {
      const content = scroller.current.querySelector<HTMLElement>(':scope > .gallery-scroll-content');
      if (content) switchIn(content);
    }
  }, [page, wallView]);
  const lastFilter = useRef(filterKey);
  const [width, setWidth] = useState(measured.width);
  const [viewport, setViewport] = useState(measured.height || window.innerHeight);
  const [aspect, setAspect] = useState(measured.aspect);
  const pixelRatio = usePixelRatio();
  useLayoutEffect(() => {
    const host = scroller.current;
    if (!host) return;
    measured.aspect = Number(getComputedStyle(host).getPropertyValue('--card-aspect'));
    setAspect(measured.aspect);
    const adjust = () => {
      if (!host.clientWidth) return;
      measured.width = host.clientWidth;
      measured.height = host.clientHeight;
      setFolderHeight(folderRegion.current?.offsetHeight ?? 0);
      setWidth(measured.width);
      setViewport(measured.height);
    };
    adjust();
    const observer = new ResizeObserver(adjust);
    observer.observe(host);
    if (folderRegion.current) observer.observe(folderRegion.current);
    return () => observer.disconnect();
  }, []);

  const assetCount = page?.total ?? 0;
  const plates = page ? assetCount + plans.length : 0;
  const layout = arrange === 'masonry' ? page?.layout : undefined;
  const nativeWidths = arrange === 'masonry' ? page?.layout_width : undefined;
  const [columnMemory, setColumnMemory] = useState<{ density: Density; columns: number } | null>(null);
  const columnTarget = stableColumns(columnMemory?.density === density ? columnMemory.columns : null, width, density);
  if (columnMemory?.density !== density || columnMemory.columns !== columnTarget) setColumnMemory({ density, columns: columnTarget });
  const wallShape = useMemo(() => wallLayout({ width, density, arrange, aspect, count: width ? plates : 0, ratios: layout, widths: nativeWidths, pixelRatio, columns: columnTarget }),
    [width, density, arrange, aspect, plates, layout, nativeWidths, pixelRatio, columnTarget]);
  const band = Math.max(160, Math.round(viewport / 4));
  const [scrolled, setScrolled] = useState({ start: 0, forward: true });
  const showOffset = useCallback((offset: number) => {
    const start = Math.floor(offset / band) * band;
    setScrolled(current => current.start === start ? current : { start, forward: start > current.start });
  }, [band]);
  useLayoutEffect(() => {
    const host = scroller.current;
    if (!host) return;
    showOffset(host.scrollTop);
    const scroll = () => showOffset(host.scrollTop);
    host.addEventListener('scroll', scroll, { passive: true });
    return () => host.removeEventListener('scroll', scroll);
  }, [showOffset]);
  useLayoutEffect(() => {
    const root = wall.current;
    if (!root || !motionEnabled()) { placed.current = null; return; }
    const before = placed.current;
    const now = performance.now();
    const shape = layout ?? arrange;
    const sameShape = !!before && before.lanes === wallShape.lanes && before.layout === shape && before.pixelRatio === pixelRatio;
    const resized = sameShape && Math.abs(before.unit - wallShape.unit) > .5;
    const relayout = !!before?.cells.size && (!sameShape || before.until > now);
    const reach = 1.5 * (scroller.current?.clientHeight ?? window.innerHeight);
    const cells = new Map<string, { x: number; y: number; width: number; height: number; plate: string; lane: string }>();
    let frame: DOMRect | null = null, motion: Timing | null = null;
    for (const element of root.querySelectorAll<HTMLElement>(':scope > .plate-cell[data-flip]')) {
      const { m41: x, m42: y } = new DOMMatrixReadOnly(element.style.transform);
      const key = element.dataset.flip!, width = element.offsetWidth, height = parseFloat(element.style.height), plate = element.style.getPropertyValue('--plate-height');
      const lane = element.dataset.lane ?? '';
      cells.set(key, { x, y, width, height, plate, lane });
      const previous = before?.cells.get(key);
      if (previous && Math.abs(previous.width - width) <= .5 && Math.abs(previous.height - height) > .5) {
        motion ??= spring('smooth');
        const growing = element.getAnimations().find(animation => animation.id === 'resize');
        const start = growing ? getComputedStyle(element) : null;
        const from = { height: start?.height ?? `${previous.height}px`, '--plate-height': start?.getPropertyValue('--plate-height') ?? previous.plate };
        growing?.cancel();
        element.animate([from, { height: `${height}px`, '--plate-height': plate }], { ...motion, id: 'resize' });
      }
      const moved = !!previous && (Math.abs(previous.x - x) > .5 || Math.abs(previous.y - y) > .5 || Math.abs(previous.width - width) > .5);
      const running = element.getAnimations().find(animation => animation.id === 'reflow');
      if (!moved && !(relayout && !previous)) continue;
      if (resized && previous?.lane === lane) continue;
      frame ??= root.getBoundingClientRect();
      motion ??= spring('smooth');
      let from = previous;
      if (running && previous) {
        const box = element.getBoundingClientRect();
        const shrink = box.width / width;
        from = { x: box.left - frame.left - shrink * (x - previous.x), y: box.top - frame.top - shrink * (y - previous.y), width: shrink * previous.width, height, plate, lane };
        running.cancel();
      }
      if (!from || Math.abs(from.y - y) > reach) {
        element.animate([{ opacity: 0 }, { opacity: 1 }], motion);
        continue;
      }
      const scale = from.width / width;
      element.animate([{ translate: `${from.x - scale * x}px ${from.y - scale * y}px`, scale, transformOrigin: 'top left' },
        { translate: '0 0', scale: 1, transformOrigin: 'top left' }], { ...motion, id: 'reflow' });
    }
    placed.current = { lanes: wallShape.lanes, unit: wallShape.unit, layout: shape, pixelRatio, cells, until: before && relayout && before.until <= now ? now + 120 : before?.until ?? 0 };
  });
  useLayoutEffect(() => {
    if (lastFilter.current === filterKey) return;
    lastFilter.current = filterKey;
    setCursor(null);
    lastCursor.current = null;
    pendingFocus.current = null;
    if (scroller.current) scroller.current.scrollTop = 0;
    showOffset(0);
  }, [filterKey, showOffset]);
  const selecting = !!state.draft?.paths.size;
  const overscan = viewport / 2;
  const wallTop = scrolled.start - folderHeight;
  const windowTop = wallTop - overscan, windowBottom = wallTop + band + viewport + overscan;
  const visible = useMemo(() => {
    const shown: number[] = [];
    wallShape.cells.forEach((cell, i) => { if (cell.y < windowBottom && cell.y + cell.height > windowTop) shown.push(i); });
    return shown;
  }, [wallShape, windowTop, windowBottom]);
  const shownCursor = cursor !== null && cursor < wallShape.cells.length ? cursor : null;
  const rendered = shownCursor === null || visible.includes(shownCursor) ? visible : [...visible, shownCursor];
  const columns = wallShape.lanes, cellWidth = wallShape.unit;
  const rowHeight = arrange === 'grid' ? plateHeight(cellWidth, aspect, arrange) : 0;
  const gridBackdrop = arrange === 'grid' && width > 0 && plates >= columns ? {
    '--grid-tile': `${cellWidth}px`,
    '--grid-size': `${rowHeight}px`,
    '--grid-gap': `${galleryGap}px`,
    '--grid-image': `${rowHeight - captionHeight}px`,
    '--grid-rows': `${Math.floor(plates / columns) * (rowHeight + galleryGap) - galleryGap}px`,
  } : undefined;
  const first = visible[0] ?? 0;
  const last = visible.at(-1) ?? -1;
  const ahead = wallShape.rowCapacity * 6;
  const from = Math.max(0, scrolled.forward ? first : first - ahead);
  const to = Math.min(assetCount - 1, scrolled.forward ? last + ahead : last);
  const indices = useMemo(() => {
    const result: number[] = [];
    if (last >= 0 && to >= from) {
      result.push(from);
      for (let offset = from - from % assetPageSize + assetPageSize; offset <= to; offset += assetPageSize) result.push(offset);
    }
    if (shownCursor !== null && (!result.length || shownCursor < from || shownCursor > to)) result.push(shownCursor);
    return result;
  }, [last, from, to, shownCursor]);
  const assetWindow = useAssetWindow(query, page, indices);
  const { get } = assetWindow;
  const [marquee] = useState(() => new MarqueePreview());
  const folderMarquee = useMemo(() => ({
    subscribe: marquee.subscribe,
    snapshot: marquee.snapshot,
    picked: (rect: DOMRect, previous: boolean | 'mixed') => {
      const base = wall.current?.getBoundingClientRect();
      return base ? marquee.picked({ x: rect.left - base.left, y: rect.top - base.top, width: rect.width, height: rect.height }, previous) : previous;
    },
  }), [marquee]);
  const marqueeFrame = useRef<HTMLDivElement>(null);
  const cancelMarquee = useRef<(() => void) | null>(null);
  const consumed = useRef(false);
  const marqueeSource = useRef({ wallShape, page, assetCount, revision, query, items: assetWindow.items });
  useLayoutEffect(() => { marqueeSource.current = { wallShape, page, assetCount, revision, query, items: assetWindow.items }; });
  useLayoutEffect(() => () => { cancelMarquee.current?.(); cancelMarquee.current = null; }, [filterKey, clearSelectionSignal]);
  function startMarquee(event: MarqueeStart) {
    consumed.current = false;
    const host = scroller.current, root = wall.current, frame = marqueeFrame.current;
    if (!host || !root || !frame || !page || !revision || page.revision !== revision ||
      (!assetCount && !folders?.unsorted && !folders?.nodes.some(node => node.count > 0)) || planned || state.working || revalidating ||
      event.defaultPrevented || event.button !== 0 || !event.isPrimary || (event.pointerType !== 'mouse' && event.pointerType !== 'pen') ||
      !isMarqueeBackground(event.target, host, root)) return;
    event.preventDefault();
    cancelMarquee.current?.();
    const cancel = trackMarquee(event, host, root, frame, marquee, () => { consumed.current = true; }, async (area, add) => {
      const source = marqueeSource.current;
      const { page: shown, revision: current } = source;
      const folderIds = marqueeFolderIds(area, root, folderRegion.current);
      if (shown && current) await selection.selectArea(current, add, async signal => {
        const hits = await marqueeItems(area, source.wallShape.cells, source.assetCount, assetPageSize,
          source.items, async offset => {
            const chunk = await loadAssetPage(source.query, { offset });
            if (cancelMarquee.current !== cancel || chunk.generation !== shown.generation || chunk.total !== source.assetCount || chunk.offset !== offset ||
              chunk.revision !== shown.revision) throw new UserFacingError(t.assets.shared.theAssetListChangedSelectTheAreaAgain);
            return chunk.items;
          }, signal);
        const [expanded, folderResults] = await Promise.all([
          expandMarqueeItems(hits, item => source.query.sets && item.set ? setMembers(item.set, current, signal) : Promise.resolve([item]), signal),
          expandMarqueeItems(folderIds, async id => {
            const items = await api.collectAssetSelection({ ...source.query, category: [id], descendants: true, sets: undefined }, signal);
            return [{ id, items }];
          }, signal),
        ]);
        signal.throwIfAborted();
        for (const { id, items } of folderResults) folderMembers.current.set(id, items.map(item => item.path));
        return [...expanded, ...folderResults.flatMap(result => result.items)];
      });
      const result = selection.snapshot();
      if (!result.draft?.paths.size && !result.working && !result.notice) selection.reset();
      if (cancelMarquee.current === cancel) { cancelMarquee.current = null; marquee.show(null); }
    });
    cancelMarquee.current = cancel;
  }
  const latestMarquee = useRef(startMarquee);
  useLayoutEffect(() => { latestMarquee.current = startMarquee; });
  useEffect(() => {
    const gutter = scroller.current?.closest<HTMLElement>('.gallery-page');
    if (!gutter) return;
    const down = (event: globalThis.PointerEvent) => { if (event.target === gutter) latestMarquee.current(event); };
    gutter.addEventListener('pointerdown', down);
    return () => gutter.removeEventListener('pointerdown', down);
  }, [!!page]);
  useEffect(() => {
    if (last < 0) return;
    for (let i = from; i <= to; i++) {
      const item = get(i);
      if (item && meta) void prepareGalleryThumbnail(item, !!query.sets, meta.repo_root);
    }
  }, [get, from, to, last, query.sets, meta?.repo_root]);
  const reportedErrors = new Set<number>();

  const toggleAsset = useCallback((path: string, index: number, chunk: readonly AssetItem[], range: boolean) => {
    if (!revision || page?.revision !== revision) return;
    range = range && !query.sets;
    selection.enter(revision);
    const anchor = selection.snapshot().draft?.anchor;
    if (range && anchor && !chunk.some(item => item.path === anchor)) {
      void selection.toggleRange(query, path);
    } else {
      selection.toggle(chunk, index % assetPageSize, range);
      if (!selection.snapshot().draft?.paths.size && !selection.snapshot().working) selection.reset();
    }
  }, [page?.revision, query, revision, selection]);
  const toggleSet = useCallback((set: SetRef) => {
    if (!revision || page?.revision !== revision) return;
    void selection.selectMembers(revision, signal => setMembers(set, revision, signal), true);
  }, [page?.revision, revision, selection, setMembers]);
  const toggleMember = useCallback((item: AssetItem, items: readonly AssetItem[], range: boolean) => {
    if (!revision || page?.revision !== revision) return;
    const index = items.findIndex(member => member.path === item.path);
    if (index < 0) return;
    selection.enter(revision);
    selection.toggle(items, index, range);
    if (!selection.snapshot().draft?.paths.size && !selection.snapshot().working) selection.reset();
  }, [page?.revision, revision, selection]);
  const toggleFolder = (node: TaxNode) => {
    if (!revision || page?.revision !== revision) return;
    void selection.selectMembers(revision, async signal => {
      const items = await api.collectAssetSelection({ ...query, category: [node.id], descendants: true, sets: undefined }, signal);
      signal.throwIfAborted();
      folderMembers.current.set(node.id, items.map(item => item.path));
      return items;
    }, true);
  };
  const folderPicked = (node: TaxNode): boolean | 'mixed' => {
    const paths = state.draft?.paths ?? noPaths;
    const known = folderMembers.current.get(node.id);
    if (known) return memberSelection(paths, known);
    const count = state.draft ? selection.selectedItems(state.draft).filter(item => categoryMatches(item.category, node.id)).length : 0;
    return !count ? false : count === node.count ? true : 'mixed';
  };
  const collectAll = () => {
    if (!revision || page?.revision !== revision) return;
    void selection.selectMembers(revision, signal => resolveAll(revision, signal));
  };
  const assetDrag = useCallback((asset: AssetItem, fromSelection = false): AssetDragPayload => {
    const { draft } = selection.snapshot();
    if (draft && (fromSelection || draft.paths.has(asset.path))) return { kind: 'assets', fromSelection: true, ...buildMovePayload({
      paths: draft.paths, singleLabel: draft.paths.size === 1 ? asset.name : undefined, sourceOfPath: path => selection.categoryOf(path) ?? UNCATEGORIZED,
    }) };
    return { kind: 'assets', ...buildMovePayload({
      paths: [asset.path], singleLabel: asset.name, sourceOfPath: () => asset.category ?? UNCATEGORIZED,
    }) };
  }, [selection]);
  const actions = useMemo<TileActions>(() => ({
    assetUrl, rememberOrigin, open, assetDrag, startDrag, toggleAsset, toggleSet, toggleMember, onNotice: onManageAction,
  }), [assetUrl, rememberOrigin, open, assetDrag, startDrag, toggleAsset, toggleSet, toggleMember, onManageAction]);
  const writable = readonlyReason === null;
  const assetDragging = drag?.kind === 'assets' ? drag : null;
  const memberDragging = assetDragging?.memberSet || assetDragging?.memberFolder ? assetDragging : null;
  const folderHome = folders?.onDropAssets && query.category?.length === 1 && categories.has(query.category[0]) ? query.category[0] : null;
  const dragFolderMember = writable && revision && folderHome ? (event: PointerEvent<HTMLElement>, item: AssetItem, allItems: readonly AssetItem[]) => startDrag(event, () => {
    const selectedPaths = draggedMemberPaths(item.path, allItems, state.draft?.paths ?? noPaths);
    return { payload: { kind: 'assets', ...buildMovePayload({ paths: selectedPaths, singleLabel: item.name,
      sourceOfPath: path => allItems.find(member => member.path === path)?.category ?? UNCATEGORIZED }),
      fromSelection: !!state.draft?.paths.has(item.path), memberFolder: { id: folderHome, label: categoryPath(categories, folderHome) } },
      count: selectedPaths.length, preview: <div className="member-drag-preview"><SetThumb item={item} kind={item.kind} /><strong>{item.name}</strong></div> };
  }) : undefined;
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !memberDragging) return;
    node.setAttribute('data-pointer-zone', '');
    node.setAttribute('data-pointer-drop', 'remove');
    return () => { node.removeAttribute('data-pointer-drop'); node.removeAttribute('data-pointer-zone'); };
  }, [memberDragging]);
  usePointerDrop(scroller, () => {
    const home = memberDragging?.memberFolder;
    if (memberDragging && home) {
      if (!writable || removingMember.current || !folders?.onDropAssets) return;
      removingMember.current = true;
      void folders.onDropAssets(home.id, memberDragging).finally(() => { removingMember.current = false; });
      return;
    }
    const source = memberDragging?.memberSet;
    if (!source || !memberDragging || !writable || revision !== source.revision || removingMember.current) return;
    removingMember.current = true;
    void removeSetMembers(source, memberDragging.paths, memberDragging.singleLabel).then(notice => {
      onManageAction(notice);
      if (memberDragging.fromSelection) selection.reset();
    }).catch(reason => onManageAction({ message: errorMessage(reason), undoable: false, tone: 'error' }))
      .finally(() => { removingMember.current = false; });
  });
  const usable = (index: number) => index < plates;
  function reveal(index: number) {
    const host = scroller.current, root = wall.current, cell = wallShape.cells[index];
    if (!host || !root || !cell) return;
    const offset = root.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop;
    const top = offset + cell.y - galleryGap, bottom = offset + cell.y + cell.height + galleryGap;
    const next = top < host.scrollTop ? top : bottom > host.scrollTop + host.clientHeight ? Math.min(top, bottom - host.clientHeight) : host.scrollTop;
    if (Math.abs(next - host.scrollTop) >= 1) host.scrollTo({ top: next, behavior: motionEnabled() ? 'smooth' : 'instant' });
  }
  useLayoutEffect(() => {
    if (!imported || !page || !wallShape.cells.length || !scroller.current?.clientHeight) return;
    const index = page.items.findIndex(item => item.path === imported);
    if (index < 0 || !wallShape.cells[index]) return;
    reveal(index);
    onRevealed?.();
  }, [imported, page, wallShape, onRevealed]);
  function focusCell(index: number) {
    const target = wall.current?.querySelector<HTMLElement>(`:scope > .plate-cell[data-index="${index}"] .plate-link`);
    if (!target || target.matches(':disabled')) { pendingFocus.current = index; return; }
    pendingFocus.current = null;
    if (document.activeElement !== target) target.focus({ preventScroll: true });
  }
  function go(index: number) {
    lastCursor.current = index;
    setCursor(index);
    reveal(index);
    focusCell(index);
  }
  useLayoutEffect(() => { if (pendingFocus.current !== null) focusCell(pendingFocus.current); });
  function enterWall() {
    const host = scroller.current, root = wall.current;
    if (!host || !root) return;
    const frame = host.getBoundingClientRect(), base = root.getBoundingClientRect();
    const top = frame.top - base.top, bottom = frame.bottom - base.top;
    const inside = (index: number) => { const cell = wallShape.cells[index]; return !!cell && cell.y + cell.height > top && cell.y < bottom; };
    const whole = (index: number) => { const cell = wallShape.cells[index]; return !!cell && cell.y >= top - 1 && cell.y + cell.height <= bottom + 1; };
    const remembered = lastCursor.current;
    if (remembered !== null && usable(remembered) && inside(remembered)) { go(remembered); return; }
    let chosen: number | null = null;
    for (const index of visible) {
      if (!usable(index) || !inside(index)) continue;
      if (chosen === null) { chosen = index; continue; }
      const cell = wallShape.cells[index], best = wallShape.cells[chosen];
      const fits = whole(index), bestFits = whole(chosen);
      if (fits !== bestFits ? fits : cell.y < best.y - .5 || (Math.abs(cell.y - best.y) <= .5 && cell.x < best.x)) chosen = index;
    }
    if (chosen !== null) go(chosen);
    else if (base.top >= frame.bottom && usable(0)) go(0);
  }
  const focusEvents = useRef<{ enter: (target: EventTarget | null) => void; leave: () => void } | null>(null);
  useLayoutEffect(() => {
    focusEvents.current = {
      enter(target) {
        if (target === wall.current) { enterWall(); return; }
        const cell = target instanceof HTMLElement ? target.closest<HTMLElement>('.plate-cell') : null;
        if (!cell) return;
        lastCursor.current = Number(cell.dataset.index);
        setCursor(lastCursor.current);
      },
      leave() {
        requestAnimationFrame(() => {
          if (!wall.current || wall.current.contains(document.activeElement)) return;
          pendingFocus.current = null;
          setCursor(null);
        });
      },
    };
  });
  useEffect(() => {
    const root = wall.current;
    if (!root) return;
    const enter = (event: FocusEvent) => focusEvents.current?.enter(event.target);
    const leave = () => focusEvents.current?.leave();
    root.addEventListener('focusin', enter);
    root.addEventListener('focusout', leave);
    return () => {
      root.removeEventListener('focusin', enter);
      root.removeEventListener('focusout', leave);
    };
  }, []);
  function wallKeys(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    const cell = target.closest<HTMLElement>('.plate-cell');
    if (!event.defaultPrevented && !state.draft?.paths.size && cell && target.matches('.plate-link') &&
      isFileCopyShortcut(event.nativeEvent)) {
      const index = Number(cell.dataset.index);
      const asset = assetWindow.get(index);
      const plan = index >= assetCount ? plans[index - assetCount] : undefined;
      if (!asset && !plan?.fulfilled) return;
      event.preventDefault();
      if (asset && query.sets && asset.set) void copySetFiles(asset.set.id);
      else void copyFiles([asset?.path ?? plan!.target_path]);
      return;
    }
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    if (!cell || !target.closest('.plate-link, .plate-actions, .plate-select')) return;
    const from = Number(cell.dataset.index);
    if (wallMoves[event.key]) {
      if (event.shiftKey) return;
      event.preventDefault();
      const to = stepCell(wallShape.cells, from, event.key, scroller.current?.clientHeight ?? viewport, usable);
      if (to !== null) go(to);
      return;
    }
    if (!target.matches('.plate-link')) return;
    if (event.key === ' ' && !event.shiftKey && target instanceof HTMLAnchorElement &&
      target.matches('[data-plate-path], [data-set-plate]')) {
      event.preventDefault();
      if (!event.repeat) {
        if (!selecting) target.click();
        else if (!state.working && !revalidating) {
          const asset = from < assetCount ? assetWindow.get(from) : undefined;
          const chunk = assetWindow.items(from);
          if (asset && query.sets && asset.set) toggleSet(asset.set);
          else if (asset && chunk) toggleAsset(asset.path, from, chunk, false);
        }
      }
    } else if (!event.repeat && event.key.toLowerCase() === 'x' && !planned && !state.working && !revalidating) {
      const asset = from < assetCount ? assetWindow.get(from) : undefined;
      const chunk = assetWindow.items(from);
      if (!asset || (!asset.set && !chunk) || !revision || page?.revision !== revision) return;
      event.preventDefault();
      if (query.sets && asset.set) toggleSet(asset.set);
      else if (chunk) toggleAsset(asset.path, from, chunk, event.shiftKey);
    }
  }
  const selectionLocked = !!state.working || revalidating || !revision || page?.revision !== revision;
  const hasMedia = !!page?.total || !!folders && (folders.unsorted > 0 || folders.nodes.some(node => node.count > 0));
  const escapeBlocked = useRef(false);
  escapeBlocked.current = !!selected || !!contextMenu || !!backgroundMenu;
  useLayoutEffect(() => {
    const clear = (event: globalThis.KeyboardEvent) => {
      const snapshot = selection.snapshot();
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || isTypingTarget(event.target) ||
        event.target instanceof HTMLInputElement || !snapshot.draft || snapshot.working === 'submit' ||
        escapeBlocked.current || cancelMarquee.current && consumed.current ||
        document.querySelector('dialog[open], [popover]:popover-open:not(.hover-preview)')) return;
      event.preventDefault();
      selection.reset();
    };
    window.addEventListener('keydown', clear, true);
    return () => window.removeEventListener('keydown', clear, true);
  }, [selection]);
  useCommandSection({
    title: t.assets.wall.gallery,
    shortcuts: plates ? [
      { keys: ['←', '↑', '→', '↓'], label: t.assets.wall.moveBetweenCards },
      { keys: ['Home', 'End'], label: t.assets.wall.jumpToTheFirstOrLastCard },
      { keys: ['Page Up', 'Page Down'], label: t.assets.wall.moveUpOrDownAboutOnePage },
      { keys: ['Enter'], label: planned ? t.assets.wall.openRequest : t.assets.wall.openReview },
      ...planned ? [] : [
        { keys: ['Space'], label: selecting ? t.assets.wall.selectOrDeselectThisAsset : t.assets.wall.openReview },
        { keys: ['X'], label: t.assets.wall.selectOrDeselectThisAsset },
        ...!query.sets ? [{ keys: ['Shift+X'], label: t.assets.wall.selectTheRangeUpToThisAsset }] : [],
      ],
      ...writable ? [{ keys: ['M'], label: t.assets.wall.moveToCategory }] : [],
      { keys: ['Shift+F10'], label: t.assets.wall.openActionsMenu },
    ] : [],
    commands: planned || selectionLocked || !hasMedia ? [] : [{ label: t.assets.selection.selectAllResults, run: collectAll, frequent: true }],
  }, sectionLevel.page);

  const batch = useMemo<ActionTarget | null>(() => {
    const draft = state.draft;
    if (!draft) return null;
    return { kind: 'selection', items: selection.selectedItems(draft) };
  }, [state.draft, selection]);
  const renderActions = (target: ActionTarget, context?: CardMenu) => {
    const draft = target.kind === 'selection' ? context?.draft ?? state.draft : null;
    return <ObjectActions key={context?.serial} target={target} location={context?.location} revision={revision} writable={writable}
      onMenuDone={context ? () => { menuRelease.current?.(); menuRelease.current = null; menuTrigger.current = null; setContextMenu(null); } : undefined}
      blocked={readonlyReason ?? (state.working || revalidating ? t.assets.wall.waitForTheSelectionToUpdate : undefined)} shortcuts={!selected && !!draft?.paths.size}
      initialCategory={query.category?.length === 1 && categories.has(query.category[0]) ? query.category[0] : null}
      guardWrite={draft ? (token, operation) => selection.perform(token, draft, operation) : undefined}
      onReview={target.kind === 'asset' ? () => { window.location.hash = assetUrl(target.item.path, true, context?.fromSet); } : undefined}
      onOpenSet={id => onOpenSet(id, window.location.hash)} onNotice={onManageAction} />;
  };

  function backgroundContext(event: MouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || shouldUseNativeContextMenu(event.target)) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!isGalleryBackground(target)) return;
    const trigger = scroller.current;
    if (!trigger) return;
    event.preventDefault();
    const location = { x: event.clientX, y: event.clientY, trigger };
    menuRelease.current?.(); menuRelease.current = null; menuTrigger.current = null;
    const draft = selection.snapshot().draft;
    if (draft?.paths.size) {
      setBackgroundMenu(null);
      setContextMenu({ target: { kind: 'selection', items: selection.selectedItems(draft) }, location, draft, serial: ++serial.current });
    } else {
      setContextMenu(null);
      setBackgroundMenu(location);
    }
  }

  const backgroundActions = [
    ...!planned && !selectionLocked && hasMedia ? [{
      id: 'select-all', label: t.assets.selection.selectAllResults, onSelect: collectAll,
    }] : [],
    ...tagClearHref ? [{ id: 'clear-tag-filter', label: t.assets.wall.clearTagFilter, onSelect: () => { window.location.hash = tagClearHref; } }] : [],
  ];
  if (!backgroundActions.length) backgroundActions.push({ id: 'browse-project', label: t.assets.wall.browseProjectStructure,
    onSelect: () => { window.location.hash = href('tree'); } });

  const hoverEnabled = !drag && !contextMenu && !backgroundMenu && !selected;
  return <div className="wall-host" onContextMenu={backgroundContext} onPointerDown={startMarquee} onClickCapture={event => {
    if (consumed.current && event.detail) { consumed.current = false; event.preventDefault(); event.stopPropagation(); }
  }}>
    <div className="wall-caption" role="group" aria-label={t.assets.wall.galleryToolbar}>{tools}
      {!planned && !state.draft && <button type="button" className="button quiet" data-selection="all"
        disabled={selectionLocked || !hasMedia} onClick={collectAll}>{t.assets.selection.selectAllResults}</button>}
    </div>
    {popovers}
    {contextMenu && (!contextMenu.draft || state.draft === contextMenu.draft) && renderActions(contextMenu.target, contextMenu)}
    {backgroundMenu && <ContextMenu label={t.assets.wall.gallery} x={backgroundMenu.x} y={backgroundMenu.y} testId="gallery"
      items={backgroundActions} onClose={restore => { setBackgroundMenu(null); if (restore) backgroundMenu.trigger.focus({ preventScroll: true }); }} />}
    <GalleryScroller scroller={scroller}>
      {memberDragging && <div className="gallery-member-drop"><span role="status" data-pointer-feedback>{memberDragging.memberFolder
        ? <><FolderUp size={16} aria-hidden="true" />{pointerDropLabel({ action: 'rehome', target: memberDragging.memberFolder.label, count: memberDragging.count })}</>
        : <><Ungroup size={16} aria-hidden="true" />{t.shared.objectActions.dropRemoveFromSet}</>}</span></div>}
      <div className="gallery-folder-region" ref={folderRegion}>
        {folders && <GalleryFolders key={filterKey} {...folders} drag={drag} query={query} hoverEnabled={hoverEnabled}
          selection={{ active: selecting, disabled: selectionLocked, picked: folderPicked, toggle: toggleFolder, toggleMember, marquee: folderMarquee,
            dragMember: selectionLocked ? undefined : dragFolderMember }}
          memberHref={assetUrl} rememberOrigin={rememberOrigin} openAsset={(item, location, release) => open(item, null, location, release)} />}
      </div>
      {!page && (resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Skeleton variant="cards" count={8} label={t.assets.wall.loadingAssets} />)}
      {page && !plates && planned && <Empty page icon={SearchX} title={t.assets.gallery.noMatchingPlan(planLabel)} />}
      {page && !plates && !planned && !(folders && query.descendants === false) && (medialess
        ? <Empty page icon={Images} title={t.assets.wall.thisProjectHasNoImagesOrMediaFiles} action={<ArrowLink to={href('tree')}>{t.assets.wall.browseProjectStructure}</ArrowLink>}>
          {medialess.ignored > 0 && t.assets.gallery.ignoredFolders(medialess.ignored)}</Empty>
        : tagClearHref
        ? <Empty page icon={SearchX} title={t.assets.wall.noAssetsMatchBothTheSelectedTagsAndTheOtherFilters} action={<ArrowLink to={tagClearHref}>{t.assets.wall.clearTagFilter}</ArrowLink>} />
        : <Empty page icon={SearchX} title={t.assets.wall.noAssetsMatchTheFilters} />)}
      <SlidingSelection look="ring" measure="transform" ref={wall} options=".plate-cell" className="plate-wall" role="list" aria-label={t.assets.wall.assetCards} data-layout={arrange}
        tabIndex={plates ? shownCursor === null ? 0 : -1 : undefined} onKeyDown={wallKeys}
        onPointerDownCapture={warmDetail} style={{ height: wallShape.height, ...gridBackdrop } as CSSProperties}>
        {rendered.map(i => {
          const cell = wallShape.cells[i];
          const asset = assetWindow.get(i);
          const plan = i >= assetCount ? plans[i - assetCount] : undefined;
          let plate: ReactNode;
          let current = false;
          if (asset) {
            const set = query.sets ? asset.set : null;
            current = selected === (set ? set.id : asset.path);
            plate = <GalleryTile asset={asset} set={set} stamp={stamp?.path === asset.path ? stamp : null} reviewFields={reviewFields}
              current={current} writable={writable} marquee={marquee} cell={cell}
              dragging={!!(set ? assetDragging?.sets.includes(set.id) || assetDragging?.fromSelection && assetDragging.paths.includes(asset.path)
                : assetDragging?.paths.includes(asset.path))}
              index={i} chunk={assetWindow.items(i)} paths={state.draft?.paths ?? noPaths} revision={revision} selecting={selecting}
              disabled={selectionLocked} tabbable={shownCursor === i} hoverEnabled={hoverEnabled} actions={actions} />;
          } else if (plan) {
            current = selected === (plan.fulfilled ? plan.target_path : plan.id);
            plate = <PlannedPlate key={plan.id} plan={plan} label={planLabel} tabbable={shownCursor === i} navigation={{ rememberOrigin,
              href: plan.fulfilled ? (plannedKind(plan.target_path) ? assetUrl(plan.target_path) : href('tree', { path: plan.target_path })) : planUrl(plan.id),
              current }} />;
          } else {
            const error = assetWindow.error(i);
            const offset = Math.floor(i / assetPageSize);
            if (!reportedErrors.has(offset)) {
              reportedErrors.add(offset);
              plate = <div className="atlas-card plate plate-retry">{error
                ? <Failure error={error} retry={() => assetWindow.retry(i)} />
                : <Skeleton variant="tile" label={t.assets.wall.loadingAssets} />}</div>;
            } else {
              plate = <div className="atlas-card plate plate-placeholder" aria-hidden="true"><Skeleton variant="tile" label={t.assets.wall.loadingAssets} /></div>;
            }
          }
          return <div key={asset?.path ?? plan?.id ?? i} data-flip={asset?.path ?? plan?.id ?? i} data-index={i} data-lane={cell.lane} role="presentation" className="plate-cell" data-selected={current || undefined}
            onContextMenu={asset ? event => {
              if (event.defaultPrevented || shouldUseNativeContextMenu(event.target)) return;
              const target = event.target instanceof Element ? event.target : null;
              if (target?.closest('.stack-drop-hint, [data-pointer-feedback]') ||
                target?.closest('button, input, textarea, select, [contenteditable], [role="button"]') &&
                !target.closest('.plate-link, .plate-actions')) return;
              const trigger = event.currentTarget.querySelector<HTMLElement>('.plate-link');
              if (!trigger) return;
              event.preventDefault();
              open(asset, query.sets ? asset.set : null, { x: event.clientX, y: event.clientY, trigger });
            } : undefined}
            style={{ width: cell.width, height: cell.height, transform: `translate(${cell.x}px, ${cell.y}px)`, '--plate-height': `${cell.height - captionHeight - 2}px` } as CSSProperties}>{plate}</div>;
        })}
      </SlidingSelection>
      <div className="wall-marquee" aria-hidden="true" ref={marqueeFrame} />
    </GalleryScroller>
    {!planned && <SelectionBar state={state} readonlyReason={readonlyReason} hasMedia={hasMedia} actions={batch && renderActions(batch)}
      collect={collectAll} clear={selection.reset} />}
  </div>;
}
