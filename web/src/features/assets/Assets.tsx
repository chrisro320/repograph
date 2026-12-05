import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType, MouseEvent } from 'react';
import { Columns3, ChevronDown, Grid2X2, Layers3, Lock, Plus, SlidersHorizontal, X } from 'lucide-react';
import type { AssetItem, AssetMeta, JudgeJob, Meta, TaxNode, ZoneSummary } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage, useAssetPages, useRead } from '../../api/hooks';
import { href } from '../../routes';
import { AtlasDirectory } from '../../shared/AtlasDirectory';
import { Empty, Loading, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { Failure } from '../../shared/ui';
import { HygieneJob } from '../../shared/HygieneJob';
import { number, orphanLabels } from '../../shared/format';
import { inferredZoneLabel, zoneLabel } from '../../shared/zones';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import type { ManageNotice } from '../../shared/manageNotice';
import { SavedViewControls } from '../../shared/SaveViewDialog';
import type { FileReviewProps, ReviewNavigation } from '../../shared/reviewNavigation';
import { GalleryWall } from './GalleryWall';
import type { CardStamp } from './GalleryPlates';
import { CreatePlan, PlanPanel } from './Planned';
import { FilterSelect, FilterText, GalleryTags } from './GalleryFilters';
import { GalleryCategoryRail } from './GalleryTaxonomy';
import { densityLabels, useGalleryLayout } from './galleryLayout';
import { adjacentAssetChanges, galleryUrl, navigateFilters, nextGallerySet, setChanges, setPreviewChanges } from './galleryRoutes';
import { activeFilters, cleanupOptions, filteredPlans, filterKeys, galleryQueryKeys, galleryRequest, kindOptions, readQuery, refOptions, sortOptions, statusOptions } from './galleryQuery';
import type { OrphanClass } from './galleryQuery';
import { matchesGroup, onlyPlans } from './gallerySelection';
import { useOrphanSetIds } from './orphanSets';
import { SetDrawer } from './SetDrawer';
import { RehomePopover } from './RehomePopover';
import { UndoBar } from './UndoBar';
import { rewriteCategoryPrefix } from './taxonomyManage';
import type { AssetDragPayload, DragPayload } from './taxonomyManage';
import './gallery.css';
const emptyZones: ZoneSummary[] = [];
const emptyCategories: TaxNode[] = [];
const clearFilters = Object.fromEntries(filterKeys.map(key => [key, null]));
const emptyAssets: AssetItem[] = [];
const emptyPage = { items: emptyAssets, total: 0, revision: null };

interface StepRequest {
  direction: -1 | 1;
  afterSet?: string;
  snapshot: string;
  resolve: (go: (() => void) | null) => void;
  reject: (error: unknown) => void;
}

function findTaxNode(nodes: readonly TaxNode[], id: string): TaxNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findTaxNode(node.children, id);
    if (found) return found;
  }
  return null;
}

export function Assets({ meta, params, directoryOpen, review: ReviewDrawer }: { meta: Meta; params: URLSearchParams; directoryOpen: boolean;
  review: ComponentType<FileReviewProps>;
}) {
  const accessIssue = meta.read_only ? '唯讀模式' : !meta.catalog_writable ? '型錄無法寫入' : null;
  const writable = accessIssue === null;
  const taxonomyEditable = meta.taxonomy_editable;
  const canJudge = meta.judge && writable;
  const filterParams = new URLSearchParams();
  for (const key of galleryQueryKeys) if (params.get(key)) filterParams.set(key, params.get(key)!);
  const filterKey = filterParams.toString();
  const query = useMemo(() => readQuery(new URLSearchParams(filterKey)), [filterKey]);
  const showArchived = filterParams.get('archived') === '1';
  const assetQuery = useMemo(() => galleryRequest(query, showArchived), [query, showArchived]);
  const filters = activeFilters(query);
  const [showFilters, setShowFilters] = useState(false);
  const { density, arrange, setDensity, setArrange } = useGalleryLayout();
  const [creating, setCreating] = useState<string | null>(null);
  const [stamp, setStamp] = useState<CardStamp | null>(null);
  const opener = useRef<HTMLAnchorElement | null>(null);
  const [drag, setDrag] = useState<DragPayload | null>(null);
  const [selectionActive, setSelectionActive] = useState(false);
  const [clearSelectionSignal, setClearSelectionSignal] = useState(0);
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  const [undoing, setUndoing] = useState(false);
  const undoingRef = useRef(false);
  const [rehome, setRehome] = useState<{ node: TaxNode; movedFrom?: string[] } | null>(null);
  const [rehomeBusy, setRehomeBusy] = useState(false);
  const [rehomeError, setRehomeError] = useState('');
  const [judgeJob, setJudgeJob] = useState<JudgeJob | null>(null);
  const showNotice = useCallback((next: ManageNotice) => setNotice(next), []);
  const catalogResult = useRead('planned', []);
  const catalog = catalogResult.resource.state === 'ready' ? catalogResult.resource.data : null;
  const overview = useRead('overview', []);
  const zones = overview.resource.state === 'ready' ? overview.resource.data.zones : emptyZones;
  const taxonomyResult = useRead('taxonomy', []);
  const taxonomy = taxonomyResult.resource.state === 'ready' ? taxonomyResult.resource.data : null;
  const nodes = taxonomy?.assets ?? emptyCategories;
  const categories = useMemo(() => indexCategories(nodes), [nodes]);
  const suggestionMode = !!(query.suggestion || query.suggested);
  const category = query.category?.length ? query.category.join(',') : null;
  const showOrphans = !!query.ref?.includes('orphan');
  const hygiene = useRead('hygiene', showOrphans ? [] : null);
  const report = hygiene.resource.state === 'ready' ? hygiene.resource.data : null;
  const orphanEntries = report?.state === 'ready' ? report.orphans : undefined;
  const previousOrphans = useRef<typeof orphanEntries>(undefined);
  useEffect(() => { if (orphanEntries) previousOrphans.current = orphanEntries; }, [orphanEntries]);
  // A new hygiene job starts after every swap. Keep a mounted filtered wall
  // until the replacement classifications are available.
  const entries = orphanEntries ?? previousOrphans.current;
  const orphans = useMemo(() => {
    if (!entries) return null;
    const paths = new Map<string, OrphanClass>();
    let silent = 0;
    for (const item of entries) {
      const group = item.via_dir || item.ephemeral_refs ? 'indirect' : 'silent';
      paths.set(item.path, group);
      if (group === 'silent') silent++;
    }
    return { paths, silent, indirect: entries.length - silent };
  }, [entries]);
  const group = params.get('orphan');
  const orphanClass = showOrphans && (group === 'silent' || group === 'indirect') ? group : null;
  const orphanSets = useOrphanSetIds(assetQuery, orphanClass, orphans?.paths ?? null, catalog?.revision ?? null);
  const selected = params.get('path') || '';
  const setId = params.get('set') || '';
  const preview = params.get('preview');
  const expanded = !!preview && !!(selected || setId);
  const aside = useRef<HTMLDivElement>(null);
  const wasExpanded = useRef(expanded);
  useEffect(() => {
    // A long sequence can replace the original file and its opener while the modal is still up.
    if (wasExpanded.current && !expanded && aside.current && !aside.current.contains(document.activeElement)) {
      const target = aside.current.querySelector<HTMLElement>('.set-cover, [data-review="open-workbench"]') ?? aside.current.querySelector<HTMLElement>('.panel-heading button');
      target?.focus({ preventScroll: true });
    }
    wasExpanded.current = expanded;
  }, [expanded]);
  const setPage = expanded && !selected && !!setId;
  const planId = params.get('plan') || '';
  const plan = planId ? catalog?.items.find(item => item.id === planId) : null;
  const drawer = !!(selected || planId || setId);
  const plans = useMemo(() => filteredPlans(catalog?.items ?? [], assetQuery, zones), [catalog, assetQuery, zones]);
  const assetUrl = (path: string, expand = false, fromSet: string | null = null) => galleryUrl(params, expand && fromSet
    ? setPreviewChanges(fromSet, path) : { path, plan: null, set: fromSet, preview: expand ? '1' : null });
  const setUrl = (id: string) => galleryUrl(params, setChanges(id));
  const planUrl = (id: string) => galleryUrl(params, { plan: id, path: null, set: null, preview: null });
  const close = () => {
    const parent = selected && setId ? setId : null;
    navigateFilters({ path: null, plan: null, set: parent, preview: null });
    if (!parent) requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
  };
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
  const reviewPath = setPage ? preview === '1' ? parentSet.resource.state === 'ready' ? parentSet.resource.data.cover_path : '' : preview! : selected;
  const sequence = inSet ? parentSet.resource.state === 'ready' ? parentSet.resource.data.items : emptyAssets : shown;
  const selectedIndex = useMemo(() => sequence.findIndex(item => reviewPath ? item.path === reviewPath : setId && item.set?.id === setId),
    [sequence, reviewPath, setId]);
  const previous = selectedIndex < 1 ? undefined : sequence[selectedIndex - 1];
  const next = selectedIndex < 0 ? undefined : sequence[selectedIndex + 1];
  const galleryPending = !plannedOnly && !(orphanClass && !orphans) && (hasNext || resource.state !== 'ready');
  const pendingPages = !inSet && galleryPending;
  const [request, setRequest] = useState<StepRequest | null>(null);
  function findStep(direction: -1 | 1, afterSet?: string) {
    const { promise, resolve, reject } = Promise.withResolvers<(() => void) | null>();
    setRequest({ direction, afterSet, snapshot: window.location.hash, resolve, reject });
    return promise;
  }
  const navigation: ReviewNavigation = {
    previous: !!previous || (selectedIndex < 0 && pendingPages),
    next: !!next || pendingPages,
    inSet,
    neighbours: expanded && !inSet && selectedIndex >= 0 ? shown.slice(Math.max(0, selectedIndex - 3), selectedIndex + 4) : emptyAssets,
    retry: inSet ? parentSet.retry : retry,
    find: findStep,
    findNextSet: id => findStep(1, id),
    choose: (path, id) => navigateFilters(id && !(selected && setId === id)
      ? setPreviewChanges(id, path) : { path, set: id ?? null, preview: '1', plan: null }, true),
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
    else if (request.afterSet) {
      const nextSet = nextGallerySet(shown, request.afterSet);
      if (nextSet) request.resolve(() => navigateFilters(setPreviewChanges(nextSet.id, nextSet.path), true, request.snapshot));
      else if (resource.state === 'error' || errorNext != null) request.reject(resource.state === 'error' ? resource.error : errorNext);
      else if (!galleryPending) request.resolve(null);
      else { if (hasNext && !loadingNext) more(); return; }
    }
    else if (target) {
      const changes = setPage ? { preview: target.path } : adjacentAssetChanges(target.path, expanded, query.sets && target.set?.id);
      request.resolve(() => navigateFilters(changes, expanded, request.snapshot));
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
  }, [request, previous, next, selectedIndex, resource, errorNext, pendingPages, hasNext, loadingNext, more, query.sets, inSet, expanded, setPage, galleryPending, shown]);
  const rememberOrigin = (event: MouseEvent<HTMLAnchorElement>) => {
    opener.current = event.currentTarget;
  };
  const onSaved = (path: string, result: AssetMeta, revision: string, stamped: boolean) => {
    setStamp(stamped ? { path, revision, status: result.status } : null);
    showNotice({ message: stamped ? '已更新素材審閱狀態' : '已儲存審閱資料', undoable: true });
  };
  const announceJudgeDone = useCallback((job: JudgeJob) => {
    api.refreshCatalog();
    if (!job.target) return;
    const targetLabel = categoryPath(categories, job.target);
    if (job.suggested > 0) {
      showNotice({
        message: `重新歸位完成：${number.format(job.suggested)} 件建議歸入「${targetLabel}」`,
        undoable: false,
        queueHref: href('inbox', { queue: 'assets', category: job.target }),
        queueLabel: '前往審閱',
        durationMs: 10000,
      });
    } else {
      showNotice({
        message: `重新歸位完成：在所選範圍中沒有找到建議歸入「${targetLabel}」的素材。`,
        undoable: false,
        durationMs: 6000,
      });
    }
  }, [categories, showNotice]);

  useEffect(() => {
    if (!meta.judge) return;
    const controller = new AbortController();
    void api.judge(controller.signal).then(job => {
      if (!controller.signal.aborted && job.state === 'running') setJudgeJob(job);
    }).catch(() => { /* ignore initial probe errors */ });
    return () => controller.abort();
  }, [meta.judge]);

  useEffect(() => {
    if (judgeJob?.state !== 'running') return;
    const controller = new AbortController();
    let lastSuggested = judgeJob.suggested;
    let timer: number | null = null;
    const poll = () => {
      void api.judge(controller.signal).then(next => {
        if (controller.signal.aborted) return;
        setJudgeJob(next);
        if (next.suggested > lastSuggested) {
          lastSuggested = next.suggested;
          api.refreshCatalog();
        }
        if (next.state === 'running') {
          timer = window.setTimeout(poll, 650);
        } else if (next.state === 'done') {
          announceJudgeDone(next);
        } else if (next.state === 'error') {
          showNotice({
            message: `重新歸位失敗：${next.error ?? '判讀作業發生錯誤'}`,
            undoable: false,
            tone: 'error',
            durationMs: 7000,
          });
        }
      }).catch(() => {
        if (!controller.signal.aborted) timer = window.setTimeout(poll, 1200);
      });
    };
    timer = window.setTimeout(poll, 650);
    return () => {
      controller.abort();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [judgeJob?.state, judgeJob?.target, announceJudgeDone, showNotice]);

  const handleUndo = useCallback(async () => {
    if (!writable || undoingRef.current) return;
    const snapshot = window.location.hash;
    undoingRef.current = true;
    setUndoing(true);
    try {
      await api.undo();
      if (setId) {
        try {
          await api.set(setId);
        } catch (error) {
          if (error instanceof RequestError && error.status === 404) {
            navigateFilters({ path: null, plan: null, set: null, preview: null }, true, snapshot);
          }
        }
      } else if (planId && !(await api.planned()).items.some(item => item.id === planId)) {
        navigateFilters({ plan: null }, true, snapshot);
      }
      showNotice({ message: '已復原上一步', undoable: false, durationMs: 4000 });
    } catch (error) {
      const message = error instanceof RequestError && error.status === 409 ? error.message : errorMessage(error);
      showNotice({ message, undoable: false, tone: 'error', durationMs: 5000 });
    } finally {
      undoingRef.current = false;
      setUndoing(false);
    }
  }, [writable, setId, planId, showNotice]);

  async function handleCreateCategory(parent: string | null, label: string, note: string) {
    const { item } = await api.createAssetCategory({ parent, label, note: note || undefined }, catalog?.revision);
    const sources = parent ? [parent] : query.category?.length === 1 ? [query.category[0]] : undefined;
    showNotice({
      message: `已建立類別「${label}」`,
      undoable: true,
      rehomeTarget: { id: item.id, label, sources },
    });
  }

  async function handleRenameCategory(node: TaxNode, label: string, note: string) {
    if (label === node.label && note === node.note) return;
    await api.patchAssetCategory(node.id, { label, note }, catalog?.revision);
    showNotice({
      message: label !== node.label ? `已將「${node.label}」改名為「${label}」` : `已更新「${label}」的說明`,
      undoable: true,
    });
  }

  async function handleReparentCategory(id: string, label: string, parent: string | null) {
    try {
      const { item } = await api.patchAssetCategory(id, { parent }, catalog?.revision);
      const nextCat = query.category?.length === 1 ? rewriteCategoryPrefix(query.category[0], id, item.id, 'reparent') : undefined;
      const nextSug = rewriteCategoryPrefix(query.suggestion, id, item.id, 'reparent');
      if (nextCat !== undefined && nextCat !== query.category?.[0]) navigateFilters({ category: nextCat }, true);
      else if (nextSug !== query.suggestion) navigateFilters({ suggestion: nextSug ?? null }, true);
      showNotice({
        message: parent ? `已將「${label}」移至「${categoryPath(categories, parent)}」底下` : `已將「${label}」移至頂層大類`,
        undoable: true,
      });
    } catch (error) {
      showNotice({ message: errorMessage(error), undoable: false, tone: 'error', durationMs: 5000 });
    }
  }

  async function handleDeleteCategory(node: TaxNode) {
    try {
      const { item } = await api.deleteAssetCategory(node.id, catalog?.revision);
      const nextCat = query.category?.length === 1 ? rewriteCategoryPrefix(query.category[0], node.id, item?.id ?? null, 'delete') : undefined;
      const nextSug = rewriteCategoryPrefix(query.suggestion, node.id, item?.id ?? null, 'delete');
      if (nextCat !== undefined && nextCat !== query.category?.[0]) navigateFilters({ category: nextCat }, true);
      else if (nextSug !== query.suggestion) navigateFilters({ suggestion: nextSug ?? null }, true);
      showNotice({
        message: `已刪除「${node.label}」，內容已移回${item ? `「${categoryPath(categories, item.id)}」` : '未分類'}`,
        undoable: true,
      });
    } catch (error) {
      showNotice({ message: errorMessage(error), undoable: false, tone: 'error', durationMs: 5000 });
    }
  }

  async function handleDropAssets(targetCategory: string | null, payload: AssetDragPayload) {
    try {
      await api.moveAssets({ category: targetCategory, paths: payload.paths, sets: payload.sets }, catalog?.revision);
      if (selectionActive) setClearSelectionSignal(count => count + 1);
      const targetLabel = targetCategory ? categoryPath(categories, targetCategory) : '未分類';
      showNotice({
        message: payload.count === 1 && payload.singleLabel
          ? `已將「${payload.singleLabel}」移至「${targetLabel}」`
          : `已將 ${number.format(payload.count)} 件移至「${targetLabel}」`,
        undoable: true,
      });
    } catch (error) {
      showNotice({ message: errorMessage(error), undoable: false, tone: 'error', durationMs: 5000 });
    }
  }

  function openRehomeFor(target: { id: string; label: string; sources?: string[] } | TaxNode) {
    setRehomeError('');
    const live = findTaxNode(nodes, target.id);
    const node: TaxNode = live ?? {
      id: target.id,
      label: target.label,
      note: 'note' in target ? target.note : '',
      children: [],
      count: 0,
      suggested: 0,
      oversized: false,
      cover: null,
    };
    const movedFrom = 'sources' in target ? target.sources : undefined;
    setRehome({ node, movedFrom });
  }

  async function handleStartRehome(sources: string[], note: string, noteChanged: boolean) {
    if (!rehome || rehomeBusy) return;
    setRehomeBusy(true);
    setRehomeError('');
    try {
      if (noteChanged && taxonomyEditable) {
        await api.patchAssetCategory(rehome.node.id, { note }, catalog?.revision);
      }
      const job = await api.startRehome({ target: rehome.node.id, sources, note: note || undefined });
      const label = rehome.node.label;
      setRehome(null);
      setJudgeJob(job);
      if (job.state === 'done') {
        announceJudgeDone(job);
      } else {
        showNotice({
          message: `已開始為「${label}」重新歸位，完成後會出現在待確認建議`,
          undoable: false,
          durationMs: 4500,
        });
      }
    } catch (error) {
      setRehomeError(error instanceof RequestError && error.status === 409 ? error.message : errorMessage(error));
    } finally {
      setRehomeBusy(false);
    }
  }
  const tools = <>
    <FilterText initial={query.q ?? ''} />
    <button type="button" className={`button filter-trigger${showFilters ? ' active' : ''}`} aria-expanded={showFilters} aria-controls="gallery-filters" onClick={() => setShowFilters(v => !v)}>
      <SlidersHorizontal size={15} />篩選{filters.length > 0 && <span>{filters.length}</span>}</button>
    {(filters.length > 0 || query.q) && <button type="button" className="clear-filters" title="清除篩選" aria-label="清除篩選" onClick={() => navigateFilters(clearFilters)}><X size={15} /></button>}
    <SavedViewControls repoRoot={meta.repo_root} target="assets" params={filterParams} activeId={params.get('view')}
      labels={{ category: id => categoryPath(categories, id), zone: id => zoneLabel(zones.find(zone => zone.id === id) ?? { id, label: id }) }}
      onNotice={message => showNotice({ message, undoable: false, durationMs: 4500 })} />
    {plannedOnly && <button type="button" className="button add-plan-button"
      disabled={!writable || !catalog} title={accessIssue ? `${accessIssue}，無法新增待生需求。` : !catalog ? '正在讀取圖錄。' : undefined}
      onClick={() => { if (catalog) setCreating(catalog.revision); }}><Plus size={16} aria-hidden="true" />新增待生需求</button>}
    <div className="atlas-switch gallery-group-mode" role="group" aria-label="素材組顯示方式">
      <button type="button" aria-pressed={!!query.sets} onClick={() => navigateFilters({ sets: 'collapse' })}><Layers3 size={14} />套組</button>
      <button type="button" aria-pressed={!query.sets} onClick={() => navigateFilters({ sets: 'files' })}>單檔</button></div>
    <div className="atlas-switch" role="group" aria-label="卡片密度">{densityLabels.map(([value, label]) =>
      <button type="button" key={value} aria-label={`${label}卡片`} aria-pressed={density === value} onClick={() => setDensity(value)}>{label}</button>)}</div>
    <div className="atlas-switch" role="group" aria-label="排列方式">
      <button type="button" aria-pressed={arrange === 'grid'} onClick={() => setArrange('grid')}><Grid2X2 size={14} />標準卡</button>
      <button type="button" aria-pressed={arrange === 'masonry'} onClick={() => setArrange('masonry')}><Columns3 size={14} />瀑布流</button></div>
    <label className="sort-control">排序<select aria-label="資產排序" value={query.sort ?? '-mtime'} onChange={e => navigateFilters({ sort: e.target.value })}>
      {Object.entries(sortOptions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select><ChevronDown size={14} aria-hidden="true" /></label>
  </>;
  const filterPanel = showFilters && <div className="gallery-filters" id="gallery-filters">
    <FilterSelect name="status" label="審閱狀態" all={showArchived ? '所有狀態' : '所有狀態（不含封存）'} value={query.status?.join(',') ?? ''} choices={statusOptions} />
    <FilterSelect name="kind" label="媒體種類" all="所有種類" value={query.kind?.join(',') ?? ''} choices={kindOptions} />
    <FilterSelect name="zone" label="分區" all="所有分區" value={query.zone?.join(',') ?? ''} choices={Object.fromEntries(zones.map(zone =>
      [zone.id, zone.inferred ? `${zoneLabel(zone)}（${inferredZoneLabel}）` : zoneLabel(zone)]))} />
    <FilterSelect name="ref" label="使用情況" all="所有引用" value={query.ref?.join(',') ?? ''} choices={refOptions} />
    <FilterSelect name="cleanup" label="整理標記" all="所有標記" value={query.cleanup?.join(',') ?? ''} choices={cleanupOptions} />
    <label className="gallery-show-archived"><input type="checkbox" checked={showArchived} onChange={event => navigateFilters({ archived: event.target.checked ? '1' : null })} />顯示封存</label>
    {taxonomy && <GalleryTags tags={taxonomy.tags} selected={query.tag} params={params} />}
  </div>;
  return <div className="atlas-layout gallery-feature">
    {taxonomy ? <GalleryCategoryRail open={directoryOpen} taxonomy={taxonomy} categories={categories} params={params} value={category}
      editable={taxonomyEditable} writable={writable} canJudge={canJudge} drag={drag} judgeJob={judgeJob}
      onStartCategoryDrag={(id, label) => setDrag({ kind: 'category', id, label })} onEndDrag={() => setDrag(null)}
      onCreateCategory={handleCreateCategory} onRenameCategory={handleRenameCategory} onReparentCategory={handleReparentCategory}
      onDeleteCategory={handleDeleteCategory} onDropAssets={handleDropAssets} onOpenRehome={openRehomeFor} />
      : <AtlasDirectory open={directoryOpen}>{taxonomyResult.resource.state === 'error' ? <p className="muted">目錄無法載入。</p> : <Loading>讀取圖鑑目錄…</Loading>}</AtlasDirectory>}
    <div className="atlas-workspace gallery-workspace">
    <section className="work-main gallery-page" aria-label="資產畫廊">
      <PageHeading index="03" name={plannedOnly ? `${number.format(plans.length)} 筆` : page ? `${number.format(orphanClass ? shown.length : page.total)} ${query.sets ? '筆館藏' : '件媒體'}${plans.length ? ` · ${number.format(plans.length)} 筆待生需求` : ''}` : '素材圖錄'}
        title={category ? categoryPath(categories, category) : plannedOnly ? '待生需求' : '資產畫廊'} />
      {showOrphans && <section className="orphan-filter" aria-label="孤立素材分類"><b>全倉孤立素材</b>
        {hygiene.resource.state === 'error' ? <Failure error={hygiene.resource.error} retry={hygiene.retry} /> : !orphans ? <small>健檢完成後顯示分類數量</small> :
          <div>{([['', '全部', orphans.paths.size], ['silent', orphanLabels.silent, orphans.silent], ['indirect', orphanLabels.indirect, orphans.indirect]] as const).map(([key, label, count]) =>
            <button type="button" key={label} aria-pressed={(orphanClass ?? '') === key} onClick={() => navigateFilters({ orphan: key })}>{label} <span>{number.format(count)}</span></button>)}</div>}
      </section>}
      {catalogResult.resource.state === 'error' && !catalog && <Failure error={catalogResult.resource.error} retry={catalogResult.retry} />}
      {taxonomyResult.resource.state === 'error' && <Failure error={taxonomyResult.resource.error} retry={taxonomyResult.retry} />}
      {showOrphans && report && report.state !== 'ready' && <HygieneJob progress={report.progress} />}
        <div className="gallery-grid">
          {orphanClass && !orphans ? (hygiene.resource.state === 'loading' && <Loading>讀取孤立素材分類…</Loading>) :
            orphanClass && query.sets && !orphanSets.ids && !plannedOnly ?
              (orphanSets.error ? <Failure error={orphanSets.error} retry={orphanSets.retry} /> : <Loading>核對組內素材…</Loading>) :
            <GalleryWall key={filterKey} tools={tools} filterPanel={filterPanel} density={density} arrange={arrange} query={assetQuery} plans={plans} orphanClass={orphanClass} orphanGroups={orphans?.paths ?? null}
              stamp={stamp} page={page} shown={shown} pages={pages}
              categories={categories} nodes={nodes} maxLeaf={taxonomy?.max_leaf ?? null} reviewFields={meta.review_fields}
              tagClearHref={query.tag?.length ? galleryUrl(params, { tag: null }) : null}
              revision={catalog?.revision ?? null} readonlyReason={accessIssue ? `${accessIssue}，無法修改圖錄。` : null}
              selected={selected || planId || setId} assetUrl={assetUrl} planUrl={planUrl} setUrl={setUrl} rememberOrigin={rememberOrigin}
              onOpenSet={(id, snapshot) => navigateFilters(setChanges(id), false, snapshot)}
              taxonomyEditable={taxonomyEditable} drag={drag} clearSelectionSignal={clearSelectionSignal}
              onStartAssetDrag={payload => setDrag(payload)} onEndDrag={() => setDrag(null)}
              onSelectionActiveChange={setSelectionActive} onManageAction={showNotice} />}
        </div>
      {accessIssue && <p className="gallery-readonly"><Lock size={13} />{accessIssue}，仍可瀏覽與追查引用。</p>}
    </section>
    {drawer && <div className="asset-aside" ref={aside}>
      {!selected && (setId ? <SetDrawer key={setId} id={setId} writable={writable} taxonomyEditable={taxonomyEditable}
          openPreview={path => navigateFilters(setPreviewChanges(setId, path), true)}
          moveShortcutBlocked={selectionActive || expanded} onManageAction={showNotice} nodes={nodes} categories={categories}
          taxonomyReady={!!taxonomy} maxLeaf={taxonomy?.max_leaf ?? null} reviewFields={meta.review_fields} onClose={close}
          memberUrl={path => assetUrl(path, false, setId)} findNext={suggestionMode && query.sets ? () => navigation.find(1) : undefined} />
        : plan ? <PlanPanel plan={plan} categories={categories} assetUrl={assetUrl} onClose={close} />
          : planId ? <Panel label="待生需求"><PanelHeading kicker="待生 / 需求單" onClose={close}>待生需求</PanelHeading>{catalog ? <Empty title="找不到這筆需求" /> : <Loading />}</Panel>
            : null)}
      {(selected || setPage) && reviewPath && <ReviewDrawer path={reviewPath} setPage={setPage} writable={writable} expanded={expanded} onClose={close}
        onOpenSet={id => navigateFilters(setChanges(id))} onExpand={open => navigateFilters({ preview: open ? '1' : null }, true)}
        moveShortcutBlocked={selectionActive} onManageAction={showNotice} navigation={navigation} onSaved={onSaved}
        notice={notice} undoing={undoing} onUndo={() => void handleUndo()} />}
    </div>}
    {creating !== null && <CreatePlan revision={creating} writable={writable} categories={nodes} maxLeaf={taxonomy?.max_leaf ?? null}
      onClose={() => setCreating(null)} onSaved={item => {
        setCreating(null);
        navigateFilters({ ...clearFilters, status: 'planned', path: null, plan: item.id, set: null, preview: null });
        showNotice({ message: `已新增待生需求「${item.title}」`, undoable: true });
      }} />}
    {rehome && (
      <RehomePopover
        key={rehome.node.id}
        target={rehome.node}
        nodes={nodes}
        categories={categories}
        uncategorizedCount={taxonomy?.counts.assets.none ?? 0}
        movedFrom={rehome.movedFrom}
        busy={rehomeBusy}
        error={rehomeError}
        onClose={() => setRehome(null)}
        onStart={handleStartRehome}
      />
    )}
    <UndoBar
      notice={notice}
      canUndo={writable}
      canJudge={canJudge}
      undoing={undoing}
      onUndo={() => void handleUndo()}
      onDismiss={() => setNotice(null)}
      onRehome={target => openRehomeFor(target)}
    />
    </div>
  </div>;
}

