import type { AssetMeta, ClassifyScope, CoverageCounts, TaxNode } from '@contract';
import { assetNodes, docNodes, settings } from '../../../mock/snapshot/taxonomy';
import { nodes } from './files';

type Classification = Pick<AssetMeta, 'category' | 'category_source' | 'suggestion'>;
const definitions = { assets: assetNodes, docs: docNodes };
const ids = { assets: new Set(assetNodes.map(node => node.id)), docs: new Set(docNodes.map(node => node.id)) };
export const knownCategory = (scope: ClassifyScope, id: string) => ids[scope].has(id);

export function classified(scope: ClassifyScope, rule: string | null, meta?: Classification) {
  return {
    category: meta?.category ?? rule,
    category_source: meta?.category != null ? meta.category_source : rule !== null ? 'rule' as const : null,
    category_unknown: meta?.category != null && !knownCategory(scope, meta.category),
    suggestion: meta?.suggestion ?? null,
  };
}

export function coverage(scope: ClassifyScope, rows: Iterable<{ path: string; category: string | null }>, catalog: ReadonlyMap<string, Classification>) {
  const counts: CoverageCounts = { total: 0, human: 0, agent: 0, rule: 0, none: 0, suggested: 0, needs_vision: 0 };
  const tree: TaxNode[] = [], byId = new Map<string, TaxNode>();
  for (const data of definitions[scope]) {
    const node: TaxNode = { ...data, count: 0, suggested: 0, oversized: false, children: [] };
    byId.set(node.id, node);
    const slash = node.id.lastIndexOf('/');
    (slash < 0 ? tree : byId.get(node.id.slice(0, slash))!.children).push(node);
  }
  function increment(id: string | null, key: 'count' | 'suggested') {
    // Removed ids can still belong below an existing parent; they never enter the uncategorised bucket.
    while (id) {
      const node = byId.get(id);
      if (node) node[key]++;
      const slash = id.lastIndexOf('/');
      id = slash < 0 ? null : id.slice(0, slash);
    }
  }
  for (const row of rows) {
    const file = nodes.get(row.path);
    if (!file || (scope === 'assets' && file.noise)) continue;
    const { category, category_source, suggestion } = classified(scope, row.category, catalog.get(row.path));
    counts.total++;
    counts[category_source ?? 'none']++;
    increment(category, 'count');
    if (suggestion) {
      counts.suggested++;
      if (suggestion.needs_vision) counts.needs_vision++;
      increment(suggestion.category, 'suggested');
    }
  }
  if (settings.max_leaf !== null) {
    for (const node of byId.values()) node.oversized = !node.children.length && node.count > settings.max_leaf;
  }
  return { tree, counts };
}
