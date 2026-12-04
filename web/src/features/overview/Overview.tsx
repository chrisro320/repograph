import { useId, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ArrowDownRight, ArrowRight, ChevronRight, CircleAlert, FileWarning, FoldHorizontal, Layers3, RefreshCw } from 'lucide-react';
import type { Meta, Overview as OverviewData, TaxNode } from '@contract';
import { useRead, useRescan } from '../../api/hooks';
import { ContactImage } from '../../shared/previews';
import { ArrowLink, Empty, Loading, PageHeading, Panel, PanelHeading, VolumeBar } from '../../design/ui';
import { Failure, RoleLabel } from '../../shared/ui';
import { HygieneJob } from '../../shared/HygieneJob';
import { bytes, number } from '../../shared/format';
import { inferredZoneLabel, UNZONED, zoneLabel } from '../../shared/zones';
import { href } from '../../routes';
import './overview.css';

export default function Overview({ meta }: { meta: Meta }) {
  const { rescan, rescanning } = useRescan();
  const { resource, retry } = useRead('overview', []);
  const { resource: taxonomy } = useRead('taxonomy', []);
  if (resource.state !== 'ready') return <><section className="work-main"><PageHeading index="01" name="專案總覽" title="分區目次" />
    {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Loading />}</section></>;
  const { project, totals, zones, catalog } = resource.data;
  const max = Math.max(0, ...zones.map(zone => zone.bytes));
  const inReview = catalog.by_status.in_review;
  return <div className="overview-feature">
    <section className="work-main overview">
      <PageHeading index="01" name="專案總覽" title="分區目次" tools={
        <button type="button" className="button quiet" onClick={rescan} disabled={rescanning}>
          <RefreshCw size={15} className={rescanning ? 'spinning' : ''} aria-hidden="true" />重新掃描
        </button>} />
      {project.description && <p className="project-description">{project.description}</p>}
      <dl className="overview-index" aria-label="專案摘要">
        <div><dt>分區</dt><dd>{number.format(zones.length)}</dd></div>
        <div><dt>檔案</dt><dd>{number.format(totals.files)}</dd></div>
        <div><dt>總體積</dt><dd>{bytes(totals.bytes)}</dd></div>
        <div><dt>待審閱</dt><dd><a href={href('assets', { status: 'in_review' })}>{number.format(inReview)} <ArrowDownRight size={14} aria-hidden="true" /></a></dd></div>
      </dl>
      {taxonomy.state === 'ready' && taxonomy.data.assets.length > 0 && <CategoryIndex nodes={taxonomy.data.assets} />}
      {zones.length ? <div className="toc" aria-label="分區目次">
        <div className="toc-label" aria-hidden="true"><span>編號 / 分區名稱</span><span>用途</span><span>相對體積</span><span>待辦</span><span /></div>
        {zones.map((zone, index) => {
          const to = href('tree', { path: zone.files ? zone.paths[0] : undefined, zone: zone.id, noise: zone.role === 'ephemeral' || zone.agent_policy === 'ignore_by_default' ? 1 : undefined });
          return <a key={zone.id} href={to} className="toc-row" style={{ '--row-delay': `${Math.min(index, 9) * 23}ms` } as CSSProperties}>
            <span className="toc-primary"><span className="toc-number">{`${index + 1}`.padStart(2, '0')}</span><span>
              <span className="toc-name">{zoneLabel(zone)}</span>
              {zone.inferred && <span className="toc-desc">{inferredZoneLabel}</span>}
              {zone.id === UNZONED ? <span className="toc-desc">不屬於其他分區的檔案</span> : zone.description && <span className="toc-desc">{zone.description}</span>}
            </span></span>
            <RoleLabel role={zone.role} />
            <span className="toc-size"><span>{bytes(zone.bytes)}</span><VolumeBar size={zone.bytes} max={max} /></span>
            <span className={`toc-count ${zone.review_todo > 0 ? 'pending-ink' : ''}`}>{zone.review_todo || '—'}</span>
            <ArrowRight size={16} className="toc-arrow" aria-hidden="true" />
          </a>;
        })}
      </div> : <Empty title="沒有可列出的分區">掃描未找到任何可瀏覽的檔案。</Empty>}
    </section>
    <OverviewPanel data={resource.data} meta={meta} />
  </div>;
}

function CategoryIndex({ nodes }: { nodes: TaxNode[] }) {
  const regionId = useId();
  const [openId, setOpenId] = useState<string | null>(null);
  const open = nodes.find(node => node.id === openId);
  const panel = useRef<HTMLDivElement>(null);
  const activeTrigger = useRef<HTMLButtonElement>(null);

  return <section className="overview-classification" aria-labelledby="overview-taxonomy">
    <div className="overview-classification-heading"><h2 id="overview-taxonomy">素材分類索引</h2><ArrowLink to={href('assets')}>開啟圖錄</ArrowLink></div>
    <div className="overview-category-list">{nodes.map(node => node.children.length ?
      <button key={node.id} type="button" ref={open === node ? activeTrigger : undefined}
        aria-controls={regionId} aria-expanded={open === node}
        onClick={() => setOpenId(open === node ? null : node.id)}
        onKeyDown={event => {
          if (open === node && event.key === 'ArrowDown') {
            event.preventDefault();
            panel.current?.querySelector('a')?.focus();
          } else if (open === node && event.key === 'Escape') setOpenId(null);
        }}><ChevronRight size={14} aria-hidden="true" />{node.label}</button>
      : <a key={node.id} href={href('assets', { category: node.id })}>{node.label}</a>)}</div>
    <div className="overview-category-panel" id={regionId} ref={panel} hidden={!open} onKeyDown={event => {
      if (event.key === 'Escape') {
        activeTrigger.current?.focus();
        setOpenId(null);
      }
    }}>
      {open && <><h3>{open.label}</h3><ul>
        <li><ArrowLink to={href('assets', { category: open.id })}>全部{open.label}</ArrowLink></li>
        {open.children.map(child => <li key={child.id}><ArrowLink to={href('assets', { category: child.id })}>{child.label}</ArrowLink></li>)}
      </ul></>}
    </div>
  </section>;
}

function OverviewPanel({ data, meta }: { data: OverviewData; meta: Meta }) {
  const { resource: inReview } = useRead('assets', [{ kind: ['image'], status: ['in_review'], include_noise: false, limit: 24 }]);
  const { resource: all } = useRead('assets', inReview.state === 'ready' && !inReview.data.items.length ? [{ kind: ['image'], include_noise: false, limit: 24 }] : null);
  const reviewed = inReview.state === 'ready' && inReview.data.items.length > 0;
  const page = reviewed ? inReview.data : all.state === 'ready' ? all.data : null;
  const cover = page?.items.find(({ width, height }) => width && height && width / height >= 1.45) ?? page?.items[0];
  const { project, health } = data;
  return <Panel label="圖錄索引" className="overview-panel">
    {cover && <section className="folio-cover">
      <div className="folio-heading"><span className="kicker">圖版 / 01</span><span className="folio-meta">{reviewed ? '審閱選件' : '館藏選件'}</span></div>
      <a href={href('assets', { path: cover.path })} className="folio-image"><ContactImage path={cover.path} kind="image" mtime={cover.mtime} w={640} />
        <span className="visually-hidden">預覽 {cover.name}</span></a>
      <div className="folio-caption"><div><p className="folio-file" title={cover.path}>{cover.name}</p>
        <p>{cover.width && cover.height ? `${cover.width} × ${cover.height}` : bytes(cover.size)}<span className="caption-sep"> / </span>{cover.ext.toUpperCase()}</p></div>
        <a href={href('assets', { path: cover.path })} className="icon-button" aria-label="開啟圖版審閱"><ArrowRight size={17} /></a></div>
    </section>}
    <section className="folio-docs">
      <PanelHeading kicker="閱讀索引">關鍵文件</PanelHeading>
      {project.key_docs.length ? <ol className="reading-list">{project.key_docs.map((doc, i) => <li key={doc.path}>
        <span className="reading-number">{`${i + 1}`.padStart(2, '0')}</span>
        {doc.exists ? <a href={href('docs', { path: doc.path })}><span>{doc.title}</span><code>{doc.path}</code></a>
          : <span><span>{doc.title}</span><code>{doc.path} · 找不到檔案</code></span>}
      </li>)}</ol> : <p className="muted">尚未設定關鍵文件。</p>}
    </section>
    <section className="folio-health">
      <PanelHeading kicker="典藏狀態">專案健檢</PanelHeading>
      <div className="health-lines">
        <span><CircleAlert size={15} aria-hidden="true" />斷鏈</span><strong className={health.broken_refs ? 'accent-ink' : ''}>{number.format(health.broken_refs)} 筆</strong>
        <span><FileWarning size={15} aria-hidden="true" /><a href={href('hygiene', { section: 'formats' })}>副檔名與內容不符</a></span><strong className={health.format_mismatches ? 'accent-ink' : ''}>{number.format(health.format_mismatches)} 件</strong>
        <span><Layers3 size={15} aria-hidden="true" />重複群組</span><strong>{health.duplicate_groups === null ? (health.hygiene_state === 'error' ? '未完成' : '偵測中') : `${number.format(health.duplicate_groups)} 組`}</strong>
        <span><FoldHorizontal size={15} aria-hidden="true" />可回收空間</span><strong>{health.duplicate_wasted_bytes === null ? '—' : bytes(health.duplicate_wasted_bytes)}</strong>
      </div>
      {meta.hygiene.state === 'error' && <HygieneJob progress={meta.hygiene} />}
      <ArrowLink to={href('hygiene')}>查看健檢報告</ArrowLink>
    </section>
  </Panel>;
}
