import { t } from '../../i18n';
import { Download, File } from 'lucide-react';
import type { FileDiff } from '@contract';
import { blobUrl, fileUrl } from '../../api';
import { Empty } from '../../design/ui';
import { kinds } from '../../shared/format';
import { ComparisonTrigger, ImageComparison } from '../../shared/ImageComparison';
import { filename, sideUrl, version } from './changes';
import { WORKTREE } from './gitRoutes';

const raw = { fileUrl, blobUrl };
const labels = { before: t.git.before, after: t.git.after };
const names = ['before', 'after'] as const;
export function BinaryDiff({ diff, allowCurrent = true }: { diff: FileDiff; allowCurrent?: boolean }) {
  const sides = names.map(id => ({ id, source: diff[id], url: sideUrl(diff[id], raw) }));
  const images = sides.flatMap(({ id, source, url }) => source && url ? [{ id, name: filename(source.path), src: url, label: labels[id],
    filePath: allowCurrent && source.rev === WORKTREE ? source.path : undefined, copyPath: allowCurrent && source.rev === WORKTREE ? undefined : source.path }] : []);
  const image = diff.kind === 'image', pair = images.length === 2;

  if (!diff.before && !diff.after) return <Empty title={t.git.noViewableVersion} />;
  return <section className="git-binary" aria-label={image ? t.git.imageComparison : t.git.fileComparison} data-summary-anchor="">
    {image ? <>
      <div className="git-compare-tools"><h2>{pair ? t.git.beforeAndAfter : diff.before ? t.git.deletedImage : t.git.addedImage}</h2>
        {pair && <ComparisonTrigger items={images} differences label={t.git.openLargeComparison} />}</div>
      <ImageComparison items={images} differences={pair} />
    </> : <div className="git-raw"><File size={32} aria-hidden="true" /><div><h2>{t.git.fileKind(kinds[diff.kind])}</h2>
      <p>{t.git.cannotPreviewDiff}</p></div></div>}
    <div className="git-sides">{sides.map(({ id, source, url }) => <div key={id} className="git-side-info"
      data-file-path={allowCurrent && source?.rev === WORKTREE ? source.path : undefined}
      data-copy-path={source && (!allowCurrent || source.rev !== WORKTREE) ? source.path : undefined} tabIndex={source ? 0 : undefined}>
      <div className="git-side-line"><b>{labels[id]}</b>{source && <code title={source.rev}>{version(source.rev)}</code>}
        {source && url && <a data-git={`download-${id}`} href={url} download={filename(source.path)} aria-label={t.git.downloadSide(labels[id], source.path)}>
          <Download size={14} aria-hidden="true" />{t.git.download}</a>}</div>
      {!source ? <p>{t.git.noFileAtVersion}</p> : source.path !== diff.path && <code className="git-side-path">{source.path}</code>}
    </div>)}</div>
  </section>;
}
