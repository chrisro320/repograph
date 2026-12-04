const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parseArgs } = require('node:util');

function stat(file) {
  try { return fs.statSync(file); } catch { return null; }
}

function normalizeTarget({ root, config, catalog, read_only = false, judge }, cwd = process.cwd()) {
  function absolute(file) {
    const full = path.resolve(cwd, file);
    try { return fs.realpathSync(full); } catch { return full; } // May be on an offline disk.
  }
  if (typeof root !== 'string' || !root.trim()) throw new Error('請先選擇專案資料夾。');
  return {
    root: absolute(root), config: config ? absolute(config) : undefined,
    catalog: catalog ? absolute(catalog) : undefined, read_only, judge: judge?.trim() || undefined,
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
  if (positionals.length) return { target: normalizeTarget({ root: positionals[0], config, catalog, read_only, judge }, cwd) };
  if (config !== undefined || catalog !== undefined) throw new Error('指定 --config 或 --catalog 時必須一併提供專案資料夾路徑。');
  return { read_only, judge };
}

function availability({ root, config, catalog, catalog_existed }) {
  const issues = [];
  if (!stat(root)?.isDirectory()) issues.push({ label: '專案資料夾', path: root, detail: '找不到此專案資料夾，可能是磁碟尚未掛載或路徑已變更。' });
  if (config && !stat(config)?.isFile()) issues.push({ label: '外部設定檔', path: config, detail: '找不到指定的外部 repograph.toml 設定檔。' });
  if (catalog && !stat(path.dirname(catalog))?.isDirectory()) {
    issues.push({ label: '外部清冊目錄', path: catalog, detail: '清冊所在的目錄無法存取，可能是外接或網路磁碟離線。' });
  } else if (catalog && catalog_existed && !stat(catalog)?.isFile()) {
    issues.push({ label: '外部清冊檔案', path: catalog, detail: '上次使用的清冊已不存在；為避免誤開空白清冊，請重新指定位置或確認磁碟已掛載。' });
  }
  return issues;
}

function routeHash(hash) {
  return typeof hash === 'string' && hash.startsWith('#/') && Buffer.byteLength(hash) <= 512 && !/\p{Cc}/u.test(hash) ? hash : '';
}

class ProjectStore {
  constructor(file) {
    this.file = file;
    this.state = { version: 1, recent: [], prefs: {} };
    try {
      const state = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(state.recent) && state.prefs && typeof state.prefs === 'object') this.state = state;
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('repograph-desktop: 無法讀取桌面設定：', err.message);
    }
  }

  save() {
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600, flush: true });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      console.error('repograph-desktop: 無法儲存桌面設定：', err.message);
    }
  }

  find(id) { return this.state.recent.find(p => p.id === id); }
  last() { return this.find(this.state.last_project_id) ?? this.state.recent[0]; }

  // A candidate isn't recorded (including relocation) until its page has loaded.
  profile(target, name, relocated, hash) {
    const same = this.state.recent.find(p => p.root === target.root && p.config === target.config &&
      p.catalog === target.catalog && p.read_only === target.read_only && p.judge === target.judge);
    const prior = relocated ?? same;
    return { ...target, id: prior?.id ?? randomUUID(), name, last_hash: routeHash(hash ?? prior?.last_hash),
      last_opened_at: new Date().toISOString(), catalog_existed: Boolean(target.catalog &&
        (stat(target.catalog)?.isFile() || (same?.catalog_existed && !relocated))) };
  }

  record(profile) {
    this.state.recent = [profile, ...this.state.recent.filter(p => p.id !== profile.id)].slice(0, 12);
    this.state.last_project_id = profile.id;
    this.save();
  }

  remove(id) {
    this.state.recent = this.state.recent.filter(p => p.id !== id);
    if (this.state.last_project_id === id) this.state.last_project_id = this.state.recent[0]?.id;
    this.save();
  }

  setPref(key, value) {
    if (typeof key !== 'string' || !key.startsWith('repograph.') || key === 'repograph.mockReadOnly' ||
        Buffer.byteLength(key) > 128 || /\p{Cc}/u.test(key)) return;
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

module.exports = { ProjectStore, normalizeTarget, parseCommand, availability, routeHash };
