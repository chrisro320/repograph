import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { ArrowRight, Check, ChevronLeft, ChevronRight, Download, Film, Undo2, ZoomIn } from 'lucide-react';
import type { AssetDetail } from '@contract';
import { api, fileUrl } from '../../api';
import { errorMessage, useRead } from '../../api/hooks';
import { Button, Dialog, Empty, ResizeHandle, StatusDot } from '../../design/ui';
import { memberCaptions, roleLabels } from '../../shared/assetSets';
import { bytes, kinds, number } from '../../shared/format';
import { MediaPreview } from '../../shared/previews';
import type { FileReviewProps } from '../../shared/reviewNavigation';
import { SetIdentity } from '../../shared/SetIdentity';
import { SetThumb } from '../../shared/SetThumb';
import { isTypingTarget } from '../../shared/shortcuts';
import { indexCategories } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';
import './workbench.css';

const grounds = { dark: '深色', light: '淺色', check: '棋盤格' } as const;
type Ground = keyof typeof grounds;
interface Props extends Pick<FileReviewProps, 'navigation' | 'onManageAction' | 'onUndo' | 'notice' | 'undoing' | 'writable'> {
  asset?: AssetDetail; original?: HTMLImageElement | null; pending: boolean; dirty: boolean; transitioning: boolean; fallback: ReactNode;
  onClose: () => void; step: (direction: -1 | 1) => void; accept: () => void; inspector: (node: HTMLDivElement | null) => void;
}

/** The dialog, zoom and navigation controls stay mounted while a new file is being decoded. */
export function ReviewWorkbench({ asset, original, fallback, transitioning, pending, dirty, navigation, onClose, step, accept, inspector,
  onManageAction, notice, undoing, writable, onUndo }: Props) {
  const [ground, setGround] = useState<Ground>('dark');
  const [zoom, setZoom] = useState(false);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [error, setError] = useState('');
  const [end, setEnd] = useState('');
  const [failed, setFailed] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const activeThumb = useRef<HTMLButtonElement>(null);
  const membership = asset?.set;
  const group = useRead('set', membership ? [membership.id] : null);
  const set = group.resource.state === 'ready' && group.resource.data.id === membership?.id ? group.resource.data : null;
  const taxonomy = useRead('taxonomy', []);
  const categories = useMemo(() => indexCategories(taxonomy.resource.state === 'ready' ? taxonomy.resource.data.assets : []), [taxonomy.resource]);
  const members = set?.items ?? (membership || !navigation.neighbours.length ? asset ? [asset] : [] : navigation.neighbours);
  const captions = useMemo(() => memberCaptions(members), [members]);
  const ix = members.findIndex(item => item.path === asset?.path);
  const locked = pending || dirty || busy || undoing;
  const originalSize = zoom && asset?.kind === 'image';
  const src = asset && fileUrl(asset.path, asset.mtime);
  useEffect(() => { root.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    const stage = root.current;
    if (stage && !stage.closest('dialog')?.contains(document.activeElement)) stage.focus({ preventScroll: true });
    activeThumb.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [asset?.path, set?.id]);

  async function nextSet() {
    if (!set || locked || transitioning || writing.current || (set.state === 'proposed' && !writable)) return;
    writing.current = true; setBusy(true); setError('');
    const route = window.location.hash;
    try {
      // The confirmation may remove the current cover from the result. Resolve its successor before writing.
      const go = await navigation.findNextSet(set.id);
      if (window.location.hash !== route) return;
      if (set.state === 'proposed') {
        await api.confirmSet(set.id, {}, set.revision);
        onManageAction({ message: `已核准整套「${set.title}」`, undoable: true });
      }
      if (window.location.hash === route) { if (go) go(); else setEnd(set.id); }
    } catch (reason) { setError(errorMessage(reason)); }
    finally { writing.current = false; setBusy(false); }
  }
  function keys(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || isTypingTarget(event.target) || !(event.target instanceof HTMLElement) ||
        event.target.closest('audio, video, [role="tree"], [role="treeitem"], [role="separator"]')) return;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'z') {
      event.preventDefault(); if (!locked && writable && !event.repeat) onUndo(); return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const direction = event.key === 'ArrowLeft' ? -1 : 1;
      if (!event.repeat && !locked && (direction === -1 ? navigation.previous : navigation.next)) step(direction);
    } else if (event.key === 'Enter' && !event.repeat && !locked && !event.target.closest('button, a, summary, [role="button"]')) {
      event.preventDefault(); if (asset?.suggestion) accept(); else if (set?.state === 'proposed') void nextSet();
    }
  }
  return <Dialog title="中央審閱台" open onKeyDown={keys} onClose={() => { if (!pending && !writing.current) onClose(); }}>
    <div className="review-workbench" data-review="workbench" ref={root} tabIndex={-1}>
      <div className="bench-main">
        <header className="bench-tools"><div className="bench-file"><strong title={asset?.path}>{asset?.name ?? '素材預覽'}</strong>
          {asset && <small>{kinds[asset.kind]} · {asset.ext.toUpperCase()} · {bytes(asset.size)}{asset.width && asset.height ? ` · ${asset.width} × ${asset.height}` : ''}</small>}</div>
          <div className="bench-views"><div className="atlas-switch bench-grounds" role="group" aria-label="預覽底色">
            {(Object.keys(grounds) as Ground[]).map(key => <button key={key} type="button" aria-pressed={ground === key} onClick={() => setGround(key)}>
              <i data-swatch={key} />{grounds[key]}</button>)}</div>
            {asset?.kind === 'image' && <Button className="bench-zoom" aria-pressed={zoom} title="切換適合視窗或 100% 原圖" onClick={() => setZoom(!zoom)}><ZoomIn size={15} />100%</Button>}
          </div></header>
        <div className="bench-canvas" data-ground={ground}>
          <div className="bench-image-area" data-actual={originalSize || undefined} onErrorCapture={() => setFailed(src ?? null)}>
            {!asset ? fallback : failed === src || (asset.kind === 'image' && original === null) ? <Empty title="無法載入原檔預覽">可下載原檔檢視。</Empty>
              : asset.kind === 'model' && asset.ext !== 'glb' ? <Empty title="此模型格式不支援預覽">可下載原檔，在製作工具中檢視。</Empty>
                : asset.kind === 'image' && original ? <OriginalImage image={original} name={asset.name} />
                  : <MediaPreview path={asset.path} kind={asset.kind} mtime={asset.mtime} w={1024}
                    modelPoster={asset.kind === 'model' && original ? <OriginalImage image={original} name={asset.name} /> : undefined} />}
          </div>
          <nav className="bench-arrows" aria-label={navigation.inSet ? '依組內成員順序切換' : '依畫廊順序切換'}>
            <button type="button" aria-label="上一張" title="上一張（←）" aria-keyshortcuts="ArrowLeft" disabled={locked || !navigation.previous} onClick={() => step(-1)}><ChevronLeft /></button>
            <button type="button" aria-label="下一張" title="下一張（→）" aria-keyshortcuts="ArrowRight" disabled={locked || !navigation.next} onClick={() => step(1)}><ChevronRight /></button>
          </nav>
        </div>
        <footer className="bench-film"><div className="bench-film-label"><Film size={15} />{membership ? '成員膠捲' : '館藏膠捲'}
          <small>{membership && ix >= 0 ? `${ix + 1} / ${set ? members.length : membership.size}` : '← → 切換'}</small></div>
          <div className="bench-frames" aria-label={membership ? '組內素材' : '相鄰館藏'}>{members.map(item => <button type="button" key={item.path}
            ref={item.path === asset?.path ? activeThumb : undefined} aria-current={item.path === asset?.path ? 'true' : undefined} disabled={locked}
            aria-label={`檢視 ${item.name}`} title={item.name} onClick={() => { if (item.path !== asset?.path) navigation.choose(item.path, set?.id); }}>
            <SetThumb item={item} kind={item.kind} /><span className="bench-caption">{captions.get(item.path)}</span>
            <span className="member-fullname" aria-hidden="true">{item.name}</span></button>)}</div></footer>
      </div>
      <aside className="bench-rail asset-review" aria-label="審閱資訊">
        <ResizeHandle edge="start" property="--bench-rail" storageKey="repograph.bench-rail-width" min={260} max={590} reserve={460} label="調整審閱資訊欄寬度" />
        <header className="bench-title"><span className="kicker">中央審閱台 / {membership ? '素材組' : '單一素材'}</span><h2>{membership?.title ?? '素材檔案'}</h2>
          {membership && <p><StatusDot label={membership.state === 'proposed' ? '待核准' : '已核准'} tone={membership.state === 'proposed' ? 'warm' : 'good'} /> · {set?.missing.length
            ? `${number.format(set.items.length)} 件可瀏覽 · ${number.format(set.missing.length)} 件缺檔` : `${number.format(membership.size)} 件素材`}</p>}</header>
        <div className="bench-info"><h3>身分與分類</h3>{set && <SetIdentity set={set} categories={categories} />}
          {membership && <p className="bench-member-role">組內角色 <strong>{roleLabels[membership.role]}</strong></p>}
          {group.resource.state === 'error' && <Failure error={group.resource.error} retry={group.retry} />}
          <div ref={inspector} />
          {asset && <div className="bench-location"><h3>檔案位置</h3><code>{asset.path}</code>
            <a href={src} download={asset.name}><Download size={14} />下載原檔</a></div>}
        </div>
        <footer className="bench-decision">
          {notice && <p className="bench-receipt" role="status">{notice.message}{notice.undoable && <Button className="quiet" disabled={locked || !writable} onClick={onUndo}><Undo2 size={14} />復原</Button>}</p>}
          {error && <p className="review-warning" role="alert">{error}</p>}
          {dirty && <p>請返回檔案頁儲存或放棄草稿，再切換素材。</p>}
          {!writable && <p>目前為唯讀，仍可瀏覽素材。</p>}
          {membership ? <Button className={membership.state === 'proposed' ? 'primary bench-confirm' : 'bench-confirm'} disabled={!set || locked || transitioning ||
            (membership.state === 'proposed' ? !writable : end === membership.id)}
            onKeyDown={event => { if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); }}
            onClick={event => { if (event.detail < 2) void nextSet(); }}>
            {membership.state === 'proposed' ? <><Check size={17} />整套核准並切下一套</> : end === membership.id ? '已到最後一套' : '下一套'}<ArrowRight size={16} /></Button>
            : <span className="bench-hint"><kbd>Esc</kbd> 返回檔案頁</span>}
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
