import assert from 'node:assert/strict';
import test from 'node:test';
import type { AssetItem, DocSummary, TaxNode, Taxonomy } from '@contract';
import { createApiState } from '../src/api/cache';
import { api } from '../src/api/mock';
import { applySuggestionBatch, splitSuggestionBatch } from '../src/features/assets/suggestionBatch';

const unitId = '.tasks/11-26-ch1-map-feedback-r2';
const portraits = 'docs/art/review-batch/portraits/';
const barracks = 'art-lab/buildings-v1/previews/barracks-d1.jpg';
const keyArt = 'docs/art/review-batch/key-art/candidate-B-lone-fire.jpg';
const stale = '.oil-diff/assets/check-1440-overview.png';
const notes = 'docs/briefs/dialogue-ui-spec.md';
const invalid = { status: 400, code: 'bad_request' }, conflict = { status: 409, code: 'conflict' };
const notFound = { status: 404, code: 'not_found' };
const flatten = (nodes: TaxNode[]): TaxNode[] => nodes.flatMap(node => [node, ...flatten(node.children)]);
const below = (category: string | null, id: string) => category === id || category?.startsWith(`${id}/`);
function checkCoverage(tax: Taxonomy, scope: 'assets' | 'docs', items: (AssetItem | DocSummary)[]) {
  const counts = tax.counts[scope];
  assert.equal(counts.total, items.length);
  for (const source of ['human', 'agent', 'rule', null] as const) assert.equal(counts[source ?? 'none'], items.filter(i => i.category_source === source).length);
  assert.equal(counts.suggested, items.filter(i => i.suggestion).length);
  assert.equal(counts.needs_vision, items.filter(i => i.suggestion?.needs_vision).length);
  for (const node of flatten(tax[scope])) {
    assert.equal(node.count, items.filter(i => below(i.category, node.id)).length, node.id);
    assert.equal(node.suggested, items.filter(i => i.suggestion && below(i.suggestion.category, node.id)).length, node.id);
    assert.equal(node.oversized, !node.children.length && tax.max_leaf !== null && node.count > tax.max_leaf);
  }
}

test('v2 catalog workbench', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3000);

  await t.test('trees, tags and coverage agree with the default gallery, including unknown and suggested categories', async () => {
    const tax = await api.taxonomy(), { items } = await api.assets({ include_noise: false }), { docs } = await api.docs();
    checkCoverage(tax, 'assets', items);
    checkCoverage(tax, 'docs', docs);
    assert.ok(tax.guide && tax.counts.assets.needs_vision && flatten(tax.assets).some(n => n.oversized));
    for (const tag of tax.tags) assert.equal(tag.count, items.filter(i => i.tags.includes(tag.id)).length, tag.label);
    const towers = await api.assets({ category: ['building/tower'], include_noise: false });
    assert.ok(towers.total && towers.items.every(i => i.category === 'building/tower/projectile' && i.category_source === 'rule'));
    const gear = await api.assets({ tag: ['equipment', 'pickable'], include_noise: false });
    assert.ok(gear.total && gear.items.every(i => i.tags.includes('equipment') && i.tags.includes('pickable')));
    assert.equal((await api.assets({ tag: ['equipment', 'portrait'] })).total, 0);
    assert.equal((await api.assets({ tag: ['pick'] })).total, 0);
    assert.ok((await api.assets({ category: ['character/hero'], tag: ['portrait'] })).total);
    assert.equal((await api.assets({ category: ['character/h'] })).total, 0);
    const unassigned = await api.assets({ category: ['_none'], suggested: true });
    assert.ok(unassigned.total && unassigned.items.every(i => i.category === null && i.suggestion !== null));
    assert.ok(unassigned.items.some(i => i.path === barracks));
    const old = await api.asset(portraits + 'portrait-blacksmith.png');
    assert.equal(old.category_unknown, true);
    assert.ok(old.category && old.suggestion && !(await api.assets({ category: ['_none'] })).items.some(i => i.path === old.path));
    assert.deepEqual((await api.assets({ category: [old.category], suggested: true })).items.map(i => i.path), [old.path]);
    for (const node of flatten(tax.assets)) {
      const proposed = await api.assets({ suggestion: node.id, include_noise: false });
      assert.equal(proposed.total, node.suggested, node.id);
      assert.ok(proposed.items.every(i => i.suggestion && below(i.suggestion.category, node.id)));
    }
    const noProposal = await api.assets({ suggestion: '_none', include_noise: false });
    assert.deepEqual(noProposal.items.map(i => i.name), ['candidate-C-standoff.jpg']);
    assert.equal((await api.assets({ suggestion: 'building/fun' })).total, 0, 'paths only match on segment boundaries');
    assert.equal((await api.assets({ suggestion: 'building/functional', category: ['_none'], tag: ['portrait'] })).total, 0, 'filters intersect');
    assert.ok(docs.some(doc => below(doc.category, 'design') && doc.maturity === 'discussing' && !doc.unit));
    const { review_fields, reference_patterns, packs, config_path } = await api.meta();
    assert.ok(config_path?.endsWith('/presets/rogue-rpg/repograph.toml'));
    assert.ok(packs.length && review_fields.some(f => f.id === 'steam_ai_disclose' && f.protects));
    assert.ok(reference_patterns.some(p => p.id === 'res'));
  });

  await t.test('unit summaries cover just their own indexed members, with readable manifest, media and other files', async () => {
    const { types } = await api.units();
    const type = types.find(t => t.id === 'task')!;
    assert.equal(type.groups[0].id, 'active');
    const unit = type.groups.flatMap(g => g.units).find(u => u.id === unitId)!;
    assert.ok(unit.title !== unitId && unit.status_label === '進行中');
    const detail = await api.unit(type.id, unit.id);
    assert.equal(detail.docs.length, unit.docs);
    assert.equal(detail.media.length, unit.media);
    assert.ok(detail.docs.length && detail.media.length && detail.other.length);
    const members = [...detail.docs, ...detail.media, ...detail.other];
    assert.equal(members.length, unit.files);
    assert.equal(members.reduce((sum, f) => sum + f.size, 0), unit.bytes);
    assert.ok(detail.mtime === unit.mtime && Number.isFinite(Date.parse(unit.mtime)));
    assert.ok(members.every(f => f.path.startsWith(unitId + '/')));
    assert.ok(detail.docs.some(d => d.path === detail.manifest));
    const manifest = await api.doc(detail.manifest);
    assert.equal(manifest.unit?.title, unit.title);
    assert.ok(manifest.markdown.includes(unit.title));
    assert.deepEqual((await api.asset(detail.media[0].path)).unit, manifest.unit);
    assert.equal((await api.text(detail.other[0].path)).path, detail.other[0].path);
    await assert.rejects(api.unit('other-type', unit.id), notFound);
    await assert.rejects(api.unit(type.id, unit.id + '/no-manifest'), notFound);
  });

  await t.test('accepting a category in bulk leaves disagreements and child-category suggestions waiting', async () => {
    const crop = 'docs/art/review-batch/key-art/candidates-safe-crop-check.jpg';
    const story = 'docs/art/review-batch/prologue/prologue-01-blight-seep.jpg';
    const { api: client } = createApiState(api);
    const all = await client.collectAssetSuggestions({ suggestion: 'illustration', sets: 'collapse' }, new AbortController().signal);
    const targets = splitSuggestionBatch(all.items, true, 'illustration/key-art');
    const result = await applySuggestionBatch(client, targets, 'accept', all.revision);
    assert.equal(result.error, undefined);
    assert.equal((await api.asset(crop)).suggestion, null);
    assert.equal((await api.asset(crop)).category, 'illustration/key-art');
    assert.equal((await api.asset(keyArt)).disagreement, true);
    assert.equal((await api.asset(story)).suggestion?.category, 'illustration/story');
    await api.undo();
    assert.equal((await api.asset(crop)).suggestion?.category, 'illustration/key-art');
  });

  await t.test('human patches retain differing proposals, clear matching ones and fall back to rules without editing source', async () => {
    const before = await api.doc(notes), revision = before.revision;
    assert.equal(revision, (await api.planned()).revision);
    assert.equal(before.suggestion?.maturity, 'settled');
    assert.equal(before.maturity, null);
    await assert.rejects(api.patchDoc(notes, { category: 'character/hero' }, revision), invalid);
    await assert.rejects(api.patchAsset(keyArt, { category: 'design/overview' }, revision), invalid);
    await assert.rejects(api.addPlan({ title: '需求', category: 'gone', target_path: 'a.png' }, revision), invalid);
    const patched = await api.patchDoc(notes, { note: '已讀交付說明', maturity: 'discussing' }, revision);
    assert.equal(patched.item.maturity_source, 'human');
    assert.equal((await api.doc(notes)).revision, patched.revision);
    assert.deepEqual(patched.item.suggestion, before.suggestion);
    assert.deepEqual(await api.patchDoc(notes, { maturity: 'discussing' }, patched.revision), patched);
    await assert.rejects(api.patchDoc(notes, { maturity: 'settled' }, revision), conflict);
    const done = await api.patchDoc(notes, { maturity: 'settled' }, patched.revision);
    assert.equal(done.item.suggestion, null);
    assert.equal(done.item.note, '已讀交付說明');
    assert.equal((await api.doc(notes)).markdown, before.markdown);
    const cleared = await api.patchDoc(notes, { maturity: null }, done.revision);
    assert.equal(cleared.item.maturity_source, null);
    const accepted = await api.patchAsset(keyArt, { category: 'illustration/key-art' }, cleared.revision);
    assert.equal(accepted.item.category_source, 'human');
    assert.equal(accepted.item.suggestion, null);
    const released = await api.patchAsset(keyArt, { category: null }, accepted.revision);
    assert.equal((await api.asset(keyArt)).category_source, 'rule');
    const rule = 'docs/levels/level-format.md';
    const inferred = await api.doc(rule);
    assert.equal(inferred.category_source, 'rule');
    assert.equal(inferred.revision, released.revision);
    const override = await api.patchDoc(rule, { category: 'story' }, inferred.revision);
    await api.patchDoc(rule, { category: null }, override.revision);
    assert.equal((await api.doc(rule)).category, 'level');
  });

  await t.test('batch decisions share the catalog revision, deduplicate paths, skip stale suggestions and preserve unproposed values', async () => {
    const doc = 'docs/gdd/05-enemies-and-wave-director.md';
    const initial = await api.patchDoc(doc, { maturity: 'discussing' }, (await api.doc(doc)).revision);
    assert.ok(initial.item.suggestion);
    const revised = await api.acceptSuggestions([barracks, doc, stale, 'absent', keyArt, doc, barracks], initial.revision);
    assert.equal(BigInt('0x' + revised.revision), BigInt('0x' + initial.revision) + 1n);
    assert.deepEqual(revised.item, { accepted: [barracks, doc], skipped: [
      { path: stale, reason: 'unknown_category' }, { path: 'absent', reason: 'not_found' }, { path: keyArt, reason: 'no_suggestion' }] });
    const media = await api.asset(barracks), text = await api.doc(doc);
    assert.equal(media.category_source, 'agent');
    assert.deepEqual(media.tags, ['model-reference']);
    assert.equal(media.status, 'unreviewed');
    assert.ok(media.suggestion === null && text.suggestion === null);
    assert.deepEqual([text.category_source, text.maturity, text.maturity_source], ['agent', 'discussing', 'human']);
    await assert.rejects(api.dismissSuggestions([stale], initial.revision), conflict);
    assert.equal((await api.acceptSuggestions([barracks, stale], revised.revision)).revision, revised.revision);
    const pruned = await api.dismissSuggestions([stale, stale, doc, 'absent'], revised.revision);
    assert.deepEqual(pruned.item, { dismissed: [stale], skipped: [{ path: doc, reason: 'no_suggestion' }, { path: 'absent', reason: 'not_found' }] });
    assert.equal((await api.dismissSuggestions([stale], pruned.revision)).revision, pruned.revision);
    const tax = await api.taxonomy();
    checkCoverage(tax, 'assets', (await api.assets({ include_noise: false })).items);
    checkCoverage(tax, 'docs', (await api.docs()).docs);
    assert.equal(tax.tags.find(t => t.id === 'model-reference')?.count, 1);
  });

  await t.test('review fields patch by validated key, protect independently of provenance and do not stamp an unreviewed file', async () => {
    const path = 'art-lab/buildings-v1/previews/barricade-d1.jpg';
    const rev = (await api.planned()).revision;
    await assert.rejects(api.patchAsset(path, { fields: { steam_ai_disclose: 'true' } }, rev), invalid);
    await assert.rejects(api.patchAsset(path, { fields: { missing: true } }, rev), invalid);
    await assert.rejects(api.patchAsset(path, { cleanup: 'to_clean', fields: { steam_ai_disclose: true } }, rev), { status: 422, code: 'protected' });
    const saved = await api.patchAsset(path, { fields: { steam_ai_disclose: true }, tags: ['pickable'] }, rev);
    const unrelated = await api.patchAsset(path, { review_note: '確認保護', fields: {} }, saved.revision);
    assert.deepEqual(unrelated.item.fields, { steam_ai_disclose: true });
    assert.equal(unrelated.item.status, 'unreviewed');
    assert.deepEqual((await api.asset(path)).protect, ['field:steam_ai_disclose']);
    assert.deepEqual(await api.patchAsset(path, { fields: { steam_ai_disclose: true } }, unrelated.revision), unrelated);
    const clear = await api.patchAsset(path, { fields: { steam_ai_disclose: null } }, unrelated.revision);
    assert.deepEqual(clear.item.fields, {});
    assert.deepEqual(clear.item.tags, ['pickable']);
    assert.ok(!(await api.assets({ tag: ['equipment', 'pickable'] })).items.some(i => i.path === path));
    assert.ok((await api.assets({ tag: ['pickable'] })).items.some(i => i.path === path));
    assert.deepEqual((await api.asset(path)).protect, []);
  });
});
