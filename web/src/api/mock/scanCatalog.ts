import type { AssetMeta, DocMeta } from '@contract';
import { entries, docEntries, trackMember } from './catalog';
import { contentHash } from './content';
import { assets, nodes } from './files';
import { changed } from './revision';
import { replaceSet, sets } from './setFacts';

let previous: Set<string> | undefined;
function carry<T extends AssetMeta | DocMeta>(records: Map<string, T>, asset: boolean) {
  const sources = new Map<string, string | null>();
  for (const [path, m] of records) {
    if (!nodes.has(path) && m.sha256) sources.set(m.sha256, sources.has(m.sha256) ? null : path);
  }
  const matches = new Map<string, string | null>();
  if (sources.size) for (const [path, node] of nodes) {
    if (previous?.has(path) || records.has(path) || !(asset ? assets.has(path) : node.kind === 'doc')) continue;
    const from = sources.get(contentHash(path) ?? '');
    if (from) matches.set(from, matches.has(from) ? null : path);
  }
  const moves = new Map<string, string>();
  for (const [from, to] of matches) if (to) {
    records.set(to, records.get(from)!);
    records.delete(from);
    moves.set(from, to);
  }
  return moves;
}

export function scanCatalog(writable: boolean) {
  let count = 0;
  if (writable) {
    let filled = false;
    for (const s of sets.values()) for (const p of s.members) {
      if (!entries.has(p) && trackMember(p, false, s.updated_at)) filled = true;
    }
    const moved = carry(entries, true);
    const movedDocs = carry(docEntries, false);
    if (movedDocs.size) for (const meta of docEntries.values()) {
      const next = meta.replaced_by && movedDocs.get(meta.replaced_by);
      if (next) meta.replaced_by = next;
    }
    count = moved.size + movedDocs.size;
    if (moved.size) for (const [id, set] of sets) {
      if (!set.members.some(p => moved.has(p))) continue;
      const to = (p: string) => moved.get(p) ?? p;
      replaceSet(id, { ...set, members: set.members.map(to), cover: set.cover && to(set.cover),
        roles: Object.fromEntries(Object.entries(set.roles).map(([p, role]) => [to(p), role])) });
    }
    if (count || filled) changed();
  }
  previous = new Set(nodes.keys());
  return count;
}
