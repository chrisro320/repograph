import { t, fullDate, shortDate } from '../../i18n';
import { useContext, useRef, useState } from 'react';
import { ArrowRight, Bookmark, BookOpen, ChevronRight, Clock3, FolderOpen, LibraryBig, Search, X } from 'lucide-react';
import type { DocShelves, Meta, Taxonomy } from '@contract';
import { useSwitchMotion } from '../../design/motion';
import { Empty, PageHeading } from '../../design/ui';
import { href } from '../../routes';
import { SourceContext } from '../../shared/SourceLink';
import { savedViewHref, useSavedViews } from '../../shared/savedViews';
import { JudgeEntryButton } from '../../shared/JudgeEntryButton';
import { Failure } from '../../shared/ui';
import { DocShelf } from './DocShelf';
import { shelfCount, shelfKey, useDocSearch, useListPosition } from './groups';
import type { DocLocation, DocSection } from './groups';

export function ShelfHome({ index, sections, repoRoot, location, meta, taxonomy }: {
  index: DocShelves; sections: DocSection[]; repoRoot: string; location: DocLocation; meta: Meta; taxonomy: Taxonomy | null;
}) {
  const savedSearch = useContext(SourceContext)?.place?.shelf;
  const [text, setText] = useState(savedSearch?.text ?? location.q ?? '');
  const [touched, setTouched] = useState(!!text);
  const [settledOnly, setSettledOnly] = useState(savedSearch?.settled ?? location.maturity === 'settled');
  const maturity = settledOnly ? 'settled' : null;
  const term = text.trim();
  const search = useDocSearch(touched, term, settledOnly);
  const results = search.results;
  useListPosition(repoRoot, href('docs', { q: term, maturity }), !term || results !== null);
  const { views } = useSavedViews(repoRoot);
  const saved = views.filter(view => view.target === 'docs');
  const categories = sections.filter(node => node.scope?.scope === 'category' && shelfCount(node.counts) > 0);
  const uncategorized = shelfCount(index.uncategorized);
  const searching = !!term && (results !== null || search.error !== undefined);
  const content = useRef<HTMLDivElement>(null);
  useSwitchMotion(content, searching ? settledOnly ? 'settled' : 'search' : 'home');
  return <>
    <PageHeading title={t.docs.shelf} name={t.docs.documentCount(shelfCount(index.counts))}
      tools={<><a className="button quiet" href={href('docs', { all: 1 })}>{t.docs.allDocs}<ArrowRight size={16} aria-hidden="true" /></a>
        <JudgeEntryButton meta={meta} scope="docs" taxonomy={taxonomy} /></>} />
    <div className="doc-home-tools">
      <form className="doc-search" role="search" aria-label={t.docs.searchShelf} onSubmit={event => {
        event.preventDefault();
        if (results?.[0]) window.location.hash = href('docs', { path: results[0].path, q: term, maturity });
      }}>
        <Search size={20} aria-hidden="true" />
        <input type="search" aria-label={t.docs.searchDocs} value={text} placeholder={t.docs.searchPlaceholder} onFocus={() => setTouched(true)}
          onChange={event => { setTouched(true); setText(event.target.value); }} />
        {term && <button type="button" className="icon-button" aria-label={t.docs.clearSearch} onClick={event => {
          setText(''); event.currentTarget.form?.querySelector('input')?.focus();
        }}><X size={16} aria-hidden="true" /></button>}
      </form>
      {term && <label className="doc-only-settled"><input type="checkbox" checked={settledOnly} onChange={event => setSettledOnly(event.target.checked)} />{t.docs.settledOnly}</label>}
    </div>
    <div ref={content}>{searching ? <section className="doc-search-results" aria-label={t.docs.searchResults}>
      <div className="doc-list-heading"><h2 className="doc-section-label">{t.docs.searchResults}{results && <small role="status">{t.docs.count(results.length)}</small>}</h2></div>
      {search.error !== undefined ? <Failure error={search.error} retry={search.retry} />
        : results?.length ? <DocShelf docs={results} {...location} maturity={maturity} q={term} list />
          : <Empty title={settledOnly ? t.docs.noFinalMatches : t.docs.noMatches} />}
    </section> : <>
    <div className="doc-shelf-top">
      <section className="doc-current" aria-label={t.docs.currentFinal}>
        <div className="doc-current-heading"><h2 className="doc-section-label"><BookOpen size={16} aria-hidden="true" />{t.docs.current}</h2>
          <a href={href('docs', { all: 1, maturity: 'settled' })}>{t.docs.settledOnly} <small>{t.docs.count(index.counts.settled)}</small><ArrowRight size={14} /></a></div>
        {index.current?.length ? <ul>{index.current.map(doc => <li key={doc.path}><a className="select-row" data-doc-path={doc.path} href={href('docs', { path: doc.path, all: 1, maturity: 'settled' })}>
          <span>{doc.title}</span><ChevronRight size={16} aria-hidden="true" /></a></li>)}</ul> : <p className="doc-empty-note">{index.counts.settled ? t.docs.noCurrentFinal : t.docs.noFinal}</p>}
      </section>
      <section aria-label={t.docs.recent}><h2 className="doc-section-label"><Clock3 size={16} aria-hidden="true" />{t.docs.recent}</h2>
        {index.recent.length ? <ul className="doc-recent">{index.recent.map(doc => <li key={doc.path}>
          <a data-doc-path={doc.path} href={href('docs', { path: doc.path })}><span title={doc.title}>{doc.title}</span>
            <time dateTime={doc.mtime} title={fullDate.format(new Date(doc.mtime))}>{shortDate.format(new Date(doc.mtime))}</time></a>
        </li>)}</ul> : <p className="doc-empty-note">{t.docs.noMarkdown}</p>}
      </section>
      {!!saved.length && <nav aria-label={t.docs.savedDocFilters}><h2 className="doc-section-label"><Bookmark size={16} aria-hidden="true" />{t.docs.savedFilters}</h2>
        <ul className="doc-saved-links">{saved.map(view => <li key={view.id}><a href={savedViewHref(view)}>{view.name}<ChevronRight size={14} aria-hidden="true" /></a></li>)}</ul>
      </nav>}
    </div>
    {categories.length > 0 && <section aria-label={t.docs.categoryShelves} className="doc-shelf-collection"><h2 className="doc-section-label"><LibraryBig size={16} aria-hidden="true" />{t.docs.browseCategory}</h2>
      <ul className="atlas-cards doc-bookcases">{categories.map(group => <li key={group.id}>
        <a className="atlas-card doc-bookcase" href={href('docs', { shelf: shelfKey('', group.id) })}>
          <div><BookOpen className="doc-bookcase-mark" size={20} strokeWidth={1.5} aria-hidden="true" />
            <span className="doc-bookcase-count">{t.docs.count(shelfCount(group.counts))}</span></div>
          <h3>{group.label}</h3>{group.latest && <p title={t.docs.recentValue(group.latest)}>{t.docs.recentValue(group.latest)}</p>}
        </a></li>)}</ul></section>}
    {uncategorized > 0 && <a className="doc-uncategorized-link" href={href('docs', { shelf: 'uncategorized' })}><FolderOpen size={16} aria-hidden="true" />
      {t.docs.uncategorizedAndSuggestions} <small>{t.docs.count(uncategorized)}</small><ChevronRight size={16} aria-hidden="true" /></a>}
    </>}</div>
  </>;
}
