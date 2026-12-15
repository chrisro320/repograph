import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { environmentManager } from '@tanstack/query-core';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import type { createRoot as CreateRoot, Root } from 'react-dom/client';
import type { AssetDetail, AssetItem, Taxonomy, TaxNode } from '@contract';
import { href } from '../src/routes';
import { indexCategories } from '../src/shared/taxonomy';
import type { AssetDragPayload, DragPayload } from '../src/features/assets/taxonomyManage';
import type * as GalleryComponents from '../src/features/assets/GalleryWall';
import type * as PointerComponents from '../src/shared/pointerDrag';
import type { ManageNotice } from '../src/shared/manageNotice';
import type { ReviewWorkbench as Workbench } from '../src/features/review/ReviewWorkbench';
import type { api as Api } from '../src/api';
import type { api as Transport } from '../src/api/fetch';

const win = new Window({ url: 'http://127.0.0.1/#/assets' });
const doc = win.document;
const pointer = { bubbles: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse' };
const node = (id: string, label: string, count: number, children: TaxNode[] = []): TaxNode =>
  ({ id, label, count, children, note: '', suggested: 0, oversized: false, cover: null, previews: [] });
const architect = node('character/architect', '建築師', 4);
const tree = [node('character', '角色', 4, [architect])];
let root: Root | undefined;
let createRoot: typeof CreateRoot;
let ReviewWorkbench: typeof Workbench;
let gallery: typeof GalleryComponents;
let pointerUI: typeof PointerComponents;
let api: typeof Api;
let transport: typeof Transport;
let hit: Element | null = null;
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
  gallery = await import('../src/features/assets/GalleryWall');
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

async function render(element: ReactElement) {
  const mount = doc.createElement('div');
  doc.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => root!.render(element));
  return mount;
}

function files(category: string, count: number): AssetDetail[] {
  return Array.from({ length: count }, (_, index) => {
    const path = `art/${category.replace('/', '-')}-${index}.wav`;
    return {
      path, name: path.split('/').at(-1)!, ext: 'wav', kind: 'audio', size: 8, mtime: '2026-01-01', zone: null, width: null, height: null,
      status: 'unreviewed', fields: {}, tags: [], cleanup: null, inbound: 0, dup_group: null, content_changed: false, has_provenance: false,
      protect: [], set: null, category, category_source: 'agent', category_unknown: false, suggestion: null, unit: null,
      meta: null, refs: [], duplicates: [], git_last: null,
    };
  });
}

function mockTaxonomy(t: test.TestContext) {
  t.mock.method(transport, 'taxonomy', async () => ({ assets: tree }) as unknown as Taxonomy);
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

function workbench(loose: AssetDetail[], onManageAction: (notice: ManageNotice) => void, chosen: string[]) {
  const navigation = { previous: true, next: true, neighbours: loose, inSet: false, suggestionQueue: false,
    find: async () => null, findNextSet: async () => null, choose: (path: string) => { chosen.push(path); }, retry: () => {} };
  return render(createElement(ReviewWorkbench, {
    path: loose[0].path, asset: loose[0], revision: 'catalog-1', original: undefined, originalSize: false,
    pending: false, dirty: false, saveFailed: false, transitioning: false, fallback: null, navigation,
    onClose: () => {}, beforeWrite: async proceed => { proceed?.(); return true; }, step: () => {}, accept: () => {}, dismiss: () => {},
    inspector: () => {}, actionRail: () => {}, opinionRail: () => {}, writable: true, onManageAction,
    onOpenSet: () => {}, onDetach: () => {}, onUndo: () => {}, undoing: false, notice: null, setPanel: () => null,
  }));
}

test('nearby strip outside a set lifts the selected files to the parent category in one move', async t => {
  mockTaxonomy(t);
  const loose = files('character/architect', 4);
  const moves: { input: unknown; revision: string | undefined }[] = [];
  t.mock.method(api, 'moveAssets', async (input: unknown, revision?: string) => {
    moves.push({ input, revision });
    return { revision: `${revision}-moved`, item: { moved: 2 } };
  });
  const notices: ManageNotice[] = [];
  const chosen: string[] = [];
  const mount = await workbench(loose, notice => notices.push(notice), chosen);
  await settle(() => mount.querySelectorAll('.bench-frames button[data-pointer-source]').length === loose.length);
  const tiles = [...mount.querySelectorAll('.bench-frames button')];
  await click(tiles[0], { ctrlKey: true });
  await click(tiles[2], { ctrlKey: true });
  assert.deepEqual(tiles.map(tile => tile.querySelector('.bench-frame-check') !== null), [true, false, true, false]);
  assert.deepEqual(chosen, []);
  await startDrag(tiles[2]);
  assert.match(mount.querySelector('.bench-member-drop')?.textContent ?? '', /角色/);
  await drop(mount.querySelector('.bench-canvas')!);
  await settle(() => notices.length === 1);
  assert.deepEqual(moves, [{ input: { category: 'character', paths: [loose[0].path, loose[2].path], sets: [] }, revision: 'catalog-1' }]);
  assert.equal(notices[0].undoable, true);
  assert.deepEqual(chosen, [loose[1].path]);
});

test('nearby strip files in a top-level category cannot be lifted', async t => {
  mockTaxonomy(t);
  const loose = files('character', 2);
  const mount = await workbench(loose, () => {}, []);
  await settle(() => mount.querySelectorAll('.bench-frames button').length === loose.length);
  for (let attempt = 0; attempt < 5; attempt++) await act(async () => { await setImmediate(); });
  assert.equal(mount.querySelectorAll('.bench-frames button[data-pointer-source]').length, 0);
  await startDrag(mount.querySelector('.bench-frames button')!);
  assert.equal(mount.querySelector('.bench-member-drop'), null);
});

test('expanded category folder members drag onto the wall to land in the current category', async t => {
  mockTaxonomy(t);
  const members: AssetItem[] = files('character/architect', 4);
  const revision = 'catalog-1';
  t.mock.method(transport, 'assets', async () => ({ items: members, total: members.length, offset: 0, revision, generation: 0 }));
  const drops: { category: string | null; payload: AssetDragPayload }[] = [];
  const proto = win.HTMLElement.prototype;
  const properties = ['clientWidth', 'clientHeight', 'getBoundingClientRect'].map(key => [key, Object.getOwnPropertyDescriptor(proto, key)] as const);
  Object.defineProperties(proto, {
    clientWidth: { configurable: true, get: () => 900 },
    clientHeight: { configurable: true, get: () => 700 },
    getBoundingClientRect: { configurable: true, value: function (this: HTMLElement) {
      return this.classList.contains('pointer-drag-ghost') ? new win.DOMRect(0, 0, 80, 40) : new win.DOMRect(0, 0, 140, 100);
    } },
  });
  t.after(() => {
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
  const page = { items: [], total: 0, offset: 0, revision, generation: 0 };
  const query = { category: ['character'], descendants: false, limit: 120 };
  const params = new URLSearchParams('category=character');
  function Harness() {
    const { drag, start, ghost } = pointerUI.usePointerDrag<DragPayload>();
    const payload = drag?.payload ?? null;
    return createElement('div', { className: 'gallery-feature' },
      createElement(pointerUI.PointerDragOverlay, { drag, ghost, className: 'gallery-feature' }),
      createElement(gallery.GalleryWall, {
        filterKey: 'folder-lift', tools: null, popovers: null, density: 'medium', arrange: 'grid',
        folders: { nodes: [architect], unsorted: 0, params, onDropAssets: async (category, moved) => { drops.push({ category, payload: moved }); } },
        query, plans: [], planLabel: 'plan', revision, readonlyReason: null, stamp: null, selected: '',
        assetUrl: path => href('assets', { quick: path }), planUrl: id => href('assets', { plan: id }), rememberOrigin: () => {},
        categories: indexCategories(tree), reviewFields: [], tagClearHref: null, medialess: null, page,
        pages: { resource: { state: 'ready', data: page }, retry() {}, error: null, cached: () => [page] },
        onOpenSet: () => {}, onManageAction: () => {}, drag: payload, clearSelectionSignal: 0, startDrag: start,
      }));
  }
  const mount = await render(createElement(Harness));
  const folder = mount.querySelector('[data-folder-id="character/architect"]')!;
  assert.ok(folder);
  await act(async () => folder.dispatchEvent(new win.PointerEvent('pointerover', { ...pointer, buttons: 0 })));
  assert.ok(previewClock);
  await act(async () => previewClock?.());
  await settle(() => mount.querySelectorAll('[data-set-hover-member]').length === members.length);
  const tiles = [...mount.querySelectorAll('[data-set-hover-member]')];
  assert.ok(tiles.every(tile => tile.hasAttribute('data-pointer-source')));
  await startDrag(tiles[1]);
  const wall = mount.querySelector('.gallery-scroller')!;
  assert.equal(wall.getAttribute('data-pointer-drop'), 'remove');
  assert.match(mount.querySelector('.gallery-member-drop')?.textContent ?? '', /角色/);
  await drop(wall);
  await settle(() => drops.length === 1);
  assert.equal(drops[0].category, 'character');
  assert.deepEqual(drops[0].payload.paths, [members[1].path]);
});
