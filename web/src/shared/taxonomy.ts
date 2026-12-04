import type { TaxNode } from '@contract';

export const ALL_CATEGORIES = '';
export const UNCATEGORIZED = '_none';
export const SUGGESTED = '@suggested';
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

export function categoryPath(index: CategoryIndex, id: string | null) {
  return id === null || id === UNCATEGORIZED ? '未分類' : index.get(id)?.map(crumb => crumb.label).join(' › ') ?? id;
}

export function categoryMatches(category: string | null, filter: string) {
  return filter === UNCATEGORIZED ? category === null : category === filter || !!category?.startsWith(`${filter}/`);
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
  expandable?: boolean;
  expanded?: boolean;
}

export function categoryRows(nodes: readonly TaxNode[], needle: string, expanded: ReadonlySet<string>, collapsed: ReadonlySet<string> = new Set()): CategoryRow[] {
  const rows: CategoryRow[] = [];
  const matches = new Set<string>();
  if (needle) {
    function matchTree(branch: readonly TaxNode[]) {
      let found = false;
      for (const node of branch) {
        const childMatch = matchTree(node.children);
        if (childMatch || node.id.toLocaleLowerCase().includes(needle) || node.label.toLocaleLowerCase().includes(needle)) {
          matches.add(node.id);
          found = true;
        }
      }
      return found;
    }
    matchTree(nodes);
  }
  function visit(branch: readonly TaxNode[], depth: number, parent: string | null) {
    for (const node of branch) {
      if (needle && !matches.has(node.id)) continue;
      const expandable = needle ? node.children.some(child => matches.has(child.id)) : node.children.length > 0;
      const open = expandable && (needle ? !collapsed.has(node.id) : expanded.has(node.id));
      rows.push({ id: node.id, label: node.label, node, depth, parent, expandable, expanded: open });
      if (open) visit(node.children, depth + 1, node.id);
    }
  }
  visit(nodes, 0, null);
  return rows;
}

export function pickerOptions(branch: CategoryRow[], needle: string, all: CategoryRow | null, shortcuts: CategoryRow[], createRow: CategoryRow | null = null) {
  if (needle) {
    const tail = createRow ? [createRow] : [];
    return { head: null, tail, rows: [...branch, ...tail] };
  }
  return { head: all, tail: shortcuts, rows: [...(all ? [all] : []), ...branch, ...shortcuts] };
}

export function pickerChange(id: string): string | null { return id || null; }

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
    case 'Enter': return { kind: 'select', id: row.id };
    case 'ArrowRight': return row.expandable ? row.expanded ? { kind: 'move', id: rows[index + 1].id } : { kind: 'expand', id: row.id } : null;
    case 'ArrowLeft': return row.expanded ? { kind: 'collapse', id: row.id } : row.parent !== null ? { kind: 'move', id: row.parent } : null;
    default: return null;
  }
}
