import type { Hygiene, JobState, MediaKind, Ref, RefKind, SpaceEntry, SpaceLevel, TreeNode, ZoneRole } from '@contract';
import { comparePath } from './order';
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
  naming_enabled: false,
  orphans: source.orphans.map(row => ({ ...row, role: role(row.role), kind: member(row.kind, media) })),
  broken: source.broken.map(row => ({ ...row, kind: member(row.kind, refs), target_type: member(row.target_type, targets) })),
  ref_scope: { ...source.ref_scope, skipped: source.ref_scope.skipped.map(row => ({ ...row, reason: member(row.reason, skipReasons) })) },
} satisfies Hygiene;

export function spaceLevel(nodes: ReadonlyMap<string, TreeNode>, path: string, includeNoise: boolean): SpaceLevel {
  const prefix = path ? `${path}/` : '';
  const children = new Map<string, SpaceEntry>();
  let noise_files = 0;
  for (const node of nodes.values()) {
    if (node.type !== 'file' || !node.path.startsWith(prefix)) continue;
    if (node.noise) {
      noise_files++;
      if (!includeNoise) continue;
    }
    const slash = node.path.indexOf('/', prefix.length);
    const child = slash < 0 ? node.path : node.path.slice(0, slash);
    const { zone, role } = nodes.get(child)!;
    const entry = children.get(child) ?? { path: child, bytes: 0, files: 0, directory: slash >= 0, zone, role, noise: true, managed_media: false };
    entry.bytes += node.size;
    entry.files++;
    entry.noise &&= node.noise;
    entry.managed_media ||= !node.noise && media.some(kind => kind === node.kind);
    children.set(child, entry);
  }
  return { path, noise_files, children: [...children.values()].sort((a, b) => b.bytes - a.bytes || comparePath(a.path, b.path)) };
}
