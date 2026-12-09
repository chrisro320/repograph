import type { BoundaryRule, BoundaryViolation, Impact, ImpactGroup, ImpactHop, ModuleEdge, ModuleNode, Ref, TreeNode } from '@contract';
import { currentRefs, isUnder, missing, nodes } from './files';
import { comparePath } from './order';

export type Group = { id: string; label: string; paths: string[] };
type Link = Ref & { target: string };
type Member = TreeNode & { type: 'file'; kind: NonNullable<TreeNode['kind']> };
type Bucket = { id: string; kind: ModuleNode['kind']; label: string; paths: string[]; files: Member[] };

const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const normalized = (path: string) => path === '.' ? '' : path;
const below = (path: string, roots: string[]) => roots.some(root => isUnder(path, normalized(root)));
const metadata = (path: string) => /^(?:\.repograph(?:\/|$)|repograph\.toml$)/.test(path);
export const managed = (file: TreeNode | undefined, noise = false): file is Member => !!file && file.type === 'file' && !!file.kind
  && !metadata(file.path) && (noise || !file.noise && file.role !== 'ephemeral');

export function dependencyRows(noise = false): Link[] {
  const out: Link[] = [], seen = new Set<string>();
  for (const row of currentRefs()) {
    const file = nodes.get(row.from);
    if (!managed(file, noise) || row.broken || row.strength === 'informal' || row.target === null || row.target === row.from || !nodes.has(row.target)
      || row.target_type !== 'file' && row.target_type !== 'dir') continue;
    if (!/^(?:md_link$|md_image$|html_attr$|css_url$|import$|pattern:|extractor:)/.test(row.kind)
      && !(row.kind === 'mention' && (file.kind === 'code' || file.kind === 'data'))) continue;
    const key = JSON.stringify([row.from, row.line, row.target]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...row, target: row.target });
  }
  return out;
}

function directory(path: string, files: Member[]): Bucket {
  let dir = path;
  for (;;) {
    const next = files[0].path.slice(dir.length + 1).split('/');
    if (next.length < 2) break;
    const prefix = dir + '/' + next[0];
    if (!files.every(file => file.path.startsWith(prefix + '/'))) break;
    dir = prefix;
  }
  return { id: dir, kind: 'dir', label: dir.split('/').at(-1)!, paths: [dir], files };
}

function split(path: string, files: Member[]) {
  const directories = new Map<string, Member[]>();
  const loose: Member[] = [];
  for (const file of files) {
    const tail = file.path.slice(path ? path.length + 1 : 0);
    const slash = tail.indexOf('/');
    if (slash < 0) { loose.push(file); continue; }
    const dir = (path ? path + '/' : '') + tail.slice(0, slash);
    const group = directories.get(dir);
    if (group) group.push(file); else directories.set(dir, [file]);
  }
  const result = [...directories].map(([dir, members]) => directory(dir, members));
  if (loose.length) result.push({ id: 'loose:' + (path || '.'), label: path.split('/').at(-1) || '.', kind: 'loose', paths: loose.map(file => file.path), files: loose });
  return result;
}

function inside(bucket: Bucket) {
  if (bucket.kind === 'dir') return split(bucket.id, bucket.files);
  if (bucket.kind !== 'group') return [];
  const folders = bucket.paths.filter(path => nodes.get(normalized(path))?.type === 'dir');
  const children = folders.flatMap(path => {
    const files = bucket.files.filter(file => isUnder(file.path, normalized(path)));
    return !files.length ? [] : path === '.' ? split('', files) : [directory(path, files)];
  });
  const files = bucket.files.filter(file => !below(file.path, folders));
  if (files.length) children.push({ id: 'loose:' + bucket.id, label: bucket.label, kind: 'loose', paths: files.map(file => file.path), files });
  return children;
}

function fill(initial: Bucket[], links: Link[]) {
  const buckets = initial.slice();
  while (buckets.length < 10) {
    const ranked = buckets.flatMap(bucket => {
      if (bucket.kind !== 'dir') return [];
      const children = inside(bucket);
      if (children.length < 2 || buckets.length + children.length - 1 > 25) return [];
      const internal = links.filter(row => isUnder(row.from, bucket.id) && isUnder(row.target, bucket.id));
      const imports = internal.filter(row => row.kind === 'import' || row.kind.startsWith('extractor:')).length;
      return [{ bucket, children, refs: internal.length, imports }];
    });
    ranked.sort((a, b) => b.imports - a.imports || b.refs - a.refs || b.bucket.files.length - a.bucket.files.length || comparePath(a.bucket.id, b.bucket.id));
    const best = ranked[0];
    if (!best) break;
    buckets.splice(buckets.indexOf(best.bucket), 1, ...best.children);
  }
  return buckets;
}

function topBuckets(groups: Map<string, Group>, links: Link[]) {
  let files = [...nodes.values()].filter((file): file is Member => managed(file));
  const human: Bucket[] = [];
  for (const { id, label, paths } of groups.values()) {
    const members = files.filter(file => below(file.path, paths));
    files = files.filter(file => !below(file.path, paths));
    if (members.length) human.push({ id: 'group:' + id, kind: 'group', label, paths, files: members });
  }
  return fill([...human, ...split('', files)], links);
}

function scopedBuckets(scope: string, top: Bucket[], links: Link[]) {
  const topScope = top.find(bucket => bucket.id === scope);
  if (topScope) return { scopeBucket: topScope, buckets: fill(inside(topScope), links) };
  const scopeNode = nodes.get(scope);
  const ancestor = top.find(bucket => bucket.files.some(file => isUnder(file.path, scope)));
  if (!scopeNode || scopeNode.type !== 'dir' || !ancestor) return missing(scope);
  const scopeBucket = directory(scope, ancestor.files.filter(file => isUnder(file.path, scope)));
  return { scopeBucket: ancestor, buckets: fill(inside(scopeBucket), links) };
}

function owners(buckets: Bucket[]) {
  const files = new Map<string, string>();
  const dirs = new Map<string, string | null>();
  for (const bucket of buckets) for (const file of bucket.files) {
    files.set(file.path, bucket.id);
    for (let dir = parent(file.path);; dir = parent(dir)) {
      if (!dirs.has(dir)) dirs.set(dir, bucket.id);
      else if (dirs.get(dir) !== bucket.id) dirs.set(dir, null);
      if (!dir) break;
    }
  }
  return (path: string) => files.get(path) ?? dirs.get(path);
}

function layout(buckets: Bucket[], edges: ModuleEdge[], context: Set<string>) {
  const ids = buckets.map(bucket => bucket.id).sort(comparePath);
  const outgoing = new Map(ids.map(id => [id, new Set(edges.filter(edge => edge.from === id).map(edge => edge.to))]));
  const reach = (id: string) => {
    const seen = new Set<string>(), next = [...outgoing.get(id) ?? []];
    for (const path of next) if (!seen.has(path)) {
      seen.add(path);
      for (const target of outgoing.get(path) ?? []) if (!seen.has(target)) next.push(target);
    }
    return seen;
  };
  const links = new Map(ids.map(id => [id, reach(id)]));
  const component = new Map<string, string>();
  const cycles: string[][] = [];
  const cyclic = new Map<string, number>();
  for (const id of ids) {
    if (component.has(id)) continue;
    const peers = [id, ...ids.filter(to => to !== id && links.get(id)?.has(to) && links.get(to)?.has(id))];
    for (const peer of peers) component.set(peer, id);
    if (peers.length > 1) {
      for (const peer of peers) cyclic.set(peer, cycles.length);
      cycles.push(peers);
    }
  }
  const next = new Map<string, Set<string>>();
  for (const edge of edges) {
    const from = component.get(edge.from)!, to = component.get(edge.to)!;
    if (from === to) { edge.cycle = true; continue; }
    const deps = next.get(from);
    if (deps) deps.add(to); else next.set(from, new Set([to]));
  }
  const ranks = new Map<string, number>();
  function rank(id: string): number {
    const cached = ranks.get(id);
    if (cached !== undefined) return cached;
    let length = 0;
    for (const target of next.get(id) ?? []) length = Math.max(length, rank(target) + 1);
    ranks.set(id, length);
    return length;
  }
  const max = Math.max(0, ...ids.map(id => rank(component.get(id)!)));
  const counts = new Map<number, number>();
  const byId = new Map(buckets.map(bucket => [bucket.id, bucket]));
  const graphNodes = ids.map((id): ModuleNode => {
    const bucket = byId.get(id)!;
    const layer = max - rank(component.get(id)!);
    const order = counts.get(layer) ?? 0;
    counts.set(layer, order + 1);
    const kinds: ModuleNode['kinds'] = {};
    for (const file of bucket.files) kinds[file.kind] = (kinds[file.kind] ?? 0) + 1;
    return { id, kind: bucket.kind, label: bucket.label, paths: bucket.paths, files: bucket.files.length, kinds, layer, order,
      cycle: cyclic.get(id) ?? null, drill: !context.has(id) && inside(bucket).some(child => child.id !== id), ...(context.has(id) ? { context: true } : {}) };
  });
  return { nodes: graphNodes, cycles };
}

export function graphRead(groups: Map<string, Group>, rules: BoundaryRule[], links: Link[], scope: string | undefined, docs: boolean) {
  const top = topBuckets(groups, links);
  const scoped = scope ? scopedBuckets(scope, top, links) : null;
  const own = owners(top), inner = scoped && owners(scoped.buckets);
  const findings: BoundaryViolation[] = [];
  const edgeMap = new Map<string, { edge: ModuleEdge; sources: Set<string> }>();
  const context = new Set<string>();
  for (const row of links) {
    const sourceDoc = nodes.get(row.from)?.kind === 'doc';
    const fromTop = own(row.from), toTop = own(row.target);
    const broken = !sourceDoc ? rules.filter(rule => rule.enabled && below(row.from, rule.from) && !below(row.from, rule.to) && below(row.target, rule.to)) : [];
    for (const rule of broken) findings.push({ rule: rule.id, from: row.from, target: row.target, raw: row.raw, line: row.line, col: row.col, kind: row.kind,
      from_module: fromTop ?? '', to_module: toTop ?? '' });
    if (sourceDoc && !docs) continue;
    const fromInner = inner?.(row.from), toInner = inner?.(row.target);
    if (scoped && !fromInner && !toInner) continue;
    const from = fromInner ?? fromTop, to = toInner ?? toTop;
    if (!from || !to || from === to) continue;
    if (scoped && ((!fromInner && from === scoped.scopeBucket.id) || (!toInner && to === scoped.scopeBucket.id))) continue;
    if (scoped && !fromInner) context.add(from);
    if (scoped && !toInner) context.add(to);
    const key = JSON.stringify([from, to]);
    let entry = edgeMap.get(key);
    if (!entry) {
      entry = { edge: { from, to, refs: 0, files: 0, cycle: false, rule: null, violations: 0 }, sources: new Set() };
      edgeMap.set(key, entry);
    }
    entry.edge.refs++;
    entry.sources.add(row.from);
    if (broken.length) { entry.edge.rule ??= broken[0].id; entry.edge.violations++; }
  }
  findings.sort((a, b) => comparePath(a.from, b.from) || a.line - b.line || a.col - b.col);
  const edges = [...edgeMap.values()].map(({ edge, sources }) => ({ ...edge, files: sources.size }));
  const local = scoped?.buckets ?? top;
  const visible = scoped ? [...local, ...top.filter(bucket => context.has(bucket.id))] : local;
  const code = new Set(local.flatMap(bucket => bucket.files.filter(file => file.kind === 'code').map(file => file.path)));
  return { ...layout(visible, edges, context), edges, violations: { total: findings.length, items: findings.slice(0, 500) }, code };
}

export function impactRead(path: string, noise: boolean, groups: Map<string, Group>): Impact {
  const root = normalized(path);
  const type = nodes.get(root)?.type ?? 'missing';
  const inside = new Set<string>();
  if (type === 'dir') for (const file of nodes.values()) {
    if (managed(file) && isUnder(file.path, root)) inside.add(file.path);
  }
  else if (type === 'file') inside.add(path);
  const links = dependencyRows(noise);
  const buckets = topBuckets(groups, links);
  const byFile = new Map(buckets.flatMap(bucket => bucket.files.map(file => [file.path, bucket] as const)));
  const touches = (row: Link, paths: Set<string>) => {
    if (paths.has(row.target)) return [row.target];
    if (row.target_type !== 'dir' || !row.kind.startsWith('extractor:')) return [];
    return [...paths].filter(path => parent(path) === row.target);
  };
  const directHits = new Map<string, { row: Link; via: string[] }[]>();
  const secondHits = new Map<string, { row: Link; via: string[] }[]>();
  for (const row of links) {
    if (inside.has(row.from) || !(type === 'dir' && isUnder(row.target, root) || touches(row, inside).length)) continue;
    const hits = directHits.get(row.from);
    if (hits) hits.push({ row, via: [] }); else directHits.set(row.from, [{ row, via: [] }]);
  }
  const directPaths = new Set(directHits.keys());
  for (const row of links) {
    if (inside.has(row.from) || directHits.has(row.from)) continue;
    const via = touches(row, directPaths);
    if (!via.length) continue;
    const hits = secondHits.get(row.from);
    if (hits) hits.push({ row, via }); else secondHits.set(row.from, [{ row, via }]);
  }
  function hop(hits: typeof directHits): ImpactHop {
    const grouped = new Map<string, ImpactGroup>();
    let refs = 0;
    for (const [path, evidence] of hits) {
      const bucket = byFile.get(path);
      const module = bucket?.id ?? 'loose:.';
      let group = grouped.get(module);
      if (!group) {
        group = { module, label: bucket?.label ?? '.', kind: bucket?.kind ?? 'loose', files: 0, refs: 0, items: [] };
        grouped.set(module, group);
      }
      refs += evidence.length;
      group.refs += evidence.length;
      group.files++;
      group.items.push({ path, kind: nodes.get(path)!.kind!, refs: evidence.length,
        lines: evidence.map(({ row: { line, target, kind } }) => ({ line, target, kind })).sort((a, b) => a.line - b.line).slice(0, 3),
        via: [...new Set(evidence.flatMap(item => item.via))].sort(comparePath).slice(0, 3) });
    }
    const result = [...grouped.values()].sort((a, b) => b.files - a.files || comparePath(a.module, b.module));
    for (const group of result) {
      group.items.sort((a, b) => b.refs - a.refs || comparePath(a.path, b.path));
      if (group.items.length > 30) group.items.length = 30;
    }
    return { files: hits.size, refs, groups: result, complete: true };
  }
  if (type === 'missing' && !directHits.size) return missing(path);
  return { path, type, files: inside.size, direct: hop(directHits), second: hop(secondHits) };
}
