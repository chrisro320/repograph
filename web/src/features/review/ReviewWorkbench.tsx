import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowRight, Check, ChevronLeft, ChevronRight, Film, Grid2X2, Sparkles, Undo2, ZoomIn } from 'lucide-react';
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
import { SetIdentity } from '../../shared/SetIdentity';
import { SetThumb } from '../../shared/SetThumb';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { shortcutLabel, usesFieldKey } from '../../shared/shortcuts';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { indexCategories } from '../../shared/taxonomy';
import { basketCount } from '../../shared/objectBasket';
import { SelectionOutcome } from '../../shared/SelectionOutcome';
import { ObjectActions } from '../../shared/ObjectActions';
import { cancelSharedMediaFlight, launchSharedClose, launchSharedOpen, snapshotStageImage, takeSharedMediaOrigin } from '../../shared/sharedMediaTransition';
import type { SharedMediaOrigin, SharedReviewSource } from '../../shared/sharedMediaTransition';
import { Failure } from '../../shared/ui';
import './workbench.css';

const grounds = { dark: '深色', light: '淺色', check: '棋盤格' } as const;
type Ground = keyof typeof grounds;
interface Props extends Pick<FileReviewProps, 'navigation' | 'onManageAction' | 'onUndo' | 'notice' | 'undoing' | 'writable' | 'onOpenSet' | 'onDetach' | 'quickLook'> {
  path: string;
  revision: string | null;
  asset?: AssetDetail; original?: HTMLImageElement | null; originalSize?: boolean; pending: boolean; dirty: boolean; transitioning: boolean; fallback: ReactNode;
  onClose: () => void; step: (direction: -1 | 1, queue?: boolean) => void; accept: () => void; dismiss: () => void;
  inspector: (node: HTMLDivElement | null) => void; actionRail: (node: HTMLDivElement | null) => void;
  opinionRail: (node: HTMLDivElement | null) => void;
}

export function ReviewWorkbench({ path, asset, revision, original, originalSize, fallback, transitioning, pending, dirty, navigation, onClose, step, accept, dismiss, quickLook,
  inspector, actionRail, opinionRail, onManageAction, onOpenSet, onDetach, notice, undoing, writable, onUndo }: Props) {
  const [ground, setGround] = useState<Ground>('dark');
  const inspectorRail = useRailSlot(inspector), decisionRail = useRailSlot(actionRail), opinionsRail = useRailSlot(opinionRail);
  const [zoom, setZoom] = useState(false);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [error, setError] = useState('');
  const [end, setEnd] = useState('');
  const [failed, setFailed] = useState<string | null>(null);
  const [contact, setContact] = useState<string>();
  const [scope, setScope] = useState<{ id: string; group: boolean } | null>(null);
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
  const membership = !inbox || navigation.inSet ? asset?.set : undefined;
  const group = useRead('set', membership ? [membership.id] : null);
  const set = group.resource.state === 'ready' && group.resource.data.id === membership?.id ? group.resource.data : null;
  const proposed = (set?.state ?? membership?.state) === 'proposed';
  const groupActions = !!membership && (scope?.id === membership.id ? scope.group : proposed);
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
  const upcoming = ix < 0 ? [] : [1, -1, 2, -2, 3, 4].flatMap(offset => {
    const item = members[ix + offset];
    return item?.kind === 'image' ? [fileUrl(item.path, item.mtime)] : [];
  });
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
  const locked = pending || dirty || busy || undoing || transitioning;
  const askable = !!meta?.assistants.length;
  const actual = zoom && originalSize;
  const src = asset && fileUrl(asset.path, asset.mtime);
  const decisionId = membership?.id ?? asset?.path;
  const round = inbox?.round;
  const roundComplete = !!round && inbox.remaining === 0;
  const currentImage = comparison.find(image => image.id === asset?.path);
  const compareFirst = currentImage ?? comparison[0];
  const compareSecond = comparison.find(image => image.id !== compareFirst?.id);
  useLayoutEffect(() => {
    stageSnapshot.current = { path: displayedPath ?? '', area: imageArea.current, visible: !showContact && !actual && !roundComplete };
  });
  useLayoutEffect(() => {
    const dialog = root.current?.closest('dialog');
    if (!dialog || launchedOpen.current || !asset || actual || showContact) return;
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
  }, [openPath, asset, original, actual, showContact, quickLook]);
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
    if (actual || showContact) {
      openFlightPath.current = null;
      cancelSharedMediaFlight();
    }
  }, [actual, showContact]);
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
    if (showContact) closeContact();
    if (path !== asset?.path) navigation.choose(path, id);
  }
  async function nextSet() {
    if (!set || locked || writing.current) return;
    writing.current = true; setBusy(true); setError('');
    const route = window.location.hash;
    try {
      const go = await navigation.findNextSet(set.id);
      if (window.location.hash !== route) return;
      if (go) go(); else setEnd(set.id);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { writing.current = false; setBusy(false); }
  }
  function keys(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || usesFieldKey(event) || !(event.target instanceof HTMLElement) ||
        event.target.closest('audio, video, [role="menu"], [role="tree"], [role="treeitem"], [role="separator"]')) return;
    const dialog = root.current?.closest('dialog[open]');
    if (!dialog || (event.target === document.body ? Array.from(document.querySelectorAll('dialog[open]')).at(-1) : event.target.closest('dialog')) !== dialog) return;
    const key = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key === 'z') {
      event.preventDefault(); if (!locked && writable && !event.repeat && (notice?.undoable || !round && !notice?.basket)) onUndo(); return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.repeat) {
      if (key === 'enter' || key === ' ') event.preventDefault();
      return;
    }
    if (key === ' ' && !event.target.closest('button, a, summary, [role="button"]')) {
      event.preventDefault();
      requestClose();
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
    title: '中央審閱台',
    shortcuts: [
      ...showContact ? [] : [{ keys: ['←', '→'], label: walking ? '組內上一張或下一張' : '上一張或下一張' }],
      ...inbox && !roundComplete ? [{ keys: ['↑', '↓'], label: '上一筆或下一筆待辦' }] : [],
      ...decision ? [{ keys: ['Enter'], label: decision[0] }, { keys: ['X'], label: decision[1] }] : [],
      ...writable ? [{ keys: [shortcutLabel('Z')], label: '復原上一步' }] : [],
      { keys: ['Space', 'Esc'], label: showContact ? '返回單張' : round ? '返回收件匣' : quickLook ? '返回畫廊' : '返回檔案頁' },
    ],
  }, sectionLevel.overlay, root);
  const heading = membership?.title ?? (inbox?.kind === 'review' ? '決定是否通過' : inbox?.kind === 'suggestion' ? '核對分類建議' : '素材檔案');
  const receipt = error || notice?.message;
  return <Dialog title="中央審閱台" open onClose={requestClose}>
    <div className="review-workbench" data-review="workbench" ref={root} tabIndex={-1}>
      <div className="bench-main">
        <header className="bench-tools"><div className="bench-file"><strong title={asset?.path}>{asset?.name ?? '素材預覽'}</strong>
          <small>{asset && <>{kinds[asset.kind]} · {asset.ext.toUpperCase()} · {bytes(asset.size)}{asset.width && asset.height ? ` · ${asset.width} × ${asset.height}` : ''}</>}</small></div>
          <div className="bench-views"><SlidingSelection className="atlas-switch bench-grounds" role="group" aria-label="預覽底色">
            {(Object.keys(grounds) as Ground[]).map(key => <button key={key} type="button" aria-pressed={ground === key} onClick={() => setGround(key)}>
              <i data-swatch={key} />{grounds[key]}</button>)}</SlidingSelection>
            <Button className="bench-zoom" disabled={!originalSize || showContact} aria-pressed={!!actual} title="切換適合視窗或 100% 原圖" onClick={() => setZoom(!zoom)}><ZoomIn size={16} />100%</Button>
            {askable && asset && <Button className="bench-ask" disabled={locked} title="關閉審閱台，帶著這個檔案去問助理"
              onClick={() => { onClose(); openAssistant([asset.path]); }}><Sparkles size={16} />問助理</Button>}
          </div></header>
        <div className="bench-canvas" data-ground={ground}>
          <div className="bench-image-area" ref={imageArea} data-actual={actual || undefined} inert={showContact} onErrorCapture={() => setFailed(src ?? null)}>
            {!asset ? fallback : failed === src || (asset.kind === 'image' && original === null) ? <Empty title="無法載入原檔預覽">可下載原檔檢視。</Empty>
              : asset.kind === 'model' && asset.ext !== 'glb' ? <Empty title="此模型格式不支援預覽">可下載原檔，在製作工具中檢視。</Empty>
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
        <header className="bench-title"><span className="kicker">{inbox?.label ?? '中央審閱台'}</span><h2 title={heading}>{heading}</h2></header>
        {inbox && <div className="bench-queue">
          <p>{inbox.position !== null && <strong>第 {number.format(inbox.position)}{round ? `／${number.format(round.total)}` : ' 筆'}</strong>}<span>剩 {number.format(inbox.remaining)} 筆待處理</span></p>
          <div><button type="button" className="button quiet" title="上一筆待辦（↑）" aria-label="上一筆待辦" aria-keyshortcuts="ArrowUp" disabled={locked || !inbox.previous} onClick={() => step(-1, true)}><ChevronLeft size={16} /></button>
            <button type="button" className="button quiet" title="下一筆待辦（↓）" aria-label="下一筆待辦" aria-keyshortcuts="ArrowDown" disabled={locked || !inbox.next} onClick={() => step(1, true)}><ChevronRight size={16} /></button></div>
        </div>}
        <div className="bench-info" ref={info}>
          {membership && <p className="bench-member-role"><StatusDot label={proposed ? '待核准' : '已核准'} tone={proposed ? 'warm' : 'good'} /> · {labels.get(membership.role) ?? membership.role}</p>}
          {set && <section className="bench-set-summary" aria-label="素材組類別"><SetIdentity set={set} categories={categories} />
            {set.missing.length > 0 && <small>{number.format(set.items.length)} 件可瀏覽 · {number.format(set.missing.length)} 件缺檔</small>}
            {proposed && set.reason && <p>{set.reason}</p>}
          </section>}
          {group.resource.state === 'error' && <Failure error={group.resource.error} retry={group.retry} />}
          {asset && !roundComplete && membership && <SlidingSelection className="atlas-switch bench-object-scope" role="group" aria-label="操作對象">
            <button type="button" aria-pressed={!groupActions} disabled={locked} onClick={() => setScope({ id: membership.id, group: false })}>這張素材</button>
            <button type="button" aria-pressed={groupActions} disabled={locked} onClick={() => setScope({ id: membership.id, group: true })}>整個素材組</button></SlidingSelection>}
          <div ref={scopeContent}>
            {asset && !roundComplete && <>
              <div className="bench-opinion-rail" ref={opinionsRail} hidden={groupActions} />
              <strong className="bench-object-title">{groupActions ? `${membership!.title}${set && basketCount(set.items) > 0 ? ` · 清理籃 ${number.format(basketCount(set.items))} 件` : ''}` : asset.name}</strong>
              <ObjectActions key={groupActions ? membership!.id : asset.path} target={groupActions ? { kind: 'set', set: set ?? membership! } : { kind: 'asset', item: asset }}
                revision={revision} writable={writable} blocked={dirty ? '請先儲存審閱資料。' : locked ? '請等目前的操作完成。' : undefined}
                shortcuts={!showContact} onNotice={onManageAction} onOpenSet={onOpenSet} onBusy={setBusy}
                beforeChange={async (kind, dissolves) => {
                  if (groupActions && set && (dissolves || proposed && (kind === 'approve' || kind === 'move'))) {
                    const next = await navigation.findNextSet(set.id);
                    return next ?? (dissolves ? onDetach ?? onClose : () => setEnd(set.id));
                  }
                  if (kind === 'remove') return afterMemberRemoval(navigation, dissolves, onDetach, onClose);
                  if (kind === 'move' && inbox?.kind === 'suggestion') return inbox.afterDecision();
                }}
                detach={(kind, dissolves, write) => {
                  if (inbox?.kind === 'set' && groupActions && set && (dissolves || proposed && (kind === 'approve' || kind === 'move'))) {
                    inbox.settle({ id: set.id, kind: 'set', title: set.title }, write);
                    return true;
                  }
                  if (inbox?.kind !== 'suggestion' || kind !== 'move' || groupActions) return false;
                  inbox.settle({ id: asset.path, kind: 'suggestion', title: asset.name }, write);
                  return true;
                }} />
            </>}
            <div ref={inspectorRail} hidden={groupActions} />
            {asset && !groupActions && <details className="bench-location"><summary>檔案位置</summary><code>{asset.path}</code></details>}
          </div>
        </div>
        <footer className="bench-decision">
          <div className="bench-choices" data-complete={inbox?.remaining === 0 || undefined}>
            {!inbox && membership && !proposed && <Button className="bench-confirm" disabled={!set || locked || end === membership.id} onClick={() => void nextSet()}>
              {end === membership.id ? '已到最後一套' : '下一套'}<ArrowRight size={16} /></Button>}
            <div ref={decisionRail} />
            {inbox?.remaining === 0 && <div className="bench-complete"><p role="status"><Check size={16} />{round ? '這一輪審完了' : '這個清單已處理完'}</p>
              {round && (round.nextLabel ? <Button className="primary" disabled={round.starting || locked} onClick={round.startNext}>{round.nextLabel}<ArrowRight size={16} /></Button>
                : <Button onClick={onClose}>返回收件匣</Button>)}</div>}
          </div>
          <div className="bench-receipt" data-error={!!error || notice?.tone === 'error' || undefined}>
            <span role={error || notice?.tone === 'error' ? 'alert' : 'status'} title={receipt}>{receipt || (dirty ? '請先返回檔案頁儲存草稿' : !writable ? '唯讀：可以瀏覽，不能修改' : '尚未進行任何變更')}</span>
            <Button className="quiet" disabled={locked || !writable || !notice?.undoable} title={`復原（${shortcutLabel('Z')}）`} onClick={onUndo}><Undo2 size={14} />復原</Button>
            {notice?.queueHref && <a className="bench-queue-link" href={notice.queueHref}>{notice.queueLabel ?? '前往審閱'}<ArrowRight size={14} /></a>}
            {notice?.basket && <SelectionOutcome outcome={notice.basket} />}
          </div>
          <p className="bench-hint">{inbox && !roundComplete && <span><kbd>↑</kbd> <kbd>↓</kbd> 換一筆</span>}<span><kbd>Esc</kbd> {round ? '返回收件匣' : quickLook ? '返回畫廊' : '返回檔案頁'}</span><span><kbd>?</kbd> 所有快捷鍵</span></p>
        </footer>
      </aside>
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
  return <div className="bench-original" ref={attach} />;
}
