import type { BrokenRef, CheckFinding, DriftFinding, DriftReport, FindingSeverity, Hygiene, ModuleGraph, Orphan, PluginCheck, Progress } from '@contract';
import type { RadarRoute, Section } from './route';

export const LIST_SIZE = 8;
export const DETAIL_SIZE = 6;

export type LinkCause = Extract<DriftFinding, { kind: 'renamed' | 'gone' }>;
type Occurrence = Pick<BrokenRef, 'line' | 'col' | 'raw'>;
const occurrence = (path: string, { line, col, raw }: Occurrence) => `${path}\n${line}\n${col}\n${raw}`;

export function linkCauses(drift: DriftReport | null) {
  const causes = new Map<string, LinkCause>();
  for (const doc of drift?.docs ?? []) for (const finding of doc.findings) {
    if (finding.kind === 'renamed' || finding.kind === 'gone') causes.set(occurrence(doc.path, finding), finding);
  }
  return (ref: BrokenRef) => causes.get(occurrence(ref.from, ref));
}

export const relinkable = (ref: BrokenRef) => !ref.source_noise && !ref.origin;

export function triageTabs(report: Hygiene | null, graph: ModuleGraph | null, drift: DriftReport | null, plugins: readonly PluginCheck[] | null, pluginTab: boolean) {
  const tabs: { section: Exclude<Section, 'hotspots'>; count: number | null }[] = [];
  const count = (n: number | undefined) => n || (report?.state === 'ready' ? 0 : null);
  tabs.push(
    { section: 'broken', count: count(report?.broken.reduce((n, ref) => n + Number(!ref.source_noise), 0)) },
    { section: 'formats', count: count(report?.format_mismatches.reduce((n, item) => n + Number(!item.noise), 0)) },
    { section: 'duplicates', count: count(report?.duplicates.reduce((n, item) => n + Number(!item.noise), 0)) },
    { section: 'orphans', count: count(report?.orphans.reduce((n, item) => n + Number(!item.noise), 0)) },
  );
  if (report?.naming_enabled) tabs.push({ section: 'naming', count: count(report.naming.length) });
  if (pluginTab) tabs.push({ section: 'plugins', count: plugins?.reduce((n, check) => n + check.findings.length, 0)
    || (plugins?.every(check => check.state === 'ready' && !check.missing_tools.length) ? 0 : null) });
  if (graph?.rules.some(rule => rule.enabled)) tabs.push({ section: 'boundaries', count: graph.violations.total
    || (graph.coverage.pending || graph.coverage.covered < graph.coverage.code_files ? null : 0) });
  tabs.push({ section: 'drift', count: drift?.docs.length || (drift?.state === 'ready' && drift.complete ? 0 : null) });
  const priority = ({ count }: typeof tabs[number]) => count === 0 ? 2 : count === null ? 1 : 0;
  return tabs.sort((a, b) => priority(a) - priority(b));
}

export function paginate<T>(items: readonly T[], requested: number, size: number) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const page = Math.min(pages, Math.max(1, requested));
  const start = (page - 1) * size;
  return { items: items.slice(start, start + size), start, page, pages, total: items.length };
}

export function radarCapacity(available: number, rowHeight: number) {
  return rowHeight > 0 ? Math.max(LIST_SIZE, Math.floor(available / rowHeight)) : LIST_SIZE;
}

export function selectPage<T>(items: readonly T[], key: (item: T) => string, route: RadarRoute, size = LIST_SIZE) {
  const start = (route.page - 1) * (route.rows ?? LIST_SIZE);
  const index = route.selected === null ? start : items.findIndex(item => key(item) === route.selected);
  const visible = paginate(items, 1 + Math.floor((index < 0 ? start : index) / size), size);
  const selection = route.selected === null ? items[start] ?? visible.items[0] : items[index];
  return { ...visible, selection };
}

export interface BrokenSource { path: string; refs: BrokenRef[] }
export function groupBroken(refs: readonly BrokenRef[], includeNoise: boolean) {
  const sources = new Map<string, BrokenSource>();
  let noise = 0, total = 0;
  for (const ref of refs) {
    if (ref.source_noise) { noise++; if (!includeNoise) continue; }
    total++;
    let source = sources.get(ref.from);
    if (!source) { source = { path: ref.from, refs: [] }; sources.set(ref.from, source); }
    source.refs.push(ref);
  }
  const groups = Array.from(sources.values()).sort((a, b) => b.refs.length - a.refs.length || a.path.localeCompare(b.path));
  for (const source of groups) source.refs.sort((a, b) => a.line - b.line || a.col - b.col);
  return { groups, total, noise };
}

const severityRank: Record<FindingSeverity, number> = { error: 0, warning: 1, info: 2 };
export interface FindingSource { path: string; worst: FindingSeverity; findings: CheckFinding[]; plugins: string[] }
export function groupFindings(checks: readonly PluginCheck[]) {
  const sources = new Map<string, FindingSource>();
  let total = 0;
  for (const check of checks) {
    for (const finding of check.findings) {
      total++;
      let source = sources.get(finding.path);
      if (!source) { source = { path: finding.path, worst: finding.severity, findings: [], plugins: [] }; sources.set(finding.path, source); }
      source.findings.push(finding);
      if (severityRank[finding.severity] < severityRank[source.worst]) source.worst = finding.severity;
      if (!source.plugins.includes(check.name)) source.plugins.push(check.name);
    }
  }
  const groups = Array.from(sources.values()).sort((a, b) =>
    severityRank[a.worst] - severityRank[b.worst] || b.findings.length - a.findings.length || a.path.localeCompare(b.path));
  for (const source of groups) source.findings.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || severityRank[a.severity] - severityRank[b.severity]);
  return { groups, total };
}

export function partitionOrphans(entries: readonly Orphan[], includeNoise: boolean) {
  const silent: Orphan[] = [], indirect: Orphan[] = [];
  let noise = 0;
  for (const item of entries) {
    if (item.noise) { noise++; if (!includeNoise) continue; }
    (item.via_dir === 0 && item.ephemeral_refs === 0 ? silent : indirect).push(item);
  }
  return { silent, indirect, noise };
}

export function managedEntries<T extends { noise: boolean }>(entries: readonly T[], includeNoise: boolean) {
  const items = includeNoise ? entries : entries.filter(item => !item.noise);
  const noise = includeNoise ? entries.reduce((n, item) => n + Number(item.noise), 0) : entries.length - items.length;
  return { items, noise };
}

export function jobProgress(report: Progress | undefined, live: Progress): Progress {
  if (!report || live.state === 'error') return live;
  if (report.state === 'error' || report.state === 'ready') return report;
  if (live.state === 'ready') return live;
  if (report.state === 'running' && (live.state === 'pending' || live.done <= report.done)) return report;
  return live;
}
