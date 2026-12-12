import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaxNode } from '@contract';
import { api } from '../src/api/mock';
import { comparePath } from '../src/api/mock/order';
import { checkPreview, demoSource } from './demoFixture';

const candidates = <T extends { path: string; category: string | null; suggestion: unknown }>(rows: T[], nodes: TaxNode[]) => {
  const known = new Set<string>(), remaining = [...nodes];
  while (remaining.length) {
    const node = remaining.pop()!;
    known.add(node.id);
    remaining.push(...node.children);
  }
  return rows.filter(row => (!row.category || !known.has(row.category)) && !row.suggestion)
    .sort((a, b) => comparePath(a.path, b.path));
};

async function checkCoverage() {
  const tax = await api.taxonomy();
  const assets = candidates((await api.assets({ include_noise: false, limit: 500 })).items, tax.assets);
  const docs = candidates((await api.docs()).docs, tax.docs);
  assert.equal(tax.counts.assets.unjudged, assets.length);
  assert.equal(tax.counts.docs.unjudged, docs.length);
  const groups = Object.groupBy(assets, asset => asset.kind);
  assert.deepEqual(tax.unjudged_previews, {
    asset_counts: Object.fromEntries(Object.entries(groups).map(([kind, items]) => [kind, items.length])),
    assets: assets.filter(asset => groups[asset.kind]!.indexOf(asset) < 4).map(({ path, kind, mtime }) => ({ path, kind, mtime })),
    docs: docs.slice(0, 4).map(({ path, title, excerpt }) => ({ path, title, excerpt })),
  });
  return { tax, assets, docs };
}

test('demo previews follow unjudged coverage through suggestions, classification and undo', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  t.mock.timers.tick(1100);

  const initial = await checkCoverage();
  const previews = initial.tax.unjudged_previews!;
  assert.ok(previews.assets.length > 4);
  assert.equal(previews.docs.length, 4);
  assert.deepEqual((await api.taxonomy()).unjudged_previews, previews);
  for (const asset of previews.assets) {
    const isImage = asset.kind === 'image';
    const url = isImage ? api.thumbUrl(asset.path, 320, asset.mtime) : api.fileUrl(asset.path);
    checkPreview(url, `file/${asset.path}${isImage ? '.webp' : ''}`, asset.path, asset.kind);
  }
  for (const doc of previews.docs) assert.ok(demoSource(doc.path).length > 0);

  const members = initial.assets.slice(0, 2).map(item => item.path);
  await api.createSet({ title: 'Fixture set', paths: members, category: 'instrument' }, (await api.planned()).revision);
  const inherited = await checkCoverage();
  assert.equal(inherited.tax.counts.assets.unjudged, initial.tax.counts.assets.unjudged - members.length);
  assert.ok(members.every(path => !inherited.assets.some(item => item.path === path)));
  await api.undo();
  assert.deepEqual((await checkCoverage()).tax.unjudged_previews, previews);

  const suggestedUnknown = 'design/portraits/portrait-technician.png';
  const suggestedDoc = 'docs/design/tide-feed.md';
  assert.ok((await api.asset(suggestedUnknown)).suggestion);
  assert.ok((await api.doc(suggestedDoc)).suggestion);
  assert.ok(!initial.assets.some(item => item.path === suggestedUnknown));
  assert.ok(!initial.docs.some(item => item.path === suggestedDoc));
  await api.dismissSuggestions([suggestedUnknown]);
  const afterDismissal = await checkCoverage();
  assert.equal(afterDismissal.tax.counts.assets.unjudged, initial.tax.counts.assets.unjudged + 1);
  assert.ok(afterDismissal.assets.some(item => item.path === suggestedUnknown && item.category_unknown));

  const keptDoc = afterDismissal.docs[0].path;
  let revision = (await api.patchAssets({
    paths: afterDismissal.assets.filter(item => item.path !== suggestedUnknown).map(item => item.path),
    patch: { category: 'instrument' },
  })).revision;
  for (const doc of afterDismissal.docs.filter(item => item.path !== keptDoc)) {
    revision = (await api.patchDoc(doc.path, { category: 'decision' }, revision)).revision;
  }
  const oneEach = await checkCoverage();
  assert.deepEqual(oneEach.tax.unjudged_previews?.assets.map(item => item.path), [suggestedUnknown]);
  assert.deepEqual(oneEach.tax.unjudged_previews?.docs.map(item => item.path), [keptDoc]);

  revision = (await api.patchAsset(suggestedUnknown, { category: 'instrument' }, revision)).revision;
  await api.patchDoc(keptDoc, { category: 'decision' }, revision);
  const completed = await checkCoverage();
  assert.deepEqual(completed.tax.unjudged_previews, { asset_counts: {}, assets: [], docs: [] });
  await api.undo();
  await api.undo();
  const restored = await checkCoverage();
  assert.deepEqual(restored.tax.unjudged_previews, oneEach.tax.unjudged_previews);
});
