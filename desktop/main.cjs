const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { ProjectStore, normalizeTarget, parseCommand, availability, routeHash } = require('./projects.cjs');
const { startServer, stopAllServers } = require('./server.cjs');

if (process.env.WAYLAND_DISPLAY) app.commandLine.appendSwitch('ozone-platform', 'wayland');
// Development-only CDP for the packaged app. Never open a debugging port by default.
if (process.env.REPOGRAPH_DESKTOP_DEVTOOLS === '1') {
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
  app.commandLine.appendSwitch('remote-debugging-port', '0');
}
const invocation = { args: process.argv.slice(process.defaultApp ? 2 : 1), cwd: process.cwd() };
if (!app.requestSingleInstanceLock(invocation)) {
  app.quit();
} else {
  run();
}

function run() {
  const launcher = pathToFileURL(path.join(__dirname, 'launcher/index.html')).href;
  const binary = app.isPackaged ? path.join(process.resourcesPath, 'repograph') : path.join(__dirname, '../target/release/repograph');
  const store = new ProjectStore(path.join(app.getPath('appData'), 'repograph/desktop-state.json'));
  let win, active, offline;
  let quitting = false, drained = false;

  // Serialize startup, menu, IPC and second-instance navigations. Pref IPC must remain
  // synchronous during loadURL: the new renderer hydrates before its first render.
  let navigation = app.whenReady().then(async () => {
    if (quitting) return;
    win = new BrowserWindow({
      width: 1400, height: 900, minWidth: 960, minHeight: 640,
      title: 'Repograph — 開啟專案', icon: path.join(__dirname, 'icons/icon.png'),
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    guardWindow();
    installIPC();
    rebuildMenu();
    await showLauncher();
    await openCommand(invocation, true);
  }).catch(report);

  function enqueue(work) {
    const result = navigation.then(() => { if (!quitting) return work(); });
    navigation = result.catch(() => {});
    return result;
  }
  function report(error) { console.error('repograph-desktop:', error.message); }

  app.on('second-instance', (_event, _argv, _cwd, command) => {
    enqueue(async () => {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      await openCommand(command, false);
    }).catch(report);
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (drained) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    stopAllServers().finally(() => { drained = true; app.quit(); });
  });
  process.once('SIGTERM', () => app.quit());
  process.once('SIGINT', () => app.quit());

  function isProject(url) {
    if (!active?.server.alive || !URL.canParse(url)) return false;
    const dest = new URL(url);
    return dest.protocol === 'http:' && dest.origin === active.server.origin;
  }
  function allowed(url) { return url === launcher || isProject(url); }
  function external(url) {
    if (URL.canParse(url) && ['http:', 'https:'].includes(new URL(url).protocol)) shell.openExternal(url).catch(report);
  }
  function guardWindow() {
    const wc = win.webContents;
    function guard(event) {
      if (allowed(event.url)) return;
      event.preventDefault();
      if (event.isMainFrame) external(event.url);
    }
    wc.on('will-frame-navigate', guard);
    wc.on('will-redirect', guard);
    wc.setWindowOpenHandler(({ url }) => {
      if (allowed(url)) enqueue(() => { if (allowed(url)) return win.loadURL(url); }).catch(report);
      else external(url);
      return { action: 'deny' };
    });
    wc.session.setPermissionRequestHandler((_wc, _permission, respond) => respond(false));
    win.on('page-title-updated', event => event.preventDefault());
    wc.on('did-navigate-in-page', (_event, url, mainFrame) => {
      if (!mainFrame || !isProject(url)) return;
      const hash = routeHash(new URL(url).hash);
      if (hash && active.profile.last_hash !== hash) {
        active.profile.last_hash = hash;
        if (store.find(active.profile.id) === active.profile) store.save();
      }
    });
  }

  function caller(event) {
    const frame = event.senderFrame;
    return !win.isDestroyed() && event.sender === win.webContents && frame === event.sender.mainFrame ? frame?.url : null;
  }
  function installIPC() {
    ipcMain.on('desktop:bootstrap', event => {
      const url = caller(event);
      event.returnValue = url === launcher ? { launcher: true } : isProject(url) ? { prefs: store.state.prefs } : null;
    });
    ipcMain.on('project:pref', (event, key, value) => {
      if (isProject(caller(event))) store.setPref(key, value);
    });
    function handle(channel, fn) {
      ipcMain.handle(`launcher:${channel}`, (event, ...args) => {
        if (caller(event) !== launcher) throw new Error('此操作僅允許從 Repograph 啟動器呼叫。');
        return fn(...args);
      });
    }
    handle('state', () => ({ recent: store.state.recent, prefs: store.state.prefs, offline,
      active_profile_id: active?.profile.id, active_project_name: active?.profile.name }));
    handle('pick', async (kind, initial) => {
      const options = {
        root: { title: '選擇 Repograph 專案資料夾', properties: ['openDirectory'] },
        config: { title: '選擇外部設定檔（repograph.toml）', filters: [{ name: 'TOML 設定檔', extensions: ['toml'] }] },
        catalog: { title: '選擇外部清冊檔（catalog.json）', filters: [{ name: 'JSON 清冊檔', extensions: ['json'] }] },
      };
      if (!Object.hasOwn(options, kind)) throw new Error('未知的檔案類型。');
      const { filePaths } = await dialog.showOpenDialog(win, { defaultPath: initial || undefined, ...options[kind] });
      return filePaths[0] ?? null;
    });
    handle('open', ({ root, config, catalog, read_only }, id) => enqueue(() => {
      const relocated = id ? recent(id) : undefined;
      return openTarget(normalizeTarget({ root, config, catalog, read_only: read_only === true, judge: relocated?.judge }), relocated);
    }));
    handle('recent', id => enqueue(() => openProfile(recent(id))));
    handle('remove', id => { store.remove(id); rebuildMenu(); });
    handle('clear-offline', () => { offline = null; });
    handle('return', () => enqueue(() => { if (active) return loadActive(); }));
    handle('theme', value => { if (value === 'paper' || value === 'stone') store.setPref('repograph.theme', value); });
  }

  function recent(id) {
    const p = store.find(id);
    if (!p) throw new Error('找不到指定的最近專案記錄。');
    return p;
  }
  function activeURL() { return `${active.server.origin}/${active.profile.last_hash}`; }
  async function loadActive() {
    const p = active.profile;
    win.setTitle(`${p.name}${p.read_only ? '（唯讀）' : ' '}— Repograph`);
    await win.loadURL(activeURL());
    win.webContents.navigationHistory.clear(); // Never go Back to a retired loopback port.
  }
  async function showLauncher() {
    win.setTitle(active ? `切換專案（目前：${active.profile.name}）— Repograph` : 'Repograph — 開啟專案');
    await win.loadURL(launcher);
    win.webContents.navigationHistory.clear();
  }
  async function openTarget(target, relocated, hash) {
    const [issue] = availability(target);
    if (issue) throw new Error(`${issue.label}無法存取：${issue.path}（${issue.detail}）`);
    const server = await startServer(binary, target);
    const previous = active;
    const wasLauncher = !win.isDestroyed() && win.webContents.getURL() === launcher;
    try {
      if (quitting || win.isDestroyed()) throw new Error('Repograph 正在結束。');
      const profile = store.profile(target, server.name, relocated, hash);
      active = { server, profile };
      await loadActive();
      store.record(profile);
    } catch (err) {
      active = previous;
      await server.stop();
      if (!quitting && !win.isDestroyed()) await (wasLauncher || !active ? showLauncher() : loadActive());
      throw err;
    }
    offline = null;
    rebuildMenu();
    server.closed.then(() => enqueue(async () => {
      if (active?.server !== server) return;
      active = null;
      rebuildMenu();
      await showLauncher();
    })).catch(report);
    await previous?.server.stop();
  }
  async function openProfile(profile) {
    const issues = availability(profile);
    if (issues.length) {
      offline = { profile, issues };
      await showLauncher();
      return { status: 'offline' };
    }
    await openTarget(normalizeTarget(profile), undefined, profile.last_hash);
    return { status: 'opened' };
  }
  async function openCommand({ args, cwd }, startup) {
    const command = parseCommand(args, cwd);
    if (command.launcher) { if (!startup) await showLauncher(); return; }
    if (command.target) {
      const target = command.target;
      return openProfile({ ...target, name: path.basename(target.root) || 'Repograph' });
    }
    if (!startup && (!command.read_only || active?.profile.read_only)) return;
    const profile = active?.profile ?? store.last();
    if (profile) await openProfile({ ...profile, read_only: command.read_only || profile.read_only, judge: command.judge ?? profile.judge });
  }

  function mode(profile) { return profile.read_only ? '唯讀' : '可寫入'; }
  function rebuildMenu() {
    const p = active?.profile;
    const recents = store.state.recent.map(profile => {
      const extras = [profile.config && '外部設定', profile.catalog && '外部清冊'].filter(Boolean).join('、');
      return { label: `${profile.name}（${mode(profile)}${extras ? ` · ${extras}` : ''}）`, click: () => enqueue(() => openProfile(profile)).catch(report) };
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: '專案', submenu: [
      { label: p ? `目前：${p.root}（${mode(p)}）` : '尚未開啟專案', enabled: false },
      { type: 'separator' },
      { label: '開啟 / 切換專案…', accelerator: 'CmdOrCtrl+Shift+O', click: () => enqueue(showLauncher).catch(report) },
      { label: '最近開啟', submenu: recents.length ? recents : [{ label: '（尚無記錄）', enabled: false }] },
      { type: 'separator' },
      { label: '重新載入畫面', role: 'reload', accelerator: 'CmdOrCtrl+R' },
      { label: '在系統瀏覽器中開啟', enabled: !!p, click: () => { if (active?.server.alive) external(activeURL()); } },
      { type: 'separator' },
      { label: '結束 Repograph', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
    ] }]));
  }
}
