import { useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useSwitchMotion } from '../../design/motion';
import { number, t } from '../../i18n';
import { kinds } from '../../shared/format';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { href } from '../../routes';
import type { FileGroup } from './changes';
import { changeLabel, filename } from './changes';
import { Delta } from './GitState';
import { gitHref, WORKTREE } from './gitRoutes';
import type { GitLocation } from './gitRoutes';

const FILE_LIMIT = 40;

export function FileList({ groups, route, selected, currentPath }: { groups: FileGroup[]; route: GitLocation; selected: string | null; currentPath?: string | null }) {
  const total = groups.reduce((n, g) => n + g.files.length, 0);
  const deleted = new Set(groups.flatMap(group => group.files.filter(file => file.status === 'deleted').map(file => file.path)));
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
  useSwitchMotion(list, `${route.rev}:${route.imagesOnly}:${page}`);
  let position = 0;
  return <div ref={list}>{total ? <SlidingSelection as="nav" className="git-file-nav" aria-label={t.git.changedFileList} id="git-files" tabIndex={-1} options=".select-row">
    {groups.map(group => {
      const first = position; position += group.files.length;
      const visible = group.files.slice(Math.max(0, offset - first), Math.max(0, offset + FILE_LIMIT - first));
      if (!visible.length) return null;
      return <section key={group.label}><div className="git-file-heading"><h3>{group.label}</h3><small>{t.git.fileCount(group.files.length)}</small></div>
        <ul>{visible.map(file => {
          const name = filename(file.path), dir = file.path.slice(0, file.path.length - name.length);
          const current = route.rev === WORKTREE && file.status !== 'deleted'
            && (file.path === currentPath || file.status === 'added' || file.status === 'modified' || file.status === 'untracked');
          const replacement = file.status === 'untracked' && deleted.has(file.path);
          return <li key={file.path}><a className="select-row" data-git="file" data-path={file.path} aria-current={!replacement && file.path === selected ? 'page' : undefined}
            data-file-path={current ? file.path : undefined} data-copy-path={current ? undefined : file.path}
            href={replacement ? href('tree', { path: file.path }) : gitHref({ ...route, path: file.path, part: 1, filePage: 0 })} title={file.path}>
            <strong><code>{name}</code></strong>{dir && <code className="git-file-dir">{dir}</code>}
            {file.old_path && <span className="git-old-path">{t.git.oldPath}{' '}<code data-copy-path={file.old_path}>{file.old_path}</code></span>}
            <span className="git-file-meta"><span className={`git-status status-${file.status}`}>{changeLabel[file.status]}</span><span>{kinds[file.kind]}</span>
              {'additions' in file && file.additions !== null && file.deletions !== null && <Delta added={file.additions} deleted={file.deletions} />}</span>
          </a></li>;
        })}</ul></section>;
    })}
    {pages > 1 && <div className="git-pages"><span>{number.format(page)} / {number.format(pages)}</span>
      {page > 1 && <a aria-label={t.git.previousFilePage} href={gitHref({ ...route, filePage: page - 1 })}><ChevronLeft size={16} aria-hidden="true" />{t.common.previous}</a>}
      {page < pages && <a aria-label={t.git.nextFilePage} href={gitHref({ ...route, filePage: page + 1 })}>{t.common.next}<ChevronRight size={16} aria-hidden="true" /></a>}</div>}
  </SlidingSelection> : <p className="git-list-note">{t.git.noChangedFiles}</p>}</div>;
}
