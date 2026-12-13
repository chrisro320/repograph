import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import type { TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window, type HTMLDivElement } from 'happy-dom';
import { act, createElement } from 'react';
import { notifyManager } from '@tanstack/query-core';
import type { createRoot as CreateRootFunction, Root } from 'react-dom/client';
import type { Meta, Overview, TreeNode, TreeResponse } from '@contract';
import type { api as HttpApi } from '../src/api/fetch';
import type { createApiState as CreateApiState } from '../src/api/cache';
import type { state as ApiState } from '../src/api/runtime';
import type TreeComponent from '../src/features/tree/Tree';
import { tree as enTree } from '../src/i18n/messages/en/tree';
import { tree as twTree } from '../src/i18n/messages/zh-TW/tree';
import { tree as cnTree } from '../src/i18n/messages/zh-CN/tree';

const win = new Window({ url: 'http://127.0.0.1/' });
const doc = win.document;
const meta = { repo_root: '/work/levels', repo_name: 'levels', read_only: true, importers: [], file_actions: [], assistants: [],
  previewers: [], panels: [], extracts: { plugins: [] }, scan: { version: 1 }, catalog_writable: true, taxonomy_editable: true, config_creatable: false } as unknown as Meta;
const overview = { project: { key_docs: [] }, zones: [], totals: { files: 20 } } as unknown as Overview;
const key = 'repograph.project.tree.open:/work/levels';
function dir(path: string, extra: Partial<TreeNode> = {}): TreeNode {
  return { name: path.split('/').at(-1)!, path, type: 'dir', size: 0, files: 1, kind: null, zone: null, role: null, git: null, noise: false, has_children: true, ...extra };
}
function file(path: string): TreeNode {
  return { ...dir(path), type: 'file', kind: 'other', files: null, has_children: false };
}
type Listings = Record<string, TreeNode[]>;
type Overrides = Partial<Record<string, () => Promise<TreeResponse>>>;
const response = (listings: Listings, path: string): TreeResponse => ({ path, children: listings[path] ?? [] });
let createRoot: typeof CreateRootFunction;
let createApiState: typeof CreateApiState;
let activeState: Pick<typeof ApiState, 'read' | 'loadRead'>;
let Tree: typeof TreeComponent;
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
    scrollIntoView: { value() {
      const item = this.closest('[role=\"treeitem\"]');
      if (item) scrolls.push(item.getAttribute('data-path') ?? '');
    } },
  });
  notifyManager.setScheduler(queueMicrotask);
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(async () => { hooks.deregister(); globalThis.setTimeout = originalSetTimeout; await win.close(); });
  createRoot = (await import('react-dom/client')).createRoot;
  transport = (await import('../src/api/fetch')).api;
  createApiState = (await import('../src/api/cache')).createApiState;
  const { state } = await import('../src/api/runtime');
  const snapshot = { meta, error: null, rescanning: false, rescanError: null };
  state.scan.getSnapshot = () => snapshot;
  state.scan.subscribe = () => () => {};
  state.scan.retain = () => () => {};
  Object.assign(state, {
    read: (...args: unknown[]) => Reflect.apply(activeState.read, null, args),
    loadRead: (...args: unknown[]) => Reflect.apply(activeState.loadRead, null, args),
  });
  Tree = (await import('../src/features/tree/Tree')).default;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  mount?.remove();
  win.localStorage.clear();
  win.location.hash = '';
  scrolls = [];
});

function mockReads(t: TestContext, listings: Listings, overrides: Overrides = {}) {
  t.mock.method(transport, 'overview', async () => overview);
  t.mock.method(transport, 'tree', async path => overrides[path] ? overrides[path]!() : response(listings, path));
  t.mock.method(transport, 'refs', async path => ({ path, type: 'file', inbound: [], outbound: [] }));
  t.mock.method(transport, 'text', async path => ({ path, content: 'example', language: 'text', truncated: false, size: 7 }));
  activeState = createApiState(transport);
}
async function renderTree(params = new URLSearchParams()) {
  if (!root) {
    mount = doc.createElement('div');
    doc.body.append(mount);
    root = createRoot(mount as unknown as HTMLElement);
  }
  await act(async () => root!.render(createElement(Tree, { params, meta })));
  await settle(() => !!mount.querySelector('[role="tree"]'));
}
async function settle(condition: () => boolean) {
  for (let attempt = 0; attempt < 100 && !condition(); attempt++) await act(async () => { await setImmediate(); });
  assert.ok(condition(), mount.innerHTML);
}
function item(path: string) { return mount.querySelector(`[role="treeitem"][data-path="${path}"]`); }
function action(text = '展開下一層') { return [...mount.querySelectorAll('button')].find(button => button.textContent?.trim() === text); }
async function click(target: Element | undefined | null) {
  assert.ok(target);
  await act(async () => { (target as unknown as HTMLElement).click(); });
}

const levels: Listings = {
  '': [dir('a'), dir('b'), dir('c'), dir('empty', { has_children: false }), dir('.hidden', { noise: true }), file('readme.txt')],
  a: [dir('a/a1'), dir('a/a2')],
  'a/a1': [file('a/a1/selected.txt'), dir('a/a1/x')],
  'a/a1/x': [file('a/a1/x/end.txt')],
  'a/a2': [file('a/a2/end.txt')],
  b: [dir('b/b1')],
  'b/b1': [dir('b/b1/x')],
  'b/b1/x': [file('b/b1/x/end.txt')],
  c: [dir('c/c1')],
  'c/c1': [file('c/c1/end.txt')],
};

test('each command opens every shallowest visible branch, preserves other open branches and selection, and persists only the revealed levels', async t => {
  mockReads(t, levels);
  win.localStorage.setItem(key, JSON.stringify(['', 'a', 'a/a1', 'b/b1', 'b/b1/x']));
  await renderTree();
  await settle(() => !!item('a/a1/x'));
  await renderTree(new URLSearchParams({ path: 'a/a1/selected.txt' }));
  await settle(() => item('a/a1/selected.txt')?.getAttribute('aria-current') === 'location');
  const trigger = action('更多');
  assert.ok(action()?.querySelector('svg[aria-hidden="true"]'));
  await click(action());
  await settle(() => item('b')?.getAttribute('aria-expanded') === 'true' && item('c')?.getAttribute('aria-expanded') === 'true' && !!item('b/b1'));
  assert.equal(doc.activeElement, trigger);
  assert.equal(item('a/a1')?.getAttribute('aria-expanded'), 'true');
  assert.equal(item('a/a1/x')?.getAttribute('aria-expanded'), 'false');
  assert.equal(item('b/b1')?.getAttribute('aria-expanded'), 'false');
  assert.equal(item('b/b1/x'), null);
  assert.equal(item('.hidden'), null);
  assert.equal(item('a/a1/selected.txt')?.getAttribute('aria-current'), 'location');
  const persisted = JSON.parse(win.localStorage.getItem(key)!);
  assert.ok(persisted.includes('a/a1'));
  assert.ok(persisted.includes('b'));
  assert.equal(persisted.includes('b/b1'), false);
  assert.equal(persisted.includes('b/b1/x'), false);
  await click(action());
  await settle(() => item('a/a2')?.getAttribute('aria-expanded') === 'true' && item('b/b1')?.getAttribute('aria-expanded') === 'true' && item('c/c1')?.getAttribute('aria-expanded') === 'true');
  assert.equal(item('a/a1/x')?.getAttribute('aria-expanded'), 'false');
  assert.equal(item('b/b1/x')?.getAttribute('aria-expanded'), 'false');
  await click(action());
  await settle(() => !!item('a/a1/x/end.txt') && !!item('b/b1/x/end.txt'));
  assert.equal(action(), undefined);
  await act(async () => {
    (item('b/b1/x') as unknown as HTMLElement).focus();
    item('b/b1/x')!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  });
  assert.equal(item('b/b1/x')?.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.activeElement, item('b/b1/x'));
  assert.ok(action());
});

test('revealing the selected file from a collapsed branch keeps the tree position', async t => {
  mockReads(t, levels);
  await renderTree(new URLSearchParams({ path: 'a/a1/selected.txt' }));
  await settle(() => !!item('a/a1/selected.txt'));
  await click(action('收合資料夾'));
  scrolls = [];
  await click(action());
  await settle(() => !!item('a/a1'));
  await click(action());
  await settle(() => !!item('a/a1/selected.txt'));
  assert.deepEqual(scrolls, []);
  assert.equal(doc.activeElement, action('更多'));
  assert.equal(item('a/a1/selected.txt')?.getAttribute('aria-current'), 'location');
});

test('repeated commands advance through a deep chain exactly one level at a time', async t => {
  const folders = Array.from({ length: 16 }, (_, index) => Array.from({ length: index + 1 }, () => 'deep').join('/'));
  const listings: Listings = { '': [dir(folders[0])] };
  for (let index = 0; index < folders.length; index++) {
    listings[folders[index]] = [index + 1 < folders.length ? dir(folders[index + 1]) : file(`${folders[index]}/end.txt`)];
  }
  mockReads(t, listings);
  win.localStorage.setItem(key, JSON.stringify(['']));
  await renderTree();
  for (let index = 0; index < folders.length; index++) {
    assert.equal(item(folders[index])?.getAttribute('aria-expanded'), 'false');
    await click(action());
    const next = index + 1 < folders.length ? folders[index + 1] : `${folders[index]}/end.txt`;
    await settle(() => !!item(next));
    if (index + 1 < folders.length) assert.equal(item(next)?.getAttribute('aria-expanded'), 'false');
  }
  assert.equal(action(), undefined);
  assert.equal(JSON.parse(win.localStorage.getItem(key)!).length, folders.length + 1);
});

test('empty and noise-only trees do not offer a dummy command, including a collapsed root', async t => {
  mockReads(t, { '': [] });
  win.localStorage.setItem(key, JSON.stringify([]));
  await renderTree();
  assert.equal(action(), undefined);
  await act(async () => root!.unmount());
  root = undefined;
  mount.remove();
  const hidden = { '': [dir('.hidden', { noise: true })], '.hidden': [file('.hidden/end.txt')] };
  mockReads(t, hidden);
  await renderTree();
  assert.equal(item('')?.getAttribute('aria-expanded'), 'false');
  assert.equal(action(), undefined);
  await renderTree(new URLSearchParams({ noise: '1' }));
  assert.ok(action());
  await click(action());
  await settle(() => !!item('.hidden'));
  assert.equal(item('.hidden')?.getAttribute('aria-expanded'), 'false');
  await click(action());
  await settle(() => !!item('.hidden/end.txt'));
  assert.equal(action(), undefined);
});

test('an unzoned view expands only folders actually visible in that scope', async t => {
  const listings = { '': [dir('plain'), dir('assigned', { zone: 'assigned' })], plain: [file('plain/end.txt')], assigned: [file('assigned/end.txt')] };
  const reads: string[] = [];
  mockReads(t, listings, {
    plain: async () => { reads.push('plain'); return response(listings, 'plain'); },
    assigned: async () => { reads.push('assigned'); return response(listings, 'assigned'); },
  });
  win.localStorage.setItem(key, JSON.stringify(['']));
  await renderTree(new URLSearchParams({ zone: '_unzoned' }));
  await click(action());
  await settle(() => !!item('plain/end.txt'));
  assert.equal(item('assigned'), null);
  assert.deepEqual(reads, ['plain']);
  assert.equal(action(), undefined);
});

test('an already open loading branch prevents skipping its unseen shallower folders', async t => {
  const listings = {
    '': [dir('loading'), dir('ready')],
    loading: [dir('loading/next')],
    'loading/next': [file('loading/next/end.txt')],
    ready: [dir('ready/open')],
    'ready/open': [dir('ready/open/deep')],
    'ready/open/deep': [file('ready/open/deep/end.txt')],
  };
  const loading = Promise.withResolvers<TreeResponse>();
  mockReads(t, listings, { loading: () => loading.promise });
  win.localStorage.setItem(key, JSON.stringify(['', 'loading', 'ready', 'ready/open']));
  await renderTree();
  await settle(() => !!item('ready/open/deep'));
  assert.ok(action()?.disabled);
  assert.equal(item('ready/open/deep')?.getAttribute('aria-expanded'), 'false');
  await act(async () => { loading.resolve(response(listings, 'loading')); await loading.promise; });
  await settle(() => !!item('loading/next') && !!action() && !action()!.disabled);
  await click(action());
  await settle(() => !!item('loading/next/end.txt'));
  assert.equal(item('ready/open/deep')?.getAttribute('aria-expanded'), 'false');
  await click(action());
  await settle(() => !!item('ready/open/deep/end.txt'));
});

test('collapsing a loading branch clears its level barrier without opening hidden descendants', async t => {
  const listings = {
    '': [dir('loading'), dir('ready')],
    loading: [dir('loading/next')],
    'loading/next': [file('loading/next/end.txt')],
    ready: [dir('ready/open')],
    'ready/open': [dir('ready/open/deep')],
    'ready/open/deep': [file('ready/open/deep/end.txt')],
  };
  const loading = Promise.withResolvers<TreeResponse>();
  mockReads(t, listings, { loading: () => loading.promise });
  win.localStorage.setItem(key, JSON.stringify(['', 'loading', 'ready', 'ready/open']));
  await renderTree();
  await settle(() => !!item('ready/open/deep'));
  assert.ok(action()?.disabled);
  await click(item('loading')?.querySelector('.tree-row'));
  assert.ok(action() && !action()!.disabled);
  await act(async () => { loading.resolve(response(listings, 'loading')); await loading.promise; });
  assert.equal(item('loading')?.getAttribute('aria-expanded'), 'false');
  assert.equal(item('loading/next'), null);
  await click(action());
  await settle(() => !!item('loading/next'));
  assert.equal(item('ready/open/deep')?.getAttribute('aria-expanded'), 'false');
});

test('a pending manual read joins the batch without reopening its remembered descendants or stealing moved focus', async t => {
  const listings = { '': [dir('slow'), dir('sibling')], slow: [dir('slow/child')], 'slow/child': [file('slow/child/end.txt')], sibling: [file('sibling/end.txt')] };
  const slow = Promise.withResolvers<TreeResponse>();
  let reads = 0;
  mockReads(t, listings, { slow: () => { reads++; return slow.promise; } });
  win.localStorage.setItem(key, JSON.stringify(['', 'slow/child']));
  await renderTree();
  await click(item('slow')?.querySelector('.tree-row'));
  assert.equal(item('slow')?.getAttribute('aria-busy'), 'true');
  assert.ok(item('slow')?.querySelector('.tree-loading[role=\"status\"] svg.spinning[aria-hidden=\"true\"]'));
  assert.equal(item('slow')?.querySelector('.tree-loading .visually-hidden')?.textContent, '讀取資料夾…');
  await act(async () => {
    item('slow')!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  });
  assert.equal(item('slow')?.getAttribute('aria-busy'), 'true');
  await act(async () => {
    item('slow')!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  });
  assert.equal(doc.activeElement, item(''));
  await click(action());
  await settle(() => !!item('sibling/end.txt'));
  assert.ok(action()?.disabled);
  const tab = mount.querySelector('[role="tab"][aria-selected="true"]')!;
  await act(async () => { (tab as unknown as HTMLElement).focus(); });
  await act(async () => { slow.resolve(response(listings, 'slow')); await slow.promise; });
  await settle(() => !!item('slow/child'));
  assert.equal(reads, 1);
  assert.equal(item('slow/child')?.getAttribute('aria-expanded'), 'false');
  assert.equal(item('slow/child/end.txt'), null);
  assert.equal(doc.activeElement, tab);
});

test('batch reads have bounded concurrency and eventually open every folder at that depth', async t => {
  const paths = Array.from({ length: 13 }, (_, index) => `folder-${index}`);
  const listings: Listings = { '': paths.map(path => dir(path)) };
  const pending = new Map(paths.map(path => [path, Promise.withResolvers<TreeResponse>()]));
  const started: string[] = [];
  let active = 0;
  let peak = 0;
  const overrides: Overrides = {};
  for (const path of paths) {
    listings[path] = [file(`${path}/end.txt`)];
    overrides[path] = async () => {
      started.push(path);
      active++;
      peak = Math.max(peak, active);
      try { return await pending.get(path)!.promise; } finally { active--; }
    };
  }
  mockReads(t, listings, overrides);
  win.localStorage.setItem(key, JSON.stringify(['']));
  await renderTree();
  await click(action());
  assert.equal(started.length, 6);
  assert.equal(peak, 6);
  assert.equal(item(paths[0])?.getAttribute('aria-busy'), 'true');
  assert.equal(item(paths[0])?.querySelector('.tree-loading')?.getAttribute('role'), null);
  for (const path of paths) {
    await settle(() => started.includes(path));
    await act(async () => { pending.get(path)!.resolve(response(listings, path)); await pending.get(path)!.promise; });
  }
  await settle(() => paths.every(path => item(path)?.getAttribute('aria-expanded') === 'true'));
  assert.equal(peak, 6);
  assert.equal(started.length, paths.length);
  assert.equal(action(), undefined);
});

test('a cancelled hidden read does not hold the batch open after its visible siblings finish', async t => {
  const listings = {
    '': [dir('a'), dir('b')],
    a: [dir('a/slow')],
    'a/slow': [file('a/slow/end.txt')],
    b: [dir('b/fast')],
    'b/fast': [file('b/fast/end.txt')],
  };
  const slow = Promise.withResolvers<TreeResponse>();
  const fast = Promise.withResolvers<TreeResponse>();
  mockReads(t, listings, { 'a/slow': () => slow.promise, 'b/fast': () => fast.promise });
  win.localStorage.setItem(key, JSON.stringify(['', 'a', 'b']));
  await renderTree();
  await settle(() => !!item('a/slow') && !!item('b/fast'));
  await click(action());
  await click(item('a')?.querySelector('.tree-row'));
  assert.ok(action()?.disabled);
  await act(async () => { fast.resolve(response(listings, 'b/fast')); await fast.promise; });
  await settle(() => !!item('b/fast/end.txt') && !!action() && !action()!.disabled);
  assert.equal(item('a')?.getAttribute('aria-expanded'), 'false');
  await act(async () => { slow.resolve(response(listings, 'a/slow')); await slow.promise; });
  assert.equal(item('a')?.getAttribute('aria-expanded'), 'false');
});

test('collapsing an ancestor releases a batch whose remaining reads are all hidden', async t => {
  const listings = {
    '': [dir('parent')],
    parent: [dir('parent/one'), dir('parent/two')],
    'parent/one': [file('parent/one/end.txt')],
    'parent/two': [file('parent/two/end.txt')],
  };
  const one = Promise.withResolvers<TreeResponse>();
  const two = Promise.withResolvers<TreeResponse>();
  mockReads(t, listings, { 'parent/one': () => one.promise, 'parent/two': () => two.promise });
  win.localStorage.setItem(key, JSON.stringify(['', 'parent']));
  await renderTree();
  await settle(() => !!item('parent/one'));
  await click(action());
  assert.ok(action()?.disabled);
  await click(item('parent')?.querySelector('.tree-row'));
  assert.equal(item('parent')?.getAttribute('aria-expanded'), 'false');
  assert.ok(action() && !action()!.disabled);
  await act(async () => {
    one.resolve(response(listings, 'parent/one'));
    two.resolve(response(listings, 'parent/two'));
    await Promise.all([one.promise, two.promise]);
  });
  assert.equal(item('parent')?.getAttribute('aria-expanded'), 'false');
  assert.equal(item('parent/one'), null);
  await click(action());
  await settle(() => !!item('parent/one'));
  assert.equal(item('parent/one')?.getAttribute('aria-expanded'), 'false');
  assert.equal(item('parent/two')?.getAttribute('aria-expanded'), 'false');
});

test('restarting after cancellation shares the same bounded read slots', async t => {
  const paths = Array.from({ length: 10 }, (_, index) => `restart-${index}`);
  const listings: Listings = { '': paths.map(path => dir(path)) };
  const pending = new Map(paths.map(path => [path, Promise.withResolvers<TreeResponse>()]));
  const started: string[] = [];
  const overrides: Overrides = {};
  let active = 0;
  let peak = 0;
  for (const path of paths) {
    listings[path] = [file(`${path}/end.txt`)];
    overrides[path] = async () => {
      started.push(path);
      active++;
      peak = Math.max(peak, active);
      try { return await pending.get(path)!.promise; } finally { active--; }
    };
  }
  mockReads(t, listings, overrides);
  win.localStorage.setItem(key, JSON.stringify(['']));
  await renderTree();
  await click(action());
  assert.equal(started.length, 6);
  await click(action('收合資料夾'));
  await click(action());
  assert.equal(started.length, 6);
  for (const path of paths) {
    await settle(() => started.includes(path));
    await act(async () => { pending.get(path)!.resolve(response(listings, path)); await pending.get(path)!.promise; });
  }
  await settle(() => paths.every(path => item(path)?.getAttribute('aria-expanded') === 'true'));
  assert.equal(peak, 6);
  assert.equal(started.length, paths.length);
});

test('collapse all cancels running and queued reads without late expansion', async t => {
  const paths = Array.from({ length: 10 }, (_, index) => `wait-${index}`);
  const listings: Listings = { '': paths.map(path => dir(path)) };
  const pending = new Map(paths.map(path => [path, Promise.withResolvers<TreeResponse>()]));
  const started: string[] = [];
  const overrides: Overrides = {};
  for (const path of paths) {
    listings[path] = [file(`${path}/end.txt`)];
    overrides[path] = () => { started.push(path); return pending.get(path)!.promise; };
  }
  mockReads(t, listings, overrides);
  win.localStorage.setItem(key, JSON.stringify(['']));
  await renderTree();
  await click(action());
  assert.equal(started.length, 6);
  assert.ok(action()?.disabled);
  await click(action('收合資料夾'));
  await act(async () => { for (const path of started) pending.get(path)!.resolve(response(listings, path)); await Promise.all(started.map(path => pending.get(path)!.promise)); });
  await act(async () => { await setImmediate(); });
  assert.equal(started.length, 6);
  assert.ok(paths.every(path => item(path)?.getAttribute('aria-expanded') === 'false' && !item(path)?.hasAttribute('aria-busy')));
  assert.ok(action() && !action()!.disabled);
  assert.deepEqual(JSON.parse(win.localStorage.getItem(key)!), ['']);
});

test('navigation and filter changes cancel an unfinished batch without reopening folders', async t => {
  const listings = { '': [dir('pending'), file('chosen.txt')], pending: [file('pending/end.txt')] };
  const pending = Promise.withResolvers<TreeResponse>();
  mockReads(t, listings, { pending: () => pending.promise });
  win.localStorage.setItem(key, JSON.stringify(['']));
  await renderTree();
  await click(action());
  await renderTree(new URLSearchParams({ path: 'chosen.txt', noise: '1' }));
  const trigger = action('更多');
  await act(async () => { (trigger as unknown as HTMLElement).focus(); });
  await act(async () => { pending.resolve(response(listings, 'pending')); await pending.promise; });
  await act(async () => { await setImmediate(); });
  assert.equal(item('pending')?.getAttribute('aria-expanded'), 'false');
  assert.equal(item('pending')?.hasAttribute('aria-busy'), false);
  assert.equal(item('pending/end.txt'), null);
  assert.equal(item('chosen.txt')?.getAttribute('aria-current'), 'location');
  assert.equal(doc.activeElement, trigger);
  await click(action());
  await settle(() => !!item('pending/end.txt'));
});

test('a failed folder keeps its own retry while successful siblings open without extra reads', async t => {
  const listings = { '': [dir('bad'), dir('good')], bad: [file('bad/end.txt')], good: [file('good/end.txt')] };
  let fail = true;
  let attempts = 0;
  mockReads(t, listings, { bad: async () => { attempts++; if (fail) throw new TypeError('Failed to fetch'); return response(listings, 'bad'); } });
  win.localStorage.setItem(key, JSON.stringify(['']));
  await renderTree();
  await click(action());
  await settle(() => !!item('good/end.txt') && !!item('bad')?.querySelector('[role="alert"]'));
  assert.equal(item('bad')?.getAttribute('aria-expanded'), 'true');
  assert.equal(attempts, 1);
  fail = false;
  await click(item('bad')?.querySelector('button'));
  await settle(() => !!item('bad/end.txt'));
  assert.equal(attempts, 2);
  assert.equal(action(), undefined);
});

test('a manually opened failing folder shows the same explicit retry', async t => {
  const listings = { '': [dir('bad')], bad: [file('bad/end.txt')] };
  let fail = true;
  let attempts = 0;
  mockReads(t, listings, { bad: async () => { attempts++; if (fail) throw new TypeError('Failed to fetch'); return response(listings, 'bad'); } });
  win.localStorage.setItem(key, JSON.stringify(['']));
  await renderTree();
  await click(item('bad')?.querySelector('.tree-row'));
  await settle(() => !!item('bad')?.querySelector('[role=\"alert\"]'));
  assert.equal(attempts, 1);
  fail = false;
  await click(item('bad')?.querySelector('button'));
  await settle(() => !!item('bad/end.txt'));
  assert.equal(attempts, 2);
});

test('the command has the requested accessible labels in all three locales', () => {
  assert.equal(twTree.expandNextLevel, '展開下一層');
  assert.equal(cnTree.expandNextLevel, '展开下一级');
  assert.equal(enTree.expandNextLevel, 'Expand next level');
});
