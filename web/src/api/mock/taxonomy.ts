import type { AssetMeta, ClassifyScope, CoverPreview, CoverageCounts, TaxNode } from '@contract';
import { assetNodes, docNodes, settings } from '../../../mock/snapshot/taxonomy';
import { pendingSuggestion } from './content';
import { nodes, rasterCover } from './files';
import { setOf } from './setFacts';
import { registerUndoSource } from './undo';

export type AssetNodeDef = Pick<TaxNode, 'id' | 'label' | 'note'>;
type Classification = Pick<AssetMeta, 'category' | 'category_source' | 'suggestion'>;
let mutableAssetNodes: AssetNodeDef[] = assetNodes.map(node => ({ ...node }));
export const ruleOverrides = new Map<string, string | null>();
const ids = { assets: new Set(mutableAssetNodes.map(node => node.id)), docs: new Set(docNodes.map(node => node.id)) };
export const currentAssetNodes = (): readonly AssetNodeDef[] => mutableAssetNodes;
export function replaceAssetNodes(next: AssetNodeDef[]) {
  mutableAssetNodes = next;
  ids.assets = new Set(next.map(node => node.id));
}
export const assetRuleCategory = (path: string, fallback: string | null) =>
  ruleOverrides.has(path) ? ruleOverrides.get(path)! : fallback;
export const knownCategory = (scope: ClassifyScope, id: string) => ids[scope].has(id);

registerUndoSource({
  capture: () => ({ nodes: structuredClone(mutableAssetNodes), rules: new Map(ruleOverrides) }),
  restore: snapshot => {
    const { nodes: savedNodes, rules } = snapshot as { nodes: AssetNodeDef[]; rules: Map<string, string | null> };
    replaceAssetNodes(structuredClone(savedNodes));
    ruleOverrides.clear();
    for (const [k, v] of rules) ruleOverrides.set(k, v);
  },
});
export function classified(scope: ClassifyScope, path: string, rule: string | null, meta?: Classification, inherited: string | null = null) {
  const explicit = meta?.category ?? inherited;
  return {
    category: explicit ?? rule,
    category_source: meta?.category != null ? meta.category_source : inherited !== null ? 'set' as const : rule !== null ? 'rule' as const : null,
    category_unknown: explicit !== null && !knownCategory(scope, explicit),
    suggestion: pendingSuggestion(path, meta?.suggestion),
  };
}

export function coverage(scope: ClassifyScope, rows: Iterable<{ path: string; category: string | null }>, catalog: ReadonlyMap<string, Classification>) {
  const counts: CoverageCounts = { total: 0, human: 0, agent: 0, rule: 0, set: 0, none: 0, suggested: 0, suggested_sets: 0, needs_vision: 0 };
  const tree: TaxNode[] = [], byId = new Map<string, TaxNode>();
  const suggestions = new Set<string>();
  const suggestionsByCategory = new Map<string, Set<string>>();
  for (const data of scope === 'assets' ? mutableAssetNodes : docNodes) {
    const node: TaxNode = { ...data, count: 0, suggested: 0, oversized: false, children: [], cover: null };
    byId.set(node.id, node);
    const slash = node.id.lastIndexOf('/');
    (slash < 0 ? tree : byId.get(node.id.slice(0, slash))!.children).push(node);
  }
  function increment(id: string | null, pending?: string, cover?: CoverPreview | null) {
    // Removed ids can still belong below an existing parent; they never enter the uncategorised bucket.
    while (id) {
      const node = byId.get(id);
      if (node) {
        if (!pending) {
          node.count++;
          if (!node.cover && cover) node.cover = cover;
        } else {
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
    const { category, category_source, suggestion } = classified(scope, row.path, row.category, catalog.get(row.path),
      set?.state === 'confirmed' ? set.category : null);
    counts.total++;
    counts[category_source ?? 'none']++;
    increment(category, undefined, scope === 'assets' ? rasterCover(row.path) : null);
    if (suggestion) {
      counts.suggested++;
      if (suggestion.needs_vision) counts.needs_vision++;
    }
    const key = set?.id ?? `file:${row.path}`;
    if (set?.state === 'proposed') {
      suggestions.add(key);
      increment(set.category, key);
    }
    if (!set && suggestion) {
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
