const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { runInNewContext } = require('node:vm');
const test = require('node:test');
require('../i18n.cjs').setLocale('zh-TW');

function electronModule(file, electron, process) {
  const path = require.resolve(file), load = createRequire(path), module = { exports: {} };
  runInNewContext(readFileSync(path, 'utf8'), { URL, module, process, require: id => id === 'electron' ? electron : load(id) }, { filename: path });
  return module.exports;
}

test('only the active writable project main frame may pick a path, and an old project never receives the selection', async () => {
  const origin = 'http://127.0.0.1:43143';
  const mainFrame = { url: `${origin}/#/settings` }, sender = { mainFrame };
  const page = { profile: { read_only: false }, server: { alive: true, origin }, page: { view: { webContents: sender } } };
  const event = { sender, senderFrame: mainFrame };
  let active = page, reply;
  const win = {}, requested = [];
  const { choosePath } = electronModule('../main.cjs', {
    app: { requestSingleInstanceLock: () => false, quit() {} },
    dialog: { showOpenDialog(parent, options) { assert.equal(parent, win); requested.push(Array.from(options.properties)); return new Promise(resolve => { reply = resolve; }); } },
  }, { env: {}, argv: [], cwd: () => '/tmp' });
  const choose = (who = event, kind = 'plugin') => choosePath(who, () => active, win, kind);
  await assert.rejects(choose({ sender, senderFrame: { ...mainFrame } }), /目前/);
  await assert.rejects(choose({ sender: { mainFrame }, senderFrame: mainFrame }), /目前/);
  mainFrame.url = 'https://example.invalid/'; await assert.rejects(choose(), /目前/); mainFrame.url = origin;
  page.profile.read_only = true; await assert.rejects(choose(), /目前/); page.profile.read_only = false;
  active = null; await assert.rejects(choose(), /目前/); active = page;
  for (const kind of ['toString', '../etc', 1, null]) await assert.rejects(choose(event, kind), /不支援/);
  assert.equal(requested.length, 0);
  const success = choose(); reply({ canceled: false, filePaths: ['/chosen', '/ignored'] }); assert.equal(await success, '/chosen');
  const cancel = choose(event, 'folder'); reply({ canceled: true, filePaths: [] }); assert.equal(await cancel, null);
  const program = choose(event, 'program'); reply({ canceled: false, filePaths: ['/usr/bin/tool'] }); assert.equal(await program, '/usr/bin/tool');
  const changed = choose(); active = { ...page }; reply({ canceled: false, filePaths: ['/old'] }); assert.equal(await changed, null);
  assert.deepEqual(requested, [['openDirectory'], ['openDirectory'], ['openFile'], ['openDirectory']]);
});

test('the path picker bridge forwards only the kind and is not exposed to subframes or the launcher', async () => {
  const invoke = [], exposed = new Map();
  const boot = (isMainFrame, bootstrap) => {
    exposed.clear();
    electronModule('../preload.cjs', {
      contextBridge: { exposeInMainWorld: (name, value) => exposed.set(name, value), executeInMainWorld() {} },
      ipcRenderer: { sendSync: () => bootstrap, invoke: (...args) => { invoke.push(args); return Promise.resolve(null); } },
    }, { isMainFrame });
  };
  for (const [main, data] of [[false, { prefs: {} }], [true, { launcher: true }], [true, null]]) {
    boot(main, data); assert.equal(exposed.has('repographPickPath'), false);
  }
  boot(true, { prefs: {} });
  assert.equal(await exposed.get('repographPickPath')('program', '/ignored', 'readFile'), null);
  assert.deepEqual(invoke, [['project:pick-path', 'program']]);
});
