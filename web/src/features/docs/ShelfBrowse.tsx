import { t, number } from '../../i18n';
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, ChevronLeft, ChevronRight, Folder, LayoutGrid, List, SearchX, SlidersHorizontal } from 'lucide-react';
import type { DocPage, DocScope, DocShelves, Meta, Taxonomy } from '@contract';
import { api, UserFacingError } from '../../api';
import { errorMessage, useHeld, useRead } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { ArrowLink, Button, Empty, PageHeading, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { maturityKeys, maturityLabels } from '../../shared/documentMaturity';
import { folderKeys } from '../../shared/folderKeys';
import { JudgeEntryButton } from '../../shared/JudgeEntryButton';
import { useSavedViewControls } from '../../shared/SaveViewDialog';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { Failure } from '../../shared/ui';
import { DocShelf } from './DocShelf';
import { DocDirectoryPreview, useDocDirectoryPreview } from './DocDirectoryPreview';
import { docPageQuery, docPageSize, shelfCount, shelfKey, shelfSection, useListPosition } from './groups';
import type { DocLocation, DocSection } from './groups';

export function DocPagination({ total, location, path }: { total: number; location: DocLocation; path?: string }) {
  const current = location.page ?? 1, last = Math.ceil(total / docPageSize);
  if (last <= 1) return null;
  return <nav className="doc-pagination" aria-label={t.docs.pagination}>
    {current > 1 && <a className="button quiet" href={href('docs', { ...location, path, page: current > 2 ? current - 1 : null })}><ChevronLeft size={16} />{t.common.previous}</a>}
    <span>{t.docs.page(current, last)}</span>
    {current < last && <a className="button quiet" href={href('docs', { ...location, path, page: current + 1 })}>{t.common.next}<ChevronRight size={16} /></a>}
  </nav>;
}

function AcceptGroup({ id, data, location, disabled, onNotice }: { id: string; data: DocPage; location: DocLocation;
  disabled: string | null; onNotice: (text: string, undoable?: boolean) => void }) {
  const [busy, setBusy] = useState(false), inFlight = useRef(false);
  async function accept() {
    if (disabled || inFlight.current) return;
    inFlight.current = true; setBusy(true);
    try {
      const batch = await api.docSuggestionPaths(id, location.maturity ?? undefined);
      if (batch.revision !== data.revision || batch.paths.length !== data.total) throw new UserFacingError(t.docs.batchChanged);
      const { item } = await api.acceptSuggestions(batch.paths, batch.revision);
      onNotice(t.docs.batchAccepted(item.accepted.length, item.skipped.length), item.accepted.length > 0);
    } catch (error) { onNotice(errorMessage(error), false); }
    finally { inFlight.current = false; setBusy(false); }
  }
  return <Button className="primary" disabled={!!disabled || busy} title={disabled ?? undefined} onClick={() => void accept()}>
    {busy ? t.docs.accepting : t.docs.acceptBatch(data.total)}</Button>;
}

export function ShelfBrowse({ sections, index, location, params, meta, taxonomy, accessIssue, onNotice }: { sections: DocSection[];
  index: DocShelves; location: DocLocation; params: URLSearchParams; meta: Meta; taxonomy: Taxonomy | null; accessIssue: string | null; onNotice: (s: string, undoable?: boolean) => void }) {
  const { shelf, maturity, view } = location;
  const selected = shelfSection(sections, shelf);
  const scope: DocScope | undefined = shelf ? selected?.scope : { scope: 'all' };
  const page = useRead('docPage', scope ? [docPageQuery(scope, location)] : null);
  const sectionKey = `${shelf}:${maturity ?? ''}`;
  const requestedPage = location.page ?? 1;
  const last = page.resource.state === 'ready' ? Math.max(1, Math.ceil(page.resource.data.total / docPageSize)) : null;
  const lastHref = last !== null && requestedPage > last ? href('docs', { ...location, page: last > 1 ? last : null }) : null;
  const actual = lastHref ? { state: 'loading' as const } : page.resource;
  const held = useHeld(actual.state === 'ready' ? { state: 'ready', data: { page: requestedPage, sectionKey, value: actual.data } } : actual);
  const shown = held.state === 'ready' && held.data.sectionKey === sectionKey ? held.data : null;
  const data = shown?.value;
  const current = shown?.page ?? requestedPage;
  const shownLocation = { ...location, page: current > 1 ? current : undefined };
  const counts = selected?.counts ?? (!shelf ? index.counts : null);
  const [compact, setCompact] = useState(() => localStorage.getItem('repograph.docs.layout') !== 'cards');
  function chooseLayout(list: boolean) {
    setCompact(list); localStorage.setItem('repograph.docs.layout', list ? 'list' : 'cards');
  }
  useEffect(() => { if (lastHref) window.location.replace(lastHref); }, [lastHref]);
  useListPosition(meta.repo_root, href('docs', location), !scope || (page.resource.state === 'ready' && !lastHref));
  const shelfParts = shelf ? shelf.split('/') : [];
  const ancestors = shelfParts.slice(0, -1).map((_, i) => shelfParts.slice(0, i + 1).join('/'));
  const visibleChildren = selected?.children.filter(child => !maturity || shelfCount(child.counts, maturity) > 0) ?? [];
  const suggestion = scope?.scope === 'category' ? index.suggestions[scope.id] : null;
  const suggestedTotal = suggestion ? shelfCount(suggestion, maturity) : 0;
  const directLabel = scope?.scope === 'uncategorized' ? t.docs.uncategorizedDocs : selected?.children.length ? t.docs.thisLevelDocs : t.docs.documents;
  const children = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const preview = useDocDirectoryPreview(maturity, shelf, sections);
  const childOnly = visibleChildren.length > 0 && (!scope || (data?.total === 0 && held.state !== 'error'));
  const showingResults = scope ? !!data : !visibleChildren.length;
  useSwitchMotion(children, sectionKey);
  useSwitchMotion(results, showingResults ? `${sectionKey}:${current}:${compact}` : undefined);
  const filterId = useId();
  const savedViews = useSavedViewControls({
    repoRoot: meta.repo_root, target: 'docs', params, activeId: view,
    labels: { shelf: key => shelfSection(sections, key)?.label }, onNotice,
  });
  return <>
    <nav className="doc-breadcrumb" aria-label={t.docs.shelfLocation}><a href={href('docs')}>{t.docs.shelf}</a>
      {ancestors.map(key => <Fragment key={key}><ChevronRight size={14} /><a href={href('docs', { shelf: key, maturity })}>{shelfSection(sections, key)?.label ?? t.docs.parentLevel}</a></Fragment>)}
      <ChevronRight size={14} /><span aria-current="page">{selected?.label ?? (shelf ? t.docs.originalCategory : t.docs.allDocs)}</span></nav>
    <PageHeading title={selected?.label ?? (shelf ? t.docs.categoryNotFound : t.docs.allDocs)} name={counts ? t.docs.documentCount(shelfCount(counts, maturity)) : ''}
      tools={<JudgeEntryButton meta={meta} scope="docs" taxonomy={taxonomy} />} />
    {counts && <div className="doc-filter-bar">
      <SlidingSelection look="chip" className="filter-options" role="group" aria-label={t.docs.filterMaturity}>
        <button type="button" aria-pressed={!maturity}
          onClick={() => { window.location.hash = href('docs', { shelf, all: shelf ? undefined : 1 }); }}>{t.common.all}</button>
        {maturityKeys.map(key => <button type="button" key={key} aria-pressed={maturity === key} data-empty={counts[key] === 0 ? '' : undefined}
          onClick={() => { window.location.hash = href('docs', { shelf, all: shelf ? undefined : 1, maturity: maturity === key ? null : key }); }}>
          {maturityLabels[key]} <small>{number.format(counts[key])}</small></button>)}
      </SlidingSelection>
      {savedViews.picker}
      <button type="button" className="button quiet doc-filter-trigger" popoverTarget={filterId}>
        <SlidersHorizontal size={16} aria-hidden="true" />{t.docs.display}</button>
      <div className="doc-filter-menu" id={filterId} popover="auto" aria-label={t.docs.displayOptions}>
        <div className="doc-display-row"><span id={`${filterId}-layout`}>{t.docs.layout}</span>
          <SlidingSelection className="atlas-switch" role="group" aria-labelledby={`${filterId}-layout`}>
            <button type="button" onClick={() => chooseLayout(true)} aria-pressed={compact}><List size={16} aria-hidden="true" />{t.docs.list}</button>
            <button type="button" onClick={() => chooseLayout(false)} aria-pressed={!compact}><LayoutGrid size={16} aria-hidden="true" />{t.docs.cards}</button>
          </SlidingSelection>
        </div>
        {savedViews.saveAction}
      </div>
      {selected?.unit && <a className="doc-unit-link" href={href('units', selected.unit)}>{t.docs.viewUnitFiles}<ArrowUpRight size={14} /></a>}
      {scope?.scope === 'suggested' && data && data.total > 0 && <AcceptGroup id={scope.id} data={data} location={shownLocation}
        disabled={current !== requestedPage ? t.docs.waitNextPage : accessIssue} onNotice={onNotice} />}
    </div>}
    {savedViews.dialog}
    <div ref={visibleChildren.length || suggestedTotal ? children : undefined}>
    {visibleChildren.length > 0 && <section className="doc-subsection"><h2 className="doc-section-label">{scope?.scope === 'uncategorized' ? t.docs.categorySuggestions : t.docs.subcategories}</h2>
      <ul className="doc-subcategories" onKeyDown={folderKeys}>{visibleChildren.map(child => {
        const key = shelfKey(shelf, child.id);
        const count = shelfCount(child.counts, maturity);
        const latest = !maturity || count === shelfCount(child.counts) ? child.latest : undefined;
        const states = maturity ? [maturity] : maturityKeys.filter(state => child.counts[state] > 0);
        return <li key={child.id}><a href={href('docs', { shelf: key, maturity })}
          onPointerEnter={event => preview.enter({ group: child, key, anchor: event.currentTarget }, event)}
          onPointerLeave={() => preview.scheduleClose()}
          onFocus={event => { if (event.currentTarget.matches(':focus-visible')) preview.enter({ group: child, key, anchor: event.currentTarget }, { pointerType: 'mouse', buttons: 0 }); }}
          onBlur={() => preview.scheduleClose()} onClick={preview.dismiss}>
          <span className="doc-subcategory-meta"><Folder size={20} strokeWidth={1.5} aria-hidden="true" /><span>{t.docs.count(count)}</span></span>
          <strong className="doc-subcategory-name">{child.label}</strong>
          {latest && <span className="doc-subcategory-latest">{t.docs.recentValue(latest)}</span>}
          {states.length > 0 && <span className="doc-subcategory-states">{states.map(state => <span key={state}>
            {maturityLabels[state]}{!maturity && ` ${number.format(child.counts[state])}`}
          </span>)}</span>}
        </a></li>;
      })}</ul></section>}
    {scope?.scope === 'category' && suggestedTotal > 0 && <a className="doc-group-link" href={href('docs', { shelf: shelfKey('uncategorized', `suggested:${scope.id}`), maturity })}>
      {t.docs.viewSuggested(suggestedTotal)}<ArrowUpRight size={14} /></a>}
    <DocDirectoryPreview controller={preview} maturity={maturity} containerRef={children} />
    </div>
    {!childOnly && <section aria-label={scope ? directLabel : undefined}>
      {scope && <div className="doc-list-heading"><h2 className="doc-section-label">{directLabel}{data && <small>{t.docs.browseCount((current - 1) * docPageSize + 1, Math.min(current * docPageSize, data.total), data.total, data.total > docPageSize, !maturity && !!counts?.settled)}</small>}</h2></div>}
      <div ref={showingResults ? results : undefined}>{scope ?
        held.state === 'error' ? <Failure error={held.error} retry={page.retry} /> : !data ? <Skeleton variant={compact ? 'rows' : 'cards'} count={6} label={t.docs.loadingPage} />
        : data.total ? <DocShelf docs={data.docs} {...shownLocation} list={compact} />
        : scope.scope === 'suggested' ? <Empty page icon={BookOpen} title={t.docs.batchComplete} action={<ArrowLink to={href('docs', { shelf: 'uncategorized', maturity })}>{t.docs.viewOtherUnsorted}</ArrowLink>} />
        : <Empty page icon={maturity ? SearchX : BookOpen} title={maturity ? t.docs.noMaturityMatches : t.docs.noDocs}
          action={maturity && <ArrowLink to={href('docs', { shelf, all: shelf ? undefined : 1 })}>{t.docs.clearMaturity}</ArrowLink>} />
        : !visibleChildren.length && <Empty page icon={SearchX} title={selected ? t.docs.noMatchingDocs : t.docs.emptyCategory}
          action={maturity && selected ? <ArrowLink to={href('docs', { shelf })}>{t.docs.clearMaturity}</ArrowLink> : <ArrowLink to={href('docs')}>{t.docs.backShelf}</ArrowLink>} />}</div>
      {!!data?.total && <DocPagination total={data.total} location={shownLocation} />}
    </section>}
  </>;
}
