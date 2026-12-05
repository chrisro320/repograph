import { Bookmark, BookOpen, ChevronRight, Clock3, FolderOpen, LibraryBig } from 'lucide-react';
import type { DocShelves } from '@contract';
import { PageHeading } from '../../design/ui';
import { href } from '../../routes';
import { fullDate, number, shortDate } from '../../shared/format';
import { savedViewHref, useSavedViews } from '../../shared/savedViews';
import { shelfCount, shelfKey } from './groups';
import type { DocSection } from './groups';

export function ShelfHome({ index, sections, repoRoot }: { index: DocShelves; sections: DocSection[]; repoRoot: string }) {
  const { views } = useSavedViews(repoRoot);
  const saved = views.filter(view => view.target === 'docs');
  const categories = sections.filter(node => node.scope?.scope === 'category' && shelfCount(node.counts) > 0);
  const uncategorized = shelfCount(index.uncategorized);
  return <>
    <PageHeading title="文件書架" name={`${number.format(shelfCount(index.counts))} 份文件`} />
    <div className="doc-shelf-top" data-saved={saved.length > 0 || undefined}>
      <section aria-label="最近更新"><h2 className="doc-section-label"><Clock3 size={16} aria-hidden="true" />最近更新</h2>
        {index.recent.length ? <ul className="doc-recent">{index.recent.map(doc => <li key={doc.path}>
          <a href={href('docs', { path: doc.path })} title={doc.path}><span>{doc.title}</span>
            <time dateTime={doc.mtime} title={fullDate.format(new Date(doc.mtime))}>{shortDate.format(new Date(doc.mtime))}</time></a>
        </li>)}</ul> : <p className="doc-empty-note">目前沒有收錄的 Markdown 文件。</p>}
      </section>
      {!!saved.length && <nav aria-label="文件已存篩選"><h2 className="doc-section-label"><Bookmark size={16} aria-hidden="true" />已存篩選</h2>
        <ul className="doc-saved-links">{saved.map(view => <li key={view.id}><a href={savedViewHref(view)}>{view.name}<ChevronRight size={13} aria-hidden="true" /></a></li>)}</ul>
      </nav>}
    </div>
    {categories.length > 0 && <section aria-label="分類書架" className="doc-shelf-collection"><h2 className="doc-section-label"><LibraryBig size={17} aria-hidden="true" />分類書架</h2>
      <ul className="atlas-cards doc-bookcases">{categories.map(group => <li key={group.id}>
        <a className="atlas-card doc-bookcase" href={href('docs', { shelf: shelfKey('', group.id) })}>
          <div><BookOpen className="doc-bookcase-mark" size={20} strokeWidth={1.5} aria-hidden="true" />
            <span className="doc-bookcase-count">{number.format(shelfCount(group.counts))} 份</span></div>
          <h3>{group.label}</h3>{group.latest && <p title={group.latest}>最近更新：{group.latest}</p>}
        </a></li>)}</ul></section>}
    {uncategorized > 0 && <a className="doc-uncategorized-link" href={href('docs', { shelf: 'uncategorized' })}><FolderOpen size={17} aria-hidden="true" />
      未分類 <small>{number.format(uncategorized)} 份</small><ChevronRight size={15} aria-hidden="true" /></a>}
  </>;
}
