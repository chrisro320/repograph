import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Download, Expand, Music2 } from 'lucide-react';
import type { AssetDetail } from '@contract';
import { fileUrl } from '../../api';
import { Button, Dialog, Empty, Stamp } from '../../design/ui';
import { bytes, kinds } from '../../shared/format';
import { MediaPreview } from '../../shared/previews';
import { actions } from './catalog';
import type { StampAction } from './catalog';

interface Props {
  path: string; asset: AssetDetail | undefined; stamp: { action: StampAction; revision: string } | null;
  expanded: boolean; onExpand: (open: boolean) => void; fallback: ReactNode; original?: HTMLImageElement | null;
  previous: boolean; next: boolean; navigationLocked: boolean; step: (direction: -1 | 1) => void;
  classification: ReactNode; feedback: ReactNode; accept?: () => void;
  readOnly: boolean; dirty: boolean; stepping: boolean; stepError: string; retryStep: () => void;
}

export function ReviewMedia({ path, asset, stamp, expanded, onExpand, fallback, original, previous, next, navigationLocked, step,
  classification, feedback, accept, readOnly, dirty, stepping, stepError, retryStep }: Props) {
  const [mediaError, setMediaError] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const supported = asset?.kind !== 'model' || asset.ext === 'glb';
  const changeExpanded = (open: boolean) => { setMediaError(false); onExpand(open); };
  useEffect(() => {
    if (expanded) content.current?.focus({ preventScroll: true });
  }, [expanded]);
  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (!expanded || event.defaultPrevented || event.repeat || event.nativeEvent.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.closest('dialog') ||
      target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), audio, video')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const direction = event.key === 'ArrowLeft' ? -1 : 1;
      if (navigationLocked || !(direction === -1 ? previous : next)) return;
      event.preventDefault();
      step(direction);
    } else if (event.key === 'Enter' && accept && !target.closest('button, a, [role="button"], [role="treeitem"]')) {
      event.preventDefault();
      accept();
    }
  }
  const player = asset && supported && <MediaPreview kind={asset.kind} path={asset.path} mtime={asset.mtime} w={expanded ? 1024 : 640} />;
  const source = asset ? fileUrl(asset.path, asset.mtime) : undefined;
  const unsupported = <Empty title="此模型格式不支援預覽">可下載原檔，在製作工具中檢視。</Empty>;
  return <div onKeyDown={handleKeys}>
    {asset && <figure className="review-plate" data-review="preview">
      <div className={`review-stage review-stage-${asset.kind}`} onErrorCapture={() => setMediaError(true)}>
        {!supported ? unsupported : !expanded && <>{asset.kind === 'audio' && <Music2 size={32} aria-hidden="true" />}{player}</>}
        {stamp && <Stamp key={stamp.revision} label={actions[stamp.action]} positive={stamp.action === 'approved'} />}
      </div>
      <figcaption><span>{kinds[asset.kind]} · <code>{asset.ext.toUpperCase()}</code> · {bytes(asset.size)}
        {asset.width !== null && asset.height !== null && <> · {asset.width} × {asset.height}</>}</span>
        <span className="review-media-actions"><button ref={trigger} className="icon-button" type="button" data-review="lightbox" title="放大預覽" aria-label="放大預覽"
          onClick={() => changeExpanded(true)}><Expand size={16} /></button>
          <a className="icon-button" href={source} download={asset.name} title="下載原檔" aria-label="下載原檔"><Download size={16} /></a></span>
      </figcaption>
      {mediaError && !expanded && asset.kind !== 'image' && <p className="review-media-error" role="status">無法播放此格式，可下載原檔檢視。</p>}
    </figure>}
    {expanded && <Dialog title="放大預覽" open onClose={() => {
      changeExpanded(false);
      requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
    }}>
      <div className="review-lightbox" ref={content} tabIndex={-1} data-review="lightbox-content">
        <div className="review-lightbox-media" onErrorCapture={() => setMediaError(true)}>
          {!asset ? fallback : !supported ? unsupported
            : mediaError || (asset.kind === 'image' && !original) ? <Empty title="無法載入原檔預覽">可下載原檔，在相容的軟體中開啟。</Empty>
              : original ? <OriginalImage image={original} name={asset.name} /> : player}
        </div>
        <nav className="review-lightbox-nav" aria-label="依畫廊順序切換素材" aria-busy={stepping}>
          <Button disabled={navigationLocked || !previous} aria-keyshortcuts="ArrowLeft" onClick={() => step(-1)}>
            <ChevronLeft size={17} aria-hidden="true" />上一張</Button>
          <code aria-live="polite">{path}</code>
          <Button disabled={navigationLocked || !next} aria-keyshortcuts="ArrowRight" onClick={() => step(1)}>
            下一張<ChevronRight size={17} aria-hidden="true" /></Button>
        </nav>
        {stepError && <p className="review-step-error" role="alert">無法載入相鄰素材：{stepError} <Button onClick={retryStep}>重新載入</Button></p>}
        {dirty && <small role="note">請先處理未儲存的修改，再切換素材。</small>}
        {readOnly && <small className="review-access" role="note" data-review="read-only">圖錄目前為唯讀，仍可前後瀏覽。</small>}
        {source && asset && <a href={source} download={asset.name} className="arrow-link review-lightbox-download"><Download size={14} />下載原檔</a>}
        <footer>{classification}{feedback}</footer>
      </div>
    </Dialog>}
  </div>;
}

function OriginalImage({ image, name }: { image: HTMLImageElement; name: string }) {
  const attach = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    // Mount the decoded image itself, rather than starting another load in a new <img>.
    image.alt = name;
    image.className = 'review-original';
    node.append(image);
    return () => image.remove();
  }, [image, name]);
  return <div className="review-original-frame" ref={attach} />;
}
