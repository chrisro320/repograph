import assert from 'node:assert/strict';
import test from 'node:test';
import type { SetRole } from '@contract';
import { archivedSetScenarioAsset, setSamples, similarSetSamples } from '../mock/scenarios';
import { createApiState } from '../src/api/cache';
import { api as http } from '../src/api/fetch';
import { galleryRequest } from '../src/features/assets/galleryQuery';
import { emptyPathSelection, extendPathSelection, GallerySelection, togglePathSelection } from '../src/features/assets/gallerySelection';
import { applySuggestionBatch, includeSetSuggestions, splitSuggestionBatch } from '../src/features/assets/suggestionBatch';
import { indexRoles, initialFolderSetSelection, memberCaptions, membersByRole } from '../src/shared/assetSets';

const labels = indexRoles([{ id: 'concept', label: '概念圖' }, { id: 'render', label: '渲染' }, { id: 'model', label: '模型' }, { id: 'image', label: '圖片' }]);

const [receiver, keyArt, beacon] = setSamples;

test('role groups use display order and keep file order within one role', () => {
  const rows: { path: string; role: SetRole }[] = [
    { path: 'other.png', role: 'image' }, { path: 'render/side.png', role: 'render' }, { path: 'sketch.png', role: 'concept' },
    { path: 'render/front.png', role: 'render' }, { path: 'mesh.glb', role: 'model' },
  ];
  assert.deepEqual(membersByRole(rows, labels).map(({ role, members }) => [role, members.map(({ path }) => path)]), [
    ['concept', ['sketch.png']], ['render', ['render/side.png', 'render/front.png']], ['model', ['mesh.glb']], ['image', ['other.png']],
  ]);
});

test('captions expose the shortest distinguishing variant within the real role, including model format', () => {
  const images = ['study_left_v1', 'study_left_v2', 'study_right_v1'].map(name => ({
    name: `${name}.png`, path: `${name}.png`, ext: 'png', kind: 'image' as const, role: 'concept' as const,
  }));
  const captions = memberCaptions([...images, { name: 'study.glb', path: 'study.glb', ext: 'glb', kind: 'model', role: 'model' }], labels);
  assert.deepEqual([...captions.values()], ['概念圖 left_v1', '概念圖 v2', '概念圖 right_v1', '模型 GLB']);
  const variants = ['scene_study_12', 'scene_text_study_12', 'scene_text_study_13'].map((name, i) => ({ ...images[i], path: name, name: `${name}.png` }));
  assert.deepEqual([...memberCaptions(variants, labels).values()], ['概念圖 study_12', '概念圖 text_study_12', '概念圖 13']);
  assert.deepEqual([...memberCaptions([{ ...images[0], path: 'a/map.png', name: 'map.png' }, { ...images[0], path: 'a/map.svg', name: 'map.svg', ext: 'svg' }], labels).values()],
    ['概念圖 PNG', '概念圖 SVG']);
});

test('role quick-select adds only that role, keeps other selections, and resets the range anchor', () => {
  const groups = membersByRole([
    { path: 'hero.glb', role: 'model' }, { path: 'hero.png', role: 'render' },
    { path: 'hero-lod.glb', role: 'model' }, { path: 'sketch.png', role: 'concept' },
  ], labels);
  const ordered = groups.flatMap(({ members }) => members);
  const first = togglePathSelection(emptyPathSelection, ordered, 0, false);
  const models = groups.find(({ role }) => role === 'model')!.members;
  const picked = extendPathSelection(first, models);
  assert.deepEqual([...picked.paths], ['sketch.png', 'hero.glb', 'hero-lod.glb']);
  assert.equal(picked.anchor, null);
  assert.deepEqual([...first.paths], ['sketch.png']);
  assert.deepEqual([...togglePathSelection(picked, ordered, 3, true).paths], ['sketch.png', 'hero.glb']);
});

test('group endpoints send revisioned writes and preserve the embedded read filters', async t => {
  const requests: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (address: string, { method, headers, body }: RequestInit) => {
    const url = new URL(address, 'http://localhost');
    requests.push([url.pathname, Object.fromEntries(url.searchParams), method ?? 'GET', new Headers(headers).get('If-Match'), body ? JSON.parse(String(body)) : null]);
    return Response.json({ revision: 'r2', item: null });
  });
  await http.assets({ sets: 'collapse', status: ['draft', 'unreviewed'] });
  await http.sets({ state: 'proposed', q: 'Estuary' });
  await http.set(receiver.id);
  await http.setSimilar(keyArt.id, 24);
  await http.setFolder('UserSpace/pic/char/White_OWL/Pasted Image.png');
  await http.createSet({ title: 'Survey receiver', paths: receiver.members }, 'r0');
  await http.stackSet({ source: { path: 'front.png' }, target: { set: receiver.id } }, 'r1');
  assert.deepEqual(await http.patchSet(receiver.id, { remove: [receiver.members[0]] }, 'r1'), { revision: 'r2', item: null });
  await http.confirmSet(receiver.id, { category: null }, 'r2');
  await http.deleteSet(receiver.id, 'r3');
  assert.deepEqual(requests, [
    ['/api/assets', { sets: 'collapse', status: 'draft,unreviewed' }, 'GET', null, null],
    ['/api/sets', { state: 'proposed', q: 'Estuary' }, 'GET', null, null],
    ['/api/set', { id: receiver.id }, 'GET', null, null],
    ['/api/set/similar', { id: keyArt.id, limit: '24' }, 'GET', null, null],
    ['/api/sets/folder', { path: 'UserSpace/pic/char/White_OWL/Pasted Image.png' }, 'GET', null, null],
    ['/api/sets', {}, 'POST', 'r0', { title: 'Survey receiver', paths: receiver.members }],
    ['/api/sets/stack', {}, 'POST', 'r1', { source: { path: 'front.png' }, target: { set: receiver.id } }],
    ['/api/set', { id: receiver.id }, 'PATCH', 'r1', { remove: [receiver.members[0]] }],
    ['/api/set/confirm', { id: receiver.id }, 'POST', 'r2', { category: null }],
    ['/api/set', { id: receiver.id }, 'DELETE', 'r3', null],
  ]);
});

test('the sets scenario returns matching representatives and dispatches batch writes by identity', async t => {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://mock/?mockScenario=sets&mockReadOnly=0') });
  const { api: mock, mockControls } = await import('../src/api/mock');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3000);

  const archiveQuery = { q: archivedSetScenarioAsset, sets: 'collapse' as const, include_noise: false };
  assert.equal((await mock.assets(galleryRequest(archiveQuery, false))).total, 0);
  assert.equal((await mock.assets(galleryRequest(archiveQuery, true))).total, 1);
  assert.equal((await mock.assets(galleryRequest({ ...archiveQuery, status: ['archived'] }, false))).total, 1);

  const page = await mock.assets({ sets: 'collapse', q: 'widget-receiver.png' });
  assert.equal(page.total, 1);
  assert.equal(page.items[0].path, receiver.members[2]);
  assert.equal(page.items[0].set?.size, 3);
  assert.equal(page.items[0].set?.matching_size, 1);
  assert.deepEqual(page.items[0].set?.matching_members, [receiver.members[2]]);
  assert.deepEqual(page.items[0].set?.previews, []);
  const wallQuery = { sets: 'collapse' as const };
  const wall = await mock.assets({ ...wallQuery, limit: 500 });
  const setPositions = wall.items.flatMap((item, i) => item.set ? [i] : []);
  assert.ok(setPositions.length > 1);
  assert.deepEqual(setPositions, Array.from({ length: setPositions.length }, (_, i) => i));
  for (const sort of ['path', '-path', 'size', '-size', 'inbound', '-inbound', 'mtime', '-mtime'] as const) {
    const query = { ...wallQuery, sort };
    const first = await mock.assets({ ...query, limit: setPositions.length - 1 });
    const next = await mock.assets({ ...query, offset: first.items.length, limit: 3, layout: true });
    assert.ok(first.items.every(item => !!item.set));
    assert.ok(next.items[0].set);
    assert.ok(next.items.slice(1).every(item => !item.set));
    assert.equal(next.layout_width?.[first.items.length], next.items[0].width ?? 0);
    const cursor = await mock.assets({ ...query, path_at: next.items[1].path, limit: 0 });
    assert.equal(cursor.position, setPositions.length);
    const direction = sort.startsWith('-') ? -1 : 1;
    const key = sort.replace(/^-/, '') as 'size' | 'inbound' | 'mtime' | 'path';
    const ordered = [...first.items, ...next.items];
    for (const [i, item] of ordered.entries()) {
      if (!i || i === setPositions.length) continue;
      const before = ordered[i - 1][key];
      const after = item[key];
      assert.ok(before === after || (direction > 0 ? before < after : before > after), sort);
    }
  }
  const expandedFiles = await mock.assets({ sort: 'path', limit: 500 });
  assert.deepEqual(expandedFiles.items.map(item => item.path), expandedFiles.items.map(item => item.path).sort());
  const cache = createApiState(mock);
  const branch = { category: ['illustration'] };
  const level = { ...branch, descendants: false };
  const recursive = await cache.loadAssetPage(branch, { offset: 0 });
  const direct = await cache.loadAssetPage(level, { offset: 0 });
  assert.ok(recursive.total > direct.total);
  assert.ok(direct.items.every(item => item.category === 'illustration'));
  assert.equal(cache.assetWindow(branch).cachedAt(0), recursive);
  assert.equal(cache.assetWindow(level).cachedAt(0), direct);
  assert.deepEqual(cache.cachedAssetPages(branch, recursive.generation), [recursive]);
  assert.deepEqual(cache.cachedAssetPages(level, direct.generation), direct.total ? [direct] : []);
  const selectedLevel = new GallerySelection(cache.api, () => '#/assets?category=illustration&descendants=0');
  selectedLevel.enter((await mock.planned()).revision);
  await selectedLevel.collect(level);
  assert.deepEqual([...(selectedLevel.snapshot().draft?.paths ?? [])], direct.items.map(item => item.path));
  for (const [i, at] of setPositions.entries()) {
    const cursor = await mock.assets({ ...wallQuery, set_at: wall.items[at].set!.id, limit: 0 });
    assert.equal(cursor.position, at);
    assert.equal(cursor.next_set, setPositions[i + 1]);
    assert.deepEqual(cursor.items, []);
  }
  const model = 'design/models/survey-buoy.glb';
  const image = similarSetSamples[0].path;
  const mixed = await mock.createSet({ title: '混合素材', paths: [image, model] });
  await mock.patchSet(mixed.item.id, { cover: image }, mixed.revision);
  const matching = await mock.assets({ sets: 'collapse', q: '混合素材', kind: ['model'] });
  assert.equal(matching.total, 1);
  assert.equal(matching.items[0].path, model);
  assert.equal(matching.items[0].set?.size, 2);
  assert.equal(matching.items[0].set?.matching_size, 1);
  assert.deepEqual(matching.items[0].set?.matching_members, [model]);
  assert.deepEqual(matching.items[0].set?.previews, []);
  assert.deepEqual(matching.items[0].set?.kinds, ['model']);
  const normal = (await mock.assets({ ...wallQuery, limit: 500 })).items.find(item => item.set?.id === mixed.item.id)!;
  assert.equal(normal.path, image);
  assert.equal(normal.set?.matching_members, undefined);
  await mock.undo();
  await mock.undo();
  const unknown = await mock.assets({ ...wallQuery, set_at: 'outside-filter', limit: 0 });
  assert.equal(unknown.position, undefined);
  assert.equal(unknown.next_set, undefined);
  const confirmed = await mock.set(keyArt.id);
  assert.equal(confirmed.items.find(item => item.path === keyArt.members[0])?.category_source, 'set');
  assert.equal(confirmed.items.find(item => item.path === keyArt.members.at(-1))?.category_source, 'human');
  await t.test('dissolving a moved set expands its cards under the same filters and undo collapses them', async () => {
    const category = 'crew/pilot';
    const query = { ...wallQuery, category: [category], descendants: false, q: 'design/covers/' };
    const moved = await cache.api.moveAssets({ paths: [], sets: [keyArt.id], category }, confirmed.revision);
    const grouped = await cache.loadAssetPage(query, { offset: 0 });
    assert.equal(grouped.total, 1);
    assert.equal(grouped.items[0].set?.matching_size, keyArt.members.length);
    const removed = await cache.api.deleteSet(keyArt.id, moved.revision);
    const ungrouped = await cache.loadAssetPage(query, { offset: 0 });
    assert.deepEqual(ungrouped.items.map(item => item.path), keyArt.members);
    assert.ok(ungrouped.items.every(item => !item.set && item.category === category && item.category_source === 'human'));
    assert.equal((await cache.api.undo(removed.revision)).revision, moved.revision);
    assert.deepEqual((await cache.loadAssetPage(query, { offset: 0 })).items, grouped.items);
    assert.equal((await cache.api.undo(moved.revision)).revision, confirmed.revision);
    assert.deepEqual(await mock.set(keyArt.id), confirmed);
  });
  await t.test('stacking in the gallery fixture always has one undo and retains the surviving state', async () => {
    const baseline = (await mock.sets()).revision;
    const files = similarSetSamples.slice(0, 2).map(item => ({ path: item.path }));
    const a = { set: receiver.id }, b = { set: keyArt.id };
    const survivingSet = receiver.members.length > keyArt.members.length ? receiver : keyArt;
    for (const [source, target, size, id] of [
      [files[0], files[1], 2, null], [files[0], a, receiver.members.length + 1, a.set],
      [a, files[1], receiver.members.length + 1, a.set], [a, b, receiver.members.length + keyArt.members.length, survivingSet.id],
    ] as const) {
      const result = await mock.stackSet({ source, target }, baseline);
      assert.equal(result.item.size, size);
      if (id) assert.equal(result.item.id, id);
      else assert.ok(!result.item.title.endsWith('.png'), 'the target stem has no final extension');
      assert.equal((await mock.set(result.item.id)).state, id === receiver.id ? receiver.state : id === keyArt.id ? keyArt.state : 'confirmed');
      assert.equal((await mock.undo()).revision, baseline);
      assert.deepEqual((await mock.set(receiver.id)).members, receiver.members);
      assert.deepEqual((await mock.set(keyArt.id)).members, keyArt.members);
    }
  });
  await t.test('moving members restores a dissolved source set and the destination in one undo', async () => {
    const source = await mock.set(receiver.id);
    const destination = await mock.set(beacon.id);
    const paths = source.members.slice(0, -1);
    const moved = await mock.patchSet(destination.id, { add: paths }, source.revision);
    assert.ok(paths.every(path => moved.item?.members.includes(path)));
    await assert.rejects(mock.set(source.id), { status: 404 });
    assert.equal((await mock.asset(source.members.at(-1)!)).set, null);
    assert.equal((await mock.undo()).revision, source.revision);
    assert.deepEqual(await mock.set(source.id), source);
    assert.deepEqual(await mock.set(destination.id), destination);
    for (const path of source.members) assert.equal((await mock.asset(path)).set?.id, source.id);
  });
  await t.test('manually created singleton sets can be renamed and undone', async () => {
    const baseline = (await mock.sets()).revision;
    const path = similarSetSamples[0].path;
    const solo = await mock.createSet({ title: '單件', paths: [path] }, baseline);
    const renamed = await mock.patchSet(solo.item.id, { title: '改名' }, solo.revision);
    assert.equal(renamed.item?.title, '改名');
    assert.deepEqual(renamed.item?.members, [path]);
    assert.equal((await mock.undo()).revision, solo.revision);
    assert.equal((await mock.undo()).revision, baseline);
  });
  const coldSimilar = await mock.setSimilar(keyArt.id);
  assert.equal(coldSimilar.ready, false);
  assert.deepEqual(coldSimilar.items, []);
  assert.ok(coldSimilar.revision);
  const comparable = await mock.setSimilar(keyArt.id, 2);
  assert.equal(comparable.ready, true);
  assert.ok(comparable.revision);
  assert.deepEqual(comparable.items.map(({ path, match, distance, set }) => ({ path, match, distance, set })),
    similarSetSamples.slice(0, 2).map(item => ({ ...item, set: null })));
  const emptySimilar = await mock.setSimilar(beacon.id);
  assert.equal(emptySimilar.ready, true);
  assert.deepEqual(emptySimilar.items, []);
  assert.ok(emptySimilar.revision);
  const taxonomy = await mock.taxonomy();
  assert.ok(taxonomy.counts.assets.set > 0);
  assert.equal(taxonomy.counts.assets.suggested_sets, (await mock.assets({ sets: 'collapse', suggested: true, include_noise: false })).total);
  assert.equal(taxonomy.counts.assets.suggested, (await mock.assets({ suggested: true, include_noise: false })).total);
  assert.equal(taxonomy.counts.docs.suggested_sets, taxonomy.counts.docs.suggested);
  const filtered = await mock.assets({ sets: 'collapse', suggestion: 'instrument/station/survey' });
  assert.deepEqual(new Set(filtered.items.flatMap(item => item.set ? [item.set.id] : [])), new Set([receiver.id, beacon.id]));
  const byMemberCategory = { q: receiver.title, suggested: true, suggestion: 'reference' } as const;
  assert.equal((await mock.assets({ ...byMemberCategory, sets: 'collapse' })).total, 0);
  const draft = await mock.set(receiver.id);
  assert.equal(draft.items.find(item => item.path === receiver.members[1])?.suggestion?.category, 'reference');

  const calls: unknown[][] = [];
  const state = createApiState({ ...mock,
    decideSuggestionBatch: async (input, revision) => {
      calls.push([input, revision]);
      return mock.decideSuggestionBatch(input, revision);
    },
  });
  const signal = new AbortController().signal;
  const collapsed = await state.api.collectAssetSuggestions({ sets: 'collapse', include_noise: false }, signal);
  const expanded = await state.api.collectAssetSuggestions({ include_noise: false }, signal);
  assert.equal(collapsed.revision, expanded.revision);
  const targets = splitSuggestionBatch(collapsed.items, true);
  assert.deepEqual(new Set(targets.proposals.map(set => set.id)), new Set([receiver.id, beacon.id]));
  assert.ok(!collapsed.items.some(item => item.set?.state === 'confirmed'));
  assert.ok(!targets.files.has(receiver.members[0]));
  const individual = splitSuggestionBatch(expanded.items, false);
  assert.ok(receiver.members.slice(0, 2).every(path => individual.files.has(path)));

  const filePath = [...targets.files.keys()][0];
  const beforeFile = filePath ? await mock.asset(filePath) : null;
  const details = await Promise.all(targets.proposals.map(set => mock.set(set.id)));
  const filteredMembers = { ...targets, files: new Map() };
  includeSetSuggestions(filteredMembers, details, 'reference');
  const groupSuggestions = details.flatMap(set => set.items.filter(item => item.suggestion));
  assert.deepEqual([...filteredMembers.files.keys()], groupSuggestions.filter(item => item.suggestion?.category === 'reference').map(item => item.path));
  assert.ok(filteredMembers.files.has(receiver.members[1]));
  const ignoredTargets = { ...targets, files: new Map(targets.files) };
  includeSetSuggestions(ignoredTargets, details, '');
  assert.ok(groupSuggestions.every(item => ignoredTargets.files.has(item.path)));
  const ignored = await applySuggestionBatch(state.api, ignoredTargets, 'dismiss', collapsed.revision);
  assert.equal(ignored.receipt.groups, 2);
  await assert.rejects(mock.set(receiver.id), { status: 404 });
  await assert.rejects(mock.set(beacon.id), { status: 404 });
  for (const item of groupSuggestions) assert.equal((await mock.asset(item.path)).suggestion, null);
  if (filePath) assert.equal((await mock.asset(filePath)).suggestion, null);
  const restored = await state.api.undo(ignored.revision);
  assert.equal((await mock.set(receiver.id)).state, 'proposed');
  assert.equal((await mock.set(beacon.id)).state, 'proposed');
  for (const item of groupSuggestions) assert.deepEqual((await mock.asset(item.path)).suggestion, item.suggestion);
  if (filePath) assert.deepEqual((await mock.asset(filePath)).suggestion, beforeFile?.suggestion);
  calls.length = 0;
  const accepted = await applySuggestionBatch(state.api, targets, 'accept', restored.revision);
  assert.equal(accepted.receipt.groups, 2);
  assert.deepEqual(calls, [[{ action: 'accept', sets: targets.proposals.map(set => set.id), paths: [...targets.files.keys()] }, collapsed.revision]]);
  const approved = await mock.set(receiver.id);
  assert.equal(approved.state, 'confirmed');
  assert.ok(approved.items.every(item => item.suggestion === null));
  assert.ok(!(await mock.assets({ sets: 'collapse', suggested: true, include_noise: false })).items.some(item => item.set?.state === 'confirmed'));
  const undone = await state.api.undo(accepted.revision);
  assert.equal((await mock.set(receiver.id)).state, 'proposed');
  assert.equal((await mock.set(beacon.id)).state, 'proposed');
  if (filePath) assert.deepEqual((await mock.asset(filePath)).suggestion, beforeFile?.suggestion);
  await applySuggestionBatch(state.api, targets, 'accept', undone.revision);

  const selected = [receiver.members[0], beacon.members[0]];
  const selection = new GallerySelection(state.api, () => '#/assets');
  const revision = (await mock.planned()).revision;
  const ordered = await Promise.all(selected.map(path => mock.asset(path)));
  selection.enter(revision);
  selection.toggle(ordered, 0, false);
  selection.toggle(ordered, 1, false);
  const selectionDraft = selection.snapshot().draft!;
  const created = (await selection.perform(revision, selectionDraft, () => state.api.createSet({ title: '重新分組', category: 'instrument', paths: [...selectionDraft.paths] }, revision)))?.item;
  assert.ok(created);
  assert.equal(created.title, '重新分組');
  assert.equal(created.state, 'confirmed');
  assert.deepEqual(created.members, selected);
  assert.equal(selection.snapshot().draft, null);
  assert.equal((await mock.set(receiver.id)).members.length, 2);
  assert.equal((await mock.asset(selected[0])).category_source, 'set');
  await assert.rejects(mock.patchSet(created.id, { title: '舊版本' }, 'stale'), { status: 409 });
  const noOp = await mock.patchSet(created.id, { title: created.title }, created.revision);
  assert.equal(noOp.revision, created.revision);
  mockControls.toggleReadOnly();
  await assert.rejects(mock.deleteSet(created.id, created.revision), { status: 403 });
  await assert.rejects(mock.decideSuggestionBatch({ action: 'dismiss', sets: ['missing'], paths: [] }, created.revision), { status: 403 });
  mockControls.toggleReadOnly();
  const dissolved = await mock.patchSet(created.id, { remove: [selected[0]] }, created.revision);
  assert.equal(dissolved.item, null);
  for (const path of selected) {
    const item = await mock.asset(path);
    assert.equal(item.set, null);
    assert.equal(item.category, created.items.find(member => member.path === path)!.category);
    assert.equal(item.category_source, 'human');
  }

  const matches = await mock.sets({ q: beacon.title });
  assert.deepEqual(matches.items.map(item => item.id), [beacon.id]);
  const path = receiver.members[1];
  selection.enter(matches.revision);
  assert.equal(await selection.perform(matches.revision, selection.snapshot().draft!, assert.fail), null);
  selection.toggle([await mock.asset(path)], 0, false);
  const next = selection.snapshot().draft!;
  const joined = (await selection.perform(matches.revision, next, () => state.api.patchSet(beacon.id, { add: [...next.paths] }, next.revision)))?.item;
  assert.ok(joined && joined.id === beacon.id);
  assert.ok(joined.members.includes(path));
  assert.equal(selection.snapshot().draft, null);
  assert.equal((await mock.asset(path)).set?.id, beacon.id);
  await assert.rejects(mock.set(receiver.id), { status: 404 });
  const candidate = similarSetSamples[0].path;
  const added = await mock.patchSet(keyArt.id, { add: [candidate] }, joined.revision);
  assert.ok(added.item?.members.includes(candidate));
  assert.deepEqual((await mock.setSimilar(keyArt.id)).items.map(({ path }) => path), similarSetSamples.slice(1).map(({ path }) => path));
  const folderSeed = similarSetSamples[1].path;
  const folderPreview = await mock.setFolder(folderSeed);
  assert.ok(folderPreview.revision, 'setFolder preview must expose catalog revision');
  if (folderPreview.items.length >= 2) {
    const stalePaths = folderPreview.items.slice(0, 2).map(item => item.path);
    const newer = await mock.createSet({ title: '先建立', paths: stalePaths }, folderPreview.revision);
    assert.ok(newer.item.id);
    await assert.rejects(
      mock.createSet({ title: '舊預覽', paths: stalePaths }, folderPreview.revision),
      { status: 409 },
    );
    await mock.undo();
  }
});

test('bulk ignore dissolves proposed groups and only dismisses matching file suggestions', async () => {
  const writes: unknown[] = [];
  const files = new Map([['loose.png', { category: null, tags: [], needs_vision: false, maturity: null, reason: '', confidence: 0, by: 'test', at: '', sha256: null }]]);
  const result = await applySuggestionBatch({ ...http,
    decideSuggestionBatch: async (input, token) => { writes.push([input, token]); return { item: { groups: 1, files: 1, skipped: [] }, revision: 'r1' }; },
  }, {
    proposals: [{ id: receiver.id, title: receiver.title, kinds: ['image'], previews: [], role: 'render', state: 'proposed', size: 3 }], files, skipped: 0,
  }, 'dismiss', 'r0');
  assert.deepEqual(writes, [[{ action: 'dismiss', sets: [receiver.id], paths: ['loose.png'] }, 'r0']]);
  assert.deepEqual(result.receipt, { groups: 1, files: 1, skipped: [] });
});

test('folder set dialog preselects every eligible member for subject and collection folders', () => {
  const owlItems = [
    { path: 'UserSpace/pic/char/White_OWL/Layer 0.png' },
    { path: 'UserSpace/pic/char/White_OWL/Layer 0 2.png' },
    { path: 'UserSpace/pic/char/White_OWL/Pasted Image.png' },
  ];
  const subject = { subject_folder: true, items: owlItems };
  assert.deepEqual([...initialFolderSetSelection(subject)], owlItems.map(item => item.path));
  const portraitItems = [
    { path: 'design/portraits/portrait-hydrographer.png' },
    { path: 'design/portraits/portrait-technician.png' },
    { path: 'design/portraits/portrait-inspector.png' },
  ];
  const collection = { subject_folder: false, items: portraitItems };
  assert.deepEqual([...initialFolderSetSelection(collection)], portraitItems.map(item => item.path));
  assert.deepEqual([...initialFolderSetSelection({ items: [] })], []);
});
