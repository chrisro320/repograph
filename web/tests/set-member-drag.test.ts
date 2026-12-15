import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { environmentManager } from '@tanstack/query-core';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import type { createRoot as CreateRoot, Root } from 'react-dom/client';
import type { AssetDetail, SetDetail, SetPatch, SetRef, SetSimilar, Taxonomy } from '@contract';
import { href } from '../src/routes';
import { indexCategories } from '../src/shared/taxonomy';
import type { DragPayload } from '../src/features/assets/taxonomyManage';
import type * as GalleryComponents from '../src/features/assets/GalleryWall';
import type * as StackComponents from '../src/features/assets/StackDrag';
import type * as PointerComponents from '../src/shared/pointerDrag';
import type { ManageNotice } from '../src/shared/manageNotice';
import type { ReviewWorkbench as Workbench } from '../src/features/review/ReviewWorkbench';
import type { SetDrawer as Drawer } from '../src/features/assets/SetDrawer';
import type { api as Api } from '../src/api';
import type { api as Transport } from '../src/api/fetch';

const win = new Window({ url: 'http://127.0.0.1/#/assets' });
const doc = win.document;
const pointer = { bubbles: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse' };
let root: Root | undefined;
let createRoot: typeof CreateRoot;
let ReviewWorkbench: typeof Workbench;
let SetDrawer: typeof Drawer;
let gallery: typeof GalleryComponents;
let stack: typeof StackComponents;
let pointerUI: typeof PointerComponents;
let api: typeof Api;
let transport: typeof Transport;
let hit: Element | null = null;
let serial = 0;
let frameId = 0;
const frames = new Map<number, FrameRequestCallback>();

before(async () => {
  environmentManager.setIsServer(() => true);
  Object.assign(globalThis, {
    window: win, document: doc, localStorage: win.localStorage, sessionStorage: win.sessionStorage,
    Element: win.Element, HTMLElement: win.HTMLElement, HTMLAnchorElement: win.HTMLAnchorElement,
    HTMLInputElement: win.HTMLInputElement, HTMLDialogElement: win.HTMLDialogElement, HTMLImageElement: win.HTMLImageElement,
    Node: win.Node, NodeFilter: win.NodeFilter, Event: win.Event, PointerEvent: win.PointerEvent,
    MouseEvent: win.MouseEvent, KeyboardEvent: win.KeyboardEvent, MutationObserver: win.MutationObserver,
    ResizeObserver: win.ResizeObserver, DOMMatrixReadOnly: win.DOMMatrixReadOnly, Image: win.Image,
    AbortController: win.AbortController, AbortSignal: win.AbortSignal, CSS: win.CSS, devicePixelRatio: 1,
    matchMedia: win.matchMedia.bind(win), getComputedStyle: win.getComputedStyle.bind(win), IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (callback: FrameRequestCallback) => { const id = ++frameId; frames.set(id, callback); return id; },
    cancelAnimationFrame: (id: number) => { frames.delete(id); },
  });
  Object.defineProperties(win.HTMLElement.prototype, {
    getAnimations: { value: () => [] }, setPointerCapture: { value: () => {} },
    animate: { value: () => ({ cancel() {} }) }, showPopover: { value: () => {} }, hidePopover: { value: () => {} },
  });
  Object.defineProperty(doc, 'elementFromPoint', { value: () => hit });
  doc.documentElement.dataset.motion = 'off';
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(() => { hooks.deregister(); return win.close(); });
  createRoot = (await import('react-dom/client')).createRoot;
  ReviewWorkbench = (await import('../src/features/review/ReviewWorkbench')).ReviewWorkbench;
  SetDrawer = (await import('../src/features/assets/SetDrawer')).SetDrawer;
  gallery = await import('../src/features/assets/GalleryWall');
  stack = await import('../src/features/assets/StackDrag');
  pointerUI = await import('../src/shared/pointerDrag');
  api = (await import('../src/api')).api;
  transport = (await import('../src/api/fetch')).api;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  doc.body.replaceChildren();
  hit = null;
  frames.clear();
});

async function settle(condition: () => boolean) {
  for (let attempt = 0; attempt < 40 && !condition(); attempt++) await act(async () => { await setImmediate(); });
  assert.ok(condition(), doc.body.textContent ?? '');
}

async function render(node: ReactElement) {
  const mount = doc.createElement('div');
  doc.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => root!.render(node));
  return mount;
}

function fixture(count: number): { set: SetDetail; assets: AssetDetail[] } {
  const id = `set-member-test-${++serial}`;
  const names = Array.from({ length: count }, (_, index) => `art/${id}-${index}.wav`);
  const ref: SetRef = { id, title: 'Studies', state: 'confirmed', role: 'reference', size: count, previews: names.slice(1, 3), kinds: ['audio'] };
  const assets: AssetDetail[] = names.map(path => ({
    path, name: path.split('/').at(-1)!, ext: 'wav', kind: 'audio', size: 8, mtime: '2026-01-01', zone: null, width: null, height: null,
    status: 'unreviewed', fields: {}, tags: [], cleanup: null, inbound: 0, dup_group: null, content_changed: false, has_provenance: false,
    protect: [], set: ref, category: null, category_source: null, category_unknown: false, suggestion: null, unit: null,
    meta: null, refs: [], duplicates: [], git_last: null,
  }));
  return { assets, set: { id, title: ref.title, state: ref.state, category: null, members: names, cover: names[0], roles: {}, note: '', reason: '',
    confidence: null, by: '', created_at: '', updated_at: '', revision: `revision-${serial}`, cover_path: names[0], missing: [],
    items: assets.map(item => ({ ...item, role: 'reference' })) } };
}

function mockFixture(t: test.TestContext, set: SetDetail) {
  const writes: { id: string; changes: SetPatch; revision: string }[] = [];
  t.mock.method(transport, 'set', async () => set);
  t.mock.method(transport, 'taxonomy', async () => ({ assets: [], max_leaf: null }) as Taxonomy);
  t.mock.method(transport, 'setSimilar', async () => ({ revision: set.revision, ready: true, items: [] }) as SetSimilar);
  t.mock.method(api, 'patchSet', async (id, changes, revision) => {
    writes.push({ id, changes, revision });
    const remain = set.members.filter(path => !changes.remove?.includes(path));
    return { revision: `${revision}-after`, item: remain.length < 2 ? null : { ...set, members: remain } };
  });
  return writes;
}

async function mountWorkbench(set: SetDetail, assets: AssetDetail[]) {
  const notices: ManageNotice[] = [];
  const chosen: string[] = [];
  let detached = 0;
  let closed = 0;
  const navigation = { previous: true, next: true, neighbours: [], inSet: true, suggestionQueue: false,
    find: async () => () => { chosen.push('next'); }, findNextSet: async () => null,
    choose: (path: string) => { chosen.push(path); }, retry: () => {} };
  const mount = await render(createElement(ReviewWorkbench, {
    path: assets[0].path, asset: assets[0], revision: set.revision, original: undefined, originalSize: false,
    pending: false, dirty: false, saveFailed: false, transitioning: false, fallback: null, navigation,
    onClose: () => { closed++; }, beforeWrite: async proceed => { proceed?.(); return true; }, step: () => {}, accept: () => {}, dismiss: () => {},
    inspector: () => {}, actionRail: () => {}, opinionRail: () => {}, writable: true, onManageAction: notice => notices.push(notice),
    onOpenSet: () => {}, onDetach: () => { detached++; }, onUndo: () => {}, undoing: false, notice: null, setPanel: () => null,
  }));
  await settle(() => mount.querySelectorAll('.bench-frames button').length === assets.length);
  return { mount, notices, chosen, detached: () => detached, closed: () => closed };
}

async function click(target: Element, options: MouseEventInit = {}) {
  await act(async () => target.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, ...options })));
}

async function startDrag(target: Element) {
  await act(async () => target.dispatchEvent(new win.PointerEvent('pointerdown', pointer)));
  await act(async () => win.dispatchEvent(new win.PointerEvent('pointermove', { ...pointer, clientX: 20, clientY: 20 })));
}

async function drop(target: Element) {
  hit = target;
  await act(async () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(callback => callback(0));
  });
  await act(async () => win.dispatchEvent(new win.PointerEvent('pointerup', { ...pointer, clientX: 20, clientY: 20 })));
}

test('filmstrip modifier clicks select a range while plain click still navigates', async t => {
  const { set, assets } = fixture(4);
  mockFixture(t, set);
  const { mount, chosen } = await mountWorkbench(set, assets);
  const tiles = [...mount.querySelectorAll('.bench-frames button')];
  await click(tiles[1], { ctrlKey: true });
  await click(tiles[3], { shiftKey: true });
  assert.deepEqual(tiles.map(tile => tile.hasAttribute('data-picked')), [false, true, true, true]);
  await click(tiles[2], { metaKey: true });
  assert.deepEqual(tiles.map(tile => tile.hasAttribute('data-picked')), [false, true, false, true]);
  await click(tiles[0]);
  assert.deepEqual(chosen, []);
  await click(tiles[2]);
  assert.deepEqual(chosen, [assets[2].path]);
});

test('filmstrip drag removes the selected members in one undoable write and escape cancels', async t => {
  const { set, assets } = fixture(4);
  const writes = mockFixture(t, set);
  const { mount, notices, chosen } = await mountWorkbench(set, assets);
  const tiles = [...mount.querySelectorAll('.bench-frames button')];
  await click(tiles[0], { ctrlKey: true });
  await click(tiles[2], { ctrlKey: true });
  await startDrag(tiles[0]);
  assert.equal(mount.querySelector('.bench-member-drop')?.textContent, '移出素材組');
  assert.equal(doc.querySelector('.pointer-drag-layer')?.getAttribute('popover'), 'manual');
  await act(async () => win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await drop(mount.querySelector('.bench-canvas')!);
  assert.deepEqual(writes, []);
  await startDrag(tiles[0]);
  await drop(mount.querySelector('.bench-canvas')!);
  await settle(() => notices.length === 1);
  assert.deepEqual(writes, [{ id: set.id, changes: { remove: [assets[0].path, assets[2].path] }, revision: set.revision }]);
  assert.equal(notices[0].undoable, true);
  assert.deepEqual(chosen, [assets[1].path]);
});

test('dragging all but one member dissolves the set and detaches the workbench', async t => {
  const { set, assets } = fixture(3);
  const writes = mockFixture(t, set);
  const { mount, notices, detached, chosen } = await mountWorkbench(set, assets);
  const tiles = [...mount.querySelectorAll('.bench-frames button')];
  await click(tiles[0], { ctrlKey: true });
  await click(tiles[1], { shiftKey: true });
  await startDrag(tiles[1]);
  await drop(mount.querySelector('.bench-canvas')!);
  await settle(() => notices.length === 1);
  assert.deepEqual(writes, [{ id: set.id, changes: { remove: [assets[0].path, assets[1].path] }, revision: set.revision }]);
  assert.equal(detached(), 1);
  assert.deepEqual(chosen, []);
  assert.match(notices[0].message, /解散/);
  assert.equal(notices[0].undoable, true);
});

test('set drawer supports modifier selection and a single drop-strip removal', async t => {
  const { set, assets } = fixture(4);
  const writes = mockFixture(t, set);
  const notices: ManageNotice[] = [];
  const previews: string[] = [];
  const mount = await render(createElement(SetDrawer, { id: set.id, embedded: true, writable: true, categories: new Map(), activePath: assets[0].path,
    memberUrl: path => `#/assets?quick=${path}`, openPreview: path => previews.push(path), onClose: () => {},
    beforeWrite: async () => true, onManageAction: notice => notices.push(notice) }));
  await settle(() => mount.querySelectorAll('.set-member a').length === assets.length);
  const tiles = [...mount.querySelectorAll('.set-member a')];
  await click(tiles[2], { shiftKey: true });
  assert.deepEqual([...mount.querySelectorAll('.set-member')].map(tile => tile.hasAttribute('data-picked')), [true, true, true, false]);
  await act(async () => tiles[2].dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await click(tiles[0], { ctrlKey: true });
  await click(tiles[1], { shiftKey: true });
  assert.deepEqual([...mount.querySelectorAll('.set-member')].map(tile => tile.hasAttribute('data-picked')), [true, true, false, false]);
  await startDrag(tiles[1]);
  const dropStrip = mount.querySelector('.set-drawer-footer')!;
  assert.equal(dropStrip.querySelector('.set-member-drop')?.textContent, '移出素材組');
  await drop(dropStrip);
  await settle(() => notices.length === 1);
  assert.deepEqual(writes, [{ id: set.id, changes: { remove: [assets[0].path, assets[1].path] }, revision: set.revision }]);
  assert.deepEqual(previews, [assets[2].path]);
  assert.equal(notices[0].undoable, true);
});

for (const destination of ['wall', 'other set'] as const) test(`expanded set members drag to the ${destination}`, async t => {
  const source = fixture(4);
  const other = fixture(3);
  other.set.revision = source.set.revision;
  const revision = source.set.revision;
  const notices: ManageNotice[] = [];
  const writes: { id: string; changes: SetPatch; revision: string }[] = [];
  t.mock.method(transport, 'set', async id => id === source.set.id ? source.set : other.set);
  t.mock.method(transport, 'taxonomy', async () => ({ assets: [], max_leaf: null }) as Taxonomy);
  t.mock.method(api, 'patchSet', async (id, changes, token) => {
    writes.push({ id, changes, revision: token });
    return { revision: `${token}-after`, item: id === source.set.id ? source.set : other.set };
  });

  const proto = win.HTMLElement.prototype;
  const properties = ['clientWidth', 'clientHeight', 'getBoundingClientRect'].map(key => [key, Object.getOwnPropertyDescriptor(proto, key)] as const);
  Object.defineProperties(proto, {
    clientWidth: { configurable: true, get: () => 900 },
    clientHeight: { configurable: true, get: () => 700 },
    getBoundingClientRect: { configurable: true, value: function (this: HTMLElement) {
      return this.classList.contains('pointer-drag-ghost') ? new win.DOMRect(0, 0, 80, 40) : new win.DOMRect(0, 0, 140, 100);
    } },
  });
  const style = globalThis.getComputedStyle;
  Object.assign(globalThis, { getComputedStyle: (element: Element) => {
    const result = win.getComputedStyle(element as unknown as typeof win.document.body);
    if (!element.classList.contains('gallery-scroller')) return result;
    return new Proxy(result, { get(target, key) {
      if (key === 'getPropertyValue') return (name: string) => name === '--card-aspect' ? '1.65' : target.getPropertyValue(name);
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  } });
  t.after(() => {
    Object.assign(globalThis, { getComputedStyle: style });
    for (const [key, descriptor] of properties) {
      if (descriptor) Object.defineProperty(proto, key, descriptor);
      else Reflect.deleteProperty(proto, key);
    }
  });

  let previewClock: (() => void) | undefined;
  const timeout = win.setTimeout.bind(win);
  t.mock.method(win, 'setTimeout', (callback, delay, ...args) => {
    if (delay === 1000 && typeof callback === 'function') {
      previewClock = () => callback(...args);
      return 999999;
    }
    return timeout(callback, delay, ...args);
  });
  const sourceRef = { ...source.assets[0].set!, matching_members: source.set.members };
  const otherRef = { ...other.assets[0].set!, matching_members: other.set.members };
  const page = { items: [{ ...source.assets[0], set: sourceRef }, { ...other.assets[0], set: otherRef }], total: 2, offset: 0, revision, generation: 0 };
  const query = { sets: 'collapse' as const, limit: 120 };
  function Harness() {
    const { drag, start, ghost } = pointerUI.usePointerDrag<DragPayload>();
    const payload = drag?.payload ?? null;
    const session = payload?.kind === 'assets' ? stack.stackSession(payload, revision) : undefined;
    return createElement('div', { className: 'gallery-feature' },
      createElement(pointerUI.PointerDragOverlay, { drag, ghost, className: 'gallery-feature' }),
      createElement(stack.StackGallery, { session, notice: notice => notices.push(notice) },
        createElement(gallery.GalleryWall, {
          filterKey: `set-test-${source.set.id}`, folders: null, tools: null, popovers: null, density: 'medium', arrange: 'grid',
          query, plans: [], planLabel: 'plan', revision, readonlyReason: null, stamp: null, selected: '',
          assetUrl: path => href('assets', { quick: path }), planUrl: id => href('assets', { plan: id }), rememberOrigin: () => {},
          categories: indexCategories([]), reviewFields: [], tagClearHref: null, medialess: null, page,
          pages: { resource: { state: 'ready', data: page }, retry() {}, error: null, cached: () => [page] },
          onOpenSet: () => {}, onManageAction: notice => notices.push(notice), drag: payload, clearSelectionSignal: 0, startDrag: start,
        })));
  }

  const mount = await render(createElement(Harness));
  const sourceLink = mount.querySelector(`[data-set-plate="${source.set.id}"]`)!;
  assert.ok(sourceLink);
  await act(async () => sourceLink.dispatchEvent(new win.PointerEvent('pointerover', { ...pointer, buttons: 0 })));
  assert.ok(previewClock);
  await act(async () => previewClock?.());
  await settle(() => mount.querySelectorAll('[data-set-hover-member]').length === source.assets.length);
  const members = [...mount.querySelectorAll('[data-set-hover-member]')];
  await click(members[0], { ctrlKey: true });
  await click(members[1], { shiftKey: true });
  assert.deepEqual(members.map(member => member.hasAttribute('data-picked')), [true, true, false, false]);
  await startDrag(members[0]);
  const ghost = doc.querySelector<HTMLElement>('.pointer-drag-ghost')!;
  assert.equal(ghost.style.translate, '-20px 0px');
  assert.equal(doc.querySelector('.pointer-drag-layer')?.getAttribute('popover'), 'manual');
  const wall = mount.querySelector('.gallery-scroller')!;
  assert.equal(wall.getAttribute('data-pointer-drop'), 'remove');
  assert.equal(mount.querySelector('.gallery-member-drop')?.textContent, '移出素材組');
  const target = destination === 'wall' ? wall : mount.querySelector(`[data-set-plate="${other.set.id}"]`)!.closest('.set-plate')!;
  await drop(target);
  await settle(() => notices.length === 1);
  assert.deepEqual(writes, [{ id: destination === 'wall' ? source.set.id : other.set.id,
    changes: destination === 'wall' ? { remove: [source.assets[0].path, source.assets[1].path] } : { add: [source.assets[0].path, source.assets[1].path] }, revision }]);
  assert.equal(notices[0].undoable, true);
});
