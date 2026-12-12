import type { AssetMeta, ClassifyScope, CoverPreview, CoverageCounts, FileKind, TaxNode } from '@contract';
import { assetNodes, docNodes, settings } from '../../../mock/snapshot/taxonomy';
import { pendingSuggestion, secondOpinion } from './content';
import { nodes, rasterCover } from './files';
import { comparePath } from './order';
import { judgeDemo } from './scenario';
import { setOf } from './setFacts';
import { registerUndoSource } from './undo';

export type AssetNodeDef = Pick<TaxNode, 'id' | 'label' | 'note'>;
type Classification = Pick<AssetMeta, 'category' | 'category_source' | 'suggestion' | 'second_opinion'>;
let mutableAssetNodes: AssetNodeDef[] = judgeDemo ? [] : assetNodes.map(node => ({ ...node }));
let mutableDocNodes: AssetNodeDef[] = judgeDemo ? [] : docNodes.map(node => ({ ...node }));
export const ruleOverrides = new Map<string, string | null>();
const ids = { assets: new Set(mutableAssetNodes.map(node => node.id)), docs: new Set(mutableDocNodes.map(node => node.id)) };
export const currentAssetNodes = (): readonly AssetNodeDef[] => mutableAssetNodes;
export function replaceAssetNodes(next: AssetNodeDef[]) {
  mutableAssetNodes = next;
  ids.assets = new Set(next.map(node => node.id));
}
export const assetRuleCategory = (path: string, fallback: string | null) =>
  ruleOverrides.has(path) ? ruleOverrides.get(path)! : judgeDemo ? null : fallback;
export const knownCategory = (scope: ClassifyScope, id: string) => ids[scope].has(id);
export const currentDocNodes = (): readonly AssetNodeDef[] => mutableDocNodes;
export function replaceDocNodes(next: AssetNodeDef[]) {
  mutableDocNodes = next;
  ids.docs = new Set(next.map(node => node.id));
}
export function addDocNode(node: AssetNodeDef) {
  mutableDocNodes.push(node);
  ids.docs.add(node.id);
}

registerUndoSource({
  capture: () => ({ assets: mutableAssetNodes.slice(), docs: mutableDocNodes.slice(), rules: new Map(ruleOverrides) }),
  restore: snapshot => {
    const { assets, docs, rules } = snapshot as { assets: AssetNodeDef[]; docs: AssetNodeDef[]; rules: Map<string, string | null> };
    replaceAssetNodes(assets);
    replaceDocNodes(docs);
    ruleOverrides.clear();
    for (const [k, v] of rules) ruleOverrides.set(k, v);
  },
});
export function classified(scope: ClassifyScope, path: string, rule: string | null, meta?: Classification, inherited: string | null = null) {
  if (judgeDemo && rule !== null && !knownCategory(scope, rule)) rule = null;
  const explicit = meta?.category ?? inherited;
  return {
    category: explicit ?? rule,
    category_source: meta?.category != null ? meta.category_source : inherited !== null ? 'set' as const : rule !== null ? 'rule' as const : null,
    category_unknown: explicit !== null && !knownCategory(scope, explicit),
    suggestion: pendingSuggestion(path, meta?.suggestion),
  };
}

export function needsDecision(scope: ClassifyScope, path: string, category: string | null, meta?: Classification) {
  if (category && knownCategory(scope, category)) return false;
  const suggestion = pendingSuggestion(path, meta?.suggestion);
  if (!suggestion) return false;
  const second = secondOpinion(path, meta);
  return second ? second.category !== suggestion.category || Math.min(second.confidence, suggestion.confidence) < 0.8 : !!suggestion.model;
}

export function coverage(scope: ClassifyScope, rows: Iterable<{ path: string; category: string | null }>, catalog: ReadonlyMap<string, Classification>) {
  const counts: CoverageCounts = { total: 0, human: 0, agent: 0, rule: 0, set: 0, none: 0, suggested: 0, suggested_sets: 0, needs_vision: 0, unjudged: 0, disputed: 0 };
  const tree: TaxNode[] = [], byId = new Map<string, TaxNode>();
  const suggestions = new Set<string>();
  const pending = new Map<FileKind, { count: number; paths: string[] }>();
  const suggestionsByCategory = new Map<string, Set<string>>();
  const directPreviewSets = new Map<string, Set<string>>();
  const directPreviewExtras = new Map<string, CoverPreview[]>();
  for (const data of scope === 'assets' ? mutableAssetNodes : mutableDocNodes) {
    const node: TaxNode = { ...data, count: 0, suggested: 0, oversized: false, children: [], cover: null, previews: [] };
    byId.set(node.id, node);
    const slash = node.id.lastIndexOf('/');
    (slash < 0 ? tree : byId.get(node.id.slice(0, slash))!.children).push(node);
  }
  function increment(id: string | null, pending?: string, cover?: CoverPreview | null) {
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
    const cover = scope === 'assets' ? rasterCover(row.path) : null;
    increment(category, undefined, cover);
    if (cover && category) {
      const target = byId.get(category);
      if (target) {
        const confirmedSet = set?.state === 'confirmed' ? set.id : null;
        const seenSets = directPreviewSets.get(category) ?? new Set<string>();
        if (confirmedSet && seenSets.has(confirmedSet)) {
          const extras = directPreviewExtras.get(category) ?? [];
          if (extras.length < 4) extras.push(cover);
          directPreviewExtras.set(category, extras);
        } else if (target.previews.length < 4) {
          target.previews.push(cover);
          if (confirmedSet) {
            seenSets.add(confirmedSet);
            directPreviewSets.set(category, seenSets);
          }
        }
      }
    }
    if (suggestion) {
      counts.suggested++;
      if (suggestion.needs_vision) counts.needs_vision++;
      if (needsDecision(scope, row.path, category, catalog.get(row.path))) counts.disputed++;
    } else if (!category || !knownCategory(scope, category)) {
      counts.unjudged++;
      const kind = file.kind!;
      const group = pending.get(kind) ?? { count: 0, paths: [] };
      group.count++;
      group.paths.push(row.path);
      group.paths.sort(comparePath);
      if (group.paths.length > 4) group.paths.pop();
      pending.set(kind, group);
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
  for (const [id, extras] of directPreviewExtras) {
    const target = byId.get(id);
    if (!target) continue;
    for (const cover of extras) {
      if (target.previews.length >= 4) break;
      target.previews.push(cover);
    }
  }
  counts.suggested_sets = scope === 'assets' ? suggestions.size : counts.suggested;
  if (settings.max_leaf !== null) {
    for (const node of byId.values()) node.oversized = !node.children.length && node.count > settings.max_leaf;
  }
  const kindCounts = Object.fromEntries(Array.from(pending, ([kind, group]) => [kind, group.count]));
  const unjudged = [...pending.values()].flatMap(group => group.paths).sort(comparePath);
  return { tree, counts, kindCounts, unjudged };
}
