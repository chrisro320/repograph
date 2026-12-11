import type { ReactNode } from 'react';
import { collator, percent, t } from '../../i18n';
import type { DriftReport, DuplicateGroup, FormatMismatch, ModuleGraph, Orphan, SizeEntry } from '@contract';
import { bytes, number } from '../../shared/format';
import { UNZONED, zoneName } from '../../shared/zones';
import { radarHref } from './route';
import type { RadarRoute } from './route';

type Tone = 'leading' | 'danger' | 'doc' | 'code' | 'data' | 'muted' | 'rest' | 'pending' | 'ok';
interface Segment { id: string; label: string; value: number; tone: Tone; to?: string; selected?: boolean }
interface Metric { label: string; value: string; detail?: string; text?: boolean }
interface Counted { id: string; label: string; value: number }

const tones = ['leading', 'doc', 'code', 'data', 'muted'] as const;
const fraction = (value: number, total: number) => total ? value / total : 0;
const share = (value: number, total: number) => value > 0 && fraction(value, total) < .001 ? `<${percent.format(.001)}` : percent.format(fraction(value, total));
const metric = (label: string, value: number): Metric => ({ label, value: number.format(value) });

function RadarVisuals({ title, summary = t.hygiene.text.diagnosticSummary, children, metrics, extra }: {
  title: string; summary?: string; children: ReactNode; metrics: readonly Metric[]; extra?: ReactNode;
}) {
  return <section className="radar-visuals" aria-label={title}>
    <div className="radar-visual-cell"><h3>{title}</h3>{children}</div>
    <div className="radar-visual-cell"><h3>{summary}</h3>
      <dl className="radar-visual-kpis" data-count={metrics.length}>{metrics.map(({ label, value, detail, text }) =>
        <div key={label}><dt>{label}</dt><dd data-text={text || undefined} data-empty={value === '0' || value === '—' ? '' : undefined}>{value}</dd>{detail && <dd className="radar-visual-detail">{detail}</dd>}</div>)}</dl>
      {extra}
    </div>
  </section>;
}

function Balanced({ label }: { label: string }) {
  return <p className="radar-visual-balanced">{label}</p>;
}

function rank(items: Iterable<Counted>) {
  return Array.from(items).sort((a, b) => b.value - a.value || collator.compare(a.label, b.label));
}

function countRows<T>(items: readonly T[], identify: (row: T) => readonly [id: string, label: string], weight: (row: T) => number = () => 1) {
  const counts = new Map<string, Counted>();
  for (const row of items) {
    const [id, label] = identify(row);
    const match = counts.get(id);
    if (match) match.value += weight(row); else counts.set(id, { id, label, value: weight(row) });
  }
  return rank(counts.values());
}

export function zoneCounts<T>(items: readonly T[], zoneOf: (row: T) => string | null, zones: ReadonlyMap<string, string>, weight?: (row: T) => number) {
  return countRows(items, row => {
    const id = zoneOf(row);
    return [id || UNZONED, zoneName(zones, id)];
  }, weight);
}

function Rows({ items, total, empty }: { items: readonly Counted[]; total: number; empty: string }) {
  if (!items.length) return <Balanced label={empty} />;
  return <ul className="radar-visual-bars">{items.slice(0, 4).map(({ id, label, value }, i) => <li key={id} data-tone={tones[i]}>
    <span title={label}>{label}</span><strong>{number.format(value)}</strong>
    <span className="radar-visual-micro-track" aria-hidden="true"><span style={{ inlineSize: `${100 * fraction(value, total)}%` }} /></span>
  </li>)}</ul>;
}

function SegmentedBar({ items, total, label, format = number.format }: { items: readonly Segment[]; total: number; label: string; format?: (value: number) => string }) {
  return <div className="radar-visual-track" role="group" aria-label={label}>{items.filter(item => item.value > 0).map(({ id, label, value, tone, to, selected }) => {
    const title = `${label} · ${format(value)} · ${share(value, total)}`;
    const style = { flexBasis: `${100 * fraction(value, total)}%` };
    return to ? <a key={id} href={to} tabIndex={-1} aria-label={title} aria-current={selected || undefined} aria-controls="radar-inspector" title={title} data-tone={tone} style={style} />
      : <span key={id} role="img" aria-label={title} title={title} data-tone={tone} style={style} />;
  })}</div>;
}

function Legend({ items, total, format }: { items: readonly Segment[]; total: number; format: (value: number) => string }) {
  return <ol className="radar-visual-legend">{items.map(({ id, label, value, tone, to, selected }) => {
    const content = <><i aria-hidden="true" /><span>{label}</span><strong>{format(value)}</strong><small>{share(value, total)}</small></>;
    return <li key={id} data-tone={tone}>{to ? <a href={to} title={label} aria-current={selected || undefined} aria-controls="radar-inspector">{content}</a>
      : <div>{content}</div>}</li>;
  })}</ol>;
}

function itemSegment(id: string, label: string, value: number, index: number, route: RadarRoute): Segment {
  return { id, label, value, tone: tones[index] ?? 'rest', to: radarHref(route, { selected: id }), selected: route.selected === id };
}

function remainder(items: readonly Segment[]) {
  return { id: ':rest', label: t.hygiene.text.rest, value: items.reduce((sum, item) => sum + item.value, 0), tone: 'rest' } as const;
}

function HotspotRing({ items, total }: { items: readonly Segment[]; total: number }) {
  let offset = 0;
  return <svg className="radar-visual-ring" viewBox="0 0 144 144" role="group" aria-label={t.hygiene.dynamic.ringLabel(bytes(total), items.length)}>
    <circle className="radar-ring-guide" cx="72" cy="72" r="69" />
    <circle className="radar-ring-guide" cx="72" cy="72" r="53" />
    <circle className="radar-ring-track" cx="72" cy="72" r="61" />
    <g transform="rotate(-90 72 72)">{items.map(({ id, label, value, tone, to, selected }, i) => {
      const span = 100 * fraction(value, total);
      const start = offset;
      offset += span;
      if (!span) return null;
      const gap = Math.min(.55, span * .15);
      const title = `${label} · ${bytes(value)} · ${share(value, total)}`;
      return <a key={id} href={to} aria-label={title} aria-current={selected || undefined} aria-controls="radar-inspector" tabIndex={i < 4 ? -1 : undefined} data-tone={tone}>
        <title>{title}</title><circle cx="72" cy="72" r="61" pathLength="100" strokeDashoffset={-start - gap / 2} strokeDasharray={`${span - gap} ${100 - span + gap}`} />
      </a>;
    })}</g>
    <text className="radar-ring-total" x="72" y="71" textAnchor="middle">{bytes(total)}</text>
    <text className="radar-ring-count" x="72" y="88" textAnchor="middle">{t.hygiene.dynamic.independentHotspots(items.length)}</text>
  </svg>;
}

export function HotspotVisuals({ items, route }: { items: readonly SizeEntry[]; route: RadarRoute }) {
  const paths = new Set(items.map(item => item.path));
  const roots = items.filter(({ path }) => {
    for (let end = path.lastIndexOf('/'); end >= 0; end = path.lastIndexOf('/', end - 1)) {
      if (paths.has(path.slice(0, end))) return false;
      if (end === 0) break;
    }
    return true;
  });
  const total = roots.reduce((sum, dir) => sum + dir.bytes, 0);
  const files = roots.reduce((sum, dir) => sum + dir.files, 0);
  const segments = roots.map((dir, i) => itemSegment(dir.path, dir.path, dir.bytes, i, route));
  const topFive = segments.slice(0, 5);
  const topBytes = topFive.reduce((sum, dir) => sum + dir.value, 0);
  return <RadarVisuals title={t.hygiene.text.hotspotDistribution} summary={t.hygiene.text.topConcentration} metrics={[
    { label: t.hygiene.text.largestDirectory, value: roots[0] ? bytes(roots[0].bytes) : '—', detail: roots[0]?.path },
    metric(t.hygiene.text.independentTop, roots.length), metric(t.hygiene.text.totalFiles, files),
  ]} extra={segments.length ? <div className="radar-visual-concentration">
    <div><span>{t.hygiene.dynamic.topHotspots(topFive.length)}</span><strong>{share(topBytes, total)}</strong><span>{t.hygiene.dynamic.restShare(share(total - topBytes, total))}</span></div>
    <SegmentedBar items={[...topFive, remainder(segments.slice(5))]} total={total} label={t.hygiene.text.topShare} format={bytes} />
  </div> : undefined}>
    {segments.length ? <div className="radar-visual-ring-layout"><HotspotRing items={segments} total={total} />
      <Legend items={segments.slice(0, 4)} total={total} format={bytes} />
    </div> : <Balanced label={t.hygiene.text.noLargeFolders} />}
  </RadarVisuals>;
}

export function DuplicateVisuals({ items, wasted, route }: { items: readonly DuplicateGroup[]; wasted: number; route: RadarRoute }) {
  const ranked = [...items].sort((a, b) => b.wasted - a.wasted);
  const groups = ranked.map((group, i) => itemSegment(group.hash, group.paths[0] ?? group.hash, group.wasted, i, route));
  const topFive = groups.slice(0, 5);
  return <RadarVisuals title={t.hygiene.text.duplicateDistribution} summary={t.hygiene.text.duplicateSummary} metrics={[
    { label: t.hygiene.text.totalWasted, value: bytes(wasted) }, metric(t.hygiene.text.duplicateGroups, items.length),
    metric(t.hygiene.text.totalCopies, items.reduce((sum, group) => sum + group.paths.length, 0)), { label: t.hygiene.text.largestWaste, value: bytes(ranked[0]?.wasted ?? 0) },
  ]}>
    {groups.length ? <>
      <SegmentedBar items={[...topFive, remainder(groups.slice(5))]} total={wasted} label={t.hygiene.text.groupShare} format={bytes} />
      <Legend items={topFive} total={wasted} format={bytes} />
    </> : <Balanced label={t.hygiene.text.noDuplicateGroups} />}
  </RadarVisuals>;
}

export function IssueVisuals({ title, groups, total, totalLabel, affected, affectedLabel, topLabel, empty, noise, includeNoise }: {
  title: string; groups: readonly Counted[]; total: number; totalLabel: string; affected: number; affectedLabel: string;
  topLabel: string; empty: string; noise?: number; includeNoise?: boolean;
}) {
  return <RadarVisuals title={title} metrics={[
    metric(totalLabel, total), metric(affectedLabel, affected), { label: topLabel, value: groups[0]?.label ?? '—', text: true },
    ...(noise ? [metric(includeNoise ? t.hygiene.text.workingFilesEtc : t.hygiene.text.hidden, noise)] : []),
  ]}><Rows items={groups} total={total} empty={empty} /></RadarVisuals>;
}

export function FormatVisuals({ items, noise, includeNoise }: { items: readonly FormatMismatch[]; noise: number; includeNoise: boolean }) {
  const groups = countRows(items, row => {
    const label = `.${row.ext} → .${row.detected}`;
    return [label, label];
  });
  return <IssueVisuals title={t.hygiene.text.formatDistribution} groups={groups} total={items.length} totalLabel={t.hygiene.text.formatMismatch} affected={new Set(items.map(item => item.path)).size}
    affectedLabel={t.hygiene.text.affectedFiles} topLabel={t.hygiene.text.topFormat} empty={t.hygiene.text.noFormatMismatch} noise={noise} includeNoise={includeNoise} />;
}

export function OrphanVisuals({ silent, indirect, noise, zones, route }: {
  silent: readonly Orphan[]; indirect: readonly Orphan[]; noise: number; zones: ReadonlyMap<string, string>; route: RadarRoute;
}) {
  const groups = zoneCounts([...silent, ...indirect], row => row.zone, zones);
  const total = silent.length + indirect.length;
  const partitions = [
    { id: 'silent', label: t.hygiene.text.noReferences, value: silent.length, tone: 'doc' },
    { id: 'indirect', label: t.hygiene.text.folderOrWorking, value: indirect.length, tone: 'code' },
  ] as const;
  return <RadarVisuals title={t.hygiene.text.referencesDistribution} metrics={[
    metric(t.hygiene.text.orphanAssets, total), metric(t.hygiene.text.affectedZones, groups.length), { label: t.hygiene.text.topZone, value: groups[0]?.label ?? '—', text: true },
    ...(noise ? [metric(route.noise ? t.hygiene.text.workingFilesEtc : t.hygiene.text.hidden, noise)] : []),
  ]}>
    <nav className="radar-visual-partitions" aria-label={t.hygiene.text.filterReferences}>{partitions.map(({ id, label, value, tone }) =>
      <a key={id} href={radarHref(route, { orphan: id })} aria-current={route.orphan === id || undefined} data-tone={tone}>
        {label}<strong>{number.format(value)}</strong>
      </a>)}</nav>
    {total > 0 && <SegmentedBar items={partitions} total={total} label={t.hygiene.text.referencesShare} />}
    <Rows items={groups} total={total} empty={t.hygiene.text.noOrphanAssets} />
  </RadarVisuals>;
}

export function BoundaryVisuals({ rules, violations }: Pick<ModuleGraph, 'rules' | 'violations'>) {
  const labels = new Map(rules.map(rule => [rule.id, rule.label]));
  const groups = countRows(violations.items, row => [row.rule, labels.get(row.rule) ?? row.rule]);
  return <RadarVisuals title={violations.items.length < violations.total ? t.hygiene.text.listedViolations : t.hygiene.text.violationDistribution} summary={t.hygiene.text.boundarySummary} metrics={[
    metric(t.hygiene.text.totalViolations, violations.total), metric(t.hygiene.text.enabledRules, rules.filter(rule => rule.enabled).length),
  ]}><Rows items={groups} total={violations.total} empty={violations.total ? t.hygiene.text.noViolationDetails : t.hygiene.text.noBoundaryViolations} /></RadarVisuals>;
}

export function DriftVisuals({ docs, dismissed }: Pick<DriftReport, 'docs' | 'dismissed'>) {
  const definite = docs.reduce((sum, doc) => sum + Number(doc.findings.some(finding => finding.kind !== 'changed_after')), 0);
  const items: Segment[] = [
    { id: 'definite', label: t.hygiene.text.definitelyOutdated, value: definite, tone: 'danger' },
    { id: 'possible', label: t.hygiene.text.possiblyOutdated, value: docs.length - definite, tone: 'pending' },
    { id: 'reviewed', label: t.hygiene.text.reviewed, value: dismissed, tone: 'ok' },
  ];
  const total = docs.length + dismissed;
  return <RadarVisuals title={t.hygiene.text.documentDistribution} summary={t.hygiene.text.driftSummary} metrics={[
    metric(t.hygiene.text.documentsToReview, docs.length), ...items.map(({ label, value }) => metric(label, value)),
  ]}>
    {total ? <><SegmentedBar items={items} total={total} label={t.hygiene.text.documentShare} /><Legend items={items} total={total} format={number.format} /></>
      : <Balanced label={t.hygiene.text.noDocumentAlerts} />}
  </RadarVisuals>;
}
