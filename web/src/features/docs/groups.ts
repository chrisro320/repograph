import { useLayoutEffect, useMemo } from 'react';
import type { DocContentMatch, DocMaturityCounts, DocPageQuery, DocScope, DocShelves, DocSummary, UnitType } from '@contract';
import { useHeld, useRead } from '../../api/hooks';
import { maturityKeys } from '../../shared/documentMaturity';
import type { MaturityKey } from '../../shared/documentMaturity';

export const readMaturity = (value: string | null) => maturityKeys.find(key => key === value) ?? null;

export type DocLocation = { shelf: string; maturity: MaturityKey | null; view: string | null; all?: number; page?: number; q?: string };

export function readDocLocation(params: URLSearchParams): DocLocation {
  const page = Number(params.get('page'));
  return { shelf: params.get('shelf') ?? '', maturity: readMaturity(params.get('maturity')), view: params.get('view'), q: params.get('q')?.trim() || undefined,
    all: params.get('all') === '1' ? 1 : undefined, page: Number.isSafeInteger(page) && page > 1 ? page : undefined };
}

export function isDocHome({ shelf, maturity, all, view, q }: DocLocation) {
  return !shelf && (!maturity || !!q) && !all && !view;
}

export function findShelfDocs(docs: DocSummary[], term: string, settledOnly = false) {
  const words = term.toLocaleLowerCase().split(/\s+/);
  return docs.filter(doc => {
    if (settledOnly && doc.maturity !== 'settled') return false;
    const searchable = `${doc.title} ${doc.path} ${doc.excerpt}`.toLocaleLowerCase();
    return words.every(word => searchable.includes(word));
  }).sort((a, b) => Number(b.maturity === 'settled') - Number(a.maturity === 'settled') || Number(!!a.replaced_by) - Number(!!b.replaced_by));
}

export type FoundDoc = DocSummary & { snippet?: string };
const noMatches: DocContentMatch[] = [];

export const searchesContent = (term: string) => Array.from(term.trim()).length >= 2;

export function withContentMatches(found: DocSummary[], docs: DocSummary[], matches: readonly DocContentMatch[], settledOnly: boolean): FoundDoc[] {
  const seen = new Set(found.map(doc => doc.path));
  const byPath = new Map(docs.map(doc => [doc.path, doc]));
  return [...found, ...matches.flatMap(match => {
    const doc = byPath.get(match.path);
    return doc && !seen.has(doc.path) && (!settledOnly || doc.maturity === 'settled') ? [{ ...doc, snippet: match.snippet }] : [];
  })];
}

export function useDocSearch(load: boolean, term: string, settledOnly: boolean) {
  const wanted = searchesContent(term);
  const index = useRead('docs', load ? [] : null);
  const content = useRead('docContent', load && wanted ? [term] : null);
  const docs = index.resource.state === 'ready' ? index.resource.data.docs : null;
  const matches = !wanted ? noMatches : content.resource.state === 'ready' ? content.resource.data.matches : null;
  const results = useMemo(() => term && docs && matches ? withContentMatches(findShelfDocs(docs, term, settledOnly), docs, matches, settledOnly) : null,
    [term, docs, matches, settledOnly]);
  const error = index.resource.state === 'error' ? index.resource.error : wanted && content.resource.state === 'error' ? content.resource.error : undefined;
  const held = useHeld<FoundDoc[]>(results ? { state: 'ready', data: results } : { state: 'loading' });
  return {
    results: term && error === undefined && held.state === 'ready' ? held.data : null,
    error,
    retry: () => { index.retry(); content.retry(); },
  };
}

export const docPageSize = 50;

export function docPageQuery(scope: DocScope, { maturity, page }: DocLocation): DocPageQuery {
  return { ...scope, maturity: maturity ?? undefined, page: page ?? 1 };
}

export function adjacentDocPages(count: number, total: number, position: number, page = 1) {
  return {
    earlier: position === 0 && page > 1 ? page - 1 : null,
    later: count > 0 && position === count - 1 && page * docPageSize < total ? page + 1 : null,
  };
}

const listPositions = new Map<string, number>();
const readingFrom = new Map<string, { list: string; path: string }>();

function listKey(url: string) {
  const [view, query = ''] = url.split('?');
  const params = new URLSearchParams(query);
  params.sort();
  return `${view}?${params}`;
}

export function rememberReading(repo: string, list: string, path: string) {
  readingFrom.set(repo, { list: listKey(list), path });
}

export function useListPosition(repo: string, url: string, ready: boolean) {
  useLayoutEffect(() => {
    if (!ready) return;
    const key = `${repo}\n${url}`;
    window.scrollTo(0, listPositions.get(key) ?? 0);
    const reading = readingFrom.get(repo);
    readingFrom.delete(repo);
    const row = reading?.list === listKey(url) ? document.querySelector<HTMLElement>(`.docs-page a[data-doc-path="${CSS.escape(reading.path)}"]`) : null;
    if (row) {
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'nearest' });
    }
    const hash = window.location.hash;
    const remember = () => {
      if (window.location.hash === hash) listPositions.set(key, window.scrollY);
    };
    window.addEventListener('scroll', remember, { passive: true });
    window.addEventListener('click', remember, true);
    return () => {
      window.removeEventListener('scroll', remember);
      window.removeEventListener('click', remember, true);
    };
  }, [repo, url, ready]);
}

export interface DocSection {
  id: string;
  label: string;
  counts: DocMaturityCounts;
  children: DocSection[];
  scope?: DocScope;
  latest?: string;
  unit?: { type: string; id?: string };
}

export function shelfKey(parent: string, id: string) {
  const part = encodeURIComponent(id);
  return parent ? `${parent}/${part}` : part;
}

function findCategory(sections: DocSection[], id: string): DocSection | undefined {
  for (const node of sections) {
    if (node.scope?.scope !== 'category') continue;
    if (node.scope.id === id) return node;
    if (id.startsWith(`${node.scope.id}/`)) return findCategory(node.children, id);
  }
}

export function shelfSection(roots: DocSection[], key: string): DocSection | undefined {
  if (!key) return undefined;
  let children = roots;
  let found: DocSection | undefined;
  const parts = key.split('/');
  for (const [i, part] of parts.entries()) {
    let id: string;
    try { id = decodeURIComponent(part); } catch { return undefined; }
    const parent = found;
    found = children.find(group => group.id === id);
    if (!found && parent?.id === 'uncategorized' && i === parts.length - 1 && id.startsWith('suggested:')) {
      const categoryId = id.slice('suggested:'.length);
      const category = findCategory(roots, categoryId);
      if (category) return section(id, `建議歸入 ${category.label}`, undefined, { scope: 'suggested', id: categoryId });
    }
    if (!found) return undefined;
    children = found.children;
  }
  return found;
}

export function shelfCount(counts: DocMaturityCounts, maturity: MaturityKey | null = null) {
  return maturity ? counts[maturity] : counts.discussing + counts.settled + counts.archived + counts.none;
}

function section(id: string, label: string, counts?: DocMaturityCounts, scope?: DocScope): DocSection {
  return { id, label, counts: counts ? { ...counts } : { discussing: 0, settled: 0, archived: 0, none: 0 }, scope, children: [] };
}

function append(parent: DocSection, child: DocSection) {
  parent.children.push(child);
  for (const key of maturityKeys) parent.counts[key] += child.counts[key];
}

export function directorySections(summary: DocShelves, types: readonly UnitType[]): DocSection[] {
  const categories = new Map<string, DocSection>();
  const roots: DocSection[] = [];
  for (const { id, label, direct, latest } of summary.categories) {
    const node = section(`category:${id}`, label, direct, { scope: 'category', id });
    node.latest = latest;
    categories.set(id, node);
    const slash = id.lastIndexOf('/');
    (slash < 0 ? roots : categories.get(id.slice(0, slash))!.children).push(node);
  }
  for (let i = summary.categories.length - 1; i >= 0; i--) {
    const { id } = summary.categories[i];
    const slash = id.lastIndexOf('/');
    if (slash < 0) continue;
    const parent = categories.get(id.slice(0, slash))!, child = categories.get(id)!;
    for (const key of maturityKeys) parent.counts[key] += child.counts[key];
  }
  const unclassified = section('uncategorized', '未分類', summary.uncategorized, { scope: 'uncategorized' });
  for (const [id, counts] of Object.entries(summary.suggestions)) {
    unclassified.children.push(section(`suggested:${id}`, `建議歸入 ${categories.get(id)?.label ?? id}`, counts, { scope: 'suggested', id }));
  }
  roots.push(unclassified);
  const removed = section('removed', '已移除的類別');
  for (const [id, counts] of Object.entries(summary.removed)) append(removed, section(id, id, counts, { scope: 'removed', id }));
  if (removed.children.length) roots.push(removed);
  for (const type of types) {
    const typeNode = section(`type:${type.id}`, type.label);
    typeNode.unit = { type: type.id };
    for (const group of type.groups) {
      const groupNode = section(group.id, group.label);
      for (const unit of group.units) {
        if (!Object.hasOwn(summary.units, unit.id)) continue;
        const leaf = section(unit.id, unit.title, summary.units[unit.id], { scope: 'unit', id: unit.id });
        leaf.unit = { type: type.id, id: unit.id };
        append(groupNode, leaf);
      }
      if (groupNode.children.length) append(typeNode, groupNode);
    }
    roots.push(typeNode);
  }
  return roots;
}
