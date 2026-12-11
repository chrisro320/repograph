import { t } from '../../i18n';
import type { Overview, TreeNode } from '@contract';
import { UNZONED, zoneLabel } from '../../shared/zones';

export const parentPath = (path: string) => path.slice(0, Math.max(path.lastIndexOf('/'), 0));
export const isUnder = (path: string, prefix: string) => !prefix || path === prefix || path.startsWith(`${prefix}/`);

export function readTreeLocation(params: URLSearchParams, overview: Overview | null) {
  const zone = params.get('zone');
  const zoneMeta = overview?.zones.find(item => item.id === zone);
  const path = params.get('path') ?? '';
  const target = path || zoneMeta?.paths[0] || '';
  const includeNoise = params.get('noise') === '1';
  const line = Number(params.get('line')) || null;
  const heading = params.get('heading');
  return { zone, zoneMeta, path, target, includeNoise, line, heading };
}

export function visibleTreeNode(node: TreeNode, { includeNoise, target, noiseFolder }: {
  includeNoise: boolean; target: string; noiseFolder?: string;
}, unzoned?: boolean) {
  return (!unzoned || node.zone === null) && (includeNoise || !node.noise ||
    (!!target && isUnder(target, node.path)) || (!!noiseFolder && isUnder(node.path, noiseFolder)));
}

export function isTreeText(node: TreeNode) {
  return node.type === 'file' && (node.kind === 'doc' || node.kind === 'code' || node.kind === 'data' || node.kind === 'other');
}

export function folderTrail(path: string) {
  const folders = new Set<string>(['']);
  for (let current = path; current; current = parentPath(current)) folders.add(current);
  return folders;
}

export function firstOpenFolders(children: readonly TreeNode[], overview: Pick<Overview, 'zones'> & {
  project: Pick<Overview['project'], 'key_docs'>;
} | null, includeNoise: boolean) {
  const roots = children.filter(node => node.type === 'dir' && node.has_children && (includeNoise || !node.noise));
  const hasRoot = (path: string) => roots.some(root => isUnder(path, root.path));
  if (overview) {
    const quietPaths = includeNoise ? [] : overview.zones.filter(zone => zone.role === 'ephemeral' || zone.agent_policy === 'ignore_by_default').flatMap(zone => zone.paths);
    const visible = (path: string) => hasRoot(path) && !quietPaths.some(prefix => isUnder(path, prefix));
    const key = overview.project.key_docs.find(doc => doc.exists && parentPath(doc.path) && visible(doc.path));
    if (key) return folderTrail(parentPath(key.path));

    for (const zone of overview.zones) {
      if (!zone.files || zone.id === UNZONED || !['canonical', 'production', 'code'].includes(zone.role)) continue;
      const path = zone.paths.find(visible);
      if (path) return folderTrail(path);
    }
  }
  return folderTrail(roots[0]?.path ?? '');
}

export interface ZoneAnnotations {
  labels: ReadonlyMap<string, string>;
  nested: ReadonlyMap<string, ReadonlySet<string>>;
}

export function zoneAnnotations(zones: Overview['zones']): ZoneAnnotations {
  const labels = new Map<string, string>();
  const nested = new Map<string, Set<string>>();
  for (const zone of zones) {
    labels.set(zone.id, zoneLabel(zone));
    if (zone.id === UNZONED) continue;
    for (const path of zone.paths) {
      for (let ancestor = parentPath(path); ancestor; ancestor = parentPath(ancestor)) {
        const ids = nested.get(ancestor) ?? new Set<string>();
        ids.add(zone.id);
        nested.set(ancestor, ids);
      }
    }
  }
  return { labels, nested };
}

const folderLabelKey = (label: string) => label.replace(/[\s_-]+/gu, '').toLowerCase();

export function nodeAnnotation(node: TreeNode, parentZone: string | null, { labels, nested }: ZoneAnnotations) {
  if (node.zone) {
    if (node.zone === parentZone) return null;
    const text = labels.get(node.zone) ?? node.zone;
    if (node.type === 'dir' && folderLabelKey(node.name) === folderLabelKey(text)) return null;
    return { text, title: text, kind: 'boundary' };
  }
  const descendants = node.type === 'dir' ? nested.get(node.path) : undefined;
  if (!descendants?.size) return null;
  const names = [...descendants].map(id => labels.get(id) ?? id);
  const title = t.tree.zoneNames(names);
  if (names.length === 1 && folderLabelKey(node.name) === folderLabelKey(title)) return null;
  return { text: names.length === 1 ? title : t.tree.crossZones(names.length), title, kind: 'summary' };
}

const projectKey = 'repograph.project.tree.open';
const storageKey = (root: string) => typeof window !== 'undefined' && 'repographPreferences' in window ? projectKey : `${projectKey}:${root}`;

export function readOpenFolders(root: string, storage?: Pick<Storage, 'getItem'>) {
  try {
    const raw = (storage ?? localStorage).getItem(storageKey(root));
    if (raw !== null) {
      const paths: unknown = JSON.parse(raw);
      if (Array.isArray(paths) && paths.every(path => typeof path === 'string')) return new Set<string>(paths);
    }
  } catch {}
  return null;
}

export function saveOpenFolders(root: string, paths: ReadonlySet<string>, storage?: Pick<Storage, 'setItem'>) {
  try { (storage ?? localStorage).setItem(storageKey(root), JSON.stringify([...paths])); } catch {}
}
