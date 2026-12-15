import { t } from '../i18n';
import type { TaxNode } from '@contract';

export const ALL_CATEGORIES = '';
export const UNCATEGORIZED = '_none';
export const CREATE_CATEGORY = '@create';
export interface CategoryCrumb { id: string; label: string }
export type CategoryIndex = ReadonlyMap<string, CategoryCrumb[]>;

export function indexCategories(nodes: readonly TaxNode[]): CategoryIndex {
  const index = new Map<string, CategoryCrumb[]>();
  function visit(branch: readonly TaxNode[], parents: CategoryCrumb[]) {
    for (const { id, label, children } of branch) {
      const crumbs = [...parents, { id, label }];
      index.set(id, crumbs);
      visit(children, crumbs);
    }
  }
  visit(nodes, []);
  return index;
}

export function parentCategory(index: CategoryIndex, id: string | null): CategoryCrumb | null {
  const crumbs = id ? index.get(id) : undefined;
  return crumbs && crumbs.length > 1 ? crumbs[crumbs.length - 2] : null;
}

export function categoryPath(index: CategoryIndex, id: string | null) {
  return id === null || id === UNCATEGORIZED ? t.shared.general.uncategorized : index.get(id)?.map(crumb => crumb.label).join(' › ') ?? id;
}

export function assetFolderParams(category: string | null) {
  return { category, descendants: category && category !== UNCATEGORIZED ? '0' : null };
}

export function categoryMatches(category: string | null, filter: string, descendants = true) {
  return filter === UNCATEGORIZED ? category === null : category === filter || descendants && !!category?.startsWith(`${filter}/`);
}

export function matchingText(text: string, needle: string): [string, string, string] {
  const start = needle ? text.toLocaleLowerCase().indexOf(needle) : -1;
  if (start < 0) return [text, '', ''];
  return [text.slice(0, start), text.slice(start, start + needle.length), text.slice(start + needle.length)];
}

export interface CategoryRow {
  id: string;
  parent: string | null;
  depth: number;
  label: string;
  node?: TaxNode;
  count?: number;
  target?: string;
  expandable?: boolean;
  expanded?: boolean;
}

export function categoryRows(nodes: readonly TaxNode[], needle: string, expanded: ReadonlySet<string>, searchExpansion?: ReadonlyMap<string, boolean>, levelLabel?: (label: string) => string): CategoryRow[] {
  const rows: CategoryRow[] = [];
  const matches = needle ? new Map<string, boolean>() : null;
  if (matches) {
    const matched = matches;
    function matchTree(branch: readonly TaxNode[]) {
      let found = false;
      for (const node of branch) {
        const childMatch = matchTree(node.children);
        const match = node.id.toLocaleLowerCase().includes(needle) || node.label.toLocaleLowerCase().includes(needle);
        if (childMatch || match) {
          matched.set(node.id, match);
          found = true;
        }
      }
      return found;
    }
    matchTree(nodes);
  }
  function visit(branch: readonly TaxNode[], depth: number, parent: string | null, showAll: boolean) {
    for (const node of branch) {
      if (matches && !showAll && !matches.has(node.id)) continue;
      const expandable = node.children.length > 0;
      const open = expandable && (matches ? searchExpansion?.get(node.id) ?? matches.get(node.id) === false : expanded.has(node.id));
      rows.push({ id: node.id, label: node.label, node, depth, parent, expandable, expanded: open });
      if (open) {
        if (levelLabel) rows.push({ id: `@level/${node.id}`, label: levelLabel(node.label), target: node.id, depth: depth + 1, parent: node.id });
        visit(node.children, depth + 1, node.id, showAll || matches?.get(node.id) === true);
      }
    }
  }
  visit(nodes, 0, null, !needle);
  return rows;
}

export function pickerOptions(branch: CategoryRow[], needle: string, all: CategoryRow | null, shortcuts: CategoryRow[], createRow: CategoryRow | null = null) {
  if (needle) {
    const tail = createRow ? [createRow] : [];
    return { head: null, tail, rows: [...branch, ...tail] };
  }
  return { head: all, tail: shortcuts, rows: [...(all ? [all] : []), ...branch, ...shortcuts] };
}

export function pickerChange(row: CategoryRow): string | null { return (row.target ?? row.id) || null; }

export type PickerAction = { kind: 'move' | 'select' | 'expand' | 'collapse'; id: string } | { kind: 'close' };
export function pickerKey(key: string, rows: readonly CategoryRow[], active: string): PickerAction | null {
  const index = Math.max(0, rows.findIndex(row => row.id === active));
  const row = rows[index];
  switch (key) {
    case 'Escape': return { kind: 'close' };
    case 'ArrowDown': return { kind: 'move', id: rows[Math.min(rows.length - 1, index + 1)].id };
    case 'ArrowUp': return { kind: 'move', id: rows[Math.max(0, index - 1)].id };
    case 'Home': return { kind: 'move', id: rows[0].id };
    case 'End': return { kind: 'move', id: rows.at(-1)!.id };
    case 'Enter': case ' ': return { kind: row.expandable ? row.expanded ? 'collapse' : 'expand' : 'select', id: row.id };
    case 'ArrowRight': return row.expandable ? row.expanded ? { kind: 'move', id: rows[index + 1].id } : { kind: 'expand', id: row.id } : null;
    case 'ArrowLeft': return row.expanded ? { kind: 'collapse', id: row.id } : row.parent !== null ? { kind: 'move', id: row.parent } : null;
    default: return null;
  }
}
