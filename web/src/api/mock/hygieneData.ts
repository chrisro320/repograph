import type { Hygiene, JobState, MediaKind, Ref, RefKind, ZoneRole } from '@contract';
import source from '../../../mock/hygiene.json';
import { configuredMeta } from '../../../mock/snapshot/taxonomy';

function member<const T extends string>(value: string, choices: readonly T[]): T {
  const result = choices.find(choice => value === choice);
  if (result === undefined) throw new Error(`Invalid mock fixture value: ${value}`);
  return result;
}
const jobs = ['pending', 'running', 'ready', 'error'] as const satisfies readonly JobState[];
const roles = ['canonical', 'production', 'experiment', 'code', 'tool', 'ephemeral', 'archive'] as const satisfies readonly ZoneRole[];
const media = ['image', 'model', 'video', 'audio'] as const satisfies readonly MediaKind[];
const refs = ['md_link', 'md_image', 'html_attr', 'css_url', 'import', 'mention',
  ...configuredMeta.reference_patterns.map(pattern => `pattern:${pattern.id}` as const)] as const satisfies readonly RefKind[];
const targets = ['file', 'dir', 'missing', 'external'] as const satisfies readonly Ref['target_type'][];
const skipReasons = ['extension', 'too_large'] as const satisfies readonly Hygiene['ref_scope']['skipped'][number]['reason'][];
const role = (value: string | null) => value === null ? null : member(value, roles);

export const scan = {
  ...source, state: member(source.state, jobs), progress: { ...source.progress, state: member(source.progress.state, jobs) },
  hotspots: source.hotspots.flatMap(row => {
    const noise = row.role === 'ephemeral';
    if (noise && source.hotspots.some(other => other.role === 'ephemeral' && row.path.startsWith(`${other.path}/`))) return [];
    return [{ ...row, role: role(row.role), noise }];
  }),
  duplicates: source.duplicates.map(group => ({ ...group, noise: false })),
  orphans: source.orphans.map(row => ({ ...row, role: role(row.role), kind: member(row.kind, media) })),
  broken: source.broken.map(row => ({ ...row, kind: member(row.kind, refs), target_type: member(row.target_type, targets) })),
  ref_scope: { ...source.ref_scope, skipped: source.ref_scope.skipped.map(row => ({ ...row, reason: member(row.reason, skipReasons) })) },
} satisfies Hygiene;
