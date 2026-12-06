import { useState } from 'react';
import type { ReactNode } from 'react';
import { Download, Expand, Music2 } from 'lucide-react';
import type { AssetDetail } from '@contract';
import { fileUrl } from '../../api';
import { Empty, Stamp } from '../../design/ui';
import { bytes, kinds } from '../../shared/format';
import { MediaPreview } from '../../shared/previews';
import { actions } from './catalog';
import type { StampAction } from './catalog';

export function ReviewMedia({ asset, stamp, open, expanded, previewAction }: { asset: AssetDetail; stamp: { action: StampAction; revision: string } | null;
  open: () => void; expanded: boolean; previewAction: ReactNode }) {
  const [mediaError, setMediaError] = useState(false);
  const supported = asset.kind !== 'model' || asset.ext === 'glb';
  const player = !expanded && <MediaPreview kind={asset.kind} path={asset.path} mtime={asset.mtime} w={640} />;
  return <figure className="review-plate" data-review="preview">
    <div className={`review-stage review-stage-${asset.kind}`} onErrorCapture={() => setMediaError(true)}>
      {!supported ? <Empty title="此模型格式不支援預覽">可下載原檔，在製作工具中檢視。</Empty> : asset.kind === 'image'
        ? <button type="button" className="dossier-cover" onClick={open} aria-label={`進入審閱台：${asset.name}`}>{player}</button>
        : <>{asset.kind === 'audio' && <Music2 size={32} aria-hidden="true" />}{player}</>}
      {stamp && <Stamp key={stamp.revision} label={actions[stamp.action]} positive={stamp.action === 'approved'} />}
    </div>
    {previewAction}
    <figcaption><span>{kinds[asset.kind]} · <code>{asset.ext.toUpperCase()}</code> · {bytes(asset.size)}
      {asset.width !== null && asset.height !== null && <> · {asset.width} × {asset.height}</>}</span>
      <span className="review-media-actions"><button className="button quiet" type="button" data-review="open-workbench" title="進入中央審閱台（空白鍵）" aria-keyshortcuts="Space"
        onClick={open}><Expand size={15} />審閱台</button>
        <a className="icon-button" href={fileUrl(asset.path, asset.mtime)} download={asset.name} title="下載原檔" aria-label="下載原檔"><Download size={16} /></a></span>
    </figcaption>
    {mediaError && !expanded && asset.kind !== 'image' && <p className="review-media-error" role="status">無法播放此格式，可下載原檔檢視。</p>}
  </figure>;
}
