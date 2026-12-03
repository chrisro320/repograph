import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronRight, CircleAlert, FolderTree, List } from 'lucide-react';
import type { DocDetail, DocGroup, DocSummary } from '@contract';
import { useRead } from '../../api/hooks';
import { href } from '../../routes';
import { Button, Empty, Loading, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { number } from '../../shared/format';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import { Failure } from '../../shared/ui';
import { docAnnotations } from './annotations';
import './docs.css';

const labels: Record<DocGroup, string> = { canonical: '權威', spec: '規格', proposal: '提案', archive: '封存', other: '其他' };
const order = Object.keys(labels) as DocGroup[];
type Grouped = Record<DocGroup, DocSummary[]>;

function IndexSections({ groups }: { groups: Grouped }) {
  return <div className="doc-index">{order.map((group, i) => <section className="doc-group" key={group} aria-labelledby={`docs-group-${group}`}>
    <header className="doc-group-heading"><span className="doc-ordinal" aria-hidden="true">0{i + 1}</span>
      <h2 id={`docs-group-${group}`} tabIndex={-1}>{labels[group]}</h2><span>{number.format(groups[group].length)} 份</span></header>
    {groups[group].length ? <ul className="doc-entries">{groups[group].map(doc => <li key={doc.path}>
      <a href={href('docs', { path: doc.path })}><div className="doc-entry-name"><strong>{doc.title}</strong><code>{doc.path}</code></div>
        <span className="doc-entry-meta">{doc.broken > 0 ? <span className="broken"><CircleAlert size={13} aria-hidden="true" />{number.format(doc.broken)} 處斷鏈</span>
          : `${number.format(doc.headings)} 個標題`}</span><ArrowRight size={16} aria-hidden="true" /></a>
    </li>)}</ul> : <p className="doc-group-empty">此分類尚無文件。</p>}
  </section>)}</div>;
}

function documentHref(path: string, heading: string, directory: boolean) {
  return href(!directory && /\.(md|markdown)$/i.test(path) ? 'docs' : 'tree', { path, heading });
}

function Reader({ doc }: { doc: DocDetail }) {
  const annotations = useMemo(() => docAnnotations(doc), [doc]);
  return <article className="doc-reader" aria-label={doc.title}>
    <header className="doc-masthead"><div className="doc-imprint"><div className="kicker"><span>04 /</span> 文件閱覽</div><span className="doc-stamp">{labels[doc.group]}</span></div>
      <a className="doc-file" href={href('tree', { path: doc.path })} title="在語意樹開啟"><FolderTree size={15} aria-hidden="true" /><code>{doc.path}</code><ArrowUpRight size={13} aria-hidden="true" /></a></header>
    {!doc.headings.some(h => h.level === 1 && h.text === doc.title) && <h1 className="doc-title">{doc.title}</h1>}
    {/\S/.test(doc.markdown) ? <MarkdownPreview path={doc.path} text={doc.markdown} linkHref={documentHref} annotations={annotations} />
      : <Empty title="這份文件沒有內文">可從文件索引切換到其他文件。</Empty>}
  </article>;
}

export default function Docs({ params }: { params: URLSearchParams }) {
  const path = params.get('path') ?? '';
  const heading = params.get('heading') ?? '';
  const list = useRead('docs', []);
  const detail = useRead('doc', path ? [path] : null);
  const docs = list.resource.state === 'ready' ? list.resource.data.docs : null;
  const doc = detail.resource.state === 'ready' ? detail.resource.data : null;
  const groups = useMemo(() => {
    const result: Grouped = { canonical: [], spec: [], proposal: [], archive: [], other: [] };
    if (docs) for (const item of docs) result[item.group].push(item);
    return result;
  }, [docs]);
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
    if (!path || !heading || detail.resource.state !== 'loading') scrollToLocation();
  }, [path, heading, detail.resource.state, scrollToLocation]);
  function followCurrent(event: MouseEvent<HTMLElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !(event.target instanceof Element)) return;
    // Clicking the same hash again doesn't notify the router.
    if (event.target.closest('a')?.getAttribute('href') === href('docs', { path, heading })) {
      event.preventDefault();
      scrollToLocation();
    }
  }

  return <>
    <section className="work-main docs-page" ref={main} onClick={followCurrent}>
      {path ? <>
        <nav className="doc-reading-bar" aria-label="閱讀導覽"><a href={href('docs')}><ArrowLeft size={15} aria-hidden="true" />文件索引</a>
          <Button className="doc-mobile-nav" onClick={() => {
            panelStart.current?.scrollIntoView({ block: 'start' }); panelStart.current?.focus({ preventScroll: true });
          }}><List size={15} aria-hidden="true" />章節導覽</Button></nav>
        {doc ? <Reader doc={doc} /> : <><PageHeading index="04" name="文件閱覽" title={path.split('/').at(-1)} /><code className="panel-path">{path}</code>
          {detail.resource.state === 'error' ? <Failure error={detail.resource.error} retry={detail.retry} /> : <Loading>讀取文件內文…</Loading>}</>}
      </> : <>
        <PageHeading index="04" name="專案書架" title="文件閱覽" />
        {list.resource.state === 'loading' ? <Loading>讀取文件索引…</Loading> : list.resource.state === 'error' ? <Failure error={list.resource.error} retry={list.retry} />
          : !docs?.length ? <Empty title="沒有收錄的文件">目前的專案索引沒有 Markdown 文件。</Empty> : <>
            <p className="doc-intro">依用途編排的 {number.format(docs.length)} 份專案文件。</p><IndexSections groups={groups} /></>}
      </>}
    </section>
    <Panel key={path} label="文件與章節導覽" className="docs-panel"><div ref={panelStart} className="doc-panel-start" tabIndex={-1}>
      <PanelHeading kicker={path ? '閱讀工具' : '書架索引'}>{path ? '閱讀導覽' : '分類導覽'}</PanelHeading></div>
      {path ? <>
        <details className="doc-switch" onClick={followCurrent}><summary><ChevronRight size={15} aria-hidden="true" /><strong>切換文件</strong>{docs && <small>{number.format(docs.length)} 份</small>}</summary>
          {list.resource.state === 'error' ? <Failure error={list.resource.error} retry={list.retry} /> : !docs ? <Loading>讀取文件索引…</Loading>
            : !docs.length ? <p className="doc-note">索引沒有其他文件。</p> : <nav aria-label="切換文件">{order.map(group => groups[group].length > 0 && <section key={group}>
              <h3>{labels[group]}</h3><ul>{groups[group].map(item => <li key={item.path}><a href={href('docs', { path: item.path })} title={item.path}
                aria-current={path === item.path ? 'page' : undefined}>{item.title}<code>{item.path}</code></a></li>)}</ul></section>)}</nav>}
        </details>
        {broken.length > 0 && <details className="doc-issues"><summary><CircleAlert size={15} aria-hidden="true" /><strong>{number.format(broken.length)} 處斷鏈</strong></summary>
          <ul>{broken.map(ref => <li key={`${ref.line}:${ref.col}:${ref.kind}`}><a href={href('tree', { path: ref.from, line: ref.line })}>
            <span>第 {ref.line} 行</span><code>{ref.raw}</code></a></li>)}</ul></details>}
        <div className="doc-outline-heading"><h3>本頁目錄</h3>{doc && <small>{number.format(doc.headings.length)} 個標題</small>}</div>
        {detail.resource.state === 'error' ? <p className="doc-note">無法取得這份文件的目錄。可重試讀取，或切換文件。</p> : !doc ? <Loading>讀取章節…</Loading>
          : !doc.headings.length ? <p className="doc-note">這份文件沒有章節標題。</p> : <nav aria-label="本頁目錄" onClick={followCurrent}>
            <ol className="doc-outline">{doc.headings.map(h => <li key={h.line} style={{ '--doc-depth': h.level - 1 } as CSSProperties}>
              <a href={href('docs', { path, heading: h.slug })} aria-current={heading && heading === h.slug ? 'location' : undefined}>{h.text}</a></li>)}</ol></nav>}
      </> : docs?.length ? <><ol className="doc-jumps">{order.map((group, i) => <li key={group}>
        <button type="button" onClick={() => { const label = document.getElementById(`docs-group-${group}`); label?.scrollIntoView({ block: 'start' }); label?.focus({ preventScroll: true }); }}>
          <span className="doc-ordinal" aria-hidden="true">0{i + 1}</span><strong>{labels[group]}</strong><small>{number.format(groups[group].length)} 份</small><ChevronRight size={14} aria-hidden="true" /></button>
      </li>)}</ol><p className="doc-note">選取文件後，可在這裡跳至章節或切換文件。</p></>
        : <p className="doc-note">{list.resource.state === 'loading' ? '正在整理文件分類…' : list.resource.state === 'error' ? '文件索引尚未載入。' : '目前沒有可導覽的文件。'}</p>}
    </Panel>
  </>;
}
