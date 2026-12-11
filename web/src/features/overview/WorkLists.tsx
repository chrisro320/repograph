import { t } from '../../i18n';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Ellipsis, FileText, Images, Pencil, Trash2 } from 'lucide-react';
import type { DocSummary, Meta, TaxNode, Taxonomy, UnitType, ZoneSummary } from '@contract';
import { api, currentMeta, loadRead } from '../../api';
import { useRead } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { Button } from '../../design/ui';
import { href } from '../../routes';
import { planningAvailable } from '../../shared/planning';
import { SaveViewDialog } from '../../shared/SaveViewDialog';
import { assetQueryFromSavedParams, countMatchingDocs, countMatchingOrphans, countMatchingPlans, includesSavedPlans, savedDocShelfLabel, savedViewHref, savedViewsSnapshot, summarizeSavedView, useSavedViews } from '../../shared/savedViews';
import type { SavedView, SavedViewLabels } from '../../shared/savedViews';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import { zoneLabel } from '../../shared/zones';

export async function prepareWorkLists(repoRoot: string) {
  const views = savedViewsSnapshot(repoRoot);
  const overview = views.some(view => view.target === 'assets') ? await loadRead('overview', []).catch(() => null) : null;
  const plannedCount = overview?.catalog.planned ?? 0;
  const planning = planningAvailable(currentMeta()?.planning.enabled, plannedCount);
  const requests: Promise<unknown>[] = [];
  for (const view of views) {
    if (view.target === 'docs') {
      requests.push(loadRead('docs', []));
      if (view.params.shelf) requests.push(loadRead('units', []));
      continue;
    }
    const query = assetQueryFromSavedParams(view.params, planning);
    if (plannedCount && includesSavedPlans(query)) requests.push(loadRead('planned', []));
    if (query.ref?.includes('orphan') && view.params.orphan) requests.push(loadRead('hygiene', []));
    else if (!(query.status?.length === 1 && query.status[0] === 'planned')) requests.push(loadRead('assets', [{ ...query, limit: 1 }]));
  }
  await Promise.allSettled(requests);
}

export function WorkLists({ meta, zones, taxonomy, plannedCount, hideWhenEmpty = false, className = '' }: {
  meta: Meta; zones: ZoneSummary[]; taxonomy: Resource<Taxonomy>; plannedCount: number; hideWhenEmpty?: boolean; className?: string;
}) {
  const { views, renameView, deleteView, restoreView } = useSavedViews(meta.repo_root);
  const [edit, setEdit] = useState<SavedView | null>(null);
  const [undo, setUndo] = useState<{ view: SavedView; index: number } | null>(null);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null), undoBox = useRef<HTMLDivElement>(null);
  const actionGroup = useId();
  const timeout = useRef<number | undefined>(undefined);
  const docs = views.some(view => view.target === 'docs');
  const { resource: documents } = useRead('docs', docs ? [] : null);
  const shelves = views.some(view => view.target === 'docs' && !!view.params.shelf);
  const { resource: units } = useRead('units', shelves ? [] : null);
  const types = units.state === 'ready' ? units.data.types : null;
  const data = taxonomy.state === 'ready' ? taxonomy.data : null;
  const categories = useMemo(() => indexCategories(data?.assets ?? []), [data]);
  const planning = planningAvailable(meta.planning.enabled, plannedCount);
  const labels: SavedViewLabels = {
    category: id => categoryPath(categories, id),
    zone: id => zoneLabel(zones.find(zone => zone.id === id) ?? { id, label: id }),
    shelf: key => savedDocShelfLabel(key, data?.docs ?? [], types ?? []),
    planned: planning ? meta.planning.label : null,
  };
  useEffect(() => () => window.clearTimeout(timeout.current), []);
  useEffect(() => { if (undo) undoBox.current?.querySelector('button')?.focus({ preventScroll: true }); }, [undo]);

  function scheduleDismiss() {
    window.clearTimeout(timeout.current);
    timeout.current = window.setTimeout(() => {
      if (undoBox.current?.contains(document.activeElement)) { scheduleDismiss(); return; }
      setUndo(null);
    }, 6000);
  }

  async function remove(view: SavedView) {
    try {
      const removed = await deleteView(view.id);
      if (!removed) return;
      setError('');
      setUndo(removed);
      scheduleDismiss();
    } catch (failure) { setError(failure instanceof Error ? failure.message : t.overview.deleteFilterFailed); }
  }
  const media = planning || zones.some(zone => zone.kinds.image + zone.kinds.model + zone.kinds.audio + zone.kinds.video > 0);
  const texts = zones.some(zone => zone.kinds.doc > 0);
  if (!views.length && !undo && !error && (hideWhenEmpty || (!media && !texts))) return null;
  const places = [media && <a key="assets" href={href('assets')}>{t.overview.gallery}</a>, texts && <a key="docs" href={href('docs')}>{t.overview.documentsPage}</a>].filter(Boolean);
  return <section className={`overview-work-lists ${className}`.trim()} aria-labelledby="overview-work-lists">
    <h2 id="overview-work-lists" ref={heading} tabIndex={-1}>{t.overview.workLists}</h2>
    {!views.length && !undo && places.length > 0 && <p className="work-list-empty">{t.overview.saveFilters(places.length > 1 ? t.overview.eitherPlace(places[0], places[1]) : places[0])}</p>}
    {views.length > 0 && <ul className="work-list-chips">{views.map(view => {
      const asset = view.target === 'assets';
      const summary = `${asset ? t.overview.gallery : t.overview.documentsPage} · ${summarizeSavedView(view, labels)}`;
      const Icon = asset ? Images : FileText;
      const actionId = `${actionGroup}-${view.id}`;
      return <li className="work-list-chip" key={view.id}>
        <a className="work-list-link" href={savedViewHref(view)} title={summary}>
          <Icon size={14} aria-hidden="true" /><span className="work-list-name">{view.name}</span><span className="visually-hidden">{summary}</span>
          {asset ? <SavedAssetCount view={view} meta={meta} zones={zones} planning={planning} plannedCount={plannedCount} /> : <SavedDocCount view={view}
            docs={documents.state === 'ready' ? documents.data.docs : null} nodes={data?.docs ?? null} types={types}
            failed={documents.state === 'error' || (!!view.params.shelf && (units.state === 'error' || taxonomy.state === 'error'))} />}
        </a>
        <button type="button" className="icon-button work-list-more" aria-label={t.overview.namedActions(view.name)} popoverTarget={actionId}>
          <Ellipsis size={16} aria-hidden="true" />
        </button>
        <div className="work-list-actions" id={actionId} popover="auto" aria-label={t.overview.namedActionsPlain(view.name)}>
          <Button className="quiet" onClick={event => {
            event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover(); setEdit(view);
          }}><Pencil size={14} aria-hidden="true" />{t.common.rename}</Button>
          <Button className="quiet" onClick={event => {
            event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover(); void remove(view);
          }}><Trash2 size={14} aria-hidden="true" />{t.common.delete}</Button>
        </div>
      </li>;
    })}</ul>}
    {undo && <div className="work-list-undo" ref={undoBox} onBlur={() => scheduleDismiss()}><span role="status">{t.overview.deletedFilter(undo.view.name)}</span>
      <Button className="quiet" onClick={() => {
        void restoreView(undo).then(() => {
          setError('');
          window.clearTimeout(timeout.current);
          setUndo(null);
          heading.current?.focus({ preventScroll: true });
        }, failure => { setError(failure instanceof Error ? failure.message : t.overview.restoreFilterFailed); });
      }}>{t.common.undo}</Button>
    </div>}
    {error && <p className="saved-view-error" role="alert">{error}</p>}
    {edit && <SaveViewDialog name={edit.name} summary={summarizeSavedView(edit, labels)} rename onClose={() => setEdit(null)}
      onSave={async name => { await renameView(edit.id, name); setEdit(null); }} />}
  </section>;
}

function WorkListCount({ count, unit, failed = false }: { count: number | null; unit: 'assets' | 'docs'; failed?: boolean }) {
  const status = count === null ? failed ? t.overview.countFailed : t.overview.countLoading : undefined;
  return <span className="work-list-count" data-empty={count === 0 || count === null ? '' : undefined} aria-label={status} title={status}>{count === null ? '—' : unit === 'assets' ? t.overview.assetCount(count) : t.overview.docCount(count)}</span>;
}

function SavedDocCount({ view, docs, nodes, types, failed }: {
  view: SavedView; docs: DocSummary[] | null; nodes: TaxNode[] | null; types: UnitType[] | null; failed: boolean;
}) {
  const count = docs && (!view.params.shelf || (nodes && types)) ? countMatchingDocs(docs, view.params, nodes ?? [], types ?? []) : null;
  return <WorkListCount count={count} unit="docs" failed={failed} />;
}

function SavedAssetCount({ view, meta, zones, planning, plannedCount }: {
  view: SavedView; meta: Meta; zones: ZoneSummary[]; planning: boolean; plannedCount: number;
}) {
  const query = useMemo(() => assetQueryFromSavedParams(view.params, planning), [view.params, planning]);
  const plannedOnly = query.status?.length === 1 && query.status[0] === 'planned';
  const wantsPlans = plannedCount > 0 && includesSavedPlans(query);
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
  return <WorkListCount count={files === null || plans === null ? null : files + plans} unit="assets"
    failed={assets.state === 'error' || planned.state === 'error' || hygiene.state === 'error' || subclass === 'error'} />;
}
