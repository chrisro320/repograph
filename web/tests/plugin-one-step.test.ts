import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window, type HTMLDivElement as HappyDiv } from 'happy-dom';
import { act, createElement } from 'react';
import type { createRoot as CreateRoot, Root } from 'react-dom/client';
import type { PluginDetail, PluginList } from '@contract';
import type * as ApiModule from '../src/api';
import type { Plugins as PluginsComponent } from '../src/features/settings/Plugins';

const win = new Window({ url: 'http://127.0.0.1/' });
const doc = win.document;
const meta = { version: '1', repo_name: '專案', repo_root: '/project', project_name: '專案', read_only: false,
  catalog_writable: true, project_session: 'session', switchable: true, catalog_version: 0, catalog_revision: null,
  scan: { state: 'ready', version: 0, files: 0, bytes: 0, carried: 0, completed_at: null },
  watch: { state: 'active', since: null, error: null }, hygiene: { state: 'ready' },
  checks: { running: false, finished: 0, plugins: [] }, extracts: { running: false, finished: 0, plugins: [] }, panels: [], previewers: [] };
let apiMod: typeof ApiModule;
let Plugins: typeof PluginsComponent;
let createRoot: typeof CreateRoot;
let root: Root | undefined;
let mount: HappyDiv;
let picked: string | null = null;
let picks: string[] = [];

before(async () => {
  Object.assign(win, { repographPickPath: async (kind: string) => { picks.push(kind); return picked; } });
  Object.assign(globalThis, { window: win, document: doc, localStorage: win.localStorage, sessionStorage: win.sessionStorage,
    HTMLElement: win.HTMLElement, HTMLInputElement: win.HTMLInputElement, HTMLButtonElement: win.HTMLButtonElement,
    HTMLDialogElement: win.HTMLDialogElement, Element: win.Element, Node: win.Node, NodeFilter: win.NodeFilter,
    Event: win.Event, ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver,
    getComputedStyle: win.getComputedStyle.bind(win), CSS: win.CSS, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {}, fetch: async () => Response.json(meta) });
  Object.defineProperties(win.HTMLElement.prototype, {
    getAnimations: { value: () => [] }, animate: { value: () => ({ cancel() {} }) },
    showPopover: { value: () => {} }, hidePopover: { value: () => {} },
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
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  mount?.remove();
  doc.body.innerHTML = '';
  win.sessionStorage.clear();
  picked = null; picks = [];
});

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => { await setImmediate(); });
}

async function render(view: 'plugins' | 'packs', list: PluginList) {
  mount = doc.createElement('div');
  doc.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => { root!.render(createElement(Plugins, { view, list, readOnly: false, project: '專案', reload: () => {} })); });
  await settle();
}

const program = { name: 'pandoc', purpose: '閱讀', path: '/old/pandoc', custom: true, problem: null };
const plugin: PluginDetail = { id: 'reader', name: '閱讀器', description: '讀取文件', source: 'package', author: '作者',
  author_verified: false, source_url: null, version: '1', extensions: [{ point: 'panel', version: 1 }],
  permissions: [{ kind: 'exec', target: 'pandoc', purpose: '閱讀' }], permissions_approved: true, enabled: false,
  recommended: false, revision: '1', previous_version: null, last_result: null, programs: [program] };
const list: PluginList = { installed: [plugin], recommended_missing: [], read_only: false, warning: null, packs: [], bundled: [] };

test('a native program selection applies immediately and its receipt restores the prior path', async t => {
  const paths: string[] = [];
  picked = '/new/pandoc';
  t.mock.method(apiMod.api, 'setPluginProgram', async (_id, _name, input) => {
    paths.push(input.path);
    return { ...plugin, programs: [{ ...program, path: input.path }] };
  });
  await render('plugins', list);
  const choose = [...mount.querySelectorAll('button')].find(button => button.textContent?.includes('改用其他程式'))!;
  await act(async () => { choose.click(); });
  await settle();
  assert.deepEqual(picks, ['program']);
  assert.deepEqual(paths, ['/new/pandoc']);
  assert.equal(mount.querySelector('dialog[open]'), null);
  const undo = mount.querySelector('button[data-manage-undo]') as unknown as HTMLButtonElement;
  assert.ok(undo);
  await act(async () => { undo.click(); });
  await settle();
  assert.deepEqual(paths, ['/new/pandoc', '/old/pandoc']);
});

test('approved permissions enable in one switch action and the receipt undoes it', async t => {
  const calls: boolean[] = [];
  t.mock.method(apiMod.api, 'enablePlugin', async (_id, input) => {
    calls.push(input.enabled);
    return { ...plugin, enabled: input.enabled };
  });
  await render('plugins', list);
  await act(async () => { (mount.querySelector('[role="switch"]') as unknown as HTMLInputElement).click(); });
  await settle();
  assert.deepEqual(calls, [true]);
  assert.equal(mount.querySelector('dialog[open]'), null);
  const undo = mount.querySelector('button[data-manage-undo]') as unknown as HTMLButtonElement;
  assert.ok(undo);
  await act(async () => { undo.click(); });
  await settle();
  assert.deepEqual(calls, [true, false]);
});

test('unapproved or changed permissions still require execution consent', async t => {
  const calls: boolean[] = [];
  const unapproved = { ...plugin, permissions_approved: false };
  t.mock.method(apiMod.api, 'enablePlugin', async (_id, input) => {
    calls.push(input.enabled);
    return { ...unapproved, enabled: input.enabled, permissions_approved: true };
  });
  await render('plugins', { ...list, installed: [unapproved] });
  await act(async () => { (mount.querySelector('[role="switch"]') as unknown as HTMLInputElement).click(); });
  assert.deepEqual(calls, []);
  assert.ok(mount.querySelector('dialog[open] .plugin-consent'));
  assert.match(mount.querySelector('dialog[open]')!.textContent!, /pandoc/);
  await act(async () => { (mount.querySelector('dialog button[type="submit"]') as unknown as HTMLButtonElement).click(); });
  await settle();
  assert.deepEqual(calls, [true]);
});

test('importing an existing rule pack replaces it immediately and undo restores its contents', async t => {
  const calls: Array<{ content: string; replace?: boolean }> = [];
  const previous = '[pack]\nname = "custom"\nlabel = "舊規則"';
  const replacement = '[pack]\nname = "custom"\nlabel = "新規則"';
  t.mock.method(apiMod.api, 'installPack', async input => {
    calls.push(input);
    return { item: { name: 'custom', label: '新規則', path: '/packs/custom.toml', previous }, packs: [] };
  });
  await render('packs', { ...list, installed: [] });
  const input = mount.querySelector('input[type="file"]') as unknown as HTMLInputElement;
  Object.defineProperty(input, 'files', { configurable: true, value: [{ name: 'custom.toml', text: async () => replacement }] });
  await act(async () => { input.dispatchEvent(new win.Event('change', { bubbles: true })); });
  await settle();
  assert.deepEqual(calls, [{ content: replacement, replace: true }]);
  assert.equal(mount.querySelector('dialog[open]'), null);
  assert.match(mount.querySelector('[data-manage-bar]')!.textContent!, /新規則/);
  const undo = mount.querySelector('button[data-manage-undo]') as unknown as HTMLButtonElement;
  assert.ok(undo);
  await act(async () => { undo.click(); });
  await settle();
  assert.deepEqual(calls, [{ content: replacement, replace: true }, { content: previous, replace: true }]);
});
