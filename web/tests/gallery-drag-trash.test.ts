import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { Window, type HTMLDivElement } from 'happy-dom';
import { act, createElement, useState } from 'react';
import type { ReactElement } from 'react';
import type { createRoot as createRootFunction, Root } from 'react-dom/client';
import type { CleanupApplyResult, DiscardInput, SetDetail } from '@contract';
import type { ManageNotice } from '../src/shared/manageNotice';
import type { DragPayload } from '../src/features/assets/taxonomyManage';
import type { GalleryTrash as GalleryTrashComponent } from '../src/features/assets/GalleryTrash';
import type { GalleryWall as GalleryWallComponent } from '../src/features/assets/GalleryWall';
import type { usePointerDrag as usePointerDragHook } from '../src/shared/pointerDrag';
import type { api as Client } from '../src/api';
import type { api as HttpApi } from '../src/api/fetch';
import type { api as MockApi } from '../src/api/mock';
import { href } from '../src/routes';
import { indexCategories } from '../src/shared/taxonomy';

const win = new Window({ url: 'http://127.0.0.1/' });
const doc = win.document;
let createRoot: typeof createRootFunction;
let GalleryTrash: typeof GalleryTrashComponent;
let GalleryWall: typeof GalleryWallComponent;
let usePointerDrag: typeof usePointerDragHook;
let api: typeof Client;
let transport: typeof HttpApi;
let mock: typeof MockApi;
let root: Root | undefined;
let mount: HTMLDivElement;
let hit: Element | null = null;
let nextFrame = 0;
const frames = new Map<number, FrameRequestCallback>();
const pointer = { bubbles: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse' };

before(async () => {
  Object.assign(globalThis, {
    window: win, document: doc, sessionStorage: win.sessionStorage, localStorage: win.localStorage,
    HTMLElement: win.HTMLElement, HTMLInputElement: win.HTMLInputElement, HTMLButtonElement: win.HTMLButtonElement,
    HTMLAnchorElement: win.HTMLAnchorElement, HTMLDialogElement: win.HTMLDialogElement, Element: win.Element,
    Node: win.Node, NodeFilter: win.NodeFilter, Event: win.Event, PointerEvent: win.PointerEvent,
    ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver, CSS: win.CSS, devicePixelRatio: 1,
    AbortController: win.AbortController, AbortSignal: win.AbortSignal, getComputedStyle: win.getComputedStyle.bind(win),
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (callback: FrameRequestCallback) => { const id = ++nextFrame; frames.set(id, callback); return id; },
    cancelAnimationFrame: (id: number) => { frames.delete(id); },
  });
  Object.defineProperties(win.HTMLElement.prototype, {
    getAnimations: { value: () => [] },
    setPointerCapture: { value: () => {} },
    showPopover: { value: () => {} },
    hidePopover: { value: () => {} },
    animate: { value: () => ({ cancel() {} }) },
  });
  Object.defineProperty(doc, 'elementFromPoint', { value: () => hit });
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(() => { hooks.deregister(); return win.close(); });
  createRoot = (await import('react-dom/client')).createRoot;
  GalleryTrash = (await import('../src/features/assets/GalleryTrash')).GalleryTrash;
  GalleryWall = (await import('../src/features/assets/GalleryWall')).GalleryWall;
  usePointerDrag = (await import('../src/shared/pointerDrag')).usePointerDrag;
  api = (await import('../src/api')).api;
  transport = (await import('../src/api/fetch')).api;
  mock = (await import('../src/api/mock')).api;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  api.refreshCatalog();
  root = undefined;
  mount?.remove();
  frames.clear();
  hit = null;
});

function result(paths: string[]): CleanupApplyResult {
  return { batch: { id: 'batch', created_at: '', reason: '', restored: [], bytes: 0,
    items: paths.map(path => ({ path, size: 0, sha256: '', sidecars: [], git: null, acknowledged_reasons: [] })) }, skipped: [] };
}

async function render(element: ReactElement) {
  mount = doc.createElement('div');
  doc.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => { root!.render(element); });
}

async function startFrom(source: Element) {
  await act(async () => { source.dispatchEvent(new win.PointerEvent('pointerdown', pointer)); });
  await act(async () => { win.dispatchEvent(new win.PointerEvent('pointermove', { ...pointer, clientX: 10, clientY: 10 })); });
}

async function startDrag() {
  await startFrom(mount.querySelector('#source') as unknown as Element);
}

async function hoverZone() {
  const zone = mount.querySelector<HTMLElement>('.gallery-trash-zone');
  assert.ok(zone);
  hit = zone as unknown as Element;
  await act(async () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(callback => callback(0));
  });
  assert.ok(zone.hasAttribute('data-pointer-over'));
  return zone;
}

async function drop() {
  await act(async () => { win.dispatchEvent(new win.PointerEvent('pointerup', { ...pointer, clientX: 10, clientY: 10 })); });
}

test('gallery trash appears for card drags, discards the dragged paths once, and reports an undoable notice', async t => {
  const calls: DiscardInput[] = [];
  const notices: ManageNotice[] = [];
  const lookedUp: string[] = [];
  let cleared = 0;
  let source: DragPayload = { kind: 'assets', paths: ['art/one.psd'], sets: [], count: 1, singleLabel: 'one.psd', sourceCategories: [] };
  t.mock.method(api, 'discard', async input => { calls.push(input); return result(input.paths); });
  t.mock.method(api, 'set', async id => {
    lookedUp.push(id);
    return { id, title: 'Views', revision: 'r1', members: ['art/front.psd', 'art/back.png'] } as SetDetail;
  });
  function Harness({ writable }: { writable: boolean }) {
    const { drag, start } = usePointerDrag<DragPayload>();
    return createElement('div', { className: 'gallery-feature' },
      createElement('button', { id: 'source', onPointerDown: event => start(event, () => ({ payload: source, preview: 'Drag' })) }),
      createElement(GalleryTrash, { drag: drag?.payload ?? null, writable, revision: 'r1', onNotice: notice => notices.push(notice), onDiscarded: () => { cleared++; } }));
  }
  await render(createElement(Harness, { writable: true }));
  assert.equal(mount.querySelector('.gallery-trash-zone'), null);
  await startDrag();
  assert.equal(mount.querySelector('.gallery-trash-zone')?.textContent, '移到回收區');
  await hoverZone();
  await drop();
  assert.equal(mount.querySelector('.gallery-trash-zone'), null);
  assert.deepEqual(calls, [{ paths: ['art/one.psd'], reason: 'one.psd' }]);
  assert.equal(cleared, 1);
  assert.equal(notices[0].undoable, true);
  assert.match(notices[0].message, /回收區/);

  source = { kind: 'assets', paths: [], sets: ['set-views'], count: 1, singleLabel: 'Views', setSize: 2, sourceCategories: [] };
  await startDrag();
  await hoverZone();
  await drop();
  assert.deepEqual(lookedUp, ['set-views']);
  assert.deepEqual(calls[1], { paths: ['art/front.psd', 'art/back.png'], reason: 'Views' });
  assert.equal(cleared, 2);
  assert.equal(notices[1].undoable, true);

  source = { kind: 'assets', paths: ['art/one.psd', 'art/back.png', 'art/one.psd'], sets: [], count: 2, fromSelection: true, sourceCategories: [] };
  await startDrag();
  await hoverZone();
  await drop();
  assert.deepEqual(calls[2], { paths: ['art/one.psd', 'art/back.png'], reason: '' });
  assert.equal(cleared, 3);
  assert.equal(notices[2].undoable, true);

  source = { kind: 'category', id: 'props', label: 'Props' };
  await startDrag();
  assert.equal(mount.querySelector('.gallery-trash-zone'), null);
  await drop();
  assert.equal(calls.length, 3);
});

test('escape, pointer cancellation, and read-only mode remove or hide the trash destination', async t => {
  const calls: DiscardInput[] = [];
  const source: DragPayload = { kind: 'assets', paths: ['a.png'], sets: [], count: 1, sourceCategories: [] };
  t.mock.method(api, 'discard', async input => { calls.push(input); return result(input.paths); });
  function Harness({ writable }: { writable: boolean }) {
    const { drag, start } = usePointerDrag<DragPayload>();
    return createElement('div', null,
      createElement('button', { id: 'source', onPointerDown: event => start(event, () => ({ payload: source, preview: 'Drag' })) }),
      createElement(GalleryTrash, { drag: drag?.payload ?? null, writable, onNotice: () => {}, onDiscarded: () => {} }));
  }
  await render(createElement(Harness, { writable: true }));
  await startDrag();
  await hoverZone();
  await act(async () => { win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  assert.equal(mount.querySelector('.gallery-trash-zone'), null);
  await drop();
  await startDrag();
  await hoverZone();
  await act(async () => { win.dispatchEvent(new win.PointerEvent('pointercancel', pointer)); });
  assert.equal(mount.querySelector('.gallery-trash-zone'), null);
  await act(async () => { root!.render(createElement(Harness, { writable: false })); });
  await startDrag();
  assert.equal(mount.querySelector('.gallery-trash-zone'), null);
  hit = null;
  await drop();
  assert.deepEqual(calls, []);
});

test('a changed set reports an error without discarding or clearing the selection', async t => {
  let discards = 0;
  let cleared = 0;
  const notices: ManageNotice[] = [];
  const source: DragPayload = { kind: 'assets', paths: [], sets: ['set-views'], count: 1, singleLabel: 'Views', sourceCategories: [] };
  t.mock.method(api, 'set', async () => ({ title: 'Views', revision: 'r2', members: ['a.png'] }) as SetDetail);
  t.mock.method(api, 'discard', async input => { discards++; return result(input.paths); });
  function Harness() {
    const { drag, start } = usePointerDrag<DragPayload>();
    return createElement('div', null,
      createElement('button', { id: 'source', onPointerDown: event => start(event, () => ({ payload: source, preview: 'Drag' })) }),
      createElement(GalleryTrash, { drag: drag?.payload ?? null, writable: true, revision: 'r1', onNotice: notice => notices.push(notice), onDiscarded: () => { cleared++; } }));
  }
  await render(createElement(Harness));
  await startDrag();
  await hoverZone();
  await drop();
  assert.equal(discards, 0);
  assert.equal(cleared, 0);
  assert.equal(notices[0]?.tone, 'error');
  assert.equal(notices[0]?.undoable, false);
});

test('dragging a selected set with other selected cards moves the whole selection to trash', async t => {
  const sample = await mock.assets({ limit: 3 });
  const revision = (await mock.planned()).revision;
  const members = sample.items.slice(0, 2);
  const memberPaths = members.map(item => item.path);
  const set = { id: 'set-drag-selection', title: 'Views', size: members.length, state: 'confirmed' as const,
    role: 'image', previews: [memberPaths[1]], kinds: ['image' as const], matching_members: memberPaths };
  const detail: SetDetail = { id: set.id, title: set.title, state: set.state, category: null, members: memberPaths,
    cover: memberPaths[0], roles: {}, note: '', reason: '', confidence: null, by: '', created_at: '', updated_at: '', revision,
    cover_path: memberPaths[0], missing: [], items: members.map(item => ({ ...item, role: 'image' })) };
  const page = { ...sample, items: [{ ...members[0], set }, { ...sample.items[2], set: null }], total: 2, offset: 0, revision, generation: 0 };
  const calls: DiscardInput[] = [];
  const notices: ManageNotice[] = [];
  t.mock.method(transport, 'set', async () => detail);
  t.mock.method(api, 'set', async () => detail);
  t.mock.method(api, 'discard', async input => { calls.push(input); return result(input.paths); });
  Object.defineProperties(win.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 900 },
    clientHeight: { configurable: true, get: () => 700 },
  });
  doc.documentElement.style.setProperty('--card-aspect', '1.65');
  doc.documentElement.dataset.motion = 'off';
  const globals = new Map(['DOMMatrixReadOnly', 'matchMedia', 'Image'].map(name => [name, Reflect.get(globalThis, name)]));
  Object.assign(globalThis, {
    DOMMatrixReadOnly: win.DOMMatrixReadOnly, matchMedia: win.matchMedia.bind(win), Image: win.Image,
    getComputedStyle: (element: Element) => {
      const style = win.getComputedStyle(element as unknown as typeof win.document.body);
      if (!element.classList.contains('gallery-scroller')) return style;
      return new Proxy(style, { get(target, key) {
        if (key === 'getPropertyValue') return (name: string) => name === '--card-aspect' ? '1.65' : target.getPropertyValue(name);
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      } });
    },
  });
  t.after(() => {
    Reflect.deleteProperty(win.HTMLElement.prototype, 'clientWidth');
    Reflect.deleteProperty(win.HTMLElement.prototype, 'clientHeight');
    doc.documentElement.style.removeProperty('--card-aspect');
    delete doc.documentElement.dataset.motion;
    Object.assign(globalThis, { getComputedStyle: win.getComputedStyle.bind(win) });
    for (const [name, value] of globals) {
      if (value === undefined) Reflect.deleteProperty(globalThis, name);
      else Reflect.set(globalThis, name, value);
    }
  });
  const query = { sets: 'collapse' as const, limit: 120 };
  const wallProps = {
    filterKey: 'sets=collapse', folders: null, tools: null, popovers: null,
    density: 'medium' as const, arrange: 'grid' as const, query, plans: [], planLabel: '需求', revision, readonlyReason: null,
    stamp: null, selected: '', assetUrl: (path: string) => href('assets', { quick: path }), planUrl: (id: string) => href('assets', { plan: id }),
    rememberOrigin: () => {}, categories: indexCategories([]), reviewFields: [], tagClearHref: null, medialess: null, page,
    pages: { resource: { state: 'ready' as const, data: page }, retry() {}, error: null, cached: () => [page] },
    onOpenSet: () => {}, onManageAction: (notice: ManageNotice) => { notices.push(notice); },
  };
  function Harness() {
    const { drag, start } = usePointerDrag<DragPayload>();
    const [clearSignal, setClearSignal] = useState(0);
    return createElement('div', { className: 'gallery-feature' },
      createElement(GalleryWall, { ...wallProps, drag: drag?.payload ?? null, clearSelectionSignal: clearSignal, startDrag: start }),
      createElement(GalleryTrash, { drag: drag?.payload ?? null, writable: true, revision,
        onNotice: notice => notices.push(notice), onDiscarded: () => setClearSignal(value => value + 1) }));
  }
  await render(createElement(Harness));
  const ticks = () => [...mount.querySelectorAll<HTMLButtonElement>('.plate-cell > .plate-select')];
  assert.equal(ticks().length, 2);
  await act(async () => { ticks()[0].click(); });
  await act(async () => { ticks()[1].click(); });
  assert.equal(ticks()[0].getAttribute('aria-checked'), 'true');
  assert.equal(ticks()[1].getAttribute('aria-checked'), 'true');
  await startFrom(mount.querySelector('.set-plate .plate-link') as unknown as Element);
  await hoverZone();
  await drop();
  assert.deepEqual(calls, [{ paths: [...memberPaths, sample.items[2].path], reason: '' }]);
  assert.equal(mount.querySelector('.gallery-selection-bar'), null);
  assert.equal(notices.at(-1)?.undoable, true);

  await act(async () => { ticks()[0].click(); });
  await startFrom(mount.querySelector('.set-plate .plate-link') as unknown as Element);
  await hoverZone();
  await drop();
  assert.deepEqual(calls[1], { paths: memberPaths, reason: 'Views' });
});
