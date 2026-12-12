const { app, BaseWindow, WebContentsView, Menu, clipboard, dialog, ipcMain, nativeTheme, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { ProjectStore, normalizeTarget, parseCommand, availability, routeHash, defaultCatalog } = require('./projects.cjs');
const { stopAllServers } = require('./server.cjs');
const { switchProject } = require('./switch.cjs');
const { projectFiles, writeFiles, writeText } = require('./clipboard.cjs');
const { platformDirs, windowOptions, menuTemplate, isShortcutInput, serverBinary } = require('./platform.cjs');
const { resolveLocale, setLocale, getLocale, messagesFor, t } = require('./i18n.cjs');

function isProject(server, url) {
  if (!server?.alive || !URL.canParse(url)) return false;
  const dest = new URL(url);
  return dest.protocol === 'http:' && dest.origin === server.origin;
}
function from(event, view) {
  return view && event.sender === view.webContents && event.senderFrame === event.sender.mainFrame;
}
const pickers = {
  plugin: { title: 'choosePlugin', properties: ['openDirectory'] },
  folder: { title: 'chooseImport', properties: ['openDirectory'] },
  program: { title: 'chooseProgram', properties: ['openFile'] },
};
async function choosePath(event, current, win, kind) {
  const options = typeof kind === 'string' && Object.hasOwn(pickers, kind) ? pickers[kind] : null;
  if (!options) throw new Error(t('unsupportedPicker'));
  const page = current();
  const allowed = () => page && current() === page && !page.profile.read_only && from(event, page.page.view) && isProject(page.server, event.senderFrame?.url);
  if (!allowed()) throw new Error(t('pickerPermission'));
  const { canceled, filePaths } = await dialog.showOpenDialog(win, { ...options, title: t(options.title) });
  return !canceled && allowed() ? filePaths[0] ?? null : null;
}
function canCopy(server, url) {
  return ['linux', 'darwin', 'win32'].includes(process.platform) &&
    isProject(server, url) && new URL(url).pathname === '/';
}
function allowClipboardWrite(page, sender, permission, details) {
  return Boolean(permission === 'clipboard-sanitized-write' && page && details?.isMainFrame &&
    page.page.view.webContents === sender && canCopy(page.server, details.requestingUrl) &&
    canCopy(page.server, sender.mainFrame.url));
}
function projectClipboard(current, enqueue) {
  let latest = 0;
  return async (event, kind, value) => {
    const page = current();
    const allowed = () => page && current() === page && from(event, page.page.view) && canCopy(page.server, event.senderFrame?.url);
    try {
      if (!allowed() || (kind !== 'text' && kind !== 'files')) return false;
      const id = ++latest;
      const valid = () => id === latest && allowed();
      const files = kind === 'files' ? await projectFiles(page, value, valid) : null;
      if (!valid() || (kind === 'files' && !files)) return false;
      return Boolean(await enqueue(() => valid() && (files ? writeFiles(clipboard, files) : writeText(clipboard, value))));
    } catch {
      return false;
    }
  };
}
function editMenu({ isEditable, selectionText, editFlags: flags }) {
  const item = (role, enabled) => ({ role, label: t(role), enabled });
  if (!isEditable) return selectionText && flags.canCopy ? [item('copy', true)] : [];
  return [
    item('undo', flags.canUndo), item('redo', flags.canRedo), { type: 'separator' },
    item('cut', flags.canCut), item('copy', flags.canCopy), item('paste', flags.canPaste), item('delete', flags.canDelete),
    { type: 'separator' }, item('selectAll', flags.canSelectAll),
  ];
}
function openInBrowser({ server, profile }) {
  return shell.openExternal(`${server.origin}/${profile.last_hash}`);
}
module.exports = { choosePath, projectClipboard, allowClipboardWrite, editMenu, openInBrowser };

if (process.platform === 'linux' && app.isPackaged && process.env.APPIMAGE && process.env.APPDIR === path.dirname(process.execPath)) {
  app.setDesktopName('io.repograph.AppImage.desktop');
}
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
  const binary = serverBinary(process.resourcesPath, path.join(__dirname, '../target/release'), app.isPackaged);
  const bundledExtensions = app.isPackaged ? path.join(process.resourcesPath, 'extensions') : undefined;
  let store, win, active, picker, openingPage, opening, offline, launcherError;
  let quitting = false, drained = false;
  const removedProjects = new Map();

  function refreshLocale() {
    setLocale(resolveLocale(store.state.prefs['repograph.locale'], app.getPreferredSystemLanguages()));
  }

  let navigation = app.whenReady().then(async () => {
    if (quitting) return;
    setLocale(resolveLocale(undefined, app.getPreferredSystemLanguages()));
    store = new ProjectStore(path.join(platformDirs().config, 'desktop-state.json'));
    refreshLocale();
    const theme = store.state.prefs['repograph.theme'];
    const dark = theme === 'stone' || (theme !== 'paper' && nativeTheme.shouldUseDarkColors);
    win = new BaseWindow({
      width: 1400, height: 900, minWidth: 960, minHeight: 640, ...windowOptions(),
      show: false, backgroundColor: dark ? '#15171a' : '#f3eee4',
      title: t('launcherWindowTitle'), icon: path.join(__dirname, 'icons/icon.png'),
    });
    const menu = menuTemplate();
    Menu.setApplicationMenu(menu ? Menu.buildFromTemplate(menu) : null);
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
      type: 'error', title: t('openingErrorTitle'),
      message: t('openingErrorMessage'),
      detail: error.message, buttons: [t('ok')],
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
    wc.on('context-menu', (_event, params) => {
      if (view !== (picker ?? active?.page.view) || params.frame !== wc.mainFrame) return;
      const items = editMenu(params);
      if (items.length) Menu.buildFromTemplate(items).popup({
        window: win, frame: params.frame, x: params.x, y: params.y, sourceType: params.menuSourceType,
      });
    });
    wc.setWindowOpenHandler(({ url }) => {
      if (allowed(url)) wc.loadURL(url).catch(report);
      else external(url);
      return { action: 'deny' };
    });
    wc.session.setPermissionRequestHandler((sender, permission, respond, details) => {
      respond(allowClipboardWrite(picker || quitting ? null : active, sender, permission, details));
    });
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
    return { maximized: win.isMaximized(), platform: process.platform };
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
      if (!isShortcutInput(input)) return;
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
      event.returnValue = fromLauncher(event) ? { launcher: true, theme: store.state.prefs['repograph.theme'],
        locale: getLocale(), messages: messagesFor(), window: windowState() } :
        page && isProject(page.server, event.senderFrame.url) ? {
          prefs: { ...store.state.prefs, ...store.getProjectPrefs(page.profile.root) }, views: store.getViews(page.profile.root),
          version: app.getVersion(), window: windowState(),
          clipboard: canCopy(page.server, event.senderFrame.url),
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
      else {
        store.setPref(key, value);
        if (key === 'repograph.locale') {
          refreshLocale();
          if (active) win.setTitle(projectTitle(active.profile));
        }
      }
    });
    ipcMain.handle('project:pick-path', (event, kind) => choosePath(event, () => picker ? null : active, win, kind));
    ipcMain.handle('project:copy', projectClipboard(() => picker || quitting ? null : active, enqueue));
    ipcMain.handle('project:views:read', event => {
      const page = from(event, active?.page.view) ? active : from(event, openingPage?.view) ? openingPage : null;
      if (!page || !isProject(page.server, event.senderFrame.url)) throw new Error(t('viewsReadDenied'));
      return store.getViews(page.profile.root);
    });
    ipcMain.handle('project:views:mutate', (event, op) => {
      if (!from(event, active?.page.view) || !isProject(active.server, event.senderFrame.url)) {
        return { ok: false, error: t('viewsWriteDenied') };
      }
      return store.mutateViews(active.profile.root, op);
    });
    function bridge(channel, fn, whileOpening = false) {
      ipcMain.handle(`project:${channel}`, (event, ...args) => {
        const page = from(event, active?.page.view) ? active : whileOpening && from(event, openingPage?.view) ? openingPage : null;
        if (!page || !isProject(page.server, event.senderFrame.url)) throw new Error(t('projectSwitchDenied'));
        return fn(page, ...args);
      });
    }
    bridge('list', page => listing(page.profile), true);
    bridge('open', (_page, id) => enqueue(() => openProfile(recent(id))).then(() => undefined));
    bridge('remove', (_page, id) => {
      if (id === active?.profile.id) throw new Error(t('removeActive'));
      const removed = store.remove(id);
      if (!removed) throw new Error(t('missingEntry'));
      removedProjects.set(id, removed);
      return listing();
    });
    bridge('restore', (_page, id) => {
      const removed = removedProjects.get(id);
      if (!removed) throw new Error(t('restoreEntry'));
      store.restore(removed.entry, removed.index);
      removedProjects.delete(id);
      return listing();
    });
    bridge('add-folder', async () => {
      const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: t('chooseProjectAdd'), properties: ['openDirectory'] });
      if (canceled || !filePaths[0]) return;
      await enqueue(() => openFolder(filePaths[0]));
    });
    bridge('read-only', (_page, value) => enqueue(async () => {
      const profile = active?.profile;
      if (!profile || Boolean(profile.read_only) === (value === true)) return;
      await openTarget(normalizeTarget({ ...profile, read_only: value === true }), profile, profile.last_hash);
    }));
    bridge('launcher', () => enqueue(showLauncher));
    bridge('open-browser', openInBrowser);
    function handle(channel, fn) {
      ipcMain.handle(`launcher:${channel}`, (event, ...args) => {
        if (!fromLauncher(event)) throw new Error(t('launcherOnly'));
        return fn(...args);
      });
    }
    handle('state', () => ({ recent: store.state.recent, prefs: store.state.prefs, offline, error: launcherError,
      active_profile_id: active?.profile.id, active_project_name: active?.profile.name }));
    handle('pick', async (kind, initial) => {
      const options = {
        root: { title: t('pickRootTitle'), properties: ['openDirectory'] },
        config: { title: t('pickConfigTitle'), filters: [{ name: t('tomlFile'), extensions: ['toml'] }] },
        catalog: { title: t('pickCatalogTitle'), filters: [{ name: t('jsonFile'), extensions: ['json'] }] },
      };
      if (!Object.hasOwn(options, kind)) throw new Error(t('unknownFile'));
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
    if (!p) throw new Error(t('missingRecent'));
    return p;
  }
  function projectTitle(profile) { return `${profile.name}${profile.read_only ? t('readOnlyTitle') : ' '}— Repograph`; }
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
    win.setTitle(active ? t('switchWindowTitle', { name: active.profile.name }) : t('launcherWindowTitle'));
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
  function listing(current = active?.profile) {
    store.refresh();
    return {
      current_id: current?.id ?? null,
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
