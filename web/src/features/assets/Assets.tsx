import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import { ChevronDown, Plus, SlidersHorizontal, X } from 'lucide-react';
import type { AssetItem, AssetMeta, JudgeJob, Meta, PlannedList, TaxNode, ZoneSummary } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage, useAssetPage, useAssetWindow, useRead } from '../../api/hooks';
import { href } from '../../routes';
import { AtlasDirectory } from '../../shared/AtlasDirectory';
import { AccessNote, accessIssue } from '../../shared/AccessNote';
import { Dialog, Empty, PageHeading, Skeleton } from '../../design/ui';
import { focusInOverlay } from '../../design/outsideDismiss';
import { Failure } from '../../shared/ui';
import { HygieneJob } from '../../shared/HygieneJob';
import { number, orphanLabels } from '../../shared/format';
import { planningAvailable } from '../../shared/planning';
import { inferredZoneLabel, zoneLabel } from '../../shared/zones';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import type { ManageNotice } from '../../shared/manageNotice';
import { useSavedViewControls } from '../../shared/SaveViewDialog';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import type { FileReviewProps, ReviewNavigation } from '../../shared/reviewNavigation';
import { galleryReviewAddress, wrappedReviewIndex } from '../../shared/reviewNavigation';
import { GalleryWall } from './GalleryWall';
import type { CardStamp } from './GalleryPlates';
import { CreatePlan, PlanPanel } from './Planned';
import { FilterSelect, FilterText, GalleryTags } from './GalleryFilters';
import { GalleryCategoryRail } from './GalleryTaxonomy';
import { densityLabels, useGalleryLayout } from './galleryLayout';
import { galleryCardLinks, gallerySelectionClear, galleryUrl, navigateFilters, quickLookChanges, setChanges } from './galleryRoutes';
import { activeFilters, cleanupOptions, filteredPlans, galleryFilterParams, galleryPageQuery, galleryStatusOptions, kindOptions, readQuery, refOptions, sortOptions } from './galleryQuery';
import { onlyPlans } from './gallerySelection';
import { SetCandidateReview } from './SetCandidateReview';
import { SetDrawer } from './SetDrawer';
import { StackGallery, stackSession } from './StackDrag';
import { PointerDragOverlay, usePointerDrag } from '../../shared/pointerDrag';
import { RehomePopover } from './RehomePopover';
import { UndoBar } from '../../shared/UndoBar';
import { JudgeEntryButton } from '../../shared/JudgeEntryButton';
import { canOrganize, requireProjectConfig } from '../../shared/projectConfig';
import { rewriteCategoryPrefix } from './taxonomyManage';
import type { AssetDragPayload, DragPayload } from './taxonomyManage';
import './gallery.css';
const emptyZones: ZoneSummary[] = [];
const emptyCategories: TaxNode[] = [];
const emptyAssets: AssetItem[] = [];
const emptyPage = { items: emptyAssets, total: 0, offset: 0, generation: -1, revision: null };

type GalleryNotice = ManageNotice & { restoreCandidate?: string };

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

export function Assets({ meta, params, hash, requestedHash, directoryOpen, review: ReviewDrawer }: {
  meta: Meta; params: URLSearchParams; hash: string; requestedHash: string; directoryOpen: boolean; review: ComponentType<FileReviewProps>;
}) {
  const access = accessIssue(meta);
  const writable = access === null;
  const taxonomyEditable = canOrganize(meta);
  const canJudge = meta.judge && writable;
  const catalogResult = useRead('planned', []);
  const lastCatalog = useRef<PlannedList | null>(null);
  const catalog = catalogResult.resource.state === 'ready' ? catalogResult.resource.data : lastCatalog.current;
  useEffect(() => { if (catalog) lastCatalog.current = catalog; }, [catalog]);
  const planning = planningAvailable(meta.planning.enabled, catalog?.items.length);
  const planLabel = meta.planning.label;
  const filterParams = useMemo(() => galleryFilterParams(params, planning), [params, planning]);
  const filterKey = filterParams.toString();
  const query = useMemo(() => readQuery(new URLSearchParams(filterKey)), [filterKey]);
  const showArchived = filterParams.get('archived') === '1';
  const filters = activeFilters(query);
  const { density, arrange, setDensity, setArrange } = useGalleryLayout();
  const [creating, setCreating] = useState<string | null>(null);
  const [candidateProject, setCandidateProject] = useState<string | null>(null);
  const [stamp, setStamp] = useState<CardStamp | null>(null);
  const opener = useRef<HTMLAnchorElement | null>(null);
  const { drag: dragSession, start: startDrag, ghost, cancel: cancelDrag } = usePointerDrag<DragPayload>();
  const drag = dragSession?.payload ?? null;
  const [clearSelectionSignal, setClearSelectionSignal] = useState(0);
  const [notice, setNotice] = useState<GalleryNotice | null>(null);
  const [undoing, setUndoing] = useState(false);
  const undoingRef = useRef(false);
  const [rehome, setRehome] = useState<{ node: TaxNode; movedFrom?: string[] } | null>(null);
  const [rehomeBusy, setRehomeBusy] = useState(false);
  const [rehomeError, setRehomeError] = useState('');
  const [judgeJob, setJudgeJob] = useState<JudgeJob | null>(null);
  const showNotice = useCallback((next: GalleryNotice) => setNotice(next), []);
  useLayoutEffect(() => {
    opener.current = null;
    cancelDrag();
  }, [cancelDrag, filterKey]);
  const overview = useRead('overview', []);
  const overviewData = overview.resource.state === 'ready' ? overview.resource.data : null;
  const zones = overviewData?.zones ?? emptyZones;
  const medialess = useMemo(() => {
    if (!overviewData) return null;
    const { image, model, audio, video } = overviewData.totals.kinds;
    return image + model + audio + video ? null : { ignored: overviewData.ignored_dirs.length };
  }, [overviewData]);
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
  const entries = orphanEntries ?? previousOrphans.current;
  const orphans = useMemo(() => {
    if (!entries) return null;
    const indirect = entries.filter(item => item.via_dir || item.ephemeral_refs).length;
    return { total: entries.length, silent: entries.length - indirect, indirect };
  }, [entries]);
  const { request: assetQuery, orphanClass } = useMemo(() => galleryPageQuery(query, new URLSearchParams(filterKey), planning), [query, filterKey, planning]);
  const { path: selected, setId, planId, showSet } = galleryReviewAddress(params);
  const reviewOpen = !!(selected || setId);
  const galleryBase = useMemo(() => galleryUrl(params, gallerySelectionClear), [params]);
  const { assetUrl, planUrl } = useMemo(() => galleryCardLinks(galleryBase), [galleryBase]);
  const plannedOnly = onlyPlans(query);
  const canFindCandidates = !plannedOnly && !!overviewData && !medialess;
  const showCandidates = canFindCandidates && candidateProject === meta.repo_root && !reviewOpen && !planId;
  useEffect(() => {
    if (!canFindCandidates || reviewOpen || planId) setCandidateProject(null);
  }, [canFindCandidates, reviewOpen, planId]);
  const pages = useAssetPage(plannedOnly ? null : assetQuery, { layout: true });
  const { resource, retry } = pages;
  const firstPage = resource.state === 'ready' ? resource.data : null;
  const generation = firstPage?.generation;
  const plansReady = catalogResult.resource.state !== 'loading' && (!query.zone?.length || overview.resource.state !== 'loading');
  const plans = useMemo(() => filteredPlans(catalog?.items ?? [], assetQuery, zones), [catalog, assetQuery, zones]);
  const page = plansReady ? plannedOnly ? emptyPage : firstPage : null;
  const parentSet = useRead('set', setId ? [setId] : null);
  const group = parentSet.resource.state === 'ready' ? parentSet.resource.data : null;
  const sequence = group?.items ?? emptyAssets;
  const inSet = !!setId;
  const reviewPath = selected || sequence.find(item => item.path === group?.cover_path)?.path || sequence[0]?.path || '';
  const plan = planId ? catalog?.items.find(item => item.id === planId) : null;
  const close = () => navigateFilters(gallerySelectionClear, true);
  const overlayOpen = reviewOpen || !!planId;
  const previousOverlay = useRef(overlayOpen);
  useLayoutEffect(() => {
    const wasOpen = previousOverlay.current;
    previousOverlay.current = overlayOpen;
    if (!wasOpen || overlayOpen) return;
    const origin = opener.current;
    const frame = requestAnimationFrame(() => {
      if (window.location.hash !== hash || !origin?.isConnected || focusInOverlay()) return;
      origin.focus({ preventScroll: true });
      if (document.activeElement !== origin) origin.closest('.plate')?.querySelector<HTMLElement>('.plate-link')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [overlayOpen, hash]);
  const [request, setRequest] = useState<StepRequest | null>(null);
  const cachedIndex = useMemo(() => {
    if (!reviewPath || inSet || generation === undefined) return -1;
    for (const chunk of pages.cached(generation)) {
      const index = chunk.items.findIndex(item => item.path === reviewPath);
      if (index >= 0) return chunk.offset + index;
    }
    return -1;
  }, [reviewPath, inSet, generation, pages.cached]);
  const setAt = request?.afterSet ?? '';
  const pathAt = !setAt && !inSet && cachedIndex < 0 ? reviewPath : '';
  const cursor = useAssetPage(firstPage && (setAt || pathAt) ? assetQuery : null, {
    limit: 0, set_at: setAt || undefined, path_at: pathAt || undefined,
  });
  const located = cursor.resource.state === 'ready' && cursor.resource.data.generation === generation ? cursor.resource.data : null;
  const selectedIndex = inSet ? sequence.findIndex(item => item.path === reviewPath) : cachedIndex >= 0 ? cachedIndex : located?.position ?? -1;
  const locating = !plannedOnly && !!(setAt || pathAt) && (resource.state === 'loading' || !!firstPage && !located && !cursor.error);
  const length = inSet ? sequence.length : firstPage?.total ?? 0;
  const canStep = length > 1;
  const neighbours: number[] = [];
  if (!inSet && selectedIndex >= 0) {
    for (let i = Math.max(0, selectedIndex - 3); i <= Math.min(length - 1, selectedIndex + 4); i++) neighbours.push(i);
    if (canStep && selectedIndex === 0) neighbours.unshift(length - 1);
    if (canStep && selectedIndex === length - 1) neighbours.push(0);
  }
  const galleryStep = !inSet || !!request?.afterSet;
  const targetIndex = request?.afterSet ? located?.next_set : request && canStep
    ? wrappedReviewIndex(selectedIndex, length, request.direction) ??
      (!locating && (inSet || located) ? request.direction === 1 ? 0 : length - 1 : undefined)
    : undefined;
  const reviewPages = useAssetWindow(assetQuery, firstPage, targetIndex === undefined || !galleryStep ? neighbours : [...neighbours, targetIndex]);
  const target = targetIndex === undefined ? undefined : galleryStep ? reviewPages.get(targetIndex) : sequence[targetIndex];
  const stepError = galleryStep
    ? resource.state === 'error' ? resource.error : (!located ? cursor.error : null) ?? (targetIndex === undefined ? null : reviewPages.error(targetIndex))
    : parentSet.resource.state === 'error' ? parentSet.resource.error : null;
  const stepPending = galleryStep && (locating || (targetIndex !== undefined && targetIndex >= 0 && targetIndex < (firstPage?.total ?? 0)));
  function findStep(direction: -1 | 1, afterSet?: string) {
    const { promise, resolve, reject } = Promise.withResolvers<(() => void) | null>();
    setRequest({ direction, afterSet, snapshot: window.location.hash, resolve, reject });
    return promise;
  }
  const navigation: ReviewNavigation = {
    previous: canStep,
    next: canStep,
    inSet,
    suggestionQueue: suggestionMode,
    neighbours: [...new Set(neighbours)].flatMap(index => reviewPages.get(index) ?? []),
    retry: () => { if (inSet) parentSet.retry(); retry(); cursor.retry(); reviewPages.retry(); },
    find: findStep,
    findNextSet: id => query.sets && !plannedOnly ? findStep(1, id) : Promise.resolve(null),
    choose: (path, id) => navigateFilters(quickLookChanges(path, id), true),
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
    if (request.snapshot !== window.location.hash) request.resolve(null);
    else if (request.afterSet && target?.set) {
      const { id } = target.set, { path } = target;
      request.resolve(() => navigateFilters(quickLookChanges(path, id), true, request.snapshot));
    } else if (!request.afterSet && target) {
      request.resolve(() => navigateFilters(quickLookChanges(target.path, setId || null), true, request.snapshot));
    } else if (stepError) request.reject(stepError);
    else if (stepPending && !target) return;
    else request.resolve(null);
    setRequest(null);
  }, [request, target, stepError, stepPending, setId]);
  const rememberOrigin = useCallback((event: { currentTarget: HTMLAnchorElement }) => {
    opener.current = event.currentTarget;
  }, []);
  const dragRevision = catalog?.revision;
  const stackDrag = useMemo(() => drag?.kind === 'assets' ? stackSession(drag, dragRevision) : undefined, [drag, dragRevision]);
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
    }).catch(() => {});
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
    const restoreCandidate = notice?.restoreCandidate;
    undoingRef.current = true;
    setUndoing(true);
    try {
      if (restoreCandidate) {
        await api.setCandidateDismissal({ key: restoreCandidate, dismissed: false });
        showNotice({ message: '已復原略過的素材組候選', undoable: false });
        return;
      }
      await api.undo();
      if (setId) {
        try {
          await api.set(setId);
        } catch (error) {
          if (error instanceof RequestError && error.status === 404) {
            navigateFilters(gallerySelectionClear, true, snapshot);
          }
        }
      } else if (planId && !(await api.planned()).items.some(item => item.id === planId)) {
        navigateFilters({ plan: null }, true, snapshot);
      }
      showNotice({ message: '已復原上一步', undoable: false, durationMs: 4000 });
    } catch (error) {
      const message = error instanceof RequestError && error.status === 409 ? error.message : errorMessage(error);
      showNotice({ message, undoable: !!restoreCandidate, restoreCandidate, tone: 'error', durationMs: 5000 });
    } finally {
      undoingRef.current = false;
      setUndoing(false);
    }
  }, [writable, setId, planId, notice?.restoreCandidate, showNotice]);

  async function handleCreateCategory(parent: string | null, label: string, note?: string) {
    await requireProjectConfig(meta, '新增分類');
    const { item } = await api.createAssetCategory({ parent, label, note: note || undefined }, catalog?.revision);
    const sources = parent ? [parent] : query.category?.length === 1 ? [query.category[0]] : undefined;
    showNotice({
      message: `已建立類別「${label}」`,
      undoable: true,
      affectsItem: false,
      rehomeTarget: { id: item.id, label, sources },
    });
    return item.id;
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
      if (payload.fromSelection) setClearSelectionSignal(count => count + 1);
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
      previews: [],
    };
    const movedFrom = 'sources' in target ? target.sources : undefined;
    setRehome({ node, movedFrom });
  }

  async function handleStartRehome(sources: string[], note: string, noteChanged: boolean) {
    if (!rehome || rehomeBusy) return;
    setRehomeBusy(true);
    setRehomeError('');
    try {
      if (noteChanged && meta.taxonomy_editable) {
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
  const zoneChoices = Object.fromEntries(zones.map(zone => [zone.id, zone.inferred ? `${zoneLabel(zone)}（${inferredZoneLabel}）` : zoneLabel(zone)]));
  const filterLabels: Record<string, string> = { status: '審閱', kind: '種類', zone: '分區', ref: '使用情況', cleanup: '整理', tag: '標籤', suggested: '待確認建議', suggestion: '建議類別', archived: '含封存' };
  const statusOptions = useMemo(() => galleryStatusOptions(planning ? planLabel : null), [planning, planLabel]);
  const filterChoices: Record<string, Record<string, string>> = { status: statusOptions, kind: kindOptions, zone: zoneChoices, ref: refOptions, cleanup: cleanupOptions,
    tag: Object.fromEntries(taxonomy?.tags.map(tag => [tag.id, tag.label]) ?? []) };
  const filterFields = filters.filter(key => key !== 'category' && (!plannedOnly || key !== 'status'));
  const resetSearch = { q: null, kind: null, zone: null, status: plannedOnly ? 'planned' : null, tag: null, ref: null, cleanup: null, orphan: null, archived: null, suggested: null, suggestion: null, view: null };
  const filterCount = filterFields.length + Number(showArchived);
  useCommandSection({
    title: '畫廊檢視',
    commands: [
      ...densityLabels.filter(([value]) => value !== density).map(([value, label]) => ({ label: `卡片改為${label}`, run: () => setDensity(value) })),
      arrange === 'grid' ? { label: '改用瀑布流', run: () => setArrange('masonry'), frequent: true } : { label: '改用標準卡', run: () => setArrange('grid'), frequent: true },
      ...plannedOnly ? [] : [query.sets ? { label: '攤開成單檔', detail: '素材組裡的檔案一件一件列出', run: () => navigateFilters({ sets: 'files' }), frequent: true }
        : { label: '疊成素材組', run: () => navigateFilters({ sets: 'collapse' }), frequent: true }],
      ...plannedOnly ? [{ label: '改看素材', run: () => navigateFilters({ status: null, plan: null, view: null }) }]
        : planning ? [{ label: `改看${planLabel}`, run: () => navigateFilters({ ...gallerySelectionClear, status: 'planned', view: null }) }] : [],
      ...filterCount > 0 || query.q ? [{ label: '清除篩選', run: () => navigateFilters(resetSearch) }] : [],
    ],
  }, sectionLevel.page);
  const savedViews = useSavedViewControls({
    repoRoot: meta.repo_root, target: 'assets', params: filterParams, activeId: params.get('view'),
    labels: { category: id => categoryPath(categories, id), zone: id => zoneLabel(zones.find(zone => zone.id === id) ?? { id, label: id }), planned: planning ? planLabel : null },
    onNotice: message => showNotice({ message, undoable: false, durationMs: 4500 }),
  });
  const tools = <>
    <FilterText initial={query.q ?? ''} hash={hash} snapshot={requestedHash} />
    {planning && <SlidingSelection className="atlas-switch gallery-content-mode" role="group" aria-label="瀏覽內容">
      <button type="button" aria-pressed={!plannedOnly} onClick={() => { if (plannedOnly) navigateFilters({ status: null, plan: null, view: null }); }}>素材</button>
      <button type="button" aria-pressed={plannedOnly} onClick={() => { if (!plannedOnly) navigateFilters({ ...gallerySelectionClear, status: 'planned', view: null }); }}>{planLabel}</button>
    </SlidingSelection>}
    <button type="button" className="button filter-trigger" popoverTarget="gallery-filters"
      aria-label={filterCount > 0 ? `篩選，${number.format(filterCount)} 項` : '篩選'}>
      <SlidersHorizontal size={16} aria-hidden="true" />篩選{filterCount > 0 && <span>{number.format(filterCount)}</span>}</button>
    <label className="sort-control">排序<select aria-label="資產排序" value={query.sort ?? '-mtime'} onChange={e => navigateFilters({ sort: e.target.value })}>
      {Object.entries(sortOptions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select><ChevronDown size={14} aria-hidden="true" /></label>
    <button type="button" className="button display-trigger" popoverTarget="gallery-display">顯示<ChevronDown size={14} aria-hidden="true" /></button>
  </>;
  const popovers = <>
    <div className="gallery-filters" popover="auto" id="gallery-filters" aria-label="篩選條件">
      <FilterSelect name="status" label="審閱狀態" all="不限審閱狀態" value={query.status?.join(',') ?? ''} choices={statusOptions} />
      <FilterSelect name="kind" label="檔案種類" all="不限檔案種類" value={query.kind?.join(',') ?? ''} choices={kindOptions} />
      <FilterSelect name="zone" label="專案區域" all="不限專案區域" value={query.zone?.join(',') ?? ''} choices={zoneChoices} />
      <FilterSelect name="ref" label="使用情況" all="不限使用情況" value={query.ref?.join(',') ?? ''} choices={refOptions} />
      <FilterSelect name="cleanup" label="整理標記" all="不限整理標記" value={query.cleanup?.join(',') ?? ''} choices={cleanupOptions} />
      <label className="gallery-show-archived"><input type="checkbox" checked={showArchived} onChange={event => navigateFilters({ archived: event.target.checked ? '1' : null })} />一併顯示已封存</label>
      {taxonomy && <GalleryTags tags={taxonomy.tags} selected={query.tag} params={params} />}
      {filterCount > 0 && <div className="gallery-active-filters" aria-label="目前的篩選條件">{[...filterFields, ...(showArchived ? ['archived'] : [])].map(key => {
        const raw = filterParams.get(key);
        const value = key === 'suggestion' ? categoryPath(categories, raw) : filterChoices[key] && raw ? raw.split(',').map(part => filterChoices[key][part]).filter(Boolean).join('、') : '';
        const label = value ? `${filterLabels[key]}：${value}` : filterLabels[key];
        return <button type="button" key={key} title={`移除${label}`} aria-label={`移除${label}`}
          onClick={() => navigateFilters(key === 'ref' ? { ref: null, orphan: null, view: null } : { [key]: null, view: null })}>{label}<X size={14} aria-hidden="true" /></button>;
      })}</div>}
      <div className="gallery-filter-actions">
        {savedViews.saveAction}
        {(filterCount > 0 || query.q) && <button type="button" className="button quiet clear-filters" onClick={() => navigateFilters(resetSearch)}>清除篩選</button>}
      </div>
    </div>
    <div className="gallery-display" popover="auto" id="gallery-display" aria-label="顯示設定">
      {!plannedOnly && <div className="gallery-display-row">
        <span id="gallery-group-label">分組</span>
        <SlidingSelection className="atlas-switch" role="group" aria-labelledby="gallery-group-label">
          <button type="button" aria-pressed={!!query.sets} onClick={() => navigateFilters({ sets: 'collapse' })}>疊成組</button>
          <button type="button" aria-pressed={!query.sets} onClick={() => navigateFilters({ sets: 'files' })}>單檔</button>
        </SlidingSelection>
      </div>}
      <div className="gallery-display-row">
        <span id="gallery-density-label">大小</span>
        <SlidingSelection className="atlas-switch" role="group" aria-labelledby="gallery-density-label">{densityLabels.map(([value, label]) =>
          <button type="button" key={value} aria-label={`${label}卡片`} aria-pressed={density === value} onClick={() => setDensity(value)}>{label}</button>)}
        </SlidingSelection>
      </div>
      <div className="gallery-display-row">
        <span id="gallery-layout-label">版型</span>
        <SlidingSelection className="atlas-switch" role="group" aria-labelledby="gallery-layout-label">
          <button type="button" aria-pressed={arrange === 'grid'} onClick={() => setArrange('grid')}>標準卡</button>
          <button type="button" aria-pressed={arrange === 'masonry'} onClick={() => setArrange('masonry')}>瀑布流</button>
        </SlidingSelection>
      </div>
    </div>
  </>;
  return <div className="atlas-layout gallery-feature">
    <PointerDragOverlay drag={dragSession} ghost={ghost} className="gallery-feature" />
    {taxonomy ? <GalleryCategoryRail open={directoryOpen} taxonomy={taxonomy} categories={categories} params={params} value={category}
      editable={taxonomyEditable || !writable} writable={writable} canJudge={meta.judge} drag={drag} judgeJob={judgeJob}
      startDrag={startDrag}
      onCreateCategory={handleCreateCategory} onRenameCategory={handleRenameCategory} onReparentCategory={handleReparentCategory}
      onDeleteCategory={handleDeleteCategory} onDropAssets={handleDropAssets} onOpenRehome={openRehomeFor} />
      : <AtlasDirectory id="assets-directory" open={directoryOpen}>{taxonomyResult.resource.state === 'error' ? <p className="muted">目錄無法載入。</p> : <Skeleton variant="tree" label="讀取圖鑑目錄…" />}</AtlasDirectory>}
    <div className="atlas-workspace gallery-workspace">
    <section className="work-main gallery-page" aria-label="資產畫廊">
      <PageHeading name={plannedOnly ? `${number.format(plans.length)} 筆${planLabel}` : page ? `${number.format(page.total)} ${query.sets ? '張素材卡' : '件素材'}${plans.length ? ` · ${number.format(plans.length)} 筆${planLabel}` : ''}` : '素材圖錄'}
        title={plannedOnly ? category ? `${categoryPath(categories, category)} · ${planLabel}` : planLabel : category ? categoryPath(categories, category) : '資產畫廊'}
        tools={<>
          {savedViews.picker}
          {canFindCandidates && <button type="button" className="button quiet" aria-haspopup="dialog"
            onClick={() => setCandidateProject(meta.repo_root)}>找出可能的素材組</button>}
          <JudgeEntryButton meta={meta} scope="assets" taxonomy={taxonomy} />
          {plannedOnly && <><button type="button" className="button primary"
            disabled={!catalog} aria-describedby={!catalog ? 'gallery-add-plan-status' : undefined}
            onClick={() => { if (catalog) setCreating(catalog.revision); }}><Plus size={16} aria-hidden="true" />新增{planLabel}</button>
            {!catalog && <span className="muted" id="gallery-add-plan-status">{catalogResult.resource.state === 'error' ? '圖錄無法載入' : '正在讀取圖錄'}</span>}</>}
        </>} />
      {showOrphans && <section className="orphan-filter" aria-label="孤立素材分類"><b>全倉孤立素材</b>
        {hygiene.resource.state === 'error' ? <Failure error={hygiene.resource.error} retry={hygiene.retry} /> : !orphans ? <small>健檢完成後顯示分類數量</small> :
          <SlidingSelection look="chip" role="group" aria-label="依引用情況篩選孤立素材">{([['', '全部', orphans.total], ['silent', orphanLabels.silent, orphans.silent], ['indirect', orphanLabels.indirect, orphans.indirect]] as const).map(([key, label, count]) =>
            <button type="button" key={label} aria-pressed={(orphanClass ?? '') === key} onClick={() => navigateFilters({ orphan: key })}>{label} <span>{number.format(count)}</span></button>)}</SlidingSelection>}
      </section>}
      {catalogResult.resource.state === 'error' && !catalog && <Failure error={catalogResult.resource.error} retry={catalogResult.retry} />}
      {taxonomyResult.resource.state === 'error' && <Failure error={taxonomyResult.resource.error} retry={taxonomyResult.retry} />}
      {showOrphans && report && report.state !== 'ready' && <HygieneJob progress={report.progress} />}
        <StackGallery session={writable ? stackDrag : undefined} notice={showNotice}>
            <GalleryWall hash={hash} filterKey={filterKey} tools={tools} popovers={popovers} density={density} arrange={arrange} query={assetQuery} plans={plans} planLabel={planLabel}
              stamp={stamp} page={page} pages={pages}
              categories={categories} reviewFields={meta.review_fields}
              tagClearHref={query.tag?.length ? galleryUrl(params, { tag: null }) : null} medialess={medialess}
              revision={catalog?.revision ?? null} readonlyReason={access ? `${access}，無法修改圖錄。` : null}
              selected={setId || reviewPath || planId} assetUrl={assetUrl} planUrl={planUrl} rememberOrigin={rememberOrigin}
              onOpenSet={(id, snapshot) => navigateFilters(setChanges(id), false, snapshot)}
              onSelectFiles={() => {
                const changes = { ...gallerySelectionClear, sets: 'files' };
                navigateFilters(changes, true);
                return galleryUrl(params, changes);
              }}
              drag={drag} clearSelectionSignal={clearSelectionSignal}
              startDrag={startDrag}
              onManageAction={showNotice} />
        </StackGallery>
      <AccessNote meta={meta} className="gallery-readonly" />
    </section>
    {savedViews.dialog}
    {showCandidates && <SetCandidateReview onClose={() => setCandidateProject(null)} onNotice={showNotice}
      onSkipped={(key, title) => showNotice({ message: `已略過「${title}」`, undoable: true, restoreCandidate: key })}
      receipt={<><AccessNote meta={meta} className="gallery-readonly" />{notice && <div className="set-candidate-receipt">
        <span role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.message}</span>
        {notice.undoable && <button type="button" className="button quiet" disabled={undoing} onClick={() => void handleUndo()}>復原</button>}
      </div>}</>} />}
    {reviewOpen && <ReviewDrawer quickLook path={reviewPath} setPanel={SetDrawer} setId={setId || undefined} showSet={showSet || !reviewPath} setPage={false} writable={writable} expanded
      onClose={close} onExpand={open => { if (!open) close(); }}
      onOpenSet={id => navigateFilters(setChanges(id), true)}
      onDetach={() => { if (selected) navigateFilters(quickLookChanges(selected), true); else close(); }}
      memberUrl={(path, id) => assetUrl(path, true, id)}
      moveShortcutBlocked={false} onManageAction={showNotice} navigation={navigation} onSaved={onSaved}
      notice={notice} undoing={undoing} onUndo={() => void handleUndo()} />}
    {planId && (plan ? <PlanPanel plan={plan} planning={meta.planning} categories={categories} assetUrl={assetUrl} onClose={close} />
      : <Dialog title={`${planLabel}詳情`} open onClose={close}>
        {catalogResult.resource.state === 'loading' ? <Skeleton variant="detail" label={`讀取${planLabel}…`} />
          : catalogResult.resource.state === 'error' ? <Failure error={catalogResult.resource.error} retry={catalogResult.retry} />
            : <Empty title="找不到這筆紀錄" />}
      </Dialog>)}
    {planning && creating !== null && <CreatePlan revision={creating} writable={writable} planning={meta.planning} categories={nodes} maxLeaf={taxonomy?.max_leaf ?? null}
      onCreateCategory={taxonomyEditable ? (label, parent) => handleCreateCategory(parent, label) : undefined}
      initialCategory={category && categories.has(category) ? category : null}
      onClose={() => setCreating(null)} onSaved={item => {
        setCreating(null);
        navigateFilters({ ...gallerySelectionClear, plan: item.id });
        showNotice({ message: `已新增${planLabel}「${item.title}」`, undoable: true });
      }} />}
    {rehome && (
      <RehomePopover
        key={rehome.node.id}
        meta={meta}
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
      notice={overlayOpen || showCandidates ? null : notice}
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

