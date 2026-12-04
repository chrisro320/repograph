import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import { ArrowLeft, ArrowUpRight, ChevronRight, CircleAlert, FolderTree, LayoutGrid, List } from 'lucide-react';
import type { Meta } from '@contract';
import { useRead } from '../../api/hooks';
import { href } from '../../routes';
import { Button, Empty, Loading, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { number } from '../../shared/format';
import { AtlasDirectory } from '../../shared/AtlasDirectory';
import { DocumentRows, MaturityBadge } from '../../shared/DocumentRows';
import { maturityKeys, maturityLabels } from '../../shared/documentMaturity';
import type { MaturityKey } from '../../shared/documentMaturity';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import { Failure } from '../../shared/ui';
import { SavedViewControls } from '../../shared/SaveViewDialog';
import { docAnnotations } from './annotations';
import { DocControls } from './DocControls';
import type { DocControlsProps } from './DocControls';
import { DocDirectory } from './DocDirectory';
import { DocShelf } from './DocShelf';
import { groupDocuments, matchingShelves, readMaturity, scopeDocuments, shelfDocuments } from './groups';
import './docs.css';

function Reader({ doc, maturity, shelf, view, categories, accessIssue }: DocControlsProps & { maturity: MaturityKey | null; shelf: string; view: string | null }) {
  const annotations = useMemo(() => docAnnotations(doc), [doc]);
  const documentHref = useCallback((path: string, heading: string, directory: boolean) =>
    !directory && /\.(md|markdown)$/i.test(path) ? href('docs', { path, heading, maturity, shelf, view }) : href('tree', { path, heading }), [maturity, shelf, view]);
  return <article className="doc-reader" aria-label={doc.title}>
    <header className="doc-masthead"><div className="doc-imprint"><div className="kicker"><span>04 /</span> 文件閱覽</div><MaturityBadge value={doc.maturity} />
      {doc.unit && <a className="doc-unit-link" href={href('units', { type: doc.unit.type, id: doc.unit.id })}>{doc.unit.title}<ArrowUpRight size={13} aria-hidden="true" /></a>}</div>
      <a className="doc-file" href={href('tree', { path: doc.path })} title="在語意樹開啟"><FolderTree size={15} aria-hidden="true" /><code>{doc.path}</code><ArrowUpRight size={13} aria-hidden="true" /></a>
      <DocControls doc={doc} categories={categories} accessIssue={accessIssue} /></header>
    {!doc.headings.some(h => h.level === 1 && h.text === doc.title) && <h1 className="doc-title">{doc.title}</h1>}
    {/\S/.test(doc.markdown) ? <MarkdownPreview path={doc.path} text={doc.markdown} linkHref={documentHref} annotations={annotations} />
      : <Empty title="這份文件沒有內文">可從文件索引切換到其他文件。</Empty>}
  </article>;
}

export default function Docs({ params, meta, directoryOpen }: { params: URLSearchParams; meta: Meta; directoryOpen: boolean }) {
  const path = params.get('path') ?? '';
  const heading = params.get('heading') ?? '';
  const shelf = params.get('shelf') ?? '';
  const view = params.get('view');
  const maturity = readMaturity(params.get('maturity'));
  const accessIssue = meta.read_only ? '唯讀模式' : !meta.catalog_writable ? '圖錄無法寫入' : null;
  const list = useRead('docs', []);
  const detail = useRead('doc', path ? [path] : null);
  const categories = useRead('taxonomy', []);
  const directory = useRead('units', []);
  const docs = list.resource.state === 'ready' ? list.resource.data.docs : null;
  const doc = detail.resource.state === 'ready' ? detail.resource.data : null;
  const roots = categories.resource.state === 'ready' ? categories.resource.data.docs : null;
  const types = directory.resource.state === 'ready' ? directory.resource.data.types : null;
  const index = useMemo(() => docs && roots && types ? groupDocuments(docs, roots, types) : null, [docs, roots, types]);
  const scope = useMemo(() => index && scopeDocuments(index, shelf), [index, shelf]);
  const sections = useMemo(() => scope ? matchingShelves(scope.sections, maturity) : [], [scope, maturity]);
  const documents = useMemo(() => shelfDocuments(sections), [sections]);
  const visible = documents.length;
  const [viewReceipt, setViewReceipt] = useState('');
  useEffect(() => {
    if (!viewReceipt) return;
    const timer = window.setTimeout(() => setViewReceipt(''), 4500);
    return () => window.clearTimeout(timer);
  }, [viewReceipt]);
  const [compact, setCompact] = useState(() => localStorage.getItem('repograph.docs.layout') === 'list');
  function chooseLayout(list: boolean) {
    setCompact(list);
    localStorage.setItem('repograph.docs.layout', list ? 'list' : 'cards');
  }
  const failed = [list, categories, directory].find(query => query.resource.state === 'error');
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
  }, [path, heading, shelf]);
  useEffect(() => {
    if (!path || !heading || detail.resource.state !== 'loading') scrollToLocation();
  }, [path, heading, detail.resource.state, scrollToLocation]);
  function followCurrent(event: MouseEvent<HTMLElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !(event.target instanceof Element)) return;
    // Clicking the same hash again doesn't notify the router.
    if (event.target.closest('a')?.getAttribute('href') === href('docs', { path, heading, maturity, shelf, view })) {
      event.preventDefault();
      scrollToLocation();
    }
  }

  return <div className="atlas-layout">
    <AtlasDirectory open={directoryOpen}>{index
      ? <DocDirectory sections={index.sections} total={index.visible} maturity={maturity} shelf={shelf} />
      : indexStatus}</AtlasDirectory>
    <div className="atlas-workspace docs-workspace" data-reading={!!path || undefined}>
    <section className="work-main docs-page" ref={main} onClick={followCurrent}>
      {path ? <>
        <nav className="doc-reading-bar" aria-label="閱讀導覽"><a href={href('docs', { maturity, shelf, view })}><ArrowLeft size={15} aria-hidden="true" />{scope?.selected?.label ?? '文件索引'}</a>
          <Button className="doc-mobile-nav" onClick={() => {
            panelStart.current?.scrollIntoView({ block: 'start' }); panelStart.current?.focus({ preventScroll: true });
          }}><List size={15} aria-hidden="true" />章節導覽</Button></nav>
        {doc ? <Reader key={doc.path} doc={doc} categories={categories} maturity={maturity} shelf={shelf} view={view} accessIssue={accessIssue} /> : <><PageHeading index="04" name="文件閱覽" title={path.split('/').at(-1)} /><code className="panel-path">{path}</code>
          {detail.resource.state === 'error' ? <Failure error={detail.resource.error} retry={detail.retry} /> : <Loading>讀取文件內文…</Loading>}</>}
      </> : <>
        <PageHeading index="04" name={scope ? `${number.format(visible)} 份文件` : '專案書架'} title={scope?.selected?.label ?? '文件閱覽'} tools={
          <div className="atlas-switch" role="group" aria-label="文件版面">
            <button type="button" onClick={() => chooseLayout(false)} aria-pressed={!compact}><LayoutGrid size={15} />閱讀卡</button>
            <button type="button" onClick={() => chooseLayout(true)} aria-pressed={compact}><List size={15} />精簡清單</button>
          </div>} />
        {scope ? <>
          <div className="doc-filter-bar"><div className="filter-options" role="group" aria-label="依成熟度篩選">{maturityKeys.map(key =>
            <button type="button" key={key} aria-pressed={maturity === key} data-empty={scope.counts[key] === 0 ? '' : undefined}
              onClick={() => { window.location.hash = href('docs', { maturity: maturity === key ? null : key, shelf }); }}>{maturityLabels[key]} <small>{number.format(scope.counts[key])}</small></button>)}</div>
            {scope.selected?.unit && <a className="doc-unit-link" href={href('units', scope.selected.unit)}>查看單元檔案<ArrowUpRight size={14} /></a>}
            <SavedViewControls repoRoot={meta.repo_root} target="docs" params={params} activeId={view}
              labels={{ shelf: key => key === shelf ? scope.selected?.label : undefined }} onNotice={setViewReceipt} /></div>
          {viewReceipt && <p className="doc-view-receipt" role="status">{viewReceipt}</p>}
          {!visible && <Empty title={shelf ? '這個目錄目前沒有符合條件的文件' : maturity ? '沒有符合此成熟度的文件' : '沒有收錄的文件'}>
            {maturity ? <a href={href('docs', { shelf })}>清除成熟度篩選</a> : shelf ? <a href={href('docs')}>查看全部文件</a> : '目前的專案索引沒有 Markdown 文件。'}</Empty>}
          {visible > 0 && <DocShelf docs={documents} maturity={maturity} shelf={shelf} view={view} list={compact} />}
        </> : indexStatus}
      </>}
    </section>
    {path && <Panel key={path} label="文件與章節導覽" className="docs-panel"><div ref={panelStart} className="doc-panel-start" tabIndex={-1}>
      <PanelHeading kicker="閱讀工具">閱讀導覽</PanelHeading></div>
        <details className="doc-switch" onClick={followCurrent}><summary><ChevronRight size={15} aria-hidden="true" /><strong>切換文件</strong>{index && <small>{number.format(visible)} 份</small>}</summary>
          {!index ? indexStatus : !visible ? <p className="doc-note">目前的篩選沒有其他文件。</p> : <nav aria-label="切換文件">
            <DocumentRows compact docs={documents} maturity={maturity} shelf={shelf} view={view} currentPath={path} /></nav>}
        </details>
        {broken.length > 0 && <details className="doc-issues"><summary><CircleAlert size={15} aria-hidden="true" /><strong>{number.format(broken.length)} 處斷鏈</strong></summary>
          <ul>{broken.map(ref => <li key={`${ref.line}:${ref.col}:${ref.kind}`}><a href={href('tree', { path: ref.from, line: ref.line })}>
            <span>第 {ref.line} 行</span><code>{ref.raw}</code></a></li>)}</ul></details>}
        <div className="doc-outline-heading"><h3>本頁目錄</h3>{doc && <small>{number.format(doc.headings.length)} 個標題</small>}</div>
        {detail.resource.state === 'error' ? <p className="doc-note">無法取得這份文件的目錄。可重試讀取，或切換文件。</p> : !doc ? <Loading>讀取章節…</Loading>
          : !doc.headings.length ? <p className="doc-note">這份文件沒有章節標題。</p> : <nav aria-label="本頁目錄" onClick={followCurrent}>
            <ol className="doc-outline">{doc.headings.map(h => <li key={h.line} style={{ '--doc-depth': h.level - 1 } as CSSProperties}>
              <a href={href('docs', { path, heading: h.slug, maturity, shelf, view })} aria-current={heading && heading === h.slug ? 'location' : undefined}>{h.text}</a></li>)}</ol></nav>}
    </Panel>}
    </div>
  </div>;
}
