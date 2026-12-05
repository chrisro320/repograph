import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import { ArrowLeft, ArrowUpRight, ChevronRight, CircleAlert, FolderTree, List } from 'lucide-react';
import type { DocScope, Meta } from '@contract';
import { api } from '../../api';
import { errorMessage, useRead } from '../../api/hooks';
import { href } from '../../routes';
import { Button, Empty, Loading, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { number } from '../../shared/format';
import { AtlasDirectory } from '../../shared/AtlasDirectory';
import { DocumentRows, MaturityBadge } from '../../shared/DocumentRows';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import { Failure } from '../../shared/ui';
import { isUndoShortcut } from '../../shared/shortcuts';
import { docAnnotations } from './annotations';
import { DocControls } from './DocControls';
import type { DocControlsProps } from './DocControls';
import { DocDirectory } from './DocDirectory';
import { DocPagination, ShelfBrowse } from './ShelfBrowse';
import { ShelfHome } from './ShelfHome';
import { directorySections, readDocLocation, shelfCount, shelfSection, useListPosition } from './groups';
import type { DocLocation } from './groups';
import './docs.css';

function Reader({ doc, location, categories, accessIssue }: DocControlsProps & { location: DocLocation }) {
  const annotations = useMemo(() => docAnnotations(doc), [doc]);
  const { shelf, maturity, view, all, page } = location;
  const documentHref = useCallback((path: string, heading: string, directory: boolean) =>
    !directory && /\.(md|markdown)$/i.test(path) ? href('docs', { path, heading, maturity, shelf, view, page, all })
      : href('tree', { path, heading }), [maturity, shelf, view, page, all]);
  return <article className="doc-reader" aria-label={doc.title}>
    <header className="doc-masthead"><div className="doc-imprint"><div className="kicker">文件閱覽</div><MaturityBadge value={doc.maturity} />
      {doc.unit && <a className="doc-unit-link" href={href('units', { type: doc.unit.type, id: doc.unit.id })}>{doc.unit.title}<ArrowUpRight size={13} aria-hidden="true" /></a>}</div>
      <a className="doc-file" href={href('tree', { path: doc.path })} title="在專案結構開啟"><FolderTree size={15} aria-hidden="true" /><code>{doc.path}</code><ArrowUpRight size={13} aria-hidden="true" /></a>
      <DocControls doc={doc} categories={categories} accessIssue={accessIssue} /></header>
    {!doc.headings.some(h => h.level === 1 && h.text === doc.title) && <h1 className="doc-title">{doc.title}</h1>}
    {/\S/.test(doc.markdown) ? <MarkdownPreview path={doc.path} text={doc.markdown} linkHref={documentHref} annotations={annotations} />
      : <Empty title="這份文件沒有內文">可從文件索引切換到其他文件。</Empty>}
  </article>;
}

function ReaderSwitch({ scope, count, location, path, onClick }: { scope?: DocScope; count: number; location: DocLocation; path: string;
  onClick: (event: MouseEvent<HTMLElement>) => void }) {
  const [open, setOpen] = useState(false);
  const page = useRead('docPage', open && scope ? [{ ...scope, maturity: location.maturity ?? undefined, page: location.page ?? 1 }] : null);
  return <details className="doc-switch" onClick={onClick} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><ChevronRight size={15} aria-hidden="true" /><strong>切換文件</strong><small>{number.format(page.resource.state === 'ready' ? page.resource.data.total : count)} 份</small></summary>
    {open && (!scope ? <p className="doc-note">目前的篩選沒有其他文件。</p> : page.resource.state === 'error' ? <Failure error={page.resource.error} retry={page.retry} />
      : page.resource.state !== 'ready' ? <Loading>讀取文件…</Loading> : !page.resource.data.total ? <p className="doc-note">目前的篩選沒有其他文件。</p>
      : <><nav aria-label="切換文件"><DocumentRows compact docs={page.resource.data.docs} {...location}
        linkParams={{ page: location.page, all: location.all }} currentPath={path} /></nav>
        <DocPagination total={page.resource.data.total} location={location} path={path} /></>)}
  </details>;
}

export default function Docs({ params, meta, directoryOpen }: { params: URLSearchParams; meta: Meta; directoryOpen: boolean }) {
  const path = params.get('path') ?? '';
  const heading = params.get('heading') ?? '';
  const location = useMemo(() => readDocLocation(params), [params]);
  const { maturity, shelf } = location;
  const home = !shelf && !maturity && !location.all && !location.view;
  const accessIssue = meta.read_only ? '唯讀模式' : !meta.catalog_writable ? '圖錄無法寫入' : null;
  const shelves = useRead('docShelves', []);
  const detail = useRead('doc', path ? [path] : null);
  const categories = useRead('taxonomy', path ? [] : null);
  const directory = useRead('units', []);
  const index = shelves.resource.state === 'ready' ? shelves.resource.data : null;
  const doc = detail.resource.state === 'ready' ? detail.resource.data : null;
  const types = directory.resource.state === 'ready' ? directory.resource.data.types : null;
  const sections = useMemo(() => index && types ? directorySections(index, types) : null, [index, types]);
  const selected = sections ? shelfSection(sections, shelf) : undefined;
  const readerScope: DocScope | undefined = shelf ? selected?.scope : { scope: 'all' };
  const counts = readerScope?.scope === 'category' ? index?.categories.find(n => n.id === readerScope.id)?.direct
    : selected?.counts ?? (!shelf ? index?.counts : null);
  const visible = counts ? shelfCount(counts, maturity) : 0;
  useListPosition(meta.repo_root, href('docs'), !path && home && !!sections);
  const [viewReceipt, setViewReceipt] = useState('');
  useEffect(() => {
    if (!viewReceipt) return;
    const timer = window.setTimeout(() => setViewReceipt(''), 4500);
    return () => window.clearTimeout(timer);
  }, [viewReceipt]);
  useEffect(() => {
    if (accessIssue) return;
    let busy = false;
    const undo = (event: KeyboardEvent) => {
      if (!isUndoShortcut(event)) return;
      event.preventDefault();
      if (busy) return;
      busy = true;
      void api.undo().then(() => setViewReceipt('已復原上一步。'), error => setViewReceipt(errorMessage(error))).finally(() => { busy = false; });
    };
    window.addEventListener('keydown', undo);
    return () => window.removeEventListener('keydown', undo);
  }, [accessIssue]);
  const failed = [shelves, directory].find(query => query.resource.state === 'error');
  const indexStatus = failed?.resource.state === 'error' ? <Failure error={failed.resource.error} retry={failed.retry} /> : <Loading>讀取文件索引…</Loading>;
  const broken = useMemo(() => doc?.links.filter(ref => ref.from === doc.path && ref.broken) ?? [], [doc]);
  const main = useRef<HTMLElement>(null);
  const panelStart = useRef<HTMLDivElement>(null);
  const scrollToLocation = useCallback(() => {
    const root = main.current;
    if (!root) return;
    // GFM footnote links already contain their generated ID.
    const target = path && heading ? document.getElementById(`doc-heading-${heading}`) ?? document.getElementById(heading) : null;
    (target && root.contains(target) ? target : root).scrollIntoView({ block: 'start', inline: 'nearest' });
  }, [path, heading]);
  useEffect(() => {
    if (path && (!heading || detail.resource.state !== 'loading')) scrollToLocation();
  }, [path, heading, detail.resource.state, scrollToLocation]);
  function followCurrent(event: MouseEvent<HTMLElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !(event.target instanceof Element)) return;
    // Clicking the same hash again doesn't notify the router.
    if (path && event.target.closest('a')?.getAttribute('href') === href('docs', { path, heading, maturity, shelf, view: location.view, page: location.page, all: location.all })) {
      event.preventDefault();
      scrollToLocation();
    }
  }

  return <div className="atlas-layout">
    <AtlasDirectory open={directoryOpen}>{sections && index
      ? <DocDirectory sections={sections} total={shelfCount(index.counts, maturity)} maturity={maturity} shelf={shelf} home={home} />
      : indexStatus}</AtlasDirectory>
    <div className="atlas-workspace docs-workspace" data-reading={!!path || undefined}>
    <section className="work-main docs-page" ref={main} onClick={followCurrent}>
      {viewReceipt && <p className="doc-view-receipt" role="status">{viewReceipt}</p>}
      {path ? <>
        <nav className="doc-reading-bar" aria-label="閱讀導覽"><a href={href('docs', location)}><ArrowLeft size={15} aria-hidden="true" />{selected?.label ?? (home ? '文件書架' : '全部文件')}</a>
          <Button className="doc-mobile-nav" onClick={() => {
            panelStart.current?.scrollIntoView({ block: 'start' }); panelStart.current?.focus({ preventScroll: true });
          }}><List size={15} aria-hidden="true" />章節導覽</Button></nav>
        {doc ? <Reader key={doc.path} doc={doc} categories={categories} location={location} accessIssue={accessIssue} /> : <><PageHeading name="文件閱覽" title={path.split('/').at(-1)} /><code className="panel-path">{path}</code>
          {detail.resource.state === 'error' ? <Failure error={detail.resource.error} retry={detail.retry} /> : <Loading>讀取文件內文…</Loading>}</>}
      </> : !index || !sections ? indexStatus : home ? <ShelfHome index={index} sections={sections} repoRoot={meta.repo_root} />
        : <ShelfBrowse sections={sections} index={index} location={location} params={params} meta={meta} accessIssue={accessIssue} onNotice={setViewReceipt} />}
    </section>
    {path && <Panel key={path} label="文件與章節導覽" className="docs-panel"><div ref={panelStart} className="doc-panel-start" tabIndex={-1}>
      <PanelHeading kicker="閱讀工具">閱讀導覽</PanelHeading></div>
        <ReaderSwitch scope={readerScope} count={visible} location={location} path={path} onClick={followCurrent} />
        {broken.length > 0 && <details className="doc-issues"><summary><CircleAlert size={15} aria-hidden="true" /><strong>{number.format(broken.length)} 處斷鏈</strong></summary>
          <ul>{broken.map(ref => <li key={`${ref.line}:${ref.col}:${ref.kind}`}><a href={href('tree', { path: ref.from, line: ref.line })}>
            <span>第 {ref.line} 行</span><code>{ref.raw}</code></a></li>)}</ul></details>}
        <div className="doc-outline-heading"><h3>本頁目錄</h3>{doc && <small>{number.format(doc.headings.length)} 個標題</small>}</div>
        {detail.resource.state === 'error' ? <p className="doc-note">無法取得這份文件的目錄。可重試讀取，或切換文件。</p> : !doc ? <Loading>讀取章節…</Loading>
          : !doc.headings.length ? <p className="doc-note">這份文件沒有章節標題。</p> : <nav aria-label="本頁目錄" onClick={followCurrent}>
            <ol className="doc-outline">{doc.headings.map(h => <li key={h.line} style={{ '--doc-depth': h.level - 1 } as CSSProperties}>
              <a href={href('docs', { path, heading: h.slug, maturity, shelf, view: location.view, page: location.page, all: location.all })} aria-current={heading && heading === h.slug ? 'location' : undefined}>{h.text}</a></li>)}</ol></nav>}
    </Panel>}
    </div>
  </div>;
}
