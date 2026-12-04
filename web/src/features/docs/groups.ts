import type { DocSummary, TaxNode, UnitType } from '@contract';
import { maturityKeys } from '../../shared/documentMaturity';
import type { MaturityKey } from '../../shared/documentMaturity';
import { categoryPath, indexCategories } from '../../shared/taxonomy';

export const readMaturity = (value: string | null) => maturityKeys.find(key => key === value) ?? null;

export interface DocSection {
  id: string;
  label: string;
  docs: DocSummary[];
  children: DocSection[];
  count: number;
  unit?: { type: string; id?: string };
  /** Pending category id shared by every doc in a review batch of the uncategorized shelf. */
  suggestion?: string;
}

function section(id: string, label: string, docs: DocSummary[], children: DocSection[] = [], unit?: DocSection['unit']): DocSection {
  return { id, label, docs, children, count: docs.length + children.reduce((sum, child) => sum + child.count, 0), unit };
}

function append<K>(buckets: Map<K, DocSummary[]>, key: K, doc: DocSummary) {
  const bucket = buckets.get(key);
  if (bucket) bucket.push(doc);
  else buckets.set(key, [doc]);
}

// Pending suggestions never place a row in a category; they only sort the uncategorized shelf into review batches.
function uncategorized(docs: DocSummary[], roots: TaxNode[]): DocSection {
  const index = indexCategories(roots);
  const loose: DocSummary[] = [];
  const proposed = new Map<string, DocSummary[]>();
  for (const doc of docs) {
    const id = doc.suggestion?.category;
    if (id) append(proposed, id, doc);
    else loose.push(doc);
  }
  const ids = [...index.keys(), ...proposed.keys()].filter((id, i, all) => proposed.has(id) && all.indexOf(id) === i);
  return section('uncategorized', '未分類', loose, ids.map(id =>
    ({ ...section(`suggested:${id}`, `建議歸入 ${categoryPath(index, id)}`, proposed.get(id) ?? []), suggestion: id })));
}

export function groupDocuments(docs: DocSummary[], roots: TaxNode[], types: UnitType[], maturity: MaturityKey | null) {
  const counts: Record<MaturityKey, number> = { discussing: 0, settled: 0, archived: 0, none: 0 };
  const byCategory = new Map<string | null, DocSummary[]>();
  const byUnit = new Map<string, Map<string, DocSummary[]>>();
  for (const doc of docs) {
    const key = doc.maturity ?? 'none';
    counts[key]++;
    if (maturity && key !== maturity) continue;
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
  if (unclassified) sections.push(uncategorized(unclassified, roots));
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
    if (!maturity || groups.length) sections.push(section(`type:${type.id}`, type.label, [], groups, { type: type.id }));
  }
  return { sections, counts, visible: maturity ? counts[maturity] : docs.length };
}
