import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronRight, CircleAlert, FileWarning, FoldHorizontal, Layers3, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import type { Meta, Overview as OverviewData, TaxNode, Taxonomy, ZoneSummary } from '@contract';
import { api } from '../../api';
import { useRead, useRescan } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { ContactImage } from '../../shared/previews';
import { ArrowLink, Button, Empty, Loading, PageHeading, Panel, PanelHeading, StatusDot, VolumeBar } from '../../design/ui';
import { Failure } from '../../shared/ui';
import { HygieneJob } from '../../shared/HygieneJob';
import { bytes, number, roles } from '../../shared/format';
import { inferredZoneLabel, UNZONED, zoneLabel } from '../../shared/zones';
import { SaveViewDialog } from '../../shared/SaveViewDialog';
import { assetQueryFromSavedParams, countMatchingDocs, countMatchingOrphans, countMatchingPlans, includesSavedPlans, savedDocShelfLabel, savedViewHref, summarizeSavedView, useSavedViews } from '../../shared/savedViews';
import type { SavedView, SavedViewLabels } from '../../shared/savedViews';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import { href } from '../../routes';
import './overview.css';

export default function Overview({ meta }: { meta: Meta }) {
  const { rescan, rescanning } = useRescan();
  const { resource, retry } = useRead('overview', []);
  const { resource: taxonomy } = useRead('taxonomy', []);
  if (resource.state !== 'ready') return <><section className="work-main"><PageHeading index="01" name="專案總覽" title="分區目次" />
    {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Loading />}</section></>;
  const { project, totals, zones } = resource.data;
  const max = Math.max(0, ...zones.map(zone => zone.bytes));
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
      </dl>
      <WorkLists key={meta.repo_root} meta={meta} zones={zones} taxonomy={taxonomy} />
      {taxonomy.state === 'ready' && taxonomy.data.assets.length > 0 && <CategoryIndex nodes={taxonomy.data.assets} />}
      {zones.length ? <div className="atlas-cards zone-cards" aria-label="分區目次">
        {zones.map((zone, index) => {
          const to = href('tree', { path: zone.files ? zone.paths[0] : undefined, zone: zone.id, noise: zone.role === 'ephemeral' || zone.agent_policy === 'ignore_by_default' ? 1 : undefined });
          return <a key={zone.id} href={to} className="atlas-card atlas-card-body">
            <div className="zone-card-index"><span>{`${index + 1}`.padStart(2, '0')} /</span>
              <StatusDot label={roles[zone.role]} tone={zone.role === 'production' ? 'good' : zone.role === 'experiment' ? 'warm' : zone.role === 'canonical' ? 'alert' : 'neutral'} /></div>
            <h3>{zoneLabel(zone)}</h3>
            <p>{zone.id === UNZONED ? '不屬於其他分區的檔案' : zone.description || (zone.inferred ? inferredZoneLabel : zone.paths.join('、'))}</p>
            <div className="atlas-card-meta"><span>{number.format(zone.files)} 個檔案 · {bytes(zone.bytes)}</span><ArrowRight size={15} />
              <VolumeBar size={zone.bytes} max={max} /></div>
          </a>;
        })}
      </div> : <Empty title="沒有可列出的分區">掃描未找到任何可瀏覽的檔案。</Empty>}
    </section>
    <OverviewPanel data={resource.data} meta={meta} />
  </div>;
}

function WorkLists({ meta, zones, taxonomy }: { meta: Meta; zones: ZoneSummary[]; taxonomy: Resource<Taxonomy> }) {
  const { views, renameView, deleteView, restoreView } = useSavedViews(meta.repo_root);
  const [edit, setEdit] = useState<SavedView | null>(null);
  const [undo, setUndo] = useState<{ view: SavedView; index: number } | null>(null);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const timeout = useRef<number | undefined>(undefined);
  const docs = views.some(view => view.target === 'docs');
  const { resource: documents } = useRead('docs', docs ? [] : null);
  const shelves = views.some(view => view.target === 'docs' && !!view.params.shelf);
  const { resource: units } = useRead('units', shelves ? [] : null);
  const types = units.state === 'ready' ? units.data.types : [];
  const data = taxonomy.state === 'ready' ? taxonomy.data : null;
  const categories = useMemo(() => indexCategories(data?.assets ?? []), [data]);
  const labels: SavedViewLabels = {
    category: id => categoryPath(categories, id),
    zone: id => zoneLabel(zones.find(zone => zone.id === id) ?? { id, label: id }),
    shelf: key => savedDocShelfLabel(key, data?.docs ?? [], types),
  };
  useEffect(() => () => window.clearTimeout(timeout.current), []);

  async function remove(view: SavedView) {
    try {
      const removed = await deleteView(view.id);
      if (!removed) return;
      heading.current?.focus();
      setError('');
      window.clearTimeout(timeout.current);
      setUndo(removed);
      timeout.current = window.setTimeout(() => setUndo(null), 6000);
    } catch (failure) { setError(failure instanceof Error ? failure.message : '無法刪除工作清單。'); }
  }

  return <section className="overview-work-lists" aria-labelledby="overview-work-lists">
    <h2 id="overview-work-lists" ref={heading} tabIndex={-1}>工作清單</h2>
    {views.length ? <ul className="atlas-cards work-list-cards">{views.map(view => {
      const summary = summarizeSavedView(view, labels);
      const shelf = view.target === 'docs' && !!view.params.shelf;
      const count = documents.state === 'ready' && view.target === 'docs' && (!shelf || (data && units.state === 'ready'))
        ? countMatchingDocs(documents.data.docs, view.params, data?.docs ?? [], types) : null;
      return <li className="atlas-card work-list-card" key={view.id}>
        <a className="atlas-card-body work-list-link" href={savedViewHref(view)}>
          <StatusDot tone={view.target === 'assets' ? 'warm' : 'neutral'} label={view.target === 'assets' ? '資產畫廊' : '文件閱覽'} />
          <h3>{view.name}</h3><p className="work-list-summary">{summary}</p>
          <div className="atlas-card-meta">{view.target === 'assets' ? <SavedAssetCount view={view} meta={meta} zones={zones} /> :
            <WorkListCount count={count} unit="份" failed={documents.state === 'error' || (shelf && (units.state === 'error' || taxonomy.state === 'error'))} />}
            <ArrowRight size={15} aria-hidden="true" /></div>
        </a>
        <div className="work-list-actions">
          <button type="button" className="icon-button" aria-label={`重新命名「${view.name}」`} title="重新命名"
            onClick={() => setEdit(view)}><Pencil size={15} aria-hidden="true" /></button>
          <button type="button" className="icon-button" aria-label={`刪除「${view.name}」`} title="刪除"
            onClick={() => remove(view)}><Trash2 size={15} aria-hidden="true" /></button>
        </div>
      </li>;
    })}</ul> : <p className="work-list-hint">在<a href={href('assets')}>畫廊</a>或<a href={href('docs')}>文件閱覽</a>套用篩選後，即可存成工作清單。</p>}
    {undo && <div className="work-list-undo"><span role="status">已刪除工作清單「{undo.view.name}」</span>
      <Button className="quiet" onClick={() => {
        void restoreView(undo).then(() => {
          setError('');
          window.clearTimeout(timeout.current);
          setUndo(null);
          heading.current?.focus();
        }, failure => {
          setError(failure instanceof Error ? failure.message : '無法復原工作清單。');
        });
      }}>復原</Button>
    </div>}
    {error && <p className="saved-view-error" role="alert">{error}</p>}
    {edit && <SaveViewDialog name={edit.name} summary={summarizeSavedView(edit, labels)} rename onClose={() => setEdit(null)}
      onSave={async name => { await renameView(edit.id, name); setEdit(null); }} />}
  </section>;
}

function WorkListCount({ count, unit, failed = false }: { count: number | null; unit: '件' | '份'; failed?: boolean }) {
  return <span className="work-list-count"
    aria-label={count === null ? failed ? '無法取得數量' : '正在讀取數量' : undefined}
    title={count === null ? failed ? '無法取得數量' : '正在讀取數量' : undefined}>
    {count === null ? '—' : `${number.format(count)} ${unit}`}
  </span>;
}

function SavedAssetCount({ view, meta, zones }: { view: SavedView; meta: Meta; zones: ZoneSummary[] }) {
  const query = useMemo(() => assetQueryFromSavedParams(view.params), [view.params]);
  const plannedOnly = query.status?.length === 1 && query.status[0] === 'planned';
  const wantsPlans = includesSavedPlans(query);
  const orphan = view.params.orphan;
  const group = query.ref?.includes('orphan') && (orphan === 'silent' || orphan === 'indirect') ? orphan : null;
  const { resource: assets } = useRead('assets', plannedOnly || group ? null : [{ ...query, limit: 1 }]);
  const { resource: planned } = useRead('planned', wantsPlans ? [] : null);
  const { resource: hygiene } = useRead('hygiene', group ? [] : null);
  const orphans = hygiene.state === 'ready' && hygiene.data.state === 'ready' ? hygiene.data.orphans : null;
  const [subclass, setSubclass] = useState<number | 'error' | null>(null);
  useEffect(() => {
    if (!group || !orphans || meta.scan.version === 0) return;
    const controller = new AbortController();
    const signal = controller.signal;
    const collect = async () => {
      const suggested = query.suggested || query.suggestion;
      if (!query.sets && suggested) {
        const paths = await api.collectAssetPaths(query, signal);
        return countMatchingOrphans(paths.map(path => ({ path, set: null })), orphans, group, false);
      }
      const members = await api.collectAssetMemberships(query, signal);
      const shown = query.sets && suggested
        ? (await api.collectAssetSuggestions(query, signal)).items.map(({ path, set }) => ({ path, set: set?.id ?? null })) : undefined;
      return countMatchingOrphans(members, orphans, group, !!query.sets, shown);
    };
    void collect().then(result => { if (!signal.aborted) setSubclass(result); },
      () => { if (!signal.aborted) setSubclass('error'); });
    return () => controller.abort();
  }, [group, meta.scan.version, meta.catalog_version, orphans, query]);
  const files = plannedOnly ? 0 : group ? (typeof subclass === 'number' ? subclass : null)
    : assets.state === 'ready' ? assets.data.total : null;
  const plans = !wantsPlans ? 0 : planned.state === 'ready' ? countMatchingPlans(planned.data.items, query, zones) : null;
  return <WorkListCount count={files === null || plans === null ? null : files + plans} unit="件"
    failed={assets.state === 'error' || planned.state === 'error' || hygiene.state === 'error' || subclass === 'error'} />;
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
