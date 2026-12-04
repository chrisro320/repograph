import type { AssetMeta, ClassifyScope, CoverageCounts, TaxNode } from '@contract';
import { assetNodes, docNodes, settings } from '../../../mock/snapshot/taxonomy';
import { nodes } from './files';
import { setOf } from './setFacts';

type Classification = Pick<AssetMeta, 'category' | 'category_source' | 'suggestion'>;
const definitions = { assets: assetNodes, docs: docNodes };
const ids = { assets: new Set(assetNodes.map(node => node.id)), docs: new Set(docNodes.map(node => node.id)) };
export const knownCategory = (scope: ClassifyScope, id: string) => ids[scope].has(id);

export function classified(scope: ClassifyScope, rule: string | null, meta?: Classification, inherited: string | null = null) {
  const explicit = meta?.category ?? inherited;
  return {
    category: explicit ?? rule,
    category_source: meta?.category != null ? meta.category_source : inherited !== null ? 'set' as const : rule !== null ? 'rule' as const : null,
    category_unknown: explicit !== null && !knownCategory(scope, explicit),
    suggestion: meta?.suggestion ?? null,
  };
}

export function coverage(scope: ClassifyScope, rows: Iterable<{ path: string; category: string | null }>, catalog: ReadonlyMap<string, Classification>) {
  const counts: CoverageCounts = { total: 0, human: 0, agent: 0, rule: 0, set: 0, none: 0, suggested: 0, suggested_sets: 0, needs_vision: 0 };
  const tree: TaxNode[] = [], byId = new Map<string, TaxNode>();
  const suggestions = new Set<string>();
  const suggestionsByCategory = new Map<string, Set<string>>();
  for (const data of definitions[scope]) {
    const node: TaxNode = { ...data, count: 0, suggested: 0, oversized: false, children: [] };
    byId.set(node.id, node);
    const slash = node.id.lastIndexOf('/');
    (slash < 0 ? tree : byId.get(node.id.slice(0, slash))!.children).push(node);
  }
  function increment(id: string | null, pending?: string) {
    // Removed ids can still belong below an existing parent; they never enter the uncategorised bucket.
    while (id) {
      const node = byId.get(id);
      if (node) {
        if (!pending) node.count++;
        else {
          const seen = suggestionsByCategory.get(id);
          if (!seen) {
            suggestionsByCategory.set(id, new Set([pending]));
            node.suggested++;
          } else if (!seen.has(pending)) {
            seen.add(pending);
            node.suggested++;
          }
        }
      }
      const slash = id.lastIndexOf('/');
      id = slash < 0 ? null : id.slice(0, slash);
    }
  }
  for (const row of rows) {
    const file = nodes.get(row.path);
    if (!file || (scope === 'assets' && file.noise)) continue;
    const set = scope === 'assets' ? setOf(row.path) : undefined;
    const { category, category_source, suggestion } = classified(scope, row.category, catalog.get(row.path),
      set?.state === 'confirmed' ? set.category : null);
    counts.total++;
    counts[category_source ?? 'none']++;
    increment(category);
    if (suggestion) {
      counts.suggested++;
      if (suggestion.needs_vision) counts.needs_vision++;
    }
    const key = set?.id ?? `file:${row.path}`;
    if (set?.state === 'proposed') {
      suggestions.add(key);
      increment(set.category, key);
    }
    if (suggestion && (!set || suggestion.category !== set.category)) {
      suggestions.add(key);
      increment(suggestion.category, key);
    }
  }
  counts.suggested_sets = scope === 'assets' ? suggestions.size : counts.suggested;
  if (settings.max_leaf !== null) {
    for (const node of byId.values()) node.oversized = !node.children.length && node.count > settings.max_leaf;
  }
  return { tree, counts };
}
