import { useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useSwitchMotion } from '../../design/motion';
import { kinds, number } from '../../shared/format';
import { SlidingSelection } from '../../shared/SlidingSelection';
import type { FileGroup } from './changes';
import { changeLabel, filename } from './changes';
import { Delta } from './GitState';
import { gitHref } from './gitRoutes';
import type { GitLocation } from './gitRoutes';

const FILE_LIMIT = 40;

export function FileList({ groups, route, selected }: { groups: FileGroup[]; route: GitLocation; selected: string | null }) {
  const total = groups.reduce((n, g) => n + g.files.length, 0);
  let start = 0, selectedIndex = 0;
  for (const g of groups) {
    const index = g.files.findIndex(f => f.path === selected);
    if (index !== -1) { selectedIndex = start + index; break; }
    start += g.files.length;
  }
  const pages = Math.ceil(total / FILE_LIMIT);
  const page = Math.min(route.filePage || Math.floor(selectedIndex / FILE_LIMIT) + 1, pages);
  const offset = (page - 1) * FILE_LIMIT;
  const list = useRef<HTMLDivElement>(null);
  useSwitchMotion(list, `${route.rev}:${route.imagesOnly}:${page}`, total ? page : undefined);
  let position = 0;
  return <div ref={list}>{total ? <SlidingSelection as="nav" className="git-file-nav" aria-label="變更檔案清單" id="git-files" tabIndex={-1} options=".select-row">
    {groups.map(group => {
      const first = position; position += group.files.length;
      const visible = group.files.slice(Math.max(0, offset - first), Math.max(0, offset + FILE_LIMIT - first));
      if (!visible.length) return null;
      return <section key={group.label}><div className="git-file-heading"><h3>{group.label}</h3><small>{number.format(group.files.length)} 個檔案</small></div>
        <ul>{visible.map(file => {
          const name = filename(file.path), dir = file.path.slice(0, file.path.length - name.length);
          return <li key={file.path}><a className="select-row" data-git="file" data-path={file.path} aria-current={file.path === selected ? 'page' : undefined}
            href={gitHref({ ...route, path: file.path, part: 1, filePage: 0 })} title={file.path}>
            <strong><code>{name}</code></strong>{dir && <code className="git-file-dir">{dir}</code>}
            {file.old_path && <span className="git-old-path">原路徑 <code>{file.old_path}</code></span>}
            <span className="git-file-meta"><span className={`git-status status-${file.status}`}>{changeLabel[file.status]}</span><span>{kinds[file.kind]}</span>
              {'additions' in file && file.additions !== null && file.deletions !== null && <Delta added={file.additions} deleted={file.deletions} />}</span>
          </a></li>;
        })}</ul></section>;
    })}
    {pages > 1 && <div className="git-pages"><span>{number.format(page)} / {number.format(pages)}</span>
      {page > 1 && <a aria-label="上一頁檔案" href={gitHref({ ...route, filePage: page - 1 })}><ChevronLeft size={16} aria-hidden="true" />上一頁</a>}
      {page < pages && <a aria-label="下一頁檔案" href={gitHref({ ...route, filePage: page + 1 })}>下一頁<ChevronRight size={16} aria-hidden="true" /></a>}</div>}
  </SlidingSelection> : <p className="git-list-note">沒有變更檔案。</p>}</div>;
}
