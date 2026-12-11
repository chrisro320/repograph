import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import { ArrowLeft, ArrowUpRight, ChevronLeft, ChevronRight, CircleAlert, FolderTree, List } from 'lucide-react';
import type { DocSummary, Meta } from '@contract';
import { api, loadRead } from '../../api';
import { errorMessage, useHeld, useRead } from '../../api/hooks';
import { href, parseHash } from '../../routes';
import { useSwitchMotion } from '../../design/motion';
import { Button, Empty, PageHeading, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { number } from '../../shared/format';
import { accessIssue as getAccessIssue } from '../../shared/AccessNote';
import { AtlasDirectory } from '../../shared/AtlasDirectory';
import { DocumentRows } from '../../shared/DocumentRows';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import { Failure } from '../../shared/ui';
import { useHoverIntent } from '../../shared/hoverIntent';
import { useVisit } from '../../shared/recentVisits';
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
import { adjacentDocPages, directorySections, docPageQuery, docPageSize, isDocHome, readDocLocation, rememberReading, shelfCount, shelfSection, useDocSearch } from './groups';
import type { DocLocation } from './groups';
import './docs.css';

const mediaLink = /\.(png|jpe?g|webp|gif|bmp|tga|svg|avif|glb|gltf|fbx|obj|blend|mp4|webm|mov|m4v|wav|mp3|ogg|flac|m4a)$/i;
const hoverSignal = new AbortController().signal;

function Reader({ doc, location, categories, accessIssue, readOnly, askable, undoing, onSaved, onNotice }: DocControlsProps & {
  location: DocLocation; readOnly: boolean; askable: boolean; undoing: boolean; onNotice: (notice: DriftNotice) => void;
}) {
  const annotations = useMemo(() => docAnnotations(doc), [doc]);
  const documentHref = useCallback((path: string, heading: string, directory: boolean) =>
    !directory && /\.(md|markdown)$/i.test(path) ? href('docs', { ...location, path, heading })
      : !directory && mediaLink.test(path) ? href('assets', { path }) : href('tree', { path, heading }), [location]);
  const heading = doc.headings.find(item => item.level === 1);
  return <article className="doc-reader" aria-label={doc.title} data-title-in-header={heading?.text === doc.title || undefined}>
    <div className="doc-masthead">
      <PageHeading title={doc.title} name={doc.path} tools={
        <a className="button quiet doc-file" href={href('tree', { path: doc.path })} title={doc.path}><FolderTree size={16} aria-hidden="true" />查看位置<ArrowUpRight size={14} aria-hidden="true" /></a>
      } />
      {doc.unit && <a className="doc-unit-link" href={href('units', { type: doc.unit.type, id: doc.unit.id })}>{doc.unit.title}<ArrowUpRight size={14} aria-hidden="true" /></a>}
      <DocControls doc={doc} categories={categories} accessIssue={accessIssue} onSaved={onSaved} />
    </div>
    {doc.replaced_by && <aside className="doc-relation" aria-label="目前採用的文件">
      <strong>這份文件已有新版</strong>
      <a href={href('docs', { path: doc.replaced_by.path })}>{doc.replaced_by.title}<ArrowUpRight size={16} /></a>
    </aside>}
    {!!doc.replaces?.length && <aside className="doc-relation" aria-label="被取代的文件"><strong>這份文件取代了</strong>
      {doc.replaces.map(old => <a key={old.path} href={href('docs', { path: old.path })}>{old.title}<ArrowUpRight size={16} /></a>)}</aside>}
    <DocDriftBanner path={doc.path} writable={!readOnly} canDismiss={!accessIssue} askable={askable} undoing={undoing} onNotice={onNotice} />
    {/\S/.test(doc.markdown) ? <MarkdownPreview path={doc.path} text={doc.markdown} linkHref={documentHref} annotations={annotations} />
      : <Empty title="這份文件沒有內文" />}
  </article>;
}

function ReaderSwitch({ docs, total, location, path, onClick }: { docs: DocSummary[] | undefined; total: number; location: DocLocation; path: string;
  onClick: (event: MouseEvent<HTMLElement>) => void }) {
  const [open, setOpen] = useState(false);
  const linkParams = { page: location.page, all: location.all, q: location.q };
  const list = useRef<HTMLDivElement>(null);
  const page = !location.q && docs ? location.page ?? 1 : undefined;
  useSwitchMotion(list, page, page);
  return <details className="doc-switch" onClick={onClick} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><ChevronRight size={16} aria-hidden="true" /><strong>{location.q ? '同一批搜尋結果' : '切換文件'}</strong><small>{number.format(total)} 份</small></summary>
    {open && <><div ref={docs ? list : undefined}>
      {docs?.length ? <nav aria-label="切換文件"><DocumentRows compact docs={docs} {...location}
        linkParams={linkParams} currentPath={path} /></nav> : <p className="doc-note">這份清單裡沒有其他文件。</p>}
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
  const directoryStatus = failed?.resource.state === 'error' ? <Failure error={failed.resource.error} retry={failed.retry} /> : <Skeleton variant="tree" label="讀取文件索引…" />;
  const indexStatus = failed?.resource.state === 'error' ? <Failure error={failed.resource.error} retry={failed.retry} /> : <Skeleton variant="cards" count={6} label="讀取文件索引…" />;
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
  const shownPosition = shownPath === path ? position : readingList?.findIndex(item => item.path === shownPath) ?? -1;
  const order = shownPosition < 0 ? undefined : shownPosition + (q ? 0 : (pageNumber - 1) * docPageSize);
  const shownContent = shownPath ? `doc:${shownPath}` : !path && index && sections ? home ? `home:${q ?? ''}` : 'browse' : undefined;
  const listHref = href('docs', location);
  useLayoutEffect(() => {
    if (path && shownPath === path) scrollToLocation();
  }, [path, shownPath, scrollToLocation]);
  useLayoutEffect(() => {
    if (shownPath && shownPath === path) rememberReading(meta.repo_root, listHref, shownPath);
  }, [meta.repo_root, listHref, shownPath, path]);
  useSwitchMotion(content, shownContent, order);
  useSwitchMotion(outline, shownPath, order);
  function followCurrent(event: MouseEvent<HTMLElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !(event.target instanceof Element)) return;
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
    <section className="work-main docs-page" ref={main} onClick={followCurrent}>
      {path && <nav className="doc-reading-bar" aria-label="閱讀導覽"><a href={listHref}><ArrowLeft size={16} aria-hidden="true" />{q ? '返回搜尋結果' : selected?.label ?? (home ? '文件書架' : '全部文件')}</a>
          <div className="doc-reading-actions">
            {previous && <a href={readingHref(previous)} title={previous.doc.title}><ChevronLeft size={16} aria-hidden="true" />上一篇</a>}
            {next && <a href={readingHref(next)} title={next.doc.title}>下一篇<ChevronRight size={16} aria-hidden="true" /></a>}
            <Button className="quiet doc-mobile-nav" onClick={() => {
              panelStart.current?.scrollIntoView({ block: 'start' }); panelStart.current?.focus({ preventScroll: true });
            }}><List size={16} aria-hidden="true" />章節導覽</Button>
        </div></nav>}
      <div ref={shownContent ? content : undefined}>{path ?
        shown ? <Reader key={shown.doc.path} doc={shown.doc} categories={categories} location={shown.location} accessIssue={accessIssue}
          readOnly={meta.read_only} askable={meta.assistants.length > 0} undoing={undoing} onNotice={setNotice}
          onSaved={text => void saveReceipt(shown.doc.path, text)} /> : <><PageHeading name="文件閱覽" title={path.split('/').at(-1)} /><code className="panel-path">{path}</code>
          {held.state === 'error' ? <Failure error={held.error} retry={detail.retry} /> : <Skeleton variant="article" label="讀取文件內文…" />}</>
        : !index || !sections ? <><PageHeading title="文件書架" name={failed ? '無法讀取文件索引' : '讀取文件索引中'} />{indexStatus}</> : home ? <ShelfHome key={q ?? ''} index={index} sections={sections} repoRoot={meta.repo_root} location={location} meta={meta} taxonomy={taxonomy} />
        : <ShelfBrowse sections={sections} index={index} location={location} params={params} meta={meta} taxonomy={taxonomy} accessIssue={accessIssue} onNotice={onNotice} />}</div>
    </section>
    {path && <Panel label="文件與章節導覽" className="docs-panel"><div ref={panelStart} className="doc-panel-start" tabIndex={-1}>
      <PanelHeading kicker="閱讀工具">閱讀導覽</PanelHeading></div>
        <ReaderSwitch docs={readingList} total={readingTotal} location={location} path={path} onClick={followCurrent} />
        <div ref={shown ? outline : undefined}>
          {broken.length > 0 && <details className="doc-issues"><summary><CircleAlert size={16} aria-hidden="true" /><strong>{number.format(broken.length)} 處斷鏈</strong></summary>
            <ul>{broken.map(ref => <li key={`${ref.line}:${ref.col}:${ref.kind}`}><a href={href('tree', { path: ref.from, line: ref.line })}>
              <span>第 {ref.line} 行</span><code>{ref.raw}</code></a></li>)}</ul></details>}
          <div className="doc-outline-heading"><h3>本頁目錄</h3>{doc && <small>{number.format(doc.headings.length)} 個標題</small>}</div>
          {held.state === 'error' ? <p className="doc-note">無法讀取目錄。</p> : !shown ? <Skeleton variant="inline" count={5} label="讀取章節…" />
            : !shown.doc.headings.length ? <p className="doc-note">這份文件沒有章節標題。</p> : <SlidingSelection as="nav" aria-label="本頁目錄" onClick={followCurrent} options=".select-row">
              <ol className="doc-outline">{shown.doc.headings.map(h => <li key={h.line} style={{ '--doc-depth': h.level - 1 } as CSSProperties}>
                <a className="select-row" href={href('docs', { ...shown.location, path: shown.doc.path, heading: h.slug })} aria-current={shown.heading === h.slug ? 'location' : undefined}>{h.text}</a></li>)}</ol></SlidingSelection>}
        </div>
    </Panel>}
    </div>
    <UndoBar notice={notice} canUndo={!meta.read_only && (!!notice?.batch || !accessIssue)} canJudge={false} undoing={undoing} onUndo={() => void undo()} onDismiss={() => setNotice(null)} />
  </div>;
}
