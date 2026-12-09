import type { AssetSet, MediaKind, SetRef, SetRole, SetSummary } from '@contract';
import { setSamples } from '../../../mock/scenarios';
import { assets, nodes } from './files';
import { visualPackEnabled } from './plugins';
import { scenario } from './scenario';
import { registerUndoSource } from './undo';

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

registerUndoSource({
  capture: () => structuredClone(sets),
  restore: snapshot => {
    const saved = snapshot as Map<string, AssetSet>;
    sets.clear();
    memberships.clear();
    for (const [id, set] of saved) replaceSet(id, structuredClone(set));
  },
});
export function setOf(path: string) {
  const id = memberships.get(path);
  return id === undefined ? undefined : sets.get(id);
}

const baseRoles = [
  { id: 'image', label: '圖片', rank: 0 }, { id: 'video', label: '影片', rank: 10 },
  { id: 'audio', label: '音訊', rank: 20 }, { id: 'model', label: '模型', rank: 30 },
];
const namedRoles = [
  { id: 'wireframe', label: '線框', rank: 1, words: 'wireframe wireframes wire'.split(' ') },
  { id: 'reference', label: '比對／參考', rank: 2, words: 'compare comparison comparisons ref refs reference references feedback'.split(' ') },
  { id: 'concept', label: '概念圖', rank: -3, words: 'concept concepts sketch sketches ideation'.split(' ') },
  { id: 'screenshot', label: '實機截圖', rank: -1, words: 'screenshot screenshots ingame gameplay game capture captures'.split(' ') },
  { id: 'texture', label: '貼圖', rank: 3, words: 'texture textures albedo normal roughness metallic orm basecolor atlas'.split(' ') },
  { id: 'render', label: '渲染', rank: -2, words: 'render renders rendered turntable turntables preview previews blockout'.split(' ') },
];
const fullRoles = [...baseRoles, ...namedRoles].sort((a, b) => a.rank - b.rank);
const activeRoles = () => visualPackEnabled() ? fullRoles : baseRoles;
export const roleDefinitions = () => activeRoles().map(({ id, label }) => ({ id, label }));
export const knownRole = (id: string) => activeRoles().some(r => r.id === id);
export function roleOf(set: AssetSet, path: string): SetRole {
  const kind = assets.get(path)?.kind ?? 'image';
  const stored = set.roles[path];
  if (stored) return knownRole(stored) ? stored : kind;
  if (kind !== 'image' || !visualPackEnabled()) return kind;
  for (const part of path.replace(/\.[^/.]+$/, '').split('/').reverse()) {
    const words = part.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u);
    const role = namedRoles.find(r => words.some(w => r.words.includes(w)));
    if (role) return role.id;
  }
  return kind;
}

export function setFacts(set: AssetSet, matching?: ReadonlySet<string>) {
  const live = set.members.filter(path => nodes.has(path) && (!matching || matching.has(path)));
  const rules = activeRoles();
  const raster = (p: string) => Number(assets.get(p)?.kind === 'image' && !p.toLowerCase().endsWith('.svg'));
  const order = (p: string) => rules.findIndex(r => r.id === roleOf(set, p));
  const ordered = live.toSorted((a, b) => raster(b) - raster(a) || order(a) - order(b));
  const cover = set.cover && live.includes(set.cover) ? set.cover : ordered[0] ?? '';
  const kinds = [...new Set(live.flatMap(path => {
    const asset = assets.get(path);
    return asset ? [asset.kind] : [];
  }))];
  if (matching) kinds.sort((a, b) =>
    ['image', 'model', 'video', 'audio'].indexOf(a) - ['image', 'model', 'video', 'audio'].indexOf(b));
  return { ordered, cover, kinds };
}

export function setRef(set: AssetSet, path: string, matching?: ReadonlySet<string>): SetRef {
  const { ordered, kinds } = setFacts(set, matching);
  return { id: set.id, title: set.title, size: set.members.length, state: set.state, role: roleOf(set, path),
    ...(matching ? { matching_size: matching.size, matching_members: set.members.filter(member => matching.has(member)) } : {}),
    previews: ordered.filter(member => member !== path).slice(0, 3), kinds };
}

export function setSummary({ members, roles: _roles, cover, ...rest }: AssetSet, resolved: string, kinds: MediaKind[]): SetSummary {
  return { ...rest, cover: resolved, kinds, size: members.length };
}
