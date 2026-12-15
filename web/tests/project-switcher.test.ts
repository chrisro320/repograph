import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window, type Element as HappyElement, type HTMLButtonElement as HappyButton, type HTMLDivElement as HappyDiv,
  type HTMLInputElement as HappyInput } from 'happy-dom';
import { act, createElement } from 'react';
import type { createRoot as CreateRoot, Root } from 'react-dom/client';
import type { FolderListing, Meta, ProjectOpened } from '@contract';
import type { projects as Projects } from '../src/api';
import type { ProjectSwitcher as ProjectSwitcherComponent } from '../src/app/ProjectSwitcher';

const win = new Window({ url: 'http://127.0.0.1/' });
const doc = win.document;
const meta = {
  version: '1', repo_root: '/current', read_only: false, catalog_writable: true, switchable: true,
  scan: { state: 'ready', version: 0, files: 0, bytes: 0, carried: 0, completed_at: null },
  watch: { state: 'active', since: null, error: null },
} as unknown as Meta;
const initial: FolderListing = { path: '/home', parent: '/', dirs: [
  { name: 'one', path: '/home/one' }, { name: 'two', path: '/home/two' },
], truncated: false };
const child: FolderListing = { path: '/home/one', parent: '/home', dirs: [
  { name: 'nested', path: '/home/one/nested' },
], truncated: false };
let createRoot: typeof CreateRoot;
let ProjectSwitcher: typeof ProjectSwitcherComponent;
let projects: typeof Projects;
let root: Root | undefined;
let mount: HappyDiv;

before(async () => {
  Object.assign(globalThis, {
    window: win, document: doc, localStorage: win.localStorage, sessionStorage: win.sessionStorage,
    HTMLElement: win.HTMLElement, HTMLInputElement: win.HTMLInputElement, HTMLButtonElement: win.HTMLButtonElement,
    HTMLDialogElement: win.HTMLDialogElement, Element: win.Element, Node: win.Node, NodeFilter: win.NodeFilter,
    Event: win.Event, ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver,
    getComputedStyle: win.getComputedStyle.bind(win), CSS: win.CSS, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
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
  projects = (await import('../src/api')).projects;
  ProjectSwitcher = (await import('../src/app/ProjectSwitcher')).ProjectSwitcher;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  mount?.remove();
  doc.body.innerHTML = '';
});

async function settle() {
  for (let i = 0; i < 3; i++) await act(async () => { await setImmediate(); });
}

async function render() {
  mount = doc.createElement('div');
  doc.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => {
    root!.render(createElement(ProjectSwitcher, { meta, repo: 'current', rescan: () => {}, rescanning: false, rescanError: null, refresh: () => {} }));
  });
  await settle();
}

async function showBrowser() {
  const add = mount.querySelector('.project-actions button') as unknown as HTMLButtonElement;
  await act(async () => { add.click(); });
  await settle();
}

function row(name: string) {
  return [...mount.querySelectorAll('.folder-entry')].find(entry => entry.querySelector('.folder-open')?.textContent === name)!;
}

async function click(element: HappyElement) {
  await act(async () => { (element as HappyButton).click(); });
  await settle();
}

test('choosing a listed folder opens it immediately and disables competing selections', async t => {
  t.mock.method(projects, 'list', async () => ({ current_id: null, recent: [] }));
  const browsed: (string | null)[] = [];
  t.mock.method(projects, 'browse', async (path: string | null) => { browsed.push(path); return initial; });
  const calls: { path: string; signal?: AbortSignal }[] = [];
  const pending = Promise.withResolvers<ProjectOpened>();
  t.mock.method(projects, 'openFolder', (path: string, signal?: AbortSignal) => { calls.push({ path, signal }); return pending.promise; });
  await render();
  await showBrowser();
  await click(row('one').querySelector('.folder-open')!);
  assert.deepEqual(browsed, [null]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/home/one');
  assert.equal(calls[0].signal?.aborted, false);
  assert.equal((row('two').querySelector('.folder-open') as HappyButton).disabled, true);
  assert.equal((row('two').querySelector('.folder-browse') as HappyButton).disabled, true);
  assert.equal((mount.querySelector('#project-folder-path') as HappyInput).value, '/home/one');
  await act(async () => { pending.resolve({ changed: false, hash: null }); });
  await settle();
  assert.equal(mount.querySelector('dialog'), null);
});

test('folder names and current paths with trailing spaces remain exact', async t => {
  t.mock.method(projects, 'list', async () => ({ current_id: null, recent: [] }));
  t.mock.method(projects, 'browse', async (path: string | null) => path
    ? { path: '/home/odd ', parent: '/home', dirs: [], truncated: false }
    : { ...initial, dirs: [{ name: 'odd ', path: '/home/odd ' }] });
  const opened: string[] = [];
  t.mock.method(projects, 'openFolder', async (path: string) => { opened.push(path); return { changed: false, hash: null }; });
  await render();
  await showBrowser();
  await click(row('odd ').querySelector('.folder-open')!);
  assert.deepEqual(opened, ['/home/odd ']);
  await showBrowser();
  await click(row('odd ').querySelector('.folder-browse')!);
  await click(mount.querySelector('.add-project-path button')!);
  assert.deepEqual(opened, ['/home/odd ', '/home/odd ']);
});

test('the secondary browse control navigates without opening, and nested folders still open in one click', async t => {
  t.mock.method(projects, 'list', async () => ({ current_id: null, recent: [] }));
  const browsed: (string | null)[] = [];
  t.mock.method(projects, 'browse', async (path: string | null) => { browsed.push(path); return path === '/home/one' ? child : initial; });
  const opened: string[] = [];
  t.mock.method(projects, 'openFolder', async (path: string) => { opened.push(path); return { changed: false, hash: null }; });
  await render();
  await showBrowser();
  const browse = row('one').querySelector('.folder-browse')!;
  assert.equal(browse.getAttribute('aria-label'), '瀏覽「one」內部');
  await click(browse);
  assert.deepEqual(browsed, [null, '/home/one']);
  assert.deepEqual(opened, []);
  await click(row('nested').querySelector('.folder-open')!);
  assert.deepEqual(opened, ['/home/one/nested']);
});

test('typing a path and submitting opens it directly; cancelling without choosing does nothing', async t => {
  t.mock.method(projects, 'list', async () => ({ current_id: null, recent: [] }));
  t.mock.method(projects, 'browse', async () => initial);
  const opened: string[] = [];
  t.mock.method(projects, 'openFolder', async (path: string) => { opened.push(path); return { changed: false, hash: null }; });
  await render();
  await showBrowser();
  await click(mount.querySelector('.add-project-actions button')!);
  assert.deepEqual(opened, []);
  await showBrowser();
  const input = mount.querySelector('#project-folder-path') as HappyInput;
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(input, ' /typed/project ');
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
  await click(mount.querySelector('.add-project-path button')!);
  assert.deepEqual(opened, ['/typed/project']);
});

test('opening errors retain the chosen path for retry and stopping aborts the request', async t => {
  t.mock.method(projects, 'list', async () => ({ current_id: null, recent: [] }));
  t.mock.method(projects, 'browse', async () => initial);
  let attempt = 0;
  let signal: AbortSignal | undefined;
  const pending = Promise.withResolvers<ProjectOpened>();
  t.mock.method(projects, 'openFolder', async (_path: string, nextSignal?: AbortSignal) => {
    attempt++;
    signal = nextSignal;
    if (attempt === 1) throw new Error('open failed');
    return pending.promise;
  });
  await render();
  await showBrowser();
  await click(row('one').querySelector('.folder-open')!);
  assert.ok(mount.querySelector('.project-failure[role="alert"]'));
  assert.equal((mount.querySelector('#project-folder-path') as HappyInput).value, '/home/one');
  await click(mount.querySelector('.add-project-path button')!);
  assert.equal(attempt, 2);
  await click(mount.querySelector('.add-project-actions button')!);
  assert.equal(signal?.aborted, true);
  assert.equal(mount.querySelector('dialog'), null);
  await act(async () => { pending.resolve({ changed: false, hash: null }); });
});
