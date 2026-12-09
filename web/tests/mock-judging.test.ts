import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClassifyScope } from '@contract';
import { createApiState } from '../src/api/cache';

const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://mock/?mockScenario=judge-paused&mockReadOnly=0') });
const { api } = await import('../src/api/mock');
if (location) Object.defineProperty(globalThis, 'location', location);
else Reflect.deleteProperty(globalThis, 'location');

test('a capped batch resumes without resetting its budget, applies once, and restores its whole queue', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  t.mock.timers.tick(1050);
  const kinds: ClassifyScope[] = ['assets'];
  const draftPlan = await api.planJudge({ work: 'draft', kinds });
  const draft = await api.startTaxonomyDraft({ token: draftPlan.token, allow_paid: false });
  t.mock.timers.tick(2000);
  const ready = await api.taxonomyDraft(draft.id);
  const { item } = await api.adoptTaxonomyDraft(draft.id, { nodes: ready.nodes });
  assert.equal((await api.taxonomy()).assets.length, item.created);
  const before = (await api.taxonomy()).counts.assets;

  const plan = await api.planJudge({ work: 'classify', kinds });
  const batch = await api.startJudgeBatch({ token: plan.token, allow_paid: true });
  t.mock.timers.tick(900);
  const paused = (await api.judgeBatch())!;
  assert.equal(paused.state, 'paused');
  assert.ok(paused.done > 0 && paused.done < paused.total);
  assert.ok(paused.cost_usd > 0);
  t.mock.timers.tick(4500);
  assert.equal((await api.judgeBatch())?.done, paused.done);
  assert.equal((await api.resumeJudgeBatch(batch.id)).cost_usd, paused.cost_usd);
  t.mock.timers.tick(5000);
  await api.judgeBatch();
  t.mock.timers.tick(1000);
  const completed = (await api.judgeBatch())!;
  assert.equal(completed.state, 'done');
  assert.ok(completed.placed > 0 && completed.disputed > 0 && completed.failed > 0);
  assert.equal(completed.placed + completed.disputed + completed.failed, plan.items.assets);
  assert.equal(completed.max_usd, plan.paid!.max_usd);
  assert.ok(completed.cost_usd >= paused.cost_usd && completed.cost_usd <= plan.paid!.max_usd);
  const applied = (await api.taxonomy()).counts.assets;
  assert.equal(applied.agent - before.agent, completed.placed);
  assert.equal(applied.disputed - before.disputed, completed.disputed);
  assert.equal(applied.unjudged, completed.failed);
  assert.equal(completed.undoable, true);
  await api.undo();
  assert.deepEqual((await api.taxonomy()).counts.assets, before);
  assert.equal((await api.judgeBatch())?.undoable, false);
  await api.undo();
  assert.deepEqual((await api.taxonomy()).assets, []);
});

test('a cancelled free batch preserves single answers and dispute resolution is atomic and undoable', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  t.mock.timers.tick(1050);
  const kinds: ClassifyScope[] = ['docs'];
  const draftPlan = await api.planJudge({ work: 'draft', kinds });
  const draft = await api.startTaxonomyDraft({ token: draftPlan.token, allow_paid: false });
  t.mock.timers.tick(2000);
  const ready = await api.taxonomyDraft(draft.id);
  await api.adoptTaxonomyDraft(draft.id, { nodes: ready.nodes });
  const plan = await api.planJudge({ work: 'classify', kinds });
  const batch = await api.startJudgeBatch({ token: plan.token, allow_paid: false });
  t.mock.timers.tick(900);
  await api.judgeBatch();
  assert.equal((await api.cancelJudgeBatch(batch.id)).state, 'cancelling');
  t.mock.timers.tick(500);
  const cancelled = (await api.judgeBatch())!;
  assert.equal(cancelled.state, 'cancelled');
  assert.ok(cancelled.done < cancelled.total && cancelled.disputed > 1);
  assert.equal(cancelled.placed, 0);
  assert.equal(cancelled.cost_usd, 0);
  const queue = await api.judgeDisputes({ kind: 'docs' });
  assert.equal(queue.total, cancelled.disputed);
  assert.ok(queue.items.every(item => item.second === null && item.first.model.includes('免費')));
  const targets = queue.items.slice(0, 2).map(({ kind, path, sha256, first }) => ({ kind, path, sha256, category: first.category! }));
  const { revision } = await api.planned();
  await assert.rejects(api.resolveDisputes({ items: [targets[0], { ...targets[1], sha256: 'changed' }] }, revision), { status: 409 });
  assert.deepEqual(await api.judgeDisputes({ kind: 'docs' }), queue);
  assert.equal((await api.resolveDisputes({ items: targets }, revision)).item.placed, 2);
  assert.equal((await api.judgeDisputes({ kind: 'docs' })).total, queue.total - 2);
  for (const target of targets) assert.equal((await api.doc(target.path)).category_source, 'human');
  assert.equal((await api.judgeBatch())?.undoable, false);
  await api.undo();
  assert.deepEqual(await api.judgeDisputes({ kind: 'docs' }), queue);
  assert.equal((await api.judgeBatch())?.undoable, true);
  await api.undo();
  await api.undo();
  assert.deepEqual((await api.taxonomy()).docs, []);
});

test('a completed batch supersedes an open dispute receipt without sending its undo', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  t.mock.timers.tick(1050);
  const kinds: ClassifyScope[] = ['docs'];
  const draftPlan = await api.planJudge({ work: 'draft', kinds });
  const draft = await api.startTaxonomyDraft({ token: draftPlan.token, allow_paid: false });
  t.mock.timers.tick(2000);
  const ready = await api.taxonomyDraft(draft.id);
  await api.adoptTaxonomyDraft(draft.id, { nodes: ready.nodes });

  const firstPlan = await api.planJudge({ work: 'classify', kinds });
  const firstBatch = await api.startJudgeBatch({ token: firstPlan.token, allow_paid: false });
  await api.cancelJudgeBatch(firstBatch.id);
  t.mock.timers.tick(500);
  assert.equal((await api.judgeBatch())?.state, 'cancelled');

  let posted = 0;
  const state = createApiState({ ...api, undo: revision => { posted++; return api.undo(revision); } });
  await state.scan.filesChanged();
  const { kind, path, sha256, first } = (await api.judgeDisputes({ kind: 'docs' })).items[0];
  const plan = await api.planJudge({ work: 'classify', kinds });
  await state.api.startJudgeBatch({ token: plan.token, allow_paid: true });
  const receipt = await state.api.resolveDisputes({ items: [{ kind, path, sha256, category: first.category! }] }, state.catalogRevision()!);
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
});

test('draft adoption keeps the draft readable, blocks duplicate adoption, and permits editing after undo', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  t.mock.timers.tick(1050);
  const planned = await api.planJudge({ work: 'draft', kinds: ['assets'] });
  const { id } = await api.startTaxonomyDraft({ token: planned.token, allow_paid: false });
  t.mock.timers.tick(2000);
  const original = await api.taxonomyDraft(id);
  const edited = { nodes: original.nodes.map((node, index) => index ? node : { ...node, label: '調整後的名稱' }) };
  const adopted = await api.adoptTaxonomyDraft(id, edited);
  assert.deepEqual(await api.taxonomyDraft(id), original);
  await assert.rejects(api.adoptTaxonomyDraft(id, edited, adopted.revision), { status: 409 });
  const { revision } = await api.undo(adopted.revision);
  assert.deepEqual(await api.taxonomyDraft(id), original);
  const readopted = await api.adoptTaxonomyDraft(id, edited, revision);
  assert.equal(readopted.item.created, original.nodes.length);
  assert.equal((await api.taxonomy()).assets[0].label, '調整後的名稱');
  await api.discardTaxonomyDraft(id);
  await assert.rejects(api.taxonomyDraft(id), { status: 404 });
  await api.undo(readopted.revision);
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
