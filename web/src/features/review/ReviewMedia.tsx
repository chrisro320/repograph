import { t } from '../../i18n';
import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowDownToLine, Music2 } from 'lucide-react';
import type { AssetDetail } from '@contract';
import { fileUrl, thumbUrl } from '../../api';
import { Empty, Stamp } from '../../design/ui';
import { bytes, kinds } from '../../shared/format';
import { MediaPreview } from '../../shared/previews';
import { markSharedMediaOrigin } from '../../shared/sharedMediaTransition';
import { actions } from './catalog';
import type { StampAction } from './catalog';

export function ReviewMedia({ asset, stamp, open, expanded }: { asset: AssetDetail; stamp: { action: StampAction; revision: string } | null;
  open: () => void; expanded: boolean }) {
  const [failedSource, setFailedSource] = useState<string>();
  const sourceKey = `${asset.path}:${asset.mtime}`;
  const mediaError = failedSource === sourceKey;
  const stage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (expanded) stage.current?.querySelector<HTMLMediaElement>('video, audio')?.pause();
  }, [asset.path, expanded]);
  const supported = asset.kind !== 'model' || asset.ext === 'glb';
  const download = <DownloadOriginal asset={asset} />;
  const player = <MediaPreview kind={asset.kind} path={asset.path} mtime={asset.mtime} w={640} animate />;
  return <figure className="review-plate" data-review="preview" data-file-path={asset.path}>
    <div ref={stage} className={`review-stage review-stage-${asset.kind}`} data-shared-media={asset.path} data-shared-role="drawer" onErrorCapture={event => {
      if (event.target instanceof HTMLMediaElement) setFailedSource(sourceKey);
    }}>
      {!supported ? <Empty title={t.review.thisModelFormatCannotBePreviewed}>{t.review.downloadTheOriginalToViewIt}<br />{download}</Empty>
        : mediaError ? <>{asset.kind === 'video' && <img className="media-preview" src={thumbUrl(asset.path, 640, asset.mtime)} alt="" />}
          <Empty title={t.review.cannotPlayThisFormat}>{t.review.downloadTheOriginalToViewIt2}<br />{download}</Empty></>
        : asset.kind === 'image'
          ? <button type="button" className="dossier-cover" data-file-path={asset.path} data-file-open onClick={event => { markSharedMediaOrigin(event.currentTarget, asset.path, 'drawer'); open(); }} aria-label={t.review.enterWorkbench(asset.name)}>{player}</button>
          : <>{asset.kind === 'audio' && <Music2 size={32} aria-hidden="true" />}{player}</>}
      {stamp && <Stamp key={stamp.revision} label={actions[stamp.action]} positive={stamp.action === 'approved'} />}
    </div>
    <figcaption><span>{kinds[asset.kind]} · <code>{asset.ext.toUpperCase()}</code> · {bytes(asset.size)}
      {asset.width !== null && asset.height !== null && <> · {asset.width} × {asset.height}</>}</span>
      {supported && !mediaError && <span className="review-preview-download">{download}</span>}
    </figcaption>
  </figure>;
}

export function DownloadOriginal({ asset }: { asset: Pick<AssetDetail, 'path' | 'mtime' | 'name'> }) {
  return <a className="arrow-link" href={fileUrl(asset.path, asset.mtime)} download={asset.name}>
    {t.review.downloadOriginal}<ArrowDownToLine size={16} aria-hidden="true" />
  </a>;
}
