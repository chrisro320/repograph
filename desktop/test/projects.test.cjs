const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProjectStore, normalizeTarget, parseCommand, availability, routeHash } = require('../projects.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repograph-desktop-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, file: path.join(root, 'config/repograph/desktop-state.json') };
}

test('second-instance arguments use the invoking directory and preserve read-only', () => {
  const cmd = parseCommand(['game', '--read-only', '--config', '../preset.toml', '--catalog=data/catalog.json', '--judge', 'tool'], '/work');
  assert.deepEqual(cmd.target, { root: '/work/game', config: '/preset.toml', catalog: '/work/data/catalog.json', read_only: true, judge: 'tool' });
  assert.equal(parseCommand(['--read-only'], '/work').read_only, true);
  assert.throws(() => parseCommand(['--catalog', './catalog.json'], '/work'), /專案資料夾/);
  assert.deepEqual(parseCommand(['--launcher'], '/work'), { launcher: true });
});

test('legacy profiles keep hashes, flags and separate writable/read-only entries', t => {
  const { root, file } = fixture(t);
  const original = { id: 'old-id', root, name: 'Game', read_only: false, last_hash: '#/assets', last_opened_at: '2026-01-01', catalog_existed: false };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 0, last_project_id: original.id, recent: [original], prefs: { 'repograph.theme': 'paper' } }));
  const store = new ProjectStore(file);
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

test('missing known catalogs are offline; relocating preserves identity only after success', t => {
  const { root, file } = fixture(t);
  const store = new ProjectStore(file);
  const catalog = path.join(root, 'catalog.json');
  const target = normalizeTarget({ root, catalog });
  assert.deepEqual(availability(target), []); // A new catalog need not exist yet.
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
