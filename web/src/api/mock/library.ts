import type { DocMaturityCounts, DocPageQuery, DocShelfCategory, DocShelves, DocSummary, UnitDetail, UnitSummary } from '@contract';
import { docs, headings } from '../../../mock/snapshot/documents';
import { settings } from '../../../mock/snapshot/taxonomy';
import { unitSeeds, unitTypes } from '../../../mock/snapshot/units';
import type { Client } from '../client';
import { RequestError } from '../client';
import { assetItem } from './assetFacts';
import { authorize, docEntries, entries, revision } from './catalog';
import { assets, missing, nodes, pathRefs, sourceOf, textFile } from './files';
import { hygieneState, waitForScan } from './jobs';
import { assetRuleCategory, classified, coverage, currentDocNodes } from './taxonomy';
import { acceptsMockUnitMoves, mockUnitStatus, moveMockUnit } from './unitMoves';
import { search } from './search';

const docIndex = new Map(docs.map(doc => [doc.path, doc]));
function docLink(path: string) {
  const doc = docIndex.get(path);
  return doc && nodes.has(path) ? { path, title: doc.title } : undefined;
}
function docFields(doc: DocSummary) {
  const entry = docEntries.get(doc.path);
  const link = entry?.replaced_by ? docLink(entry.replaced_by) : undefined;
  return { ...classified('docs', doc.path, doc.category, entry), unit: doc.unit, maturity: entry?.maturity ?? null,
    maturity_source: entry?.maturity_source ?? null, replaced_by: link, pending_replaced_by: link ? undefined : entry?.replaced_by };
}
const docSummary = (doc: DocSummary): DocSummary => ({ ...doc, ...docFields(doc) });
const recentDocs = [...docs].sort((a, b) => b.mtime.localeCompare(a.mtime) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
const liveDocs = () => recentDocs.filter(doc => nodes.has(doc.path)).map(docSummary);
const emptyCounts = (): DocMaturityCounts => ({ discussing: 0, settled: 0, archived: 0, none: 0 });

function docShelves(): DocShelves {
  const documents = liveDocs();
  const categories: DocShelfCategory[] = currentDocNodes().map(({ id, label }) => ({ id, label, direct: emptyCounts() }));
  const byId = new Map(categories.map(node => [node.id, node]));
  const summary: DocShelves = { counts: emptyCounts(), categories, recent: documents.slice(0, 5).map(({ title, path, mtime }) => ({ title, path, mtime })),
    current: [],
    units: Object.create(null), uncategorized: emptyCounts(), suggestions: Object.create(null), removed: Object.create(null) };
  for (const doc of documents) {
    const key = doc.maturity ?? 'none';
    summary.counts[key]++;
    if (key === 'settled' && !doc.replaced_by && !doc.pending_replaced_by && summary.current.length < 3) summary.current.push({ path: doc.path, title: doc.title });
    if (doc.unit) (summary.units[doc.unit.id] ??= emptyCounts())[key]++;
    else if (doc.category === null) {
      summary.uncategorized[key]++;
      if (doc.suggestion?.category) (summary.suggestions[doc.suggestion.category] ??= emptyCounts())[key]++;
    } else if (byId.has(doc.category)) {
      byId.get(doc.category)!.direct[key]++;
      let category = byId.get(doc.category);
      while (category && category.latest === undefined) {
        category.latest = doc.title;
        const slash = category.id.lastIndexOf('/');
        category = slash < 0 ? undefined : byId.get(category.id.slice(0, slash));
      }
    } else (summary.removed[doc.category] ??= emptyCounts())[key]++;
  }
  return summary;
}

function matchingDocs(q: DocPageQuery) {
  return liveDocs().filter(doc => {
    if (q.maturity && q.maturity !== (doc.maturity ?? 'none')) return false;
    switch (q.scope) {
      case 'all': return true;
      case 'unit': return doc.unit?.id === q.id;
      case 'category': return !doc.unit && !doc.category_unknown && doc.category === q.id;
      case 'removed': return !doc.unit && doc.category_unknown && doc.category === q.id;
      case 'uncategorized': return !doc.unit && doc.category === null;
      case 'suggested': return !doc.unit && doc.category === null && doc.suggestion?.category === q.id;
    }
  });
}

type Seed = (typeof unitSeeds)[number];
function summarize({ members, manifest: _manifest, ...identity }: Seed): UnitSummary {
  let docs = 0, media = 0, files = 0, bytes = 0, mtime = '';
  for (const member of members) {
    const node = nodes.get(member.path);
    if (!node) continue;
    files++;
    bytes += node.size;
    const asset = assets.get(sourceOf(member.path)!);
    if (asset) media++;
    else if (node.kind === 'doc') docs++;
    const modified = asset?.mtime ?? member.mtime;
    if (modified > mtime) mtime = modified;
  }
  return { ...identity, docs, media, files, bytes, mtime };
}

export const libraryMethods: Pick<Client, 'taxonomy' | 'docs' | 'docShelves' | 'docPage' | 'docContent' | 'search' | 'rerankSearch' | 'searchExcerpt' | 'docSuggestionPaths' | 'doc' | 'units' | 'unit' | 'moveUnit'> = {
  search,
  rerankSearch: async (_input, signal) => {
    signal?.throwIfAborted();
    throw new RequestError(501, 'bad_request', '請先啟用能依問題排序的判讀外掛。');
  },
  searchExcerpt: async (path, _plugin, signal) => { await waitForScan(signal); return missing(path); },
  taxonomy: async signal => {
    await waitForScan(signal);
    const media = coverage('assets', Array.from(assets.values(), a => ({ path: a.path, category: assetRuleCategory(a.path, a.category) })), entries);
    const documents = coverage('docs', docs, docEntries);
    const tagCounts = new Map<string, number>();
    for (const [path, entry] of entries) {
      if (nodes.get(path)?.noise !== false) continue;
      for (const id of new Set(entry.tags)) tagCounts.set(id, (tagCounts.get(id) ?? 0) + 1);
    }
    return { ...settings, tags: settings.tags.map(tag => ({ ...tag, count: tagCounts.get(tag.id) ?? 0 })),
      assets: media.tree, docs: documents.tree, counts: { assets: media.counts, docs: documents.counts },
      unjudged_previews: {
        asset_counts: media.kindCounts,
        assets: media.unjudged.map(path => {
          const asset = assets.get(path)!;
          return { path, kind: asset.kind, mtime: assets.get(sourceOf(path) ?? path)?.mtime ?? asset.mtime };
        }),
        docs: documents.unjudged.map(path => {
          const { title, excerpt } = docIndex.get(path)!;
          return { path, title, excerpt };
        }),
      } };
  },
  docs: async signal => { await waitForScan(signal); return { docs: docs.filter(doc => nodes.has(doc.path)).map(docSummary) }; },
  docShelves: async signal => { await waitForScan(signal); return docShelves(); },
  docPage: async (query, signal) => {
    await waitForScan(signal);
    const matches = matchingDocs(query), offset = ((query.page ?? 1) - 1) * 50;
    matches.sort((a, b) => Number(b.maturity === 'settled') - Number(a.maturity === 'settled')
      || (a.maturity === 'settled' ? Number(!!(a.replaced_by ?? a.pending_replaced_by)) - Number(!!(b.replaced_by ?? b.pending_replaced_by)) : 0));
    return { total: matches.length, docs: matches.slice(offset, offset + 50), revision: revision() };
  },
  docContent: async (q, signal) => {
    await waitForScan(signal);
    const terms = q.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return { matches: [] };
    const matches = [...docs].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0).filter(doc => nodes.has(doc.path)).flatMap(doc => {
      const text = textFile(doc.path).content;
      const fields = [doc.title, doc.path, text].map(field => field.toLocaleLowerCase());
      if (!terms.every(term => fields.some(field => field.includes(term)))) return [];
      const at = Math.max(0, fields[2].indexOf(terms[0]));
      const start = Math.max(0, at - 40), end = Math.min(text.length, at + 80);
      const snippet = `${start ? '…' : ''}${text.slice(start, end).split(/\s+/).filter(Boolean).join(' ')}${end < text.length ? '…' : ''}`;
      return [{ path: doc.path, title: doc.title, snippet, source: null }];
    });
    return { matches: matches.slice(0, 20) };
  },
  docSuggestionPaths: async (id, maturity) => {
    await waitForScan();
    return { paths: matchingDocs({ scope: 'suggested', id, maturity }).map(d => d.path), revision: revision() };
  },
  doc: async (path, signal) => {
    await waitForScan(signal);
    const doc = docIndex.get(path) ?? missing(path);
    const { inbound, outbound: links } = pathRefs(path);
    const replaces = Array.from(docEntries).flatMap(([old, meta]) => meta.replaced_by === path ? docLink(old) ?? [] : []);
    return { path, title: doc.title, revision: revision(), ...docFields(doc), replaces, markdown: textFile(path).content, headings: headings[path], links, inbound };
  },
  units: async signal => {
    await waitForScan(signal);
    const summaries = unitSeeds.filter(seed => nodes.has(seed.manifest)).map(seed => mockUnitStatus(summarize(seed)));
    return { types: unitTypes.map(type => ({ ...type, groups: type.groups.map(group => ({ ...group,
      ...(acceptsMockUnitMoves(type.id, group.id) ? { accepts_moves: true as const } : {}),
      units: summaries.filter(unit => unit.type === type.id && unit.group === group.id) })) })) };
  },
  moveUnit: async ({ type, id, group }, match) => {
    await waitForScan();
    const failure = authorize(match);
    if (failure) return failure;
    const seed = unitSeeds.find(unit => unit.type === type && unit.id === id && nodes.has(unit.manifest)) ?? missing(id);
    return moveMockUnit(seed, group);
  },
  unit: async (type, id, signal) => {
    await waitForScan(signal);
    const seed = unitSeeds.find(unit => unit.type === type && unit.id === id && nodes.has(unit.manifest)) ?? missing(id);
    const linked = new Set(pathRefs(seed.manifest).outbound.map(ref => ref.target));
    const linked_docs = docs.filter(doc => linked.has(doc.path) && nodes.has(doc.path) && doc.unit?.id !== id).map(docSummary);
    const detail: UnitDetail = { ...mockUnitStatus(summarize(seed)), manifest: seed.manifest, docs: [], linked_docs, media: [], other: [] };
    const ready = hygieneState() === 'ready';
    for (const { path } of seed.members) {
      const node = nodes.get(path);
      if (!node) continue;
      const doc = docIndex.get(path), asset = assets.get(path);
      if (doc) detail.docs.push(docSummary(doc));
      else if (asset) detail.media.push(assetItem(asset, entries.get(path), ready));
      else detail.other.push({ path, size: node.size });
    }
    return detail;
  },
};
