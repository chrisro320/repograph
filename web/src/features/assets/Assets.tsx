import { useMemo, useState } from 'react';
import type { ComponentType, CSSProperties, MouseEvent } from 'react';
import { ArrowRight, Bookmark, CheckCheck, ChevronDown, FilePlus2, Lock, Plus, SlidersHorizontal, X } from 'lucide-react';
import type { AssetMeta, AssetPage, Meta, PlannedList, TaxNode, ZoneSummary } from '@contract';
import { useRead } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { ContactImage } from '../../shared/previews';
import { Empty, Loading, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { Failure } from '../../shared/ui';
import { HygieneJob } from '../../shared/HygieneJob';
import { number } from '../../shared/format';
import { zoneLabel } from '../../shared/zones';
import { indexCategories, SUGGESTED } from '../../shared/taxonomy';
import { GalleryWall } from './GalleryWall';
import type { CardStamp } from './GalleryPlates';
import { CreatePlan, PlanPanel } from './Planned';
import { FilterSelect, FilterText } from './GalleryFilters';
import { CategoryBreadcrumb, GalleryCategoryPicker, GalleryCategoryRail, suggestionUrl } from './GalleryTaxonomy';
import { GallerySuggestions } from './GallerySuggestions';
import { galleryUrl, navigateFilters } from './galleryRoutes';
import { activeFilters, cleanupOptions, filteredPlans, filterKeys, kindOptions, readQuery, refOptions, sortOptions, statusOptions } from './galleryQuery';
import type { OrphanClass } from './galleryQuery';
import './gallery.css';

const emptyZones: ZoneSummary[] = [];
const emptyCategories: TaxNode[] = [];
const clearFilters = Object.fromEntries(filterKeys.map(key => [key, null]));

export function Assets({ meta, params, review: ReviewDrawer }: { meta: Meta; params: URLSearchParams;
  review: ComponentType<{ path: string; writable: boolean; onClose: () => void; onSaved: (path: string, value: AssetMeta, revision: string, stamped: boolean) => void }>;
}) {
  const accessIssue = meta.read_only ? '唯讀模式' : !meta.catalog_writable ? '型錄無法寫入' : null;
  const writable = accessIssue === null;
  const filterParams = new URLSearchParams();
  for (const key of filterKeys) if (params.get(key)) filterParams.set(key, params.get(key)!);
  const filterKey = filterParams.toString();
  const query = useMemo(() => readQuery(new URLSearchParams(filterKey)), [filterKey]);
  const filters = activeFilters(query);
  const [showFilters, setShowFilters] = useState(() => filters.some(key => !['status', 'category', 'tag', 'suggested', 'suggestion'].includes(key)));
  const [creating, setCreating] = useState<string | null>(null);
  const [shelfOpen, setShelfOpen] = useState(false);
  const [stamp, setStamp] = useState<CardStamp | null>(null);
  const [origin, setOrigin] = useState(100);
  const catalogResult = useRead('planned', []);
  const catalog = catalogResult.resource.state === 'ready' ? catalogResult.resource.data : null;
  const overview = useRead('overview', []);
  const zones = overview.resource.state === 'ready' ? overview.resource.data.zones : emptyZones;
  const taxonomyResult = useRead('taxonomy', []);
  const taxonomy = taxonomyResult.resource.state === 'ready' ? taxonomyResult.resource.data : null;
  const nodes = taxonomy?.assets ?? emptyCategories;
  const categories = useMemo(() => indexCategories(nodes), [nodes]);
  const category = query.category?.length ? query.category.join(',') : query.suggested ? SUGGESTED : null;
  const categoryCrumbs = query.category?.length === 1 && !query.suggested && !query.suggestion ? categories.get(query.category[0]) : undefined;
  let branch: TaxNode | undefined;
  let children = nodes;
  for (const crumb of categoryCrumbs ?? []) {
    branch = children.find(node => node.id === crumb.id);
    children = branch?.children ?? emptyCategories;
  }
  const alternative = branch?.count === 0 && branch.suggested > 0 && query.status?.join(',') !== 'planned' ? branch : undefined;
  const shelf = useRead('assets', [{ status: ['in_review'], include_noise: false, limit: 4 }]);
  const emptyShelf = catalog?.items.length === 0 && shelf.resource.state === 'ready' && shelf.resource.data.total === 0;
  const showOrphans = !!query.ref?.includes('orphan');
  const hygiene = useRead('hygiene', showOrphans ? [] : null);
  const report = hygiene.resource.state === 'ready' ? hygiene.resource.data : null;
  const orphanEntries = report?.state === 'ready' ? report.orphans : undefined;
  const orphans = useMemo(() => {
    if (!orphanEntries) return null;
    const paths = new Map<string, OrphanClass>();
    let silent = 0;
    for (const item of orphanEntries) {
      const group = item.via_dir || item.ephemeral_refs ? 'indirect' : 'silent';
      paths.set(item.path, group);
      if (group === 'silent') silent++;
    }
    return { paths, silent, indirect: orphanEntries.length - silent };
  }, [orphanEntries]);
  const group = params.get('orphan');
  const orphanClass = showOrphans && (group === 'silent' || group === 'indirect') ? group : null;
  const proposal = useRead('assets', alternative && !orphanClass && (filters.length > 1 || query.q)
    ? [{ ...query, category: undefined, suggestion: alternative.id, limit: 1 }] : null);
  const suggestionCount = !alternative || orphanClass ? 0 : filters.length === 1 && !query.q ? alternative.suggested
    : proposal.resource.state === 'ready' ? proposal.resource.data.total : 0;
  const selected = params.get('path') || '';
  const planId = params.get('plan') || '';
  const plan = planId ? catalog?.items.find(item => item.id === planId) : null;
  const drawer = !!(selected || planId);
  const plans = useMemo(() => filteredPlans(catalog?.items ?? [], query, zones), [catalog, query, zones]);
  const assetUrl = (path: string) => galleryUrl(params, { path, plan: null });
  const planUrl = (id: string) => galleryUrl(params, { plan: id, path: null });
  const close = () => navigateFilters({ path: null, plan: null });
  const rememberOrigin = (event: MouseEvent<HTMLAnchorElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setOrigin(Math.round(rect.top + Math.min(100, rect.height / 2)));
  };
  const onSaved = (path: string, result: AssetMeta, revision: string, stamped: boolean) => {
    setStamp(stamped ? { path, revision, status: result.status } : null);
  };
  const tools = <div className="asset-tools">
    {(filters.length > 0 || query.q) && <button type="button" className="clear-filters" onClick={() => navigateFilters(clearFilters)}><X size={13} />清除篩選</button>}
    <label className="sort-control">排序<select aria-label="資產排序" value={query.sort ?? '-mtime'} onChange={e => navigateFilters({ sort: e.target.value })}>
      {Object.entries(sortOptions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select><ChevronDown size={14} aria-hidden="true" /></label>
  </div>;
  return <div className="gallery-feature" data-drawer={drawer} data-shelf={emptyShelf ? 'empty' : 'full'} data-shelf-open={shelfOpen}>
    <section className="work-main gallery-page" aria-label="資產畫廊">
      <PageHeading index="03" name="素材圖錄" title="資產畫廊" tools={<>
        {!drawer && <button type="button" className="button quiet shelf-toggle" aria-expanded={shelfOpen}
          aria-controls="gallery-bookmarks" onClick={() => setShelfOpen(open => !open)}><Bookmark size={15} aria-hidden="true" />審閱書籤</button>}
        <button type="button" className="button primary add-plan-button"
          disabled={!writable || !catalog} title={accessIssue ? `${accessIssue}，無法新增待生需求。` : !catalog ? '正在讀取圖錄。' : undefined}
          onClick={() => { if (catalog) setCreating(catalog.revision); }}><Plus size={16} />新增待生圖片需求</button>
      </>} />
      <div className="gallery-command">
        <div className="asset-quick" aria-label="瀏覽狀態">{[['', '全部館藏'], ['in_review', '待審'], ['planned', '待生']].map(([value, label]) =>
          <button type="button" key={label} className={(query.status?.join(',') ?? '') === value ? 'active' : ''} aria-pressed={(query.status?.join(',') ?? '') === value}
            onClick={() => navigateFilters({ status: value })}>{label}</button>)}</div>
        <div className="asset-query"><FilterText initial={query.q ?? ''} />
          <button type="button" className={`button filter-trigger${showFilters ? ' active' : ''}`} aria-expanded={showFilters} aria-controls="gallery-filters" onClick={() => setShowFilters(v => !v)}>
            <SlidersHorizontal size={16} />篩選{filters.length > 0 && <span>{filters.length}</span>}</button>
          {taxonomy && <GalleryCategoryPicker taxonomy={taxonomy} params={params} value={category} suggestion={query.suggestion} />}</div>
      </div>
      {showFilters && <div className="gallery-filters" id="gallery-filters">
        <FilterSelect name="status" label="審閱狀態" all="所有狀態" value={query.status?.join(',') ?? ''} choices={statusOptions} />
        <FilterSelect name="kind" label="媒體種類" all="所有種類" value={query.kind?.join(',') ?? ''} choices={kindOptions} />
        <FilterSelect name="zone" label="分區" all="所有分區" value={query.zone?.join(',') ?? ''} choices={Object.fromEntries(zones.map(zone => [zone.id, zoneLabel(zone)]))} />
        <FilterSelect name="ref" label="使用情況" all="所有引用" value={query.ref?.join(',') ?? ''} choices={refOptions} />
        <FilterSelect name="cleanup" label="整理標記" all="所有標記" value={query.cleanup?.join(',') ?? ''} choices={cleanupOptions} />
      </div>}
      {showOrphans && <section className="orphan-filter" aria-label="孤立素材分類"><b>全倉孤立素材</b>
        {hygiene.resource.state === 'error' ? <Failure error={hygiene.resource.error} retry={hygiene.retry} /> : !orphans ? <small>健檢完成後顯示分類數量</small> :
          <div>{([['', '全部', orphans.paths.size], ['silent', '完全無引用', orphans.silent], ['indirect', '僅被資料夾或過程檔提到', orphans.indirect]] as const).map(([key, label, count]) =>
            <button type="button" key={label} aria-pressed={(orphanClass ?? '') === key} onClick={() => navigateFilters({ orphan: key })}>{label} <span>{number.format(count)}</span></button>)}</div>}
      </section>}
      {catalogResult.resource.state === 'error' && !catalog && <Failure error={catalogResult.resource.error} retry={catalogResult.retry} />}
      {taxonomyResult.resource.state === 'error' && <Failure error={taxonomyResult.resource.error} retry={taxonomyResult.retry} />}
      {showOrphans && report && report.state !== 'ready' && <HygieneJob progress={report.progress} />}
      <div className="gallery-categorized">
        {taxonomy && <GalleryCategoryRail taxonomy={taxonomy} categories={categories} params={params} value={category} suggestion={query.suggestion} />}
        <div className="gallery-grid">
          <CategoryBreadcrumb value={category} suggestion={query.suggestion} categories={categories} params={params} />
          {!!taxonomy?.tags.length && <nav className="gallery-tag-shortcuts" aria-label="標籤篩選（多選取交集）">
            <span>標籤</span>{taxonomy.tags.map(tag => {
              const tags = query.tag ?? [];
              const active = tags.includes(tag.id);
              const next = active ? tags.filter(id => id !== tag.id) : [...tags, tag.id];
              return <a key={tag.id} href={galleryUrl(params, { tag: next.join(',') })} aria-current={active ? 'true' : undefined}
                title={`${active ? '移除' : '篩選'}標籤：${tag.label}`}>{tag.label} <small>全倉 {number.format(tag.count)}</small></a>;
            })}
          </nav>}
          {orphanClass && !orphans ? (hygiene.resource.state === 'loading' && <Loading>讀取孤立素材分類…</Loading>) :
            <GalleryWall key={filterKey} tools={tools} query={query} plans={plans} orphanClass={orphanClass} orphanGroups={orphans?.paths ?? null} stamp={stamp}
              categories={categories} reviewFields={meta.review_fields}
              tagClearHref={query.tag?.length ? galleryUrl(params, { tag: null }) : null}
              suggestedAlternative={alternative && suggestionCount > 0 ? { count: suggestionCount, href: suggestionUrl(params, alternative.id) } : null}
              suggestionTools={<GallerySuggestions query={query} groups={orphans?.paths ?? null} orphan={orphanClass} categories={categories} revision={catalog?.revision ?? null} writable={writable} />}
              revision={catalog?.revision ?? null} readonlyReason={accessIssue ? `${accessIssue}，無法加入清理籃。` : null}
              selected={selected || planId} assetUrl={assetUrl} planUrl={planUrl} rememberOrigin={rememberOrigin} />}
        </div>
      </div>
      {accessIssue && <p className="gallery-readonly"><Lock size={13} />{accessIssue}，仍可瀏覽與追查引用。</p>}
    </section>
    <div id="gallery-bookmarks" className="asset-aside" style={{ '--review-origin-y': `${origin}px` } as CSSProperties}>
      {selected ? <ReviewDrawer key={selected} path={selected} writable={writable} onClose={close} onSaved={onSaved} />
        : plan ? <PlanPanel plan={plan} categories={categories} assetUrl={assetUrl} onClose={close} />
          : planId ? <Panel label="待生需求"><PanelHeading kicker="待生 / 需求單" onClose={close}>待生需求</PanelHeading>{catalog ? <Empty title="找不到這筆需求" /> : <Loading />}</Panel>
            : <ReviewShelf shelf={shelf} catalog={catalog} assetUrl={assetUrl} planUrl={planUrl} filters={params} onClose={shelfOpen ? () => setShelfOpen(false) : undefined} />}
    </div>
    {creating !== null && <CreatePlan revision={creating} writable={writable} categories={nodes} maxLeaf={taxonomy?.max_leaf ?? null}
      onClose={() => setCreating(null)} onSaved={item => {
        setCreating(null);
        navigateFilters({ ...clearFilters, status: 'planned', path: null, plan: item.id });
      }} />}
  </div>;
}

function ReviewShelf({ shelf: { resource, retry }, catalog, assetUrl, planUrl, filters, onClose }: {
  shelf: { resource: Resource<AssetPage>; retry: () => void };
  catalog: PlannedList | null; assetUrl: (path: string) => string; planUrl: (id: string) => string; filters: URLSearchParams; onClose?: () => void;
}) {
  return <Panel label="審閱工作台" className="review-shelf">
    <PanelHeading onClose={onClose}>審閱書籤</PanelHeading>
    <section className="shelf-section"><div className="shelf-label"><h3><CheckCheck size={17} />等待審閱</h3>
      {resource.state === 'ready' && <a href={galleryUrl(filters, { ...clearFilters, status: 'in_review' })} aria-label="瀏覽全部待審素材">{number.format(resource.data.total)} 件 <ArrowRight size={14} /></a>}</div>
      {resource.state === 'loading' ? <Loading /> : resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : resource.data.total === 0 ? <p className="muted">目前沒有等待審閱的素材。</p> :
        <ul className="shelf-queue">{resource.data.items.map((asset, i) => <li key={asset.path}><a href={assetUrl(asset.path)} aria-label={`開啟審閱 ${asset.name}`}>
          <span className="shelf-thumb">{asset.kind === 'image' || asset.kind === 'video' ? <ContactImage path={asset.path} mtime={asset.mtime} kind={asset.kind} w={160} /> : <b>{asset.ext.toUpperCase()}</b>}</span>
          <span className="shelf-name"><small>審件 {`${i + 1}`.padStart(2, '0')}</small><code>{asset.name}</code></span><ArrowRight size={14} /></a></li>)}</ul>}
    </section>
    <section className="shelf-section"><div className="shelf-label"><h3><FilePlus2 size={17} />待生需求</h3>
      {catalog && <a href={galleryUrl(filters, { ...clearFilters, status: 'planned' })} aria-label="瀏覽全部待生需求">{number.format(catalog.items.length)} 筆 <ArrowRight size={14} /></a>}</div>
      {!catalog || !catalog.items.length ? <p className="muted">尚無待生需求。</p> : <ul className="shelf-plans">{catalog.items.slice(-4).map(plan => <li key={plan.id}>
        <a href={planUrl(plan.id)}><span>{plan.title}<small>{plan.fulfilled ? '已產出檔案' : '待生'} · {plan.id}</small></span><ArrowRight size={14} /></a></li>)}</ul>}
    </section>
  </Panel>;
}
