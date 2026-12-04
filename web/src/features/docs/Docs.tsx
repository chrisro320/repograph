import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import { ArrowLeft, ArrowUpRight, ChevronRight, CircleAlert, FolderTree, List } from 'lucide-react';
import type { Meta } from '@contract';
import { api } from '../../api';
import { errorMessage, useRead } from '../../api/hooks';
import { href } from '../../routes';
import { Button, Dialog, Empty, Loading, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { number } from '../../shared/format';
import { MaturityBadge } from '../../shared/DocumentRows';
import { maturityKeys, maturityLabels } from '../../shared/documentMaturity';
import type { MaturityKey } from '../../shared/documentMaturity';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import { Failure } from '../../shared/ui';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import { docAnnotations } from './annotations';
import { DocControls } from './DocControls';
import type { DocControlsProps } from './DocControls';
import { DocJumps, DocShelf } from './DocShelf';
import { groupDocuments, readMaturity } from './groups';
import type { DocSection } from './groups';
import './docs.css';

function Reader({ doc, maturity, categories, accessIssue }: DocControlsProps & { maturity: MaturityKey | null }) {
  const annotations = useMemo(() => docAnnotations(doc), [doc]);
  const documentHref = useCallback((path: string, heading: string, directory: boolean) =>
    !directory && /\.(md|markdown)$/i.test(path) ? href('docs', { path, heading, maturity }) : href('tree', { path, heading }), [maturity]);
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

export default function Docs({ params, meta }: { params: URLSearchParams; meta: Meta }) {
  const path = params.get('path') ?? '';
  const heading = params.get('heading') ?? '';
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
  const index = useMemo(() => docs && roots && types ? groupDocuments(docs, roots, types, maturity) : null, [docs, roots, types, maturity]);
  const [batch, setBatch] = useState<DocSection | null>(null);
  const [writing, setWriting] = useState(false);
  const [batchError, setBatchError] = useState('');
  const [receipt, setReceipt] = useState('');
  const batchTarget = batch?.suggestion && roots ? categoryPath(indexCategories(roots), batch.suggestion) : '';
  async function acceptBatch() {
    if (!batch || writing) return;
    setWriting(true);
    setBatchError('');
    try {
      const { item } = await api.acceptSuggestions(batch.docs.map(entry => entry.path));
      setReceipt(`已將 ${number.format(item.accepted.length)} 份文件歸入「${batchTarget}」${item.skipped.length
        ? `，跳過 ${number.format(item.skipped.length)} 份（建議已變更、類別已移除或檔案不在索引）` : ''}。`);
      setBatch(null);
    } catch (error) { setBatchError(errorMessage(error)); }
    finally { setWriting(false); }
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
  }, [path, heading]);
  useEffect(() => {
    if (!path || !heading || detail.resource.state !== 'loading') scrollToLocation();
  }, [path, heading, detail.resource.state, scrollToLocation]);
  function followCurrent(event: MouseEvent<HTMLElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !(event.target instanceof Element)) return;
    // Clicking the same hash again doesn't notify the router.
    if (event.target.closest('a')?.getAttribute('href') === href('docs', { path, heading, maturity })) {
      event.preventDefault();
      scrollToLocation();
    }
  }

  return <>
    <section className="work-main docs-page" ref={main} onClick={followCurrent}>
      {path ? <>
        <nav className="doc-reading-bar" aria-label="閱讀導覽"><a href={href('docs', { maturity })}><ArrowLeft size={15} aria-hidden="true" />文件索引</a>
          <Button className="doc-mobile-nav" onClick={() => {
            panelStart.current?.scrollIntoView({ block: 'start' }); panelStart.current?.focus({ preventScroll: true });
          }}><List size={15} aria-hidden="true" />章節導覽</Button></nav>
        {doc ? <Reader key={doc.path} doc={doc} categories={categories} maturity={maturity} accessIssue={accessIssue} /> : <><PageHeading index="04" name="文件閱覽" title={path.split('/').at(-1)} /><code className="panel-path">{path}</code>
          {detail.resource.state === 'error' ? <Failure error={detail.resource.error} retry={detail.retry} /> : <Loading>讀取文件內文…</Loading>}</>}
      </> : <>
        <PageHeading index="04" name="專案書架" title="文件閱覽" />
        {index ? <>
          <p className="doc-intro">{maturity ? `${maturityLabels[maturity]} · ${number.format(index.visible)} 份文件` : `依類別與單元編排的 ${number.format(index.visible)} 份專案文件。`}</p>
          <div className="filter-options" role="group" aria-label="依成熟度篩選">{maturityKeys.map(key =>
            <button type="button" key={key} aria-pressed={maturity === key} data-empty={index.counts[key] === 0 ? '' : undefined}
              onClick={() => { window.location.hash = href('docs', { maturity: maturity === key ? null : key }); }}>{maturityLabels[key]} <small>{number.format(index.counts[key])}</small></button>)}</div>
          {receipt && <p className="doc-batch-receipt" role="status">{receipt}</p>}
          {!index.visible && <Empty title={maturity ? '沒有符合此成熟度的文件' : '沒有收錄的文件'}>{maturity ? <a href={href('docs')}>清除成熟度篩選</a> : '目前的專案索引沒有 Markdown 文件。'}</Empty>}
          <DocShelf key={maturity ?? 'all'} sections={index.sections} maturity={maturity}
            onAccept={accessIssue ? undefined : group => { setBatchError(''); setReceipt(''); setBatch(group); }} />
          {batch && <Dialog title={`接受建議 · ${batchTarget}`} open onClose={() => { if (!writing) setBatch(null); }}>
            <div className="doc-batch-dialog">
              <p>把下列 {number.format(batch.docs.length)} 份文件歸入「{batchTarget}」，成熟度採用各自的建議。之後仍可打開文件逐份修改。</p>
              <ul>{batch.docs.map(entry => <li key={entry.path}><span>{entry.title}</span>
                <small>{entry.suggestion?.maturity ? maturityLabels[entry.suggestion.maturity] : '成熟度未判定'}</small></li>)}</ul>
              {batchError && <p className="doc-warning" role="alert">{batchError}</p>}
              <div className="doc-batch-actions"><Button disabled={writing} onClick={() => setBatch(null)}>取消</Button>
                <Button className="primary" disabled={writing} onClick={() => void acceptBatch()}>{writing ? '寫入中…' : `接受這 ${number.format(batch.docs.length)} 份`}</Button></div>
            </div>
          </Dialog>}
        </> : indexStatus}
      </>}
    </section>
    <Panel key={path} label="文件與章節導覽" className="docs-panel"><div ref={panelStart} className="doc-panel-start" tabIndex={-1}>
      <PanelHeading kicker={path ? '閱讀工具' : '書架索引'}>{path ? '閱讀導覽' : '分類導覽'}</PanelHeading></div>
      {path ? <>
        <details className="doc-switch" onClick={followCurrent}><summary><ChevronRight size={15} aria-hidden="true" /><strong>切換文件</strong>{index && <small>{number.format(index.visible)} 份</small>}</summary>
          {!index ? indexStatus : !index.visible ? <p className="doc-note">目前的篩選沒有其他文件。</p> : <nav aria-label="切換文件">
            <DocShelf compact sections={index.sections} maturity={maturity} currentPath={path} /></nav>}
        </details>
        {broken.length > 0 && <details className="doc-issues"><summary><CircleAlert size={15} aria-hidden="true" /><strong>{number.format(broken.length)} 處斷鏈</strong></summary>
          <ul>{broken.map(ref => <li key={`${ref.line}:${ref.col}:${ref.kind}`}><a href={href('tree', { path: ref.from, line: ref.line })}>
            <span>第 {ref.line} 行</span><code>{ref.raw}</code></a></li>)}</ul></details>}
        <div className="doc-outline-heading"><h3>本頁目錄</h3>{doc && <small>{number.format(doc.headings.length)} 個標題</small>}</div>
        {detail.resource.state === 'error' ? <p className="doc-note">無法取得這份文件的目錄。可重試讀取，或切換文件。</p> : !doc ? <Loading>讀取章節…</Loading>
          : !doc.headings.length ? <p className="doc-note">這份文件沒有章節標題。</p> : <nav aria-label="本頁目錄" onClick={followCurrent}>
            <ol className="doc-outline">{doc.headings.map(h => <li key={h.line} style={{ '--doc-depth': h.level - 1 } as CSSProperties}>
              <a href={href('docs', { path, heading: h.slug, maturity })} aria-current={heading && heading === h.slug ? 'location' : undefined}>{h.text}</a></li>)}</ol></nav>}
      </> : index?.sections.length ? <><DocJumps sections={index.sections} /><p className="doc-note">選取文件後，可在這裡跳至章節或切換文件。</p></>
        : <p className="doc-note">{failed ? '文件索引尚未載入。' : !index ? '正在整理文件分類…' : '目前沒有可導覽的文件。'}</p>}
    </Panel>
  </>;
}
