import { useLayoutEffect, useMemo, useRef } from 'react';
import { t } from '../../i18n';
import { CircleAlert, CircleCheck, HardDrive, LoaderCircle, RefreshCw } from 'lucide-react';
import type { Meta, PluginCheck } from '@contract';
import { useRead, useRescan } from '../../api/hooks';
import { switchIn } from '../../design/motion';
import { Button, PageHeading, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { useBackgroundRead } from '../../shared/backgroundRead';
import { HygieneJob } from '../../shared/HygieneJob';
import { number } from '../../shared/format';
import { Failure } from '../../shared/ui';
import { zoneLabels } from '../../shared/zones';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { Boundaries, EvidenceSection } from './GraphSections';
import { DriftSection } from './DriftSection';
import { Broken, Formats, Naming } from './IssueSections';
import { jobProgress, triageTabs } from './model';
import { Orphans } from './Orphans';
import { PluginChecks } from './PluginSections';
import { radarHref, readRoute, sections } from './route';
import { Duplicates, Hotspots } from './StorageSections';
import './radar.css';
import './signals.css';

const screens = { duplicates: Duplicates, orphans: Orphans, broken: Broken, formats: Formats, naming: Naming };

export default function Hygiene({ params, meta }: { params: URLSearchParams; meta: Meta }) {
  const { resource, retry } = useRead('hygiene', []);
  const overview = useRead('overview', []);
  const zoneList = overview.resource.state === 'ready' ? overview.resource.data.zones : undefined;
  const zones = useMemo(() => zoneLabels(zoneList ?? []), [zoneList]);
  const { rescan, rescanning } = useRescan();
  const graph = useRead('modules', [{}]);
  const drift = useRead('drift', []);
  const moduleReport = graph.resource.state === 'ready' ? graph.resource.data : null;
  const driftReport = drift.resource.state === 'ready' ? drift.resource.data : null;
  const driftPending = !driftReport || driftReport.state === 'running' || driftReport.state === 'pending';
  useBackgroundRead(!!moduleReport?.coverage.pending, graph.retry);
  useBackgroundRead(!!driftReport && driftPending, drift.retry);
  const pluginTab = meta.checks.plugins.length > 0 || params.get('section') === 'plugins';
  const checks = useRead('pluginChecks', pluginTab ? [] : null);
  const heldChecks = useRef(new Map<string, PluginCheck>());
  const checkList = useMemo(() => checks.resource.state === 'ready' ? checks.resource.data.checks.map(check => {
    if (check.state !== 'running') { heldChecks.current.set(check.id, check); return check; }
    const previous = heldChecks.current.get(check.id);
    return previous ? { ...previous, state: check.state } : check;
  }) : null, [checks.resource]);
  const checkError = checks.resource.state === 'error' ? checks.resource.error : undefined;
  const report = resource.state === 'ready' ? resource.data : null;
  const tabs = useMemo(() => triageTabs(report, moduleReport, driftReport, checkList, pluginTab), [report, moduleReport, driftReport, checkList, pluginTab]);
  const requested = readRoute(params, tabs[0].section);
  const disabled = requested.section === 'naming' && report && !report.naming_enabled
    || requested.section === 'boundaries' && moduleReport && !moduleReport.rules.some(rule => rule.enabled);
  const route = disabled ? readRoute(new URLSearchParams(), tabs[0].section) : requested;
  if (route.section === 'orphans' && report && !params.has('orphan')) {
    const choices = report.orphans;
    const selected = route.selected && choices.find(item => item.path === route.selected);
    if (selected ? selected.ephemeral_refs || selected.via_dir : !choices.some(item => (route.noise || !item.noise) && !item.ephemeral_refs && !item.via_dir)
      && choices.some(item => route.noise || !item.noise)) route.orphan = 'indirect';
  }
  const space = useRead('hygieneSpace', route.section === 'hotspots' ? [route.dir, route.noise] : null);
  const planned = useRead('planned', route.section === 'duplicates' ? [] : null);
  const duplicateAccess = {
    scanVersion: meta.scan.version, revision: planned.resource.state === 'ready' ? planned.resource.data.revision : null,
    writable: meta.catalog_writable && !meta.read_only, reviewFields: meta.review_fields,
  };
  const progress = jobProgress(resource.state === 'ready' ? resource.data.progress : undefined, meta.hygiene);
  const root = useRef<HTMLDivElement>(null);
  const shownSection = report || route.section === 'boundaries' || route.section === 'drift' || route.section === 'hotspots' ? route.section : undefined;
  const keyboardTab = useRef(false);
  const previous = useRef(shownSection);
  useLayoutEffect(() => {
    if (!shownSection || previous.current === shownSection) return;
    if (keyboardTab.current) root.current?.querySelector<HTMLElement>('[data-radar-tab][aria-selected="true"]')?.focus({ preventScroll: true });
    keyboardTab.current = false;
    const before = previous.current;
    previous.current = shownSection;
    if (!before) return;
    for (const element of root.current?.querySelectorAll<HTMLElement>(':scope > .radar-page > .radar-section-body, :scope > .radar-panel > .panel-content') ?? []) switchIn(element);
  }, [shownSection]);
  const Screen = route.section in screens ? screens[route.section as keyof typeof screens] : null;
  const state = rescanning ? 'running' : resource.state === 'error' ? 'error' : progress.state;
  const Status = state === 'ready' ? CircleCheck : state === 'error' ? CircleAlert : LoaderCircle;
  const label = state === 'ready' ? t.hygiene.text.scanComplete : state === 'error' ? t.hygiene.text.scanIncomplete : t.hygiene.text.backgroundScan;
  const header = <>
    <PageHeading name={<span className="radar-state" data-state={state} role="status" aria-label={label}>
      <Status size={20} aria-hidden="true" className={Status === LoaderCircle ? 'spinning' : undefined} />
    </span>} title={t.hygiene.text.healthRadar} tools={progress.state === 'ready' ?
      <Button className="quiet" disabled={rescanning} onClick={rescan}><RefreshCw size={16} aria-hidden="true" />{rescanning ? t.hygiene.text.rescanning : t.hygiene.text.rescan}</Button> : undefined} />
    <SlidingSelection className="radar-sections" role="tablist" scrollSelection aria-label={t.hygiene.text.healthCategories} continuity="hygiene-sections"
      onClickCapture={event => { keyboardTab.current = event.detail === 0; }}>{tabs.map(({ section: key, count }) => {
      return <a className="select-row" role="tab" key={key} href={radarHref(route, { section: key })} data-radar-tab={key} data-passed={count === 0 || undefined} aria-selected={route.section === key} tabIndex={route.section === key ? 0 : -1}>
        {sections[key]}<span data-empty={count === 0 || count === null ? '' : undefined}>{count === null ? '—' : number.format(count)}</span>
      </a>;
    })}
      <a className="select-row" role="tab" href={radarHref(route, { section: 'hotspots' })} data-radar-tab="hotspots" aria-selected={route.section === 'hotspots'} tabIndex={route.section === 'hotspots' ? 0 : -1}>
        <HardDrive size={16} aria-hidden="true" />{sections.hotspots}
      </a>
    </SlidingSelection>
    {progress.state !== 'ready' && <div className="radar-job" data-radar-job={progress.state}><HygieneJob progress={progress} /></div>}
  </>;
  return <div ref={root} className="hygiene-radar" data-radar-section={route.section} data-radar-resource={resource.state}>
    {route.section === 'boundaries' ? <EvidenceSection header={header} title={t.hygiene.text.moduleBoundaries} graph={moduleReport}>
      <Boundaries {...graph} askable={meta.assistants.length > 0} />
    </EvidenceSection> : route.section === 'drift' ? <DriftSection {...drift} header={header} route={route} meta={meta} rescanning={rescanning} />
      : route.section === 'hotspots' ? <Hotspots {...space} route={route} header={header} zones={zones} />
      : resource.state === 'ready' ? Screen ? <Screen report={resource.data} route={route} header={header} zones={zones} duplicateAccess={duplicateAccess} />
      : <PluginChecks checks={checkList} error={checkError} report={resource.data} route={route} header={header} zones={zones} /> : <>
      <section className="work-main radar-page" aria-label={t.hygiene.text.healthRadar}>{header}
        {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Skeleton variant="panel" label={t.hygiene.text.loadingHealth} />}
      </section>
      <Panel label={t.hygiene.text.clueDetails} className="radar-panel"><PanelHeading>{t.hygiene.text.clueDetails}</PanelHeading></Panel>
    </>}
  </div>;
}
