import { useLayoutEffect, useMemo, useRef } from 'react';
import { t } from '../../i18n';
import { RefreshCw } from 'lucide-react';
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
import { Boundaries, DriftSection, EvidenceSection } from './GraphSections';
import { Broken, Formats, Naming } from './IssueSections';
import { jobProgress } from './model';
import { Orphans } from './Orphans';
import { PluginChecks } from './PluginSections';
import { radarHref, readRoute, sections } from './route';
import type { Section } from './route';
import { Duplicates, Hotspots } from './StorageSections';
import './radar.css';

const screens = { hotspots: Hotspots, duplicates: Duplicates, orphans: Orphans, broken: Broken, formats: Formats, naming: Naming };
const sectionKeys: readonly Section[] = ['broken', 'formats', 'duplicates', 'orphans', 'naming', 'hotspots', 'plugins', 'boundaries', 'drift'];

export default function Hygiene({ params, meta }: { params: URLSearchParams; meta: Meta }) {
  const { resource, retry } = useRead('hygiene', []);
  const overview = useRead('overview', []);
  const zoneList = overview.resource.state === 'ready' ? overview.resource.data.zones : undefined;
  const zones = useMemo(() => zoneLabels(zoneList ?? []), [zoneList]);
  const { rescan, rescanning } = useRescan();
  const route = readRoute(params);
  const graph = useRead('modules', [{}]);
  const drift = useRead('drift', []);
  const moduleReport = graph.resource.state === 'ready' ? graph.resource.data : null;
  const driftReport = drift.resource.state === 'ready' ? drift.resource.data : null;
  const driftPending = !driftReport || driftReport.state === 'running' || driftReport.state === 'pending';
  useBackgroundRead(!!moduleReport?.coverage.pending, graph.retry);
  useBackgroundRead(!!driftReport && driftPending, drift.retry);
  const pluginTab = meta.checks.plugins.length > 0 || route.section === 'plugins';
  const checks = useRead('pluginChecks', pluginTab ? [] : null);
  const heldChecks = useRef(new Map<string, PluginCheck>());
  const checkList = useMemo(() => checks.resource.state === 'ready' ? checks.resource.data.checks.map(check => {
    if (check.state !== 'running') { heldChecks.current.set(check.id, check); return check; }
    const previous = heldChecks.current.get(check.id);
    return previous ? { ...previous, state: check.state } : check;
  }) : null, [checks.resource]);
  const checkError = checks.resource.state === 'error' ? checks.resource.error : undefined;
  const checksPending = !checkError && (!checkList || checkList.some(check => check.state === 'running'));
  const planned = useRead('planned', route.section === 'duplicates' ? [] : null);
  const duplicateAccess = {
    scanVersion: meta.scan.version, revision: planned.resource.state === 'ready' ? planned.resource.data.revision : null,
    writable: meta.catalog_writable && !meta.read_only, reviewFields: meta.review_fields,
  };
  const progress = jobProgress(resource.state === 'ready' ? resource.data.progress : undefined, meta.hygiene);
  const report = resource.state === 'ready' ? resource.data : null;
  const root = useRef<HTMLDivElement>(null);
  const shownSection = report || route.section === 'boundaries' || route.section === 'drift' ? route.section : undefined;
  const previous = useRef(shownSection);
  useLayoutEffect(() => {
    if (!shownSection || previous.current === shownSection) return;
    const before = previous.current;
    previous.current = shownSection;
    if (!before) return;
    for (const element of root.current?.querySelectorAll<HTMLElement>(':scope > .radar-page > .radar-section-body, :scope > .radar-panel > .panel-content') ?? []) switchIn(element);
  }, [shownSection]);
  const counts = useMemo(() => report && ({
    broken: report.broken.reduce((sum, ref) => sum + Number(!ref.source_noise), 0),
    formats: report.format_mismatches.reduce((sum, item) => sum + Number(!item.noise), 0),
    duplicates: report.duplicates.reduce((sum, group) => sum + Number(!group.noise), 0),
    orphans: report.orphans.reduce((sum, item) => sum + Number(!item.noise), 0),
    naming: report.naming.length,
    hotspots: report.hotspots.reduce((sum, dir) => sum + Number(!dir.noise), 0),
    plugins: checkList?.reduce((sum, check) => sum + check.findings.length, 0) ?? 0,
  }), [report, checkList]);
  const Screen = route.section in screens ? screens[route.section as keyof typeof screens] : null;
  const header = <>
    <PageHeading name={progress.state === 'ready' ? t.hygiene.text.scanComplete : progress.state === 'error' ? t.hygiene.text.scanIncomplete : t.hygiene.text.backgroundScan} title={t.hygiene.text.healthRadar} tools={progress.state === 'ready' ?
      <Button className="quiet" disabled={rescanning} onClick={rescan}><RefreshCw size={16} aria-hidden="true" />{rescanning ? t.hygiene.text.rescanning : t.hygiene.text.rescan}</Button> : undefined} />
    <SlidingSelection className="radar-sections" role="tablist" aria-label={t.hygiene.text.healthCategories} continuity="hygiene-sections">{sectionKeys.filter(key => key !== 'plugins' || pluginTab).map(key => {
      const count = key === 'boundaries'
        ? moduleReport && (moduleReport.violations.total || !moduleReport.coverage.pending) ? moduleReport.violations.total : null
        : key === 'drift' ? driftReport && (driftReport.docs.length || !driftPending) && driftReport.state !== 'error' ? driftReport.docs.length : null
        : !counts || !counts[key] && (key === 'plugins' ? checksPending : progress.state !== 'ready') ? null : counts[key];
      return <a className="select-row" role="tab" key={key} href={radarHref(route, { section: key })} data-radar-tab={key} aria-selected={route.section === key} tabIndex={route.section === key ? 0 : -1}>
        {sections[key]}<span data-empty={count === 0 || count === null ? '' : undefined}>{count === null ? '—' : number.format(count)}</span>
      </a>;
    })}
    </SlidingSelection>
    {progress.state !== 'ready' && <div className="radar-job" data-radar-job={progress.state}><HygieneJob progress={progress} />
      {progress.state === 'running' && progress.total > 0 && <progress aria-label={t.hygiene.text.backgroundProgress} value={progress.done} max={progress.total} />}</div>}
  </>;
  return <div ref={root} className="hygiene-radar" data-radar-section={route.section} data-radar-resource={resource.state}>
    {route.section === 'boundaries' ? <EvidenceSection header={header} title={t.hygiene.text.moduleBoundaries} note={t.hygiene.text.boundaryNote}>
      <Boundaries {...graph} askable={meta.assistants.length > 0} />
    </EvidenceSection> : route.section === 'drift' ? <EvidenceSection header={header} title={t.hygiene.text.documentDrift} note={t.hygiene.text.driftNote}>
      <DriftSection {...drift} />
    </EvidenceSection> : resource.state === 'ready' ? Screen ? <Screen report={resource.data} route={route} header={header} zones={zones} duplicateAccess={duplicateAccess} />
      : <PluginChecks checks={checkList} error={checkError} report={resource.data} route={route} header={header} zones={zones} /> : <>
      <section className="work-main radar-page" aria-label={t.hygiene.text.healthRadar}>{header}
        {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Skeleton variant="panel" label={t.hygiene.text.loadingHealth} />}
      </section>
      <Panel label={t.hygiene.text.clueDetails} className="radar-panel"><PanelHeading kicker={t.hygiene.text.reviewNotes}>{t.hygiene.text.clueDetails}</PanelHeading></Panel>
    </>}
  </div>;
}
