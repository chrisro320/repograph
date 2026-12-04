import type { DocSummary, UnitDetail, UnitSummary } from '@contract';
import { docs, headings } from '../../../mock/snapshot/documents';
import { settings } from '../../../mock/snapshot/taxonomy';
import { unitSeeds, unitTypes } from '../../../mock/snapshot/units';
import type { Client } from '../client';
import { assetItem } from './assetFacts';
import { docEntries, entries, revision } from './catalog';
import { assets, missing, nodes, pathRefs, sourceOf, textFile } from './files';
import { hygieneState, waitForScan } from './jobs';
import { assetRuleCategory, classified, coverage } from './taxonomy';

const docIndex = new Map(docs.map(doc => [doc.path, doc]));
function docFields(doc: DocSummary) {
  const entry = docEntries.get(doc.path);
  return { ...classified('docs', doc.path, doc.category, entry), unit: doc.unit, maturity: entry?.maturity ?? null, maturity_source: entry?.maturity_source ?? null };
}
const docSummary = (doc: DocSummary): DocSummary => ({ ...doc, ...docFields(doc) });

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

export const libraryMethods: Pick<Client, 'taxonomy' | 'docs' | 'doc' | 'units' | 'unit'> = {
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
      assets: media.tree, docs: documents.tree, counts: { assets: media.counts, docs: documents.counts } };
  },
  docs: async signal => { await waitForScan(signal); return { docs: docs.filter(doc => nodes.has(doc.path)).map(docSummary) }; },
  doc: async (path, signal) => {
    await waitForScan(signal);
    const doc = docIndex.get(path) ?? missing(path);
    const { inbound, outbound: links } = pathRefs(path);
    return { path, title: doc.title, revision: revision(), ...docFields(doc), markdown: textFile(path).content, headings: headings[path], links, inbound };
  },
  units: async signal => {
    await waitForScan(signal);
    const summaries = unitSeeds.filter(seed => nodes.has(seed.manifest)).map(summarize);
    return { types: unitTypes.map(type => ({ ...type, groups: type.groups.map(group => ({ ...group,
      units: summaries.filter(unit => unit.type === type.id && unit.group === group.id) })) })) };
  },
  unit: async (type, id, signal) => {
    await waitForScan(signal);
    const seed = unitSeeds.find(unit => unit.type === type && unit.id === id && nodes.has(unit.manifest)) ?? missing(id);
    const detail: UnitDetail = { ...summarize(seed), manifest: seed.manifest, docs: [], media: [], other: [] };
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
