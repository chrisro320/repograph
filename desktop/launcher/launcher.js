const desktop = window.repographLauncher;
const messages = desktop.messages;
const t = (key, params = {}) => (messages[key] ?? key).replace(/\{(\w+)\}/g,
  (match, name) => Object.hasOwn(params, name) ? String(params[name]) : match);
for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
for (const el of document.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
for (const el of document.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);
for (const el of document.querySelectorAll('[data-i18n-aria-label]')) el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));

const els = {
  returnActiveBtn: document.getElementById('return-active-btn'),
  themeToggleBtn: document.getElementById('theme-toggle-btn'),
  offlinePanel: document.getElementById('offline-panel'),
  offlineTitle: document.getElementById('offline-title'),
  offlineSummary: document.getElementById('offline-summary'),
  offlineIssues: document.getElementById('offline-issues'),
  relocateBtn: document.getElementById('relocate-btn'),
  openOtherBtn: document.getElementById('open-other-btn'),
  errorBanner: document.getElementById('error-banner'),
  openHeading: document.getElementById('open-heading'),
  relocateBadge: document.getElementById('relocate-badge'),
  openForm: document.getElementById('open-form'),
  rootInput: document.getElementById('root-input'),
  pickRootBtn: document.getElementById('pick-root-btn'),
  advancedSettings: document.getElementById('advanced-settings'),
  configInput: document.getElementById('config-input'),
  pickConfigBtn: document.getElementById('pick-config-btn'),
  clearConfigBtn: document.getElementById('clear-config-btn'),
  catalogInput: document.getElementById('catalog-input'),
  pickCatalogBtn: document.getElementById('pick-catalog-btn'),
  clearCatalogBtn: document.getElementById('clear-catalog-btn'),
  readonlyInput: document.getElementById('readonly-input'),
  statusText: document.getElementById('status-text'),
  cancelRelocateBtn: document.getElementById('cancel-relocate-btn'),
  submitOpenBtn: document.getElementById('submit-open-btn'),
  recentEmpty: document.getElementById('recent-empty'),
  recentList: document.getElementById('recent-list'),
};

let currentState = null;
let relocatingProfileId = null;
let busy = false;

const routeLabels = {
  '/overview': t('routeOverview'),
  '/tree': t('routeTree'),
  '/assets': t('routeAssets'),
  '/docs': t('routeDocs'),
  '/git': t('routeGit'),
  '/hygiene': t('routeHygiene'),
  '/cleanup': t('routeCleanup'),
  '/units': t('routeUnits'),
  '/inbox': t('routeInbox'),
  '/settings': t('routeSettings'),
};

function routeLabel(hash) {
  if (!hash || !hash.startsWith('#/')) return '';
  const path = hash.slice(1).split('?')[0];
  return routeLabels[path] || '';
}

function applyTheme(theme) {
  const resolved = theme === 'stone' ? 'stone' : 'paper';
  document.documentElement.dataset.theme = resolved;
  els.themeToggleBtn.textContent = t(resolved === 'stone' ? 'stone' : 'paper');
}

function setBusy(nextBusy, message = '') {
  busy = nextBusy;
  els.submitOpenBtn.disabled = busy;
  els.pickRootBtn.disabled = busy;
  els.pickConfigBtn.disabled = busy;
  els.pickCatalogBtn.disabled = busy;
  els.relocateBtn.disabled = busy;
  els.statusText.textContent = message;
  for (const btn of els.recentList.querySelectorAll('button')) {
    btn.disabled = busy;
  }
}

function showError(message) {
  if (!message) {
    els.errorBanner.textContent = '';
    els.errorBanner.classList.add('hidden');
    return;
  }
  els.errorBanner.textContent = message;
  els.errorBanner.classList.remove('hidden');
}

function enterRelocateMode(profile) {
  relocatingProfileId = profile.id;
  els.openHeading.textContent = t('relocateHeading', { name: profile.name });
  els.relocateBadge.classList.remove('hidden');
  els.cancelRelocateBtn.classList.remove('hidden');
  els.submitOpenBtn.textContent = t('relocateOpen');
  els.rootInput.value = profile.root || '';
  els.configInput.value = profile.config || '';
  els.catalogInput.value = profile.catalog || '';
  els.readonlyInput.checked = Boolean(profile.read_only);
  els.advancedSettings.open = Boolean(profile.config || profile.catalog || profile.read_only);
  els.pickRootBtn.focus();
}

function exitRelocateMode() {
  if (relocatingProfileId !== null) {
    els.rootInput.value = '';
    els.configInput.value = '';
    els.catalogInput.value = '';
    els.readonlyInput.checked = false;
    els.advancedSettings.open = false;
  }
  relocatingProfileId = null;
  els.openHeading.textContent = t('chooseFolderHeading');
  els.relocateBadge.classList.add('hidden');
  els.cancelRelocateBtn.classList.add('hidden');
  els.submitOpenBtn.textContent = t('openProject');
}

function renderOffline(offline) {
  if (!offline || !offline.issues || offline.issues.length === 0) {
    els.offlinePanel.classList.add('hidden');
    return;
  }
  const profile = offline.profile;
  els.offlineTitle.textContent = t('offlineTitle', { name: profile.name });
  els.offlineSummary.textContent = t('offlineSummary');
  els.offlineIssues.replaceChildren();
  for (const issue of offline.issues) {
    const li = document.createElement('li');
    const label = document.createElement('div');
    label.className = 'issue-label';
    label.textContent = issue.label;
    const path = document.createElement('code');
    path.className = 'issue-path';
    path.textContent = issue.path;
    const detail = document.createElement('div');
    detail.className = 'issue-detail';
    detail.textContent = issue.detail;
    li.append(label, path, detail);
    els.offlineIssues.append(li);
  }
  els.offlinePanel.classList.remove('hidden');
}

function renderRecent(state) {
  const recent = state.recent || [];
  els.recentList.replaceChildren();
  els.recentEmpty.classList.toggle('hidden', recent.length > 0);
  const activeId = state.active_profile_id || null;

  for (const profile of recent) {
    const li = document.createElement('li');
    li.className = `recent-item${profile.id === activeId ? ' is-active' : ''}`;

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'recent-main';
    mainBtn.addEventListener('click', () => openRecentProfile(profile.id));

    const top = document.createElement('div');
    top.className = 'recent-top';

    const name = document.createElement('span');
    name.className = 'recent-name';
    name.textContent = profile.name;
    top.append(name);

    const rw = document.createElement('span');
    rw.className = `badge ${profile.read_only ? 'readonly' : 'writable'}`;
    rw.textContent = t(profile.read_only ? 'readOnly' : 'writable');
    top.append(rw);

    const view = routeLabel(profile.last_hash);
    if (view) {
      const viewBadge = document.createElement('span');
      viewBadge.className = 'badge';
      viewBadge.textContent = t('lastView', { view });
      top.append(viewBadge);
    }

    if (profile.id === activeId) {
      const activeBadge = document.createElement('span');
      activeBadge.className = 'badge';
      activeBadge.textContent = t('active');
      top.append(activeBadge);
    }

    const rootEl = document.createElement('div');
    rootEl.className = 'recent-path';
    rootEl.textContent = profile.root;

    mainBtn.append(top, rootEl);

    if (profile.config || profile.catalog) {
      const meta = document.createElement('div');
      meta.className = 'recent-meta';
      if (profile.config) {
        const cfg = document.createElement('span');
        cfg.textContent = t('configPath', { path: profile.config });
        meta.append(cfg);
      }
      if (profile.catalog) {
        const cat = document.createElement('span');
        cat.textContent = t('catalogPath', { path: profile.catalog });
        meta.append(cat);
      }
      mainBtn.append(meta);
    }

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'recent-remove';
    removeBtn.title = t('removeRecent', { name: profile.name });
    removeBtn.setAttribute('aria-label', t('removeRecent', { name: profile.name }));
    removeBtn.textContent = '×';
    removeBtn.addEventListener('click', async (event) => {
      event.stopPropagation();
      if (busy) return;
      await desktop.removeRecent(profile.id);
      await refreshState();
    });

    li.append(mainBtn, removeBtn);
    els.recentList.append(li);
  }
}

function renderState(state) {
  currentState = state;
  const preferredTheme = state.prefs?.['repograph.theme']
    || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'stone' : 'paper');
  applyTheme(preferredTheme);

  if (state.active_project_name) {
    els.returnActiveBtn.textContent = t('returnActive', { name: state.active_project_name });
    els.returnActiveBtn.classList.remove('hidden');
  } else {
    els.returnActiveBtn.classList.add('hidden');
  }

  renderOffline(state.offline);
  showError(state.error);
  renderRecent(state);
}

async function refreshState() {
  renderState(await desktop.getState());
}

async function openRecentProfile(id) {
  if (busy) return;
  showError('');
  setBusy(true, t('openingRecent'));
  try {
    const result = await desktop.openRecent(id);
    if (result && result.status === 'offline') {
      await refreshState();
      setBusy(false, '');
    }
  } catch (err) {
    showError(String(err));
    setBusy(false, '');
  }
}

async function openProject(root) {
  if (busy) return;
  if (!root) {
    showError(t('chooseProjectFolder'));
    return;
  }
  const config = els.configInput.value.trim() || null;
  const catalog = els.catalogInput.value.trim() || null;
  const readOnly = Boolean(els.readonlyInput.checked);

  showError('');
  setBusy(true, t('openingServer'));
  try {
    await desktop.openProject({ root, config, catalog, read_only: readOnly }, relocatingProfileId);
  } catch (err) {
    showError(String(err));
    setBusy(false, '');
  }
}

els.openForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void openProject(els.rootInput.value.trim());
});

els.pickRootBtn.addEventListener('click', async () => {
  if (busy) return;
  const status = els.statusText.textContent;
  setBusy(true, status);
  let picked;
  try {
    picked = await desktop.pickPath('root', els.rootInput.value.trim());
  } catch (err) {
    showError(String(err));
  } finally {
    setBusy(false, status);
  }
  if (!picked) return;
  els.rootInput.value = picked;
  await openProject(picked);
});

els.pickConfigBtn.addEventListener('click', async () => {
  const picked = await desktop.pickPath('config', els.configInput.value.trim() || els.rootInput.value.trim());
  if (picked) {
    els.configInput.value = picked;
    els.advancedSettings.open = true;
  }
});

els.clearConfigBtn.addEventListener('click', () => {
  els.configInput.value = '';
});

els.pickCatalogBtn.addEventListener('click', async () => {
  const picked = await desktop.pickPath('catalog', els.catalogInput.value.trim() || els.rootInput.value.trim());
  if (picked) {
    els.catalogInput.value = picked;
    els.advancedSettings.open = true;
  }
});

els.clearCatalogBtn.addEventListener('click', () => {
  els.catalogInput.value = '';
});

els.relocateBtn.addEventListener('click', () => {
  if (currentState?.offline?.profile) {
    enterRelocateMode(currentState.offline.profile);
  }
});

els.openOtherBtn.addEventListener('click', async () => {
  exitRelocateMode();
  els.offlinePanel.classList.add('hidden');
  await desktop.clearOffline();
  els.pickRootBtn.focus();
});

els.cancelRelocateBtn.addEventListener('click', () => {
  exitRelocateMode();
});

els.returnActiveBtn.addEventListener('click', async () => {
  await desktop.returnToActive();
});

els.themeToggleBtn.addEventListener('click', async () => {
  const next = document.documentElement.dataset.theme === 'stone' ? 'paper' : 'stone';
  applyTheme(next);
  await desktop.setTheme(next);
});

const desktopWindow = window.repographWindow;
function paintWindow(state) {
  document.documentElement.toggleAttribute('data-maximized', state.maximized);
  document.querySelector('[data-window="maximize"]').setAttribute('aria-label', t(state.maximized ? 'restore' : 'maximize'));
}
paintWindow(desktopWindow.state);
desktopWindow.onState(paintWindow);
for (const button of document.querySelectorAll('[data-window]')) {
  button.addEventListener('click', () => desktopWindow.control(button.dataset.window));
}

refreshState().catch((err) => showError(String(err)));
