const { app, BaseWindow, WebContentsView, Menu, dialog, ipcMain, nativeTheme, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { ProjectStore, normalizeTarget, parseCommand, availability, routeHash, defaultCatalog } = require('./projects.cjs');
const { stopAllServers } = require('./server.cjs');
const { switchProject } = require('./switch.cjs');

function isProject(server, url) {
  if (!server?.alive || !URL.canParse(url)) return false;
  const dest = new URL(url);
  return dest.protocol === 'http:' && dest.origin === server.origin;
}
function from(event, view) {
  return view && event.sender === view.webContents && event.senderFrame === event.sender.mainFrame;
}
const pickers = {
  plugin: { title: '選擇外掛資料夾', properties: ['openDirectory'] },
  folder: { title: '選擇要匯入的資料夾', properties: ['openDirectory'] },
  program: { title: '選擇程式', properties: ['openFile'] },
};
async function choosePath(event, current, win, kind) {
  const options = typeof kind === 'string' && Object.hasOwn(pickers, kind) ? pickers[kind] : null;
  if (!options) throw new Error('不支援這種選擇方式。');
  const page = current();
  const allowed = () => page && current() === page && !page.profile.read_only && from(event, page.page.view) && isProject(page.server, event.senderFrame?.url);
  if (!allowed()) throw new Error('只有目前可寫入的專案頁能選擇檔案或資料夾。');
  const { canceled, filePaths } = await dialog.showOpenDialog(win, options);
  return !canceled && allowed() ? filePaths[0] ?? null : null;
}
module.exports = { choosePath };

if (process.env.WAYLAND_DISPLAY) app.commandLine.appendSwitch('ozone-platform', 'wayland');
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
  const bundledExtensions = app.isPackaged ? path.join(process.resourcesPath, 'extensions') : undefined;
  const store = new ProjectStore(path.join(app.getPath('appData'), 'repograph/desktop-state.json'));
  let win, active, picker, openingPage, opening, offline, launcherError;
  let quitting = false, drained = false;
  const removedProjects = new Map();

  let navigation = app.whenReady().then(async () => {
    if (quitting) return;
    const theme = store.state.prefs['repograph.theme'];
    const dark = theme === 'stone' || (theme !== 'paper' && nativeTheme.shouldUseDarkColors);
    win = new BaseWindow({
      width: 1400, height: 900, minWidth: 960, minHeight: 640, frame: false,
      show: false, backgroundColor: dark ? '#15171a' : '#f3eee4',
      title: 'Repograph — 開啟專案', icon: path.join(__dirname, 'icons/icon.png'),
    });
    Menu.setApplicationMenu(null);
    win.on('resize', () => {
      for (const view of [picker, active?.page.view, openingPage?.view]) if (view) fit(view);
    });
    for (const change of ['maximize', 'unmaximize']) win.on(change, broadcastWindowState);
    win.on('closed', () => {
      opening?.abort();
      disposeView(picker);
      active?.page.close();
    });
    installIPC();
    store.watch();
    win.show();
    await openCommand(invocation, true);
    if (!active && !picker) await showLauncher();
  }).catch(showOpenError);

  function enqueue(work) {
    const result = navigation.then(() => { if (!quitting) return work(); });
    navigation = result.catch(() => {});
    return result;
  }
  function report(error) { console.error('repograph-desktop:', error.message); }
  function showOpenError(error) {
    if (quitting || !win || win.isDestroyed() || error.name === 'AbortError') return;
    if (active) dismissLauncher();
    else {
      launcherError = error.message;
      showLauncher().catch(report);
      return;
    }
    dialog.showMessageBox(win, {
      type: 'error', title: '無法開啟專案',
      message: '未切換專案，原本的工作已保留。',
      detail: error.message, buttons: ['確定'],
    }).catch(report);
  }

  app.on('second-instance', (_event, _argv, _cwd, command) => {
    enqueue(async () => {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      await openCommand(command, false);
    }).catch(showOpenError);
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (drained) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    opening?.abort();
    stopAllServers().finally(() => { drained = true; app.quit(); });
  });
  process.once('SIGTERM', () => app.quit());
  process.once('SIGINT', () => app.quit());

  function external(url) {
    if (URL.canParse(url) && ['http:', 'https:'].includes(new URL(url).protocol)) shell.openExternal(url).catch(report);
  }
  function createView(allowed) {
    const view = new WebContentsView({ webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      backgroundThrottling: false,
    } });
    view.setBackgroundColor(win.getBackgroundColor());
    const wc = view.webContents;
    function guard(event) {
      if (allowed(event.url)) return;
      event.preventDefault();
      if (event.isMainFrame) external(event.url);
    }
    wc.on('will-frame-navigate', guard);
    wc.on('will-redirect', guard);
    wc.setWindowOpenHandler(({ url }) => {
      if (allowed(url)) wc.loadURL(url).catch(report);
      else external(url);
      return { action: 'deny' };
    });
    wc.session.setPermissionRequestHandler((_wc, _permission, respond) => respond(false));
    return view;
  }
  function fit(view) {
    const [width, height] = win.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
  }
  function disposeView(view) {
    if (!view || view.webContents.isDestroyed()) return;
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    view.webContents.close();
  }
  function windowState() {
    return { maximized: win.isMaximized() };
  }
  function broadcastWindowState() {
    const state = windowState();
    for (const view of [picker, active?.page.view, openingPage?.view]) {
      if (view && !view.webContents.isDestroyed()) view.webContents.send('window:state', state);
    }
  }
  function bindShortcuts(wc) {
    const shortcuts = {
      'Shift+KeyO': () => enqueue(showLauncher).catch(report),
      KeyR: () => wc.reload(),
      KeyQ: () => app.quit(),
    };
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return;
      const action = shortcuts[`${input.shift ? 'Shift+' : ''}${input.code}`];
      if (!action) return;
      event.preventDefault();
      action();
    });
  }

  function fromLauncher(event) {
    return from(event, picker) && event.senderFrame.url === launcher;
  }
  function installIPC() {
    ipcMain.on('desktop:bootstrap', event => {
      const page = from(event, openingPage?.view) ? openingPage : from(event, active?.page.view) ? active : null;
      event.returnValue = fromLauncher(event) ? { launcher: true, theme: store.state.prefs['repograph.theme'], window: windowState() } :
        page && isProject(page.server, event.senderFrame.url) ? {
          prefs: { ...store.state.prefs, ...store.getProjectPrefs(page.profile.root) }, views: store.getViews(page.profile.root),
          version: app.getVersion(), window: windowState(),
        } : null;
    });
    ipcMain.on('window:control', (event, action) => {
      if (!fromLauncher(event) && !(from(event, active?.page.view) && isProject(active.server, event.senderFrame.url))) return;
      if (action === 'close') win.close();
      else if (action === 'minimize') win.minimize();
      else if (action === 'maximize') {
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
      }
    });
    ipcMain.on('project:pref', (event, key, value) => {
      if (!from(event, active?.page.view) || !isProject(active.server, event.senderFrame.url)) return;
      if (typeof key === 'string' && key.startsWith('repograph.project.')) store.setProjectPref(active.profile.root, key, value);
      else store.setPref(key, value);
    });
    ipcMain.handle('project:pick-path', (event, kind) => choosePath(event, () => picker ? null : active, win, kind));
    ipcMain.handle('project:views:read', event => {
      const page = from(event, active?.page.view) ? active : from(event, openingPage?.view) ? openingPage : null;
      if (!page || !isProject(page.server, event.senderFrame.url)) throw new Error('無權讀取此專案的篩選條件。');
      return store.getViews(page.profile.root);
    });
    ipcMain.handle('project:views:mutate', (event, op) => {
      if (!from(event, active?.page.view) || !isProject(active.server, event.senderFrame.url)) {
        return { ok: false, error: '目前視窗非作用中專案，無法儲存篩選條件。' };
      }
      return store.mutateViews(active.profile.root, op);
    });
    function bridge(channel, fn) {
      ipcMain.handle(`project:${channel}`, (event, ...args) => {
        if (!from(event, active?.page.view) || !isProject(active.server, event.senderFrame.url)) throw new Error('只有目前開啟的專案頁可以切換專案。');
        return fn(...args);
      });
    }
    bridge('list', () => listing());
    bridge('open', id => enqueue(() => openProfile(recent(id))).then(() => undefined));
    bridge('remove', id => {
      if (id === active?.profile.id) throw new Error('目前開啟中的專案不能從清單移除，請先切換到其他專案。');
      const removed = store.remove(id);
      if (!removed) throw new Error('找不到這筆專案紀錄，可能已從清單移除。');
      removedProjects.set(id, removed);
      return listing();
    });
    bridge('restore', id => {
      const removed = removedProjects.get(id);
      if (!removed) throw new Error('這筆專案紀錄已無法復原。');
      store.restore(removed.entry, removed.index);
      removedProjects.delete(id);
      return listing();
    });
    bridge('add-folder', async () => {
      const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: '選擇要加入的專案資料夾', properties: ['openDirectory'] });
      if (canceled || !filePaths[0]) return;
      await enqueue(() => openFolder(filePaths[0]));
    });
    bridge('read-only', value => enqueue(async () => {
      const profile = active?.profile;
      if (!profile || Boolean(profile.read_only) === (value === true)) return;
      await openTarget(normalizeTarget({ ...profile, read_only: value === true }), profile, profile.last_hash);
    }));
    bridge('launcher', () => enqueue(showLauncher));
    bridge('open-browser', () => { if (active?.server.alive) external(activeURL()); });
    function handle(channel, fn) {
      ipcMain.handle(`launcher:${channel}`, (event, ...args) => {
        if (!fromLauncher(event)) throw new Error('此操作僅允許從 Repograph 啟動器呼叫。');
        return fn(...args);
      });
    }
    handle('state', () => ({ recent: store.state.recent, prefs: store.state.prefs, offline, error: launcherError,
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
      return openTarget(normalizeTarget({ root, config, catalog, read_only: read_only === true, judge_plugin: relocated?.judge_plugin }), relocated);
    }));
    handle('recent', id => enqueue(() => openProfile(recent(id))));
    handle('remove', id => { store.remove(id); });
    handle('clear-offline', () => { offline = null; });
    handle('return', () => { if (active) { opening?.abort(); dismissLauncher(); } });
    handle('theme', value => { if (value === 'paper' || value === 'stone') store.setPref('repograph.theme', value); });
  }

  function recent(id) {
    const p = store.find(id);
    if (!p) throw new Error('找不到指定的最近專案記錄。');
    return p;
  }
  function activeURL() { return `${active.server.origin}/${active.profile.last_hash}`; }
  function projectTitle(profile) { return `${profile.name}${profile.read_only ? '（唯讀）' : ' '}— Repograph`; }
  function dismissLauncher() {
    disposeView(picker);
    picker = null;
    offline = null;
    launcherError = null;
    if (active) {
      win.setTitle(projectTitle(active.profile));
      active.page.view.webContents.focus();
    }
  }
  async function showLauncher() {
    win.setTitle(active ? `切換專案（目前：${active.profile.name}）— Repograph` : 'Repograph — 開啟專案');
    if (!picker) {
      picker = createView(url => url === launcher);
      win.contentView.addChildView(picker);
      bindShortcuts(picker.webContents);
      picker.webContents.on('before-input-event', (event, key) => {
        if (active && key.type === 'keyDown' && key.key === 'Escape') {
          event.preventDefault();
          opening?.abort();
          dismissLauncher();
        }
      });
    }
    fit(picker);
    await picker.webContents.loadURL(launcher);
    if (!win.isVisible()) win.show();
    picker?.webContents.focus();
  }
  function settled(wc, signal) {
    return new Promise((resolve, reject) => {
      const done = () => {
        ipcMain.removeListener('project:ready', ready);
        signal.removeEventListener('abort', aborted);
        clearTimeout(limit);
      };
      const ready = event => {
        if (event.sender !== wc || event.senderFrame !== wc.mainFrame) return;
        done();
        resolve();
      };
      const aborted = () => { done(); reject(signal.reason); };
      const limit = setTimeout(() => { done(); resolve(); }, 10000);
      ipcMain.on('project:ready', ready);
      signal.addEventListener('abort', aborted, { once: true });
    });
  }
  async function loadProjectPage(server, profile, signal) {
    const view = createView(url => isProject(server, url));
    const wc = view.webContents;
    bindShortcuts(wc);
    const close = () => disposeView(view);
    openingPage = { server, view, profile };
    signal.addEventListener('abort', close, { once: true });
    try {
      win.contentView.addChildView(view, 0);
      fit(view);
      wc.on('did-navigate-in-page', (_event, url, mainFrame) => {
        if (!mainFrame || !isProject(server, url)) return;
        const hash = routeHash(new URL(url).hash);
        if (hash && profile.last_hash !== hash) {
          profile.last_hash = hash;
          store.update(profile.id, { last_hash: hash });
        }
      });
      const ready = settled(wc, signal);
      ready.catch(() => {});
      await wc.loadURL(`${server.origin}/${profile.last_hash}`);
      await ready;
      return { view, close };
    } catch (err) {
      close();
      throw err;
    } finally {
      signal.removeEventListener('abort', close);
      openingPage = null;
    }
  }
  async function openTarget(target, relocated, hash) {
    const attempt = new AbortController();
    opening = attempt;
    try {
      await switchProject({ binary, bundledExtensions, store, target, relocated, hash, previous: active, signal: attempt.signal,
        loadPage: loadProjectPage, present: next => {
          win.contentView.addChildView(next.page.view);
          active = next;
          fit(next.page.view);
          dismissLauncher();
          next.server.closed.then(() => enqueue(async () => {
            if (active !== next) return;
            active = null;
            next.page.close();
            await showLauncher();
          })).catch(report);
        } });
    } catch (err) {
      if (!attempt.signal.aborted) showOpenError(err);
    } finally {
      opening = null;
    }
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
  async function openFolder(root) {
    const target = normalizeTarget({ root });
    store.refresh();
    const existing = store.state.recent.find(p => p.root === target.root);
    if (existing) return openProfile(existing);
    const catalog = fs.existsSync(path.join(target.root, '.repograph/catalog.json')) ? undefined : defaultCatalog(target.root, store.state.recent);
    if (catalog) fs.mkdirSync(path.dirname(catalog), { recursive: true });
    await openTarget({ ...target, catalog });
  }
  function listing() {
    store.refresh();
    return {
      current_id: active?.profile.id ?? null,
      recent: store.state.recent.map(p => {
        const [issue] = availability(p);
        return { id: p.id, name: p.name, root: p.root, config: p.config ?? null, catalog: p.catalog ?? null, read_only: Boolean(p.read_only),
          last_opened_at: p.last_opened_at ?? null, issue: issue?.message ?? null };
      }),
    };
  }
  async function openCommand({ args, cwd }, startup) {
    const command = parseCommand(args, cwd);
    if (command.launcher) { if (!startup) await showLauncher(); return; }
    if (command.target) {
      const target = command.target;
      return openProfile({ ...target, name: path.basename(target.root) || 'Repograph' });
    }
    if (!startup && !command.judge_plugin && (!command.read_only || active?.profile.read_only)) return;
    const profile = active?.profile ?? store.last();
    if (profile) await openProfile({ ...profile, read_only: command.read_only || profile.read_only, judge_plugin: command.judge_plugin ?? profile.judge_plugin });
  }
}
