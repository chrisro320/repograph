import type { AssetMeta, AssetSet, MediaKind, SetRef, SetRole, SetSummary } from '@contract';
import { setSamples } from '../../../mock/scenarios';
import { assets, nodes } from './files';
import { scenario } from './scenario';

export const sets = new Map<string, AssetSet>();
const memberships = new Map<string, string>();

export function replaceSet(id: string, set: AssetSet | null) {
  for (const path of sets.get(id)?.members ?? []) if (memberships.get(path) === id) memberships.delete(path);
  if (!set) sets.delete(id);
  else {
    sets.set(id, set);
    for (const path of set.members) memberships.set(path, id);
  }
}

if (scenario === 'sets') for (const set of setSamples) replaceSet(set.id, structuredClone(set));

export function setOf(path: string) {
  const id = memberships.get(path);
  return id === undefined ? undefined : sets.get(id);
}

const rolePatterns: [SetRole, RegExp][] = [
  ['wireframe', /\bwire(?:frame)?\b/], ['reference', /\b(?:compare|comparison|ref|reference)\b/],
  ['screenshot', /\b(?:screenshot|gameplay|ingame)\b/], ['concept', /\b(?:concept|sketch)\b/],
  ['texture', /\b(?:texture|albedo|normal)\b/], ['render', /\b(?:render|turntable)\b/],
];
export const roleRank: Record<SetRole, number> = { model: 0, concept: 1, render: 2, screenshot: 3, wireframe: 4, reference: 5, texture: 6, video: 7, audio: 8, image: 9 };
export function roleOf(set: AssetSet, path: string): SetRole {
  const kind = assets.get(path)?.kind ?? 'image';
  if (set.roles[path]) return set.roles[path];
  if (kind !== 'image') return kind;
  const name = path.split('/').at(-1)!.replace(/[_-]/g, ' ').toLowerCase();
  return rolePatterns.find(([, pattern]) => pattern.test(name))?.[0] ?? 'image';
}

export function setFacts(set: AssetSet, entries: ReadonlyMap<string, AssetMeta>) {
  const live = set.members.filter(path => nodes.has(path));
  const ordered = live.toSorted((a, b) => roleRank[roleOf(set, a)] - roleRank[roleOf(set, b)]);
  const cover = set.cover && live.includes(set.cover) ? set.cover : ordered[0] ?? '';
  const kinds = [...new Set(live.flatMap(path => {
    const asset = assets.get(path);
    return asset ? [asset.kind] : [];
  }))];
  const pending = live.filter(path => {
    const suggestion = entries.get(path)?.suggestion;
    return suggestion && suggestion.category !== set.category;
  }).length;
  return { ordered, cover, kinds, pending };
}

export function setRef(set: AssetSet, path: string, entries: ReadonlyMap<string, AssetMeta>): SetRef {
  const { ordered, kinds, pending } = setFacts(set, entries);
  return { id: set.id, title: set.title, size: set.members.length, state: set.state, role: roleOf(set, path),
    previews: ordered.filter(member => member !== path).slice(0, 3), kinds, pending_members: pending };
}

export function setSummary({ members, roles: _roles, cover, ...rest }: AssetSet, resolved: string, kinds: MediaKind[], pending_members: number): SetSummary {
  return { ...rest, cover: resolved, kinds, size: members.length, pending_members };
}
