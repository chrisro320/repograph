import { useId, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { Columns2, Download, File, MoveHorizontal, PanelLeftClose } from 'lucide-react';
import type { FileDiff } from '@contract';
import { blobUrl, fileUrl } from '../../api';
import { Button, Empty } from '../../design/ui';
import { kinds } from '../../shared/format';
import { imageState } from '../../shared/imagePreparation';
import { filename, sideUrl, version } from './changes';
import { gitHref } from './gitRoutes';
import type { GitLocation } from './gitRoutes';

const raw = { fileUrl, blobUrl };
const labels = { before: '變更前', after: '變更後' };
const names = ['before', 'after'] as const;
type Side = typeof names[number];
type ImageState = 'loading' | 'ready' | 'error';
const initialState = (url: string | null): ImageState => {
  const state = url ? imageState(url) : 'pending';
  return state === 'ready' ? 'ready' : state === 'failed' ? 'error' : 'loading';
};

export function BinaryDiff({ diff, route }: { diff: FileDiff; route: GitLocation }) {
  const sides = useMemo(() => names.map(id => ({ id, source: diff[id], url: sideUrl(diff[id], raw) })), [diff]);
  const [images, setImages] = useState<Record<Side, ImageState>>(() => ({ before: initialState(sides[0].url), after: initialState(sides[1].url) }));
  const [cut, setCut] = useState(50);
  const sliderId = useId();
  const update = (id: Side, state: ImageState) => setImages(prev => ({ ...prev, [id]: state }));
  const image = diff.kind === 'image', pair = !!diff.before && !!diff.after;
  const comparable = pair && !names.some(id => images[id] === 'error');
  const wipe = comparable && route.mode === 'wipe';
  const switchMode = (mode: GitLocation['mode']) => { window.location.hash = gitHref({ ...route, path: diff.path, mode }); };
  if (!diff.before && !diff.after) return <Empty title="沒有可檢視的版本">這個差異未提供變更前或變更後的檔案。</Empty>;
  return <section className="git-binary" aria-label={image ? '圖片版本對照' : '檔案版本對照'}>
    {image ? <>
      <div className="git-compare-tools"><h2>{pair ? '變更前後' : diff.before ? '刪除前的圖片' : '新增的圖片'}</h2>{pair &&
        <div className="git-modes" role="group" aria-label="圖片對照方式"><Button data-git="split" aria-pressed={!wipe} onClick={() => switchMode('split')}>
          <Columns2 size={15} aria-hidden="true" />並排</Button><Button data-git="wipe" aria-pressed={wipe} disabled={!comparable} onClick={() => switchMode('wipe')}>
          <PanelLeftClose size={15} aria-hidden="true" />疊圖比較</Button></div>}</div>
      <div className="git-stage" data-layout={wipe ? 'wipe' : pair ? 'split' : 'single'} style={{ '--git-cut': `${cut}%` } as CSSProperties}>
        {sides.map(({ id, source, url }) => source && url && <div className="git-art" data-side={id} key={id}>
          {!wipe && <span className="git-art-label">{labels[id]}</span>}
          {images[id] !== 'error' && <img data-git={id} src={url} alt={`${labels[id]}：${source.path}`} draggable={false}
            onLoad={() => update(id, 'ready')} onError={() => update(id, 'error')} />}
          {images[id] === 'loading' && <span className="git-image-state" role="status">讀取{labels[id]}圖片…</span>}
          {images[id] === 'error' && <div className="git-image-state" role="alert"><b>{labels[id]}圖片無法預覽</b><p>可下載檔案，或重新讀取圖片。</p>
            <Button onClick={() => update(id, 'loading')}>重試</Button></div>}
        </div>)}
        {wipe && <><span className="git-cut" aria-hidden="true"><i><MoveHorizontal size={19} /></i></span>
          <input id={sliderId} data-git="slider" className="git-slider" type="range" min="0" max="100" step="1" value={cut}
            aria-valuetext={`變更前 ${cut}%，變更後 ${100 - cut}%`} onChange={e => setCut(Number(e.currentTarget.value))} /></>}
      </div>
      {pair && <div className="git-wipe-caption">{wipe ? <><label htmlFor={sliderId}>分界位置 <output>{cut}%</output></label>
        <span>拖曳分界線，或使用 ←／→</span></> : <span>想看細微差異？切到「疊圖比較」。</span>}</div>}
    </> : <div className="git-raw"><File size={28} aria-hidden="true" /><div><h2>{kinds[diff.kind]}檔案</h2>
      <p>這類檔案不能直接預覽差異。你可以下載並分別打開兩個版本。</p></div></div>}
    <div className="git-sides">{sides.map(({ id, source, url }) => <div key={id} className="git-side-info">
      <div className="git-side-line"><b>{labels[id]}</b>{source && <code title={source.rev}>{version(source.rev)}</code>}
        {source && url && <a data-git={`download-${id}`} href={url} download={filename(source.path)} aria-label={`下載${labels[id]}檔案：${source.path}`}>
          <Download size={14} aria-hidden="true" />下載</a>}</div>
      {!source ? <p>此版本沒有這個檔案。</p> : source.path !== diff.path && <code className="git-side-path">{source.path}</code>}
    </div>)}</div>
  </section>;
}
