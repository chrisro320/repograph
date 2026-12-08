const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { parseArgs } = require('node:util');

function stat(file) {
  try { return fs.statSync(file); } catch { return null; }
}

function normalizeTarget({ root, config, catalog, read_only = false, judge_plugin }, cwd = process.cwd()) {
  function absolute(file) {
    const full = path.resolve(cwd, file);
    try { return fs.realpathSync(full); } catch { return full; }
  }
  if (typeof root !== 'string' || !root.trim()) throw new Error('請先選擇專案資料夾。');
  return {
    root: absolute(root), config: config ? absolute(config) : undefined,
    catalog: catalog ? absolute(catalog) : undefined, read_only, judge_plugin,
  };
}

function parseCommand(args, cwd) {
  const { values, positionals } = parseArgs({ args, strict: false, allowPositionals: true, options: {
    config: { type: 'string' }, catalog: { type: 'string' }, judge: { type: 'string' },
    'read-only': { type: 'boolean' }, launcher: { type: 'boolean' },
  } });
  if (values.launcher) return { launcher: true };
  const read_only = Boolean(values['read-only']);
  const { config, catalog, judge } = values;
  if (judge !== undefined && !/^[a-zA-Z0-9_-]{1,64}$/.test(judge)) throw new Error('--judge 只能填已啟用的判讀外掛識別碼，不能填入命令或路徑。');
  if (positionals.length) return { target: normalizeTarget({ root: positionals[0], config, catalog, read_only, judge_plugin: judge }, cwd) };
  if (config !== undefined || catalog !== undefined) throw new Error('指定 --config 或 --catalog 時必須一併提供專案資料夾路徑。');
  return { read_only, judge_plugin: judge };
}

function availability({ root, config, catalog, catalog_existed }) {
  const issues = [];
  if (!stat(root)?.isDirectory()) issues.push({ label: '專案資料夾', path: root, detail: '找不到此專案資料夾，可能是磁碟尚未掛載或路徑已變更。',
    message: `找不到專案資料夾 ${root}，可能是磁碟尚未掛載或路徑已變更。` });
  if (config && !stat(config)?.isFile()) issues.push({ label: '外部設定檔', path: config, detail: '找不到指定的外部 repograph.toml 設定檔。',
    message: `找不到外部設定檔 ${config}。` });
  if (catalog && !stat(path.dirname(catalog))?.isDirectory()) {
    issues.push({ label: '外部清冊目錄', path: catalog, detail: '清冊所在的目錄無法存取，可能是外接或網路磁碟離線。',
      message: `清冊所在的資料夾 ${path.dirname(catalog)} 無法存取，可能是外接或網路磁碟離線。` });
  } else if (catalog && catalog_existed && !stat(catalog)?.isFile()) {
    issues.push({ label: '外部清冊檔案', path: catalog, detail: '上次使用的清冊已不存在；為避免誤開空白清冊，請重新指定位置或確認磁碟已掛載。',
      message: `上次使用的清冊 ${catalog} 已不存在；為避免開成空白清冊，請先確認磁碟已掛載。` });
  }
  return issues;
}

function routeHash(hash) {
  return typeof hash === 'string' && hash.startsWith('#/') && Buffer.byteLength(hash) <= 512 && !/\p{Cc}/u.test(hash) ? hash : '';
}

const viewParams = {
  assets: new Set('q kind zone status category tag suggested suggestion ref cleanup sort orphan sets archived'.split(' ')),
  docs: new Set(['maturity', 'shelf']),
};
const maxViewProjects = 24;
const projectPrefLimits = { 'repograph.project.tree.open': 32 * 1024, 'repograph.project.navigation': 32 * 1024 };
const plainObject = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const boundedText = (value, limit) => typeof value === 'string' &&
  value.length <= limit && value.trim() && !/\p{Cc}/u.test(value);

function sanitizeViews(list) {
  if (!Array.isArray(list) || list.length > 30) return null;
  const views = [], ids = new Set();
  for (const entry of list) {
    if (!plainObject(entry)) return null;
    const { id, name, target, params, created_at } = entry;
    if (!boundedText(id, 128) || ids.has(id) || typeof name !== 'string' || /\p{Cc}/u.test(name) ||
        !boundedText(name.trim(), 80) || !boundedText(created_at, 128) ||
        (target !== 'assets' && target !== 'docs') || !plainObject(params)) return null;
    const pairs = Object.entries(params);
    if (pairs.some(([key, value]) => !viewParams[target].has(key) || !boundedText(value, 1024))) return null;
    ids.add(id);
    views.push({ id, name: name.trim(), target, params: Object.fromEntries(pairs), created_at });
  }
  return Buffer.byteLength(JSON.stringify(views)) <= 32 * 1024 ? views : null;
}

function touchViews(views, root, list) {
  delete views[root];
  if (list.length) views[root] = list;
  const roots = Object.keys(views);
  if (roots.length > maxViewProjects) delete views[roots[0]];
}

function dataDir() {
  const base = process.env.XDG_DATA_HOME;
  return path.join(base && path.isAbsolute(base) ? base : path.join(os.homedir(), '.local/share'), 'repograph');
}

function slug(root) {
  let out = '';
  for (const c of path.basename(root).toLowerCase()) {
    if (/^[a-z0-9]$/.test(c)) out += c;
    else if (out && !out.endsWith('-')) out += '-';
  }
  return out.replace(/-+$/, '');
}

function defaultCatalog(root, recent, data = dataDir()) {
  const base = slug(root);
  const taken = name => {
    const file = path.join(data, name, 'catalog.json');
    return recent.some(p => p.catalog === file && p.root !== root);
  };
  if (base && !taken(base)) return path.join(data, base, 'catalog.json');
  const short = createHash('sha256').update(root).digest('hex').slice(0, 8);
  return path.join(data, base ? `${base}-${short}` : `project-${short}`, 'catalog.json');
}

const cleanRecent = recent => recent.filter(plainObject).map(profile => {
  const clean = { ...profile };
  delete clean.judge;
  return clean;
});

class ProjectStore {
  constructor(file) {
    this.file = file;
    this.state = { version: 1, recent: [], prefs: {}, views: {} };
    const state = this.read();
    if (!state) return;
    const views = {};
    if (plainObject(state.views)) for (const [root, list] of Object.entries(state.views)) {
      const clean = root.trim() ? sanitizeViews(list) : null;
      if (clean) touchViews(views, path.resolve(root), clean);
    }
    this.state = { ...state, recent: cleanRecent(state.recent), views };
  }

  read() {
    try {
      const state = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(state.recent) && state.prefs && typeof state.prefs === 'object' ? state : null;
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('repograph-desktop: 無法讀取桌面設定：', err.message);
      return null;
    }
  }

  refresh() {
    const state = this.read();
    if (!state) return;
    this.state.recent = cleanRecent(state.recent);
    if (state.last_project_id === undefined) delete this.state.last_project_id;
    else this.state.last_project_id = state.last_project_id;
  }

  watch(onChange) {
    const dir = path.dirname(this.file);
    const name = path.basename(this.file);
    let timer;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const watcher = fs.watch(dir, (_event, changed) => {
        if (changed !== name) return;
        clearTimeout(timer);
        timer = setTimeout(() => { this.refresh(); onChange(); }, 120);
      });
      watcher.on('error', err => console.error('repograph-desktop: 無法監看桌面設定：', err.message));
      return () => { clearTimeout(timer); watcher.close(); };
    } catch (err) {
      console.error('repograph-desktop: 無法監看桌面設定：', err.message);
      return () => {};
    }
  }

  save() {
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600, flush: true });
      fs.renameSync(tmp, this.file);
      return true;
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      console.error('repograph-desktop: 無法儲存桌面設定：', err.message);
      return false;
    }
  }

  find(id) { return this.state.recent.find(p => p.id === id); }
  last() { return this.find(this.state.last_project_id) ?? this.state.recent[0]; }

  profile(target, name, relocated, hash) {
    const same = this.state.recent.find(p => p.root === target.root && (p.config ?? undefined) === target.config &&
      (p.catalog ?? undefined) === target.catalog && Boolean(p.read_only) === Boolean(target.read_only) &&
      (p.judge_plugin ?? undefined) === target.judge_plugin);
    const prior = relocated ?? same;
    const kept = { ...prior };
    for (const key of ['config', 'catalog', 'judge_plugin']) delete kept[key];
    return { ...kept, ...target, id: prior?.id ?? randomUUID(), name, last_hash: routeHash(hash ?? prior?.last_hash),
      last_opened_at: new Date().toISOString(), catalog_existed: Boolean(target.catalog &&
        (stat(target.catalog)?.isFile() || (same?.catalog_existed && !relocated))) };
  }

  record(profile) {
    this.refresh();
    this.state.recent = [profile, ...this.state.recent.filter(p => p.id !== profile.id)].slice(0, 12);
    this.state.last_project_id = profile.id;
    this.save();
  }

  update(id, patch) {
    this.refresh();
    const index = this.state.recent.findIndex(p => p.id === id);
    if (index === -1) return false;
    this.state.recent[index] = { ...this.state.recent[index], ...patch };
    return this.save();
  }

  remove(id) {
    this.refresh();
    const index = this.state.recent.findIndex(p => p.id === id);
    if (index === -1) return null;
    const [entry] = this.state.recent.splice(index, 1);
    if (this.state.last_project_id === id) this.state.last_project_id = this.state.recent[0]?.id;
    this.save();
    return { entry, index };
  }

  restore(entry, index) {
    this.refresh();
    if (this.find(entry.id)) return;
    this.state.recent.splice(Math.min(index, this.state.recent.length), 0, entry);
    this.state.recent = this.state.recent.slice(0, 12);
    this.save();
  }
  getViews(root) {
    if (typeof root !== 'string' || !root.trim()) return [];
    const key = path.resolve(root);
    const list = this.state.views[key];
    if (list) touchViews(this.state.views, key, list);
    return list ?? [];
  }

  setViews(root, list) {
    if (typeof root !== 'string' || !root.trim()) return false;
    this.refresh();
    const clean = sanitizeViews(list);
    if (!clean) return false;
    const key = path.resolve(root);
    if (!clean.length && !Object.hasOwn(this.state.views, key)) return true;
    const prev = this.state.views;
    const nextViews = { ...prev };
    touchViews(nextViews, key, clean);
    this.state.views = nextViews;
    if (!this.save()) {
      this.state.views = prev;
      return false;
    }
    return true;
  }

  mutateViews(root, op) {
    if (typeof root !== 'string' || !root.trim() || !plainObject(op)) {
      return { ok: false, error: '篩選條件操作格式無效。' };
    }
    const key = path.resolve(root);
    this.refresh();
    const current = this.getViews(key);
    let next;
    let removed;
    if (op.kind === 'save') {
      const candidate = sanitizeViews([op.view]);
      if (!candidate?.length) return { ok: false, error: '篩選條件內容格式無效。' };
      if (current.some(item => item.id === candidate[0].id)) return { ok: false, error: '篩選條件識別碼重複。' };
      if (current.length >= 30) return { ok: false, error: '最多可儲存 30 組篩選條件。' };
      next = [...current, candidate[0]];
    } else if (op.kind === 'rename') {
      if (!boundedText(op.id, 128) || typeof op.name !== 'string' || /\p{Cc}/u.test(op.name) || !boundedText(op.name.trim(), 80)) {
        return { ok: false, error: '清單名稱格式無效。' };
      }
      const idx = current.findIndex(item => item.id === op.id);
      if (idx === -1) return { ok: false, error: '找不到這組篩選條件。' };
      const name = op.name.trim();
      if (current[idx].name === name) return { ok: true, views: current };
      next = current.map((item, i) => i === idx ? { ...item, name } : item);
    } else if (op.kind === 'delete') {
      if (!boundedText(op.id, 128)) return { ok: false, error: '篩選條件識別碼無效。' };
      const index = current.findIndex(item => item.id === op.id);
      if (index === -1) return { ok: true, views: current, removed: null };
      removed = { view: current[index], index };
      next = current.filter((_, i) => i !== index);
    } else if (op.kind === 'restore') {
      const candidate = sanitizeViews([op.view]);
      if (!candidate?.length || !Number.isInteger(op.index) || op.index < 0) {
        return { ok: false, error: '無法復原這組篩選條件。' };
      }
      if (current.some(item => item.id === candidate[0].id)) return { ok: true, views: current };
      if (current.length >= 30) return { ok: false, error: '最多可儲存 30 組篩選條件。' };
      next = [...current];
      next.splice(Math.min(op.index, next.length), 0, candidate[0]);
    } else {
      return { ok: false, error: '不支援的篩選條件操作。' };
    }
    const clean = sanitizeViews(next);
    if (!clean) return { ok: false, error: '篩選條件儲存空間已滿或格式無效。' };
    if (!this.setViews(key, clean)) {
      return { ok: false, error: '無法將篩選條件寫入本機設定檔，請檢查磁碟與權限。' };
    }
    return { ok: true, views: clean, ...(removed !== undefined ? { removed } : {}) };
  }
  getProjectPrefs(root) {
    const prefs = this.state.project_prefs?.[path.resolve(root)];
    return Object.fromEntries(Object.entries(projectPrefLimits).flatMap(([key, limit]) => {
      const value = prefs?.[key];
      return typeof value === 'string' && Buffer.byteLength(value) <= limit ? [[key, value]] : [];
    }));
  }

  setProjectPref(root, key, value) {
    if (typeof key !== 'string' || !Object.hasOwn(projectPrefLimits, key) ||
        (value !== null && (typeof value !== 'string' || Buffer.byteLength(value) > projectPrefLimits[key]))) return false;
    this.refresh();
    const prefs = this.getProjectPrefs(root);
    if ((prefs[key] ?? null) === value) return true;
    if (value === null) delete prefs[key];
    else prefs[key] = value;
    const previous = this.state.project_prefs;
    this.state.project_prefs = { ...previous, [path.resolve(root)]: prefs };
    if (this.save()) return true;
    this.state.project_prefs = previous;
    return false;
  }

  setPref(key, value) {
    if (typeof key !== 'string' || !key.startsWith('repograph.') || key.startsWith('repograph.views.v1:') ||
        key.startsWith('repograph.project.') || key === 'repograph.mockReadOnly' || Buffer.byteLength(key) > 128 || /\p{Cc}/u.test(key)) return;
    this.refresh();
    const { prefs } = this.state;
    if (value === null) {
      if (!Object.hasOwn(prefs, key)) return;
      delete prefs[key];
    } else {
      if (typeof value !== 'string' || Buffer.byteLength(value) > 4096 || prefs[key] === value ||
          (!Object.hasOwn(prefs, key) && Object.keys(prefs).length >= 64)) return;
      prefs[key] = value;
    }
    this.save();
  }
}

module.exports = { ProjectStore, normalizeTarget, parseCommand, availability, routeHash, defaultCatalog };
