import { useEffect, useMemo, useState } from 'react';
import type { ComponentType, CSSProperties, MouseEvent } from 'react';
import { ArrowRight, Bookmark, CheckCheck, ChevronDown, FilePlus2, Layers3, Lock, Plus, SlidersHorizontal, X } from 'lucide-react';
import type { AssetItem, AssetMeta, AssetPage, Meta, PlannedList, TaxNode, ZoneSummary } from '@contract';
import { useAssetPages, useRead } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { ContactImage } from '../../shared/previews';
import { ArrowLink, Empty, Loading, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { Failure } from '../../shared/ui';
import { HygieneJob } from '../../shared/HygieneJob';
import { number } from '../../shared/format';
import { zoneLabel } from '../../shared/zones';
import { indexCategories, SUGGESTED } from '../../shared/taxonomy';
import { GalleryWall } from './GalleryWall';
import type { CardStamp } from './GalleryPlates';
import { CreatePlan, PlanPanel } from './Planned';
import { FilterSelect, FilterText, GalleryTags } from './GalleryFilters';
import { CategoryBreadcrumb, GalleryCategoryPicker, GalleryCategoryRail, suggestionUrl } from './GalleryTaxonomy';
import { GallerySuggestions } from './GallerySuggestions';
import { galleryUrl, navigateFilters } from './galleryRoutes';
import { activeFilters, cleanupOptions, filteredPlans, filterKeys, galleryQueryKeys, galleryRequest, kindOptions, readQuery, refOptions, sortOptions, statusOptions } from './galleryQuery';
import type { OrphanClass } from './galleryQuery';
import { matchesGroup, onlyPlans } from './gallerySelection';
import { useOrphanSetIds } from './orphanSets';
import { SetDrawer } from './SetDrawer';
import './gallery.css';

const emptyZones: ZoneSummary[] = [];
const emptyCategories: TaxNode[] = [];
const clearFilters = Object.fromEntries(filterKeys.map(key => [key, null]));
const emptyAssets: AssetItem[] = [];
const emptyPage = { items: emptyAssets, total: 0 };

interface PreviewNavigation {
  previous: boolean;
  next: boolean;
  find: (direction: -1 | 1) => Promise<(() => void) | null>;
  retry: () => void;
}

interface StepRequest {
  direction: -1 | 1;
  snapshot: string;
  resolve: (go: (() => void) | null) => void;
  reject: (error: unknown) => void;
}

export function Assets({ meta, params, review: ReviewDrawer }: { meta: Meta; params: URLSearchParams;
  review: ComponentType<{ path: string; writable: boolean; expanded: boolean; onClose: () => void; onExpand: (expanded: boolean) => void;
    onOpenSet: (id: string) => void;
    navigation: PreviewNavigation; onSaved: (path: string, value: AssetMeta, revision: string, stamped: boolean) => void }>;
}) {
  const accessIssue = meta.read_only ? '唯讀模式' : !meta.catalog_writable ? '型錄無法寫入' : null;
  const writable = accessIssue === null;
  const filterParams = new URLSearchParams();
  for (const key of galleryQueryKeys) if (params.get(key)) filterParams.set(key, params.get(key)!);
  const filterKey = filterParams.toString();
  const query = useMemo(() => readQuery(new URLSearchParams(filterKey)), [filterKey]);
  const showArchived = filterParams.get('archived') === '1';
  const assetQuery = useMemo(() => galleryRequest(query, showArchived), [query, showArchived]);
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
  const suggestionMode = !!(query.suggestion || query.suggested);
  const pending = useRead('assets', [galleryRequest({ sets: query.sets, suggested: true, include_noise: false, limit: 1 }, showArchived)]);
  const pendingSuggestions = pending.resource.state === 'ready' ? pending.resource.data.total : 0;
  const category = query.suggested ? SUGGESTED : query.category?.length ? query.category.join(',') : null;
  const categoryCrumbs = query.category?.length === 1 && !suggestionMode ? categories.get(query.category[0]) : undefined;
  let branch: TaxNode | undefined;
  let children = nodes;
  for (const crumb of categoryCrumbs ?? []) {
    branch = children.find(node => node.id === crumb.id);
    children = branch?.children ?? emptyCategories;
  }
  const shelf = useRead('assets', [{ status: ['in_review'], sets: query.sets, include_noise: false, limit: 4 }]);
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
  const orphanSets = useOrphanSetIds(assetQuery, orphanClass, orphans?.paths ?? null, catalog?.revision ?? null);
  const selected = params.get('path') || '';
  const setId = params.get('set') || '';
  const expanded = !!selected && params.get('preview') === '1';
  const planId = params.get('plan') || '';
  const plan = planId ? catalog?.items.find(item => item.id === planId) : null;
  const drawer = !!(selected || planId || setId);
  const plans = useMemo(() => filteredPlans(catalog?.items ?? [], assetQuery, zones), [catalog, assetQuery, zones]);
  const assetUrl = (path: string, preview = false, fromSet: string | null = null) => galleryUrl(params, { path, plan: null, set: fromSet, preview: preview ? '1' : null });
  const setChanges = (id: string) => ({ set: id, path: null, plan: null, preview: null });
  const setUrl = (id: string) => galleryUrl(params, setChanges(id));
  const planUrl = (id: string) => galleryUrl(params, { plan: id, path: null, set: null, preview: null });
  const close = () => navigateFilters({ path: null, plan: null, set: selected && setId ? setId : null, preview: null });
  const plannedOnly = onlyPlans(query);
  const pages = useAssetPages(plannedOnly || (orphanClass && !orphans) ? null : assetQuery);
  const { resource, hasNext, loadingNext, errorNext, more, retry } = pages;
  const page = plannedOnly ? emptyPage : resource.state === 'ready' ? resource.data : null;
  const assets = page?.items ?? emptyAssets;
  const shown = useMemo(() => orphanClass ? assets.filter(item => query.sets && item.set
    ? orphanSets.ids?.has(item.set.id) : matchesGroup(item.path, orphanClass, orphans?.paths ?? null)) : assets,
    [assets, orphanClass, orphans, query.sets, orphanSets.ids]);
  const parentSet = useRead('set', expanded && setId ? [setId] : null);
  const inSet = expanded && !!setId;
  const sequence = inSet ? parentSet.resource.state === 'ready' ? parentSet.resource.data.items : emptyAssets : shown;
  const selectedIndex = useMemo(() => sequence.findIndex(item => selected ? item.path === selected : setId && item.set?.id === setId),
    [sequence, selected, setId]);
  const previous = selectedIndex < 1 ? undefined : sequence[selectedIndex - 1];
  const next = selectedIndex < 0 ? undefined : sequence[selectedIndex + 1];
  const pendingPages = !inSet && !plannedOnly && !(orphanClass && !orphans) && (hasNext || resource.state !== 'ready');
  const [request, setRequest] = useState<StepRequest | null>(null);
  const navigation: PreviewNavigation = {
    previous: !!previous || (selectedIndex < 0 && pendingPages),
    next: !!next || pendingPages,
    retry: inSet ? parentSet.retry : retry,
    find(direction) {
      const { promise, resolve, reject } = Promise.withResolvers<(() => void) | null>();
      setRequest({ direction, snapshot: window.location.hash, resolve, reject });
      return promise;
    },
  };
  useEffect(() => {
    if (!request) return;
    const cancel = () => {
      request.resolve(null);
      setRequest(current => current === request ? null : current);
    };
    window.addEventListener('hashchange', cancel);
    return () => { window.removeEventListener('hashchange', cancel); request.resolve(null); };
  }, [request]);
  useEffect(() => {
    if (!request) return;
    const target = request.direction === -1 ? previous : next;
    if (request.snapshot !== window.location.hash) request.resolve(null);
    else if (target) {
      const changes = query.sets && target.set && !inSet ? setChanges(target.set.id)
        : { path: target.path, plan: null, set: inSet ? setId : null, preview: expanded ? '1' : null };
      request.resolve(() => navigateFilters(changes, false, request.snapshot));
    }
    else if (inSet) request.resolve(null);
    else if (resource.state === 'error') request.reject(resource.error);
    else if (errorNext != null) request.reject(errorNext);
    else if (!pendingPages || (request.direction === -1 && selectedIndex >= 0)) request.resolve(null);
    else {
      if (hasNext && !loadingNext) more();
      return;
    }
    setRequest(null);
  }, [request, previous, next, selectedIndex, resource, errorNext, pendingPages, hasNext, loadingNext, more, query.sets, setId, inSet, expanded]);
  const rememberOrigin = (event: MouseEvent<HTMLAnchorElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setOrigin(Math.round(rect.top + Math.min(100, rect.height / 2)));
  };
  const onSaved = (path: string, result: AssetMeta, revision: string, stamped: boolean) => {
    setStamp(stamped ? { path, revision, status: result.status } : null);
  };
  const tools = <div className="asset-tools">
    {(filters.length > 0 || query.q) && <button type="button" className="clear-filters" onClick={() => navigateFilters(clearFilters)}><X size={13} />清除篩選</button>}
    <div className="gallery-view-toggle" role="group" aria-label="顯示方式">
      <button type="button" className="button quiet" aria-pressed={query.sets === 'collapse'}
        onClick={() => navigateFilters({ sets: 'collapse' })}><Layers3 size={14} aria-hidden="true" />收合成組</button>
      <button type="button" className="button quiet" aria-pressed={!query.sets}
        onClick={() => navigateFilters({ sets: 'files' })}>展開單檔</button>
    </div>
    <label className="gallery-show-archived" title={query.status?.length ? '明確選擇的審閱狀態優先。' : undefined}>
      <input type="checkbox" checked={showArchived} onChange={event => navigateFilters({ archived: event.target.checked ? '1' : null })} />顯示封存</label>
    <label className="sort-control">排序<select aria-label="資產排序" value={query.sort ?? '-mtime'} onChange={e => navigateFilters({ sort: e.target.value })}>
      {Object.entries(sortOptions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select><ChevronDown size={14} aria-hidden="true" /></label>
  </div>;
  return <div className="gallery-feature" data-drawer={drawer} data-shelf={emptyShelf ? 'empty' : 'full'} data-shelf-open={shelfOpen}>
    <section className="work-main gallery-page" aria-label="資產畫廊">
      <PageHeading index="03" name="素材圖錄" title="資產畫廊" tools={<>
        {!drawer && <button type="button" className="button quiet shelf-toggle" aria-expanded={shelfOpen}
          aria-controls="gallery-bookmarks" onClick={() => setShelfOpen(open => !open)}><Bookmark size={15} aria-hidden="true" />審閱書籤</button>}
        <button type="button" className="button add-plan-button"
          disabled={!writable || !catalog} title={accessIssue ? `${accessIssue}，無法新增待生需求。` : !catalog ? '正在讀取圖錄。' : undefined}
          onClick={() => { if (catalog) setCreating(catalog.revision); }}><Plus size={16} />新增待生圖片需求</button>
      </>} />
      <div className="gallery-command">
        <nav className="filter-options" aria-label="瀏覽狀態">{[['', '全部館藏'], ['in_review', '待審'], ['planned', '待生']].map(([value, label]) =>
          <a key={label} href={galleryUrl(params, { status: value, suggested: null, suggestion: null })}
            aria-current={!suggestionMode && (query.status?.join(',') ?? '') === value ? 'page' : undefined}>{label}</a>)}
          {(pendingSuggestions > 0 || suggestionMode) &&
            <a href={galleryUrl(params, { status: null, category: null, suggestion: null, suggested: '1' })}
              aria-current={suggestionMode ? 'page' : undefined}>待確認建議 <small>{number.format(pendingSuggestions)}</small></a>}
        </nav>
        <div className="asset-query"><FilterText initial={query.q ?? ''} />
          <button type="button" className={`button filter-trigger${showFilters ? ' active' : ''}`} aria-expanded={showFilters} aria-controls="gallery-filters" onClick={() => setShowFilters(v => !v)}>
            <SlidersHorizontal size={16} />篩選{filters.length > 0 && <span>{filters.length}</span>}</button>
          {taxonomy && <GalleryCategoryPicker taxonomy={taxonomy} params={params} value={category} suggestion={query.suggestion} />}</div>
      </div>
      {showFilters && <div className="gallery-filters" id="gallery-filters">
        <FilterSelect name="status" label="審閱狀態" all={showArchived ? '所有狀態' : '所有狀態（不含封存）'} value={query.status?.join(',') ?? ''} choices={statusOptions} />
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
          {taxonomy && <GalleryTags tags={taxonomy.tags} selected={query.tag} params={params} />}
          {orphanClass && !orphans ? (hygiene.resource.state === 'loading' && <Loading>讀取孤立素材分類…</Loading>) :
            orphanClass && query.sets && !orphanSets.ids && !plannedOnly ?
              (orphanSets.error ? <Failure error={orphanSets.error} retry={orphanSets.retry} /> : <Loading>核對組內素材…</Loading>) :
            <GalleryWall key={filterKey} tools={tools} query={assetQuery} plans={plans} orphanClass={orphanClass} orphanGroups={orphans?.paths ?? null}
              stamp={stamp} page={page} shown={shown} pages={pages}
              categories={categories} nodes={nodes} maxLeaf={taxonomy?.max_leaf ?? null} reviewFields={meta.review_fields}
              tagClearHref={query.tag?.length ? galleryUrl(params, { tag: null }) : null}
              suggestionTools={suggestionMode
                ? <GallerySuggestions query={assetQuery} groups={orphans?.paths ?? null} orphan={orphanClass} orphanSetIds={orphanSets.ids}
                  categories={categories} revision={catalog?.revision ?? null} writable={writable} />
                : branch && branch.suggested > 0 ? <ArrowLink to={suggestionUrl(new URLSearchParams([...params].filter(([key]) => key === 'sets' || key === 'archived')), branch.id)}>
                  另有 {number.format(branch.suggested)} 件建議歸入{branch.label}，前往審閱
                </ArrowLink> : null}
              revision={catalog?.revision ?? null} readonlyReason={accessIssue ? `${accessIssue}，無法修改圖錄。` : null}
              selected={selected || planId || setId} assetUrl={assetUrl} planUrl={planUrl} setUrl={setUrl} rememberOrigin={rememberOrigin}
              onOpenSet={(id, snapshot) => navigateFilters(setChanges(id), false, snapshot)} />}
        </div>
      </div>
      {accessIssue && <p className="gallery-readonly"><Lock size={13} />{accessIssue}，仍可瀏覽與追查引用。</p>}
    </section>
    <div id="gallery-bookmarks" className="asset-aside" style={{ '--review-origin-y': `${origin}px` } as CSSProperties}>
      {selected ? <ReviewDrawer key={selected} path={selected} writable={writable} expanded={expanded} onClose={close}
        onOpenSet={id => navigateFilters(setChanges(id))}
        onExpand={preview => navigateFilters({ preview: preview ? '1' : null }, true)} navigation={navigation} onSaved={onSaved} />
        : setId ? <SetDrawer key={setId} id={setId} writable={writable} nodes={nodes} categories={categories}
          taxonomyReady={!!taxonomy} maxLeaf={taxonomy?.max_leaf ?? null} reviewFields={meta.review_fields} onClose={close}
          memberUrl={path => assetUrl(path, false, setId)} findNext={suggestionMode && query.sets ? () => navigation.find(1) : undefined} />
        : plan ? <PlanPanel plan={plan} categories={categories} assetUrl={assetUrl} onClose={close} />
          : planId ? <Panel label="待生需求"><PanelHeading kicker="待生 / 需求單" onClose={close}>待生需求</PanelHeading>{catalog ? <Empty title="找不到這筆需求" /> : <Loading />}</Panel>
            : <ReviewShelf shelf={shelf} catalog={catalog} assetUrl={assetUrl} planUrl={planUrl} setUrl={query.sets ? setUrl : null}
              filters={params} onClose={shelfOpen ? () => setShelfOpen(false) : undefined} />}
    </div>
    {creating !== null && <CreatePlan revision={creating} writable={writable} categories={nodes} maxLeaf={taxonomy?.max_leaf ?? null}
      onClose={() => setCreating(null)} onSaved={item => {
        setCreating(null);
        navigateFilters({ ...clearFilters, status: 'planned', path: null, plan: item.id, set: null, preview: null });
      }} />}
  </div>;
}

function ReviewShelf({ shelf: { resource, retry }, catalog, assetUrl, planUrl, setUrl, filters, onClose }: {
  shelf: { resource: Resource<AssetPage>; retry: () => void };
  catalog: PlannedList | null; assetUrl: (path: string) => string; planUrl: (id: string) => string; filters: URLSearchParams; onClose?: () => void;
  setUrl: ((id: string) => string) | null;
}) {
  return <Panel label="審閱工作台" className="review-shelf">
    <PanelHeading onClose={onClose}>審閱書籤</PanelHeading>
    <section className="shelf-section"><div className="shelf-label"><h3><CheckCheck size={17} />等待審閱</h3>
      {resource.state === 'ready' && <a href={galleryUrl(filters, { ...clearFilters, status: 'in_review' })} aria-label="瀏覽全部待審素材">{number.format(resource.data.total)} 件 <ArrowRight size={14} /></a>}</div>
      {resource.state === 'loading' ? <Loading /> : resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : resource.data.total === 0 ? <p className="muted">目前沒有等待審閱的素材。</p> :
        <ul className="shelf-queue">{resource.data.items.map((asset, i) => {
          const group = setUrl ? asset.set : null;
          return <li key={asset.path}><a href={group && setUrl ? setUrl(group.id) : assetUrl(asset.path)} aria-label={`開啟審閱 ${group?.title ?? asset.name}`}>
            <span className="shelf-thumb">{asset.kind === 'image' || asset.kind === 'video' ? <ContactImage path={asset.path} mtime={asset.mtime} kind={asset.kind} w={160} /> : <b>{asset.ext.toUpperCase()}</b>}</span>
            <span className="shelf-name"><small>審件 {`${i + 1}`.padStart(2, '0')}{group ? ` · ${number.format(group.size)} 件` : ''}</small>
              <code>{group?.title ?? asset.name}</code></span><ArrowRight size={14} /></a></li>;
        })}</ul>}
    </section>
    <section className="shelf-section"><div className="shelf-label"><h3><FilePlus2 size={17} />待生需求</h3>
      {catalog && <a href={galleryUrl(filters, { ...clearFilters, status: 'planned' })} aria-label="瀏覽全部待生需求">{number.format(catalog.items.length)} 筆 <ArrowRight size={14} /></a>}</div>
      {!catalog || !catalog.items.length ? <p className="muted">尚無待生需求。</p> : <ul className="shelf-plans">{catalog.items.slice(-4).map(plan => <li key={plan.id}>
        <a href={planUrl(plan.id)}><span>{plan.title}<small>{plan.fulfilled ? '已產出檔案' : '待生'} · {plan.id}</small></span><ArrowRight size={14} /></a></li>)}</ul>}
    </section>
  </Panel>;
}
