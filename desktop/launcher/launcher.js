const desktop = window.repographLauncher;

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
  '/overview': '專案總覽',
  '/tree': '專案結構',
  '/assets': '資產畫廊',
  '/docs': '文件閱覽',
  '/git': 'Git 變更',
  '/hygiene': '健檢雷達',
  '/cleanup': '清理與回收',
  '/units': '專案單元',
  '/inbox': '待處理收件匣',
  '/settings': '設定',
};

function routeLabel(hash) {
  if (!hash || !hash.startsWith('#/')) return '';
  const path = hash.slice(1).split('?')[0];
  return routeLabels[path] || '';
}

function applyTheme(theme) {
  const resolved = theme === 'stone' ? 'stone' : 'paper';
  document.documentElement.dataset.theme = resolved;
  els.themeToggleBtn.textContent = resolved === 'stone' ? '深石' : '暖紙';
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
  els.openHeading.textContent = `重新指定「${profile.name}」的位置`;
  els.relocateBadge.classList.remove('hidden');
  els.cancelRelocateBtn.classList.remove('hidden');
  els.submitOpenBtn.textContent = '更新位置並開啟';
  els.rootInput.value = profile.root || '';
  els.configInput.value = profile.config || '';
  els.catalogInput.value = profile.catalog || '';
  els.readonlyInput.checked = Boolean(profile.read_only);
  if (profile.config || profile.catalog || profile.read_only) {
    els.advancedSettings.open = true;
  }
  els.rootInput.focus();
}

function exitRelocateMode() {
  relocatingProfileId = null;
  els.openHeading.textContent = '選擇專案資料夾';
  els.relocateBadge.classList.add('hidden');
  els.cancelRelocateBtn.classList.add('hidden');
  els.submitOpenBtn.textContent = '開啟專案';
}

function renderOffline(offline) {
  if (!offline || !offline.issues || offline.issues.length === 0) {
    els.offlinePanel.classList.add('hidden');
    return;
  }
  const profile = offline.profile;
  els.offlineTitle.textContent = `無法開啟「${profile.name}」`;
  els.offlineSummary.textContent = '以下原路徑目前無法存取（可能是外接或網路磁碟尚未掛載，或檔案已移動）：';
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
    rw.textContent = profile.read_only ? '唯讀' : '可寫入';
    top.append(rw);

    const view = routeLabel(profile.last_hash);
    if (view) {
      const viewBadge = document.createElement('span');
      viewBadge.className = 'badge';
      viewBadge.textContent = `上次：${view}`;
      top.append(viewBadge);
    }

    if (profile.id === activeId) {
      const activeBadge = document.createElement('span');
      activeBadge.className = 'badge';
      activeBadge.textContent = '目前開啟';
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
        cfg.textContent = `設定檔：${profile.config}`;
        meta.append(cfg);
      }
      if (profile.catalog) {
        const cat = document.createElement('span');
        cat.textContent = `清冊檔：${profile.catalog}`;
        meta.append(cat);
      }
      mainBtn.append(meta);
    }

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'recent-remove';
    removeBtn.title = `從最近開啟移除「${profile.name}」`;
    removeBtn.setAttribute('aria-label', `從最近開啟移除「${profile.name}」`);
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
    els.returnActiveBtn.textContent = `返回「${state.active_project_name}」`;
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
  setBusy(true, '正在開啟專案並啟動本機服務…');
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

els.openForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  const root = els.rootInput.value.trim();
  if (!root) {
    showError('請先選擇專案資料夾。');
    return;
  }
  const config = els.configInput.value.trim() || null;
  const catalog = els.catalogInput.value.trim() || null;
  const readOnly = Boolean(els.readonlyInput.checked);

  showError('');
  setBusy(true, '正在啟動專案服務，完成後會自動切換畫面…');
  try {
    await desktop.openProject({ root, config, catalog, read_only: readOnly }, relocatingProfileId);
  } catch (err) {
    showError(String(err));
    setBusy(false, '');
  }
});

els.pickRootBtn.addEventListener('click', async () => {
  const picked = await desktop.pickPath('root', els.rootInput.value.trim());
  if (picked) {
    els.rootInput.value = picked;
    showError('');
  }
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
  els.rootInput.focus();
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
  document.querySelector('[data-window="maximize"]').setAttribute('aria-label', state.maximized ? '還原' : '最大化');
}
paintWindow(desktopWindow.state);
desktopWindow.onState(paintWindow);
for (const button of document.querySelectorAll('[data-window]')) {
  button.addEventListener('click', () => desktopWindow.control(button.dataset.window));
}

refreshState().catch((err) => showError(String(err)));
