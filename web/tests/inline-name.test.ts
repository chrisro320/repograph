import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { environmentManager } from '@tanstack/query-core';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import type { createRoot as createReactRoot, Root } from 'react-dom/client';
import type { AssetItem, SetDetail, SetRef } from '@contract';
import type { ManageNotice } from '../src/shared/manageNotice';
import type { InlineName as NameComponent } from '../src/shared/InlineName';
import type { AssetPlate as AssetComponent } from '../src/features/assets/GalleryPlates';
import type { SetPlate as SetComponent } from '../src/features/assets/SetPlate';
import type { ObjectActions as ActionsComponent } from '../src/shared/ObjectActions';
import type { api as Api } from '../src/api';

const window = new Window({ url: 'http://127.0.0.1/#/assets?quick=art%2Fhero.png' });
const document = window.document;
let createRoot: typeof createReactRoot;
let root: Root | undefined;
let InlineName: typeof NameComponent;
let AssetPlate: typeof AssetComponent;
let SetPlate: typeof SetComponent;
let ObjectActions: typeof ActionsComponent;
let api: typeof Api;

before(async () => {
  environmentManager.setIsServer(() => true);
  Object.assign(globalThis, { window, document, localStorage: window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
    Element: window.Element, HTMLElement: window.HTMLElement, HTMLAnchorElement: window.HTMLAnchorElement,
    HTMLInputElement: window.HTMLInputElement, HTMLDialogElement: window.HTMLDialogElement,
    Node: window.Node, NodeFilter: window.NodeFilter, CSS: window.CSS,
    getComputedStyle: window.getComputedStyle.bind(window), requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window) });
  Object.defineProperties(window.HTMLElement.prototype, { getAnimations: { value: () => [] }, showPopover: { value: () => {} } });
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(() => { hooks.deregister(); return window.close(); });
  ({ createRoot } = await import('react-dom/client'));
  ({ InlineName } = await import('../src/shared/InlineName'));
  ({ AssetPlate } = await import('../src/features/assets/GalleryPlates'));
  ({ SetPlate } = await import('../src/features/assets/SetPlate'));
  ({ ObjectActions } = await import('../src/shared/ObjectActions'));
  ({ api } = await import('../src/api'));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  window.history.replaceState(null, '', '#/assets?quick=art%2Fhero.png');
});

async function render(node: React.ReactElement) {
  const mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => root?.render(node));
  return mount;
}

async function editName(mount: Element) {
  await act(async () => mount.querySelector('.inline-name')!.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true })));
  const input = mount.querySelector('input')!;
  assert.ok(input);
  return input;
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

async function key(input: HTMLInputElement, value: string) {
  await act(async () => input.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })));
}

test('asset edit selects the stem and commits once, retaining the edited name until the write completes', async t => {
  const pending = Promise.withResolvers<{ revision: string; item: { path: string; broken_refs: number } }>();
  const calls: unknown[] = [];
  t.mock.method(api, 'renameAsset', async (input, revision) => { calls.push([input, revision]); return pending.promise; });
  const notices: ManageNotice[] = [];
  const mount = await render(createElement(InlineName, { target: { kind: 'asset', path: 'art/hero.png' }, name: 'hero.png',
    revision: 'r1', writable: true, onNotice: value => notices.push(value) }));
  const input = await editName(mount);
  assert.equal(input.value, 'hero.png');
  assert.equal(input.selectionStart, 0);
  assert.equal(input.selectionEnd, 4);
  await type(input, 'knight.png');
  await key(input, 'Enter');
  assert.deepEqual(calls, [[{ path: 'art/hero.png', name: 'knight' }, 'r1']]);
  assert.equal(input.value, 'knight.png');
  assert.equal(input.readOnly, true);
  await act(async () => pending.resolve({ revision: 'r2', item: { path: 'art/knight.png', broken_refs: 2 } }));
  assert.equal(mount.textContent, 'knight.png');
  assert.equal(window.location.hash, '#/assets?quick=art%2Fknight.png');
  assert.equal(notices[0].undoable, true);
  assert.match(notices[0].message, /2 處斷鏈/);
  assert.deepEqual(notices[0].rename, { from: 'art/hero.png', to: 'art/knight.png' });
});

test('escape, empty names and unchanged names do not write; blur commits a change', async t => {
  const calls: unknown[] = [];
  t.mock.method(api, 'renameAsset', async (input, revision) => {
    calls.push([input, revision]);
    return { revision: 'r2', item: { path: 'art/new.png', broken_refs: 0 } };
  });
  const mount = await render(createElement(InlineName, { target: { kind: 'asset', path: 'art/hero.png' }, name: 'hero.png',
    revision: 'r1', writable: true, onNotice: () => {} }));
  let input = await editName(mount);
  await type(input, 'other.png');
  await key(input, 'Escape');
  assert.equal(mount.textContent, 'hero.png');
  input = await editName(mount);
  await key(input, 'Enter');
  input = await editName(mount);
  await type(input, '   ');
  await key(input, 'Enter');
  assert.equal(calls.length, 0);
  input = await editName(mount);
  await type(input, 'new.png');
  await act(async () => input.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })));
  assert.deepEqual(calls, [[{ path: 'art/hero.png', name: 'new' }, 'r1']]);
});

test('a gallery background press commits the name once before marquee capture, without Enter or a card click', async t => {
  const calls: unknown[] = [];
  t.mock.method(api, 'patchSet', async (...args) => { calls.push(args); return { revision: 'r2', item: null }; });
  const mount = await render(createElement(InlineName, { target: { kind: 'set', id: 'set-1' }, name: 'Set',
    revision: 'r1', writable: true, onNotice: () => {} }));
  const input = await editName(mount);
  await type(input, 'lowpoly');
  const blank = document.createElement('div');
  mount.append(blank);
  let marquee = false;
  blank.addEventListener('pointerdown', event => { marquee = !event.defaultPrevented; event.preventDefault(); });
  const press = () => new window.PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, isPrimary: true });
  await act(async () => { input.dispatchEvent(press()); });
  assert.equal(calls.length, 0);
  await act(async () => { blank.dispatchEvent(press()); });
  assert.equal(marquee, false);
  assert.equal(mount.querySelector('input'), null);
  assert.equal(mount.textContent, 'lowpoly');
  assert.deepEqual(calls, [['set-1', { title: 'lowpoly' }, 'r1']]);
});

test('undo clears a pending optimistic set title even before the source refreshes', async t => {
  t.mock.method(api, 'patchSet', async () => ({ revision: 'r2', item: null }));
  const mount = await render(createElement(InlineName, { target: { kind: 'set', id: 'set-1' }, name: 'Set',
    revision: 'r1', writable: true, onNotice: () => {} }));
  const input = await editName(mount);
  await type(input, 'Renamed');
  await key(input, 'Enter');
  assert.equal(mount.textContent, 'Renamed');
  await act(async () => window.dispatchEvent(new window.Event('repograph:undo')));
  assert.equal(mount.textContent, 'Set');
});

test('write failures keep the editor and inline error available for retry', async t => {
  let attempt = 0;
  t.mock.method(api, 'patchSet', async () => {
    if (!attempt++) throw new Error('name conflict');
    return { revision: 'r2', item: null };
  });
  const mount = await render(createElement(InlineName, { target: { kind: 'set', id: 'set-1' }, name: 'Set',
    revision: 'r1', writable: true, onNotice: () => {} }));
  const input = await editName(mount);
  await type(input, 'Renamed');
  await key(input, 'Enter');
  assert.equal(input.value, 'Renamed');
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.ok(mount.querySelector('[role="alert"]')!.textContent);
  await key(input, 'Enter');
  assert.equal(attempt, 2);
  assert.equal(mount.textContent, 'Renamed');
});

const asset: AssetItem = { path: 'art/hero.png', name: 'hero.png', kind: 'audio', ext: 'png', size: 1, mtime: '',
  zone: null, width: null, height: null, status: 'unreviewed', content_changed: false, category: null, tags: [], cleanup: null,
  inbound: 0, fields: {}, unit: null, suggestion: null, category_unknown: false, category_source: null, set: null,
  dup_group: null, has_provenance: false, protect: [] };
const set: SetRef = { id: 'set-1', title: 'Set', size: 2, state: 'confirmed', role: 'concept', previews: [], kinds: ['audio'] };

test('the set rename command opens the visible inline title rather than a dialog', async t => {
  t.mock.method(globalThis, 'fetch', async (source: string) => {
    const url = new URL(source, window.location.href);
    if (url.pathname === '/api/meta') return Response.json({ repo_root: '/inline-name-test', catalog_revision: 'r1', catalog_writable: true,
      taxonomy_editable: true, config_creatable: false, read_only: false, set_roles: [], assistants: [],
      scan: { state: 'ready', version: 1 }, watch: { state: 'active' }, hygiene: { state: 'ready' }, checks: { plugins: [] },
      extracts: { plugins: [] }, panels: [], previewers: [] });
    return Response.json({ assets: [], max_leaf: null });
  });
  const detail: SetDetail = { id: set.id, title: set.title, state: 'confirmed', category: null, members: [asset.path], cover: asset.path,
    roles: {}, note: '', reason: '', confidence: null, by: 'human', created_at: '', updated_at: '', revision: 'r1',
    cover_path: asset.path, items: [{ ...asset, role: 'concept' }], missing: [] };
  const mount = await render(createElement('div', null,
    createElement(InlineName, { target: { kind: 'set', id: set.id }, name: set.title, revision: 'r1', writable: true, onNotice: () => {} }),
    createElement(ObjectActions, { target: { kind: 'set', set: detail }, revision: 'r1', writable: true, onNotice: () => {} })));
  await act(async () => mount.querySelector<HTMLButtonElement>('.object-more')!.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-context-action="rename"]')!.click());
  assert.ok(mount.querySelector('.inline-name input'));
  assert.equal(document.querySelector('dialog'), null);
});

test('the asset rename command targets its visible inline title', async () => {
  const mount = await render(createElement('div', null,
    createElement(InlineName, { target: { kind: 'asset', path: asset.path }, name: asset.name, revision: 'r1', writable: true, onNotice: () => {} }),
    createElement(ObjectActions, { target: { kind: 'asset', item: asset }, revision: 'r1', writable: true, onNotice: () => {} })));
  await act(async () => mount.querySelector<HTMLButtonElement>('.object-more')!.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-context-action="rename"]')!.click());
  assert.ok(mount.querySelector('.inline-name input'));
  assert.equal(document.querySelector('dialog'), null);
});

test('double-clicking asset or set card titles never opens or selects the card', async t => {
  const timers = new Map<number, () => void>();
  let serial = 0;
  t.mock.method(window, 'setTimeout', (fn: () => void) => { timers.set(++serial, fn); return serial; });
  t.mock.method(window, 'clearTimeout', (id?: number) => { if (id !== undefined) timers.delete(id); });
  let opened = 0, selected = 0;
  const rename = { revision: 'r1', writable: true, onNotice: () => {} };
  const navigation = { href: '#/assets?quick=art%2Fhero.png', current: false, rememberOrigin: () => { opened++; } };
  const mount = await render(createElement('div', null,
    createElement(AssetPlate, { asset, stamp: null, navigation, reviewFields: [], menu: () => {}, rename,
      selection: { active: true, disabled: false, toggle: () => { selected++; } } }),
    createElement(SetPlate, { set, cover: asset, href: navigation.href, current: false, rememberOrigin: () => { opened++; },
      memberHref: () => navigation.href, menu: () => {}, openHover: () => {}, rename,
      selection: { active: true, picked: false, disabled: false, toggle: () => { selected++; }, toggleMember: () => {} } })));
  for (const title of [...mount.querySelectorAll('.inline-name')]) {
    await act(async () => {
      title.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
      title.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 2 }));
      title.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0, detail: 2 }));
    });
    assert.ok(title.querySelector('input'));
    await key(title.querySelector('input')!, 'Escape');
  }
  await act(async () => { for (const callback of timers.values()) callback(); });
  assert.equal(opened, 0);
  assert.equal(selected, 0);
  const card = mount.querySelector<HTMLAnchorElement>('[data-plate-path]')!;
  await act(async () => card.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })));
  const input = card.querySelector('input');
  assert.ok(input);
  await key(input, 'Escape');
  const title = card.querySelector('.inline-name')!;
  await act(async () => title.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1 })));
  await act(async () => { for (const callback of [...timers.values()]) callback(); timers.clear(); });
  assert.equal(selected, 1);
  assert.equal(opened, 0);
});
