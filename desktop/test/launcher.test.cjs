const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { setImmediate: settle } = require('node:timers/promises');
const { runInNewContext } = require('node:vm');
const test = require('node:test');

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.dataset = {};
    this.listeners = new Map();
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.open = false;
    this.classes = new Set();
    this.classList = {
      add: (...names) => names.forEach(name => this.classes.add(name)),
      remove: (...names) => names.forEach(name => this.classes.delete(name)),
      toggle: (name, force) => {
        const next = force ?? !this.classes.has(name);
        if (next) this.classes.add(name); else this.classes.delete(name);
        return next;
      },
      contains: name => this.classes.has(name),
    };
  }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  dispatch(type) { return this.listeners.get(type)?.({ preventDefault() {}, stopPropagation() {} }); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(selector === 'button' && child.tagName === 'BUTTON' ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  setAttribute(name, value) { this[name] = value; }
  toggleAttribute() {}
  focus() {}
}

async function launcher(overrides = {}) {
  const html = readFileSync(join(__dirname, '../launcher/index.html'), 'utf8');
  const elements = new Map();
  for (const [, tag, id] of html.matchAll(/<(\w+)[^>]*\bid="([^"]+)"/g)) elements.set(id, new Element(tag));
  const maximize = new Element('button');
  const document = {
    documentElement: new Element('html'),
    getElementById: id => elements.get(id),
    createElement: tag => new Element(tag),
    querySelector: () => maximize,
    querySelectorAll: () => [],
  };
  const opens = [], recents = [];
  const desktop = {
    messages: {},
    getState: async () => ({ recent: [], prefs: {} }),
    pickPath: async () => null,
    openProject: async (target, id) => { opens.push({ target: JSON.parse(JSON.stringify(target)), id }); },
    openRecent: async id => { recents.push(id); },
    removeRecent: async () => {},
    clearOffline: async () => {},
    returnToActive: async () => {},
    setTheme: async () => {},
    ...overrides,
  };
  const window = {
    repographLauncher: desktop,
    repographWindow: { state: { maximized: false }, onState() {}, control() {} },
    matchMedia: () => ({ matches: false }),
  };
  runInNewContext(readFileSync(join(__dirname, '../launcher/launcher.js'), 'utf8'), { document, window });
  await settle();
  return { html, elements, desktop, opens, recents, el: id => elements.get(id) };
}

test('choosing a project folder opens it immediately; cancellation leaves the form unchanged', async () => {
  const app = await launcher({ pickPath: async () => '/chosen/project ' });
  assert.match(app.html, /id="pick-root-btn"[^>]*class="button primary"/);
  assert.ok(app.html.indexOf('id="pick-root-btn"') < app.html.indexOf('id="advanced-settings"'));
  assert.ok(app.html.indexOf('id="submit-open-btn"') > app.html.indexOf('id="advanced-settings"'));
  await app.el('pick-root-btn').dispatch('click');
  assert.deepEqual(app.opens, [{ target: { root: '/chosen/project ', config: null, catalog: null, read_only: false }, id: null }]);

  const cancelled = await launcher();
  cancelled.el('root-input').value = '/existing';
  cancelled.el('config-input').value = '/custom.toml';
  cancelled.el('error-banner').textContent = 'existing error';
  await cancelled.el('pick-root-btn').dispatch('click');
  assert.deepEqual(cancelled.opens, []);
  assert.equal(cancelled.el('root-input').value, '/existing');
  assert.equal(cancelled.el('config-input').value, '/custom.toml');
  assert.equal(cancelled.el('error-banner').textContent, 'existing error');
  assert.equal(cancelled.el('pick-root-btn').disabled, false);
});

test('advanced settings apply to the picker and a manually entered path can still be submitted', async () => {
  const app = await launcher({ pickPath: async () => '/project' });
  app.el('advanced-settings').open = true;
  app.el('config-input').value = ' /config.toml ';
  app.el('catalog-input').value = ' /catalog.json ';
  app.el('readonly-input').checked = true;
  await app.el('pick-root-btn').dispatch('click');
  assert.deepEqual(app.opens, [{ target: { root: '/project', config: '/config.toml', catalog: '/catalog.json', read_only: true }, id: null }]);

  const manual = await launcher();
  manual.el('root-input').value = ' /typed/project ';
  manual.el('config-input').value = '/config.toml';
  manual.el('open-form').dispatch('submit');
  await settle();
  assert.deepEqual(manual.opens, [{ target: { root: '/typed/project', config: '/config.toml', catalog: null, read_only: false }, id: null }]);
});

test('relocation keeps the profile options; cancelling relocation clears them for a new project', async () => {
  const profile = { id: 'lost', name: 'Lost', root: '/old', config: '/old.toml', catalog: '/old.json', read_only: true };
  const state = { recent: [], prefs: {}, offline: { profile, issues: [{ label: 'missing', path: '/old', detail: 'missing' }] } };
  const relocated = await launcher({ getState: async () => state, pickPath: async () => '/new' });
  relocated.el('relocate-btn').dispatch('click');
  assert.equal(relocated.el('advanced-settings').open, true);
  await relocated.el('pick-root-btn').dispatch('click');
  assert.deepEqual(relocated.opens, [{ target: { root: '/new', config: '/old.toml', catalog: '/old.json', read_only: true }, id: 'lost' }]);

  const cancelled = await launcher({ getState: async () => state, pickPath: async () => '/other' });
  cancelled.el('relocate-btn').dispatch('click');
  cancelled.el('cancel-relocate-btn').dispatch('click');
  assert.equal(cancelled.el('advanced-settings').open, false);
  await cancelled.el('pick-root-btn').dispatch('click');
  assert.deepEqual(cancelled.opens, [{ target: { root: '/other', config: null, catalog: null, read_only: false }, id: null }]);
});

test('recent entries remain single-click and picker and opening failures permit retry', async () => {
  const profile = { id: 'recent', name: 'Recent', root: '/recent', config: null, catalog: null, read_only: false };
  const recent = await launcher({ getState: async () => ({ recent: [profile], prefs: {} }) });
  await recent.el('recent-list').children[0].children[0].dispatch('click');
  assert.deepEqual(recent.recents, ['recent']);

  const app = await launcher({ pickPath: async () => { throw new Error('picker failed'); } });
  await app.el('pick-root-btn').dispatch('click');
  assert.match(app.el('error-banner').textContent, /picker failed/);
  assert.equal(app.el('pick-root-btn').disabled, false);
  app.desktop.pickPath = async () => '/retry';
  app.desktop.openProject = async () => { throw new Error('open failed'); };
  await app.el('pick-root-btn').dispatch('click');
  assert.match(app.el('error-banner').textContent, /open failed/);
  assert.equal(app.el('pick-root-btn').disabled, false);
  app.desktop.openProject = async (target, id) => app.opens.push({ target: JSON.parse(JSON.stringify(target)), id });
  await app.el('pick-root-btn').dispatch('click');
  assert.equal(app.opens[0].target.root, '/retry');
});
