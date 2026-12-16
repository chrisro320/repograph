import { t, number } from '../../i18n';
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
import { focusInOverlay, focusOrigin, returnFocus } from '../../design/outsideDismiss';
import type { FocusOrigin } from '../../design/outsideDismiss';
import { Failure } from '../../shared/ui';
import { HygieneJob } from '../../shared/HygieneJob';
import { orphanLabels } from '../../shared/format';
import { planningAvailable } from '../../shared/planning';
import { inferredZoneLabel, zoneLabel } from '../../shared/zones';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import { findCategoryNode } from '../../shared/categoryPreview';
import { followRenamedAsset } from '../../shared/InlineName';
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
import { LinkedFolders } from './LinkedFolders';
import { GalleryPath } from './GalleryFolders';
import { densityLabels, useGalleryLayout } from './galleryLayout';
import { galleryCardLinks, gallerySelectionClear, galleryUrl, navigateFilters, quickLookChanges, setChanges } from './galleryRoutes';
import { activeFilters, filteredPlans, galleryFilterParams, galleryPageQuery, galleryStatusOptions, kindOptions, readQuery, refOptions, sortOptions } from './galleryQuery';
import { onlyPlans } from './gallerySelection';
import { SetCandidateReview } from './SetCandidateReview';
import { SetDrawer } from './SetDrawer';
import { StackGallery, stackSession } from './StackDrag';
import { GalleryTrash } from './GalleryTrash';
import { useGalleryImport } from './GalleryImport';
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
  const opener = useRef<FocusOrigin | null>(null);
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
  useLayoutEffect(() => { cancelDrag(); }, [cancelDrag, catalog?.revision]);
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
  const [imported, setImported] = useState<string | null>(null);
  const fileDrop = useGalleryImport({
    category, categories, revision: catalog?.revision, blocked: access, onNotice: showNotice,
    onImported(path) {
      setClearSelectionSignal(count => count + 1);
      setImported(path);
    },
  });
  const branch = useMemo(() => category ? findCategoryNode(nodes, category)?.children ?? emptyCategories : nodes, [nodes, category]);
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
      if (window.location.hash !== hash || !origin?.element.isConnected || focusInOverlay()) return;
      if (!returnFocus(origin)) returnFocus(origin, origin.element.closest('.plate')?.querySelector<HTMLElement>('.plate-link'));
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
    opener.current = focusOrigin(event.currentTarget);
  }, []);
  const dragRevision = catalog?.revision;
  const stackDrag = useMemo(() => drag?.kind === 'assets' ? stackSession(drag, dragRevision) : undefined, [drag, dragRevision]);
  const onSaved = (path: string, result: AssetMeta, revision: string, stamped: boolean) => {
    setStamp(stamped ? { path, revision, status: result.status } : null);
    showNotice({ message: stamped ? t.assets.gallery.assetReviewStatusUpdated : t.assets.gallery.reviewDetailsSaved, undoable: true });
  };
  const announceJudgeDone = useCallback((job: JudgeJob) => {
    api.refreshCatalog();
    if (!job.target) return;
    const targetLabel = categoryPath(categories, job.target);
    if (job.suggested > 0) {
      showNotice({
        message: t.assets.gallery.rehomeComplete(job.suggested, targetLabel),
        undoable: false,
        queueHref: href('inbox', { queue: 'assets', category: job.target }),
        queueLabel: t.assets.gallery.goToReview,
        durationMs: 10000,
      });
    } else {
      showNotice({
        message: t.assets.gallery.rehomeNone(targetLabel),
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
            message: t.assets.gallery.rehomeFailed(next.error ?? t.assets.gallery.aiClassificationFailed),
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
        showNotice({ message: t.assets.gallery.skippedAssetSetCandidateRestored, undoable: false });
        return;
      }
      const result = await api.undo();
      window.dispatchEvent(new window.Event('repograph:undo'));
      if (notice?.rename) followRenamedAsset(notice.rename.to, notice.rename.from, result.revision);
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
      showNotice({ message: t.assets.shared.lastActionUndone, undoable: false, durationMs: 4000 });
    } catch (error) {
      const message = error instanceof RequestError && error.status === 409 ? error.message : errorMessage(error);
      showNotice({ message, undoable: !!restoreCandidate, restoreCandidate, tone: 'error', durationMs: 5000 });
    } finally {
      undoingRef.current = false;
      setUndoing(false);
    }
  }, [writable, setId, planId, notice?.restoreCandidate, notice?.rename, showNotice]);

  async function handleCreateCategory(parent: string | null, label: string, note?: string) {
    await requireProjectConfig(meta, t.assets.gallery.newClassification);
    const { item } = await api.createAssetCategory({ parent, label, note: note || undefined }, catalog?.revision);
    const sources = parent ? [parent] : query.category?.length === 1 ? [query.category[0]] : undefined;
    showNotice({
      message: t.assets.taxonomy.created(label),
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
      message: label !== node.label ? t.assets.taxonomy.renamed(node.label, label) : t.assets.taxonomy.descriptionUpdated(label),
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
        message: parent ? t.assets.taxonomy.movedUnder(label, categoryPath(categories, parent)) : t.assets.taxonomy.movedTop(label),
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
        message: t.assets.taxonomy.deleted(node.label, item ? categoryPath(categories, item.id) : null),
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
      const targetLabel = targetCategory ? categoryPath(categories, targetCategory) : t.assets.shared.unsorted;
      showNotice({
        message: payload.count === 1 && payload.singleLabel
          ? t.assets.taxonomy.movedItem(payload.singleLabel, targetLabel)
          : t.assets.taxonomy.movedCount(payload.count, targetLabel),
        undoable: true,
      });
    } catch (error) {
      showNotice({ message: errorMessage(error), undoable: false, tone: 'error', durationMs: 5000 });
    }
  }

  function openRehomeFor(target: { id: string; label: string; sources?: string[] } | TaxNode) {
    setRehomeError('');
    const live = findCategoryNode(nodes, target.id);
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
          message: t.assets.taxonomy.rehomeStarted(label),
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
  const filterLabels: Record<string, string> = { status: t.assets.gallery.review, kind: t.assets.gallery.type, zone: t.assets.gallery.zone, ref: t.assets.gallery.usage, tag: t.assets.shared.tags, suggested: t.assets.shared.suggestionsToReview, suggestion: t.assets.shared.suggestedCategory, archived: t.assets.gallery.includesArchived };
  const statusOptions = useMemo(() => galleryStatusOptions(planning ? planLabel : null), [planning, planLabel]);
  const filterChoices: Record<string, Record<string, string>> = { status: statusOptions, kind: kindOptions, zone: zoneChoices, ref: refOptions,
    tag: Object.fromEntries(taxonomy?.tags.map(tag => [tag.id, tag.label]) ?? []) };
  const filterFields = filters.filter(key => key !== 'category' && (!plannedOnly || key !== 'status'));
  const resetSearch = { q: null, kind: null, zone: null, status: plannedOnly ? 'planned' : null, tag: null, ref: null, orphan: null, archived: null, suggested: null, suggestion: null, view: null };
  const filterCount = filterFields.length + Number(showArchived);
  const unsorted = category ? 0 : taxonomy?.counts.assets.none ?? 0;
  const folders = !plannedOnly && !query.q && !filterCount && (branch.length || unsorted)
    ? {
        nodes: branch, unsorted, params,
        sample: unsorted ? [...(taxonomy?.unjudged_previews?.assets ?? []), ...(firstPage?.items.filter(item => item.category === null) ?? [])]
          .filter(item => item.kind === 'image') : [],
        onDropAssets: writable && catalog ? handleDropAssets : undefined,
        assetsLabel: page && !page.total && !plans.length && assetQuery.descendants === false ? undefined
          : !category ? t.assets.taxonomy.allAssets : query.descendants === false ? t.assets.gallery.thisCategoryOnly : t.assets.shared.assets,
      }
    : null;
  useCommandSection({
    title: t.assets.gallery.galleryView,
    commands: [
      ...densityLabels.filter(([value]) => value !== density).map(([value, label]) => ({ label: t.assets.gallery.changeDensity(label), run: () => setDensity(value) })),
      arrange === 'grid' ? { label: t.assets.gallery.useMasonryLayout, run: () => setArrange('masonry'), frequent: true } : { label: t.assets.gallery.useStandardCards, run: () => setArrange('grid'), frequent: true },
      ...plannedOnly ? [] : [query.sets ? { label: t.assets.gallery.expandIntoIndividualFiles, detail: t.assets.gallery.listEachFileInAssetSetsIndividually, run: () => navigateFilters({ sets: 'files' }), frequent: true }
        : { label: t.assets.gallery.stackIntoAssetSets, run: () => navigateFilters({ sets: 'collapse' }), frequent: true }],
      ...plannedOnly ? [{ label: t.assets.gallery.showAssets, run: () => navigateFilters({ status: null, plan: null, view: null }) }]
        : planning ? [{ label: t.assets.gallery.showPlans(planLabel), run: () => navigateFilters({ ...gallerySelectionClear, status: 'planned', view: null }) }] : [],
      ...filterCount > 0 || query.q ? [{ label: t.assets.gallery.clearFilters, run: () => navigateFilters(resetSearch) }] : [],
    ],
  }, sectionLevel.page);
  const savedViews = useSavedViewControls({
    repoRoot: meta.repo_root, target: 'assets', params: filterParams, activeId: params.get('view'),
    labels: { category: id => categoryPath(categories, id), zone: id => zoneLabel(zones.find(zone => zone.id === id) ?? { id, label: id }), planned: planning ? planLabel : null },
    onNotice: message => showNotice({ message, undoable: false, durationMs: 4500 }),
  });
  const tools = <>
    <FilterText initial={query.q ?? ''} hash={hash} snapshot={requestedHash} />
    {category && branch.length > 0 && (query.q ? <span>{t.assets.gallery.searchIncludesChildren}</span> :
      <label className="gallery-category-scope"><input type="checkbox" checked={query.descendants !== false}
        onChange={event => navigateFilters({ ...gallerySelectionClear, descendants: event.target.checked ? '1' : '0', view: null })} />
        {t.assets.gallery.includeChildren}</label>)}
    {planning && <SlidingSelection className="atlas-switch gallery-content-mode" role="group" aria-label={t.assets.gallery.browseContent}>
      <button type="button" aria-pressed={!plannedOnly} onClick={() => { if (plannedOnly) navigateFilters({ status: null, plan: null, view: null }); }}>{t.assets.shared.assets}</button>
      <button type="button" aria-pressed={plannedOnly} onClick={() => { if (!plannedOnly) navigateFilters({ ...gallerySelectionClear, status: 'planned', view: null }); }}>{planLabel}</button>
    </SlidingSelection>}
    <button type="button" className="button filter-trigger" popoverTarget="gallery-filters"
      aria-label={filterCount > 0 ? t.assets.gallery.filterCount(filterCount) : t.assets.gallery.filter}>
      <SlidersHorizontal size={16} aria-hidden="true" />{t.assets.gallery.filter}{filterCount > 0 && <span>{number.format(filterCount)}</span>}</button>
    <label className="sort-control">{t.assets.gallery.sort}<select aria-label={t.assets.gallery.sortAssets} value={query.sort ?? '-mtime'} onChange={e => navigateFilters({ sort: e.target.value })}>
      {Object.entries(sortOptions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select><ChevronDown size={14} aria-hidden="true" /></label>
    <button type="button" className="button display-trigger" popoverTarget="gallery-display">{t.assets.gallery.display}<ChevronDown size={14} aria-hidden="true" /></button>
  </>;
  const popovers = <>
    <div className="gallery-filters" popover="auto" id="gallery-filters" aria-label={t.assets.gallery.filters}>
      <FilterSelect name="status" label={t.assets.gallery.reviewStatus} all={t.assets.gallery.anyReviewStatus} value={query.status?.join(',') ?? ''} choices={statusOptions} />
      <FilterSelect name="kind" label={t.assets.gallery.fileType} all={t.assets.gallery.anyFileType} value={query.kind?.join(',') ?? ''} choices={kindOptions} />
      <FilterSelect name="zone" label={t.assets.gallery.projectZone} all={t.assets.gallery.anyProjectZone} value={query.zone?.join(',') ?? ''} choices={zoneChoices} />
      <FilterSelect name="ref" label={t.assets.gallery.usage} all={t.assets.gallery.anyUsage} value={query.ref?.join(',') ?? ''} choices={refOptions} />
      <label className="gallery-show-archived"><input type="checkbox" checked={showArchived} onChange={event => navigateFilters({ archived: event.target.checked ? '1' : null })} />{t.assets.gallery.includeArchived}</label>
      {taxonomy && <GalleryTags tags={taxonomy.tags} selected={query.tag} params={params} />}
      {filterCount > 0 && <div className="gallery-active-filters" aria-label={t.assets.gallery.currentFilters}>{[...filterFields, ...(showArchived ? ['archived'] : [])].map(key => {
        const raw = filterParams.get(key);
        const value = key === 'suggestion' ? categoryPath(categories, raw) : filterChoices[key] && raw ? t.assets.gallery.filterValues(raw.split(',').map(part => filterChoices[key][part]).filter(Boolean)) : '';
        const label = value ? t.assets.gallery.filterDescription(filterLabels[key], value) : filterLabels[key];
        return <button type="button" key={key} title={t.assets.gallery.removeFilter(label)} aria-label={t.assets.gallery.removeFilter(label)}
          onClick={() => navigateFilters(key === 'ref' ? { ref: null, orphan: null, view: null } : { [key]: null, view: null })}>{label}<X size={14} aria-hidden="true" /></button>;
      })}</div>}
      <div className="gallery-filter-actions">
        {savedViews.saveAction}
        {(filterCount > 0 || query.q) && <button type="button" className="button quiet clear-filters" onClick={() => navigateFilters(resetSearch)}>{t.assets.gallery.clearFilters}</button>}
      </div>
    </div>
    <div className="gallery-display" popover="auto" id="gallery-display" aria-label={t.assets.gallery.displaySettings}>
      {!plannedOnly && <div className="gallery-display-row">
        <span id="gallery-group-label">{t.assets.gallery.group}</span>
        <SlidingSelection className="atlas-switch" role="group" aria-labelledby="gallery-group-label">
          <button type="button" aria-pressed={!!query.sets} onClick={() => navigateFilters({ sets: 'collapse' })}>{t.assets.gallery.stackIntoSets}</button>
          <button type="button" aria-pressed={!query.sets} onClick={() => navigateFilters({ sets: 'files' })}>{t.assets.gallery.individualFiles}</button>
        </SlidingSelection>
      </div>}
      <div className="gallery-display-row">
        <span id="gallery-density-label">{t.assets.gallery.size}</span>
        <SlidingSelection className="atlas-switch" role="group" aria-labelledby="gallery-density-label">{densityLabels.map(([value, label]) =>
          <button type="button" key={value} aria-label={t.assets.gallery.densityCards(label)} aria-pressed={density === value} onClick={() => setDensity(value)}>{label}</button>)}
        </SlidingSelection>
      </div>
      <div className="gallery-display-row">
        <span id="gallery-layout-label">{t.assets.gallery.layout}</span>
        <SlidingSelection className="atlas-switch" role="group" aria-labelledby="gallery-layout-label">
          <button type="button" aria-pressed={arrange === 'grid'} onClick={() => setArrange('grid')}>{t.assets.gallery.standardCards}</button>
          <button type="button" aria-pressed={arrange === 'masonry'} onClick={() => setArrange('masonry')}>{t.assets.gallery.masonry}</button>
        </SlidingSelection>
      </div>
    </div>
  </>;
  return <div className="atlas-layout gallery-feature" {...fileDrop.handlers}>
    <PointerDragOverlay drag={dragSession} ghost={ghost} className="gallery-feature" />
    {taxonomy ? <GalleryCategoryRail open={directoryOpen} taxonomy={taxonomy} categories={categories} params={params} value={category}
      editable={taxonomyEditable || !writable} writable={writable} canJudge={meta.judge} drag={drag} judgeJob={judgeJob}
      startDrag={startDrag}
      onCreateCategory={handleCreateCategory} onRenameCategory={handleRenameCategory} onReparentCategory={handleReparentCategory}
      onDeleteCategory={handleDeleteCategory} onDropAssets={handleDropAssets} onOpenRehome={openRehomeFor} />
      : <AtlasDirectory id="assets-directory" open={directoryOpen}>{taxonomyResult.resource.state === 'error' ? <p className="muted">{t.assets.gallery.couldNotLoadTheDirectory}</p> : <Skeleton variant="tree" label={t.assets.gallery.loadingCategories} />}</AtlasDirectory>}
    <div className="atlas-workspace gallery-workspace">
    <section className="work-main gallery-page" aria-label={t.assets.gallery.gallery2}>
      {fileDrop.feedback}
      <PageHeading name={plannedOnly ? t.assets.gallery.planCount(plans.length, planLabel) : page ? t.assets.gallery.assetAndPlanCounts(page.total, !!query.sets, plans.length, planLabel) : t.assets.gallery.assetCatalog}
        title={category ? <><GalleryPath category={category} categories={categories} params={params} />{plannedOnly && ` · ${planLabel}`}</>
          : plannedOnly ? planLabel : t.assets.gallery.gallery2}
        tools={<>
          {savedViews.picker}
          {!!meta.linked_media?.length && <LinkedFolders folders={meta.linked_media} onBrowse={(path, snapshot) => {
            navigateFilters({ ...gallerySelectionClear, ...resetSearch, q: `${path}/`, category: null, descendants: null, status: null, sets: 'files' }, false, snapshot);
          }} onRevoke={(path, snapshot) => {
            if (query.q === `${path}/`) navigateFilters({ ...gallerySelectionClear, q: null }, true, snapshot);
          }} />}
          {canFindCandidates && <button type="button" className="button quiet" aria-haspopup="dialog"
            onClick={() => setCandidateProject(meta.repo_root)}>{t.assets.gallery.findPossibleAssetSets}</button>}
          <JudgeEntryButton meta={meta} scope="assets" taxonomy={taxonomy} />
          {plannedOnly && <><button type="button" className="button primary"
            disabled={!catalog} aria-describedby={!catalog ? 'gallery-add-plan-status' : undefined}
            onClick={() => { if (catalog) setCreating(catalog.revision); }}><Plus size={16} aria-hidden="true" />{t.assets.planning.create(planLabel)}</button>
            {!catalog && <span className="muted" id="gallery-add-plan-status">{catalogResult.resource.state === 'error' ? t.assets.gallery.couldNotLoadTheCatalog : t.assets.gallery.loadingCatalog}</span>}</>}
        </>} />
      {showOrphans && <section className="orphan-filter" aria-label={t.assets.gallery.orphanedAssetCategories}><b>{t.assets.gallery.orphanedAssetsAcrossTheRepository}</b>
        {hygiene.resource.state === 'error' ? <Failure error={hygiene.resource.error} retry={hygiene.retry} /> : !orphans ? <small>{t.assets.gallery.categoryCountsAppearAfterTheHealthCheck}</small> :
          <SlidingSelection look="chip" role="group" aria-label={t.assets.gallery.filterOrphanedAssetsByReferences}>{([['', t.common.all, orphans.total], ['silent', orphanLabels.silent, orphans.silent], ['indirect', orphanLabels.indirect, orphans.indirect]] as const).map(([key, label, count]) =>
            <button type="button" key={label} aria-pressed={(orphanClass ?? '') === key} onClick={() => navigateFilters({ orphan: key })}>{label} <span>{number.format(count)}</span></button>)}</SlidingSelection>}
      </section>}
      {catalogResult.resource.state === 'error' && !catalog && <Failure error={catalogResult.resource.error} retry={catalogResult.retry} />}
      {taxonomyResult.resource.state === 'error' && <Failure error={taxonomyResult.resource.error} retry={taxonomyResult.retry} />}
      {showOrphans && report && report.state !== 'ready' && <HygieneJob progress={report.progress} />}
        <StackGallery session={writable ? stackDrag : undefined} notice={showNotice}>
            <GalleryWall filterKey={filterKey} folders={folders} tools={tools} popovers={popovers} density={density} arrange={arrange} query={assetQuery} plans={plans} planLabel={planLabel}
              stamp={stamp} page={page} pages={pages}
              categories={categories} reviewFields={meta.review_fields}
              tagClearHref={query.tag?.length ? galleryUrl(params, { tag: null }) : null} medialess={medialess}
              revision={catalog?.revision ?? null} readonlyReason={access ? t.assets.gallery.catalogReadonly(access) : null}
              selected={setId || reviewPath || planId} assetUrl={assetUrl} planUrl={planUrl} rememberOrigin={rememberOrigin}
              onOpenSet={(id, snapshot) => navigateFilters(setChanges(id), false, snapshot)}
              drag={drag} clearSelectionSignal={clearSelectionSignal} imported={imported} onRevealed={() => setImported(null)}
              startDrag={startDrag}
              onManageAction={showNotice} />
        </StackGallery>
      <GalleryTrash drag={drag} writable={writable} revision={catalog?.revision} onNotice={showNotice}
        onDiscarded={() => setClearSelectionSignal(count => count + 1)} />
      {!showCandidates && !reviewOpen && !(planning && creating !== null) && !rehome && <AccessNote meta={meta} />}
    </section>
    {savedViews.dialog}
    {showCandidates && <SetCandidateReview onClose={() => setCandidateProject(null)} onNotice={showNotice}
      onSkipped={(key, title) => showNotice({ message: t.assets.gallery.skipped(title), undoable: true, restoreCandidate: key })}
      receipt={<><AccessNote meta={meta} />{notice && <div className="set-candidate-receipt">
        <span role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.message}</span>
        {notice.undoable && <button type="button" className="button quiet" disabled={undoing} onClick={() => void handleUndo()}>{t.common.undo}</button>}
      </div>}</>} />}
    {reviewOpen && <ReviewDrawer quickLook path={reviewPath} setPanel={SetDrawer} setId={setId || undefined} showSet={showSet || !reviewPath} setPage={false} writable={writable} expanded
      onClose={close} onExpand={open => { if (!open) close(); }}
      onOpenSet={id => navigateFilters(setChanges(id), true)}
      onDetach={() => { if (selected) navigateFilters(quickLookChanges(selected), true); else close(); }}
      memberUrl={(path, id) => assetUrl(path, true, id)}
      moveShortcutBlocked={false} onManageAction={showNotice} navigation={navigation} onSaved={onSaved}
      notice={notice} undoing={undoing} onUndo={() => void handleUndo()} />}
    {planId && (plan ? <PlanPanel plan={plan} planning={meta.planning} categories={categories} assetUrl={assetUrl} onClose={close} />
      : <Dialog title={t.assets.planning.details(planLabel)} open onClose={close}>
        {catalogResult.resource.state === 'loading' ? <Skeleton variant="detail" label={t.assets.planning.loading(planLabel)} />
          : catalogResult.resource.state === 'error' ? <Failure error={catalogResult.resource.error} retry={catalogResult.retry} />
            : <Empty title={t.assets.gallery.recordNotFound} />}
      </Dialog>)}
    {planning && creating !== null && <CreatePlan revision={creating} writable={writable} planning={meta.planning} categories={nodes} maxLeaf={taxonomy?.max_leaf ?? null}
      onCreateCategory={taxonomyEditable ? (label, parent) => handleCreateCategory(parent, label) : undefined}
      initialCategory={category && categories.has(category) ? category : null}
      onClose={() => setCreating(null)} onSaved={item => {
        setCreating(null);
        navigateFilters({ ...gallerySelectionClear, plan: item.id });
        showNotice({ message: t.assets.planning.created(planLabel, item.title), undoable: true });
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

