import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Window, type HTMLDivElement } from 'happy-dom';
import { act, createElement } from 'react';
import type { createRoot as createRootFunction, Root } from 'react-dom/client';
import type { ReactElement } from 'react';
import type { TaxNode, Taxonomy } from '@contract';
import type { GalleryCategoryRail as GalleryCategoryRailComponent } from '../src/features/assets/GalleryTaxonomy';
import type { DocDirectory as DocDirectoryComponent } from '../src/features/docs/DocDirectory';
import type { ShelfBrowse as ShelfBrowseComponent } from '../src/features/docs/ShelfBrowse';
import { shelfKey } from '../src/features/docs/groups';
import { href } from '../src/routes';
import type { RehomePopover as RehomePopoverComponent } from '../src/features/assets/RehomePopover';
import type { usePointerDrag as usePointerDragHook } from '../src/shared/pointerDrag';
import type { DragPayload } from '../src/features/assets/taxonomyManage';
import type InboxComponent from '../src/features/assets/Inbox';
import type { api as HttpApi } from '../src/api/fetch';
import type { api as MockApi } from '../src/api/mock';
import { indexCategories, UNCATEGORIZED } from '../src/shared/taxonomy';

const win = new Window({ url: 'http://127.0.0.1/' });
const doc = win.document;
let createRoot: typeof createRootFunction;
let GalleryCategoryRail: typeof GalleryCategoryRailComponent;
let DocDirectory: typeof DocDirectoryComponent;
let ShelfBrowse: typeof ShelfBrowseComponent;
let RehomePopover: typeof RehomePopoverComponent;
let usePointerDrag: typeof usePointerDragHook;
let Inbox: typeof InboxComponent;
let transport: typeof HttpApi;
let mock: typeof MockApi;
let refreshCatalog: () => void;
let root: Root | undefined;
let mount: HTMLDivElement;
let hit: Element | null = null;
let nextFrame = 0;
const frames = new Map<number, FrameRequestCallback>();

function node(id: string, label: string, count = 1, children: TaxNode[] = [], note = ''): TaxNode {
  return { id, label, note, count, suggested: 0, oversized: false, children, cover: null, previews: [] };
}

const tree = [
  node('building', '建築', 8, [node('building/tower', '塔樓', 3, [node('building/tower/door', '大門')], '既有說明'), node('building/home', '民宅', 2)]),
  node('props', '道具', 3),
];
const count = { total: 11, none: 2, human: 0, agent: 0, rule: 0, set: 0, suggested: 0, suggested_sets: 0, needs_vision: 0, unjudged: 0, disputed: 0 };
const taxonomy: Taxonomy = { assets: tree, docs: [], guide: false, max_leaf: null, tags: [], counts: { assets: count, docs: count } };
const categories = indexCategories(tree);

before(async () => {
  Object.assign(globalThis, {
    window: win, document: doc, sessionStorage: win.sessionStorage, localStorage: win.localStorage,
    HTMLElement: win.HTMLElement, HTMLInputElement: win.HTMLInputElement, HTMLButtonElement: win.HTMLButtonElement,
    HTMLAnchorElement: win.HTMLAnchorElement, devicePixelRatio: 1,
    HTMLDialogElement: win.HTMLDialogElement, Element: win.Element, Node: win.Node, NodeFilter: win.NodeFilter,
    Event: win.Event, PointerEvent: win.PointerEvent, ResizeObserver: win.ResizeObserver,
    MutationObserver: win.MutationObserver, AbortController: win.AbortController,
    getComputedStyle: win.getComputedStyle.bind(win), CSS: win.CSS, IS_REACT_ACT_ENVIRONMENT: true,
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
  GalleryCategoryRail = (await import('../src/features/assets/GalleryTaxonomy')).GalleryCategoryRail;
  DocDirectory = (await import('../src/features/docs/DocDirectory')).DocDirectory;
  ShelfBrowse = (await import('../src/features/docs/ShelfBrowse')).ShelfBrowse;
  RehomePopover = (await import('../src/features/assets/RehomePopover')).RehomePopover;
  usePointerDrag = (await import('../src/shared/pointerDrag')).usePointerDrag;
  Inbox = (await import('../src/features/assets/Inbox')).default;
  transport = (await import('../src/api/fetch')).api;
  mock = (await import('../src/api/mock')).api;
  refreshCatalog = (await import('../src/api')).api.refreshCatalog;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  refreshCatalog();
  root = undefined;
  mount?.remove();
  win.sessionStorage.clear();
  frames.clear();
  hit = null;
});

async function render(element: ReactElement) {
  mount = doc.createElement('div');
  doc.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => { root!.render(element); });
}

function flushFrames() {
  const pending = [...frames.values()];
  frames.clear();
  pending.forEach(callback => callback(0));
}

async function setInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
}

test('docs directory searches collapsed shelves and keeps the selected maturity when following a result', async () => {
  const counts = { discussing: 0, settled: 4, archived: 2, none: 0 };
  const methods = { id: 'category:methods', label: '方法', counts, children: [
    { id: 'category:methods/field', label: '田野', counts, children: [] },
  ] };
  const sections = [methods, { id: 'uncategorized', label: '未分類', counts: { ...counts, settled: 0 }, children: [] }];
  const maturity = 'settled';
  const all = href('docs', { all: 1, maturity });
  const shelf = shelfKey(shelfKey('', methods.id), methods.children[0].id);
  const result = href('docs', { maturity, shelf });
  win.location.hash = all;
  await render(createElement(DocDirectory, { sections, total: 4, maturity, shelf: '', home: false }));
  const input = mount.querySelector('input[aria-label="搜尋文件類別"]') as unknown as HTMLInputElement;
  assert.equal(input.placeholder, '搜尋類別…');
  assert.equal(mount.querySelector('a[aria-current="location"]')?.getAttribute('href'), all);
  assert.equal(mount.querySelector('.atlas-directory-row [data-zero-count]')?.textContent, '0');
  assert.equal(mount.querySelector(`a[href="${result}"]`), null);
  await setInput(input, '田野');
  const branch = mount.querySelector('.taxonomy-picker-branch')!;
  assert.match(branch.textContent!, /方法 › 田野4/);
  assert.doesNotMatch(branch.textContent!, /未分類/);
  const clear = mount.querySelector('button[aria-label="清除搜尋"]') as unknown as HTMLButtonElement;
  await act(async () => { clear.click(); });
  assert.equal(input.value, '');
  assert.equal(doc.activeElement, input);
  assert.equal(branch.textContent?.match(/未分類/g)?.length, 1);
  assert.equal(win.location.hash, all);
  await setInput(input, '田野');
  const press = (key: string, target: Element) => act(async () => {
    target.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  await press('ArrowDown', input);
  assert.match(doc.activeElement?.textContent ?? '', /田野/);
  await press('Enter', doc.activeElement!);
  assert.equal(win.location.hash, result);
});

test('category drag accepts original positions and reports descendants without sending a move', async () => {
  win.sessionStorage.setItem('repograph.gallery.expanded', JSON.stringify(['building', 'building/tower', 'root']));
  const dragTree = [...tree, node('root', '根類', 2, [node('root/item', '項目')]), node('empty', '空類別', 0)];
  const dragTaxonomy = { ...taxonomy, assets: dragTree };
  const moves: Array<[string, string, string | null]> = [];
  function Rail() {
    const { drag, start } = usePointerDrag<DragPayload>();
    return createElement(GalleryCategoryRail, {
      open: true, taxonomy: dragTaxonomy, categories: indexCategories(dragTree), params: new URLSearchParams(), value: null, editable: true, writable: true, canJudge: false,
      drag: drag?.payload ?? null, judgeJob: null, startDrag: start,
      onCreateCategory: async () => 'new', onRenameCategory: async () => {},
      onReparentCategory: async (id, label, parent) => { moves.push([id, label, parent]); },
      onDeleteCategory: async () => {}, onDropAssets: async () => {}, onOpenRehome: () => {},
    });
  }
  await render(createElement(Rail));
  assert.equal(mount.querySelector('.category-rail-guide')?.textContent, '');
  assert.equal(mount.querySelector('.category-rail-grip')?.getAttribute('title'), null);
  assert.equal(mount.querySelector('[data-category-id="empty"] [data-zero-count]')?.textContent, '0');
  async function drop(sourceId: string, targetId: string, message: string, invalid = false) {
    const source = mount.querySelector(`[data-category-id="${sourceId}"]`)!;
    const pointer = { bubbles: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse' };
    await act(async () => { source.dispatchEvent(new win.PointerEvent('pointerdown', { ...pointer, clientX: 0, clientY: 0 })); });
    await act(async () => { win.dispatchEvent(new win.PointerEvent('pointermove', { ...pointer, clientX: 10, clientY: 10 })); });
    const target = mount.querySelector(`[data-pointer-drop="${targetId}"]`)!;
    assert.ok(target, `missing drop target ${targetId}`);
    hit = target;
    await act(async () => { flushFrames(); });
    assert.equal(target.querySelector('[data-pointer-feedback]')?.textContent, message);
    assert.equal(target.hasAttribute('data-pointer-invalid'), invalid);
    assert.equal(target.hasAttribute('data-pointer-over'), true);
    await act(async () => { win.dispatchEvent(new win.PointerEvent('pointerup', { ...pointer, clientX: 10, clientY: 10 })); });
    assert.equal(mount.querySelector('[data-pointer-over]'), null);
    assert.equal(mount.querySelector('[data-dragging]'), null);
  }
  await drop('building', '', '維持原位');
  await drop('building', 'building', '維持原位');
  await drop('building/tower', 'building', '維持原位');
  await drop('root/item', 'root', '維持原位');
  await drop('building', 'building/tower/door', '不能移入自己的子類別', true);
  assert.deepEqual(moves, []);
  await drop('building/tower', 'props', '成為「道具」的子類別');
  await drop('props', 'root', '成為「根類」的子類別');
  assert.deepEqual(moves, [['building/tower', '塔樓', 'props'], ['props', '道具', 'root']]);
});

test('asset drags keep destination feedback without a general drag instruction', async () => {
  const drag: DragPayload = { kind: 'assets', paths: ['art/hero.png'], sets: [], count: 1, sourceCategories: [] };
  await render(createElement(GalleryCategoryRail, {
    open: true, taxonomy, categories, params: new URLSearchParams(), value: null, editable: true, writable: true, canJudge: false,
    drag, judgeJob: null, startDrag: () => {},
    onCreateCategory: async () => 'new', onRenameCategory: async () => {}, onReparentCategory: async () => {},
    onDeleteCategory: async () => {}, onDropAssets: async () => {}, onOpenRehome: () => {},
  }));
  assert.equal(mount.querySelector('.category-rail-guide')?.textContent, '');
  assert.equal(mount.querySelector('[data-category-id="props"] [data-pointer-feedback]')?.textContent, '移入「道具」（1 件）');
  assert.ok(mount.querySelector('[data-category-id="props"][data-pointer-drop="props"]'));
});

const folderActions = {
  query: {}, hoverEnabled: true, memberHref: (path: string) => href('assets', { quick: path }),
  rememberOrigin: () => {}, openAsset: () => {},
};

test('folder cards show up to three distinct covers, total count and a fallback without asset indices', async () => {
  const { GalleryFolders } = await import('../src/features/assets/GalleryFolders');
  const previews = ['one.jpg', 'two.png', 'three.jpg', 'four.jpg'].map(path => ({ path, mtime: 'v1' }));
  await render(createElement(GalleryFolders, { ...folderActions, nodes: [{ ...tree[0], cover: previews[0], previews }, tree[1]],
    unsorted: 0, params: new URLSearchParams(), drag: null }));
  const cards = mount.querySelectorAll('.gallery-folder');
  assert.equal(cards.length, 2);
  assert.equal(cards[0].querySelector('.gallery-folder-count')?.textContent, '8');
  assert.match(cards[0].getAttribute('aria-label')!, /共 8 件/);
  assert.deepEqual([...cards[0].querySelectorAll('img')].map(img => new URL(img.src, win.location.href).searchParams.get('path')),
    ['one.jpg', 'two.png', 'three.jpg']);
  assert.ok(cards[1].querySelector('.gallery-folder-art[data-covers="0"] svg'));
  assert.equal(mount.querySelector('[data-index], [data-plate-path], .gallery-folder-region > h2'), null);
});

test('folder cards use leaf covers and unsorted samples without repeating the same image', async () => {
  const { GalleryFolders } = await import('../src/features/assets/GalleryFolders');
  const [tower, house, scene] = ['tower.png', 'home.webp', 'scene.jpg'].map(path => ({ path, mtime: '1' }));
  const branch = node('branch', '防禦', 2, [{ ...node('tower', '塔樓'), cover: tower }, { ...node('copy', '副本'), cover: tower }]);
  const parent = { ...node('all', '建築', 3, [branch, { ...node('home', '民宅'), cover: house }]), cover: scene };
  await render(createElement(GalleryFolders, { ...folderActions, nodes: [parent], unsorted: 4, sample: [scene, scene, house, tower],
    params: new URLSearchParams(), drag: null }));
  const cards = [...mount.querySelectorAll('.gallery-folder')];
  assert.deepEqual(cards.map(card => [...card.querySelectorAll('img')].map(img => new URL(img.src, win.location.href).searchParams.get('path'))),
    [['tower.png', 'home.webp', 'scene.jpg'], ['scene.jpg', 'home.webp', 'tower.png']]);
  assert.equal(cards[1].getAttribute('href'), '#/assets?category=_none');
});

test('document subcategories preserve direct-only results and do not show mismatched latest titles under filters', async t => {
  const { directorySections } = await import('../src/features/docs/groups');
  const zero = { discussing: 0, settled: 0, archived: 0, none: 0 };
  const index = { ...await mock.docShelves(), suggestions: {}, categories: [
    { id: 'methods', label: '方法', direct: zero },
    { id: 'methods/mixed', label: '田野', direct: { ...zero, settled: 2, archived: 1 }, latest: '舊版' },
    { id: 'methods/approved', label: '訪談', direct: { ...zero, settled: 1 }, latest: '提問順序' },
    { id: 'methods/archive', label: '歷史', direct: { ...zero, archived: 1 }, latest: '原始表單' },
  ] };
  const sections = directorySections(index, []);
  const meta = { ...await mock.meta(), read_only: true };
  const shelf = shelfKey('', sections[0].id);
  t.mock.method(transport, 'docPage', async () => ({ docs: [], total: 0, revision: '1' }));
  const browse = (maturity: 'settled' | null) => createElement(ShelfBrowse, {
    index, sections, meta, location: { shelf, view: null, maturity }, params: new URLSearchParams({ shelf }),
    taxonomy: null, accessIssue: null, onNotice() {},
  });
  await render(browse(null));
  const cards = () => [...mount.querySelectorAll('.doc-subcategories a')];
  assert.equal(cards().length, 3);
  assert.match(cards()[0].textContent!, /舊版/);
  await act(async () => root!.render(browse('settled')));
  for (let i = 0; i < 40 && mount.querySelector('.doc-list-heading'); i++) await act(async () => { await delay(10); });
  assert.equal(mount.querySelector('.doc-list-heading, .doc-list-row, [role="alert"]'), null);
  assert.equal(cards().length, 2);
  assert.equal(cards()[0].querySelector('.doc-subcategory-latest'), null);
  assert.match(cards()[1].textContent!, /提問順序/);
  assert.match(cards()[0].getAttribute('href')!, /maturity=settled/);
  await act(async () => { cards()[0].focus(); cards()[0].dispatchEvent(new win.KeyboardEvent('keydown', { key: 'End', bubbles: true })); });
  assert.equal(doc.activeElement, cards()[1]);
});

test('folder navigation is separate from assets; only writable asset, set and selection drags can reclassify', async t => {
  const { hoverPreviewDelay } = await import('../src/shared/HoverPreview');
  const sample = await mock.assets({ limit: 3 });
  const requests: Parameters<typeof transport.assets>[0][] = [];
  t.mock.method(transport, 'assets', async (query: Parameters<typeof transport.assets>[0]) => {
    requests.push(query);
    return { ...sample, total: sample.items.length };
  });
  const { GalleryFolders, GalleryPath } = await import('../src/features/assets/GalleryFolders');
  const params = new URLSearchParams('sets=files&quick=hero.png');
  const moves: Array<[string | null, DragPayload]> = [];
  let source: DragPayload = { kind: 'assets', paths: ['a.png', 'b.png'], sets: [], fromSelection: true, count: 2, sourceCategories: [] };
  function Folders({ writable }: { writable: boolean }) {
    const { drag, start } = usePointerDrag<DragPayload>();
    return createElement('div', null,
      createElement(GalleryPath, { category: 'building/tower/door', categories, params }),
      createElement(GalleryFolders, {
        ...folderActions, nodes: tree, unsorted: 2, params, drag: drag?.payload ?? null, assetsLabel: 'Assets',
        onDropAssets: writable ? async (id, payload) => { moves.push([id, payload]); } : undefined,
      }),
      createElement('button', { id: 'source', onPointerDown: event => start(event, () => ({ payload: source, preview: 'Drag' })) }));
  }
  await render(createElement(Folders, { writable: true }));
  const links = [...mount.querySelectorAll('.gallery-folder')];
  assert.equal(links.length, 3);
  assert.equal(links[0].getAttribute('href'), '#/assets?sets=files&category=building&descendants=0');
  assert.equal(links[2].getAttribute('href'), '#/assets?sets=files&category=_none');
  assert.equal(mount.querySelector('.plate-cell, [data-index], [data-pointer-drop], [data-plate-path]'), null);
  assert.deepEqual([...mount.querySelectorAll('.gallery-path a')].map(a => a.getAttribute('href')),
    ['#/assets?sets=files', '#/assets?sets=files&category=building&descendants=0', '#/assets?sets=files&category=building%2Ftower&descendants=0']);
  const parent = links[0];
  const matches = parent.matches.bind(parent);
  Object.defineProperties(parent, {
    getClientRects: { value: () => [parent.getBoundingClientRect()] },
    matches: { value: (selector: string) => selector === ':focus-visible' || matches(selector) },
  });
  await act(async () => { parent.dispatchEvent(new win.PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 0 })); });
  assert.equal(requests.length, 0);
  await act(async () => { await delay(hoverPreviewDelay + 30); });
  await act(async () => { await delay(10); });
  const popup = () => mount.querySelector('.hover-preview[data-expanded]');
  assert.equal(mount.querySelector('[data-category-preview]'), null);
  assert.match(popup()!.textContent!, /塔樓/);
  assert.equal(popup()!.querySelectorAll('.set-hover-folder').length, 2);
  assert.match(popup()!.querySelector('.set-hover-members a')!.getAttribute('href')!, /category=building%2Ftower&descendants=0/);
  assert.deepEqual(requests[0].category, ['building']);
  assert.equal(requests[0].descendants, false);
  assert.equal(requests[0].sets, undefined);
  assert.equal(popup()!.querySelectorAll('[data-set-hover-member]').length, 3);
  assert.equal(popup()!.querySelector('[data-set-hover-member]')!.getAttribute('href'), folderActions.memberHref(sample.items[0].path));
  await act(async () => { win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' })); });
  assert.equal(popup(), null);
  await act(async () => { parent.focus(); });
  assert.match(popup()!.textContent!, /民宅/);
  await act(async () => { parent.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
  assert.equal(doc.activeElement, links[1]);
  async function drop(index: number, allowed: boolean) {
    const pointer = { bubbles: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse' };
    await act(async () => { mount.querySelector('#source')!.dispatchEvent(new win.PointerEvent('pointerdown', pointer)); });
    await act(async () => { win.dispatchEvent(new win.PointerEvent('pointermove', { ...pointer, clientX: 10 })); });
    hit = links[index];
    await act(async () => { flushFrames(); });
    assert.equal(hit.hasAttribute('data-pointer-over'), allowed);
    assert.equal(!!hit.querySelector('[data-pointer-feedback]'), allowed);
    await act(async () => { win.dispatchEvent(new win.PointerEvent('pointerup', pointer)); });
  }
  await drop(0, true);
  const selection = source;
  source = { kind: 'assets', paths: [], sets: ['one'], count: 1, setSize: 2, sourceCategories: [] };
  await drop(2, true);
  const set = source;
  source = { kind: 'assets', paths: ['one.png'], sets: [], count: 1, sourceCategories: [] };
  await drop(1, true);
  const asset = source;
  source = { kind: 'category', id: 'props', label: '道具' };
  await drop(0, false);
  source = asset;
  await act(async () => { root!.render(createElement(Folders, { writable: false })); });
  await drop(1, false);
  assert.deepEqual(moves, [['building', selection], [null, set], ['props', asset]]);
});

test('an expanded unclassified folder follows the current sort and loads more than one page on demand', async t => {
  const { GalleryFolders } = await import('../src/features/assets/GalleryFolders');
  const { assetPageSize } = await import('../src/api/hooks');
  const sample = await mock.assets({ limit: 1 });
  const items = Array.from({ length: assetPageSize + 2 }, (_, index) => ({
    ...sample.items[0], path: `image-${index}.png`, name: `image-${index}.png`, category: null,
  }));
  const requests: Parameters<typeof transport.assets>[0][] = [];
  t.mock.method(transport, 'assets', async (query: Parameters<typeof transport.assets>[0]) => {
    requests.push(query);
    const offset = query.offset ?? 0;
    return { ...sample, total: items.length, offset, items: items.slice(offset, offset + assetPageSize) };
  });
  await render(createElement(GalleryFolders, { ...folderActions, nodes: [], unsorted: items.length, params: new URLSearchParams(),
    query: { sort: 'path', sets: 'collapse' }, drag: null }));
  const link = mount.querySelector('.gallery-folder')!;
  const matches = link.matches.bind(link);
  Object.defineProperty(link, 'matches', { value: (selector: string) => selector === ':focus-visible' || matches(selector) });
  await act(async () => { link.focus(); });
  await act(async () => { await delay(10); });
  const members = () => [...mount.querySelectorAll('.hover-preview [data-set-hover-member]')];
  assert.equal(members().length, assetPageSize);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].category, [UNCATEGORIZED]);
  assert.equal(requests[0].sets, undefined);
  assert.equal(requests[0].sort, 'path');
  const list = mount.querySelector('[data-hover-preview-scroll]')!;
  Object.defineProperties(list, { scrollHeight: { value: 1000 }, clientHeight: { value: 200 }, scrollTop: { value: 750 } });
  await act(async () => { list.dispatchEvent(new win.Event('scroll')); });
  await act(async () => { await delay(10); });
  assert.equal(requests[1]?.offset, assetPageSize);
  assert.deepEqual(members().map(a => a.getAttribute('data-set-hover-member')), items.map(item => item.path));
});

test('category forms explain empty names, close unchanged edits, and save note changes', async () => {
  win.sessionStorage.setItem('repograph.gallery.expanded', JSON.stringify(['building']));
  const created: Array<[string | null, string, string | undefined]> = [];
  const renamed: Array<[string, string, string]> = [];
  await render(createElement(GalleryCategoryRail, {
    open: true, taxonomy, categories, params: new URLSearchParams(), value: null, editable: true, writable: true, canJudge: false,
    drag: null, judgeJob: null, startDrag: () => {},
    onCreateCategory: async (parent, label, note) => { created.push([parent, label, note]); return 'new'; },
    onRenameCategory: async (item, label, note) => { renamed.push([item.id, label, note]); },
    onReparentCategory: async () => {}, onDeleteCategory: async () => {}, onDropAssets: async () => {}, onOpenRehome: () => {},
  }));
  await act(async () => { (mount.querySelector('[data-category-add="root"]') as unknown as HTMLButtonElement).click(); });
  let form = mount.querySelector('[data-category-inline-form]')!;
  let input = form.querySelector('input[aria-label="類別名稱"]') as unknown as HTMLInputElement;
  let submit = form.querySelector('button[type="submit"]') as unknown as HTMLButtonElement;
  assert.equal(submit.disabled, false);
  await act(async () => { submit.click(); });
  const error = form.querySelector('[role="alert"]')!;
  assert.equal(error.textContent, '請輸入名稱');
  assert.equal(input.getAttribute('aria-describedby'), error.id);
  assert.equal(doc.activeElement, input);
  assert.deepEqual(created, []);
  await setInput(input, '  新類別  ');
  await act(async () => { submit.click(); });
  assert.deepEqual(created, [[null, '新類別', '']]);
  assert.equal(mount.querySelector('[data-category-inline-form]'), null);

  async function rename() {
    await act(async () => { (mount.querySelector('[data-category-more="building/tower"]') as unknown as HTMLButtonElement).click(); });
    await act(async () => { (doc.querySelector('[data-context-action="rename"]') as unknown as HTMLButtonElement).click(); });
    form = mount.querySelector('[data-category-inline-form]')!;
    input = form.querySelector('input[aria-label="類別名稱"]') as unknown as HTMLInputElement;
    submit = form.querySelector('button[type="submit"]') as unknown as HTMLButtonElement;
  }
  await rename();
  assert.equal(submit.disabled, false);
  await act(async () => { submit.click(); });
  assert.deepEqual(renamed, []);
  assert.equal(mount.querySelector('[data-category-inline-form]'), null);
  await rename();
  await setInput(input, '   ');
  await act(async () => { submit.click(); });
  assert.equal(form.querySelector('[role="alert"]')?.textContent, '請輸入名稱');
  assert.equal(doc.activeElement, input);
  await setInput(input, '塔樓');
  const note = form.querySelector('input[aria-label="類別說明"]') as unknown as HTMLInputElement;
  await setInput(note, '新的說明');
  await act(async () => { submit.click(); });
  assert.deepEqual(renamed, [['building/tower', '塔樓', '新的說明']]);
});

test('rehome preselects hinted sources and validates an empty selection beside the enabled button', async () => {
  const started: Array<[string[], string, boolean]> = [];
  await render(createElement(RehomePopover, {
    meta: await mock.meta(), target: tree[0], nodes: tree, categories, uncategorizedCount: 2, movedFrom: ['props'], busy: false, error: '',
    onClose: () => {}, onStart: async (sources, note, changed) => { started.push([sources, note, changed]); },
  }));
  const boxes = [...mount.querySelectorAll('input[type="checkbox"]')] as unknown as HTMLInputElement[];
  assert.deepEqual(boxes.map(box => box.checked), [true, false]);
  const submit = mount.querySelector('[data-rehome-start]') as unknown as HTMLButtonElement;
  assert.ok(submit.querySelector('.lucide-scale'));
  await act(async () => { boxes[0].click(); });
  assert.equal(submit.disabled, false);
  await act(async () => { submit.click(); });
  const error = mount.querySelector('.rehome-actions [role="alert"]')!;
  assert.equal(error.textContent, '至少選一個來源');
  assert.equal(submit.getAttribute('aria-describedby'), error.id);
  assert.deepEqual(started, []);
  await act(async () => { boxes[1].click(); });
  assert.equal(mount.querySelector('.rehome-actions [role="alert"]'), null);
  await act(async () => { submit.click(); });
  assert.deepEqual(started, [[[UNCATEGORIZED], '', false]]);
});

test('rehome keeps its controls and explains read-only access', async () => {
  const meta = { ...await mock.meta(), read_only: true, catalog_writable: false };
  await render(createElement(RehomePopover, {
    meta, target: tree[0], nodes: tree, categories, uncategorizedCount: 2, busy: false, error: '',
    onClose: () => {}, onStart: async () => {},
  }));
  assert.match(mount.querySelector('.access-note')?.textContent ?? '', /唯讀模式/);
  assert.equal((mount.querySelector('[data-rehome-start]') as unknown as HTMLButtonElement).disabled, false);
});

test('read-only inbox explains access while allowing a review round without writing', async t => {
  const suggestion = { category: 'spec', tags: [], maturity: null, needs_vision: false, reason: '核對', confidence: 1, by: '模型', at: '', sha256: null };
  const summary = { path: 'docs/a.md', title: '文件', excerpt: '', category: null, unit: null, suggestion };
  const docsTaxonomy = {
    ...taxonomy, docs: [node('spec', '規格', 1)],
    counts: { ...taxonomy.counts, docs: { ...count, suggested: 1 } },
  };
  t.mock.method(transport, 'taxonomy', async () => docsTaxonomy);
  t.mock.method(transport, 'docs', async () => ({ docs: [summary] }));
  t.mock.method(transport, 'doc', async () => ({ path: summary.path, markdown: '# 文件' }));
  t.mock.method(transport, 'planned', async () => ({ revision: 'rev-1', items: [] }));
  t.mock.method(transport, 'assets', async () => ({ items: [], total: 0, offset: 0, revision: 'rev-1' }));
  const meta = { ...await mock.meta(), read_only: true, catalog_writable: false, taxonomy_editable: false, config_creatable: false };
  win.location.hash = '#/inbox?queue=docs';
  await render(createElement(Inbox, { meta, params: new URLSearchParams('queue=docs'), review: () => null }));
  const startButton = () => [...mount.querySelectorAll('button')].find(button => button.textContent?.includes('開始審閱這批'));
  for (let i = 0; i < 40 && !startButton(); i++) await act(async () => { await delay(10); });
  const start = startButton() as unknown as HTMLButtonElement;
  assert.ok(start, mount.innerHTML);
  assert.equal(start.disabled, false);
  assert.equal(mount.querySelector('.page-heading .page-collection')?.textContent, '1 筆待處理');
  assert.equal(mount.querySelector('.page-heading .button.primary'), start);
  assert.equal(mount.querySelector('.inbox-toolbar .primary'), null);
  assert.match(mount.querySelector('.inbox-feedback')?.textContent ?? '', /唯讀模式/);
  const actions = [...mount.querySelectorAll('.inbox-actions button')];
  assert.equal(actions.length, 2);
  assert.ok(actions.every(button => (button as unknown as HTMLButtonElement).disabled));
  await act(async () => { start.click(); });
  for (let i = 0; i < 40 && !win.location.hash.includes('round='); i++) await act(async () => { await delay(10); });
  assert.match(win.location.hash, /round=suggestion/);
  assert.match(win.location.hash, /path=docs%2Fa\.md/);
});
