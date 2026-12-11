const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { platformDirs, windowOptions, menuTemplate, isShortcutInput, serverBinary } = require('../platform.cjs');
const { catalogs, resolveLocale, setLocale, getLocale, messagesFor, t } = require('../i18n.cjs');
const { serverEnvironment } = require('../server.cjs');

test('system locale is used unless an exact supported preference overrides it', () => {
  for (const tag of ['zh-Hant', 'zh-Hant-TW', 'zh-TW', 'zh-HK', 'zh-MO']) {
    assert.equal(resolveLocale(null, [tag]), 'zh-TW');
  }
  for (const tag of ['zh', 'zh-CN', 'zh-Hans', 'zh-Hans-TW', 'zh-SG']) assert.equal(resolveLocale(null, [tag]), 'zh-CN');
  for (const tag of ['en', 'en-US', 'fr', 'ja-JP', '']) assert.equal(resolveLocale(null, [tag]), 'en');
  assert.equal(resolveLocale(null, ['fr-FR', 'zh-TW']), 'zh-TW');
  assert.equal(resolveLocale(null, ['fr-FR', 'en-US', 'zh-TW']), 'en');
  assert.equal(resolveLocale(null, ['fr-FR', 'ja-JP']), 'en');
  assert.equal(resolveLocale(undefined, []), 'en');
  assert.equal(resolveLocale('zh-CN', ['zh-Hant']), 'zh-CN');
  assert.equal(resolveLocale('en', ['zh-CN']), 'en');
  assert.equal(resolveLocale('system', ['zh-HK']), 'zh-TW');
  assert.equal(resolveLocale('unsupported', ['zh-CN']), 'zh-CN');
});

test('desktop catalogs contain the same keys and placeholders, and interpolate without interpreting user text', () => {
  const keys = Object.keys(catalogs.en).sort();
  for (const locale of ['en', 'zh-CN', 'zh-TW']) {
    assert.deepEqual(Object.keys(catalogs[locale]).sort(), keys);
    for (const key of keys) {
      const text = catalogs[locale][key];
      assert.ok(typeof text === 'string' && text.length, `${locale}.${key}`);
      assert.deepEqual((text.match(/\{\w+\}/g) || []).sort(), (catalogs.en[key].match(/\{\w+\}/g) || []).sort(), `${locale}.${key}`);
    }
  }
  setLocale('zh-TW');
  assert.equal(getLocale(), 'zh-TW');
  assert.equal(t('relocateHeading', { name: '{path}' }), '重新指定「{path}」的位置');
  assert.equal(messagesFor().openProject, '開啟專案');
  setLocale('en');
  assert.equal(t('serverResponseError', { label: 'Index', detail: 'HTTP 500' }), 'Index: HTTP 500');
});

test('every launcher localization attribute has a message in every catalog', () => {
  const html = readFileSync(path.join(__dirname, '../launcher/index.html'), 'utf8');
  const keys = Array.from(html.matchAll(/data-i18n(?:-aria-label|-title|-placeholder)?="(\w+)"/g), match => match[1]);
  assert.ok(keys.length > 20);
  for (const locale of ['en', 'zh-CN', 'zh-TW']) {
    for (const key of keys) assert.ok(Object.hasOwn(catalogs[locale], key), `${locale}.${key}`);
  }
});

test('platform directories honor Linux XDG and use native macOS and Windows locations', () => {
  assert.deepEqual(platformDirs('linux', {}, '/home/alice'), {
    config: '/home/alice/.config/repograph', data: '/home/alice/.local/share/repograph', cache: '/home/alice/.cache/repograph',
  });
  assert.deepEqual(platformDirs('linux', { XDG_CONFIG_HOME: '/cfg', XDG_DATA_HOME: '/data', XDG_CACHE_HOME: '/cache' }, '/home/alice'), {
    config: '/cfg/repograph', data: '/data/repograph', cache: '/cache/repograph',
  });
  assert.deepEqual(platformDirs('linux', { XDG_CONFIG_HOME: 'relative', XDG_DATA_HOME: '', XDG_CACHE_HOME: 'relative' }, '/home/alice'), {
    config: '/home/alice/.config/repograph', data: '/home/alice/.local/share/repograph', cache: '/home/alice/.cache/repograph',
  });
  assert.deepEqual(platformDirs('darwin', { XDG_CONFIG_HOME: '/ignored', XDG_DATA_HOME: '/ignored', XDG_CACHE_HOME: '/ignored' }, '/Users/alice'), {
    config: '/Users/alice/Library/Application Support/repograph', data: '/Users/alice/Library/Application Support/repograph', cache: '/Users/alice/Library/Caches/repograph',
  });
  assert.deepEqual(platformDirs('win32', { APPDATA: 'C:\\Users\\alice\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' }, 'C:\\Users\\alice'), {
    config: 'C:\\Users\\alice\\AppData\\Roaming\\repograph', data: 'C:\\Users\\alice\\AppData\\Roaming\\repograph', cache: 'C:\\Users\\alice\\AppData\\Local\\repograph',
  });
  assert.deepEqual(platformDirs('win32', {}, 'C:\\Users\\alice'), {
    config: 'C:\\Users\\alice\\AppData\\Roaming\\repograph', data: 'C:\\Users\\alice\\AppData\\Roaming\\repograph', cache: 'C:\\Users\\alice\\AppData\\Local\\repograph',
  });
});

test('native macOS menu and traffic lights are selected only on macOS', () => {
  assert.deepEqual(windowOptions('darwin'), { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 } });
  assert.deepEqual(menuTemplate('darwin'), [{ role: 'appMenu' }, { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]);
  for (const platform of ['linux', 'win32']) {
    assert.deepEqual(windowOptions(platform), { frame: false });
    assert.equal(menuTemplate(platform), null);
  }
});

test('desktop shortcuts require Command on macOS and Control on Linux and Windows', () => {
  const event = { type: 'keyDown', meta: true, control: false, alt: false };
  assert.ok(isShortcutInput(event, 'darwin'));
  assert.ok(!isShortcutInput(event, 'linux'));
  assert.ok(!isShortcutInput(event, 'win32'));
  const control = { ...event, meta: false, control: true };
  assert.ok(!isShortcutInput(control, 'darwin'));
  assert.ok(isShortcutInput(control, 'linux'));
  assert.ok(isShortcutInput(control, 'win32'));
  for (const platform of ['darwin', 'linux', 'win32']) {
    const valid = platform === 'darwin' ? event : control;
    assert.ok(!isShortcutInput({ ...valid, alt: true }, platform));
    assert.ok(!isShortcutInput({ ...valid, type: 'keyUp' }, platform));
    assert.ok(!isShortcutInput({ ...valid, meta: true, control: true }, platform));
  }
});

test('server executable and environment use bundled Node and the selected language', () => {
  assert.equal(serverBinary('/resources', '/dev', true, 'linux'), path.join('/resources', 'repograph'));
  assert.equal(serverBinary('/resources', '/dev', false, 'darwin'), path.join('/dev', 'repograph'));
  assert.equal(serverBinary('/resources', '/dev', true, 'win32'), path.join('/resources', 'repograph.exe'));
  const env = serverEnvironment('/extensions', 'zh-TW', '/electron', {
    PATH: '/bin', REPOGRAPH_NODE: '/wrong', REPOGRAPH_NODE_ELECTRON: '0', REPOGRAPH_LANG: 'en',
  });
  assert.deepEqual(env, { PATH: '/bin', REPOGRAPH_BUNDLED_EXTENSIONS: '/extensions', REPOGRAPH_NODE: '/electron', REPOGRAPH_NODE_ELECTRON: '1', REPOGRAPH_LANG: 'zh-TW' });
});

test('Windows server shutdown is forced and concurrent stop calls share one termination', async () => {
  const sourcePath = path.join(__dirname, '../server.cjs');
  const load = createRequire(sourcePath), child = new EventEmitter(), kills = [];
  child.stdout = {};
  child.stderr = { setEncoding() { return this; }, on() { return this; } };
  child.exitCode = null;
  child.signalCode = null;
  child.kill = signal => {
    kills.push(signal);
    child.signalCode = signal;
    queueMicrotask(() => child.emit('close'));
    return true;
  };
  let spawned;
  const module = { exports: {} };
  runInNewContext(readFileSync(sourcePath, 'utf8'), {
    module, AbortController, AbortSignal, setTimeout, clearTimeout,
    process: { platform: 'win32', execPath: 'C:\\Repograph\\Repograph.exe', env: {}, stderr: { write() {} } },
    fetch: async () => ({ ok: true, json: async () => ({ project_name: 'Example' }), body: { cancel: async () => {} } }),
    require: id => id === 'node:child_process' ? { spawn: (binary, args, options) => {
      spawned = { binary, args, options };
      return child;
    } } : id === 'node:readline' ? { createInterface: () => ({
      once: (_event, callback) => queueMicrotask(() => callback('http://127.0.0.1:43143')), close() {},
    }) } : load(id),
  });
  const server = await module.exports.startServer('repograph.exe', { root: 'C:\\project' }, new AbortController().signal, 'C:\\extensions');
  assert.equal(spawned.binary, 'repograph.exe');
  assert.equal(spawned.options.windowsHide, true);
  assert.equal(spawned.options.env.REPOGRAPH_NODE, 'C:\\Repograph\\Repograph.exe');
  assert.equal(spawned.options.env.REPOGRAPH_NODE_ELECTRON, '1');
  await Promise.all([server.stop(), server.stop(), module.exports.stopAllServers()]);
  assert.deepEqual(kills, ['SIGKILL']);
  assert.equal(server.alive, false);
});

test('launcher and project preload bridges expose platform and launcher bootstrap messages', () => {
  const source = readFileSync(path.join(__dirname, '../preload.cjs'), 'utf8');
  for (const launcher of [true, false]) {
    const exposed = new Map(), listeners = new Map();
    const state = { maximized: false, platform: 'darwin' };
    const bootstrap = launcher ? { launcher: true, locale: 'zh-CN', messages: catalogs['zh-CN'], window: state } : { prefs: {}, window: state };
    const electron = {
      contextBridge: { exposeInMainWorld: (name, value) => exposed.set(name, value), executeInMainWorld() {} },
      ipcRenderer: { sendSync: () => bootstrap, on: (name, fn) => listeners.set(name, fn), send() {}, invoke() {} },
    };
    runInNewContext(source, { process: { isMainFrame: true }, require: () => electron });
    assert.equal(exposed.get('repographWindow').state.platform, 'darwin');
    let next;
    exposed.get('repographWindow').onState(value => { next = value; });
    listeners.get('window:state')(null, { maximized: true, platform: 'darwin' });
    assert.equal(next.platform, 'darwin');
    assert.equal(next.maximized, true);
    if (launcher) {
      assert.equal(exposed.get('repographLauncher').locale, 'zh-CN');
      assert.equal(exposed.get('repographLauncher').messages.openProject, catalogs['zh-CN'].openProject);
    }
  }
});
