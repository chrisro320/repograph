import type { TaxNode } from '@contract';
import { categoryPath, UNCATEGORIZED } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';

export interface AssetDragPayload {
  kind: 'assets';
  paths: string[];
  sets: string[];
  count: number;
  singleLabel?: string;
  /** Member count of a single dragged set; lets a card drop say which set absorbs which. */
  setSize?: number;
  sourceCategories: string[];
}

export interface CategoryDragPayload {
  kind: 'category';
  id: string;
  label: string;
}

export type DragPayload = AssetDragPayload | CategoryDragPayload;

export interface MoveTarget {
  paths: string[];
  sets: string[];
  count: number;
  singleLabel?: string;
  sourceCategories: string[];
}

export interface RehomeSourceOption {
  id: string;
  label: string;
  count: number;
  suggested: number;
  hint?: string;
}

/**
 * Compute the new parent when dropping category `dragId` onto `target` (`'root'` = top drop strip,
 * or another category id). Returns `undefined` when the drop is invalid or a no-op.
 */
export function resolveCategoryDropParent(dragId: string, target: string | 'root'): string | null | undefined {
  const currentParent = dragId.includes('/') ? dragId.slice(0, dragId.lastIndexOf('/')) : null;
  if (target === 'root') return currentParent === null ? undefined : null;
  if (target === dragId || target.startsWith(`${dragId}/`)) return undefined;
  if (target === currentParent) return undefined;
  return target;
}

/**
 * Rewrite an active category/suggestion filter after `oldId` is reparented to `newId` or deleted (`mode: 'delete'`).
 */
export function rewriteCategoryPrefix(
  current: string | null | undefined,
  oldId: string,
  newId: string | null,
  mode: 'reparent' | 'delete',
): string | null | undefined {
  if (!current) return current;
  if (current !== oldId && !current.startsWith(`${oldId}/`)) return current;
  if (mode === 'delete') return newId;
  if (newId === null) return null;
  return newId + current.slice(oldId.length);
}

/**
 * Build a deduplicated `POST /api/assets/move` payload from a mix of file paths and set ids.
 * Any file path that belongs to a set already included in `sets` is omitted so the set move
 * does not stamp redundant file-level category overrides.
 */
export function buildMovePayload(input: {
  paths?: Iterable<string>;
  sets?: Iterable<string>;
  setOfPath?: (path: string) => string | null | undefined;
  sourceOfPath?: (path: string) => string | null | undefined;
  sourceOfSet?: (id: string) => string | null | undefined;
  singleLabel?: string;
}): MoveTarget {
  const uniqueSets: string[] = [];
  const setIds = new Set<string>();
  for (const id of input.sets ?? []) {
    if (!id || setIds.has(id)) continue;
    setIds.add(id);
    uniqueSets.push(id);
  }

  const uniquePaths: string[] = [];
  const seenPaths = new Set<string>();
  for (const path of input.paths ?? []) {
    if (!path || seenPaths.has(path)) continue;
    const ownerSet = input.setOfPath?.(path);
    if (ownerSet && setIds.has(ownerSet)) continue;
    seenPaths.add(path);
    uniquePaths.push(path);
  }

  const sources = new Set<string>();
  for (const path of uniquePaths) {
    const src = input.sourceOfPath?.(path);
    if (src !== undefined) sources.add(src ?? UNCATEGORIZED);
  }
  for (const id of uniqueSets) {
    const src = input.sourceOfSet?.(id);
    if (src !== undefined) sources.add(src ?? UNCATEGORIZED);
  }

  const count = uniquePaths.length + uniqueSets.length;
  return {
    paths: uniquePaths,
    sets: uniqueSets,
    count,
    singleLabel: count === 1 ? input.singleLabel : undefined,
    sourceCategories: [...sources],
  };
}

function findNode(nodes: readonly TaxNode[], id: string): TaxNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const child = findNode(node.children, id);
    if (child) return child;
  }
  return null;
}

export function rehomeSourceOptions(
  nodes: readonly TaxNode[],
  categories: CategoryIndex,
  targetId: string,
  uncategorizedCount: number,
): RehomeSourceOption[] {
  const options: RehomeSourceOption[] = [];
  const added = new Set<string>();
  const parentId = targetId.includes('/') ? targetId.slice(0, targetId.lastIndexOf('/')) : null;
  const topAncestor = targetId.split('/')[0];

  if (parentId) {
    const parentNode = findNode(nodes, parentId);
    if (parentNode) {
      // Include parent (covers direct items & subtree) plus siblings if parent is nested deeper than root.
      options.push({
        id: parentNode.id,
        label: categoryPath(categories, parentNode.id),
        count: Math.max(0, parentNode.count - (findNode(nodes, targetId)?.count ?? 0)),
        suggested: parentNode.suggested,
        hint: '上層類別',
      });
      added.add(parentNode.id);
      for (const sibling of parentNode.children) {
        if (sibling.id === targetId || added.has(sibling.id)) continue;
        options.push({
          id: sibling.id,
          label: `${parentNode.label} › ${sibling.label}`,
          count: sibling.count,
          suggested: sibling.suggested,
          hint: '同層類別',
        });
        added.add(sibling.id);
      }
    }
  }

  for (const root of nodes) {
    if (root.id === targetId || added.has(root.id)) continue;
    if (parentId && root.id === topAncestor) continue;
    options.push({ id: root.id, label: root.label, count: root.count, suggested: root.suggested });
    added.add(root.id);
  }

  options.push({ id: UNCATEGORIZED, label: '未分類', count: uncategorizedCount, suggested: 0 });
  return options;
}

export function defaultRehomeSources(
  options: readonly RehomeSourceOption[],
  targetId: string,
  movedFrom: readonly string[] = [],
  uncategorizedCount = 0,
): string[] {
  const optionById = new Map(options.map(option => [option.id, option]));
  const valid = new Set(optionById.keys());
  const picked = new Set<string>();

  for (const raw of movedFrom) {
    if (!raw || raw === targetId || raw.startsWith(`${targetId}/`)) continue;
    const resolved = valid.has(raw) ? raw : valid.has(raw.split('/')[0]) && raw.split('/')[0] !== targetId ? raw.split('/')[0] : null;
    if (!resolved) continue;
    const opt = optionById.get(resolved)!;
    if (opt.count > 0 || opt.suggested > 0) picked.add(resolved);
  }
  if (picked.size > 0) return [...picked];
  const parentId = targetId.includes('/') ? targetId.slice(0, targetId.lastIndexOf('/')) : null;
  if (parentId && valid.has(parentId)) {
    picked.add(parentId);
    return [...picked];
  }

  // No context: misplaced items mostly sit in 未分類; guessing other categories would send hundreds of files to the model.
  if (uncategorizedCount > 0 && valid.has(UNCATEGORIZED)) picked.add(UNCATEGORIZED);
  return [...picked];
}
