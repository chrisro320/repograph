import type { Health, JobState, Meta } from '@contract';
import { t } from '../i18n';

export type HealthVitalState = 'fine' | 'caution' | 'danger' | 'scanning';
type Findings = Pick<Health, 'hygiene_state' | 'broken_refs' | 'format_mismatches' | 'duplicate_groups'>;

export function radarScanState(meta: Meta, rescanning: boolean, error: unknown): JobState {
  if (rescanning) return 'running';
  if (error || meta.scan.state === 'error') return 'error';
  return meta.scan.state === 'ready' ? meta.hygiene.state : meta.scan.state;
}

export function evaluateHealthVital(health: Findings, live: JobState = health.hygiene_state) {
  const { hygiene_state, broken_refs: broken, format_mismatches: formats, duplicate_groups: duplicates } = health;
  if (live === 'error' || hygiene_state === 'error') {
    return { state: 'danger', label: t.overview.critical, summary: t.overview.healthIncomplete, total: null } as const;
  }
  if (live !== 'ready' || hygiene_state !== 'ready' || duplicates === null) {
    return { state: 'scanning', label: t.overview.scanning, summary: t.overview.analyzing, total: null } as const;
  }
  const total = broken + formats + duplicates;
  if (!total) return { state: 'fine', label: t.overview.healthy, summary: t.overview.noIssues, total } as const;
  const critical = broken >= 20 || (broken > 0 && formats > 0);
  return { state: critical ? 'danger' : 'caution', label: critical ? t.overview.critical : t.overview.caution,
    summary: t.overview.issueCount(total), total } as const;
}
