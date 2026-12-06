import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { ArrowRight, Check, ChevronLeft, ChevronRight, Download, Film, Grid2X2, Undo2, ZoomIn } from 'lucide-react';
import type { AssetDetail } from '@contract';
import { api, fileUrl } from '../../api';
import { errorMessage, useMeta, useRead } from '../../api/hooks';
import { Button, Dialog, Empty, ResizeHandle, StatusDot } from '../../design/ui';
import { memberCaptions, membersByRole, roleLabels } from '../../shared/assetSets';
import { bytes, kinds, number } from '../../shared/format';
import { assetComparisonImage, ComparisonTrigger } from '../../shared/ImageComparison';
import { MediaPreview } from '../../shared/previews';
import type { FileReviewProps } from '../../shared/reviewNavigation';
import { SetIdentity } from '../../shared/SetIdentity';
import { SetThumb } from '../../shared/SetThumb';
import { isTypingTarget, shortcutLabel } from '../../shared/shortcuts';
import { TreePicker } from '../../shared/TreePicker';
import { categoryPath, indexCategories, UNCATEGORIZED } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';
import './workbench.css';

const grounds = { dark: '深色', light: '淺色', check: '棋盤格' } as const;
type Ground = keyof typeof grounds;
type SetDecision = { kind: 'approve'; category?: string | null } | { kind: 'dissolve' } | { kind: 'create'; label: string; parent: string | null };
interface Props extends Pick<FileReviewProps, 'navigation' | 'onManageAction' | 'onUndo' | 'notice' | 'undoing' | 'writable'> {
  asset?: AssetDetail; original?: HTMLImageElement | null; originalSize?: boolean; pending: boolean; dirty: boolean; transitioning: boolean; fallback: ReactNode;
  onClose: () => void; step: (direction: -1 | 1, queue?: boolean) => void; accept: () => void; dismiss: () => void; move: () => void;
  inspector: (node: HTMLDivElement | null) => void; actionRail: (node: HTMLDivElement | null) => void;
}

export function ReviewWorkbench({ asset, original, originalSize, fallback, transitioning, pending, dirty, navigation, onClose, step, accept, dismiss, move,
  inspector, actionRail, onManageAction, notice, undoing, writable, onUndo }: Props) {
  const [ground, setGround] = useState<Ground>('dark');
  const [zoom, setZoom] = useState(false);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [error, setError] = useState('');
  const [end, setEnd] = useState('');
  const [failed, setFailed] = useState<string | null>(null);
  const [contact, setContact] = useState<string>();
  const [moveSignal, setMoveSignal] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const info = useRef<HTMLDivElement>(null);
  const film = useRef<HTMLDivElement>(null);
  const activeThumb = useRef<HTMLButtonElement>(null);
  const gridButton = useRef<HTMLButtonElement>(null);
  const contactMember = useRef<HTMLButtonElement>(null);
  const inbox = navigation.inbox;
  const membership = !inbox || navigation.inSet ? asset?.set : undefined;
  const group = useRead('set', membership ? [membership.id] : null);
  const set = group.resource.state === 'ready' && group.resource.data.id === membership?.id ? group.resource.data : null;
  const proposed = (set?.state ?? membership?.state) === 'proposed';
  const setDecision = !!membership && proposed;
  const { meta } = useMeta();
  const taxonomy = useRead('taxonomy', []);
  const tree = taxonomy.resource.state === 'ready' ? taxonomy.resource.data : null;
  const categories = useMemo(() => indexCategories(tree?.assets ?? []), [tree]);
  const members = set?.items ?? (membership || !navigation.neighbours.length ? asset ? [asset] : [] : navigation.neighbours);
  const comparison = useMemo(() => set?.items.filter(item => item.kind === 'image').map(assetComparisonImage) ?? [], [set]);
  const captions = useMemo(() => memberCaptions(members), [members]);
  const roles = useMemo(() => set ? membersByRole(set.items) : [], [set]);
  const ix = members.findIndex(item => item.path === asset?.path);
  const showContact = !!set && contact === set.id;
  const locked = pending || dirty || busy || undoing || transitioning;
  const canDecideSet = !!set && writable && !locked;
  const actual = zoom && originalSize;
  const src = asset && fileUrl(asset.path, asset.mtime);
  const decisionId = membership?.id ?? asset?.path;
  const round = inbox?.round;
  const roundComplete = !!round && inbox.remaining === 0;
  const currentImage = comparison.find(image => image.id === asset?.path);
  const compareFirst = currentImage ?? comparison[0];
  const compareSecond = comparison.find(image => image.id !== compareFirst?.id);

  useEffect(() => { root.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    if (!locked && document.activeElement === document.body) root.current?.focus({ preventScroll: true });
  }, [locked]);
  useLayoutEffect(() => {
    const stage = root.current;
    if (stage && !stage.closest('dialog')?.contains(document.activeElement)) stage.focus({ preventScroll: true });
    const thumb = activeThumb.current;
    const strip = film.current;
    if (!thumb || !strip) return;
    const start = thumb.offsetLeft;
    const finish = start + thumb.offsetWidth;
    if (start < strip.scrollLeft) strip.scrollLeft = start;
    else if (finish > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = finish - strip.clientWidth;
  }, [asset?.path, set?.id]);
  useLayoutEffect(() => { if (info.current) info.current.scrollTop = 0; }, [decisionId]);
  useLayoutEffect(() => { if (showContact) contactMember.current?.focus(); }, [showContact]);

  function closeContact() {
    setContact(undefined);
    gridButton.current?.focus({ preventScroll: true });
  }
  function choose(path: string) {
    if (showContact) closeContact();
    if (path !== asset?.path) navigation.choose(path, set?.id);
  }
  async function handleSet(decision?: SetDecision) {
    if (!set || locked || writing.current || (decision && !writable)) return;
    writing.current = true; setBusy(true); setError('');
    const route = window.location.hash;
    try {
      const go = await navigation.findNextSet(set.id);
      if (window.location.hash !== route) return;
      if (decision?.kind === 'approve') {
        await api.confirmSet(set.id, decision.category === undefined ? {} : { category: decision.category }, set.revision);
        const label = decision.category && categoryPath(categories, decision.category);
        onManageAction({ message: label ? `已將整套「${set.title}」歸入「${label}」` : `已核准整套「${set.title}」`, undoable: true });
      } else if (decision?.kind === 'dissolve') {
        await api.deleteSet(set.id, set.revision);
        onManageAction({ message: `已解散「${set.title}」`, undoable: true });
      } else if (decision?.kind === 'create') {
        const { item } = await api.createAssetCategory({ parent: decision.parent, label: decision.label, sets: [set.id] }, set.revision);
        onManageAction({
          message: `已建立「${decision.label}」並移入整套「${set.title}」`, undoable: true,
          rehomeTarget: { id: item.id, label: decision.label, sources: [set.category ?? UNCATEGORIZED] },
        });
      }
      if (window.location.hash === route) { if (go) go(); else setEnd(set.id); }
    } catch (reason) { setError(errorMessage(reason)); }
    finally { writing.current = false; setBusy(false); }
  }
  function keys(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || isTypingTarget(event.target) || !(event.target instanceof HTMLElement) ||
        event.target.closest('audio, video, [role="tree"], [role="treeitem"], [role="separator"]')) return;
    const key = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key === 'z') {
      event.preventDefault(); if (!locked && writable && !event.repeat && (!round || notice?.undoable)) onUndo(); return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || roundComplete) return;
    if (event.repeat) {
      if (key === 'enter' || key === ' ') event.preventDefault();
      return;
    }
    const acrossQueue = key === 'arrowup' || key === 'arrowdown';
    const direction = key === 'arrowleft' || key === 'arrowup' ? -1 : key === 'arrowright' || key === 'arrowdown' ? 1 : 0;
    if (direction && (!acrossQueue || inbox) && !showContact) {
      event.preventDefault();
      const movement = acrossQueue ? inbox : navigation;
      if (!locked && (direction === -1 ? movement?.previous : movement?.next)) step(direction, acrossQueue);
    } else if (!locked && key === 'm') {
      event.preventDefault();
      if (setDecision) { if (!round && canDecideSet && tree) setMoveSignal(value => value + 1); }
      else if (inbox?.kind !== 'review' || !round) move();
    } else if (!locked && key === 'x') {
      event.preventDefault();
      if (setDecision) { if (canDecideSet) void handleSet({ kind: 'dissolve' }); }
      else dismiss();
    } else if (!locked && key === 'enter' && !event.target.closest('button, a, summary, [role="button"]')) {
      if (showContact) return;
      event.preventDefault();
      if (setDecision) { if (canDecideSet) void handleSet({ kind: 'approve' }); }
      else accept();
    }
  }
  const heading = membership?.title ?? (inbox?.kind === 'review' ? '決定是否通過' : inbox?.kind === 'suggestion' ? '核對分類建議' : '素材檔案');
  const receipt = error || notice?.message;
  return <Dialog title="中央審閱台" open onKeyDown={keys} onClose={() => { if (showContact) closeContact(); else if (!pending && !writing.current) onClose(); }}>
    <div className="review-workbench" data-review="workbench" ref={root} tabIndex={-1}>
      <div className="bench-main">
        <header className="bench-tools"><div className="bench-file"><strong title={asset?.path}>{asset?.name ?? '素材預覽'}</strong>
          <small>{asset && <>{kinds[asset.kind]} · {asset.ext.toUpperCase()} · {bytes(asset.size)}{asset.width && asset.height ? ` · ${asset.width} × ${asset.height}` : ''}</>}</small></div>
          <div className="bench-views"><div className="atlas-switch bench-grounds" role="group" aria-label="預覽底色">
            {(Object.keys(grounds) as Ground[]).map(key => <button key={key} type="button" aria-pressed={ground === key} onClick={() => setGround(key)}>
              <i data-swatch={key} />{grounds[key]}</button>)}</div>
            <Button className="bench-zoom" disabled={!originalSize || showContact} aria-pressed={!!actual} title="切換適合視窗或 100% 原圖" onClick={() => setZoom(!zoom)}><ZoomIn size={15} />100%</Button>
          </div></header>
        <div className="bench-canvas" data-ground={ground}>
          <div className="bench-image-area" data-actual={actual || undefined} inert={showContact} onErrorCapture={() => setFailed(src ?? null)}>
            {!asset ? fallback : failed === src || (asset.kind === 'image' && original === null) ? <Empty title="無法載入原檔預覽">可下載原檔檢視。</Empty>
              : asset.kind === 'model' && asset.ext !== 'glb' ? <Empty title="此模型格式不支援預覽">可下載原檔，在製作工具中檢視。</Empty>
                : asset.kind === 'image' && original ? <OriginalImage image={original} name={asset.name} />
                  : <MediaPreview path={asset.path} kind={asset.kind} mtime={asset.mtime} w={1024}
                    modelPoster={asset.kind === 'model' && original ? <OriginalImage image={original} name={asset.name} /> : undefined} />}
          </div>
          {!showContact && <nav className="bench-arrows" aria-label={membership ? '依組內成員順序切換' : inbox ? '依待辦順序切換' : '依畫廊順序切換'}>
            <button type="button" aria-label="上一張" title="上一張（←）" aria-keyshortcuts="ArrowLeft" disabled={locked || !navigation.previous} onClick={() => step(-1)}><ChevronLeft /></button>
            <button type="button" aria-label="下一張" title="下一張（→）" aria-keyshortcuts="ArrowRight" disabled={locked || !navigation.next} onClick={() => step(1)}><ChevronRight /></button>
          </nav>}
          {showContact && <div className="bench-contact" aria-label="全部組內素材">{roles.map(({ role, members: items }) => <section key={role}>
            <h3>{roleLabels[role]} <small>{number.format(items.length)}</small></h3>
            <div>{items.map(item => <button type="button" key={item.path} ref={item.path === asset?.path ? contactMember : undefined}
              aria-current={item.path === asset?.path ? 'true' : undefined} title={item.name} disabled={locked} onClick={() => choose(item.path)}>
              <SetThumb item={item} kind={item.kind} /><span>{item.name}</span></button>)}</div>
          </section>)}</div>}
        </div>
        <footer className="bench-film"><div className="bench-film-label"><Film size={15} /><strong>{membership ? '組內素材' : inbox ? '相鄰待辦' : '相鄰素材'}</strong>
          <small>{membership && ix >= 0 ? `${ix + 1} / ${set ? members.length : membership.size} · ← → 切換` : '← → 切換'}</small>
          {membership && <button type="button" ref={gridButton} className="button quiet bench-index-button" aria-expanded={showContact} disabled={!set || locked}
            onClick={() => { if (showContact) closeContact(); else setContact(set?.id); }}><Grid2X2 size={14} />{showContact ? '返回單張' : `總覽 ${number.format(membership.size)} 件`}</button>}
          {set && compareFirst && compareSecond && <ComparisonTrigger key={set.id} className="bench-compare" items={comparison} initial={[compareFirst, compareSecond]} disabled={transitioning} />}</div>
          <div ref={film} className="bench-frames" aria-label={membership ? '組內素材縮圖' : '相鄰素材縮圖'}>{members.map(item => <button type="button" key={item.path}
            ref={item.path === asset?.path ? activeThumb : undefined} aria-current={item.path === asset?.path ? 'true' : undefined} disabled={locked}
            aria-label={`檢視 ${item.name}`} title={item.name} onClick={() => choose(item.path)}>
            <SetThumb item={item} kind={item.kind} /><span className="bench-caption">{captions.get(item.path)}</span>
            <span className="member-fullname" aria-hidden="true">{item.name}</span></button>)}</div></footer>
      </div>
      <aside className="bench-rail asset-review" aria-label="審閱資訊">
        <ResizeHandle edge="start" property="--bench-rail" storageKey="repograph.bench-rail-width" min={260} max={590} reserve={460} label="調整審閱資訊欄寬度" />
        <header className="bench-title"><span className="kicker">{inbox?.label ?? '中央審閱台'}</span><h2 title={heading}>{heading}</h2></header>
        {inbox && <div className="bench-queue">
          <p>{inbox.position !== null && <strong>第 {number.format(inbox.position)}{round ? `／${number.format(round.total)}` : ' 筆'}</strong>}<span>剩 {number.format(inbox.remaining)} 筆待處理</span></p>
          <div><button type="button" className="button quiet" title="上一筆待辦（↑）" aria-label="上一筆待辦" aria-keyshortcuts="ArrowUp" disabled={locked || !inbox.previous} onClick={() => step(-1, true)}><ChevronLeft size={15} /></button>
            <button type="button" className="button quiet" title="下一筆待辦（↓）" aria-label="下一筆待辦" aria-keyshortcuts="ArrowDown" disabled={locked || !inbox.next} onClick={() => step(1, true)}><ChevronRight size={15} /></button></div>
        </div>}
        <div className="bench-info" ref={info}>
          {membership && <p className="bench-member-role"><StatusDot label={proposed ? '待核准' : '已核准'} tone={proposed ? 'warm' : 'good'} /> · {roleLabels[membership.role]}</p>}
          {set && <section className="bench-set-summary" aria-label="素材組類別"><SetIdentity set={set} categories={categories} />
            {set.missing.length > 0 && <small>{number.format(set.items.length)} 件可瀏覽 · {number.format(set.missing.length)} 件缺檔</small>}
            {proposed && set.reason && <p>{set.reason}</p>}
          </section>}
          {group.resource.state === 'error' && <Failure error={group.resource.error} retry={group.retry} />}
          <div ref={inspector} />
          {asset && <details className="bench-location"><summary>檔案位置與下載</summary><code>{asset.path}</code>
            <a href={src} download={asset.name}><Download size={14} />下載原檔</a></details>}
        </div>
        <footer className="bench-decision">
          <div className="bench-choices" data-complete={inbox?.remaining === 0 || undefined}>
            {setDecision && <div className="suggestion-actions">
              <Button className="primary bench-confirm" disabled={!canDecideSet} aria-keyshortcuts="Enter" onClick={event => { if (event.detail < 2) void handleSet({ kind: 'approve' }); }}><Check size={16} />整套核准 <kbd>Enter</kbd></Button>
              {!round && <TreePicker label="改組類別" placeholder="移到類別…" shortcut="M" nodes={tree?.assets ?? []} maxLeaf={tree?.max_leaf ?? null} value={null}
                disabled={!canDecideSet || !tree} openSignal={moveSignal} clearable={!!set?.category} clearLabel="不設定組類別"
                onChange={category => void handleSet({ kind: 'approve', category })}
                onCreate={meta?.taxonomy_editable ? (label, parent) => void handleSet({ kind: 'create', label, parent }) : undefined} />}
              <Button className="quiet" disabled={!canDecideSet} aria-keyshortcuts="X" onClick={() => void handleSet({ kind: 'dissolve' })}>解散提案 <kbd>X</kbd></Button>
            </div>}
            {!inbox && membership && !setDecision && <Button className="bench-confirm" disabled={!set || locked || end === membership.id} onClick={() => void handleSet()}>
              {end === membership.id ? '已到最後一套' : '下一套'}<ArrowRight size={16} /></Button>}
            <div ref={actionRail} />
            {inbox?.remaining === 0 && <div className="bench-complete"><p role="status"><Check size={16} />{round ? '這一輪審完了' : '這個清單已處理完'}</p>
              {round && (round.nextLabel ? <Button className="primary" disabled={round.starting || locked} onClick={round.startNext}>{round.nextLabel}<ArrowRight size={15} /></Button>
                : <Button onClick={onClose}>返回收件匣</Button>)}</div>}
          </div>
          <div className="bench-receipt" data-error={!!error || notice?.tone === 'error' || undefined}>
            <span role={error || notice?.tone === 'error' ? 'alert' : 'status'} title={receipt}>{receipt || (dirty ? '請先返回檔案頁儲存草稿' : !writable ? '唯讀：可以瀏覽，不能修改' : '尚未進行任何變更')}</span>
            <Button className="quiet" disabled={locked || !writable || !notice?.undoable} title={`復原（${shortcutLabel('Z')}）`} onClick={onUndo}><Undo2 size={14} />復原</Button>
          </div>
          <p className="bench-hint">{inbox && !roundComplete && <span><kbd>↑</kbd> <kbd>↓</kbd> 換一筆</span>}<span><kbd>Esc</kbd> {round ? '返回收件匣' : '返回檔案頁'}</span></p>
        </footer>
      </aside>
    </div>
  </Dialog>;
}

function OriginalImage({ image, name }: { image: HTMLImageElement; name: string }) {
  const attach = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    image.alt = name;
    node.append(image);
    return () => image.remove();
  }, [image, name]);
  return <div className="bench-original" ref={attach} />;
}
