import { number, t } from '../../i18n';
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, CircleAlert, FolderTree, List } from 'lucide-react';
import type { DocSummary, Meta } from '@contract';
import { api, loadRead } from '../../api';
import { errorMessage, useHeld, useRead } from '../../api/hooks';
import { href, parseHash } from '../../routes';
import { useSwitchMotion } from '../../design/motion';
import { Button, Empty, PageHeading, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { accessIssue as getAccessIssue } from '../../shared/AccessNote';
import { AtlasDirectory } from '../../shared/AtlasDirectory';
import { DocumentRows } from '../../shared/DocumentRows';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import { RefSection } from '../../shared/RefSection';
import { referenceGroup } from '../../shared/referenceGroups';
import { Failure } from '../../shared/ui';
import { useHoverIntent } from '../../shared/hoverIntent';
import { useVisit } from '../../shared/recentVisits';
import { SourceContext, SourceLink } from '../../shared/SourceLink';
import { plainClick } from '../../shared/sourceHistory';
import { UndoBar } from '../../shared/UndoBar';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { docAnnotations } from './annotations';
import { DocControls } from './DocControls';
import type { DocControlsProps } from './DocControls';
import { DocDriftBanner } from './DocDriftBanner';
import type { DriftNotice } from './DocDriftBanner';
import { DocDirectory } from './DocDirectory';
import { prepareDocs } from './docsPreparation';
import { DocPagination, ShelfBrowse } from './ShelfBrowse';
import { ShelfHome } from './ShelfHome';
import { adjacentDocPages, directorySections, docPageQuery, isDocHome, readDocLocation, rememberReading, shelfCount, shelfSection, useDocSearch } from './groups';
import type { DocLocation } from './groups';
import './docs.css';

const mediaLink = /\.(png|jpe?g|webp|gif|bmp|tga|svg|avif|glb|gltf|fbx|obj|blend|mp4|webm|mov|m4v|wav|mp3|ogg|flac|m4a)$/i;
const hoverSignal = new AbortController().signal;

function Reader({ doc, location, categories, accessIssue, readOnly, askable, undoing, onSaved, onNotice }: DocControlsProps & {
  location: DocLocation; readOnly: boolean; askable: boolean; undoing: boolean; onNotice: (notice: DriftNotice) => void;
}) {
  const annotations = useMemo(() => docAnnotations(doc), [doc]);
  const sources = useMemo(() => doc.inbound.filter(ref => ref.from !== doc.path), [doc]);
  const documentHref = useCallback((path: string, heading: string, directory: boolean) =>
    !directory && /\.(md|markdown)$/i.test(path) ? href('docs', { ...location, path, heading })
      : !directory && mediaLink.test(path) ? href('assets', { path }) : href('tree', { path, heading }), [location]);
  const heading = doc.headings.find(item => item.level === 1);
  return <article className="doc-reader" data-file-path={doc.path} aria-label={doc.title} data-title-in-header={heading?.text === doc.title || undefined}>
    <div className="doc-masthead">
      <PageHeading title={doc.title} name={doc.path} tools={
        <a className="button quiet doc-file" href={href('tree', { path: doc.path })} title={doc.path}><FolderTree size={16} aria-hidden="true" />{t.docs.viewLocation}<ArrowUpRight size={14} aria-hidden="true" /></a>
      } />
      {doc.unit && <a className="doc-unit-link" href={href('units', { type: doc.unit.type, id: doc.unit.id })}>{doc.unit.title}<ArrowUpRight size={14} aria-hidden="true" /></a>}
      <DocControls doc={doc} categories={categories} accessIssue={accessIssue} onSaved={onSaved} />
    </div>
    {!!doc.replaces?.length && <aside className="doc-relation" aria-label={t.docs.replacedDocs}><strong>{t.docs.replaces}</strong>
      {doc.replaces.map(old => <a key={old.path} href={href('docs', { path: old.path })}>{old.title}<ArrowUpRight size={16} /></a>)}</aside>}
    <DocDriftBanner path={doc.path} writable={!readOnly} canDismiss={!accessIssue} askable={askable} undoing={undoing} onNotice={onNotice} />
    {/\S/.test(doc.markdown) ? <MarkdownPreview path={doc.path} text={doc.markdown} linkHref={documentHref} annotations={annotations} />
      : <Empty title={t.docs.emptyBody} />}
    {sources.length > 0 && <details className="doc-sources">
      <summary>{t.tree.usedBy} <span>{number.format(sources.filter(ref => referenceGroup(ref) === 'exact').length)}</span></summary>
      <RefSection direction="inbound" refs={sources} />
    </details>}
  </article>;
}

function ReaderSwitch({ docs, total, location, path, onClick }: { docs: DocSummary[] | undefined; total: number; location: DocLocation; path: string;
  onClick: (event: MouseEvent<HTMLElement>) => void }) {
  const [open, setOpen] = useState(false);
  const linkParams = { page: location.page, all: location.all, q: location.q };
  const list = useRef<HTMLDivElement>(null);
  const page = !location.q && docs ? location.page ?? 1 : undefined;
  useSwitchMotion(list, page);
  return <details className="doc-switch" onClick={onClick} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><ChevronRight size={16} aria-hidden="true" /><strong>{location.q ? t.docs.sameResults : t.docs.switchDoc}</strong><small>{t.docs.count(total)}</small></summary>
    {open && <><div ref={docs ? list : undefined}>
      {docs?.length ? <nav aria-label={t.docs.switchDoc}><DocumentRows compact docs={docs} {...location}
        linkParams={linkParams} currentPath={path} /></nav> : <p className="doc-note">{t.docs.noOtherDocs}</p>}
    </div>{!!docs?.length && !location.q && <DocPagination total={total} location={location} path={path} />}</>}
  </details>;
}

export default function Docs({ params, meta, directoryOpen }: { params: URLSearchParams; meta: Meta; directoryOpen: boolean }) {
  useHoverIntent('a[data-doc-path]', element => {
    const { params } = parseHash(element.getAttribute('href')!);
    void prepareDocs(params, meta.repo_root, hoverSignal);
  });
  const path = params.get('path') ?? '';
  const heading = params.get('heading') ?? '';
  const location = useMemo(() => readDocLocation(params), [params]);
  const { maturity, shelf, q } = location;
  const home = isDocHome(location);
  const accessIssue = getAccessIssue(meta);
  const shelves = useRead('docShelves', []);
  const detail = useRead('doc', path ? [path] : null);
  const canJudgeDocs = !meta.read_only && meta.judging.classify;
  const categories = useRead('taxonomy', path || canJudgeDocs ? [] : null);
  const taxonomy = categories.resource.state === 'ready' ? categories.resource.data : null;
  const directory = useRead('units', []);
  const index = shelves.resource.state === 'ready' ? shelves.resource.data : null;
  const held = useHeld(!path ? { state: 'ready', data: null }
    : detail.resource.state === 'ready' ? { state: 'ready', data: { doc: detail.resource.data, location, heading } } : detail.resource);
  const shown = held.state === 'ready' ? held.data : null;
  const doc = shown?.doc;
  useVisit(doc?.path === path ? { kind: 'doc', id: path, title: doc.title } : null);
  const types = directory.resource.state === 'ready' ? directory.resource.data.types : null;
  const sections = useMemo(() => index && types ? directorySections(index, types) : null, [index, types]);
  const selected = sections ? shelfSection(sections, shelf) : undefined;
  const readerScope = shelf ? selected?.scope : { scope: 'all' as const };
  const readerPage = useRead('docPage', path && !q && readerScope ? [docPageQuery(readerScope, location)] : null);
  const searchResults = useDocSearch(!!(path && q), q ?? '', maturity === 'settled').results ?? undefined;
  const readingPage = readerPage.resource.state === 'ready' ? readerPage.resource.data : null;
  const readingList = q ? searchResults : readingPage?.docs;
  const readingTotal = q ? searchResults?.length ?? 0 : readingPage?.total ?? 0;
  const position = readingList?.findIndex(item => item.path === path) ?? -1;
  const pageNumber = location.page ?? 1;
  const edges = !q && readingPage ? adjacentDocPages(readingPage.docs.length, readingPage.total, position, pageNumber) : null;
  const earlierPage = useRead('docPage', edges?.earlier && readerScope ? [docPageQuery(readerScope, { ...location, page: edges.earlier })] : null);
  const laterPage = useRead('docPage', edges?.later && readerScope ? [docPageQuery(readerScope, { ...location, page: edges.later })] : null);
  const earlierDoc = edges?.earlier && earlierPage.resource.state === 'ready' ? earlierPage.resource.data.docs.at(-1) : undefined;
  const laterDoc = edges?.later && laterPage.resource.state === 'ready' ? laterPage.resource.data.docs[0] : undefined;
  const previous = position > 0 ? { doc: readingList![position - 1], page: pageNumber } : earlierDoc ? { doc: earlierDoc, page: pageNumber - 1 } : undefined;
  const next = position >= 0 && readingList![position + 1] ? { doc: readingList![position + 1], page: pageNumber } : laterDoc ? { doc: laterDoc, page: pageNumber + 1 } : undefined;
  const readingHref = (target: { doc: DocSummary; page: number }) => href('docs', { ...location, page: target.page > 1 ? target.page : null, path: target.doc.path });

  const [notice, setNotice] = useState<DriftNotice | null>(null);
  const [undoing, setUndoing] = useState(false);
  const undoPending = useRef(false);
  const advanceFocus = useRef('');
  const onNotice = (message: string, undoable = false) => setNotice({ message, undoable });
  async function undo() {
    if (undoPending.current) return;
    undoPending.current = true;
    setUndoing(true);
    try {
      if (notice?.batch) await api.undoChange(notice.batch);
      else await api.undo();
      setNotice(null);
    }
    catch (error) { setNotice({ message: errorMessage(error), tone: 'error', undoable: false }); }
    finally { undoPending.current = false; setUndoing(false); }
  }
  async function saveReceipt(savedPath: string, message: string) {
    onNotice(message, true);
    if (savedPath !== path || position < 0 || q || !readerScope || (!maturity && (readerScope.scope === 'all' || readerScope.scope === 'unit'))) return;
    const from = window.location.hash;
    const active = parseHash(from);
    if (active.view !== 'docs' || active.params.get('path') !== path || (active.params.get('shelf') ?? '') !== shelf) return;
    let destination = location;
    const updated = await loadRead('docPage', [docPageQuery(readerScope, location)]).catch(() => null);
    if (!updated || updated.docs.some(item => item.path === path)) return;
    let nextPath: string | undefined = (updated.docs[position] ?? updated.docs.at(-1))?.path;
    if (!nextPath && updated.total && location.page) {
      destination = { ...location, page: location.page - 1 };
      const earlier = await loadRead('docPage', [docPageQuery(readerScope, destination)]).catch(() => null);
      nextPath = earlier?.docs.at(-1)?.path;
    }
    if (nextPath && window.location.hash === from) {
      advanceFocus.current = nextPath;
      window.location.hash = href('docs', { ...destination, page: destination.page === 1 ? undefined : destination.page, path: nextPath });
    }
  }
  const failed = [shelves, directory].find(query => query.resource.state === 'error');
  const directoryStatus = failed?.resource.state === 'error' ? <Failure error={failed.resource.error} retry={failed.retry} /> : <Skeleton variant="tree" label={t.docs.loadingIndex} />;
  const indexStatus = failed?.resource.state === 'error' ? <Failure error={failed.resource.error} retry={failed.retry} /> : <Skeleton variant="cards" count={6} label={t.docs.loadingIndex} />;
  const broken = useMemo(() => doc?.links.filter(ref => ref.from === doc.path && ref.broken) ?? [], [doc]);
  const main = useRef<HTMLElement>(null);
  const panelStart = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const outline = useRef<HTMLDivElement>(null);
  const scrollToLocation = useCallback(() => {
    const root = main.current;
    if (!root) return;
    const anchor = heading ? root.querySelector<HTMLElement>(`#doc-heading-${CSS.escape(heading)}`) ?? root.querySelector<HTMLElement>(`#${CSS.escape(heading)}`) : null;
    const target = anchor?.getClientRects().length ? anchor : root.querySelector<HTMLElement>('.doc-reader .page-heading h1');
    (heading ? target ?? root : root).scrollIntoView({ block: 'start', inline: 'nearest' });
    if (heading || advanceFocus.current === path) {
      if (target && !target.hasAttribute('tabindex')) target.tabIndex = -1;
      target?.focus({ preventScroll: true });
      advanceFocus.current = '';
    }
  }, [path, heading]);
  const shownPath = doc?.path;
  const shownContent = shownPath ? `doc:${shownPath}` : !path && index && sections ? home ? `home:${q ?? ''}` : 'browse' : undefined;
  const listHref = href('docs', location);
  const entry = useContext(SourceContext);
  useLayoutEffect(() => {
    if (path && shownPath === path && !entry?.place && parseHash(window.location.hash).params.get('path') === path) scrollToLocation();
  }, [path, shownPath, scrollToLocation]);
  useLayoutEffect(() => {
    if (shownPath && shownPath === path) rememberReading(meta.repo_root, listHref, shownPath);
  }, [meta.repo_root, listHref, shownPath, path]);
  useSwitchMotion(content, shownContent);
  useSwitchMotion(outline, shownPath);
  function followCurrent(event: MouseEvent<HTMLElement>) {
    if (!plainClick(event) || !(event.target instanceof Element)) return;
    if (path && shownPath === path && event.target.closest('a')?.getAttribute('href') === href('docs', { ...location, path, heading })) {
      event.preventDefault();
      scrollToLocation();
    }
  }

  return <div className="atlas-layout">
    <AtlasDirectory id="docs-directory" open={directoryOpen}>{sections && index
      ? <DocDirectory sections={sections} total={shelfCount(index.counts, maturity)} maturity={maturity} shelf={shelf} home={home} />
      : directoryStatus}</AtlasDirectory>
    <div className="atlas-workspace docs-workspace" data-reading={!!path || undefined}>
    <section className="work-main docs-page" ref={main} onClick={followCurrent}
      data-return-pending={!!path && detail.resource.state === 'loading' || undefined}>
      {path && <nav className="doc-reading-bar" aria-label={t.docs.readingNav}>
          <div className="doc-reading-actions doc-origins"><SourceLink parent={{ href: listHref, label: q ? t.docs.searchResults : selected?.label ?? (home ? t.docs.shelf : t.docs.allDocs) }} /></div>
          <div className="doc-reading-actions">
            {previous && <a href={readingHref(previous)} title={previous.doc.title}><ChevronLeft size={16} aria-hidden="true" />{t.docs.previousDoc}</a>}
            {next && <a href={readingHref(next)} title={next.doc.title}>{t.docs.nextDoc}<ChevronRight size={16} aria-hidden="true" /></a>}
            <Button className="quiet doc-mobile-nav" onClick={() => {
              panelStart.current?.scrollIntoView({ block: 'start' }); panelStart.current?.focus({ preventScroll: true });
            }}><List size={16} aria-hidden="true" />{t.docs.chapterNav}</Button>
        </div></nav>}
      <div ref={shownContent ? content : undefined}>{path ?
        shown ? <Reader key={shown.doc.path} doc={shown.doc} categories={categories} location={shown.location} accessIssue={accessIssue}
          readOnly={meta.read_only} askable={meta.assistants.length > 0} undoing={undoing} onNotice={setNotice}
          onSaved={text => void saveReceipt(shown.doc.path, text)} /> : <><PageHeading name={t.docs.docsPage} title={path.split('/').at(-1)} /><code className="panel-path">{path}</code>
          {held.state === 'error' ? <Failure error={held.error} retry={detail.retry} /> : <Skeleton variant="article" label={t.docs.loadingBody} />}</>
        : !index || !sections ? <><PageHeading title={t.docs.shelf} name={failed ? t.docs.indexFailed : t.docs.indexLoading} />{indexStatus}</> : home ? <ShelfHome key={q ?? ''} index={index} sections={sections} repoRoot={meta.repo_root} location={location} meta={meta} taxonomy={taxonomy} />
        : <ShelfBrowse sections={sections} index={index} location={location} params={params} meta={meta} taxonomy={taxonomy} accessIssue={accessIssue} onNotice={onNotice} />}</div>
    </section>
    {path && <Panel label={t.docs.docChapterNav} className="docs-panel"><div ref={panelStart} className="doc-panel-start" tabIndex={-1}>
      <PanelHeading kicker={t.docs.readingTools}>{t.docs.readingNav}</PanelHeading></div>
        <ReaderSwitch docs={readingList} total={readingTotal} location={location} path={path} onClick={followCurrent} />
        <div ref={shown ? outline : undefined}>
          {broken.length > 0 && <details className="doc-issues"><summary><CircleAlert size={16} aria-hidden="true" /><strong>{t.docs.brokenCount(broken.length)}</strong></summary>
            <ul>{broken.map(ref => <li key={`${ref.line}:${ref.col}:${ref.kind}`}><a href={href('tree', { path: ref.from, line: ref.line })}>
              <span>{t.docs.line(ref.line)}</span><code>{ref.raw}</code></a></li>)}</ul></details>}
          <div className="doc-outline-heading"><h3>{t.docs.outline}</h3>{doc && <small>{t.docs.headingCount(doc.headings.length)}</small>}</div>
          {held.state === 'error' ? <p className="doc-note">{t.docs.outlineFailed}</p> : !shown ? <Skeleton variant="inline" count={5} label={t.docs.loadingChapters} />
            : !shown.doc.headings.length ? <p className="doc-note">{t.docs.noHeadings}</p> : <SlidingSelection as="nav" aria-label={t.docs.outline} onClick={followCurrent} options=".select-row">
              <ol className="doc-outline">{shown.doc.headings.map(h => <li key={h.line} style={{ '--doc-depth': h.level - 1 } as CSSProperties}>
                <a className="select-row" href={href('docs', { ...shown.location, path: shown.doc.path, heading: h.slug })} aria-current={shown.heading === h.slug ? 'location' : undefined}>{h.text}</a></li>)}</ol></SlidingSelection>}
        </div>
    </Panel>}
    </div>
    <UndoBar notice={notice} canUndo={!meta.read_only && (!!notice?.batch || !accessIssue)} canJudge={false} undoing={undoing} onUndo={() => void undo()} onDismiss={() => setNotice(null)} />
  </div>;
}
