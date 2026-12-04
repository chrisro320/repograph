import type { DocSummary, TaxNode, UnitType } from '@contract';
import { maturityKeys } from '../../shared/documentMaturity';
import type { MaturityKey } from '../../shared/documentMaturity';

export const readMaturity = (value: string | null) => maturityKeys.find(key => key === value) ?? null;

export interface DocSection {
  id: string;
  label: string;
  docs: DocSummary[];
  children: DocSection[];
  count: number;
  unit?: { type: string; id?: string };
}

// Scope a section to its ancestry: different unit types may reuse group ids, and a taxonomy id can contain '/'.
export function shelfKey(parent: string, id: string) {
  const part = encodeURIComponent(id);
  return parent ? `${parent}/${part}` : part;
}

export function shelfSection(roots: DocSection[], key: string): DocSection | undefined {
  if (!key) return undefined;
  let children = roots;
  let found: DocSection | undefined;
  for (const part of key.split('/')) {
    found = children.find(group => encodeURIComponent(group.id) === part);
    if (!found) return undefined;
    children = found.children;
  }
  return found;
}

function section(id: string, label: string, docs: DocSummary[], children: DocSection[] = [], unit?: DocSection['unit']): DocSection {
  return { id, label, docs, children, count: docs.length + children.reduce((sum, child) => sum + child.count, 0), unit };
}

function append<K>(buckets: Map<K, DocSummary[]>, key: K, doc: DocSummary) {
  const bucket = buckets.get(key);
  if (bucket) bucket.push(doc);
  else buckets.set(key, [doc]);
}


export interface DocIndex {
  sections: DocSection[];
  counts: Record<MaturityKey, number>;
  visible: number;
}

const emptyCounts = (): Record<MaturityKey, number> => ({ discussing: 0, settled: 0, archived: 0, none: 0 });

export function groupDocuments(docs: DocSummary[], roots: TaxNode[], types: UnitType[]): DocIndex {
  const counts = emptyCounts();
  const byCategory = new Map<string | null, DocSummary[]>();
  const byUnit = new Map<string, Map<string, DocSummary[]>>();
  for (const doc of docs) {
    counts[doc.maturity ?? 'none']++;
    if (!doc.unit) append(byCategory, doc.category, doc);
    else {
      let units = byUnit.get(doc.unit.type);
      if (!units) byUnit.set(doc.unit.type, units = new Map());
      append(units, doc.unit.id, doc);
    }
  }

  // The taxonomy's counts also include unit docs. Count only the rows actually on this shelf.
  function category(node: TaxNode): DocSection {
    const own = byCategory.get(node.id) ?? [];
    byCategory.delete(node.id);
    return section(`category:${node.id}`, node.label, own, node.children.map(category).filter(child => child.count));
  }
  const sections = roots.map(category).filter(child => child.count);
  const unclassified = byCategory.get(null);
  if (unclassified) sections.push(section('uncategorized', '未分類', unclassified));
  byCategory.delete(null);
  if (byCategory.size) {
    const removed: DocSection[] = [];
    for (const [id, items] of byCategory) if (id !== null) removed.push(section(id, id, items));
    sections.push(section('removed', '已移除的類別', [], removed));
  }

  for (const type of types) {
    const members = byUnit.get(type.id);
    const groups: DocSection[] = [];
    for (const group of type.groups) {
      const units: DocSection[] = [];
      for (const unit of group.units) {
        const items = members?.get(unit.id);
        if (items) units.push(section(unit.id, unit.title, items, [], { type: type.id, id: unit.id }));
      }
      if (units.length) groups.push(section(group.id, group.label, [], units));
    }
    sections.push(section(`type:${type.id}`, type.label, [], groups, { type: type.id }));
  }
  return { sections, counts, visible: docs.length };
}

export function scopeDocuments(index: DocIndex, shelf: string) {
  if (!shelf) return { ...index, selected: undefined };
  const selected = shelfSection(index.sections, shelf);
  const counts = emptyCounts();
  function tally(group: DocSection) {
    for (const doc of group.docs) counts[doc.maturity ?? 'none']++;
    group.children.forEach(tally);
  }
  if (selected) tally(selected);
  return { sections: selected ? [selected] : [], visible: selected?.count ?? 0, counts, selected };
}

export function matchingShelves(sections: DocSection[], maturity: MaturityKey | null): DocSection[] {
  if (!maturity) return sections;
  const visible: DocSection[] = [];
  for (const group of sections) {
    const docs = group.docs.filter(doc => (doc.maturity ?? 'none') === maturity);
    const children = matchingShelves(group.children, maturity);
    const count = children.reduce((n, child) => n + child.count, docs.length);
    if (count) visible.push(count === group.count ? group : { ...group, docs, children, count });
  }
  return visible;
}

export function shelfDocuments(sections: DocSection[]): DocSummary[] {
  const docs: DocSummary[] = [];
  function visit(group: DocSection) {
    for (const doc of group.docs) docs.push(doc);
    group.children.forEach(visit);
  }
  sections.forEach(visit);
  return docs.sort((a, b) => b.mtime.localeCompare(a.mtime) || a.path.localeCompare(b.path));
}
