const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProjectStore, normalizeTarget } = require('../projects.cjs');
const { switchProject } = require('../switch.cjs');
const { stopAllServers } = require('../server.cjs');

// Exercise the same transaction as the desktop, using real index, catalog and child processes.
// The main-process view callbacks are the only part that needs a graphical display in production.
test('a broken catalog or a cancelled candidate never replaces the working page, server or recent project', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repograph-switch-'));
  process.env.XDG_CACHE_HOME = path.join(dir, 'cache');
  t.after(async () => { await stopAllServers(); fs.rmSync(dir, { recursive: true, force: true }); });
  const binary = path.join(__dirname, '../../target/debug/repograph');
  const store = new ProjectStore(path.join(dir, 'config/repograph/desktop-state.json'));
  const good = path.join(dir, 'good'), next = path.join(dir, 'next');
  fs.mkdirSync(good); fs.mkdirSync(next);
  const catalog = path.join(dir, 'broken.json');
  fs.writeFileSync(catalog, 'not a catalog');
  let active;
  async function open(target, controller = new AbortController(), onLoad = () => {}) {
    await switchProject({ binary, target: normalizeTarget(target), store, previous: active, signal: controller.signal,
      loadPage: async (server, profile) => {
        const response = await fetch(`${server.origin}/${profile.last_hash}`);
        assert.equal(response.status, 200);
        await response.body.cancel();
        onLoad();
        return { closed: false, close() { this.closed = true; } };
      },
      present: next => { active = next; },
    });
  }
  await open({ root: good, read_only: true });
  const old = active, snapshot = fs.readFileSync(store.file, 'utf8');
  for (const read_only of [true, false]) {
    await assert.rejects(open({ root: next, catalog, read_only }), /清冊.*parse catalog/);
    assert.equal(active, old);
    assert.equal(old.page.closed, false);
    assert.equal(old.server.alive, true);
    assert.equal((await (await fetch(old.server.origin + '/api/meta')).json()).repo_root, good);
    assert.equal(fs.readFileSync(store.file, 'utf8'), snapshot);
  }
  const abort = new AbortController();
  await assert.rejects(open({ root: next, read_only: true }, abort, () => abort.abort()), { name: 'AbortError' });
  assert.equal(active, old);
  assert.equal(fs.readFileSync(store.file, 'utf8'), snapshot);
  assert.equal(old.page.closed, false);
  await open({ root: next, read_only: true });
  assert.equal(old.server.alive, false);
  assert.equal(old.page.closed, true);
  assert.equal(active.profile.root, next);
  assert.deepEqual(store.state.recent.map(p => p.root), [next, good]);
});
