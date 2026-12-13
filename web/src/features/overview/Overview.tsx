import { t, number, percent } from '../../i18n';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import {
  ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, CodeXml, Database, EyeOff, Files, FileText, Folder,
  GripVertical, HardDrive, Images, List, Pencil, Plus, RefreshCw, RotateCcw, Search, X,
} from 'lucide-react';
import type { DocSummary, KeyDoc, Meta, Overview as OverviewData, SizeEntry, Taxonomy, ZoneSummary } from '@contract';
import { api, loadRead, thumbUrl } from '../../api';
import { errorMessage, useRead, useRescan } from '../../api/hooks';
import { ArrowLink, Button, Empty, PageHeading, Skeleton } from '../../design/ui';
import { usePresenceMotion, useSwitchMotion } from '../../design/motion';
import { href } from '../../routes';
import { bytes, roles } from '../../shared/format';
import { HygieneJob } from '../../shared/HygieneJob';
import { radarScanState } from '../../shared/healthVital';
import { reviewQuery } from '../../shared/inboxCounts';
import { prepareImage } from '../../shared/imagePreparation';
import { ContactImage } from '../../shared/previews';
import { Failure } from '../../shared/ui';
import { SlidingSelection } from '../../shared/SlidingSelection';
import type { ManageNotice } from '../../shared/manageNotice';
import { UndoBar } from '../../shared/UndoBar';
import { DocPicker } from '../../shared/DocPicker';
import { canOrganize, requireProjectConfig } from '../../shared/projectConfig';
import { zoneLabel } from '../../shared/zones';
import { CategoryPreviewPopover, useCategoryPreview } from '../../shared/CategoryPreviewPopover';
import { findCategoryNode, taxonomyHasVisuals } from '../../shared/categoryPreview';
import { PointerDragOverlay, pointerDropLabel, usePointerDrag, usePointerDrop } from '../../shared/pointerDrag';
import { categoryHref, OverviewSearch } from './OverviewSearch';
import { compositionSegments, layoutTreemap, lensParam, planOverviewSpace, spaceLens, spaceLenses, zoneHref } from './treemap';
import type { OverviewSpace, SpaceLens, SpaceTile } from './treemap';
import { useJudgeOverview } from './judgeOverview';
import { prepareWorkLists, WorkLists } from './WorkLists';
import {
  isCustomCardOrder, loadCardOrder, moveCardInOrder, resetCardOrder,
  resolveOverviewModules, saveCardOrder, stepCardInOrder,
} from './modules';
import type { OverviewCardId } from './modules';
import {
  AssistantModule, CoreJumpStrip, ExtensionsStrip, InboxModule,
  JudgingModule, OverviewPanelModule, UnitsModule,
} from './OverviewBlocks';
import './overview.css';

interface ModuleCardEntry {
  id: OverviewCardId;
  label: string;
  node: ReactNode;
}

export async function prepareOverview(repoRoot: string, signal: AbortSignal) {
  const counts = loadRead('assets', [{ ...reviewQuery, limit: 1 }]);
  const workLists = prepareWorkLists(repoRoot);
  const units = loadRead('units', []);
  const coverWork = Promise.allSettled([loadRead('overview', []), loadRead('taxonomy', [])]).then(async ([overview, tax]) => {
    if (signal.aborted) return;
    const zones = overview.status === 'fulfilled' ? overview.value.zones : [];
    const spaces = spaceLenses.map(lens => planOverviewSpace(zones, lens));
    const covers = new Map(spaces.flatMap(space => space.tiles.flatMap(({ cover }) => cover ? [[cover.path, cover] as const] : [])));
    const thumbnails = [...covers.values()].map(cover => prepareImage(thumbUrl(cover.path, 640, cover.mtime)));
    const { active } = spaces[0];
    if (tax.status === 'fulfilled') {
      const assets = populatedAssetCategories(tax.value);
      const documents = !assets.length && tax.value.docs.length
        ? await loadRead('docs', []).then(data => data.docs, () => null) : null;
      if (signal.aborted) return;
      const { items } = overviewCatalog(tax.value, assets, documents, active);
      for (const { cover } of items) if (cover) thumbnails.push(prepareImage(thumbUrl(cover.path, 128, cover.mtime)));
    }
    await Promise.all(thumbnails);
  });
  await Promise.allSettled([counts, workLists, coverWork, units]);
}

function withOverviewParams(params: URLSearchParams, patch: Record<string, string | null | undefined>) {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(patch)) {
    if (value == null || value === '') next.delete(key);
    else next.set(key, value);
  }
  return href('overview', next);
}

function EditableModuleArea({
  cards,
  editing,
  onReorder,
  onStep,
}: {
  cards: readonly ModuleCardEntry[];
  editing: boolean;
  onReorder: (fromId: OverviewCardId, toId: OverviewCardId) => void;
  onStep: (id: OverviewCardId, delta: -1 | 1) => void;
}) {
  const zoneRef = useRef<HTMLDivElement>(null);
  const { drag, start, ghost } = usePointerDrag<OverviewCardId>();
  const dragPayloadRef = useRef<OverviewCardId | null>(null);
  dragPayloadRef.current = drag?.payload ?? null;
  usePointerDrop(zoneRef, targetKey => {
    const from = dragPayloadRef.current;
    if (!from) return;
    onReorder(from, targetKey as OverviewCardId);
  });

  function beginDrag(event: ReactPointerEvent<HTMLDivElement>, card: ModuleCardEntry) {
    if (!editing) return;
    if ((event.target as Element | null)?.closest('button')) return;
    dragPayloadRef.current = card.id;
    start(event, () => ({ payload: card.id, preview: card.node }));
  }
  return <>
    <div ref={zoneRef} className={`ov-bento-grid${editing ? ' is-editing' : ''}`} data-count={cards.length} data-pointer-zone={editing ? '' : undefined}>
      {cards.map((card, index) => {
        const dragging = drag?.payload === card.id;
        return <div
          key={card.id}
          className={`ov-bento-cell${editing ? ' ov-edit-cell' : ''}`}
          data-module={card.id}
          data-pointer-source={editing ? '' : undefined}
          data-pointer-drop={editing ? card.id : undefined}
          data-dragging={dragging || undefined}
          onPointerDown={editing ? event => beginDrag(event, card) : undefined}
        >
          {editing && <div className="ov-card-edit-pill">
            <GripVertical size={14} className="ov-card-edit-icon" aria-hidden="true" />
            <button type="button" className="icon-button" disabled={index === 0} aria-label={t.overview.moveEarlier(card.label)}
              onClick={() => onStep(card.id, -1)}><ChevronLeft size={14} aria-hidden="true" /></button>
            <button type="button" className="icon-button" disabled={index === cards.length - 1} aria-label={t.overview.moveLater(card.label)}
              onClick={() => onStep(card.id, 1)}><ChevronRight size={14} aria-hidden="true" /></button>
          </div>}
          {editing && <div className="ov-drop-pill" data-pointer-feedback="">{pointerDropLabel({ action: 'position', target: index + 1 })}</div>}
          <div className="ov-edit-card-body" inert={editing}>{card.node}</div>
        </div>;
      })}
    </div>
    <PointerDragOverlay drag={drag} ghost={ghost} className="ov-drag-layer" />
  </>;
}

const compositionIcons = { media: Images, doc: FileText, code: CodeXml, data: Database };

function FileComposition({ totals }: { totals: OverviewData['totals'] }) {
  const segments = compositionSegments(totals);
  return <div className="ov-composition" role="group" aria-label={t.overview.fileComposition}>
    <div className="ov-totals">
      <span><Files size={16} aria-hidden="true" />{t.overview.fileCount(totals.files)}</span>
      <span><HardDrive size={16} aria-hidden="true" />{bytes(totals.bytes)}</span>
    </div>
    {segments.length > 0 && <div className="ov-breakdown">{segments.map(({ kind, label, count, share }) => {
      const Icon = compositionIcons[kind];
      return <div key={kind} className="ov-file-type" data-segment={kind}>
        <span><Icon size={16} aria-hidden="true" />{label}</span>
        <b>{number.format(count)}</b>
        <span className="ov-meter" aria-hidden="true"><i style={{ width: `${share}%` }} /></span>
        <span className="ov-percent">{percent.format(share / 100)}</span>
      </div>;
    })}</div>}
  </div>;
}

export default function Overview({ meta, params }: { meta: Meta; params: URLSearchParams }) {
  const { rescan, rescanning, error: rescanError } = useRescan();
  const { resource, retry } = useRead('overview', []);
  const classification = useJudgeOverview(meta);
  const { counts, taxonomyRead: taxonomy, reviewRead: review } = classification;
  const units = useRead('units', []);
  const unitTypes = units.resource.state === 'ready' ? units.resource.data.types : [];
  const data = resource.state === 'ready' ? resource.data : null;
  const lens = spaceLens(params.get('lens'));
  const space = useMemo(() => planOverviewSpace(data?.zones ?? [], lens), [data?.zones, lens]);
  const [editing, setEditing] = useState(false);
  const [orderState, setOrderState] = useState<{ root: string; ids: OverviewCardId[] }>(() => ({
    root: meta.repo_root,
    ids: loadCardOrder(meta.repo_root),
  }));
  const cardOrder = orderState.root === meta.repo_root ? orderState.ids : loadCardOrder(meta.repo_root);

  useEffect(() => {
    if (!editing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setEditing(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing]);
  const judgingEnabled = !meta.read_only && meta.judging.classify;
  const modulesSettled = units.resource.state !== 'loading' && (!judgingEnabled || classification.sectionReady
    || taxonomy.resource.state === 'error' || review.resource.state === 'error');

  if (!data || !modulesSettled) return <section className="work-main overview overview-bd2"><PageHeading title={meta.project_name}
    name={resource.state === 'error' ? t.overview.loadFailed : t.overview.loading} />
    {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Skeleton variant="panel" label={t.overview.loadingProject} />}</section>;

  const { project, totals, zones } = data;
  const tax = classification.taxonomy;
  const eligible = tax ? tax.counts.assets.total + tax.counts.docs.total : 0;
  const classified = tax && eligible ? Math.round((eligible - tax.counts.assets.none - tax.counts.docs.none) / eligible * 100) : null;
  const countsFailed = taxonomy.resource.state === 'error' || review.resource.state === 'error';
  const resolved = resolveOverviewModules({
    meta,
    unitTypes,
    data,
    judgingReady: classification.sectionReady,
  });

  const updateOrder = (next: OverviewCardId[]) => {
    setOrderState({ root: meta.repo_root, ids: next });
    saveCardOrder(meta.repo_root, next);
  };

  const handleResetOrder = () => {
    setOrderState({ root: meta.repo_root, ids: resetCardOrder(meta.repo_root) });
  };

  const status = tax && !eligible ? t.overview.noClassifiable
    : tax && !tax.assets.length && !tax.docs.length ? t.overview.noCategories
      : t.overview.classified(classified === null ? '—' : percent.format(classified / 100));

  const judgingProps = {
    meta,
    taxonomy: tax,
    batch: classification.batch,
    batchError: classification.batchError,
    canUndo: classification.canUndo,
    undone: classification.undone,
    retry: classification.retry,
    undoBatch: classification.undo,
  };

  const catalogNode = taxonomy.resource.state === 'error'
    ? <Failure error={taxonomy.resource.error} retry={taxonomy.retry} />
    : tax ? <CategoryCatalog taxonomy={tax} active={space.active} params={params} />
      : <Skeleton variant="cards" count={4} label={t.overview.loadingCatalog} />;

  const cardsById = new Map<OverviewCardId, ModuleCardEntry>();
  const hasJudge = resolved.activeIds.has('plugin.judging');
  if (hasJudge) {
    cardsById.set('judging', {
      id: 'judging',
      label: t.overview.organizeReview,
      node: <JudgingModule {...judgingProps} review={{ counts, failed: countsFailed }} />,
    });
  } else if (counts?.total !== 0) {
    cardsById.set('inbox', {
      id: 'inbox',
      label: t.overview.needsDecision,
      node: <InboxModule counts={counts} failed={countsFailed} />,
    });
  }
  if (resolved.activeIds.has('pack.units')) {
    cardsById.set('units', {
      id: 'units',
      label: unitTypes[0]?.label ?? t.overview.projectUnits,
      node: <UnitsModule unitTypes={unitTypes} />,
    });
  }
  if (resolved.activeIds.has('plugin.assistant')) {
    cardsById.set('assistant', {
      id: 'assistant',
      label: meta.assistants[0]?.label ?? t.overview.assistant,
      node: <AssistantModule meta={meta} />,
    });
  }
  if (resolved.activeIds.has('plugin.panels')) {
    cardsById.set('panels', {
      id: 'panels',
      label: t.overview.pluginComponents,
      node: <OverviewPanelModule meta={meta} />,
    });
  }
  cardsById.set('keyDocs', {
    id: 'keyDocs',
    label: t.overview.keyDocs,
    node: <section className="ov-mod ov-mod-docs" aria-labelledby="ov-bento-docs-title">
      <header className="ov-mod-head">
        <h2 id="ov-bento-docs-title"><FileText size={16} aria-hidden="true" />{t.overview.keyDocs}</h2>
        <div className="ov-mod-head-end">
          <ArrowLink to={href('docs')}>{t.overview.allDocs}</ArrowLink>
        </div>
      </header>
      <KeyDocuments docs={project.key_docs} meta={meta} />
    </section>,
  });
  const bentoCards: ModuleCardEntry[] = [];
  for (const id of cardOrder) {
    const card = cardsById.get(id);
    if (card) bentoCards.push(card);
  }
  const visibleCardIds = bentoCards.map(card => card.id);
  const customOrdered = isCustomCardOrder(cardOrder);

  return <section className="work-main overview overview-bd2">
    <PageHeading title={project.name} name={status} tools={<>
      <Button className="quiet" onClick={rescan} disabled={rescanning}>
        <RefreshCw size={16} className={rescanning ? 'spinning' : ''} aria-hidden="true" />{rescanning ? t.overview.rescanning : t.overview.rescan}
      </Button>
      {editing && customOrdered && <Button className="quiet" onClick={handleResetOrder}>
        <RotateCcw size={14} aria-hidden="true" />{t.overview.resetOrder}
      </Button>}
      <Button className="quiet ov-edit-toggle" aria-pressed={editing} onClick={() => setEditing(value => !value)}>
        {editing ? <Check size={14} aria-hidden="true" /> : <Pencil size={14} aria-hidden="true" />}
        {editing ? t.overview.doneEditing : t.overview.editLayout}
      </Button>
    </>} />
    <div className="ov-toolbar">
      <OverviewSearch zones={zones} keyDocs={project.key_docs} taxonomy={tax} />
      <FileComposition totals={totals} />
    </div>

    {meta.hygiene.state === 'error' && <HygieneJob progress={meta.hygiene} />}
    <CoreJumpStrip data={data} taxonomy={tax} scanState={radarScanState(meta, rescanning, rescanError)} />
    <WorkLists key={meta.repo_root} meta={meta} zones={zones} taxonomy={tax ? { state: 'ready', data: tax } : taxonomy.resource} plannedCount={data.catalog.planned} hideWhenEmpty />

    <EditableModuleArea
      cards={bentoCards}
      editing={editing}
      onReorder={(from, to) => updateOrder(moveCardInOrder(cardOrder, from, to))}
      onStep={(id, delta) => updateOrder(stepCardInOrder(cardOrder, visibleCardIds, id, delta))}
    />
    <div className="ov-bento-lower">
      <section>{catalogNode}</section>
      <ActiveSpace space={space} data={data} meta={meta} params={params} mode={params.get('zones')} />
    </div>
    <ExtensionsStrip items={resolved.extensions} />
  </section>;
}

const lensLabels: Record<SpaceLens, { label: string; title: string; share: string; total: string }> = {
  size: { label: t.overview.size, title: t.overview.sortSize, share: t.overview.shareSize, total: t.overview.mappedSize },
  structure: { label: t.overview.fileCountLabel, title: t.overview.sortCount, share: t.overview.shareFiles, total: t.overview.mappedFiles },
  heat: { label: t.overview.recentChanges, title: t.overview.sortRecent, share: t.overview.shareRecent, total: t.overview.recentChanges },
};

function mapMetric({ bytes: size, files, recent }: Pick<SpaceTile, 'bytes' | 'files' | 'recent'>, lens: SpaceLens) {
  return lens === 'size' ? bytes(size) : t.overview.fileCount(lens === 'heat' ? recent : files);
}

function tileDetails(tile: SpaceTile, lens: SpaceLens) {
  const metric = lens === 'heat' ? t.overview.recentAndTotal(tile.recent, tile.files) : t.overview.fileAndSize(tile.files, bytes(tile.bytes));
  return `${tile.label} · ${tile.role ? roles[tile.role] : t.overview.combinedZones} · ${metric} · ${lensLabels[lens].share} ${percent.format(tile.share / 100)}`;
}

function ActiveSpace({ data, space, meta, params, mode }: { data: OverviewData; space: OverviewSpace; meta: Meta; params: URLSearchParams; mode: string | null }) {
  const chart = useRef<HTMLDivElement>(null);
  const lensView = useRef<HTMLDivElement>(null);
  const [aspect, setAspect] = useState(0);
  const { lens } = space;
  const hasZones = space.active.length > 0;
  useSwitchMotion(lensView, lens);
  useLayoutEffect(() => {
    const node = chart.current;
    if (!node) return;
    const measure = () => {
      const { width, height } = node.getBoundingClientRect();
      if (width) setAspect(height ? width / height : 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasZones]);
  const tiles = useMemo(() => aspect ? layoutTreemap(space.tiles, aspect) : [], [space.tiles, aspect]);
  const listOpen = mode === 'all' || mode === 'rest';
  const overviewAt = (zones?: string) => withOverviewParams(params, { zones: zones ?? null, lens: lensParam(lens) ?? null });
  const choose = (next: SpaceLens) => { window.location.hash = withOverviewParams(params, { zones: mode ?? null, lens: lensParam(next) ?? null }); };
  const total = { files: space.activeFiles, bytes: space.activeBytes, recent: space.activeRecent };
  const rest = space.hiddenRemainder;
  return <section className="treemap-wrap" aria-labelledby="overview-map">
    <div className="bd2-section-head tm-head">
      <h2 id="overview-map">{space.allHidden ? t.overview.projectMap : t.overview.contentMap}</h2>
      {hasZones && <SlidingSelection className="atlas-switch tm-lens" role="group" aria-label={t.overview.mapBasis}>
        {spaceLenses.map(key => <button key={key} type="button" aria-pressed={lens === key} title={lensLabels[key].title}
          onClick={() => choose(key)}>{lensLabels[key].label}</button>)}
      </SlidingSelection>}
      <button className="bd2-quiet" type="button" aria-expanded={listOpen} aria-controls="overview-zone-list"
        onClick={() => { window.location.hash = overviewAt(listOpen ? undefined : 'all'); }}>
        <List size={16} aria-hidden="true" />{t.overview.allZoneCount(data.zones.length)}<ChevronDown size={14} aria-hidden="true" />
      </button>
    </div>
    {hasZones ? <div ref={lensView}>
      <div className="tm-total" aria-live="polite">{lensLabels[lens].total} <b>{mapMetric(total, lens)}</b></div>
      <div className="treemap" ref={chart}>{space.tiles.length ? tiles.map(tile => {
        const { x, y, w, h } = tile;
        return <a key={tile.id === null ? 'rest' : `zone:${tile.id}`} className="tm-cell" href={tile.to} aria-label={tileDetails(tile, lens)}
          style={{ '--x': `${x}%`, '--y': `${y}%`, '--w': `${w}%`, '--h': `${h}%` } as CSSProperties}>
          <div className={`tm-face ${tile.cover ? 'has-img' : tile.kind === 'muted' ? 'muted-tile' : tile.kind}`}>
            {tile.cover && <ContactImage path={tile.cover.path} kind="image" mtime={tile.cover.mtime} w={640} eager />}
            <div className="tm-copy">
              <span>{tile.role ? roles[tile.role] : t.overview.combinedZones}{lens === 'size' && ` · ${t.overview.fileCount(tile.files)}`}</span>
              <strong title={tile.label}>{tile.label}</strong>
            </div>
            <div className="tm-amount"><b>{mapMetric(tile, lens)}</b><span>{percent.format(tile.share / 100)}</span></div>
            <ArrowRight className="tm-corner" size={20} aria-hidden="true" />
          </div>
        </a>;
      }) : <Empty title={t.overview.noRecentFiles} />}</div>
      {rest && <a className="tm-remainder-bar" href={overviewAt('rest')}>
        <Folder size={16} aria-hidden="true" />{t.overview.remainingZones(rest.count)}
        <b>{mapMetric(rest, lens)}</b><span>{percent.format(rest.share / 100)}</span><ChevronRight size={16} aria-hidden="true" />
      </a>}
    </div> : <Empty title={t.overview.noZones} />}
    <HiddenStrip zones={space.hidden} hotspots={data.ephemeral_hotspots} totalBytes={data.totals.bytes} allZones={overviewAt('all')} />
    <SkippedFolders dirs={data.ignored_dirs} meta={meta} />
    {listOpen && <ZoneList key={mode} zones={mode === 'rest' ? space.remainder : data.zones} remainder={mode === 'rest'} allZones={overviewAt('all')} />}
  </section>;
}

function HiddenStrip({ zones, hotspots, totalBytes, allZones }: { zones: ZoneSummary[]; hotspots: SizeEntry[]; totalBytes: number; allZones: string }) {
  const [open, setOpen] = useState(false);
  const drawerExit = usePresenceMotion<HTMLDivElement>();
  const files = zones.reduce((sum, z) => sum + z.files, 0);
  if (!files) return null;
  const size = zones.reduce((sum, z) => sum + z.bytes, 0);
  const folders = [
    ...hotspots.map(h => ({ ...h, label: h.path, to: href('tree', { path: h.path, noise: 1 }) })),
    ...zones.filter(z => z.files > 0 && (!hotspots.length || z.role !== 'ephemeral'))
      .map(z => ({ path: z.id, label: zoneLabel(z), bytes: z.bytes, files: z.files, to: zoneHref(z) })),
  ].sort((a, b) => b.bytes - a.bytes);
  const largest = folders[0];
  const shownFiles = folders.reduce((sum, f) => sum + f.files, 0);
  const shownBytes = folders.reduce((sum, f) => sum + f.bytes, 0);
  const partial = shownFiles < files || shownBytes < size;
  const share = totalBytes ? size / totalBytes : 0;
  return <>
    <button type="button" className="tm-hidden" aria-expanded={open} aria-controls="overview-space-detail" onClick={() => setOpen(!open)}>
      <EyeOff size={20} aria-hidden="true" /><strong>{t.overview.hiddenFiles}</strong>
      <b>{t.overview.fileCount(files)}</b><b>{bytes(size)}</b>
      <span className="ov-meter" aria-hidden="true"><i style={{ width: `${share * 100}%` }} /></span>
      <span className="tm-hidden-share">{t.overview.projectShare} <b>{percent.format(share)}</b></span>
      <ChevronDown size={16} aria-hidden="true" />
    </button>
    {open && <div className="eph-drawer" id="overview-space-detail" ref={drawerExit}>
      <strong>{t.overview.hiddenReason}</strong>
      <div className="eph-drawer-head">
        <span>{partial
          ? t.overview.largestLocations(folders.length, shownFiles, files, bytes(shownBytes), bytes(size))
          : t.overview.allLocations(folders.length, files, bytes(size))}</span>
        <a href={allZones}>{t.overview.viewAllZones}</a>
      </div>
      {folders.map((f, i) => <a key={`${i}:${f.path}`} href={f.to}>
        <span>{f.label}</span><small>{t.overview.fileAndSize(f.files, bytes(f.bytes))}</small>
        <i aria-hidden="true"><i style={{ width: `${largest.bytes ? f.bytes / largest.bytes * 100 : 0}%` }} /></i>
      </a>)}
    </div>}
  </>;
}

function ignoreSource({ source, line }: OverviewData['ignored_dirs'][number]) {
  if (source.startsWith('builtin:')) return t.overview.builtinRules;
  if (source === 'CACHEDIR.TAG' || source.endsWith('/CACHEDIR.TAG')) return t.overview.cacheMarker(source);
  return t.overview.sourceLine(source, line);
}

function SkippedFolders({ dirs, meta }: { dirs: OverviewData['ignored_dirs']; meta: Meta }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [notice, setNotice] = useState<(ManageNotice & { change?: { path: string; revision: string } }) | null>(null);
  const drawerExit = usePresenceMotion<HTMLDivElement>();
  const editable = canOrganize(meta) && !meta.read_only;
  async function include(path: string) {
    if (busy || undoing) return;
    setBusy(path);
    try {
      await requireProjectConfig(meta, t.overview.includePath(path));
      const { revision } = await api.includeInScan({ path });
      setNotice({ message: t.overview.includedPath(path), undoable: true, change: { path, revision } });
    } catch (failure) {
      setNotice({ message: errorMessage(failure), undoable: false, tone: 'error' });
    } finally {
      setBusy(null);
    }
  }
  async function undo() {
    const change = notice?.change;
    if (busy || undoing || !change) return;
    setUndoing(true);
    try {
      if ((await api.planned()).revision !== change.revision) {
        setNotice({ message: t.overview.catalogChanged, undoable: false, tone: 'error' });
      } else {
        await api.undo();
        setNotice({ message: t.overview.undoIncluded(change.path), undoable: false });
      }
    } catch (failure) {
      setNotice({ message: errorMessage(failure), undoable: false, tone: 'error' });
    } finally {
      setUndoing(false);
    }
  }
  const bar = <UndoBar notice={notice} canJudge={false} canUndo={!busy && !undoing && !!notice?.change} undoing={undoing}
    onDismiss={() => setNotice(null)} onUndo={() => void undo()} />;
  if (!dirs.length) return bar;
  return <>
    <div className="eph-strip">
      <span className="eph-pill">{t.overview.unscannedFolders(dirs.length)}</span>
      <span className="eph-summary">{t.overview.skippedByRules}</span>
      <button type="button" className="bd2-quiet" aria-expanded={open} aria-controls="overview-skipped-folders" onClick={() => setOpen(!open)}>
        {open ? t.overview.collapseList : t.overview.expandList}</button>
    </div>
    {open && <div className="eph-drawer skipped-drawer" id="overview-skipped-folders" ref={drawerExit}>
      {dirs.map(dir => <div key={dir.path} className="skipped-row">
        <span><code title={dir.path}>{dir.path}/</code><small>{ignoreSource(dir)}</small></span>
        {editable && <Button className="quiet" disabled={!!busy || undoing} onClick={() => void include(dir.path)}>{busy === dir.path ? t.overview.including : t.overview.includeScan}</Button>}
      </div>)}
    </div>}
    {bar}
  </>;
}

function ZoneList({ zones, remainder, allZones }: { zones: ZoneSummary[]; remainder: boolean; allZones: string }) {
  const [text, setText] = useState('');
  const needle = text.trim().toLocaleLowerCase();
  const rows = zones.filter(z => `${zoneLabel(z)} ${z.id} ${roles[z.role]} ${z.description} ${z.paths.join(' ')}`.toLocaleLowerCase().includes(needle));
  return <div className="bd2-zone-list" id="overview-zone-list">
    <div className="bd2-zone-tools"><h3>{remainder ? t.overview.remainingZones(zones.length) : t.overview.allZones}</h3>
      {remainder && <a href={allZones}>{t.overview.showAllZones}</a>}
      <label className="bd2-search-box"><Search size={16} aria-hidden="true" />
        <input type="search" value={text} aria-label={t.overview.filterZones} placeholder={t.overview.filterZonePlaceholder} onChange={e => setText(e.target.value)} /></label>
    </div>
    {rows.length ? <table><caption className="visually-hidden">{t.overview.zoneList}</caption>
      <thead><tr><th scope="col">{t.overview.zone}</th><th scope="col">{t.overview.zoneRole}</th><th scope="col">{t.overview.files}</th><th scope="col">{t.overview.volume}</th></tr></thead>
      <tbody>{rows.map(z => <tr key={z.id}>
        <th scope="row"><a href={zoneHref(z)}>{zoneLabel(z)}</a></th>
        <td>{roles[z.role]}</td><td>{number.format(z.files)}</td><td>{bytes(z.bytes)}</td>
      </tr>)}</tbody>
    </table> : <p className="muted">{t.overview.noMatchingZones}</p>}
  </div>;
}

const populatedAssetCategories = (taxonomy: Taxonomy) => taxonomy.assets.filter(n => n.count + n.suggested > 0);

function overviewCatalog(taxonomy: Taxonomy, assetPopulated: Taxonomy['assets'], docs: DocSummary[] | null, active: ZoneSummary[]) {
  const docNodes = docs ? (() => {
    const counts = new Map<string, number>();
    for (const d of docs) {
      if (d.unit || !d.category) continue;
      const root = d.category.split('/')[0];
      counts.set(root, (counts.get(root) ?? 0) + 1);
    }
    return taxonomy.docs.map(n => ({ ...n, count: counts.get(n.id) ?? 0 })).filter(n => n.count > 0);
  })() : [];
  const scope = assetPopulated.length ? 'assets' : docNodes.length ? 'docs' : null;
  const title = scope === 'assets' ? t.overview.visualCatalog : scope === 'docs' ? t.overview.docCatalog : t.overview.zoneIndex;
  const items = scope === 'assets'
    ? [...assetPopulated].sort((a, b) => (b.count + b.suggested) - (a.count + a.suggested)).slice(0, 9)
      .map(n => ({ ...n, to: categoryHref('assets', [n]) }))
    : scope === 'docs'
      ? [...docNodes].sort((a, b) => b.count - a.count).slice(0, 9).map(n => ({ ...n, suggested: 0, to: categoryHref('docs', [n]) }))
      : active.slice(0, 9).map(z => ({ id: z.id, label: zoneLabel(z), count: z.files, suggested: 0, cover: z.cover, to: zoneHref(z) }));
  return { scope, title, items };
}

function CategoryCatalog({ taxonomy, active, params }: { taxonomy: Taxonomy; active: ZoneSummary[]; params: URLSearchParams }) {
  const assets = useMemo(() => populatedAssetCategories(taxonomy), [taxonomy]);
  const docs = useRead('docs', !assets.length && taxonomy.docs.length ? [] : null);
  const documents = docs.resource.state === 'ready' ? docs.resource.data.docs : null;
  const { scope, title, items } = useMemo(() => overviewCatalog(taxonomy, assets, documents, active), [taxonomy, assets, documents, active]);
  const visuals = useMemo(() => scope === 'assets' && taxonomyHasVisuals(taxonomy.assets), [scope, taxonomy.assets]);
  const preview = useCategoryPreview(!visuals);
  return <>
    <div className="bd2-section-head">
      <h2>{title}</h2>
      {scope === 'assets' ? <ArrowLink to={href('assets')}>{t.overview.gallery}</ArrowLink>
        : scope === 'docs' ? <ArrowLink to={href('docs')}>{t.overview.shelf}</ArrowLink>
          : <ArrowLink to={withOverviewParams(params, { zones: 'all' })}>{t.overview.allZones}</ArrowLink>}
    </div>
    {items.length ? <div className="cat-tiles">{items.map(n => {
      const taxNode = visuals ? findCategoryNode(taxonomy.assets, n.id) : null;
      return <a
        key={n.id}
        className="cat-tile"
        href={n.to}
        onPointerEnter={taxNode ? event => preview.enter({ node: taxNode, anchor: event.currentTarget }, event) : undefined}
        onPointerLeave={taxNode ? event => preview.leave(event.currentTarget) : undefined}
        onClick={() => preview.dismiss()}
      >
        <span className="cat-cover" aria-hidden="true">
          {n.cover ? <ContactImage path={n.cover.path} kind="image" mtime={n.cover.mtime} w={128} eager /> : <Folder size={24} />}
        </span>
        <strong title={taxNode ? undefined : n.label}>{n.label}</strong>
        <span className="cat-count">{scope === 'assets' ? t.overview.assetCount(n.count) : t.overview.fileCount(n.count)}
          {n.suggested > 0 && <b className="pending-ink" aria-label={t.overview.pendingItems(n.suggested)}>+{number.format(n.suggested)}</b>}
        </span>
        <ChevronRight className="cat-arrow" size={16} aria-hidden="true" />
      </a>;
    })}</div> : <p className="muted">{t.overview.noCategoriesOrZones}</p>}
    {visuals && <CategoryPreviewPopover controller={preview} onSelect={entry => { window.location.hash = categoryHref('assets', [entry]); }} />}
  </>;
}

function KeyDocStatus({ doc }: { doc: KeyDoc }) {
  return <>
    {doc.maturity === 'archived' && <small className="doc-chip-status">{t.overview.keyDocArchived}</small>}
    {doc.has_newer_version && <small className="doc-chip-status">{doc.newer_version_missing ? t.overview.keyDocNewerMissing : t.overview.keyDocNewer}</small>}
  </>;
}

function KeyDocuments({ docs, meta }: { docs: KeyDoc[]; meta: Meta }) {
  const [choices, setChoices] = useState<DocSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editable = canOrganize(meta);
  const paths = docs.map(d => d.path);
  async function save(next: string[], reason: string) {
    setBusy(true);
    setError('');
    try {
      await requireProjectConfig(meta, reason);
      await api.setKeyDocs({ paths: next });
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  async function pick() {
    setBusy(true);
    setError('');
    try { setChoices((await loadRead('docs', [])).docs.filter(d => !paths.includes(d.path))); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }
  const add = editable && <button type="button" className="bd2-quiet doc-chip-add" disabled={busy} onClick={() => void pick()}>
    <Plus size={14} aria-hidden="true" />{docs.length ? t.overview.addKeyDoc : t.overview.pickKeyDoc}</button>;
  return <>
    {docs.length ? <div className="doc-chips" aria-label={t.overview.keyDocs}>{docs.map(d => d.exists ?
      <a className="doc-chip" key={d.path} href={href('docs', { path: d.path })}>
        <FileText size={14} aria-hidden="true" /><span title={d.title}>{d.title}</span><KeyDocStatus doc={d} /></a> :
      <span key={d.path} className="doc-chip missing" data-copy-path={d.path} title={d.path}><span>{t.overview.missingDoc(d.title)}</span><KeyDocStatus doc={d} />
        {editable && <button type="button" className="icon-button doc-chip-remove" disabled={busy} aria-label={t.overview.removeNamedKeyDoc(d.title)} title={t.overview.removeKeyDoc}
          onClick={() => void save(paths.filter(path => path !== d.path), t.overview.removeKeyDocAction)}><X size={14} aria-hidden="true" /></button>}</span>)}
      {add}</div>
      : <div className="bd2-no-docs"><p>{t.overview.noKeyDocs}</p>{add}</div>}
    {error && <p className="doc-chip-error" role="alert">{error}</p>}
    {choices && <DocPicker title={t.overview.pickKeyDoc} caption={t.overview.pickCaption} searchLabel={t.overview.searchDocs}
      docs={choices} close={() => setChoices(null)} select={path => { setChoices(null); void save([...paths, path], t.overview.addKeyDoc); }} />}
  </>;
}
