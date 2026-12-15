import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DocSummary, Orphan, PlannedItem, Suggestion, TaxNode, UnitSummary, UnitType, ZoneSummary } from '@contract';
import { api } from '../src/api/mock';
import { filteredPlans, galleryRequest, readQuery } from '../src/features/assets/galleryQuery';
import { directorySections, readDocLocation, shelfKey, shelfSection } from '../src/features/docs/groups';
import { parseHash } from '../src/routes';
import { assetQueryFromSavedParams, countMatchingDocs, countMatchingOrphans, countMatchingPlans, createSavedViewsStore,
  findMatchingSavedView, hasSavableFilters, normalizeSavedParams, savedDocShelfLabel, savedViewHref, suggestSavedViewName, summarizeSavedView } from '../src/shared/savedViews';
import type { SavedView } from '../src/shared/savedViews';

const date = '2026-01-01T00:00:00.000Z';
const view = (params: Record<string, string>, target: SavedView['target'] = 'assets'): SavedView =>
  ({ id: 'initial', name: '待查', target, params, created_at: date });

test('normalization removes transients and defaults and canonically sorts filter values', () => {
  const input = new URLSearchParams({ q: '  海岸  ', status: 'in_review, approved,in_review', kind: 'video,image',
    path: 'assets/wave.png', set: 'abc', preview: '1', plan: 'planned-item', heading: 'title', sets: 'collapse', sort: '-mtime', tag: ' ' });
  assert.deepEqual(normalizeSavedParams('assets', input), { q: '海岸', kind: 'image,video', status: 'approved,in_review' });
  assert.deepEqual(normalizeSavedParams('docs', { maturity: 'none', shelf: 'category%3Aguide/category%3Aguide%2Fsub', archived: '1' }),
    { maturity: 'none', shelf: 'category%3Aguide/category%3Aguide%2Fsub' });
  assert.equal(hasSavableFilters('assets', { sets: 'collapse', sort: '-mtime', set: 'abc' }), false);
  assert.equal(hasSavableFilters('assets', { cleanup: 'to_clean' }), false);
  assert.deepEqual(normalizeSavedParams('assets', { cleanup: 'to_clean', kind: 'image' }), { kind: 'image' });
  assert.equal(assetQueryFromSavedParams({ cleanup: 'to_clean' }).cleanup, undefined);
  assert.equal(savedViewHref(view({ cleanup: 'to_clean', kind: 'image' })), '#/assets?kind=image&view=initial');
  assert.equal(hasSavableFilters('assets', { sets: 'files' }), true);
  assert.equal(hasSavableFilters('assets', { sort: 'mtime' }), true);
  assert.equal(hasSavableFilters('assets', { archived: '1' }), true);
  assert.equal(hasSavableFilters('docs', { path: 'x.md' }), false);
  assert.equal(hasSavableFilters('docs', { shelf: 'uncategorized' }), true);
});

test('matching ignores order and drawer state without conflating separate targets and filters', () => {
  const saved = view({ kind: 'image,video', status: 'in_review' });
  assert.equal(findMatchingSavedView([saved], 'assets', { status: 'in_review', kind: ' video,image ', path: 'open.png', sets: 'collapse' }), saved);
  assert.equal(findMatchingSavedView([saved], 'assets', { status: 'in_review', kind: 'video,image', sets: 'files' }), undefined);
  assert.equal(findMatchingSavedView([saved], 'docs', { maturity: 'discussing' }), undefined);
  assert.equal(savedViewHref(saved), '#/assets?kind=image%2Cvideo&status=in_review&view=initial');
  assert.equal(savedViewHref(view({ shelf: 'category%3Aguide/category%3Aguide%2Fsub' }, 'docs')), '#/docs?shelf=category%253Aguide%2Fcategory%253Aguide%252Fsub&view=initial');
});

test('suggested titles and summaries use calm localized filter labels', () => {
  const params = { category: 'characters', status: 'in_review', zone: 'art', sets: 'files' };
  const labels = { category: (id: string) => id === 'characters' ? '角色' : id, zone: () => '美術典藏', shelf: () => '研究方法' };
  assert.equal(suggestSavedViewName('assets', params, labels), '角色 · 待審');
  assert.equal(summarizeSavedView(view(params), labels), '角色 · 待審 · 美術典藏 · 展開單檔');
  assert.equal(suggestSavedViewName('assets', { suggested: '1' }), '待確認建議');
  assert.equal(suggestSavedViewName('docs', { maturity: 'discussing' }), '討論中文件');
  assert.equal(summarizeSavedView(view({ shelf: 'category%3Amethods', maturity: 'discussing' }, 'docs'), labels), '研究方法 · 討論中');
  assert.ok(suggestSavedViewName('assets', { q: '查'.repeat(200) }).length <= 80);
  assert.equal(summarizeSavedView(view({ status: 'planned,draft' }), { planned: '交付清單' }), '草稿、交付清單');
  assert.equal(summarizeSavedView(view({ status: 'planned,draft' }), { planned: null }), '草稿');
});

const plan: PlannedItem = { id: 'plan', title: '海岸角色', target_path: 'art/characters/coast.png', category: 'characters/coast',
  used_in_hint: '', prompt_brief: '', priority: 'normal', status: 'planned', note: '', created_at: date, updated_at: date, fulfilled: false };
const zone: ZoneSummary = { id: 'art', label: '美術', paths: ['art'], role: 'production', agent_policy: 'write_here', description: '', inferred: false,
  files: 0, bytes: 0, kinds: { image: 0, model: 0, video: 0, audio: 0, doc: 0, code: 0, data: 0, other: 0 }, recent_files: 0, review_todo: 0, cover: null };

test('asset count filters track gallery defaults, archive visibility, single files and plans', () => {
  const filters = new URLSearchParams({ q: ' 海岸 ', category: 'characters', zone: 'art', kind: 'image', status: 'planned', sets: 'files' });
  const query = assetQueryFromSavedParams(filters);
  assert.deepEqual(query, galleryRequest(readQuery(filters), false));
  assert.deepEqual(assetQueryFromSavedParams(filters, false),
    galleryRequest(readQuery(new URLSearchParams('q=海岸&category=characters&zone=art&kind=image&sets=files')), false, false));
  const items = [plan, { ...plan, target_path: 'art/coast.glb' }, { ...plan, target_path: 'outside/coast.png' }];
  assert.equal(countMatchingPlans(items, query, [zone]), filteredPlans(items, query, [zone]).length);
  assert.equal(countMatchingPlans(items, query, [zone]), 1);
  assert.equal(countMatchingPlans(items, { ...query, ref: ['orphan'] }, [zone]), 0);
  assert.equal(assetQueryFromSavedParams({}).sets, 'collapse');
  assert.equal(assetQueryFromSavedParams({}).status?.includes('archived'), false);
  assert.deepEqual(assetQueryFromSavedParams({ archived: '1' }).status, []);
  assert.deepEqual(assetQueryFromSavedParams({ archived: '1', status: 'in_review' }).status, ['in_review']);
  assert.equal(countMatchingPlans([{ ...plan, status: 'approved' }], assetQueryFromSavedParams({ status: 'approved' }), [zone]), 1);
});

test('legacy recursive categories stay distinct from direct views in links, counts and plans', () => {
  const old = view({ category: 'characters' });
  const current = view({ category: 'characters', descendants: '0' });
  const plans = [plan, { ...plan, category: 'characters' }];
  for (const [saved, count] of [[old, 2], [current, 1]] as const) {
    const params = parseHash(savedViewHref(saved)).params;
    assert.equal(findMatchingSavedView([old, current], 'assets', params), saved);
    const query = assetQueryFromSavedParams(saved.params);
    assert.deepEqual(query, galleryRequest(readQuery(params), false));
    assert.equal(countMatchingPlans(plans, query, []), count);
    assert.equal(filteredPlans(plans, query, []).length, count);
  }
  assert.equal(findMatchingSavedView([old], 'assets', { ...current.params, descendants: '1' }), old);
  assert.equal(summarizeSavedView(current), 'characters · 僅此分類');
  assert.deepEqual(normalizeSavedParams('assets', { ...current.params, q: 'test' }), { ...old.params, q: 'test' });
  assert.equal(hasSavableFilters('assets', { descendants: '0' }), false);
});

test('orphan count groups by evidence and uses matching members rather than the cover', () => {
  const orphan = (path: string, via_dir = 0, ephemeral_refs = 0): Orphan =>
    ({ path, via_dir, ephemeral_refs, size: 100, kind: 'image', zone: null, role: null, noise: false });
  const orphans = [orphan('a.png'), orphan('b.png'), orphan('folder.png', 1), orphan('draft.png', 0, 1), orphan('not-in-filter.png')];
  const members = [{ path: 'a.png', set: 'one' }, { path: 'b.png', set: 'one' }, { path: 'cover.png', set: 'one' },
    { path: 'folder.png', set: null }, { path: 'draft.png', set: 'two' }];
  assert.equal(countMatchingOrphans(members, orphans, 'silent', true), 1);
  assert.equal(countMatchingOrphans(members, orphans, 'silent', false), 2);
  assert.equal(countMatchingOrphans(members, orphans, 'indirect', true), 2);
  assert.equal(countMatchingOrphans(members, orphans, 'silent', true, [{ path: 'a-cover-outside-query.png', set: 'one' }]), 1);
  assert.equal(countMatchingOrphans(members, orphans, 'silent', true, [{ path: 'draft.png', set: 'two' }]), 0);
});

const taxNode = (id: string, label: string, children: TaxNode[] = []): TaxNode =>
  ({ id, label, children, count: 99, suggested: 0, note: '', oversized: false, cover: null, previews: [] });
const doc = (path: string, patch: Partial<DocSummary> = {}): DocSummary => ({ path, title: path, excerpt: '', maturity: null, maturity_source: null,
  category: null, category_source: null, category_unknown: false, unit: null, suggestion: null, zone: null, size: 4, mtime: date,
  headings: 0, outbound: 0, broken: 0, ...patch });

test('document filters retain the established category, unit, removed and maturity populations', () => {
  const taxonomy = [taxNode('guide', '指引', [taxNode('guide/sub', '分冊')])];
  const unit: UnitSummary = { type: 'research', id: 'research/六月 & 七月', title: '場勘', status: null, status_label: null,
    group: 'other', docs: 1, media: 0, files: 1, bytes: 4, mtime: date };
  const types: UnitType[] = [{ id: 'research', label: '研究', groups: [{ id: 'other', label: '其他', units: [unit] }] },
    { id: 'notes', label: '筆記', groups: [{ id: 'other', label: '其他', units: [{ ...unit, type: 'notes' }] }] }];
  const suggestion: Suggestion = { category: 'guide/sub', tags: [], maturity: 'discussing', needs_vision: false, reason: '', confidence: 1, by: '', at: date, sha256: null };
  const docs = [doc('guide.md', { category: 'guide' }), doc('sub.md', { category: 'guide/sub', maturity: 'settled' }),
    doc('pending.md', { suggestion }), doc('old.md', { category: 'guide/old' }), doc('unit.md', { unit, category: 'guide/sub', maturity: 'discussing' }),
    doc('other.md', { unit: { ...unit, type: 'notes' }, maturity: 'archived' }), doc('missing-unit.md', { unit: { ...unit, id: 'missing' } })];
  const cases: [string[], string | undefined, string[]][] = [
    [[], undefined, docs.map(d => d.path)], [['category:guide'], '指引', ['guide.md', 'sub.md']],
    [['category:guide', 'category:guide/sub'], '分冊', ['sub.md']], [['uncategorized'], '未分類', ['pending.md']],
    [['removed'], '已移除的類別', ['old.md']], [['removed', 'guide/old'], 'guide/old', ['old.md']],
    [['type:research'], '研究', ['unit.md']], [['type:research', 'other'], '其他', ['unit.md']],
    [['type:research', 'other', unit.id], '場勘', ['unit.md']], [['type:notes', 'other', unit.id], '場勘', ['other.md']],
    [['type:research', 'other', 'missing'], undefined, []], [['missing'], undefined, []],
  ];
  for (const [parts, label, paths] of cases) {
    const shelf = parts.reduce(shelfKey, '');
    assert.equal(savedDocShelfLabel(shelf, taxonomy, types), label);
    for (const maturity of ['', 'discussing', 'settled', 'archived', 'none']) {
      const expected = docs.filter(d => paths.includes(d.path) && (!maturity || maturity === (d.maturity ?? 'none')));
      assert.equal(countMatchingDocs(docs, { shelf, maturity }, taxonomy, types), expected.length);
    }
  }
});

test('an existing suggested-category saved URL opens exactly the batch counted in the overview', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  t.mock.timers.tick(1100);
  const [index, { docs }, taxonomy, { types }] = await Promise.all([api.docShelves(), api.docs(), api.taxonomy(), api.units()]);
  const [id] = Object.keys(index.suggestions);
  assert.ok(id);
  const saved = view({ shelf: `uncategorized/${encodeURIComponent(`suggested:${id}`)}`, maturity: 'none' }, 'docs');
  const location = readDocLocation(parseHash(savedViewHref(saved)).params);
  const selected = shelfSection(directorySections(index, types), location.shelf);
  assert.deepEqual(selected?.scope, { scope: 'suggested', id });
  assert.equal(savedDocShelfLabel(location.shelf, taxonomy.docs, types), selected?.label);
  const page = await api.docPage({ ...selected!.scope!, maturity: location.maturity! });
  assert.ok(page.total > 0);
  assert.equal(countMatchingDocs(docs, saved.params, taxonomy.docs, types), page.total);
  assert.equal(page.docs.length, page.total);
  assert.deepEqual((await api.docSuggestionPaths(id, location.maturity!)).paths, page.docs.map(d => d.path));
});

function localHost() {
  const data = new Map<string, string>();
  const listeners = new Set<(event: StorageEvent) => void>();
  const localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
  return { localStorage,
    addEventListener: (_type: 'storage', listener: (event: StorageEvent) => void) => { listeners.add(listener); },
    removeEventListener: (_type: 'storage', listener: (event: StorageEvent) => void) => { listeners.delete(listener); },
    dispatch(key: string | null, newValue: string | null) {
      if (key === null) data.clear();
      else if (newValue === null) data.delete(key);
      else data.set(key, newValue);
      listeners.forEach(listener => listener({ key, newValue, storageArea: localStorage } as StorageEvent));
    },
  };
}

test('old saved filters ignore the retired cleanup parameter without losing other views', () => {
  const browser = localHost();
  browser.localStorage.setItem('repograph.views.v1:/work/a', JSON.stringify([view({ cleanup: 'to_clean', kind: 'image' })]));
  const store = createSavedViewsStore('/work/a', browser);
  assert.deepEqual(store.snapshot()[0].params, { kind: 'image' });
});

test('local work lists save, rename, delete and restore original order with immediate shared updates', async () => {
  const browser = localHost();
  const store = createSavedViewsStore('/work/a', browser);
  const empty = createSavedViewsStore('/work/b', browser);
  const seen: string[][] = [];
  const unsubscribe = store.subscribe(() => seen.push(store.snapshot().map(v => v.name)));
  const first = await store.saveView('assets', { status: 'in_review' }, ' 待審 ');
  const second = await store.saveView('docs', { maturity: 'discussing' }, '討論中');
  await store.saveView('assets', { sets: 'files' }, '單檔');
  await store.renameView(second.id, ' 研究筆記 ');
  const removed = await store.deleteView(second.id);
  assert.ok(removed);
  assert.equal(removed.view.created_at, second.created_at);
  assert.equal(removed.index, 1);
  await store.restoreView(removed);
  assert.deepEqual(seen.at(-2), ['待審', '單檔']);
  assert.deepEqual(seen.at(-1), ['待審', '研究筆記', '單檔']);
  assert.deepEqual(createSavedViewsStore('/work/a', browser).snapshot(), store.snapshot());
  assert.deepEqual(empty.snapshot(), []);
  await assert.rejects(() => store.saveView('assets', { q: 'x' }, ' '), /輸入/);
  await assert.rejects(() => store.renameView(first.id, '名'.repeat(81)), /80/);
  unsubscribe();
  for (const item of [...store.snapshot()]) await store.deleteView(item.id);
  assert.equal(browser.localStorage.getItem('repograph.views.v1:/work/a'), null);
});

test('browser tabs serialize work-list writes against latest storage instead of overwriting each other', async () => {
  const browser = localHost();
  let lockChain = Promise.resolve();
  const locks = {
    request<T>(_name: string, fn: () => Promise<T> | T): Promise<T> {
      const run = lockChain.then(() => fn());
      lockChain = run.then(() => undefined, () => undefined);
      return run;
    },
  };
  const host = { ...browser, navigator: { locks } };
  const tabA = createSavedViewsStore('/work/a', host);
  const tabB = createSavedViewsStore('/work/a', host);
  await Promise.all([
    tabA.saveView('assets', { status: 'in_review' }, '清單 A'),
    tabB.saveView('docs', { maturity: 'discussing' }, '清單 B'),
  ]);
  const persisted = createSavedViewsStore('/work/a', host).snapshot();
  assert.deepEqual(persisted.map(v => v.name), ['清單 A', '清單 B']);
});

test('browser changes propagate across tabs for the same root and reject malformed storage', () => {
  const browser = localHost();
  const key = 'repograph.views.v1:/work/a';
  browser.localStorage.setItem(key, '{nope');
  const store = createSavedViewsStore('/work/a', browser);
  assert.deepEqual(store.snapshot(), []);
  let changes = 0;
  const unsubscribe = store.subscribe(() => { changes++; });
  const saved = view({ status: 'in_review' });
  browser.dispatch('repograph.views.v1:/work/b', JSON.stringify([saved]));
  assert.equal(changes, 0);
  browser.dispatch(key, JSON.stringify([saved]));
  assert.deepEqual(store.snapshot(), [saved]);
  browser.dispatch(key, JSON.stringify([view({ path: 'invalid' })]));
  assert.deepEqual(store.snapshot(), []);
  browser.dispatch(key, JSON.stringify([saved]));
  browser.dispatch(null, null);
  assert.deepEqual(store.snapshot(), []);
  unsubscribe();
  browser.dispatch(key, JSON.stringify([saved]));
  const resubscribe = store.subscribe(() => {});
  assert.deepEqual(store.snapshot(), [saved]);
  resubscribe();
});

test('Electron confirms disk writes, surfaces errors, refreshes live state, and ignores browser storage', async () => {
  const browser = localHost();
  const key = 'repograph.views.v1:/work/a';
  const desktop = view({ status: 'planned' });
  browser.localStorage.setItem(key, JSON.stringify([view({ status: 'rejected' })]));
  let backend: SavedView[] = [desktop];
  let failNext = false;
  let reads = 0;
  const bridge = {
    read: () => { reads++; return [desktop]; },
    refresh: async () => [...backend],
    mutate: async (op: Parameters<NonNullable<Window['repographProjectViews']>['mutate']>[0]) => {
      if (failNext) return { ok: false, error: '無法將篩選條件寫入本機設定檔' };
      if (op.kind === 'save') backend = [...backend, op.view];
      else if (op.kind === 'rename') backend = backend.map(v => v.id === op.id ? { ...v, name: op.name } : v);
      else if (op.kind === 'delete') {
        const index = backend.findIndex(v => v.id === op.id);
        const removed = index === -1 ? null : { view: backend[index], index };
        backend = backend.filter((_, i) => i !== index);
        return { ok: true, views: [...backend], removed };
      } else if (op.kind === 'restore') {
        const next = [...backend];
        next.splice(op.index, 0, op.view);
        backend = next;
      }
      return { ok: true, views: [...backend] };
    },
  };
  const store = createSavedViewsStore('/work/a', { ...browser, repographProjectViews: bridge });
  const otherDesktop = createSavedViewsStore('/work/b', { ...browser, repographProjectViews: { ...bridge, read: () => [], refresh: async () => [] } });
  const stop = store.subscribe(() => {});
  assert.deepEqual(store.snapshot(), [desktop]);
  await store.renameView(desktop.id, '改名');
  await store.saveView('docs', { maturity: 'none' }, '未判定');
  browser.dispatch(key, JSON.stringify([view({ status: 'in_review' })]));
  assert.deepEqual(store.snapshot().map(v => v.name), ['改名', '未判定']);
  assert.deepEqual(otherDesktop.snapshot(), []);
  assert.equal(reads, 1);
  failNext = true;
  await assert.rejects(() => store.saveView('assets', { status: 'draft' }, '失敗清單'), /寫入本機設定檔/);
  assert.deepEqual(store.snapshot().map(v => v.name), ['改名', '未判定']);
  assert.deepEqual(createSavedViewsStore('/work/a', browser).snapshot(), [view({ status: 'in_review' })]);
  stop();
});
