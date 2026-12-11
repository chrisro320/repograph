import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Download, Film, Grid2X2, Image as ImageIcon, Scan, Sparkles, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import type { AssetDetail } from '@contract';
import { fileUrl } from '../../api';
import { errorMessage, useMeta, useRead } from '../../api/hooks';
import { Button, Dialog, Empty, ResizeHandle, StatusDot } from '../../design/ui';
import { switchIn, usePresenceMotion, useSwitchMotion } from '../../design/motion';
import { openAssistant } from '../../shared/assistantStore';
import { indexRoles, memberCaptions, membersByRole } from '../../shared/assetSets';
import { bytes, kinds, number } from '../../shared/format';
import { assetComparisonImage, ComparisonTrigger } from '../../shared/ImageComparison';
import { MediaPreview } from '../../shared/previews';
import { prepareImage } from '../../shared/imagePreparation';
import type { FileReviewProps } from '../../shared/reviewNavigation';
import { afterMemberRemoval } from '../../shared/reviewNavigation';
import { href } from '../../routes';
import { SetThumb } from '../../shared/SetThumb';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { shortcutLabel, usesFieldKey } from '../../shared/shortcuts';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { indexCategories } from '../../shared/taxonomy';
import { useVisit } from '../../shared/recentVisits';
import { SelectionOutcome } from '../../shared/SelectionOutcome';
import { ObjectActions } from '../../shared/ObjectActions';
import { cancelSharedMediaFlight, launchSharedClose, launchSharedOpen, snapshotStageImage, takeSharedMediaOrigin } from '../../shared/sharedMediaTransition';
import { ContextMenu } from '../../shared/ContextMenu';
import type { ContextMenuItem } from '../../shared/ContextMenu';
import { canCopyImage, copyImage, copyRelativePaths, downloadFile, shouldUseNativeContextMenu } from '../../shared/contextMenu';
import { clampStage, closeUpZoom, fittedStage, panStage, zoomStage } from './stageZoom';
import type { StageGeometry, StageView } from './stageZoom';
import { DownloadOriginal } from './ReviewMedia';
import type { SharedMediaOrigin, SharedReviewSource } from '../../shared/sharedMediaTransition';
import './workbench.css';

const grounds = { dark: '深色', light: '淺色', check: '棋盤格' } as const;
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
  const previousImage = useRef<{ key: unknown; path?: string }>({ key: undefined });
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
  const shownImage = asset?.kind === 'image' ? original : displayedPath;
  const upcoming = ix < 0 ? [] : [...new Set([1, -1, 2, -2, 3, 4].flatMap(offset => {
    const item = members[walking ? (ix + offset + members.length) % members.length : ix + offset];
    return item?.kind === 'image' && item.path !== displayedPath ? [fileUrl(item.path, item.mtime)] : [];
  }))];
  const upcomingKey = upcoming.join('\n');
  useEffect(() => {
    if (opening) return;
    let live = true;
    void upcoming.reduce<Promise<void>>((chain, source) => chain.then(() => live ? prepareImage(source) : undefined), Promise.resolve());
    return () => { live = false; };
  }, [opening, upcomingKey]);
  useLayoutEffect(() => {
    const previous = previousImage.current;
    if (!shownImage || previous.key === shownImage) return;
    previousImage.current = { key: shownImage, path: displayedPath };
    if (!previous.key || !imageArea.current) return;
    cancelSharedMediaFlight();
    const from = members.findIndex(item => item.path === previous.path);
    switchIn(imageArea.current, from < 0 || ix < 0 ? 0 : Math.sign(ix - from));
  }, [shownImage, displayedPath, ix, members]);
  useSwitchMotion(scopeContent, groupActions, Number(groupActions));
  const showContact = !!set && contact === set.id;
  const contactExit = usePresenceMotion<HTMLDivElement>();
  const locked = pending || busy || undoing || transitioning;
  const askable = !!meta?.assistants.length;
  const src = asset && fileUrl(asset.path, asset.mtime);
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
    if (!asset || !area || !target || showContact || shouldUseNativeContextMenu(target) || target.closest('video, audio, .model-preview')) return;
    const keyboard = target === root.current;
    if (!keyboard && !area.contains(target)) return;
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
    if (event.defaultPrevented || event.isComposing || usesFieldKey(event) || !(event.target instanceof HTMLElement) ||
        event.target.closest('audio, video, [role="menu"], [role="tree"], [role="treeitem"], [role="separator"], [role="tablist"]')) return;
    const dialog = root.current?.closest('dialog[open]');
    if (!dialog || (event.target === document.body ? Array.from(document.querySelectorAll('dialog[open]')).at(-1) : event.target.closest('dialog')) !== dialog) return;
    const key = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key === 'z') {
      event.preventDefault(); if (!locked && writable && !event.repeat && (notice?.undoable || !round && !notice?.basket)) beforeWrite(onUndo); return;
    }
    if (zoomable && !event.altKey && !event.ctrlKey && !event.metaKey && ['+', '=', '-', '0'].includes(key)) {
      event.preventDefault();
      if (key === '0') fitStage(); else zoomAround(key === '-' ? .8 : 1.25, true);
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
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
  const decision = groupActions || roundComplete ? null : reviewing ? ['通過', '退修'] : inbox?.kind !== 'review' && asset?.suggestion ? ['接受分類建議', '忽略分類建議'] : null;
  useCommandSection({
    title: '審閱臺',
    shortcuts: [
      ...showContact ? [] : [{ keys: ['←', '→'], label: walking ? '組內上一張或下一張' : '上一張或下一張' }],
      ...inbox && !roundComplete ? [{ keys: ['↑', '↓'], label: '上一筆或下一筆待辦' }] : [],
      ...decision ? [{ keys: ['Enter'], label: decision[0] }, { keys: ['X'], label: decision[1] }] : [],
      ...writable ? [{ keys: [shortcutLabel('Z')], label: '復原上一步' }] : [],
      ...zoomable ? [{ keys: ['+', '−'], label: '放大或縮小' }, { keys: ['0'], label: '適合畫面' }] : [],
      { keys: ['Space', 'Esc'], label: showContact ? '返回單張' : zoomed ? '適合畫面' : round ? '返回收件匣' : quickLook ? '返回畫廊' : '返回檔案頁' },
    ],
  }, sectionLevel.overlay, root);
  const heading = set?.title ?? membership?.title ?? (inbox?.kind === 'review' ? '決定是否通過' : inbox?.kind === 'suggestion' ? '核對分類建議' : '素材檔案');
  const receipt = error || notice?.message;
  const menuItems: ContextMenuItem[] = !asset || !menu ? [] : [
    ...zoomable ? [
      { id: 'zoom-in', label: '放大', icon: <ZoomIn size={16} aria-hidden="true" />, shortcut: '+', onSelect: () => zoomAround(1.25, true, menu.x, menu.y) },
      { id: 'zoom-out', label: '縮小', icon: <ZoomOut size={16} aria-hidden="true" />, shortcut: '-', disabled: !zoomed, onSelect: () => zoomAround(.8, true, menu.x, menu.y) },
      { id: 'zoom-fit', label: '適合畫面', icon: <Scan size={16} aria-hidden="true" />, shortcut: '0', disabled: !zoomed, onSelect: fitStage },
    ] : [],
    ...asset.kind === 'image' && original && canCopyImage() ? [{ id: 'copy-image', label: '複製圖片', icon: <ImageIcon size={16} aria-hidden="true" />, onSelect: () => {
      void copyImage(original).then(ok => onManageAction({ message: ok ? '已複製圖片' : '無法複製圖片', undoable: false, tone: ok ? 'default' : 'error' }));
    } }] : [],
    { id: 'copy-path', label: '複製相對路徑', icon: <Copy size={16} aria-hidden="true" />, onSelect: () => {
      void copyRelativePaths([asset.path]).then(ok => onManageAction({ message: ok ? '已複製相對路徑' : '無法複製路徑', undoable: false, tone: ok ? 'default' : 'error' }));
    } },
    { id: 'download', label: '下載原檔', icon: <Download size={16} aria-hidden="true" />, onSelect: () => downloadFile(fileUrl(asset.path, asset.mtime), asset.name) },
  ].map((item, index, items) => ({ ...item, separated: index > 0 && !item.id.startsWith('zoom') && items[index - 1].id.startsWith('zoom') }));
  return <Dialog title="審閱臺" open onClose={requestClose}>
    <div className="review-workbench" data-review="workbench" ref={root} tabIndex={-1} onContextMenu={openMenu}>
      <div className="bench-main">
        <header className="bench-tools"><div className="bench-file"><strong title={asset?.path}>{asset?.name ?? '素材預覽'}</strong>
          <small>{asset && <>{kinds[asset.kind]} · {asset.ext.toUpperCase()} · {bytes(asset.size)}{asset.width && asset.height ? ` · ${asset.width} × ${asset.height}` : ''}</>}</small></div>
          <div className="bench-views"><SlidingSelection className="atlas-switch bench-grounds" role="group" aria-label="預覽底色">
            {(Object.keys(grounds) as Ground[]).map(key => <button key={key} type="button" aria-pressed={ground === key} onClick={() => setGround(key)}>
              <i data-swatch={key} />{grounds[key]}</button>)}</SlidingSelection>
            {askable && asset && <Button className="bench-ask" disabled={locked} title="帶著這個檔案去問助理"
              onClick={() => onClose(() => openAssistant([asset.path]))}><Sparkles size={16} />問助理</Button>}
          </div></header>
        <div className="bench-canvas" data-ground={ground}>
          <div className="bench-image-area" ref={imageArea} inert={showContact} onErrorCapture={() => setFailed(src ?? null)}
            data-zoomable={zoomable || undefined} data-zoomed={zoomed || undefined} data-panning={zoomed && panning || undefined} data-zoom-ease={staged?.eased || undefined}
            style={zoomed ? { '--zoom': view.zoom, '--zoom-x': view.zoom * view.x, '--zoom-y': view.zoom * view.y } as CSSProperties : undefined}
            onPointerDown={pressStart} onPointerMove={pressMove} onPointerUp={pressEnd} onPointerCancel={pressCancel} onLostPointerCapture={pressCancel}
            onDragStart={event => { if (zoomed) event.preventDefault(); }}>
            {!asset ? !path && (group.resource.state === 'error' || set && !set.items.length) ? <Empty title="組內沒有可預覽的素材" /> : fallback
              : failed === src || (asset.kind === 'image' && original === null) ? <Empty title="無法載入原檔預覽">可下載原檔檢視。<br /><DownloadOriginal asset={asset} /></Empty>
              : asset.kind === 'model' && asset.ext !== 'glb' ? <Empty title="此模型格式不支援預覽">可下載原檔，在製作工具中檢視。<br /><DownloadOriginal asset={asset} /></Empty>
                : asset.kind === 'image' && original ? <OriginalImage image={original} name={asset.name} />
                  : <MediaPreview path={asset.path} kind={asset.kind} mtime={asset.mtime} w={1024}
                    modelPoster={asset.kind === 'model' && original ? <OriginalImage image={original} name={asset.name} /> : undefined} />}
          </div>
          {!showContact && <nav className="bench-arrows" aria-label={walking ? '依組內成員順序切換' : inbox ? '依待辦順序切換' : '依畫廊順序切換'}>
            <button type="button" aria-label="上一張" title="上一張（←）" aria-keyshortcuts="ArrowLeft" disabled={locked || !navigation.previous} onClick={() => step(-1)}><ChevronLeft /></button>
            <button type="button" aria-label="下一張" title="下一張（→）" aria-keyshortcuts="ArrowRight" disabled={locked || !navigation.next} onClick={() => step(1)}><ChevronRight /></button>
          </nav>}
          {showContact && <SlidingSelection look="ring" className="bench-contact" ref={contactExit} aria-label="全部組內素材" options="section > div > button">{roles.map(({ role, members: items }) => <section key={role}>
            <h3>{labels.get(role) ?? role} <small>{number.format(items.length)}</small></h3>
            <div>{items.map(item => <button type="button" key={item.path} ref={item.path === asset?.path ? contactMember : undefined}
              aria-current={item.path === asset?.path ? 'true' : undefined} title={item.name} disabled={locked} onClick={() => choose(item.path, set?.id)}>
              <SetThumb item={item} kind={item.kind} /><span>{item.name}</span></button>)}</div>
          </section>)}</SlidingSelection>}
        </div>
        <footer className="bench-film"><div className="bench-film-label"><Film size={16} /><strong>{walking ? '組內素材' : inbox ? '相鄰待辦' : '相鄰素材'}</strong>
          <small>{walking && ix >= 0 ? `${ix + 1} / ${set ? members.length : walking.size} · ← → 切換` : '← → 切換'}</small>
          {membership && <button type="button" ref={gridButton} className="button quiet bench-index-button" aria-expanded={showContact} disabled={!set || locked}
            onClick={() => { if (showContact) closeContact(); else setContact(set?.id); }}><Grid2X2 size={14} />{showContact ? '返回單張' : `總覽 ${number.format(membership.size)} 件`}</button>}
          {set && compareFirst && compareSecond && <ComparisonTrigger key={set.id} className="bench-compare" items={comparison} initial={[compareFirst, compareSecond]} disabled={transitioning} />}</div>
          <SlidingSelection className="bench-frames" options="button" reflow=":scope > button" aria-label={walking ? '組內素材縮圖' : inbox ? '相鄰待辦縮圖' : '相鄰素材縮圖'} scrollSelection>{members.map(item => <button type="button" key={item.path}
            aria-current={item.path === asset?.path ? 'true' : undefined} disabled={locked}
            aria-label={`檢視 ${item.name}`} title={item.name} onClick={() => choose(item.path, walking && set ? set.id : undefined)}>
            <SetThumb item={item} kind={item.kind} /><span className="bench-caption">{captions.get(item.path)}</span>
            <span className="member-fullname" aria-hidden="true">{item.name}</span></button>)}</SlidingSelection></footer>
      </div>
      <aside className="bench-rail asset-review" aria-label="審閱資訊">
        <ResizeHandle edge="start" property="--bench-rail" storageKey="repograph.bench-rail-width" min={260} max={590} reserve={460} label="調整審閱資訊欄寬度" />
        <header className="bench-title"><span className="kicker">{inbox?.label ?? '審閱臺'}</span><h2 title={heading}>{heading}</h2></header>
        {inbox && <div className="bench-queue">
          <p>{inbox.position !== null && <strong>第 {number.format(inbox.position)}{round ? `／${number.format(round.total)}` : ' 筆'}</strong>}<span>剩 {number.format(inbox.remaining)} 筆待處理</span></p>
          <div><button type="button" className="button quiet" title="上一筆待辦（↑）" aria-label="上一筆待辦" aria-keyshortcuts="ArrowUp" disabled={locked || !inbox.previous} onClick={() => step(-1, true)}><ChevronLeft size={16} /></button>
            <button type="button" className="button quiet" title="下一筆待辦（↓）" aria-label="下一筆待辦" aria-keyshortcuts="ArrowDown" disabled={locked || !inbox.next} onClick={() => step(1, true)}><ChevronRight size={16} /></button></div>
        </div>}
        {groupId && !roundComplete && <SlidingSelection look="underline" className="bench-inspector-tabs" role="tablist" aria-label="審閱內容">
          <button type="button" id={`${tabId}-file`} role="tab" aria-selected={!groupActions} aria-controls={`${tabId}-details`}
            tabIndex={groupActions ? -1 : 0} onClick={() => setScope({ id: groupId, group: false })}>審閱資料</button>
          <button type="button" id={`${tabId}-set`} role="tab" aria-selected={groupActions} aria-controls={`${tabId}-members`}
            tabIndex={groupActions ? 0 : -1} onClick={() => setScope({ id: groupId, group: true })}>素材組</button>
        </SlidingSelection>}
        <div className="bench-info" ref={info}>
          <div ref={scopeContent}>
            <div id={`${tabId}-details`} role={groupId && !roundComplete ? 'tabpanel' : undefined} aria-labelledby={groupId && !roundComplete ? `${tabId}-file` : undefined} hidden={groupActions}>
              {membership && <p className="bench-member-role"><StatusDot label={proposed ? '待核准' : '已核准'} tone={proposed ? 'warm' : 'good'} /> · {labels.get(membership.role) ?? membership.role}</p>}
              {asset && !roundComplete && <>
                <div className="bench-opinion-rail" ref={opinionsRail} />
                <ObjectActions key={asset.path} target={{ kind: 'asset', item: asset }} revision={revision} writable={writable}
                  blocked={locked ? '請等目前的操作完成。' : undefined} beforeWrite={beforeWrite}
                  shortcuts={!showContact && !groupActions} onNotice={onManageAction} onBusy={setBusy}
                  onOpenSet={id => beforeWrite(() => { if (id === groupId) setScope({ id, group: true }); else onOpenSet(id); })}
                  beforeChange={async (kind, dissolves) => {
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
              {asset && <details className="review-more bench-location"><summary>檔案位置<ChevronDown size={16} aria-hidden="true" /></summary><code>{asset.path}</code></details>}
            </div>
            {groupId && !roundComplete && <div id={`${tabId}-members`} role="tabpanel" aria-labelledby={`${tabId}-set`} hidden={!groupActions}>
              {groupActions && <SetPanel id={groupId} embedded activePath={asset?.path} writable={writable} categories={categories}
                blockedReason={locked && !!path ? '請等目前的操作完成。' : undefined} beforeWrite={beforeWrite}
                memberUrl={member => memberUrl?.(member, groupId) ?? href('assets', { quick: member, set: groupId })}
                openPreview={member => choose(member, groupId)} onBusy={setBusy} onClose={onDetach ?? (() => onClose())}
                moveShortcutBlocked={showContact} onManageAction={onManageAction} findNext={() => navigation.findNextSet(groupId)}
                noNext={() => setEnd(groupId)} settle={inbox?.kind === 'set' && set ? write => inbox.settle({ id: set.id, kind: 'set', title: set.title }, write) : undefined} />}
            </div>}
          </div>
        </div>
        <footer className="bench-decision">
          <div className="bench-choices" data-complete={inbox?.remaining === 0 || undefined}>
            {!inbox && membership && !proposed && <Button className="bench-confirm" disabled={!set || locked || end === membership.id} onClick={nextSet}>
              {end === membership.id ? '已到最後一套' : '下一套'}<ArrowRight size={16} /></Button>}
            <div ref={decisionRail} hidden={groupActions} />
            {inbox?.remaining === 0 && <div className="bench-complete"><p role="status"><Check size={16} />{round ? '這一輪審完了' : '這個清單已處理完'}</p>
              {round && (round.nextLabel ? <Button className="primary" disabled={round.starting || locked} onClick={() => beforeWrite(round.startNext)}>{round.nextLabel}<ArrowRight size={16} /></Button>
                : <Button onClick={() => onClose()}>返回收件匣</Button>)}</div>}
          </div>
          <div className="bench-receipt" data-error={!!error || notice?.tone === 'error' || undefined}>
            <span role={error || notice?.tone === 'error' ? 'alert' : 'status'} title={receipt}>{receipt || (end === groupId ? '已到最後一套' : dirty ? '尚有未儲存的審閱資料' : '')}</span>
            <Button className="quiet" disabled={locked || !writable || !notice?.undoable} title={`復原（${shortcutLabel('Z')}）`} onClick={() => beforeWrite(onUndo)}><Undo2 size={14} />復原</Button>
            {notice?.queueHref && <a className="bench-queue-link" href={notice.queueHref}>{notice.queueLabel ?? '前往審閱'}<ArrowRight size={14} /></a>}
            {notice?.basket && <SelectionOutcome outcome={notice.basket} />}
          </div>
          <p className="bench-hint">{inbox && !roundComplete && <span><kbd>↑</kbd> <kbd>↓</kbd> 換一筆</span>}<span><kbd>Esc</kbd> {zoomed ? '適合畫面' : round ? '返回收件匣' : quickLook ? '返回畫廊' : '返回檔案頁'}</span><span><kbd>?</kbd> 所有快捷鍵</span></p>
        </footer>
      </aside>
      {menu && createPortal(<ContextMenu label="圖片" x={menu.x} y={menu.y} testId="stage" items={menuItems}
        onClose={restore => { setMenu(null); if (restore) root.current?.focus({ preventScroll: true }); }} />, root.current?.closest('dialog') ?? document.body)}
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
