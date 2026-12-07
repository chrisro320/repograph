import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { map, mapHash, openCleanup, previousBatch, study } from './mockCleanupFixture';

const approved = 'docs/art/style-reference/07-night-ford-golden-frame.jpg';
const disclosed = 'docs/art/review-batch/key-art/candidate-A-last-stand.jpg';
const used = 'art-lab/buildings-v1/overview.jpg';
const a = 'art-lab/buildings-v1/previews/beacon-d1.jpg';
const b = 'art-lab/buildings-v1/previews/barricade-d1.jpg';
const fog = '.oil-diff/assets/shots/ch1-r2/fog-village-night.png';
const dist = 'prototype/dist/ui/base/build-barricade.png';
const original = 'prototype/public/ui/base/build-barricade.png';
const mapDir = 'ref/wc3-zombie-island';
const notFound = { status: 404, code: 'not_found' };

test('two-stage cleanup on the captured project', async t => {
  const { api, mockControls } = await openCleanup(t, 'mockReadOnly=1');
  const initial = await api.cleanupPlan();
  const plan = await api.planned();
  const trash = await api.trash();

  await t.test('a read-only room shows real protection, references, duplicates, fingerprints, sidecars and risks', async () => {
    const safe = initial.items.find(i => i.path === map)!;
    assert.deepEqual([safe.risk, safe.sha256, safe.size, safe.git], ['safe', mapHash, 2_081_361 + 951, 'tracked']);
    assert.deepEqual(safe.sidecars, [`${map}.import`]);
    assert.match(safe.notes.join(' '), /Git/);
    const weak = initial.items.find(i => i.path === fog)!;
    assert.deepEqual([weak.risk, weak.reasons, weak.git], ['review', [], 'ignored']);
    assert.match(weak.notes.join(' '), /過程檔/);
    const shot = await api.asset(fog);
    assert.ok(shot.refs.some(ref => ref.match === 'exact' && ref.from.startsWith('.oil-diff/')));
    assert.equal(shot.inbound, shot.refs.length);
    assert.deepEqual(shot.protect, []);
    assert.equal(initial.items.find(i => i.path === study)?.risk, 'review');
    assert.match(initial.items.find(i => i.path === study)!.notes.join(' '), /資料夾/);
    const copy = initial.items.find(i => i.path === dist)!;
    assert.deepEqual(copy.duplicates, [original]);
    assert.match(copy.notes.join(' '), /1 份相同內容/);
    assert.equal(copy.risk, 'review');
    assert.deepEqual((await api.asset(used)).protect, ['used']);
    assert.ok((await api.asset(used)).refs.some(ref => ref.match === 'exact' && ref.from === 'art-lab/buildings-v1/README.md'));
    assert.deepEqual(initial.items.find(i => i.path === approved)?.reasons, ['used', 'approved', 'protected_zone']);
    assert.deepEqual((await api.asset(disclosed)).protect, ['protected_zone', 'field:steam_ai_disclose']);
    assert.equal(initial.protected, initial.items.filter(i => i.risk === 'protected').length);
    assert.equal(initial.bytes, initial.items.reduce((sum, i) => sum + (i.reasons.length ? 0 : i.size), 0));
    assert.equal(trash.batches[0].id, previousBatch);
  });

  await t.test('every mutation refuses read-only before validation or consuming an item', async () => {
    const readonly = { status: 403, code: 'read_only' };
    const writes = [api.patchAsset(a, { cleanup: 'to_clean' }), api.patchAssets({ paths: [a], patch: { cleanup: 'to_clean' } }, 'stale'),
      api.addPlan({ title: '讀取', target_path: a }), api.patchPlan(plan.items[0].id, { title: '不應儲存' }), api.deletePlan(plan.items[0].id),
      api.patchDoc('DECISIONS.md', { maturity: null }, plan.revision), api.acceptSuggestions([]), api.dismissSuggestions(['missing']),
      api.applyCleanup({ items: initial.items, reason: '' }), api.restoreTrash({ batch_id: previousBatch }),
      api.purgeTrash({ batch_id: previousBatch, confirm: previousBatch })];
    await Promise.all(writes.map(write => assert.rejects(write, readonly)));
    assert.deepEqual(await api.planned(), plan);
    assert.deepEqual(await api.cleanupPlan(), initial);
    assert.deepEqual(await api.trash(), trash);
    mockControls.toggleReadOnly();
  });

  await t.test('single mark returns 422 with reasons; mixed bulk is atomic, guarded by one revision, and not a bypass', async () => {
    await assert.rejects(api.patchAsset(approved, { cleanup: 'to_clean' }, plan.revision), { status: 422, code: 'protected', message: /used.*approved.*protected_zone/ });
    await assert.rejects(api.patchAsset(a, { cleanup: 'to_clean', status: 'approved' }), { status: 422, code: 'protected' });
    await api.patchAsset(a, { status: 'approved' });
    await assert.rejects(api.patchAsset(a, { cleanup: 'to_clean', status: 'draft' }), { status: 422, message: /approved/ });
    await api.patchAsset(a, { status: 'draft' });
    const { revision } = await api.planned();
    const patch = { cleanup: 'to_clean' } as const;
    await assert.rejects(api.patchAssets({ paths: [a, 'not-a-file.png'], patch }, revision), notFound);
    assert.equal((await api.asset(a)).cleanup, null);
    const mixed = await api.patchAssets({ paths: [a, used, b, a, disclosed], patch }, revision);
    const brief = (rejected: typeof mixed.item.rejected) => rejected.map(({ path, reasons }) => ({ path, reasons }));
    assert.deepEqual(mixed.item.updated, [a, b]);
    assert.deepEqual(brief(mixed.item.rejected), [{ path: used, reasons: ['used'] }, { path: disclosed, reasons: ['protected_zone', 'field:steam_ai_disclose'] }]);
    assert.equal(BigInt(`0x${mixed.revision}`), BigInt(`0x${revision}`) + 1n);
    await assert.rejects(api.patchAssets({ paths: [a, b], patch: { cleanup: null } }, revision), { status: 409, code: 'conflict', message: new RegExp(mixed.revision) });
    assert.equal((await api.asset(a)).cleanup, 'to_clean');
    const unchanged = await api.patchAssets({ paths: [used, a, b], patch }, mixed.revision);
    assert.equal(unchanged.revision, mixed.revision);
    assert.deepEqual(unchanged.item.updated, [a, b]);
    assert.deepEqual(brief(unchanged.item.rejected), [{ path: used, reasons: ['used'] }]);
    assert.equal(unchanged.item.updated.length + unchanged.item.rejected.length, new Set([used, a, b]).size);
    await api.patchAsset(b, { fields: { steam_ai_disclose: true } });
    assert.deepEqual((await api.asset(b)).protect, ['field:steam_ai_disclose']);
    assert.equal((await api.cleanupPlan()).items.find(i => i.path === b)?.risk, 'protected');
  });

  await t.test('apply revalidates per path; file, tree, scan, catalog, git, health and planned targets follow move/restore', async () => {
    const added = await api.addPlan({ title: '確認地圖有檔案', target_path: map });
    assert.equal(added.item.fulfilled, true);
    const confirmed = (await api.cleanupPlan()).items;
    const row = (path: string) => confirmed.find(item => item.path === path)!;
    await api.patchAsset(study, { status: 'approved' });
    await api.patchAsset(a, { cleanup: null });
    assert.deepEqual((await api.asset(study)).protect, ['approved']);
    const baseOverview = await api.overview(), baseStatus = await api.gitStatus(), basePlanned = await api.planned();
    const size = row(map).size + row(dist).size;
    const baseTree = await api.tree(mapDir, true), baseGallery = (await api.assets()).total;
    const sidecar = await api.text(`${map}.import`), data = await api.asset(map), url = api.fileUrl(map);
    assert.equal(createHash('sha256').update(sidecar.content).digest('hex'), 'de35d9a65cc49250ab52c7d8992f0aa8cf336dec6718c53dcbddd8848a8dc594');
    const invalid = [row(study), row(a), { ...row(fog), sha256: mapHash }, { path: 'gone.png', sha256: mapHash }];
    const skipped = [{ path: study, reason: 'protected' }, { path: a, reason: 'not_in_basket' }, { path: fog, reason: 'changed' }, { path: 'gone.png', reason: 'missing' }];
    assert.deepEqual(await api.applyCleanup({ items: invalid, reason: '' }), { batch: null, skipped });
    assert.deepEqual(await api.trash(), trash);
    const moved = await api.applyCleanup({ items: [...invalid, row(map), row(dist)], reason: '留下正式版，回收舊地圖與建置副本' });
    assert.deepEqual(moved.skipped, skipped);
    const batch = moved.batch!;
    assert.match(batch.id, /^tr-\d{8}-\d{6}-[0-9a-f]{4}$/);
    assert.deepEqual(batch.items[0], { path: map, sha256: mapHash, size: row(map).size, sidecars: [`${map}.import`], git: 'tracked', acknowledged_reasons: [] });
    assert.equal(batch.bytes, size);
    assert.deepEqual((await api.trash()).batches[0], batch);
    assert.equal((await api.trash()).bytes - trash.bytes, size);
    assert.equal((await api.assets()).total, baseGallery - 2);
    await assert.rejects(api.asset(map), notFound);
    await assert.rejects(api.text(`${map}.import`), notFound);
    await assert.rejects(api.patchAsset(map, { tags: [] }), notFound);
    assert.notEqual(api.fileUrl(map), url);
    assert.equal((await api.refs(map)).type, 'missing');
    assert.ok(!(await api.tree(mapDir, true)).children.some(node => node.path === map || node.path === `${map}.import`));
    assert.ok(!(await api.cleanupPlan()).items.some(item => item.path === map || item.path === dist));
    assert.equal((await api.meta()).hygiene.state, 'running');
    t.mock.timers.tick(2000);
    const overview = await api.overview();
    assert.equal(overview.totals.files, baseOverview.totals.files - 3);
    assert.equal(overview.totals.bytes, baseOverview.totals.bytes - size);
    assert.equal((await api.meta()).scan.bytes, overview.totals.bytes);
    assert.equal(overview.catalog.planned_fulfilled, baseOverview.catalog.planned_fulfilled - 1);
    assert.equal((await api.planned()).revision, basePlanned.revision);
    assert.equal((await api.planned()).items.find(item => item.id === added.item.id)?.fulfilled, false);
    assert.ok((await api.gitStatus()).changes.some(change => change.path === map && change.status === 'deleted'));
    assert.equal((await api.gitDiff(map)).after, null);
    assert.equal((await api.asset(original)).dup_group, null);
    assert.equal(overview.health.duplicate_groups, baseOverview.health.duplicate_groups! - 1);
    assert.deepEqual(await api.restoreTrash({ batch_id: batch.id, paths: [map] }), { restored: [map], skipped: [] });
    assert.equal((await api.trash()).batches[0].bytes, row(dist).size);
    assert.deepEqual((await api.restoreTrash({ batch_id: batch.id, paths: [map] })).skipped, [{ path: map, reason: 'occupied' }]);
    assert.deepEqual(await api.restoreTrash({ batch_id: batch.id }), { restored: [dist], skipped: [] });
    assert.deepEqual(await api.restoreTrash({ batch_id: batch.id }), { restored: [], skipped: [] });
    assert.deepEqual((await api.trash()).batches[0].restored, [map, dist]);
    t.mock.timers.tick(2000);
    assert.deepEqual(await api.tree(mapDir, true), baseTree);
    assert.deepEqual(await api.asset(map), data);
    assert.deepEqual(await api.text(`${map}.import`), sidecar);
    assert.equal(api.fileUrl(map), url);
    assert.deepEqual(await api.overview(), baseOverview);
    assert.deepEqual(await api.gitStatus(), baseStatus);
    assert.deepEqual(await api.planned(), basePlanned);
    assert.deepEqual((await api.cleanupPlan()).items.find(i => i.path === map), row(map));
    const next = (await api.applyCleanup({ items: [row(map)], reason: '確認永久清除這個批次' })).batch!;
    for (const confirm of ['', next.id.slice(1), next.id + ' ']) {
      await assert.rejects(api.purgeTrash({ batch_id: next.id, confirm }), { status: 400, code: 'bad_request' });
    }
    assert.equal((await api.trash()).batches[0].bytes, row(map).size);
    assert.deepEqual(await api.purgeTrash({ batch_id: next.id, confirm: next.id }), { purged: next.id });
    await assert.rejects(api.restoreTrash({ batch_id: next.id }), notFound);
    await assert.rejects(api.asset(map), notFound);
    await assert.rejects(api.text(`${map}.import`), notFound);
    assert.equal((await api.trash()).bytes, trash.bytes);
  });
});
