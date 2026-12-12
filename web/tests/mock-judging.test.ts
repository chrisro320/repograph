import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClassifyScope } from '@contract';
import { createApiState } from '../src/api/cache';
import { comparePath } from '../src/api/mock/order';

const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://mock/?mockScenario=judge-paused&mockReadOnly=0') });
const { api } = await import('../src/api/mock');
if (location) Object.defineProperty(globalThis, 'location', location);
else Reflect.deleteProperty(globalThis, 'location');

test('a capped single-model batch resumes, applies once, and can undo placements before folders', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  t.mock.timers.tick(1050);
  const kinds: ClassifyScope[] = ['assets'];
  const initialTaxonomy = await api.taxonomy();
  assert.deepEqual(initialTaxonomy.assets, []);
  const before = initialTaxonomy.counts.assets;
  const beforePreviews = initialTaxonomy.unjudged_previews!;
  assert.equal(Object.values(beforePreviews.asset_counts!).reduce((sum, n) => sum + n, 0), before.unjudged);
  assert.ok(beforePreviews.assets.length > 4);
  assert.equal(beforePreviews.docs.length, 4);

  const plan = await api.planJudge({ work: 'classify', kinds });
  assert.deepEqual(plan.bootstrap, ['assets']);
  const batch = await api.startJudgeBatch({ token: plan.token, allow_paid: true });
  assert.equal(batch.state, 'organizing');
  assert.deepEqual((await api.taxonomy()).assets, []);
  t.mock.timers.tick(1800);
  assert.equal((await api.judgeBatch())?.state, 'running');
  assert.equal((await api.taxonomy()).assets.length, 3);
  assert.deepEqual((await api.taxonomy()).unjudged_previews, beforePreviews);
  t.mock.timers.tick(900);
  const paused = (await api.judgeBatch())!;
  assert.equal(paused.state, 'paused');
  assert.ok(paused.done > 0 && paused.done < paused.total);
  assert.equal(paused.cost_usd, 0);
  t.mock.timers.tick(4500);
  assert.equal((await api.judgeBatch())?.done, paused.done);
  assert.equal((await api.resumeJudgeBatch(batch.id)).cost_usd, paused.cost_usd);
  t.mock.timers.tick(5000);
  await api.judgeBatch();
  t.mock.timers.tick(1000);
  const completed = (await api.judgeBatch())!;
  assert.equal(completed.state, 'done');
  assert.ok(completed.placed > 0 && completed.disputed > 0 && completed.failed > 0);
  assert.equal(completed.agreed, completed.placed);
  assert.equal(completed.placed + completed.disputed, plan.items.assets);
  assert.equal(completed.max_usd, plan.paid!.max_usd);
  assert.ok(completed.cost_usd >= paused.cost_usd && completed.cost_usd <= plan.paid!.max_usd);
  const completedTaxonomy = await api.taxonomy();
  const applied = completedTaxonomy.counts.assets;
  assert.deepEqual(completedTaxonomy.unjudged_previews, { asset_counts: {}, assets: [], docs: beforePreviews.docs });
  assert.equal(applied.agent - before.agent, completed.placed);
  assert.equal(applied.disputed - before.disputed, completed.disputed);
  assert.equal(applied.unjudged, 0);
  assert.equal(completed.undoable, true);
  await api.undo();
  const restoredTaxonomy = await api.taxonomy();
  assert.deepEqual(restoredTaxonomy.counts.assets, before);
  assert.deepEqual(restoredTaxonomy.unjudged_previews, beforePreviews);
  assert.equal((await api.judgeBatch())?.undoable, true);
  assert.equal((await api.taxonomy()).assets.length, 3);
  await api.undo();
  assert.deepEqual((await api.taxonomy()).assets, []);
  assert.equal((await api.judgeBatch())?.undoable, false);
});

test('a cancelled batch preserves placed files and single-answer disputes that can be resolved into a new folder', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  t.mock.timers.tick(1050);
  const kinds: ClassifyScope[] = ['docs'];
  const plan = await api.planJudge({ work: 'classify', kinds });
  const batch = await api.startJudgeBatch({ token: plan.token, allow_paid: false });
  assert.deepEqual(plan.bootstrap, ['docs']);
  assert.equal(batch.state, 'organizing');
  t.mock.timers.tick(1800);
  assert.equal((await api.judgeBatch())?.state, 'running');
  t.mock.timers.tick(900);
  await api.judgeBatch();
  assert.equal((await api.cancelJudgeBatch(batch.id)).state, 'cancelling');
  t.mock.timers.tick(500);
  const cancelled = (await api.judgeBatch())!;
  assert.equal(cancelled.state, 'cancelled');
  assert.ok(cancelled.done < cancelled.total && cancelled.disputed > 1);
  assert.ok(cancelled.placed > 0);
  assert.equal(cancelled.cost_usd, 0);
  const queue = await api.judgeDisputes({ kind: 'docs' });
  assert.equal(queue.total, cancelled.disputed);
  assert.ok(queue.items.every(item => item.second === null && item.first.confidence < 0.8 && item.first.model.includes('免費')));
  assert.ok(queue.items.some(item => item.first.category !== null));
  assert.ok(queue.items.some(item => item.first.category === null));
  const afterCancel = await api.taxonomy();
  const remaining = (await api.docs()).docs.filter(doc => (!doc.category || doc.category_unknown) && !doc.suggestion)
    .sort((a, b) => comparePath(a.path, b.path));
  assert.equal(afterCancel.counts.docs.unjudged, remaining.length);
  assert.deepEqual(afterCancel.unjudged_previews!.docs,
    remaining.slice(0, 4).map(({ path, title, excerpt }) => ({ path, title, excerpt })));
  assert.ok(queue.items.every(item => !afterCancel.unjudged_previews!.docs.some(doc => doc.path === item.path)));
  const folder = await api.createDocCategory({ label: '人工分類', parent: null });
  const targets = queue.items.slice(0, 2).map(({ kind, path, sha256 }) => ({ kind, path, sha256, category: folder.item.id }));
  const { revision } = folder;
  await assert.rejects(api.resolveDisputes({ items: [targets[0], { ...targets[1], sha256: 'changed' }] }, revision), { status: 409 });
  assert.deepEqual(await api.judgeDisputes({ kind: 'docs' }), queue);
  assert.equal((await api.resolveDisputes({ items: targets }, revision)).item.placed, 2);
  assert.equal((await api.judgeDisputes({ kind: 'docs' })).total, queue.total - 2);
  assert.deepEqual((await api.taxonomy()).unjudged_previews, afterCancel.unjudged_previews);
  for (const target of targets) {
    const doc = await api.doc(target.path);
    assert.equal(doc.category_source, 'human');
    assert.equal(doc.category, folder.item.id);
  }
  assert.equal((await api.judgeBatch())?.undoable, false);
  await api.undo();
  assert.deepEqual(await api.judgeDisputes({ kind: 'docs' }), queue);
  assert.equal((await api.judgeBatch())?.undoable, false);
  await api.undo();
  assert.equal((await api.judgeBatch())?.undoable, true);
  await api.undo();
  await api.undo();
  const taxonomy = await api.taxonomy();
  assert.deepEqual(taxonomy.docs, []);
});

test('a completed batch supersedes an open dispute receipt without sending its undo', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  t.mock.timers.tick(1050);
  const kinds: ClassifyScope[] = ['docs'];
  const firstPlan = await api.planJudge({ work: 'classify', kinds });
  const firstBatch = await api.startJudgeBatch({ token: firstPlan.token, allow_paid: false });
  t.mock.timers.tick(1800);
  assert.equal((await api.judgeBatch())?.state, 'running');
  t.mock.timers.tick(900);
  await api.judgeBatch();
  await api.cancelJudgeBatch(firstBatch.id);
  t.mock.timers.tick(500);
  assert.equal((await api.judgeBatch())?.state, 'cancelled');

  let posted = 0;
  const state = createApiState({ ...api, undo: revision => { posted++; return api.undo(revision); } });
  await state.scan.filesChanged();
  const { kind, path, sha256 } = (await api.judgeDisputes({ kind: 'docs' })).items[0];
  const category = (await api.taxonomy()).docs[0].id;
  const plan = await api.planJudge({ work: 'classify', kinds });
  assert.deepEqual(plan.bootstrap, []);
  await state.api.startJudgeBatch({ token: plan.token, allow_paid: true });
  const receipt = await state.api.resolveDisputes({ items: [{ kind, path, sha256, category }] }, state.catalogRevision()!);
  const revisions: (string | null)[] = [];
  const unsubscribe = state.subscribeCatalogRevision(() => revisions.push(state.catalogRevision()));
  t.after(unsubscribe);
  assert.equal(state.catalogRevision(), receipt.revision);

  t.mock.timers.tick(5000);
  assert.equal((await api.judgeBatch())?.state, 'applying');
  t.mock.timers.tick(1000);
  assert.equal((await api.judgeBatch())?.state, 'done');
  await state.scan.filesChanged();
  assert.notEqual(state.catalogRevision(), receipt.revision);
  assert.deepEqual(revisions, [state.catalogRevision()]);
  await assert.rejects(state.api.undo(receipt.revision), { status: 409, message: '這個復原已過期，其他變更已在之後寫入。' });
  assert.equal(posted, 0);
  await assert.rejects(api.undo(receipt.revision), { status: 409 });
  assert.equal((await api.judgeBatch())?.undoable, true);
  assert.equal((await api.doc(path)).category_source, 'human');
  for (let i = 0; i < 4; i++) await api.undo();
});

test('cancelling while organizing finishes folder creation without judging any files', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  t.mock.timers.tick(1050);
  const plan = await api.planJudge({ work: 'classify', kinds: ['assets', 'docs'] });
  assert.deepEqual(plan.bootstrap, ['assets', 'docs']);
  const batch = await api.startJudgeBatch({ token: plan.token, allow_paid: false });
  assert.equal(batch.state, 'organizing');
  assert.equal((await api.cancelJudgeBatch(batch.id)).state, 'cancelling');
  assert.equal((await api.judgeBatch())?.state, 'cancelling');
  t.mock.timers.tick(1800);
  const cancelled = (await api.judgeBatch())!;
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.done, 0);
  assert.equal(cancelled.undoable, true);
  const { assets, docs } = await api.taxonomy();
  assert.equal(assets.length, 3);
  assert.equal(docs.length, 3);
  await api.undo();
  const restored = await api.taxonomy();
  assert.deepEqual([restored.assets, restored.docs], [[], []]);
  assert.equal((await api.judgeBatch())?.undoable, false);
});

test('coverage refresh holds both previous reads until taxonomy and review totals have arrived', async () => {
  const taxonomy = await api.taxonomy();
  const query = { limit: 1 };
  const page = await api.assets(query);
  const taxRead = Promise.withResolvers<typeof taxonomy>(), reviewRead = Promise.withResolvers<typeof page>();
  let fresh = false;
  const state = createApiState({
    ...api,
    taxonomy: async () => fresh ? taxRead.promise : taxonomy,
    assets: async () => fresh ? reviewRead.promise : page,
  });
  await Promise.all([state.loadRead('taxonomy', []), state.loadRead('assets', [query])]);
  fresh = true;
  const pending = state.api.refreshJudgeCoverage(query);
  const updated = { ...taxonomy, counts: { ...taxonomy.counts, assets: { ...taxonomy.counts.assets, disputed: 9 } } };
  taxRead.resolve(updated);
  await Promise.resolve();
  assert.equal(state.cachedRead('taxonomy', []), taxonomy);
  assert.equal(state.cachedRead('assets', [query]), page);
  reviewRead.resolve({ ...page, total: 11 });
  assert.deepEqual(await pending, { taxonomy: updated, reviews: 11 });
  assert.equal(state.cachedRead('taxonomy', []), updated);
  assert.equal(state.cachedRead('assets', [query])?.total, 11);
});
