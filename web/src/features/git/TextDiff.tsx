import { useMemo, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { FileDiff } from '@contract';
import { useSwitchMotion } from '../../design/motion';
import { Button, Empty } from '../../design/ui';
import { number } from '../../shared/format';
import { version } from './changes';
import { Delta } from './GitState';
import { gitHref } from './gitRoutes';
import type { GitLocation } from './gitRoutes';
import { indexPatch, patchPage, PATCH_PAGE_SIZE } from './patch';

export function TextDiff({ diff, route }: { diff: FileDiff; route: GitLocation }) {
  const index = useMemo(() => indexPatch(diff.diff), [diff.diff]);
  const pages = index.checkpoints.length;
  const page = Math.min(route.part, pages);
  const rows = useMemo(() => patchPage(diff.diff, index, page), [diff.diff, index, page]);
  const content = useRef<HTMLDivElement>(null);
  useSwitchMotion(content, page, page);
  const link = (part: number) => gitHref({ ...route, path: diff.path, part });
  return <section className="git-text" aria-label="統一格式文字差異">
    <div className="git-patch-heading"><div><span>變更前</span> <code title={diff.before?.rev}>{diff.before ? version(diff.before.rev) : '無檔案'}</code>
      <span aria-hidden="true"> → </span><span>變更後</span> <code title={diff.after?.rev}>{diff.after ? version(diff.after.rev) : '無檔案'}</code></div>
      <Delta added={index.additions} deleted={index.deletions} /></div>
    {diff.truncated && <p className="git-truncated" role="note">差異超過 1 MiB，僅顯示開頭。此處行數只計入已載入的部分。</p>}
    <div ref={content}>{rows.length ? <div className="git-patch-scroll" key={page} tabIndex={0} role="region" aria-label="差異內容，可捲動">
      <table className="git-patch"><caption className="visually-hidden">統一差異、變更前與變更後的行號</caption><thead><tr><th scope="col">前</th>
        <th scope="col">後</th><th scope="col">差異內容</th></tr></thead><tbody>{rows.map((row, i) => <tr key={i} data-line={row.kind}>
          <td>{row.before}</td><td>{row.after}</td><td><code>{row.text}</code></td></tr>)}</tbody></table>
    </div> : <Empty title="沒有文字差異">兩個版本之間沒有可顯示的文字補丁。</Empty>}</div>
    {pages > 1 && <nav className="git-chunks" aria-label="差異分段"><span>第 {number.format((page - 1) * PATCH_PAGE_SIZE + 1)}–{number.format((page - 1) * PATCH_PAGE_SIZE + rows.length)} 列，共 {number.format(index.total)} 列</span>
      <div className="git-pages">{page > 1 && <a href={link(page - 1)}><ChevronLeft size={15} aria-hidden="true" />上一段</a>}
        <form onSubmit={e => {
          e.preventDefault();
          const next = Number(new FormData(e.currentTarget).get('part'));
          if (Number.isInteger(next) && next >= 1 && next <= pages) window.location.hash = link(next);
        }}><label>分段 <input type="number" key={page} name="part" min={1} max={pages} required defaultValue={page} aria-label="跳至第幾段差異" /> / {number.format(pages)}</label>
          <Button type="submit" className="quiet">前往</Button></form>
        {page < pages && <a href={link(page + 1)}>下一段<ChevronRight size={15} aria-hidden="true" /></a>}</div></nav>}
  </section>;
}
