import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window, type HTMLDivElement as HappyDiv } from 'happy-dom';
import { act, createElement, useState } from 'react';
import type { ReactElement } from 'react';
import type { createRoot as CreateRoot, Root } from 'react-dom/client';
import type { JudgeModel, JudgeToolConfig, Meta, PackState, PluginDetail, PluginList, ProjectList } from '@contract';
import type * as ApiModule from '../src/api';
import type { Plugins as PluginsComponent } from '../src/features/settings/Plugins';
import { settingsView } from '../src/features/settings/pluginPresentation';
import type { ModelEditor as ModelEditorComponent } from '../src/features/settings/ModelEditor';
import type { ModelSources as ModelSourcesComponent } from '../src/features/settings/ModelSources';
import { Switch } from '../src/design/ui';
import type { useModelOrder as useModelOrderHook } from '../src/features/settings/useModelOrder';
import type { ProjectSwitcher as ProjectSwitcherComponent } from '../src/app/ProjectSwitcher';

const win = new Window({ url: 'http://127.0.0.1/' });
const doc = win.document;
const meta = {
  version: '1', repo_name: '目前專案', repo_root: '/current', project_name: '目前專案', read_only: false,
  catalog_writable: true, project_session: 'session', switchable: true, catalog_version: 0, catalog_revision: null,
  scan: { state: 'ready', version: 0, files: 0, bytes: 0, carried: 0, completed_at: null },
  watch: { state: 'active', since: null, error: null }, hygiene: { state: 'ready' },
  checks: { running: false, finished: 0, plugins: [] }, extracts: { running: false, finished: 0, plugins: [] },
  panels: [], previewers: [],
};
const projectList: ProjectList = { current_id: 'current', recent: [
  { id: 'current', name: '目前專案', root: '/current', config: null, catalog: null, read_only: false, last_opened_at: null, issue: null },
  { id: 'broken', name: '其他專案', root: '/other', config: null, catalog: null, read_only: false, last_opened_at: null, issue: '資料夾原本不存在' },
  { id: 'third', name: '第三專案', root: '/third', config: null, catalog: null, read_only: false, last_opened_at: null, issue: null },
] };
const bridge = {
  list: async () => projectList,
  open: async (_id: string) => {},
  remove: async (_id: string) => projectList,
  restore: async (_id: string) => projectList,
  addFolder: async () => {},
  setReadOnly: async (_readOnly: boolean) => {},
  openLauncher: async () => {},
};
let apiMod: typeof ApiModule;
let Plugins: typeof PluginsComponent;
let ModelEditor: typeof ModelEditorComponent;
let ModelSources: typeof ModelSourcesComponent;
let useModelOrder: typeof useModelOrderHook;
let ProjectSwitcher: typeof ProjectSwitcherComponent;
let createRoot: typeof CreateRoot;
let root: Root | undefined;
let mount: HappyDiv;
let nextFrame = 0;

before(async () => {
  Object.assign(win, { repographProjects: bridge });
  Object.assign(globalThis, {
    window: win, document: doc, localStorage: win.localStorage, sessionStorage: win.sessionStorage,
    HTMLElement: win.HTMLElement, HTMLInputElement: win.HTMLInputElement, HTMLButtonElement: win.HTMLButtonElement,
    HTMLDialogElement: win.HTMLDialogElement, Element: win.Element, Node: win.Node, NodeFilter: win.NodeFilter,
    Event: win.Event, ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver,
    getComputedStyle: win.getComputedStyle.bind(win), CSS: win.CSS, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: () => ++nextFrame, cancelAnimationFrame: () => {},
    fetch: async () => Response.json(meta),
  });
  Object.defineProperties(win.HTMLElement.prototype, {
    getAnimations: { value: () => [] },
    animate: { value: () => ({ cancel() {} }) },
    showPopover: { value: () => {} },
    hidePopover: { value: () => {} },
    showModal: { value(this: HTMLElement) { this.setAttribute('open', ''); } },
    close: { value(this: HTMLElement) { this.removeAttribute('open'); } },
  });
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(() => { hooks.deregister(); return win.close(); });
  createRoot = (await import('react-dom/client')).createRoot;
  apiMod = await import('../src/api');
  Plugins = (await import('../src/features/settings/Plugins')).Plugins;
  ModelEditor = (await import('../src/features/settings/ModelEditor')).ModelEditor;
  ModelSources = (await import('../src/features/settings/ModelSources')).ModelSources;
  useModelOrder = (await import('../src/features/settings/useModelOrder')).useModelOrder;
  ProjectSwitcher = (await import('../src/app/ProjectSwitcher')).ProjectSwitcher;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  mount?.remove();
  doc.body.innerHTML = '';
  win.sessionStorage.clear();
});

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => { await setImmediate(); });
}

async function render(node: ReactElement) {
  mount = doc.createElement('div');
  doc.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => { root!.render(node); });
  await settle();
}

const baseList: PluginList = {
  installed: [], recommended_missing: ['reader', 'external'], read_only: false, warning: null, packs: [],
  bundled: [{ id: 'reader', name: '閱讀器', description: '閱讀檔案', permissions: [], version: '1', path: '/bundles/reader', status: 'not_installed' }],
};

function pack(name: string, label: string, required_by: string[], project_default: boolean, choice: boolean | null): PackState {
  return { name, label, description: '', recommended_plugins: [], source: 'bundled', path: `/packs/${name}.toml`,
    enabled: true, project_default, choice, required_by, suggested: false, dismissed: false, impact: null, evidence: [] };
}

function packFixture() {
  const rows = [pack('base', '基礎規則', ['middle'], true, null), pack('middle', '中層規則', ['top'], true, null), pack('top', '頂層規則', [], false, true)];
  const choices = new Map(rows.map(row => [row.name, row.choice]));
  function states() {
    const enabled = new Set(rows.filter(row => choices.get(row.name) ?? row.project_default).map(row => row.name));
    if (enabled.has('top')) enabled.add('middle');
    if (enabled.has('middle')) enabled.add('base');
    return rows.map(row => ({ ...row, choice: choices.get(row.name) ?? null, enabled: enabled.has(row.name),
      required_by: row.required_by.filter(name => enabled.has(name)) }));
  }
  return { states, choices };
}

test('the shared switch uses a native checkbox, checkmark and disabled busy state', async () => {
  const changes: boolean[] = [];
  function Harness({ busy, disabled }: { busy: boolean; disabled: boolean }) {
    const [checked, setChecked] = useState(false);
    return createElement(Switch, { checked, busy, disabled, label: '分類', 'aria-label': '切換分類', onChange: next => { changes.push(next); setChecked(next); } });
  }
  await render(createElement(Harness, { busy: false, disabled: false }));
  const toggle = mount.querySelector('[role="switch"]') as unknown as HTMLInputElement;
  assert.equal(toggle.type, 'checkbox');
  assert.equal(toggle.checked, false);
  assert.equal(toggle.getAttribute('aria-label'), '切換分類');
  assert.equal(mount.querySelector('.switch-thumb svg'), null);
  await act(async () => toggle.click());
  assert.equal(toggle.checked, true);
  assert.ok(mount.querySelector('.switch-thumb svg'));
  await act(async () => root!.render(createElement(Harness, { busy: true, disabled: false })));
  assert.equal(toggle.disabled, false);
  assert.equal(toggle.getAttribute('aria-disabled'), 'true');
  assert.equal(toggle.getAttribute('aria-busy'), 'true');
  toggle.focus();
  assert.equal(doc.activeElement, toggle);
  await act(async () => toggle.click());
  assert.equal(toggle.checked, true);
  assert.deepEqual(changes, [true]);
  await act(async () => root!.render(createElement(Harness, { busy: false, disabled: true })));
  assert.equal(toggle.disabled, true);
  assert.equal(toggle.getAttribute('aria-busy'), null);
  await act(async () => root!.render(createElement(Harness, { busy: false, disabled: false })));
  await act(async () => toggle.click());
  assert.equal(toggle.checked, false);
  assert.deepEqual(changes, [true, false]);
});

test('rule packs have a dedicated settings route independent of model selection', () => {
  assert.equal(settingsView(new URLSearchParams()), 'plugins');
  assert.equal(settingsView(new URLSearchParams('section=packs')), 'packs');
  assert.equal(settingsView(new URLSearchParams('section=packs&tool=reader')), 'packs');
  assert.equal(settingsView(new URLSearchParams('tool=reader')), 'models');
});

test('plugin cards show one detail below the inventory, skipping empty groups and retaining selection across tabs', async () => {
  const judge: PluginDetail = {
    id: 'reader', name: '閱讀器', description: '讀取文件', source: 'package', author: '測試', author_verified: false, source_url: null,
    version: '1', extensions: [{ point: 'judge', version: 1 }], permissions: [{ kind: 'read', target: '文件', purpose: '閱讀' }],
    permissions_approved: true, enabled: true, recommended: false, revision: '1', previous_version: null, last_result: null, programs: [],
  };
  const assistant: PluginDetail = { ...judge, id: 'assistant', name: '助理', extensions: [{ point: 'assistant', version: 1 }], permissions: [] };
  const list = { ...baseList, recommended_missing: [], installed: [judge, assistant], packs: packFixture().states() };
  const panel = (view: 'plugins' | 'packs') => createElement(Plugins, { view, list, readOnly: false, project: '專案', reload: () => {} });
  await render(panel('plugins'));
  assert.equal(mount.querySelectorAll('.plugin-group').length, 1);
  assert.equal(mount.querySelectorAll('.plugin-row').length, 2);
  assert.equal(mount.querySelector('.plugin-packs'), null);
  assert.equal(mount.querySelector('.plugin-state'), null);
  assert.equal(mount.querySelector('.plugin-inventory + .plugin-detail h2')?.textContent, judge.name);
  assert.ok(mount.querySelector('.plugin-access .plugin-permissions'));
  await act(async () => { mount.querySelectorAll('button.plugin-row-main')[1].click(); });
  assert.equal(mount.querySelector('.plugin-detail h2')?.textContent, assistant.name);
  assert.equal(mount.querySelector('.plugin-access'), null);
  await act(async () => root!.render(panel('packs')));
  assert.equal(mount.querySelector('.plugin-detail'), null);
  assert.equal(mount.querySelectorAll('.pack-row').length, 3);
  await act(async () => root!.render(panel('plugins')));
  assert.equal(mount.querySelector('.plugin-detail h2')?.textContent, assistant.name);
});

test('an empty plugin registry keeps installation available without empty sections', async () => {
  await render(createElement(Plugins, { view: 'plugins', list: { ...baseList, recommended_missing: [] }, readOnly: false, project: '專案', reload: () => {} }));
  assert.equal(mount.querySelector('.plugin-group, .plugin-detail, .plugin-packs'), null);
  await act(async () => { mount.querySelector('button[data-plugin-install]')!.click(); });
  assert.ok(mount.querySelector('dialog[open] .plugin-form'));
});

test('recommended bundled plugins install from their supplied path and failures appear beside the button', async t => {
  const paths: string[] = [];
  const mock = t.mock.method(apiMod.api, 'installPlugin', async input => {
    paths.push(input.path);
    throw new apiMod.RequestError(400, 'bad_request', '外掛資料夾無法讀取。');
  });
  await render(createElement(Plugins, { view: 'plugins', list: baseList, readOnly: false, project: '專案', reload: () => {} }));
  const button = mount.querySelector('button[aria-label="安裝 reader"]') as unknown as HTMLButtonElement;
  assert.equal(button.disabled, false);
  assert.equal(button.closest('li')?.querySelector('[role="switch"]'), null);
  await act(async () => { button.click(); });
  await settle();
  assert.deepEqual(paths, ['/bundles/reader']);
  assert.equal(button.closest('li')?.querySelector('[role="alert"]')?.textContent, '外掛資料夾無法讀取。');
  mock.mock.restore();
});

test('a recommendation without a bundled path opens the existing installer and posts the chosen path', async t => {
  const paths: string[] = [];
  t.mock.method(apiMod.api, 'installPlugin', async input => {
    paths.push(input.path);
    return { id: 'external', name: '外掛', enabled: false } as PluginDetail;
  });
  await render(createElement(Plugins, { view: 'plugins', list: baseList, readOnly: false, project: '專案', reload: () => {} }));
  await act(async () => { (mount.querySelector('button[aria-label="安裝 external"]') as unknown as HTMLButtonElement).click(); });
  const dialog = mount.querySelector('dialog')!;
  const submit = dialog.querySelector('button[type="submit"]') as unknown as HTMLButtonElement;
  assert.equal(submit.disabled, false);
  await act(async () => { submit.click(); });
  assert.equal(dialog.querySelector('[role="alert"]')?.textContent, '請選擇外掛資料夾');
  const input = dialog.querySelector('input') as unknown as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(input, '/outside/plugin');
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
  await act(async () => { submit.click(); });
  await settle();
  assert.deepEqual(paths, ['/outside/plugin']);
});

test('rule packs are immediately available in their tab with file details separate from project controls', async () => {
  const ordinary = { ...pack('ai', 'AI / ML 研究與評測倉庫', [], false, null), enabled: false,
    description: 'Notebook', path: `/tmp/.mount_Repograph/resources/packs/${'a'.repeat(128)}.toml` };
  const suggested = { ...pack('docs', '文件', [], false, null), source: 'user' as const, enabled: false, suggested: true };
  const list = { ...baseList, packs: [ordinary, suggested, ...packFixture().states()] };
  await render(createElement(Plugins, { view: 'packs', list, readOnly: false, project: '專案', reload: () => {} }));
  assert.equal(mount.querySelector('.plugin-inventory, .plugin-detail, [data-plugin-install]'), null);
  const rows = mount.querySelector('.plugin-packs ul')!;
  assert.equal(rows.hidden, false);
  assert.match(mount.querySelector('.plugin-heading h2')!.textContent!, /3 \/ 5/);
  const [first, second] = rows.querySelectorAll('li');
  assert.equal(first.querySelector('summary')?.textContent, ordinary.label);
  assert.equal(first.querySelector('details')?.hasAttribute('open'), false);
  assert.equal(first.querySelector('details code')?.textContent, ordinary.path);
  assert.equal(first.querySelector('details p')?.textContent, ordinary.description);
  assert.equal(first.querySelector('details button'), null);
  assert.equal((first.querySelector('[role="switch"]') as unknown as HTMLInputElement).checked, false);
  assert.match(first.querySelector('.pack-action')!.getAttribute('aria-label')!, /複製到你的規則包/);
  assert.match(second.querySelector('summary')!.textContent!, /建議啟用/);
  assert.match(second.querySelector('.pack-action')!.getAttribute('aria-label')!, /移除/);
});

test('read-only plugin settings keep write controls visible with an unlock action', async () => {
  const props = { list: { ...baseList, packs: packFixture().states() }, readOnly: true, project: '專案', reload: () => {} };
  await render(createElement(Plugins, { ...props, view: 'plugins' }));
  assert.equal((mount.querySelector('button[aria-label="安裝 reader"]') as unknown as HTMLButtonElement).disabled, true);
  assert.ok(mount.querySelector('.access-note'));
  await act(async () => root!.render(createElement(Plugins, { ...props, view: 'packs' })));
  assert.match(mount.querySelector('.plugin-heading button:disabled')!.textContent!, /匯入規則包/);
  assert.ok(mount.querySelector('.pack-action:disabled'));
  assert.ok(mount.querySelector('.pack-row [role="switch"]:disabled'));
  assert.ok(mount.querySelector('.pack-row summary'));
  assert.match(mount.querySelector('.access-note')!.textContent!, /唯讀模式/);
  assert.ok([...mount.querySelectorAll('.access-note button')].some(button => button.textContent === '解除唯讀'));
});

test('the shared access notice handles unlock progress and failures', async t => {
  let pending = Promise.withResolvers<void>(), calls = 0;
  t.mock.method(bridge, 'setReadOnly', readOnly => {
    assert.equal(readOnly, false);
    calls++;
    return pending.promise;
  });
  await render(createElement(Plugins, { view: 'plugins', list: baseList, readOnly: true, project: '專案', reload: () => {} }));
  assert.equal(mount.querySelectorAll('.access-note').length, 1);
  const note = mount.querySelector('.access-note')!;
  assert.ok(note.querySelector('svg[aria-hidden="true"]'));
  const unlock = note.querySelector('button') as unknown as HTMLButtonElement;
  assert.ok(unlock);
  await act(async () => unlock.click());
  assert.equal(unlock.disabled, true);
  assert.equal(calls, 1);
  await act(async () => pending.reject(new Error('解除失敗')));
  assert.equal(unlock.disabled, false);
  assert.match(note.querySelector('[role="alert"]')?.textContent ?? '', /解除失敗/);
  pending = Promise.withResolvers<void>();
  await act(async () => unlock.click());
  assert.equal(unlock.disabled, true);
  assert.equal(note.querySelector('[role="alert"]'), null);
  await act(async () => pending.resolve());
  assert.equal(unlock.disabled, false);
  assert.equal(calls, 2);
});

test('dependent packs can be disabled recursively in one action and restored together', async t => {
  const fixture = packFixture(), calls: Array<[string, boolean | null]> = [];
  t.mock.method(apiMod.api, 'choosePack', async (name, input) => {
    calls.push([name, input.choice]);
    fixture.choices.set(name, input.choice);
    return fixture.states();
  });
  await render(createElement(Plugins, { view: 'packs', list: { ...baseList, packs: fixture.states() }, readOnly: false, project: '專案', reload: () => {} }));
  const toggle = mount.querySelector('[role="switch"][aria-label="基礎規則：本專案開關"]') as unknown as HTMLInputElement;
  const row = toggle.closest('li')!;
  assert.equal(toggle.disabled, false);
  assert.match(row.textContent!, /由「中層規則」使用中/);
  const together = [...row.querySelectorAll('button')].find(button => button.textContent === '一併停用')!;
  await act(async () => { together.click(); });
  await settle();
  assert.deepEqual(calls, [['top', null], ['middle', false], ['base', false]]);
  assert.deepEqual(fixture.states().map(item => item.enabled), [false, false, false]);
  const undo = [...mount.querySelectorAll('button')].find(button => button.textContent?.includes('復原'))!;
  assert.ok(undo);
  await act(async () => { undo.click(); });
  await settle();
  assert.deepEqual(calls.slice(3), [['base', null], ['middle', null], ['top', true]]);
  assert.deepEqual(fixture.states().map(item => item.enabled), [true, true, true]);
});

test('a rejected dependent pack change rolls back earlier changes and reports the reason beside its switch', async t => {
  const fixture = packFixture(), calls: Array<[string, boolean | null]> = [];
  t.mock.method(apiMod.api, 'choosePack', async (name, input) => {
    calls.push([name, input.choice]);
    if (name === 'middle' && input.choice === false) throw new apiMod.RequestError(400, 'bad_request', '中層規則無法停用。');
    fixture.choices.set(name, input.choice);
    return fixture.states();
  });
  await render(createElement(Plugins, { view: 'packs', list: { ...baseList, packs: fixture.states() }, readOnly: false, project: '專案', reload: () => {} }));
  const toggle = mount.querySelector('[role="switch"][aria-label="基礎規則：本專案開關"]') as unknown as HTMLInputElement;
  await act(async () => { toggle.click(); });
  await settle();
  assert.deepEqual(calls, [['top', null], ['middle', false], ['top', true]]);
  assert.deepEqual(fixture.states().map(item => item.enabled), [true, true, true]);
  assert.equal(toggle.closest('li')?.querySelector('[role="alert"]')?.textContent, '中層規則無法停用。');
});

test('shared recursive dependents are disabled only once', async t => {
  const rows = [pack('base', '基礎', ['left', 'right'], true, null), pack('left', '左側', ['top'], true, null),
    pack('right', '右側', ['top'], true, null), pack('top', '頂層', [], true, null)];
  const calls: string[] = [];
  t.mock.method(apiMod.api, 'choosePack', async (name, input) => {
    calls.push(name);
    const selected = rows.find(row => row.name === name)!;
    selected.choice = input.choice;
    selected.enabled = input.choice ?? selected.project_default;
    return rows;
  });
  await render(createElement(Plugins, { view: 'packs', list: { ...baseList, packs: rows }, readOnly: false, project: '專案', reload: () => {} }));
  await act(async () => { (mount.querySelector('[role="switch"][aria-label="基礎：本專案開關"]') as unknown as HTMLInputElement).click(); });
  await settle();
  assert.deepEqual(calls, ['top', 'left', 'right', 'base']);
});

test('a pack that remains required after a concurrent change reports the problem and restores its previous choice', async t => {
  const row = pack('base', '基礎', [], true, null), calls: Array<boolean | null> = [];
  t.mock.method(apiMod.api, 'choosePack', async (_name, input) => {
    calls.push(input.choice);
    return [{ ...row, choice: input.choice, enabled: true }];
  });
  await render(createElement(Plugins, { view: 'packs', list: { ...baseList, packs: [row] }, readOnly: false, project: '專案', reload: () => {} }));
  const toggle = mount.querySelector('[role="switch"][aria-label="基礎：本專案開關"]') as unknown as HTMLInputElement;
  await act(async () => { toggle.click(); });
  await settle();
  assert.deepEqual(calls, [false, null]);
  assert.equal(toggle.closest('li')?.querySelector('[role="alert"]')?.textContent, '「基礎」仍由其他規則包使用。');
});

test('a manually typed program path applies on Enter and can be undone', async t => {
  const program = { name: 'pandoc', purpose: '閱讀', path: null, custom: false, problem: '未找到' };
  const plugin: PluginDetail = { id: 'reader', name: '閱讀器', description: '讀取', source: 'package', author: '作者',
    author_verified: false, source_url: null, version: '1', extensions: [{ point: 'panel', version: 1 }],
    permissions: [{ kind: 'exec', target: 'pandoc', purpose: '閱讀' }], permissions_approved: true, enabled: true,
    recommended: false, revision: '1', previous_version: null, last_result: null, programs: [program] };
  const paths: string[] = [], cleared: string[] = [];
  t.mock.method(apiMod.api, 'setPluginProgram', async (_id, _name, input) => {
    paths.push(input.path);
    return { ...plugin, programs: [{ ...program, path: input.path, custom: true, problem: null }] };
  });
  t.mock.method(apiMod.api, 'clearPluginProgram', async (_id, name) => { cleared.push(name); return plugin; });
  await render(createElement(Plugins, { view: 'plugins', list: { ...baseList, installed: [plugin], recommended_missing: [] }, readOnly: false, project: '專案', reload: () => {} }));
  const choose = [...mount.querySelectorAll('button')].find(button => button.textContent?.includes('指定程式位置'))!;
  await act(async () => { choose.click(); });
  const input = mount.querySelector('dialog input') as unknown as HTMLInputElement;
  assert.ok(input);
  assert.equal(mount.querySelector('dialog button[type="submit"]'), null);
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(input, '/usr/local/bin/pandoc');
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await settle();
  assert.deepEqual(paths, ['/usr/local/bin/pandoc']);
  assert.equal(mount.querySelector('dialog[open]'), null);
  const undo = mount.querySelector('button[data-manage-undo]') as unknown as HTMLButtonElement;
  assert.ok(undo);
  await act(async () => { undo.click(); });
  await settle();
  assert.deepEqual(cleared, ['pandoc']);
});

test('a typed program path applies on blur without a submit button', async t => {
  const program = { name: 'pandoc', purpose: '閱讀', path: null, custom: false, problem: '未找到' };
  const plugin: PluginDetail = { id: 'reader', name: '閱讀器', description: '讀取', source: 'package', author: '作者',
    author_verified: false, source_url: null, version: '1', extensions: [{ point: 'panel', version: 1 }],
    permissions: [{ kind: 'exec', target: 'pandoc', purpose: '閱讀' }], permissions_approved: true, enabled: true,
    recommended: false, revision: '1', previous_version: null, last_result: null, programs: [program] };
  const paths: string[] = [];
  t.mock.method(apiMod.api, 'setPluginProgram', async (_id, _name, input) => {
    paths.push(input.path);
    return { ...plugin, programs: [{ ...program, path: input.path, custom: true, problem: null }] };
  });
  await render(createElement(Plugins, { view: 'plugins', list: { ...baseList, installed: [plugin], recommended_missing: [] }, readOnly: false, project: '專案', reload: () => {} }));
  await act(async () => { [...mount.querySelectorAll('button')].find(button => button.textContent?.includes('指定程式位置'))!.click(); });
  const input = mount.querySelector('dialog input') as unknown as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(input, '/usr/local/bin/pandoc');
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    input.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true }));
  });
  await settle();
  assert.deepEqual(paths, ['/usr/local/bin/pandoc']);
  assert.equal(mount.querySelector('dialog[open]'), null);
  assert.ok(mount.querySelector('button[data-manage-undo]'));
});

const sourceConfig: JudgeToolConfig = {
  model_order: [], key_status: 'configured',
  sources: [{ id: 'openai', kind: 'openai', label: 'OpenAI', base: 'https://old.example/v1', key_status: 'configured', local: false }],
  source_presets: [{ kind: 'openai', label: 'OpenAI', base: 'https://old.example/v1', key: 'required' }],
};
function SourceHarness() {
  const [config, setConfig] = useState(sourceConfig);
  return createElement(ModelSources, { tool: 'art', config, judgeModels: [], order: null, assistant: null, readOnly: false, changed: setConfig });
}

test('source fields save only validated changed values on blur and Enter without interrupting typing', async t => {
  const updates: Array<{ base?: string; key?: string }> = [];
  const gate = Promise.withResolvers<void>();
  let current = structuredClone(sourceConfig);
  t.mock.method(apiMod.judgeTools, 'sourceModels', async () => ({ status: 'complete', models: [] }));
  t.mock.method(apiMod.judgeTools, 'updateSource', async (_tool, _source, update) => {
    updates.push(update);
    if (updates.length === 1) await gate.promise;
    current = { ...current, sources: current.sources!.map(source => ({ ...source, ...(update.base ? { base: update.base } : {}) })) };
    return current;
  });
  await render(createElement(SourceHarness));
  const base = mount.querySelector('.settings-source-fields input[type="url"]') as unknown as HTMLInputElement;
  const secret = mount.querySelector('.settings-source-fields input[type="password"]') as unknown as HTMLInputElement;
  assert.equal(mount.querySelector('.settings-source-fields button'), null);
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(base, 'not a url');
    base.dispatchEvent(new win.Event('input', { bubbles: true }));
    base.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true }));
  });
  assert.deepEqual(updates, []);
  assert.equal(base.getAttribute('aria-invalid'), 'true');
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(base, 'https://new.example/v1');
    base.dispatchEvent(new win.Event('input', { bubbles: true }));
    base.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true }));
  });
  await settle();
  assert.deepEqual(updates, [{ base: 'https://new.example/v1' }]);
  assert.match(base.parentElement!.textContent!, /儲存中/);
  assert.equal(secret.disabled, false);
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(secret, 'half');
    secret.dispatchEvent(new win.Event('input', { bubbles: true }));
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(secret, 'complete-secret');
    secret.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
  assert.deepEqual(updates, [{ base: 'https://new.example/v1' }]);
  await act(async () => {
    secret.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    secret.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true }));
    gate.resolve();
  });
  await settle();
  assert.deepEqual(updates, [{ base: 'https://new.example/v1' }, { key: 'complete-secret' }]);
  assert.equal(secret.value, '');
  assert.match(base.parentElement!.textContent!, /已儲存/);
  assert.match(secret.parentElement!.textContent!, /已儲存/);
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(secret, 'complete-secret');
    secret.dispatchEvent(new win.Event('input', { bubbles: true }));
    secret.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true }));
  });
  await settle();
  assert.equal(updates.length, 2);
  assert.equal(secret.value, '');
});

test('the base URL also saves on Enter and the key also saves on blur', async t => {
  const updates: Array<{ base?: string; key?: string }> = [];
  let current = structuredClone(sourceConfig);
  t.mock.method(apiMod.judgeTools, 'sourceModels', async () => ({ status: 'complete', models: [] }));
  t.mock.method(apiMod.judgeTools, 'updateSource', async (_tool, _source, update) => {
    updates.push(update);
    current = { ...current, sources: current.sources!.map(source => ({ ...source, ...(update.base ? { base: update.base } : {}) })) };
    return current;
  });
  await render(createElement(SourceHarness));
  const base = mount.querySelector('.settings-source-fields input[type="url"]') as unknown as HTMLInputElement;
  const secret = mount.querySelector('.settings-source-fields input[type="password"]') as unknown as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(base, 'https://new.example/v1');
    base.dispatchEvent(new win.Event('input', { bubbles: true }));
    base.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await settle();
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(secret, 'new-secret');
    secret.dispatchEvent(new win.Event('input', { bubbles: true }));
    secret.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true }));
  });
  await settle();
  assert.deepEqual(updates, [{ base: 'https://new.example/v1' }, { key: 'new-secret' }]);
});

test('source save failures remain inline and retry on a later blur', async t => {
  let attempts = 0;
  t.mock.method(apiMod.judgeTools, 'sourceModels', async () => ({ status: 'complete', models: [] }));
  t.mock.method(apiMod.judgeTools, 'updateSource', async (_tool, _source, update) => {
    if (++attempts === 1) throw new Error('儲存失敗');
    return { ...sourceConfig, sources: sourceConfig.sources!.map(source => ({ ...source, base: update.base! })) };
  });
  await render(createElement(SourceHarness));
  const base = mount.querySelector('.settings-source-fields input[type="url"]') as unknown as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(base, 'https://new.example/v1');
    base.dispatchEvent(new win.Event('input', { bubbles: true }));
    base.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true }));
  });
  await settle();
  assert.match(base.parentElement!.textContent!, /儲存失敗/);
  await act(async () => { base.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true })); });
  await settle();
  assert.equal(attempts, 2);
  assert.match(base.parentElement!.textContent!, /已儲存/);
});

const models: JudgeModel[] = [{ id: 'one', label: '第一模型', api: '本機', is_free: true, modalities: ['image'], note: null }];
const initial: JudgeToolConfig = { model_order: ['one'], key_status: 'missing' };
function OrderHarness() {
  const orderState = useModelOrder('art', initial, false);
  return createElement(ModelEditor, { tool: 'art', models, orderState, readOnly: false, canTest: false,
    catalogReady: true, catalogNote: '', reload: () => {}, hasSources: false });
}

test('the last model can be removed, an empty order is saved, and the existing picker can add it back', async t => {
  const calls: string[][] = [];
  t.mock.method(apiMod.judgeTools, 'save', async (_tool, input) => {
    calls.push(input.model_order);
    return { ...initial, model_order: input.model_order };
  });
  await render(createElement(OrderHarness));
  const remove = mount.querySelector('button[aria-label="移除 第一模型"]') as unknown as HTMLButtonElement;
  assert.equal(remove.disabled, false);
  await act(async () => { remove.click(); });
  await settle();
  assert.deepEqual(calls, [[]]);
  assert.match(mount.textContent!, /目前未指定模型，判讀將暫停/);
  const add = [...mount.querySelectorAll('button')].find(button => button.textContent?.includes('新增模型'))!;
  await act(async () => { add.click(); });
  const option = doc.querySelector('[role="option"]')!;
  await act(async () => { (option as unknown as HTMLDivElement).click(); });
  await settle();
  assert.deepEqual(calls, [[], ['one']]);
  assert.doesNotMatch(mount.textContent!, /目前未指定模型/);
});

test('when a plugin rejects an empty model order its error remains inline and the previous model returns', async t => {
  t.mock.method(apiMod.judgeTools, 'save', async () => { throw new apiMod.RequestError(400, 'bad_request', '此外掛需要保留模型。'); });
  await render(createElement(OrderHarness));
  await act(async () => { (mount.querySelector('button[aria-label="移除 第一模型"]') as unknown as HTMLButtonElement).click(); });
  await settle();
  assert.equal(mount.querySelector('.settings-save [role="alert"]')?.textContent, '此外掛需要保留模型。');
  assert.ok(mount.querySelector('button[aria-label="移除 第一模型"]'));
});

test('read-only model settings keep add and remove visible beside the unlock action', async () => {
  function ReadOnlyOrder() {
    const orderState = useModelOrder('art', initial, true);
    return createElement(ModelEditor, { tool: 'art', models, orderState, readOnly: true, canTest: false,
      catalogReady: true, catalogNote: '', reload: () => {}, hasSources: false });
  }
  await render(createElement(ReadOnlyOrder));
  assert.equal((mount.querySelector('button[aria-label="移除 第一模型"]') as unknown as HTMLButtonElement).disabled, true);
  assert.ok([...mount.querySelectorAll('button')].some(button => button.textContent?.includes('新增模型') && button.disabled));
  assert.match(mount.querySelector('.access-note')!.textContent!, /唯讀模式/);
  assert.ok([...mount.querySelectorAll('.access-note button')].some(button => button.textContent === '解除唯讀'));
});

test('problem projects remain clickable and show the latest retry error beside the original issue', async t => {
  let rejectOpen: (error: Error) => void = () => {};
  const calls: string[] = [];
  t.mock.method(bridge, 'open', id => {
    calls.push(id);
    const pending = Promise.withResolvers<void>();
    rejectOpen = pending.reject;
    return pending.promise;
  });
  await render(createElement(ProjectSwitcher, { meta: null, repo: '目前專案', rescan: () => {}, rescanning: false, rescanError: null, refresh: () => {} }));
  const row = [...mount.querySelectorAll('button.project-row')].find(button => button.textContent?.includes('其他專案')) as unknown as HTMLButtonElement;
  const third = [...mount.querySelectorAll('button.project-row')].find(button => button.textContent?.includes('第三專案')) as unknown as HTMLButtonElement;
  assert.equal(row.disabled, false);
  assert.ok(row.parentElement?.querySelector('button[aria-label="從清單移除「其他專案」"]'));
  await act(async () => { row.click(); });
  assert.equal(third.disabled, true);
  assert.equal((row.parentElement?.querySelector('button[aria-label="從清單移除「其他專案」"]') as HTMLButtonElement).disabled, true);
  assert.match(row.textContent!, /資料夾原本不存在/);
  await act(async () => { rejectOpen(new Error('第一次開啟失敗')); });
  await settle();
  assert.equal(row.disabled, false);
  assert.match(row.textContent!, /資料夾原本不存在/);
  assert.equal(row.querySelector('[role="alert"]')?.textContent, '第一次開啟失敗');
  await act(async () => { row.click(); });
  await act(async () => { rejectOpen(new Error('最新開啟失敗')); });
  await settle();
  assert.equal(row.querySelector('[role="alert"]')?.textContent, '最新開啟失敗');
  assert.match(row.textContent!, /資料夾原本不存在/);
  assert.deepEqual(calls, ['broken', 'broken']);
});

test('project rows remain available while only the access mode is changing', async t => {
  const pending = Promise.withResolvers<void>();
  t.mock.method(bridge, 'setReadOnly', () => pending.promise);
  await render(createElement(ProjectSwitcher, { meta: meta as unknown as Meta, repo: '目前專案', rescan: () => {},
    rescanning: false, rescanError: null, refresh: () => {} }));
  const row = [...mount.querySelectorAll('button.project-row')].find(button => button.textContent?.includes('其他專案')) as unknown as HTMLButtonElement;
  await act(async () => { (mount.querySelector('button.access-tag') as unknown as HTMLButtonElement).click(); });
  assert.equal(row.disabled, false);
  await act(async () => { pending.resolve(); });
});
