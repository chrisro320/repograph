import { Download, File } from 'lucide-react';
import type { FileDiff } from '@contract';
import { blobUrl, fileUrl } from '../../api';
import { Empty } from '../../design/ui';
import { kinds } from '../../shared/format';
import { ComparisonTrigger, ImageComparison } from '../../shared/ImageComparison';
import { filename, sideUrl, version } from './changes';

const raw = { fileUrl, blobUrl };
const labels = { before: '變更前', after: '變更後' };
const names = ['before', 'after'] as const;
export function BinaryDiff({ diff }: { diff: FileDiff }) {
  const sides = names.map(id => ({ id, source: diff[id], url: sideUrl(diff[id], raw) }));
  const images = sides.flatMap(({ id, source, url }) => source && url ? [{ id, name: filename(source.path), src: url, label: labels[id] }] : []);
  const image = diff.kind === 'image', pair = images.length === 2;

  if (!diff.before && !diff.after) return <Empty title="沒有可檢視的版本">這個差異未提供變更前或變更後的檔案。</Empty>;
  return <section className="git-binary" aria-label={image ? '圖片版本對照' : '檔案版本對照'}>
    {image ? <>
      <div className="git-compare-tools"><h2>{pair ? '變更前後' : diff.before ? '刪除前的圖片' : '新增的圖片'}</h2>
        {pair && <ComparisonTrigger items={images} differences label="開啟大圖比較" />}</div>
      <ImageComparison items={images} differences={pair} />
    </> : <div className="git-raw"><File size={32} aria-hidden="true" /><div><h2>{kinds[diff.kind]}檔案</h2>
      <p>這類檔案不能直接預覽差異。你可以下載並分別打開兩個版本。</p></div></div>}
    <div className="git-sides">{sides.map(({ id, source, url }) => <div key={id} className="git-side-info">
      <div className="git-side-line"><b>{labels[id]}</b>{source && <code title={source.rev}>{version(source.rev)}</code>}
        {source && url && <a data-git={`download-${id}`} href={url} download={filename(source.path)} aria-label={`下載${labels[id]}檔案：${source.path}`}>
          <Download size={14} aria-hidden="true" />下載</a>}</div>
      {!source ? <p>此版本沒有這個檔案。</p> : source.path !== diff.path && <code className="git-side-path">{source.path}</code>}
    </div>)}</div>
  </section>;
}
