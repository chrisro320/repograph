import { number, t } from '../../i18n';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, Film, FolderUp, Grid2X2, Image as ImageIcon, Scan, Undo2, Ungroup, ZoomIn, ZoomOut } from 'lucide-react';
import type { AssetDetail, AssetItem } from '@contract';
import { thumbUrl } from '../../api';
import { errorMessage, useMeta, useRead } from '../../api/hooks';
import { Button, Dialog, Empty, ResizeHandle, StatusDot } from '../../design/ui';
import { switchIn, usePresenceMotion, useSwitchMotion } from '../../design/motion';
import { openAssistant } from '../../shared/assistantStore';
import { AssistantAction } from '../../shared/AssistantAction';
import { indexRoles, memberCaptions, membersByRole } from '../../shared/assetSets';
import { bytes, kinds } from '../../shared/format';
import { assetComparisonImage, ComparisonTrigger } from '../../shared/ImageComparison';
import { MediaPreview } from '../../shared/previews';
import { prepareImage } from '../../shared/imagePreparation';
import { fullImageUrl } from '../../shared/imageUrls';
import { InlineName } from '../../shared/InlineName';
import { PointerDragOverlay, pointerDropLabel, usePointerDrag, usePointerDrop } from '../../shared/pointerDrag';
import type { FileReviewProps } from '../../shared/reviewNavigation';
import { afterMemberRemoval } from '../../shared/reviewNavigation';
import { href } from '../../routes';
import { SetThumb } from '../../shared/SetThumb';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { shortcutLabel, usesFieldKey } from '../../shared/shortcuts';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { categoryPath, indexCategories, parentCategory } from '../../shared/taxonomy';
import { useVisit } from '../../shared/recentVisits';
import { SourceLink } from '../../shared/SourceLink';
import { ObjectActions } from '../../shared/ObjectActions';
import { cancelSharedMediaFlight, launchSharedClose, launchSharedOpen, snapshotStageImage, takeSharedMediaOrigin } from '../../shared/sharedMediaTransition';
import { ContextMenu } from '../../shared/ContextMenu';
import type { ContextMenuItem } from '../../shared/ContextMenu';
import { canCopyImage, copyImage, shouldUseNativeContextMenu } from '../../shared/contextMenuSupport';
import { copyFiles, isFileCopyShortcut } from '../../shared/fileClipboard';
import { fileMenu } from '../../shared/fileMenu';
import { emptyPathSelection, togglePathSelection } from '../../shared/pathSelection';
import type { PathSelection } from '../../shared/pathSelection';
import { draggedMemberPaths, liftMembers, removeSetMembers } from '../../shared/setMemberDrag';
import type { LiftTarget, MemberSet } from '../../shared/setMemberDrag';
import { clampStage, closeUpZoom, fittedStage, panStage, zoomStage } from './stageZoom';
import type { StageGeometry, StageView } from './stageZoom';
import { DownloadOriginal } from './ReviewMedia';
import type { SharedMediaOrigin, SharedReviewSource } from '../../shared/sharedMediaTransition';
import './workbench.css';

const grounds = { dark: t.review.dark, light: t.review.light, check: t.review.checkerboard } as const;
type Ground = keyof typeof grounds;
interface Props extends Pick<FileReviewProps, 'navigation' | 'onManageAction' | 'onUndo' | 'notice' | 'undoing' | 'writable' | 'onOpenSet' | 'onDetach' | 'quickLook' | 'showSet' | 'setId' | 'setPanel' | 'memberUrl'> {
  path: string;
  revision: string | null;
  asset?: AssetDetail; original?: HTMLImageElement | null; originalSize?: boolean; pending: boolean; dirty: boolean; saveFailed: boolean; transitioning: boolean; fallback: ReactNode;
  onClose: (after?: () => void) => void; beforeWrite: (proceed?: () => void) => Promise<boolean>;
  step: (direction: -1 | 1, queue?: boolean) => void; accept: () => void; dismiss: () => void;
  inspector: (node: HTMLDivElement | null) => void; actionRail: (node: HTMLDivElement | null) => void;
  opinionRail: (node: HTMLDivElement | null) => void;
}

export function ReviewWorkbench({ path, asset, revision, original, originalSize, fallback, transitioning, pending, dirty, saveFailed, navigation, onClose, beforeWrite, step, accept, dismiss, quickLook,
  inspector, actionRail, opinionRail, onManageAction, onOpenSet, onDetach, notice, undoing, writable, onUndo, showSet, setId, setPanel: SetPanel, memberUrl }: Props) {
  const [ground, setGround] = useState<Ground>('dark');
  const inspectorRail = useRailSlot(inspector), decisionRail = useRailSlot(actionRail), opinionsRail = useRailSlot(opinionRail);
  const [stage, setStage] = useState<{ path: string; view: StageView; eased: boolean } | null>(null);
  const [panning, setPanning] = useState(false);
  const press = useRef<{ id: number; startX: number; startY: number; x: number; y: number; moved: boolean } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [error, setError] = useState('');
  const [end, setEnd] = useState('');
  const [failed, setFailed] = useState<string | null>(null);
  const [contact, setContact] = useState<string>();
  const [scope, setScope] = useState<{ id: string; group: boolean } | null>(null);
  const tabId = useId();
  const root = useRef<HTMLDivElement>(null);
  const imageArea = useRef<HTMLDivElement>(null);
  const dropArea = useRef<HTMLDivElement>(null);
  const { drag: memberDrag, start: startMemberDrag, ghost: memberGhost, cancel: cancelMemberDrag } =
    usePointerDrag<{ set?: MemberSet; lift?: LiftTarget; paths: string[]; name: string }>();
  const [memberDraft, setMemberDraft] = useState<(PathSelection & { id: string; revision: string }) | null>(null);
  const previousImage = useRef<{ key: unknown; path?: string }>({ key: undefined });
  const renamedImage = useRef<string | null>(null);
  const launchedOpen = useRef(false);
  const [opening, setOpening] = useState(true);
  const retainedSource = useRef<SharedReviewSource | null>(null);
  const openOrigin = useRef<SharedMediaOrigin | null>(null);
  const openFlightPath = useRef<string | null>(null);
  const mounted = useRef(false);
  const stageSnapshot = useRef<{ path: string; area: HTMLDivElement | null; visible: boolean }>({ path: '', area: null, visible: false });
  const info = useRef<HTMLDivElement>(null);
  const scopeContent = useRef<HTMLDivElement>(null);
  const gridButton = useRef<HTMLButtonElement>(null);
  const contactMember = useRef<HTMLButtonElement>(null);
  const inbox = navigation.inbox;
  const membership = asset?.set;
  const groupId = setId || membership?.id;
  const group = useRead('set', groupId ? [groupId] : null);
  const set = group.resource.state === 'ready' && group.resource.data.id === groupId ? group.resource.data : null;
  const proposed = (set?.state ?? membership?.state) === 'proposed';
  const groupActions = !!groupId && (scope?.id === groupId ? scope.group : !!showSet || proposed && navigation.inSet);
  const cover = set?.items.find(item => item.path === set.cover_path);
  useVisit(set && navigation.inSet ? { kind: 'set', id: set.id, title: set.title, thumb: cover?.kind === 'image' ? cover.path : undefined, mtime: cover?.mtime } : null);
  useLayoutEffect(() => {
    if (groupId && showSet) setScope({ id: groupId, group: true });
  }, [groupId, showSet]);
  useLayoutEffect(() => {
    if (saveFailed && groupId) setScope({ id: groupId, group: false });
  }, [saveFailed, groupId]);
  const taxonomy = useRead('taxonomy', []);
  const tree = taxonomy.resource.state === 'ready' ? taxonomy.resource.data : null;
  const categories = useMemo(() => indexCategories(tree?.assets ?? []), [tree]);
  const walking = navigation.inSet ? membership : undefined;
  const members = walking ? set?.items ?? (asset ? [asset] : []) : navigation.neighbours.length ? navigation.neighbours : asset ? [asset] : [];
  const comparison = useMemo(() => set?.items.filter(item => item.kind === 'image').map(assetComparisonImage) ?? [], [set]);
  const { meta } = useMeta();
  const labels = useMemo(() => indexRoles(meta?.set_roles), [meta?.set_roles]);
  const captions = useMemo(() => memberCaptions(members, labels), [members, labels]);
  const roles = useMemo(() => set ? membersByRole(set.items, labels) : [], [set, labels]);
  const displayedPath = asset?.path;
  const openPath = displayedPath ?? path;
  const ix = members.findIndex(item => item.path === displayedPath);
  const strip = walking ? set && { id: set.id, revision: set.revision } : !inbox && revision ? { id: '', revision } : null;
  const memberSelection = memberDraft && strip && memberDraft.id === strip.id && memberDraft.revision === strip.revision
    ? memberDraft : { ...emptyPathSelection, anchor: displayedPath ?? null };
  const liftTarget = (item: AssetItem): LiftTarget | null => {
    const parent = !walking && strip && revision ? parentCategory(categories, item.category) : null;
    return parent && revision ? { id: parent.id, label: categoryPath(categories, parent.id), revision } : null;
  };
  useLayoutEffect(() => { cancelMemberDrag(); }, [cancelMemberDrag, groupId, set?.revision, revision]);
  const shownImage = asset?.kind === 'image' ? original : displayedPath;
  const upcoming = ix < 0 ? [] : [...new Set([1, -1, 2, -2, 3, 4].flatMap(offset => {
    const item = members[walking ? (ix + offset + members.length) % members.length : ix + offset];
    return item?.kind === 'image' && item.path !== displayedPath ? [fullImageUrl(item.path, item.mtime)] : [];
  }))];
  const upcomingKey = upcoming.join('\n');
  useEffect(() => {
    if (opening) return;
    let live = true;
    void upcoming.reduce<Promise<void>>((chain, source) => chain.then(() => live ? prepareImage(source) : undefined), Promise.resolve());
    return () => { live = false; };
  }, [opening, upcomingKey]);
  useLayoutEffect(() => {
    const follow = (event: Event) => {
      const change = (event as CustomEvent<{ from: string; to: string }>).detail;
      if (change && previousImage.current.path === change.from) renamedImage.current = change.to;
    };
    window.addEventListener('repograph:asset-renamed', follow);
    return () => window.removeEventListener('repograph:asset-renamed', follow);
  }, []);
  useLayoutEffect(() => {
    const previous = previousImage.current;
    if (!shownImage || previous.key === shownImage) return;
    previousImage.current = { key: shownImage, path: displayedPath };
    if (renamedImage.current === displayedPath) { renamedImage.current = null; return; }
    if (!previous.key || !imageArea.current) return;
    cancelSharedMediaFlight();
    switchIn(imageArea.current);
  }, [shownImage, displayedPath]);
  useSwitchMotion(scopeContent, groupActions);
  const showContact = !!set && contact === set.id;
  const contactExit = usePresenceMotion<HTMLDivElement>();
  const locked = pending || busy || undoing || transitioning;
  const askable = !!meta?.assistants.length;
  const src = asset && (asset.kind === 'image' ? fullImageUrl(asset.path, asset.mtime) : `${asset.path}:${asset.mtime}`);
  const decisionId = groupId ?? asset?.path;
  const round = inbox?.round;
  const roundComplete = !!round && inbox.remaining === 0;
  const currentImage = comparison.find(image => image.id === asset?.path);
  const compareFirst = currentImage ?? comparison[0];
  const compareSecond = comparison.find(image => image.id !== compareFirst?.id);
  const zoomable = asset?.kind === 'image' && !!original && !!originalSize && !showContact && !roundComplete;
  const staged = zoomable && stage?.path === displayedPath ? stage : null;
  const view = staged?.view ?? fittedStage;
  const zoomed = view.zoom > 1;
  function stageImage() {
    return imageArea.current?.querySelector<HTMLImageElement>(':scope > .bench-original > img') ?? null;
  }
  function stageGeometry(): StageGeometry | null {
    const area = imageArea.current, image = stageImage();
    if (!area || !image?.offsetWidth || !image.offsetHeight || !image.naturalWidth) return null;
    return { pane: { width: area.clientWidth, height: area.clientHeight }, base: { width: image.offsetWidth, height: image.offsetHeight },
      natural: { width: image.naturalWidth, height: image.naturalHeight } };
  }
  function stageOffset(x?: number, y?: number): [number, number] {
    const box = imageArea.current?.getBoundingClientRect();
    return box && x !== undefined && y !== undefined ? [x - box.left - box.width / 2, y - box.top - box.height / 2] : [0, 0];
  }
  function changeView(update: (current: StageView, geometry: StageGeometry) => StageView, eased: boolean) {
    const geometry = stageGeometry();
    if (!zoomable || !geometry || !displayedPath) return;
    const smooth = eased || !!stageImage()?.getAnimations().length;
    setStage(old => {
      const current = old?.path === displayedPath ? old.view : fittedStage;
      const next = update(current, geometry);
      return old?.path === displayedPath && next.zoom === current.zoom && next.x === current.x && next.y === current.y ? old
        : { path: displayedPath, view: next, eased: smooth };
    });
  }
  function zoomAround(factor: number, eased: boolean, x?: number, y?: number) {
    const [dx, dy] = stageOffset(x, y);
    changeView((current, geometry) => zoomStage(current, geometry, current.zoom * factor, dx, dy), eased);
  }
  function fitStage() { changeView(() => fittedStage, true); }
  function pressStart(event: ReactPointerEvent<HTMLDivElement>) {
    if (!zoomable || !event.isPrimary || event.button !== 0 || !zoomed && !(event.target instanceof HTMLImageElement)) return;
    if (zoomed) event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    press.current = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, moved: false };
  }
  function pressMove(event: ReactPointerEvent<HTMLDivElement>) {
    const start = press.current;
    if (start?.id !== event.pointerId || !start.moved && Math.hypot(event.clientX - start.startX, event.clientY - start.startY) < 4) return;
    start.moved = true;
    if (!zoomed) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    start.x = event.clientX; start.y = event.clientY;
    setPanning(true);
    changeView((current, geometry) => panStage(current, geometry, dx, dy), false);
  }
  function pressEnd(event: ReactPointerEvent<HTMLDivElement>) {
    const start = press.current;
    if (start?.id !== event.pointerId) return;
    pressCancel();
    if (start.moved) return;
    if (zoomed) { fitStage(); return; }
    const [dx, dy] = stageOffset(event.clientX, event.clientY);
    changeView((current, geometry) => zoomStage(current, geometry, closeUpZoom(geometry), dx, dy), true);
  }
  function pressCancel() {
    press.current = null;
    setPanning(false);
  }
  function openMenu(event: ReactMouseEvent<HTMLDivElement>) {
    const target = event.target instanceof Element ? event.target : null;
    const area = imageArea.current;
    if (!asset || !area || !target || showContact || roundComplete || shouldUseNativeContextMenu(target)) return;
    const keyboard = target === root.current;
    if (!keyboard && !area.contains(target) && !target.matches('.bench-canvas')) return;
    event.preventDefault();
    const box = area.getBoundingClientRect();
    setMenu(keyboard ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { x: event.clientX, y: event.clientY });
  }
  useEffect(() => {
    const area = imageArea.current;
    if (!area || !zoomable) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const scroll = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? area.clientHeight : 1);
      if (scroll) zoomAround(Math.exp(-scroll / 400), false, event.clientX, event.clientY);
    };
    area.addEventListener('wheel', wheel, { passive: false });
    return () => area.removeEventListener('wheel', wheel);
  });
  useLayoutEffect(() => {
    const area = imageArea.current;
    if (!area || !zoomed) return;
    const observer = new ResizeObserver(() => changeView(clampStage, false));
    observer.observe(area);
    return () => observer.disconnect();
  }, [zoomed, displayedPath]);
  useLayoutEffect(() => {
    setMenu(null);
    setStage(null);
    press.current = null;
    setPanning(false);
  }, [displayedPath, showContact]);
  useLayoutEffect(() => {
    stageSnapshot.current = { path: displayedPath ?? '', area: imageArea.current, visible: !showContact && !zoomed && !roundComplete };
  });
  useLayoutEffect(() => {
    const dialog = root.current?.closest('dialog');
    if (!dialog || launchedOpen.current || !asset || zoomed || showContact) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const area = imageArea.current;
        if (!area || !dialog.open) return;
        launchedOpen.current = true;
        openOrigin.current = takeSharedMediaOrigin(openPath);
        const retained = asset.kind === 'image' && original
          ? launchSharedOpen(openPath, area, openOrigin.current, quickLook ? 'card' : undefined) : null;
        retainedSource.current = retained;
        dialog.setAttribute('data-review-ready', '');
        if (retained) {
          openFlightPath.current = openPath;
          void retained.settled.then(() => { if (mounted.current) setOpening(false); });
        } else setOpening(false);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [openPath, asset, original, zoomed, showContact, quickLook]);
  useLayoutEffect(() => {
    const dialog = root.current?.closest('dialog');
    const hint = window.setTimeout(() => { dialog?.setAttribute('data-review-ready', ''); }, 350);
    return () => window.clearTimeout(hint);
  }, []);
  useLayoutEffect(() => {
    if (openFlightPath.current && openPath && openPath !== openFlightPath.current) {
      openFlightPath.current = null;
      cancelSharedMediaFlight();
    }
  }, [openPath]);
  useLayoutEffect(() => {
    if (zoomed || showContact) {
      openFlightPath.current = null;
      cancelSharedMediaFlight();
    }
  }, [zoomed, showContact]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const dialog = root.current?.closest('dialog');
      const shell = dialog?.querySelector<HTMLElement>(':scope > .dialog-inner');
      if (dialog && shell) {
        dialog.style.setProperty('--bench-exit-opacity', getComputedStyle(shell).opacity);
        dialog.style.setProperty('--bench-backdrop-exit-opacity', getComputedStyle(dialog, '::backdrop').opacity);
      }
      const { path: closingPath, area, visible } = stageSnapshot.current;
      const captured = closingPath && area && visible ? snapshotStageImage(area, closingPath) : null;
      const retained = retainedSource.current;
      queueMicrotask(() => queueMicrotask(() => {
        if (mounted.current) return;
        openFlightPath.current = null;
        if (launchSharedClose(captured, openOrigin.current, quickLook ? 'card' : undefined, retained, dialog ?? null)) {
          if (area) area.style.opacity = '0';
        } else cancelSharedMediaFlight();
      }));
    };
  }, [quickLook]);

  useEffect(() => { root.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    if (!locked && document.activeElement === document.body) root.current?.focus({ preventScroll: true });
  }, [locked]);
  useLayoutEffect(() => {
    const stage = root.current;
    if (stage && !stage.closest('dialog')?.contains(document.activeElement)) stage.focus({ preventScroll: true });
  }, [asset?.path, set?.id]);
  useLayoutEffect(() => { if (info.current) info.current.scrollTop = 0; }, [decisionId]);
  useLayoutEffect(() => { if (showContact) contactMember.current?.focus(); }, [showContact]);

  function requestClose() {
    if (showContact) closeContact();
    else if (!pending && !busy && !writing.current) onClose();
  }
  function closeContact() {
    setContact(undefined);
    gridButton.current?.focus({ preventScroll: true });
  }
  function choose(path: string, id?: string) {
    if (locked || path === asset?.path && (!id || navigation.inSet)) return;
    beforeWrite(() => {
      if (showContact) closeContact();
      if (id && inbox && !navigation.inSet) window.location.hash = href('assets', { quick: path, set: id });
      else navigation.choose(path, id);
    });
  }
  usePointerDrop(dropArea, () => {
    const payload = memberDrag?.payload;
    const lift = payload?.lift;
    if (payload && lift) {
      if (locked || !writable || writing.current || lift.revision !== revision) return;
      const route = window.location.hash;
      writing.current = true; setBusy(true); setError('');
      void (async () => {
        try {
          if (!(await beforeWrite())) return;
          const lifted = new Set(payload.paths);
          const current = members.findIndex(item => item.path === openPath);
          const survivor = lifted.has(openPath) && current >= 0
            ? [...members.slice(current + 1), ...members.slice(0, current)].find(item => !lifted.has(item.path)) : undefined;
          const result = await liftMembers(lift, payload.paths, payload.name);
          onManageAction(result);
          setMemberDraft(null);
          if (survivor && window.location.hash === route) navigation.choose(survivor.path);
        } catch (reason) { setError(errorMessage(reason)); }
        finally { writing.current = false; setBusy(false); }
      })();
      return;
    }
    if (!payload?.set || !set || locked || !writable || writing.current || payload.set.id !== set.id || payload.set.revision !== set.revision) return;
    const source = payload.set;
    const route = window.location.hash;
    writing.current = true; setBusy(true); setError('');
    void (async () => {
      try {
        if (!(await beforeWrite())) return;
        const dissolves = set.members.length - payload.paths.length < 2;
        const removed = new Set(payload.paths);
        let next: (() => void) | null | undefined;
        if (dissolves || removed.has(openPath)) {
          if (dissolves || payload.paths.length === 1) next = await afterMemberRemoval(navigation, dissolves, onDetach, () => onClose());
          else {
            const current = set.items.findIndex(item => item.path === openPath);
            const survivor = [...set.items.slice(current + 1), ...set.items.slice(0, current)].find(item => !removed.has(item.path));
            next = survivor ? () => navigation.choose(survivor.path, set.id) : await afterMemberRemoval(navigation, false, onDetach, () => onClose());
          }
        }
        if (window.location.hash !== route) return;
        const result = await removeSetMembers(source, payload.paths, payload.name);
        onManageAction(result);
        setMemberDraft(null);
        if (window.location.hash === route) next?.();
      } catch (reason) { setError(errorMessage(reason)); }
      finally { writing.current = false; setBusy(false); }
    })();
  });

  function nextSet() {
    if (!set || locked || writing.current) return;
    beforeWrite(() => {
      writing.current = true; setBusy(true); setError('');
      const route = window.location.hash;
      void navigation.findNextSet(set.id).then(go => {
        if (window.location.hash !== route) return;
        if (go) go(); else setEnd(set.id);
      }).catch(reason => setError(errorMessage(reason))).finally(() => { writing.current = false; setBusy(false); });
    });
  }
  function keys(event: KeyboardEvent) {
    if (asset && !roundComplete && !showContact && isFileCopyShortcut(event) && event.target instanceof Element &&
        (event.target === root.current || event.target.closest('.bench-main'))) {
      event.preventDefault();
      void copyFiles([asset.path]);
      return;
    }
    if (event.defaultPrevented || event.isComposing || usesFieldKey(event) || !(event.target instanceof HTMLElement) ||
        event.target.closest('audio, video, [role="menu"], [role="tree"], [role="treeitem"], [role="separator"], [role="tablist"]')) return;
    const dialog = root.current?.closest('dialog[open]');
    if (!dialog || (event.target === document.body ? Array.from(document.querySelectorAll('dialog[open]')).at(-1) : event.target.closest('dialog')) !== dialog) return;
    const key = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key === 'z') {
      event.preventDefault(); if (!locked && writable && !event.repeat && (notice?.undoable || !round)) beforeWrite(onUndo); return;
    }
    if (zoomable && !event.altKey && !event.ctrlKey && !event.metaKey && ['+', '=', '-', '0'].includes(key)) {
      event.preventDefault();
      if (key === '0') fitStage(); else zoomAround(key === '-' ? .8 : 1.25, true);
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (key === 'escape' && !showContact && memberSelection.paths.size) {
      event.preventDefault();
      setMemberDraft(null);
      return;
    }
    if (zoomed && key === 'escape') {
      event.preventDefault();
      fitStage();
      return;
    }
    if (event.repeat) {
      if (key === 'enter' || key === ' ') event.preventDefault();
      return;
    }
    if (key === ' ' && !event.target.closest('button, a, summary, [role="button"]')) {
      event.preventDefault();
      if (zoomed) fitStage(); else requestClose();
      return;
    }
    if (roundComplete) return;
    const acrossQueue = key === 'arrowup' || key === 'arrowdown';
    const direction = key === 'arrowleft' || key === 'arrowup' ? -1 : key === 'arrowright' || key === 'arrowdown' ? 1 : 0;
    if (direction && (!acrossQueue || inbox) && !showContact) {
      event.preventDefault();
      const movement = acrossQueue ? inbox : navigation;
      if (!locked && (direction === -1 ? movement?.previous : movement?.next)) step(direction, acrossQueue);
    } else if (!groupActions && !locked && key === 'x') {
      event.preventDefault(); dismiss();
    } else if (!groupActions && !locked && key === 'enter' && !event.target.closest('button, a, summary, [role="button"]')) {
      if (showContact) return;
      event.preventDefault();
      accept();
    }
  }
  useLayoutEffect(() => {
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });
  const reviewing = inbox?.kind === 'review' && (asset?.content_changed || asset?.status === 'in_review');
  const decision = groupActions || roundComplete ? null : reviewing ? [t.review.approve, t.review.sendBack] : inbox?.kind !== 'review' && asset?.suggestion ? [t.review.acceptClassificationSuggestion, t.review.ignoreClassificationSuggestion] : null;
  useCommandSection({
    title: t.review.reviewWorkbench,
    shortcuts: [
      ...showContact ? [] : [{ keys: ['←', '→'], label: walking ? t.review.previousOrNextInSet : t.review.previousOrNext }],
      ...inbox && !roundComplete ? [{ keys: ['↑', '↓'], label: t.review.previousOrNextItem }] : [],
      ...decision ? [{ keys: ['Enter'], label: decision[0] }, { keys: ['X'], label: decision[1] }] : [],
      ...writable ? [{ keys: [shortcutLabel('Z')], label: t.review.undoLastAction }] : [],
      ...zoomable ? [{ keys: ['+', '−'], label: t.review.zoomInOrOut }, { keys: ['0'], label: t.review.fitToWindow }] : [],
      { keys: ['Space', 'Esc'], label: showContact ? t.review.returnToSingleView : zoomed ? t.review.fitToWindow : round ? t.review.returnToInbox : quickLook ? t.review.returnToGallery : t.review.returnToFilePage },
    ],
  }, sectionLevel.overlay, root);
  const heading = set?.title ?? membership?.title ?? (inbox?.kind === 'review' ? t.review.decideWhetherToApprove : inbox?.kind === 'suggestion' ? t.review.reviewClassificationSuggestion : t.review.assetFile);
  const receipt = error || notice?.message;
  const menuItems: ContextMenuItem[] = !asset || !menu ? [] : [
    ...zoomable ? [
      { id: 'zoom-in', label: t.review.zoomIn, icon: <ZoomIn size={16} aria-hidden="true" />, shortcut: '+', onSelect: () => zoomAround(1.25, true, menu.x, menu.y) },
      { id: 'zoom-out', label: t.review.zoomOut, icon: <ZoomOut size={16} aria-hidden="true" />, shortcut: '-', disabled: !zoomed, onSelect: () => zoomAround(.8, true, menu.x, menu.y) },
      { id: 'zoom-fit', label: t.review.fitToWindow, icon: <Scan size={16} aria-hidden="true" />, shortcut: '0', disabled: !zoomed, onSelect: fitStage },
    ] : [],
    ...asset.kind === 'image' && original && canCopyImage() ? [{ id: 'copy-image', label: t.review.copyImage, icon: <ImageIcon size={16} aria-hidden="true" />, onSelect: () => {
      void copyImage(original).then(ok => onManageAction({ message: ok ? t.review.imageCopied : t.review.couldNotCopyImage, undoable: false, tone: ok ? 'default' : 'error' }));
    } }] : [],
    ...fileMenu(asset.path, asset.mtime),
  ].map((item, index, items) => ({ ...item, separated: index > 0 && !item.id.startsWith('zoom') && items[index - 1].id.startsWith('zoom') }));
  return <Dialog title={t.review.reviewWorkbench} titleClassName="visually-hidden" open onClose={requestClose}>
    <div className="review-workbench" data-review="workbench" ref={root} tabIndex={-1} onContextMenu={openMenu}>
      <div className="bench-main">
        <header className="bench-tools"><SourceLink /><div className="bench-file" data-file-path={asset?.path}><strong title={asset?.path}>{asset
          ? <InlineName target={{ kind: 'asset', path: asset.path }} name={asset.name} revision={revision} writable={writable && !locked && !asset.linked}
            beforeWrite={beforeWrite} onNotice={onManageAction} onBusy={setBusy} /> : t.review.assetPreview}</strong>
          <small>{asset && <>{kinds[asset.kind]} · {asset.ext.toUpperCase()} · {bytes(asset.size)}{asset.width && asset.height ? ` · ${asset.width} × ${asset.height}` : ''}</>}</small></div>
          <div className="bench-views"><SlidingSelection className="atlas-switch bench-grounds" role="group" aria-label={t.review.previewBackground}>
            {(Object.keys(grounds) as Ground[]).map(key => <button key={key} type="button" aria-pressed={ground === key} onClick={() => setGround(key)}>
              <i data-swatch={key} />{grounds[key]}</button>)}</SlidingSelection>
            {askable && asset && <AssistantAction className="bench-ask" disabled={locked} title={t.review.askTheAssistantAboutThisFile}
              onClick={() => onClose(() => openAssistant([asset.path]))}>{t.review.askTheAssistant}</AssistantAction>}
          </div></header>
        <div className="bench-canvas" ref={dropArea} data-ground={ground} data-pointer-zone="" data-pointer-drop={memberDrag ? 'remove' : undefined}>
          {memberDrag && <div className="bench-member-drop" role="status" data-pointer-feedback>{memberDrag.payload.lift
            ? <><FolderUp size={16} aria-hidden="true" />{pointerDropLabel({ action: 'rehome', target: memberDrag.payload.lift.label, count: memberDrag.payload.paths.length })}</>
            : <><Ungroup size={16} aria-hidden="true" />{t.shared.objectActions.dropRemoveFromSet}</>}</div>}
          <div className="bench-image-area" ref={imageArea} inert={showContact} onErrorCapture={() => setFailed(src ?? null)}
            data-zoomable={zoomable || undefined} data-zoomed={zoomed || undefined} data-panning={zoomed && panning || undefined} data-zoom-ease={staged?.eased || undefined}
            style={zoomed ? { '--zoom': view.zoom, '--zoom-x': view.zoom * view.x, '--zoom-y': view.zoom * view.y } as CSSProperties : undefined}
            onPointerDown={pressStart} onPointerMove={pressMove} onPointerUp={pressEnd} onPointerCancel={pressCancel} onLostPointerCapture={pressCancel}
            onDragStart={event => { if (zoomed) event.preventDefault(); }}>
            {!asset ? !path && (group.resource.state === 'error' || set && !set.items.length) ? <Empty title={t.review.noAssetsInThisSetCan} /> : fallback
              : failed === src || (asset.kind === 'image' && original === null) ? <>
                {asset.kind === 'video' && <img className="media-preview" src={thumbUrl(asset.path, 1024, asset.mtime)} alt="" />}
                <Empty title={t.review.cannotLoadOriginalPreview}>{t.review.downloadTheOriginalToViewIt2}<br /><DownloadOriginal asset={asset} /></Empty></>
              : asset.kind === 'model' && asset.ext !== 'glb' ? <Empty title={t.review.thisModelFormatCannotBePreviewed}>{t.review.downloadTheOriginalToViewIt}<br /><DownloadOriginal asset={asset} /></Empty>
                : asset.kind === 'image' && original ? <OriginalImage image={original} name={asset.name} />
                  : <MediaPreview path={asset.path} kind={asset.kind} mtime={asset.mtime} w={1024}
                    modelPoster={asset.kind === 'model' && original ? <OriginalImage image={original} name={asset.name} /> : undefined} />}
          </div>
          {!showContact && <nav className="bench-arrows" aria-label={walking ? t.review.navigateInSetOrder : inbox ? t.review.navigateInTaskOrder : t.review.navigateInGalleryOrder}>
            <button type="button" aria-label={t.review.previousImage} title={t.review.previousImage2} aria-keyshortcuts="ArrowLeft" disabled={locked || !navigation.previous} onClick={() => step(-1)}><ChevronLeft /></button>
            <button type="button" aria-label={t.review.nextImage} title={t.review.nextImage2} aria-keyshortcuts="ArrowRight" disabled={locked || !navigation.next} onClick={() => step(1)}><ChevronRight /></button>
          </nav>}
          {showContact && <SlidingSelection look="ring" className="bench-contact" ref={contactExit} data-file-set={set.id} aria-label={t.review.allAssetsInSet} options="section > div > button">{roles.map(({ role, members: items }) => <section key={role}>
            <h3>{labels.get(role) ?? role} <small>{number.format(items.length)}</small></h3>
            <div>{items.map(item => <button type="button" key={item.path} ref={item.path === asset?.path ? contactMember : undefined}
              data-file-path={item.path} data-file-open aria-current={item.path === asset?.path ? 'true' : undefined}
              title={item.name} disabled={locked} onClick={() => item.path === asset?.path ? closeContact() : choose(item.path, set.id)}>
              <SetThumb item={item} kind={item.kind} /><span>{item.name}</span></button>)}</div>
          </section>)}</SlidingSelection>}
        </div>
        <footer className="bench-film"><div className="bench-film-label"><Film size={16} /><strong>{walking ? t.review.assetsInSet : inbox ? t.review.nearbyTasks : t.review.nearbyAssets}</strong>
          <small>{walking && ix >= 0 ? t.review.navigationPosition(ix + 1, set ? members.length : walking.size) : t.review.navigate}</small>
          {membership && <button type="button" ref={gridButton} className="button quiet bench-index-button" aria-expanded={showContact} disabled={!set || locked}
            onClick={() => { if (showContact) closeContact(); else setContact(set?.id); }}><Grid2X2 size={14} />{showContact ? t.review.returnToSingleView : t.review.overviewSize(membership.size)}</button>}
          {set && compareFirst && compareSecond && <ComparisonTrigger key={set.id} className="bench-compare" items={comparison} initial={[compareFirst, compareSecond]} disabled={transitioning} />}</div>
          <SlidingSelection className="bench-frames" options={'button[aria-current="true"]'} reflow=":scope > button" aria-label={walking ? t.review.setAssetThumbnails : inbox ? t.review.nearbyTaskThumbnails : t.review.nearbyAssetThumbnails} scrollSelection>{members.map(item => <button type="button" key={item.path}
            data-file-path={item.path} data-file-open={item.path !== asset?.path || undefined}
            data-picked={strip && memberSelection.paths.has(item.path) || undefined}
            data-dragging={memberDrag?.payload.paths.includes(item.path) || undefined}
            data-pointer-source={writable && !locked && (walking ? !!set : !!liftTarget(item)) || undefined}
            aria-current={item.path === asset?.path ? 'true' : undefined} aria-pressed={strip ? memberSelection.paths.has(item.path) : undefined} disabled={locked}
            aria-label={t.review.viewAsset(item.name)} title={item.name}
            onPointerDown={event => {
              if (!writable || locked) return;
              const lift = walking ? null : liftTarget(item);
              const target = walking ? set && { set } : lift && { lift };
              if (!target) return;
              startMemberDrag(event, () => {
                const paths = draggedMemberPaths(item.path, members, memberSelection.paths);
                return { payload: { ...target, paths, name: item.name }, count: paths.length,
                  preview: <div className="member-drag-preview"><SetThumb item={item} kind={item.kind} /><strong>{item.name}</strong></div> };
              });
            }}
            onClick={event => {
              if (strip && !event.altKey && (event.ctrlKey || event.metaKey || event.shiftKey)) {
                const index = members.findIndex(member => member.path === item.path);
                if (index >= 0) setMemberDraft({ ...togglePathSelection(memberSelection, members, index, event.shiftKey), ...strip });
              } else choose(item.path, walking && set ? set.id : undefined);
            }}>
            <SetThumb item={item} kind={item.kind} /><span className="bench-caption">{captions.get(item.path)}</span>
            <span className="member-fullname" aria-hidden="true">{item.name}</span>
            {strip && memberSelection.paths.has(item.path) && <span className="bench-frame-check" aria-hidden="true"><Check size={14} strokeWidth={2.5} /></span>}</button>)}</SlidingSelection></footer>
      </div>
      <aside className="bench-rail asset-review" aria-label={t.review.reviewInformation}>
        <ResizeHandle edge="start" property="--bench-rail" storageKey="repograph.bench-rail-width" min={260} max={590} reserve={460} label={t.review.resizeReviewInformationPanel} />
        <header className="bench-title"><span className="kicker">{inbox?.label ?? t.review.reviewWorkbench}</span><h2 title={heading}>{groupId && (set || membership)
          ? <InlineName target={{ kind: 'set', id: groupId }} name={heading} revision={set?.revision ?? revision} writable={writable && !locked}
            beforeWrite={beforeWrite} onNotice={onManageAction} onBusy={setBusy} /> : heading}</h2></header>
        {inbox && <div className="bench-queue">
          <p>{inbox.position !== null && <strong>{t.review.queuePosition(inbox.position, round ? round.total : null)}</strong>}<span>{t.review.remainingTasks(inbox.remaining)}</span></p>
          <div><button type="button" className="button quiet" title={t.review.previousTask} aria-label={t.review.previousTask2} aria-keyshortcuts="ArrowUp" disabled={locked || !inbox.previous} onClick={() => step(-1, true)}><ChevronLeft size={16} /></button>
            <button type="button" className="button quiet" title={t.review.nextTask} aria-label={t.review.nextTask2} aria-keyshortcuts="ArrowDown" disabled={locked || !inbox.next} onClick={() => step(1, true)}><ChevronRight size={16} /></button></div>
        </div>}
        {groupId && !roundComplete && <SlidingSelection look="underline" className="bench-inspector-tabs" role="tablist" aria-label={t.review.reviewContent}>
          <button type="button" id={`${tabId}-file`} role="tab" aria-selected={!groupActions} aria-controls={`${tabId}-details`}
            tabIndex={groupActions ? -1 : 0} onClick={() => setScope({ id: groupId, group: false })}>{t.review.reviewDetails}</button>
          <button type="button" id={`${tabId}-set`} role="tab" aria-selected={groupActions} aria-controls={`${tabId}-members`}
            tabIndex={groupActions ? 0 : -1} onClick={() => setScope({ id: groupId, group: true })}>{t.review.assetSet}</button>
        </SlidingSelection>}
        <div className="bench-info" ref={info}>
          <div ref={scopeContent}>
            <div id={`${tabId}-details`} role={groupId && !roundComplete ? 'tabpanel' : undefined} aria-labelledby={groupId && !roundComplete ? `${tabId}-file` : undefined} hidden={groupActions}>
              {membership && <p className="bench-member-role"><StatusDot label={proposed ? t.review.pendingApproval : t.review.approved} tone={proposed ? 'warm' : 'good'} /> · {labels.get(membership.role) ?? membership.role}</p>}
              {asset && !roundComplete && <>
                <div className="bench-opinion-rail" ref={opinionsRail} />
                <ObjectActions key={asset.path} target={{ kind: 'asset', item: asset }} revision={revision} writable={writable}
                  blocked={locked ? t.review.waitForTheCurrentOperationTo : undefined} beforeWrite={beforeWrite}
                  shortcuts={!showContact && !groupActions} onNotice={onManageAction} onBusy={setBusy}
                  onOpenSet={id => beforeWrite(() => { if (id === groupId) setScope({ id, group: true }); else onOpenSet(id); })}
                  beforeChange={async (kind, dissolves) => {
                    if (kind === 'discard') return (await navigation.find(1).catch(() => null)) ?? (() => onClose());
                    if (kind === 'remove') return afterMemberRemoval(navigation, dissolves, onDetach, () => onClose());
                    if (kind === 'move' && inbox?.kind === 'suggestion') return inbox.afterDecision();
                  }}
                  detach={(kind, _dissolves, write) => {
                    if (inbox?.kind !== 'suggestion' || kind !== 'move') return false;
                    inbox.settle({ id: asset.path, kind: 'suggestion', title: asset.name }, write);
                    return true;
                  }} />
              </>}
              <div ref={inspectorRail} />
              {asset && <details className="review-more bench-location"><summary>{t.review.location}<ChevronDown size={16} aria-hidden="true" /></summary><code data-file-path={asset.path}>{asset.path}</code></details>}
            </div>
            {groupId && !roundComplete && <div id={`${tabId}-members`} role="tabpanel" aria-labelledby={`${tabId}-set`} hidden={!groupActions}>
              {groupActions && <SetPanel id={groupId} embedded activePath={asset?.path} writable={writable} categories={categories}
                blockedReason={locked && !!path ? t.review.waitForTheCurrentOperationTo : undefined} beforeWrite={beforeWrite}
                memberUrl={member => memberUrl?.(member, groupId) ?? href('assets', { quick: member, set: groupId })}
                openPreview={member => {
                  if (member !== asset?.path) choose(member, groupId);
                  else {
                    if (showContact) closeContact();
                    setScope({ id: groupId, group: false });
                  }
                }} onBusy={setBusy} onClose={onDetach ?? (() => onClose())} onDiscard={() => onClose()}
                moveShortcutBlocked={showContact} onManageAction={onManageAction} findNext={() => navigation.findNextSet(groupId)}
                noNext={() => setEnd(groupId)} settle={inbox?.kind === 'set' && set ? write => inbox.settle({ id: set.id, kind: 'set', title: set.title }, write) : undefined} />}
            </div>}
          </div>
        </div>
        <footer className="bench-decision">
          <div className="bench-choices" data-complete={inbox?.remaining === 0 || undefined}>
            {!inbox && membership && !proposed && <Button className="bench-confirm" disabled={!set || locked || end === membership.id} onClick={nextSet}>
              {end === membership.id ? t.review.lastSetReached : t.review.nextSet}<ArrowRight size={16} /></Button>}
            <div ref={decisionRail} hidden={groupActions} />
            {inbox?.remaining === 0 && <div className="bench-complete"><p role="status"><Check size={16} />{round ? t.review.thisReviewRoundIsComplete : t.review.thisListIsComplete}</p>
              {round && (round.nextLabel ? <Button className="primary" disabled={round.starting || locked} onClick={() => beforeWrite(round.startNext)}>{round.nextLabel}<ArrowRight size={16} /></Button>
                : <Button onClick={() => onClose()}>{t.review.returnToInbox}</Button>)}</div>}
          </div>
          <div className="bench-receipt" data-error={!!error || notice?.tone === 'error' || undefined}>
            <span role={error || notice?.tone === 'error' ? 'alert' : 'status'} title={receipt}>{receipt || (end === groupId ? t.review.lastSetReached : dirty ? t.review.reviewDetailsHaveUnsavedChanges : '')}</span>
            <Button className="quiet" disabled={locked || !writable || !notice?.undoable} title={t.review.undoShortcut(shortcutLabel('Z'))} onClick={() => beforeWrite(onUndo)}><Undo2 size={14} />{t.common.undo}</Button>
            {notice?.queueHref && <a className="bench-queue-link" href={notice.queueHref}>{notice.queueLabel ?? t.review.goToReview}<ArrowRight size={14} /></a>}
          </div>
          <p className="bench-hint">{inbox && !roundComplete && <span><kbd>↑</kbd> <kbd>↓</kbd> {t.review.switchTask}</span>}<span><kbd>Esc</kbd> {zoomed ? t.review.fitToWindow : round ? t.review.returnToInbox : quickLook ? t.review.returnToGallery : t.review.returnToFilePage}</span><span><kbd>?</kbd> {t.review.allShortcuts}</span></p>
        </footer>
      </aside>
      {menu && asset && createPortal(<ContextMenu label={asset.name} x={menu.x} y={menu.y} testId="stage" items={menuItems} restoreOnSelect
        onClose={restore => { setMenu(null); if (restore) root.current?.focus({ preventScroll: true }); }} />, root.current?.closest('dialog') ?? document.body)}
      <PointerDragOverlay drag={memberDrag} ghost={memberGhost} className="gallery-feature" />
    </div>
  </Dialog>;
}

function useRailSlot(attach: (node: HTMLDivElement | null) => void) {
  return useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    attach(node);
    return () => {
      node.append(...Array.from(node.childNodes, child => child.cloneNode(true)));
      attach(null);
    };
  }, [attach]);
}

function OriginalImage({ image, name }: { image: HTMLImageElement; name: string }) {
  const attach = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    image.alt = name;
    node.replaceChildren(image);
  }, [image, name]);
  const ratio = image.naturalWidth && image.naturalHeight ? image.naturalWidth / image.naturalHeight : undefined;
  return <div className="bench-original" ref={attach} style={ratio ? { '--bench-ratio': ratio } as CSSProperties : undefined} />;
}
