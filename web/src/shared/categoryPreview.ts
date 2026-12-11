import { t } from '../i18n';
import type { CoverPreview, TaxNode } from '@contract';

export type PreviewMode = 'auto' | 'direct';

export interface GroupPreviewEntry {
  id: string;
  label: string;
  count: number;
  cover: CoverPreview | null;
  direct: boolean;
  hasChildren: boolean;
}

export type CategoryPreviewPlan =
  | { kind: 'group'; node: TaxNode; entries: GroupPreviewEntry[]; directCount: number }
  | { kind: 'leaf'; node: TaxNode; images: CoverPreview[]; directOnly: boolean; directCount: number };

export function directCategoryCount(node: TaxNode): number {
  const childrenTotal = node.children.reduce((sum, child) => sum + child.count, 0);
  return Math.max(0, node.count - childrenTotal);
}

export function taxonomyHasVisuals(nodes: readonly TaxNode[]): boolean {
  for (const node of nodes) {
    if (node.cover || (node.previews && node.previews.length > 0)) return true;
    if (node.children.length > 0 && taxonomyHasVisuals(node.children)) return true;
  }
  return false;
}

export function findCategoryNode(nodes: readonly TaxNode[], id: string): TaxNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const child = findCategoryNode(node.children, id);
    if (child) return child;
  }
  return null;
}

export function buildCategoryPreview(node: TaxNode, mode: PreviewMode = 'auto'): CategoryPreviewPlan {
  const directCount = directCategoryCount(node);
  const directPreviews = node.previews ?? [];
  if (mode === 'direct' || node.children.length === 0) {
    const images = (mode === 'direct'
      ? directPreviews
      : directPreviews.length > 0 ? directPreviews : node.cover ? [node.cover] : []
    ).slice(0, 4);
    return {
      kind: 'leaf',
      node,
      images,
      directOnly: mode === 'direct',
      directCount,
    };
  }
  const entries: GroupPreviewEntry[] = [];
  if (directCount > 0 || directPreviews.length > 0) {
    entries.push({
      id: node.id,
      label: t.shared.categoryPreview.thisLevel,
      count: directCount,
      cover: directPreviews[0] ?? null,
      direct: true,
      hasChildren: false,
    });
  }
  for (const child of node.children) {
    entries.push({
      id: child.id,
      label: child.label,
      count: child.count,
      cover: child.cover ?? child.previews?.[0] ?? null,
      direct: false,
      hasChildren: child.children.length > 0,
    });
  }
  return { kind: 'group', node, entries, directCount };
}

export function shouldShowCategoryPreview(plan: CategoryPreviewPlan): boolean {
  if (plan.kind === 'group') return plan.entries.length > 0;
  return plan.images.length > 0 || plan.node.note.trim().length > 0;
}

export function previewFilename(path: string): string {
  return path.split('/').at(-1) ?? path;
}
