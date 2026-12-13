import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import type { TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window, type HTMLDivElement } from 'happy-dom';
import { act, createElement } from 'react';
import { notifyManager } from '@tanstack/query-core';
import type { createRoot as CreateRootFunction, Root } from 'react-dom/client';
import type { Meta, ModuleGraph, Overview, TreeNode, TreeResponse } from '@contract';
import type { api as HttpApi } from '../src/api/fetch';
import type TreeComponent from '../src/features/tree/Tree';
import type { ModuleMap as ModuleMapComponent } from '../src/features/tree/ModuleMap';
import { tree as enTree } from '../src/i18n/messages/en/tree';
import { tree as twTree } from '../src/i18n/messages/zh-TW/tree';
import { tree as cnTree } from '../src/i18n/messages/zh-CN/tree';

const win = new Window({ url: 'http://127.0.0.1/' });
const doc = win.document;
const meta = { repo_root: '/work/example', repo_name: 'example', read_only: false, importers: [], file_actions: [], assistants: [],
  previewers: [], panels: [], extracts: { plugins: [] }, scan: { version: 1 }, catalog_writable: true, taxonomy_editable: true, config_creatable: false } as unknown as Meta;
const overview = { project: { key_docs: [] }, zones: [], totals: { files: 6 } } as unknown as Overview;
const graph: ModuleGraph = { scope: null, docs: false, nodes: [], edges: [], cycles: [], rules: [], violations: { total: 0, items: [] },
  coverage: { code_files: 0, covered: 0, pending: false, suggest: null } };
function dir(path: string): TreeNode {
  return { name: path.split('/').at(-1)!, path, type: 'dir', size: 0, files: 1, kind: null, zone: null, role: null, git: null, noise: false, has_children: true };
}
function file(path: string): TreeNode {
  return { ...dir(path), type: 'file', kind: 'other', files: null, has_children: false };
}
const responses: Record<string, TreeNode[]> = {
  '': [...['docs', 'slow', 'stale', 'delayed', 'broken', 'nav', 'focus'].map(dir), { ...dir('zoned'), zone: 'assigned' }, { ...dir('.hidden'), noise: true }],
  docs: [dir('docs/guide')],
  'docs/guide': [file('docs/guide/report.txt')],
  slow: [file('slow/one.txt')],
  stale: [file('stale/one.txt')],
  delayed: [dir('delayed/a')],
  'delayed/a': [file('delayed/a/report.txt')],
  broken: [dir('broken/a')],
  'broken/a': [file('broken/a/report.txt')],
  nav: [dir('nav/a')],
  'nav/a': [file('nav/a/report.txt')],
  focus: [dir('focus/a')],
  'focus/a': [file('focus/a/report.txt')],
  zoned: [dir('zoned/a')],
  'zoned/a': [file('zoned/a/report.txt')],
};
const response = (path: string): TreeResponse => ({ path, children: responses[path] ?? [] });
let createRoot: typeof CreateRootFunction;
let Tree: typeof TreeComponent;
let ModuleMap: typeof ModuleMapComponent;
let transport: typeof HttpApi;
let root: Root | undefined;
let mount: HTMLDivElement;
let scrolls: string[] = [];
let originalSetTimeout: typeof setTimeout;

before(async () => {
  originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    const timer = originalSetTimeout(handler as (...values: unknown[]) => void, timeout, ...args);
    if ((timeout ?? 0) >= 1000) timer.unref();
    return timer;
  }) as typeof setTimeout;
  Object.assign(globalThis, {
    window: win, document: doc, localStorage: win.localStorage, sessionStorage: win.sessionStorage,
    HTMLElement: win.HTMLElement, HTMLInputElement: win.HTMLInputElement, HTMLButtonElement: win.HTMLButtonElement,
    HTMLDialogElement: win.HTMLDialogElement, Element: win.Element, Node: win.Node, NodeFilter: win.NodeFilter,
    Event: win.Event, CustomEvent: win.CustomEvent, MouseEvent: win.MouseEvent, KeyboardEvent: win.KeyboardEvent,
    ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver, getComputedStyle: win.getComputedStyle.bind(win),
    CSS: win.CSS, IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: (callback: FrameRequestCallback) => { queueMicrotask(() => callback(Date.now())); return 0; },
    cancelAnimationFrame: () => {},
  });
  Object.defineProperties(win.HTMLElement.prototype, {
    getAnimations: { value: () => [] },
    animate: { value: () => ({ cancel() {}, finished: Promise.resolve() }) },
    showPopover: { value() { this.setAttribute('data-open-test', ''); } },
    hidePopover: { value() { this.removeAttribute('data-open-test'); } },
    scrollIntoView: { value() { scrolls.push(this.closest('[role="treeitem"]')?.getAttribute('data-path') ?? ''); } },
  });
  notifyManager.setScheduler(queueMicrotask);
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(async () => { hooks.deregister(); globalThis.setTimeout = originalSetTimeout; await win.close(); });
  createRoot = (await import('react-dom/client')).createRoot;
  transport = (await import('../src/api/fetch')).api;
  const { state } = await import('../src/api/runtime');
  const snapshot = { meta, error: null, rescanning: false, rescanError: null };
  state.scan.getSnapshot = () => snapshot;
  state.scan.subscribe = () => () => {};
  state.scan.retain = () => () => {};
  Tree = (await import('../src/features/tree/Tree')).default;
  ModuleMap = (await import('../src/features/tree/ModuleMap')).ModuleMap;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  mount?.remove();
  win.localStorage.clear();
  win.location.hash = '';
  scrolls = [];
});

function mockReads(t: TestContext, overrides: Partial<Record<string, () => Promise<TreeResponse>>> = {}, graphQueries?: boolean[]) {
  t.mock.method(transport, 'overview', async () => overview);
  t.mock.method(transport, 'tree', async path => overrides[path] ? overrides[path]() : response(path));
  t.mock.method(transport, 'refs', async path => ({ path, type: 'file', inbound: [], outbound: [] }));
  t.mock.method(transport, 'text', async path => ({ path, content: 'example', language: 'text', truncated: false, size: 7 }));
  t.mock.method(transport, 'modules', async query => {
    graphQueries?.push(!!query?.docs);
    return { ...graph, docs: !!query?.docs };
  });
}
async function renderTree(path = '') {
  mount = doc.createElement('div');
  doc.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => root!.render(createElement(Tree, { params: new URLSearchParams(path ? { path } : undefined), meta })));
  await settle(() => !!mount.querySelector('[role="tree"]'));
}
async function settle(condition: () => boolean) {
  for (let attempt = 0; attempt < 40 && !condition(); attempt++) await act(async () => { await setImmediate(); });
  assert.ok(condition(), mount.innerHTML);
}
function button(text: string) {
  const found = [...mount.querySelectorAll('button')].find(item => item.textContent?.trim() === text);
  assert.ok(found, text);
  return found;
}
function item(path: string) { return mount.querySelector(`[role="treeitem"][data-path="${path}"]`); }
async function click(target: Element) { await act(async () => { (target as unknown as HTMLElement).click(); }); }


test('tree More collapses to the project root, locates and focuses the selected file, and copies real paths', async t => {
  mockReads(t);
  const copies: string[] = [];
  Object.defineProperty(win, 'repographDesktop', { configurable: true, value: { copyText: async (value: string) => { copies.push(value); return true; } } });
  await renderTree('docs/guide/report.txt');
  await settle(() => !!item('docs/guide/report.txt') && !!button('定位目前檔案'));
  const trigger = button('更多');
  const menu = mount.querySelector('.tree-display-menu')!;
  assert.equal(menu.querySelector('legend')?.textContent, '顯示');
  assert.ok(menu.textContent?.includes('顯示隱藏檔案'));
  assert.equal(menu.textContent?.includes('顯示文件連結'), false);
  await click(button('收合資料夾'));
  assert.equal(item('')?.getAttribute('aria-expanded'), 'true');
  assert.equal(item('docs')?.getAttribute('aria-expanded'), 'false');
  assert.equal(item('docs/guide/report.txt'), null);
  assert.equal(menu.textContent?.includes('收合資料夾'), false);
  assert.equal(doc.activeElement, trigger);
  scrolls = [];
  await click(button('定位目前檔案'));
  await settle(() => !!item('docs/guide/report.txt'));
  assert.equal(doc.activeElement, item('docs/guide/report.txt'));
  assert.ok(scrolls.includes('docs/guide/report.txt'));
  assert.equal(item('docs')?.getAttribute('aria-expanded'), 'true');
  assert.equal(item('docs/guide')?.getAttribute('aria-expanded'), 'true');
  await act(async () => { item('docs/guide/report.txt')!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })); });
  assert.equal(doc.activeElement, item('docs/guide'));
  await click(button('複製目前相對路徑'));
  await click(button('複製專案根目錄'));
  assert.deepEqual(copies, ['docs/guide/report.txt', '/work/example']);
  Object.defineProperty(win, 'repographDesktop', { configurable: true, value: { copyText: async () => false } });
  await click(button('複製目前相對路徑'));
  await settle(() => !!mount.querySelector('[role="alert"]')?.textContent?.includes('無法複製目前路徑'));
  const input = menu.querySelector('input')!;
  await act(async () => {
    (menu as unknown as HTMLElement).showPopover();
    (input as unknown as HTMLElement).focus();
    input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  assert.equal(menu.hasAttribute('data-open-test'), false);
  assert.equal(doc.activeElement, trigger);
  await click(input);
  const params = new URLSearchParams(win.location.hash.split('?')[1]);
  assert.equal(params.get('noise'), '1');
  await act(async () => root!.render(createElement(Tree, { params, meta })));
  assert.ok(item('.hidden'));
  assert.equal((mount.querySelector('.tree-display-menu input') as unknown as HTMLInputElement).checked, true);
});

test('collapsing cancels pending expansion and reopening the same pending folder honors the last click', async t => {
  const slow = Promise.withResolvers<TreeResponse>();
  const stale = Promise.withResolvers<TreeResponse>();
  mockReads(t, { slow: () => slow.promise, stale: () => stale.promise });
  win.localStorage.setItem('repograph.project.tree.open:/work/example', JSON.stringify(['']));
  await renderTree();
  assert.equal(mount.textContent?.includes('定位目前檔案'), false);
  assert.equal(mount.textContent?.includes('複製目前相對路徑'), false);
  await click(item('slow')!.querySelector('.tree-row')!);
  assert.equal(item('slow')?.getAttribute('aria-busy'), 'true');
  assert.equal(item('slow')?.querySelector('.tree-loading')?.textContent, '讀取資料夾…');
  assert.equal(button('收合資料夾').disabled, false);
  await click(button('收合資料夾'));
  await act(async () => { slow.resolve(response('slow')); await slow.promise; });
  assert.equal(item('slow')?.getAttribute('aria-expanded'), 'false');
  assert.equal(item('slow/one.txt'), null);
  const row = item('stale')!.querySelector('.tree-row')!;
  await click(row);
  await click(row);
  await click(row);
  await act(async () => { stale.resolve(response('stale')); await stale.promise; });
  await settle(() => !!item('stale/one.txt'));
  assert.equal(item('stale')?.getAttribute('aria-expanded'), 'true');
  await click(item('')!.querySelector('.tree-row')!);
  assert.equal(item('')?.getAttribute('aria-expanded'), 'false');
  await click(button('收合資料夾'));
  assert.equal(item('')?.getAttribute('aria-expanded'), 'true');
  assert.equal(item('stale')?.getAttribute('aria-expanded'), 'false');
});

test('collapse cancels an in-flight locate, and a later locate expands and focuses the selected file', async t => {
  const delayed = Promise.withResolvers<TreeResponse>();
  mockReads(t, { delayed: () => delayed.promise });
  await renderTree('delayed/a/report.txt');
  await settle(() => !![...mount.querySelectorAll('button')].find(value => value.textContent?.trim() === '定位目前檔案'));
  await click(button('收合資料夾'));
  await click(button('定位目前檔案'));
  assert.ok(button('正在定位目前檔案…').disabled);
  await click(button('收合資料夾'));
  await act(async () => { delayed.resolve(response('delayed')); await delayed.promise; });
  assert.equal(item('delayed')?.getAttribute('aria-expanded'), 'false');
  assert.equal(item('delayed/a/report.txt'), null);
  await click(button('定位目前檔案'));
  await settle(() => !!item('delayed/a/report.txt'));
  assert.equal(doc.activeElement, item('delayed/a/report.txt'));
});

test('a pending locate cannot reopen or focus a file after navigation changes', async t => {
  const nav = Promise.withResolvers<TreeResponse>();
  mockReads(t, { nav: () => nav.promise });
  await renderTree('nav/a/report.txt');
  await settle(() => !![...mount.querySelectorAll('button')].find(value => value.textContent?.trim() === '定位目前檔案'));
  await click(button('收合資料夾'));
  await click(button('定位目前檔案'));
  await act(async () => root!.render(createElement(Tree, { params: new URLSearchParams(), meta })));
  const trigger = button('更多');
  await act(async () => { (trigger as unknown as HTMLElement).focus(); });
  await act(async () => { nav.resolve(response('nav')); await nav.promise; });
  assert.equal(item('nav')?.getAttribute('aria-expanded'), 'false');
  assert.equal(item('nav/a/report.txt'), null);
  assert.equal(doc.activeElement, trigger);
  await act(async () => root!.render(createElement(Tree, { params: new URLSearchParams({ path: 'nav' }), meta })));
  await settle(() => !![...mount.querySelectorAll('button')].find(value => value.textContent?.trim() === '複製目前相對路徑'));
  assert.equal(mount.querySelector('.tree-display-menu')?.textContent?.includes('定位目前檔案'), false);
});

test('a delayed locate does not steal focus when the user moves elsewhere', async t => {
  const focus = Promise.withResolvers<TreeResponse>();
  mockReads(t, { focus: () => focus.promise });
  await renderTree('focus/a/report.txt');
  await settle(() => !![...mount.querySelectorAll('button')].find(value => value.textContent?.trim() === '定位目前檔案'));
  await click(button('收合資料夾'));
  await click(button('定位目前檔案'));
  const tab = mount.querySelector('[role=\"tab\"][aria-selected=\"true\"]')!;
  await act(async () => { (tab as unknown as HTMLElement).focus(); });
  await act(async () => { focus.resolve(response('focus')); await focus.promise; });
  await settle(() => !!item('focus/a/report.txt'));
  assert.equal(doc.activeElement, tab);
});

test('locate keeps an explicitly selected file reachable through a zoned ancestor in the unzoned view', async t => {
  mockReads(t);
  await renderTree('zoned/a/report.txt');
  await act(async () => root!.render(createElement(Tree, { params: new URLSearchParams({ path: 'zoned/a/report.txt', zone: '_unzoned' }), meta })));
  await settle(() => !!item('zoned/a/report.txt'));
  await click(button('收合資料夾'));
  await click(button('定位目前檔案'));
  await settle(() => !!item('zoned/a/report.txt'));
  assert.equal(doc.activeElement, item('zoned/a/report.txt'));
});

test('locate reports a localized read failure without moving focus into a missing file', async t => {
  mockReads(t, { broken: async () => { throw new TypeError('Failed to fetch'); } });
  await renderTree('broken/a/report.txt');
  await settle(() => !![...mount.querySelectorAll('button')].find(value => value.textContent?.trim() === '定位目前檔案'));
  await click(button('收合資料夾'));
  await click(button('定位目前檔案'));
  await settle(() => !!mount.querySelector('[role="alert"]')?.textContent?.includes('無法定位目前檔案'));
  assert.equal(item('broken/a/report.txt'), null);
  assert.equal(doc.activeElement, button('更多'));
});

test('module More retains its contextual document setting and reports clipboard failures', async t => {
  const queries: boolean[] = [];
  mockReads(t, {}, queries);
  Object.defineProperty(win, 'repographDesktop', { configurable: true, value: { copyText: async () => false } });
  mount = doc.createElement('div');
  doc.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => root!.render(createElement(ModuleMap, { scope: undefined, docs: false, meta })));
  await settle(() => !!mount.querySelector('.tree-display-menu'));
  const menu = mount.querySelector('.tree-display-menu')!;
  assert.ok(menu.textContent?.includes('顯示文件連結'));
  assert.equal(menu.textContent?.includes('顯示隱藏檔案'), false);
  assert.equal(menu.textContent?.includes('收合資料夾'), false);
  assert.equal(menu.textContent?.includes('展開下一層'), false);
  assert.equal(menu.textContent?.includes('定位目前檔案'), false);
  assert.equal(menu.textContent?.includes('複製目前相對路徑'), false);
  await click(button('複製專案根目錄'));
  await settle(() => !!mount.querySelector('[role="alert"]')?.textContent?.includes('無法複製專案根目錄'));
  await click(menu.querySelector('input')!);
  assert.equal(new URLSearchParams(win.location.hash.split('?')[1]).get('docs'), '1');
  await act(async () => root!.render(createElement(ModuleMap, { scope: undefined, docs: true, meta })));
  await settle(() => queries.includes(true));
  assert.equal((menu.querySelector('input') as unknown as HTMLInputElement).checked, true);
});

test('tree action messages have matching keys and parameter counts in each locale', () => {
  const shape = (catalog: typeof twTree) => Object.fromEntries(Object.entries(catalog).map(([key, value]) =>
    [key, typeof value === 'function' ? `function/${value.length}` : typeof value]));
  assert.deepEqual(shape(enTree), shape(twTree));
  assert.deepEqual(shape(cnTree), shape(twTree));
});
