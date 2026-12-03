import { useRef, useState } from 'react';
import { Download, Expand, Music2 } from 'lucide-react';
import type { AssetDetail } from '@contract';
import { fileUrl } from '../../api';
import { Dialog, Empty, Stamp } from '../../design/ui';
import { bytes, kinds } from '../../shared/format';
import { MediaPreview } from '../../shared/previews';
import { actions } from './catalog';
import type { StampAction } from './catalog';

export function ReviewMedia({ asset, stamp }: { asset: AssetDetail; stamp: { action: StampAction; revision: string } | null }) {
  const [expanded, setExpanded] = useState(false);
  const [mediaError, setMediaError] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const supported = asset.kind !== 'model' || asset.ext === 'glb';
  const close = () => { setExpanded(false); setMediaError(false); requestAnimationFrame(() => trigger.current?.focus()); };
  const player = <MediaPreview kind={asset.kind} path={asset.path} mtime={asset.mtime} w={expanded ? 1024 : 640} />;
  const source = fileUrl(asset.path);
  return <figure className="review-plate" data-review="preview">
    <div className={`review-stage review-stage-${asset.kind}`} onErrorCapture={() => setMediaError(true)}>
      {!supported ? <Empty title="此模型格式不支援預覽">可下載原檔，在製作工具中檢視。</Empty>
        : !expanded && <>{asset.kind === 'audio' && <Music2 size={32} aria-hidden="true" />}{player}</>}
      {stamp && <Stamp key={stamp.revision} label={actions[stamp.action]} positive={stamp.action === 'approved'} />}
    </div>
    <figcaption><span>{kinds[asset.kind]} · <code>{asset.ext.toUpperCase()}</code> · {bytes(asset.size)}
      {asset.width !== null && asset.height !== null && <> · {asset.width} × {asset.height}</>}</span>
      <span className="review-media-actions">{supported && <button ref={trigger} className="icon-button" type="button" data-review="lightbox" title="放大預覽" aria-label="放大預覽"
        onClick={() => { setMediaError(false); setExpanded(true); }}><Expand size={16} /></button>}
        <a className="icon-button" href={source} download={asset.name} title="下載原檔" aria-label="下載原檔"><Download size={16} /></a></span>
    </figcaption>
    {mediaError && !expanded && asset.kind !== 'image' && <p className="review-media-error" role="status">無法播放此格式，可下載原檔檢視。</p>}
    {expanded && <Dialog title="放大預覽" open onClose={close}>
      <div className="review-lightbox" data-review="lightbox-content" onErrorCapture={() => setMediaError(true)}>
        {mediaError ? <Empty title="無法載入原檔預覽">可下載原檔，在相容的軟體中開啟。</Empty>
          : asset.kind === 'image' ? <img src={source} alt={asset.name} className="review-original" /> : player}
        <footer><code>{asset.path}</code><a href={source} download={asset.name} className="arrow-link"><Download size={14} />下載原檔</a></footer>
      </div>
    </Dialog>}
  </figure>;
}
