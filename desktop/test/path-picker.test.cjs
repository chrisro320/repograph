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

test('only the active main frame may copy, including in a read-only project', async () => {
  const origin = 'http://127.0.0.1:43143';
  const senderFrame = { url: `${origin}/#/assets` }, sender = { mainFrame: senderFrame };
  const event = { sender, senderFrame };
  const page = { profile: { read_only: true }, server: { alive: true, origin }, page: { view: { webContents: sender } } };
  let active = page;
  const writes = [];
  const clipboard = { writeText: text => writes.push(text), readText: () => writes.at(-1) };
  const { projectClipboard } = electronModule('../main.cjs', {
    app: { requestSingleInstanceLock: () => false, quit() {} }, clipboard,
  }, { env: {}, argv: [], cwd: () => '/tmp', platform: 'linux' });
  const copy = projectClipboard(() => active, work => Promise.resolve().then(work));
  const paths = ' 檔案 #.png\nfolder/a b.png ';
  assert.equal(await copy(event, 'text', paths), true);
  assert.equal(await copy({ sender, senderFrame: { ...senderFrame } }, 'text', paths), false);
  assert.equal(await copy({ sender: { mainFrame: senderFrame }, senderFrame }, 'text', paths), false);
  for (const url of ['https://example.invalid', `${origin}/api/file?path=foo`, `${origin}0/`]) {
    senderFrame.url = url;
    assert.equal(await copy(event, 'text', paths), false);
  }
  senderFrame.url = origin;
  page.server.alive = false;
  assert.equal(await copy(event, 'text', paths), false);
  page.server.alive = true;
  for (const text of ['', null, 123, ['f'], '\0', '\ud800', 'x'.repeat(8 * 1024 * 1024 + 1)]) {
    assert.equal(await copy(event, 'text', text), false);
  }
  const stale = copy(event, 'text', 'stale');
  active = { ...page };
  assert.equal(await stale, false);
  const older = copy(event, 'text', 'older');
  assert.equal(await copy(event, 'text', 'newer'), true);
  assert.equal(await older, false);
  assert.deepEqual(writes, [paths, 'newer']);
  clipboard.writeText = () => {};
  assert.equal(await copy(event, 'text', 'lost'), false);
  clipboard.writeText = () => { throw new Error('denied'); };
  assert.equal(await copy(event, 'text', 'denied'), false);
});

test('only the active project main frame may write sanitized clipboard data, never read it', () => {
  const origin = 'http://127.0.0.1:43143';
  const sender = { mainFrame: { url: `${origin}/#/assets` } };
  const page = { server: { alive: true, origin }, page: { view: { webContents: sender } } };
  const { allowClipboardWrite } = electronModule('../main.cjs', {
    app: { requestSingleInstanceLock: () => false, quit() {} },
  }, { env: {}, argv: [], cwd: () => '/tmp', platform: 'linux' });
  const details = { isMainFrame: true, requestingUrl: sender.mainFrame.url };
  const write = 'clipboard-sanitized-write';
  assert.equal(allowClipboardWrite(page, sender, write, details), true);
  assert.equal(allowClipboardWrite(null, sender, write, details), false);
  assert.equal(allowClipboardWrite(page, { ...sender }, write, details), false);
  assert.equal(allowClipboardWrite(page, sender, 'clipboard-read', details), false);
  assert.equal(allowClipboardWrite(page, sender, 'media', details), false);
  assert.equal(allowClipboardWrite(page, sender, write, { ...details, isMainFrame: false }), false);
  assert.equal(allowClipboardWrite(page, sender, write, { ...details, requestingUrl: `${origin}/api/file?path=clip` }), false);
  sender.mainFrame.url = 'https://example.invalid';
  assert.equal(allowClipboardWrite(page, sender, write, details), false);
});

test('picker and clipboard bridges forward fixed operations only from project main frames', async () => {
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
    assert.equal(exposed.has('repographDesktop'), false);
  }
  boot(true, { prefs: {} });
  assert.equal(exposed.get('repographDesktop').copyFiles, undefined);
  boot(true, { prefs: {}, clipboard: true });
  assert.equal(await exposed.get('repographPickPath')('program', '/ignored', 'readFile'), null);
  await exposed.get('repographDesktop').copyFiles(['a.png', 'b.png'], '/ignored');
  await exposed.get('repographDesktop').copyText('a.png', '/ignored');
  assert.deepEqual(invoke, [['project:pick-path', 'program'], ['project:copy', 'files', ['a.png', 'b.png']], ['project:copy', 'text', 'a.png']]);
});

test('the native context menu is restricted to text selection and permitted editing commands', () => {
  const { editMenu } = electronModule('../main.cjs', {
    app: { requestSingleInstanceLock: () => false, quit() {} },
  }, { env: {}, argv: [], cwd: () => '/tmp' });
  const editFlags = { canCopy: true, canCut: false, canPaste: true, canUndo: false, canRedo: false, canDelete: false, canSelectAll: true };
  assert.equal(editMenu({ editFlags, selectionText: '' }).length, 0);
  assert.equal(editMenu({ editFlags: { canCopy: false }, selectionText: 'private' }).length, 0);
  const selection = editMenu({ editFlags, selectionText: 'example' });
  assert.deepEqual(Array.from(selection, item => item.role), ['copy']);
  assert.equal(selection[0].label, '複製');
  const editing = Array.from(editMenu({ editFlags, isEditable: true }));
  assert.deepEqual(editing.map(item => item.role ?? item.type), ['undo', 'redo', 'separator', 'cut', 'copy', 'paste', 'delete', 'separator', 'selectAll']);
  assert.deepEqual(editing.filter(item => item.enabled).map(item => item.role), ['copy', 'paste', 'selectAll']);
});

test('opening the verified project in a browser returns the system launcher result', async () => {
  const urls = [];
  const shell = { openExternal: async url => { urls.push(url); } };
  const { openInBrowser } = electronModule('../main.cjs', {
    app: { requestSingleInstanceLock: () => false, quit() {} }, shell,
  }, { env: {}, argv: [], cwd: () => '/tmp' });
  const page = { server: { origin: 'http://127.0.0.1:43143' }, profile: { last_hash: '#/assets?quick=test.png' } };
  assert.equal(await openInBrowser(page), undefined);
  assert.deepEqual(urls, ['http://127.0.0.1:43143/#/assets?quick=test.png']);
  shell.openExternal = async () => { throw new Error('no browser'); };
  await assert.rejects(openInBrowser(page), /no browser/);
});
