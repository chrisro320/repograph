import { useMemo, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { FileDiff } from '@contract';
import { useSwitchMotion } from '../../design/motion';
import { Button, Empty } from '../../design/ui';
import { number, t } from '../../i18n';
import { indexPatch, patchPage, PATCH_PAGE_SIZE } from '../../shared/patch';
import { PatchTable } from '../../shared/PatchTable';
import { version } from './changes';
import { Delta } from './GitState';
import { gitHref } from './gitRoutes';
import type { GitLocation } from './gitRoutes';

export function TextDiff({ diff, route }: { diff: FileDiff; route: GitLocation }) {
  const index = useMemo(() => indexPatch(diff.diff), [diff.diff]);
  const pages = index.checkpoints.length;
  const page = Math.min(route.part, pages);
  const rows = useMemo(() => patchPage(diff.diff, index, page), [diff.diff, index, page]);
  const content = useRef<HTMLDivElement>(null);
  useSwitchMotion(content, page);
  const link = (part: number) => gitHref({ ...route, path: diff.path, part });
  return <section className="git-text" aria-label={t.git.unifiedDiff}>
    <div className="git-patch-heading"><div><span>{t.git.before}</span> <code title={diff.before?.rev}>{diff.before ? version(diff.before.rev) : t.git.noFile}</code>
      <span aria-hidden="true"> → </span><span>{t.git.after}</span> <code title={diff.after?.rev}>{diff.after ? version(diff.after.rev) : t.git.noFile}</code></div>
      <Delta added={index.additions} deleted={index.deletions} /></div>
    {diff.truncated && <p className="git-truncated" role="note">{t.git.truncatedDiff}</p>}
    <div ref={content} data-summary-anchor="">{rows.length ? <PatchTable key={page} rows={rows} label={t.git.diffContent} /> : <Empty title={t.git.noTextDiff}>{t.git.noTextPatch}</Empty>}</div>
    {pages > 1 && <nav className="git-chunks" aria-label={t.git.diffSections}><span>{t.git.diffRows((page - 1) * PATCH_PAGE_SIZE + 1, (page - 1) * PATCH_PAGE_SIZE + rows.length, index.total)}</span>
      <div className="git-pages">{page > 1 && <a href={link(page - 1)}><ChevronLeft size={16} aria-hidden="true" />{t.git.previousSection}</a>}
        <form onSubmit={e => {
          e.preventDefault();
          const next = Number(new FormData(e.currentTarget).get('part'));
          if (Number.isInteger(next) && next >= 1 && next <= pages) window.location.hash = link(next);
        }}><label>{t.git.section}{' '}<input type="number" key={page} name="part" min={1} max={pages} required defaultValue={page} aria-label={t.git.jumpToSection} /> / {number.format(pages)}</label>
          <Button type="submit" className="quiet">{t.git.go}</Button></form>
        {page < pages && <a href={link(page + 1)}>{t.git.nextSection}<ChevronRight size={16} aria-hidden="true" /></a>}</div></nav>}
  </section>;
}
