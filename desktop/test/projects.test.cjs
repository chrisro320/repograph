const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProjectStore, normalizeTarget, parseCommand, availability, routeHash, defaultCatalog } = require('../projects.cjs');
require('../i18n.cjs').setLocale('zh-TW');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repograph-desktop-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, file: path.join(root, 'config/repograph/desktop-state.json') };
}

test('desktop writes keep projects added by the web server and reuse entries saved with null fields', t => {
  const { root, file } = fixture(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, recent: [{ id: 'web', name: 'Web', root, config: null, catalog: null, read_only: false }], prefs: {} }));
  const store = new ProjectStore(file);
  const shared = JSON.parse(fs.readFileSync(file, 'utf8'));
  shared.recent.push({ id: 'added-by-server', name: 'Other', root: path.join(root, 'other'), pinned: true });
  fs.writeFileSync(file, JSON.stringify(shared));
  store.setPref('repograph.theme', 'stone');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.recent.map(p => p.id), ['web', 'added-by-server']);
  assert.equal(saved.recent[1].pinned, true);
  assert.equal(saved.prefs['repograph.theme'], 'stone');
  assert.equal(store.profile(normalizeTarget({ root }), 'Web').id, 'web');
  const removed = store.remove('added-by-server');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).recent.map(p => p.id), ['web']);
  store.restore(removed.entry, removed.index);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).recent.map(p => p.id), ['web', 'added-by-server']);
});

test('default catalogs live outside the project and match the server naming', () => {
  const data = '/data/repograph';
  assert.equal(defaultCatalog('/work/openwhispr-1.12', [], data), '/data/repograph/openwhispr-1-12/catalog.json');
  const taken = [{ root: '/elsewhere/Game', catalog: '/data/repograph/game/catalog.json' }];
  assert.equal(defaultCatalog('/work/game', taken, data), '/data/repograph/game-75ff269b/catalog.json');
  assert.equal(defaultCatalog('/elsewhere/Game', taken, data), '/data/repograph/game/catalog.json');
  assert.equal(defaultCatalog('/work/潮汐圖', [], data), '/data/repograph/project-4e9649cf/catalog.json');
});

test('second-instance arguments use the invoking directory and preserve read-only', () => {
  const cmd = parseCommand(['game', '--read-only', '--config', '../preset.toml', '--catalog=data/catalog.json', '--judge', 'tool'], '/work');
  assert.deepEqual(cmd.target, { root: '/work/game', config: '/preset.toml', catalog: '/work/data/catalog.json', read_only: true, judge_plugin: 'tool' });
  assert.throws(() => parseCommand(['game', '--judge', 'node runner'], '/work'), /識別碼/);
  assert.equal(parseCommand(['--read-only'], '/work').read_only, true);
  assert.throws(() => parseCommand(['--catalog', './catalog.json'], '/work'), /專案資料夾/);
  assert.deepEqual(parseCommand(['--launcher'], '/work'), { launcher: true });
});

test('legacy profiles keep hashes, flags and separate writable/read-only entries', t => {
  const { root, file } = fixture(t);
  const original = { id: 'old-id', root, name: 'Game', read_only: false, last_hash: '#/assets', last_opened_at: '2026-01-01', catalog_existed: false };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 0, last_project_id: original.id, recent: [{ ...original, judge: 'node old-runner' }], prefs: { 'repograph.theme': 'paper' } }));
  const store = new ProjectStore(file);
  assert.equal(store.last().judge_plugin, undefined);
  const writable = store.profile(normalizeTarget(original), 'Game');
  const readonly = store.profile(normalizeTarget({ root, read_only: true }), 'Game', undefined, original.last_hash);
  store.record(readonly);
  assert.notEqual(readonly.id, original.id);
  store.record(writable);
  assert.equal(store.state.recent.length, 2);
  assert.equal(store.last().id, 'old-id');
  assert.equal(store.last().last_hash, '#/assets');
  store.setPref('repograph.theme', 'stone');
  store.setPref('repograph.navigation-width', '240');
  store.setPref('unrelated', 'x');
  store.setPref('repograph.mockReadOnly', 'true');
  store.setPref('repograph.navigation-width', null);
  assert.deepEqual(new ProjectStore(file).state.prefs, { 'repograph.theme': 'stone' });
  store.remove(writable.id);
  assert.equal(store.last().id, readonly.id);
  assert.equal(routeHash('#/assets?sets=files'), '#/assets?sets=files');
  assert.equal(routeHash('#/x\ny'), '');
  assert.equal(routeHash('https://example.org'), '');
});

test('personal tree and navigation preferences are restored by normalized project root', t => {
  const { root, file } = fixture(t);
  const first = path.join(root, 'first');
  const second = path.join(root, 'second');
  const key = 'repograph.project.tree.open';
  const open = JSON.stringify(['', 'docs', 'docs/manual']);
  const nav = 'repograph.project.navigation';
  const pinned = JSON.stringify({ assets: 'primary', tree: 'tools' });
  const store = new ProjectStore(file);
  assert.equal(store.setProjectPref(first, key, open), true);
  assert.equal(store.setProjectPref(first, nav, pinned), true);
  assert.equal(store.setProjectPref(second, key, '[]'), true);
  assert.equal(store.setProjectPref(first, key, '資'.repeat(12 * 1024)), false);
  assert.equal(store.setProjectPref(first, 'repograph.project.unknown', '[]'), false);
  const reopened = new ProjectStore(file);
  assert.deepEqual(reopened.getProjectPrefs(path.join(root, 'second/../first')), { [key]: open, [nav]: pinned });
  assert.deepEqual(reopened.getProjectPrefs(second), { [key]: '[]' });
  assert.equal(reopened.setProjectPref(first, nav, null), true);
  assert.deepEqual(new ProjectStore(file).getProjectPrefs(first), { [key]: open });
  assert.deepEqual(reopened.state.prefs, {});
});

test('missing known catalogs are offline; relocating preserves identity only after success', t => {
  const { root, file } = fixture(t);
  const store = new ProjectStore(file);
  const catalog = path.join(root, 'catalog.json');
  const target = normalizeTarget({ root, catalog });
  assert.deepEqual(availability(target), []);
  fs.writeFileSync(catalog, '{}');
  const old = store.profile(target, 'Original');
  old.last_hash = '#/docs';
  store.record(old);
  fs.unlinkSync(catalog);
  assert.equal(availability(old)[0].label, '外部清冊檔案');
  assert.equal(availability({ ...old, catalog: path.join(root, 'unmounted/catalog.json') })[0].label, '外部清冊目錄');
  const relocated = store.profile(normalizeTarget({ root, catalog: path.join(root, 'moved.json') }), 'Moved', old);
  assert.equal(new ProjectStore(file).last().catalog, catalog);
  store.record(relocated);
  assert.equal(store.last().id, old.id);
  assert.equal(store.last().last_hash, '#/docs');
  assert.equal(store.last().catalog_existed, false);
});

const view = (id, overrides = {}) => ({ id, name: '  待審素材  ', target: 'assets', params: { status: 'in_review' },
  created_at: '2026-01-01T00:00:00.000Z', ...overrides });

test('work lists survive reload and stay local to the normalized project root in read-only mode', t => {
  const { root, file } = fixture(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, recent: [], prefs: {} }));
  const store = new ProjectStore(file);
  const readonly = normalizeTarget({ root, read_only: true });
  const second = path.join(root, 'second');
  assert.deepEqual(store.getViews(readonly.root), []);
  assert.equal(store.setViews(`${readonly.root}/.`, [view('one')]), true);
  assert.equal(store.setViews(second, [view('two', { target: 'docs', params: { maturity: 'discussing' } })]), true);
  const reloaded = new ProjectStore(file);
  assert.deepEqual(reloaded.getViews(root), [view('one', { name: '待審素材' })]);
  assert.equal(reloaded.getViews(second)[0].id, 'two');
  assert.equal(fs.existsSync(path.join(root, 'catalog.json')), false);
  assert.equal(reloaded.setViews(root, []), true);
  assert.deepEqual(Object.keys(new ProjectStore(file).state.views), [second]);
});

test('direct and legacy recursive asset category filters survive reload separately', t => {
  const { root, file } = fixture(t);
  const store = new ProjectStore(file);
  const filters = [{ category: 'art' }, { category: 'art', descendants: '0' }];
  assert.equal(store.setViews(root, filters.map((params, i) => view(String(i), { params }))), true);
  assert.deepEqual(new ProjectStore(file).getViews(root).map(entry => entry.params), filters);
});

test('invalid work list writes leave the prior list unchanged', t => {
  const { root, file } = fixture(t);
  const store = new ProjectStore(file);
  store.setViews(root, [view('original')]);
  const invalid = [
    {}, [view('same'), view('same')], [view('')], [view('one', { target: 'tree' })],
    [view('one', { name: '\t待審' })], [view('one', { name: '存'.repeat(81) })],
    [view('one', { created_at: '' })], [view('one', { params: [] })], [view('one', { params: { path: 'x' } })],
    [view('one', { params: { q: '\0' } })], [view('one', { params: { q: ' ' } })], [view('one', { params: { q: 1 } })],
    [view('one', { params: { q: 'x'.repeat(1025) } })],
    Array.from({ length: 31 }, (_, i) => view(`${i}`)),
    Array.from({ length: 12 }, (_, i) => view(`${i}`, { params: { q: '審'.repeat(1024) } })),
  ];
  for (const list of invalid) assert.equal(store.setViews(root, list), false);
  assert.deepEqual(new ProjectStore(file).getViews(root), [view('original', { name: '待審素材' })]);
});

test('work list project limit evicts the least recently accessed root', t => {
  const { root, file } = fixture(t);
  const store = new ProjectStore(file);
  const project = i => path.join(root, `${i}`);
  for (let i = 0; i < 24; i++) store.setViews(project(i), [view(`${i}`)]);
  store.getViews(project(0));
  store.setViews(project(24), [view('24')]);
  const reloaded = new ProjectStore(file);
  assert.equal(Object.keys(reloaded.state.views).length, 24);
  assert.equal(reloaded.getViews(project(0))[0].id, '0');
  assert.deepEqual(reloaded.getViews(project(1)), []);
});

test('mutateViews applies operations to live state and rolls back when disk write fails', t => {
  const { root, file } = fixture(t);
  const store = new ProjectStore(file);
  const saved1 = store.mutateViews(root, { kind: 'save', view: view('first', { name: '清單一' }) });
  assert.equal(saved1.ok, true);
  const saved2 = store.mutateViews(root, { kind: 'save', view: view('second', { name: '清單二' }) });
  assert.equal(saved2.ok, true);
  assert.deepEqual(saved2.views.map(v => v.name), ['清單一', '清單二']);
  const renamed = store.mutateViews(root, { kind: 'rename', id: 'second', name: '清單二改名' });
  assert.equal(renamed.ok, true);
  assert.equal(renamed.views[1].name, '清單二改名');
  const deleted = store.mutateViews(root, { kind: 'delete', id: 'first' });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.removed?.index, 0);
  const restored = store.mutateViews(root, { kind: 'restore', view: deleted.removed.view, index: deleted.removed.index });
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.views.map(v => v.id), ['first', 'second']);
  fs.rmSync(file, { force: true });
  fs.mkdirSync(path.join(file, 'nested'), { recursive: true });
  const failed = store.mutateViews(root, { kind: 'save', view: view('third', { name: '寫入失敗' }) });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /寫入/);
  assert.deepEqual(store.getViews(root).map(v => v.id), ['first', 'second']);
});
