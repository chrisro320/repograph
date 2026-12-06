import { useMemo, useRef, useState } from 'react';
import { ArrowRight, Bookmark, BookOpen, ChevronRight, Clock3, FolderOpen, LibraryBig, Search, X } from 'lucide-react';
import type { DocShelves } from '@contract';
import { useRead } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { Empty, PageHeading } from '../../design/ui';
import { href } from '../../routes';
import { fullDate, number, shortDate } from '../../shared/format';
import { savedViewHref, useSavedViews } from '../../shared/savedViews';
import { Failure } from '../../shared/ui';
import { DocShelf } from './DocShelf';
import { findShelfDocs, shelfCount, shelfKey, useListPosition } from './groups';
import type { DocLocation, DocSection } from './groups';

export function ShelfHome({ index, sections, repoRoot, location }: {
  index: DocShelves; sections: DocSection[]; repoRoot: string; location: DocLocation;
}) {
  const [text, setText] = useState(location.q ?? '');
  const [touched, setTouched] = useState(!!location.q);
  const [settledOnly, setSettledOnly] = useState(location.maturity === 'settled');
  const maturity = settledOnly ? 'settled' : null;
  const term = text.trim();
  const search = useRead('docs', touched ? [] : null);
  const docs = search.resource.state === 'ready' ? search.resource.data.docs : null;
  const results = useMemo(() => term && docs ? findShelfDocs(docs, term, settledOnly) : null, [docs, term, settledOnly]);
  useListPosition(repoRoot, href('docs', { q: term, maturity }), !term || results !== null);
  const { views } = useSavedViews(repoRoot);
  const saved = views.filter(view => view.target === 'docs');
  const categories = sections.filter(node => node.scope?.scope === 'category' && shelfCount(node.counts) > 0);
  const uncategorized = shelfCount(index.uncategorized);
  const searching = !!term && (results !== null || search.resource.state === 'error');
  const content = useRef<HTMLDivElement>(null);
  useSwitchMotion(content, searching ? settledOnly ? 'settled' : 'search' : 'home');
  return <>
    <PageHeading title="文件書架" name={`${number.format(shelfCount(index.counts))} 份文件`} />
    <div className="doc-home-tools">
      <form className="doc-search" role="search" aria-label="搜尋文件書架" onSubmit={event => {
        event.preventDefault();
        if (results?.[0]) window.location.hash = href('docs', { path: results[0].path, q: term, maturity });
      }}>
        <Search size={19} aria-hidden="true" />
        <input type="search" aria-label="搜尋文件" value={text} placeholder="搜尋文件標題、檔名或摘要…" onFocus={() => setTouched(true)}
          onChange={event => { setTouched(true); setText(event.target.value); }} />
        {term && <button type="button" className="icon-button" aria-label="清除搜尋" onClick={event => {
          setText(''); event.currentTarget.form?.querySelector('input')?.focus();
        }}><X size={16} aria-hidden="true" /></button>}
      </form>
      <a className="doc-home-all" href={href('docs', { all: 1 })}>瀏覽全部文件<ArrowRight size={16} aria-hidden="true" /></a>
    </div>
    <div ref={content}>{searching ? <section className="doc-search-results" aria-label="搜尋結果">
      <div className="doc-list-heading"><h2 className="doc-section-label">搜尋結果{results && <small role="status">{number.format(results.length)} 份</small>}</h2>
        <label className="doc-only-settled"><input type="checkbox" checked={settledOnly} onChange={event => setSettledOnly(event.target.checked)} />只看定案</label></div>
      {search.resource.state === 'error' ? <Failure error={search.resource.error} retry={search.retry} />
        : results?.length ? <DocShelf docs={results} {...location} maturity={maturity} q={term} list />
          : <Empty title={settledOnly ? '找不到相符的定案文件' : '找不到相符的文件'}>{settledOnly ? '取消「只看定案」也能查其他文件。' : '可試試文件名稱的一部分。'}</Empty>}
    </section> : <>
    <div className="doc-shelf-top">
      <section className="doc-current" aria-label="目前可採用的定案文件">
        <div className="doc-current-heading"><h2 className="doc-section-label"><BookOpen size={17} aria-hidden="true" />目前可採用</h2>
          <a href={href('docs', { all: 1, maturity: 'settled' })}>只看定案 <span>{number.format(index.counts.settled)} 份</span><ArrowRight size={14} /></a></div>
        {index.current?.length ? <ul>{index.current.map(doc => <li key={doc.path}><a className="select-row" data-doc-path={doc.path} title={doc.path} href={href('docs', { path: doc.path, all: 1, maturity: 'settled' })}>
          <span>{doc.title}</span><ChevronRight size={15} aria-hidden="true" /></a></li>)}</ul> : <p className="doc-empty-note">{index.counts.settled ? '從「只看定案」查看已定案的文件。' : '還沒有定案文件。'}</p>}
      </section>
      <section aria-label="最近更新"><h2 className="doc-section-label"><Clock3 size={16} aria-hidden="true" />最近更新</h2>
        {index.recent.length ? <ul className="doc-recent">{index.recent.map(doc => <li key={doc.path}>
          <a data-doc-path={doc.path} href={href('docs', { path: doc.path })} title={doc.path}><span>{doc.title}</span>
            <time dateTime={doc.mtime} title={fullDate.format(new Date(doc.mtime))}>{shortDate.format(new Date(doc.mtime))}</time></a>
        </li>)}</ul> : <p className="doc-empty-note">目前沒有收錄的 Markdown 文件。</p>}
      </section>
      {!!saved.length && <nav aria-label="文件已存篩選"><h2 className="doc-section-label"><Bookmark size={16} aria-hidden="true" />已存篩選</h2>
        <ul className="doc-saved-links">{saved.map(view => <li key={view.id}><a href={savedViewHref(view)}>{view.name}<ChevronRight size={13} aria-hidden="true" /></a></li>)}</ul>
      </nav>}
    </div>
    {categories.length > 0 && <section aria-label="分類書架" className="doc-shelf-collection"><h2 className="doc-section-label"><LibraryBig size={17} aria-hidden="true" />依類別瀏覽</h2>
      <ul className="atlas-cards doc-bookcases">{categories.map(group => <li key={group.id}>
        <a className="atlas-card doc-bookcase" href={href('docs', { shelf: shelfKey('', group.id) })}>
          <div><BookOpen className="doc-bookcase-mark" size={20} strokeWidth={1.5} aria-hidden="true" />
            <span className="doc-bookcase-count">{number.format(shelfCount(group.counts))} 份</span></div>
          <h3>{group.label}</h3>{group.latest && <p title={group.latest}>最近更新：{group.latest}</p>}
        </a></li>)}</ul></section>}
    {uncategorized > 0 && <a className="doc-uncategorized-link" href={href('docs', { shelf: 'uncategorized' })}><FolderOpen size={17} aria-hidden="true" />
      未分類與分類建議 <small>{number.format(uncategorized)} 份</small><ChevronRight size={15} aria-hidden="true" /></a>}
    </>}</div>
  </>;
}
