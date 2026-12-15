import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { Window, type HTMLButtonElement as HappyButton, type HTMLDivElement, type HTMLElement as HappyElement, type HTMLInputElement as HappyInput } from 'happy-dom';
import { act, createElement } from 'react';
import type { PointerEvent, ReactElement } from 'react';
import type * as ReactDOMClient from 'react-dom/client';
import type { AssetItem } from '../../contract/api';
import type { AssetDragPayload } from '../src/features/assets/taxonomyManage';
import type * as StackComponents from '../src/features/assets/StackDrag';
import type * as ObjectComponents from '../src/shared/ObjectActions';
import type * as PointerHooks from '../src/shared/pointerDrag';
import type { ManageNotice } from '../src/shared/manageNotice';
import { setSamples } from '../mock/scenarios';

const win = new Window({ url: 'http://127.0.0.1/#/assets' });
const doc = win.document;
let hit: Element | null = null;
let root: ReactDOMClient.Root;
let createRoot: typeof ReactDOMClient.createRoot;
let mount: HTMLDivElement;
let actions: typeof ObjectComponents;
let dragUI: typeof StackComponents;
let pointerUI: typeof PointerHooks;
const requests: { url: string; method: string; body: unknown; match: string | null }[] = [];
const pair = setSamples[0];
const summary = { id: pair.id, title: pair.title, size: pair.members.length, state: pair.state };
const token = 'set-test-r1';
const folderItems = ['portrait-a.png', 'portrait-b.png', 'portrait-c.png'].map(name => ({
  path: `design/portraits/${name}`, name, kind: 'audio' as const, mtime: '2026-01-01T00:00:00Z', size: 1,
}));
const folderPreview = { revision: 'folder-preview-r1', folder: 'design/portraits', suggested_title: 'portraits', subject_folder: false, items: folderItems };
const folderAsset: AssetItem = { ...folderItems[0], ext: 'png', zone: null, width: null, height: null, status: 'unreviewed', fields: {}, tags: [],
  cleanup: null, inbound: 0, dup_group: null, content_changed: false, has_provenance: false, protect: [], set: null, category: null,
  category_source: null, category_unknown: false, suggestion: null, unit: null };
let folderResponse: Promise<Response> | null = null;
let revision = token;
let writeCount = 0;
let rejectNext = false;

before(async () => {
  Object.assign(globalThis, {
    window: win, document: doc, sessionStorage: win.sessionStorage, localStorage: win.localStorage,
    HTMLElement: win.HTMLElement, HTMLInputElement: win.HTMLInputElement, HTMLDialogElement: win.HTMLDialogElement,
    Element: win.Element, Node: win.Node, NodeFilter: win.NodeFilter, Event: win.Event, PointerEvent: win.PointerEvent,
    AbortController: win.AbortController, getComputedStyle: win.getComputedStyle.bind(win), CSS: win.CSS,
    IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
  });
  Object.defineProperties(win.HTMLElement.prototype, {
    getAnimations: { value: () => [] }, setPointerCapture: { value: () => {} }, animate: { value: () => ({ cancel() {} }) },
    showPopover: { value: () => {} },
  });
  Object.defineProperty(doc, 'elementFromPoint', { value: () => hit });
  const css = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(() => { css.deregister(); return win.close(); });
  ({ createRoot } = await import('react-dom/client'));
  actions = await import('../src/shared/ObjectActions');
  dragUI = await import('../src/features/assets/StackDrag');
  pointerUI = await import('../src/shared/pointerDrag');
  globalThis.fetch = async (address, options) => {
    const url = new URL(String(address), win.location.origin);
    const method = options?.method ?? 'GET';
    if (method === 'GET') {
      if (url.pathname === '/api/catalog/planned') return Response.json({ revision, items: [] });
      if (url.pathname === '/api/sets') return Response.json({ revision, items: [summary] });
      if (url.pathname === '/api/sets/folder') return folderResponse ?? Response.json(folderPreview);
      if (url.pathname === '/api/taxonomy') return Response.json({ assets: [], max_leaf: null });
      return new Response(null, { status: 404 });
    }
    const body = JSON.parse(String(options?.body));
    requests.push({ url: `${url.pathname}${url.search}`, method, body, match: new Headers(options?.headers).get('If-Match') });
    if (rejectNext) {
      rejectNext = false;
      return Response.json({ error: { code: 'bad_request', message: '檔案已移除' } }, { status: 400 });
    }
    if (url.pathname === '/api/cleanup/discard') {
      return Response.json({ batch: { id: 'trash-set', reason: body.reason, created_at: '', bytes: 0, restored: [],
        items: body.paths.map((path: string) => ({ path, size: 0, sha256: '', sidecars: [], git: null, acknowledged_reasons: [] })) }, skipped: [] });
    }
    revision = `${token}-${++writeCount}`;
    return Response.json({ revision, item: { ...pair, title: body.title ?? pair.title, members: body.paths ?? [...pair.members, ...(body.add ?? [])] } });
  };
});

afterEach(async () => {
  await act(async () => root?.unmount());
  mount?.remove();
  hit = null;
  folderResponse = null;
  requests.length = 0;
});

async function render(node: ReactElement) {
  mount = doc.createElement('div');
  doc.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => root.render(node));
}

async function click(selector: string) {
  const button = mount.querySelector<HTMLElement>(selector)!;
  assert.ok(button, selector);
  assert.equal(button.hasAttribute('disabled'), false);
  await act(async () => button.click());
}

async function text(selector: string, value: string) {
  const input = mount.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
}

function nameError() {
  const input = mount.querySelector('dialog input[aria-invalid="true"]')!;
  assert.ok(input, mount.querySelector('dialog')?.textContent ?? 'name dialog closed');
  assert.ok(doc.activeElement === input, `focused ${doc.activeElement?.tagName}`);
  assert.equal(doc.getElementById(input.getAttribute('aria-describedby')!)?.textContent, '請輸入名稱');
}

test('the group discard action moves every member in one batch and navigates away', async () => {
  const notices: ManageNotice[] = [];
  const changes: unknown[] = [];
  const set = { ...pair, revision, cover_path: pair.cover, missing: [pair.members[2]],
    items: pair.members.slice(0, 2).map(path => ({ path, name: path.split('/').at(-1), category: null, cleanup: null, protect: [] })) };
  await render(createElement(actions.ObjectActions, { target: { kind: 'set', set }, writable: true, revision,
    beforeChange: async (kind, dissolves) => { changes.push([kind, dissolves]); return () => { changes.push('next'); }; },
    onNotice: notice => notices.push(notice) }));
  const action = mount.querySelector<HTMLButtonElement>('[data-object-action="discard"]')!;
  assert.equal(action.getAttribute('aria-keyshortcuts'), 'Delete');
  await click('[data-object-action="discard"]');
  assert.deepEqual(requests, [{ url: '/api/cleanup/discard', method: 'POST', match: null,
    body: { paths: pair.members, reason: pair.title } }]);
  assert.deepEqual(changes, [['discard', true], 'next']);
  assert.equal(notices[0].undoable, true);
  assert.match(notices[0].queueHref!, /batch=trash-set/);
});

test('discard starts before a slow navigation lookup finishes', async () => {
  const navigation = Promise.withResolvers<(() => void) | null>();
  const notices: ManageNotice[] = [];
  let navigated = false;
  const set = { ...pair, revision, cover_path: pair.cover, missing: [],
    items: pair.members.map(path => ({ path, name: path.split('/').at(-1), category: null, cleanup: null, protect: [] })) };
  await render(createElement(actions.ObjectActions, { target: { kind: 'set', set }, writable: true, revision,
    beforeChange: () => navigation.promise, onNotice: notice => notices.push(notice) }));
  await click('[data-object-action="discard"]');
  assert.equal(requests[0].url, '/api/cleanup/discard');
  assert.equal(notices[0].undoable, true);
  assert.equal(navigated, false);
  await act(async () => navigation.resolve(() => { navigated = true; }));
  assert.equal(navigated, true);
});

test('discard does not depend on a catalog revision or protection status', async () => {
  const path = 'art/protected.png';
  const notices: ManageNotice[] = [];
  const item = { path, name: 'protected.png', category: null, cleanup: null, protect: ['used', 'approved', 'protected_zone'] };
  await render(createElement(actions.ObjectActions, { target: { kind: 'asset', item }, writable: true, revision: null,
    onNotice: notice => notices.push(notice) }));
  await click('[data-object-action="discard"]');
  assert.deepEqual(requests, [{ url: '/api/cleanup/discard', method: 'POST', match: null,
    body: { paths: [path], reason: item.name } }]);
  assert.equal(notices[0].undoable, true);
});

test('single selected file can form a group or create one directly in the picker', async () => {
  const path = 'art/單件素材.png';
  await render(createElement(actions.ObjectActions, { target: { kind: 'selection', items: [{ path, category: null, cleanup: null, protect: [] }] },
    writable: true, revision, onNotice: assert.ok }));
  await click('[data-object-action="group"]');
  assert.equal(mount.querySelector('dialog input')?.value, '單件素材.png');
  await text('dialog input', '   ');
  await click('dialog button[type="submit"]');
  nameError();
  assert.equal(requests.length, 0);
  await click('dialog button[aria-label="關閉"]');

  await click('[data-object-action="join-set"]');
  const sole = mount.querySelector<HappyButton>('.set-picker-options button');
  assert.ok(sole?.textContent?.includes(pair.title));
  assert.equal(mount.querySelector('dialog .set-picker-create input')?.getAttribute('value'), '單件素材.png');
  await text('dialog input[type="search"]', '無此組');
  assert.equal(mount.querySelector('.set-picker-options button'), null);
  assert.equal(requests.length, 0);
  await text('dialog .set-picker-create input', '  ');
  await click('dialog button[type="submit"]');
  nameError();
  assert.equal(requests.length, 0);
  await text('dialog .set-picker-create input', '單件素材.png');
  await click('dialog button[type="submit"]');
  assert.deepEqual(requests, [{ url: '/api/sets', method: 'POST', match: token, body: { title: '單件素材.png', paths: [path], category: null } }]);
  assert.equal(Boolean(mount.querySelector('dialog[open]')), false);
});

test('clicking an existing destination moves assets once and offers undo', async () => {
  const path = 'art/已成組.png';
  const source = setSamples[1];
  const member = { id: source.id, title: source.title, state: source.state, role: 'image' as const, size: source.members.length, previews: [], kinds: ['image' as const] };
  const notices: ManageNotice[] = [];
  const before = revision;
  await render(createElement(actions.ObjectActions, { target: { kind: 'selection', items: [{ path, category: null, cleanup: null, protect: [], set: member }] },
    writable: true, revision: before, onNotice: notice => notices.push(notice) }));
  await click('[data-object-action="join-set"]');
  const row = mount.querySelector<HappyButton>('.set-picker-options button')!;
  assert.equal(row.type, 'button');
  assert.ok(row.textContent?.includes(pair.title));
  assert.equal(mount.querySelector('input[type="radio"]'), null);
  row.focus();
  assert.equal(doc.activeElement, row);
  await act(async () => { row.click(); row.click(); });
  assert.deepEqual(requests, [{ url: `/api/set?id=${pair.id}`, method: 'PATCH', match: before, body: { add: [path] } }]);
  assert.equal(Boolean(mount.querySelector('dialog[open]')), false);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].undoable, true);
});

test('a failed direct set choice stays open and can be retried', async () => {
  const path = 'art/重試.png';
  const notices: ManageNotice[] = [];
  await render(createElement(actions.ObjectActions, { target: { kind: 'selection', items: [{ path, category: null, cleanup: null, protect: [] }] },
    writable: true, revision, onNotice: notice => notices.push(notice) }));
  await click('[data-object-action="join-set"]');
  rejectNext = true;
  await click('.set-picker-options button');
  assert.equal(mount.querySelector('[role="alert"]')?.textContent, '檔案已移除');
  assert.ok(mount.querySelector('dialog[open]'));
  assert.equal(notices.length, 0);
  await click('.set-picker-options button');
  assert.equal(requests.length, 2);
  assert.equal(notices[0].undoable, true);
  assert.equal(Boolean(mount.querySelector('dialog[open]')), false);
});

test('folder grouping starts with all eligible files and keeps exclusions and suggested title', async () => {
  const notices: ManageNotice[] = [];
  await render(createElement(actions.ObjectActions, { target: { kind: 'asset', item: folderAsset }, writable: true, revision,
    onNotice: notice => notices.push(notice) }));
  await click('.object-more');
  await act(async () => doc.querySelector<HappyElement>('[data-context-action="folder"]')!.click());
  const boxes = [...mount.querySelectorAll<HappyInput>('.folder-set-row input[type="checkbox"]')];
  assert.equal(boxes.length, folderItems.length);
  assert.ok(boxes.every(box => box.checked));
  assert.equal(mount.querySelector<HappyInput>('.gallery-field input')?.value, folderPreview.suggested_title);
  await act(async () => boxes[1].click());
  assert.deepEqual(boxes.map(box => box.checked), [true, false, true]);
  await click('dialog button[type="submit"]');
  assert.deepEqual(requests, [{ url: '/api/sets', method: 'POST', match: folderPreview.revision,
    body: { title: folderPreview.suggested_title, category: null, paths: [folderItems[0].path, folderItems[2].path] } }]);
  assert.equal(notices[0].undoable, true);
});

test('new folder members stay selected after a cached preview refresh without undoing exclusions', async () => {
  await render(createElement(actions.ObjectActions, { target: { kind: 'asset', item: folderAsset }, writable: true, revision, onNotice: assert.ok }));
  const openFolder = async () => {
    await click('.object-more');
    await act(async () => doc.querySelector<HappyElement>('[data-context-action="folder"]')!.click());
  };
  await openFolder();
  assert.equal(mount.querySelectorAll('.folder-set-row').length, folderItems.length);
  await click('dialog button[aria-label="關閉"]');
  const { promise, resolve: release } = Promise.withResolvers<Response>();
  folderResponse = promise;
  await openFolder();
  let boxes = [...mount.querySelectorAll<HappyInput>('.folder-set-row input[type="checkbox"]')];
  assert.equal(boxes.length, folderItems.length);
  await act(async () => boxes[1].click());
  const added = { ...folderItems[0], path: 'design/portraits/portrait-d.png', name: 'portrait-d.png' };
  await act(async () => release(Response.json({ ...folderPreview, revision: 'folder-preview-r2', items: [...folderItems, added] })));
  boxes = [...mount.querySelectorAll<HappyInput>('.folder-set-row input[type="checkbox"]')];
  assert.deepEqual(boxes.map(box => box.checked), [true, false, true, true]);
  await click('dialog button[type="submit"]');
  assert.deepEqual(requests, [{ url: '/api/sets', method: 'POST', match: 'folder-preview-r2',
    body: { title: folderPreview.suggested_title, category: null, paths: [folderItems[0].path, folderItems[2].path, added.path] } }]);
});

test('set rename closes unchanged, validates blank names, and only writes after a successful guard', async () => {
  const set = { ...pair, revision, cover_path: null, missing: [], items: [] };
  let allowed = false;
  let checks = 0;
  await render(createElement(actions.ObjectActions, { target: { kind: 'set', set }, writable: true, revision,
    beforeWrite: async () => { checks++; return allowed; }, onNotice: assert.ok }));
  const openRename = async () => {
    await click('.object-more');
    await act(async () => doc.querySelector<HTMLElement>('[data-context-action="rename"]')!.click());
  };
  await openRename();
  await click('dialog button[type="submit"]');
  assert.equal(Boolean(mount.querySelector('dialog[open]')), false);
  await openRename();
  await text('dialog input', '  ');
  await click('dialog button[type="submit"]');
  nameError();
  assert.equal(requests.length, 0);
  assert.equal(checks, 0);
  await text('dialog input', '新組名');
  await click('dialog button[type="submit"]');
  assert.equal(Boolean(mount.querySelector('dialog[open]')), false);
  assert.equal(requests.length, 0);
  allowed = true;
  await openRename();
  await text('dialog input', '新組名');
  await click('dialog button[type="submit"]');
  assert.equal(checks, 2);
  assert.deepEqual(requests.map(({ method, body }) => [method, body]), [['PATCH', { title: '新組名' }]]);
});

test('multi-drag writes one batch to each target type and shows failures on the target', async () => {
  const paths = ['a.png', 'b.png'];
  const notices: ManageNotice[] = [];
  function Wall() {
    const { drag, start } = pointerUI.usePointerDrag<AssetDragPayload>();
    const memberOf = { id: pair.id, title: pair.title };
    const card = (id: string, facts: Parameters<typeof dragUI.StackPlate>[0]['card']) => createElement(dragUI.StackPlate,
      { key: id, card: facts, className: `plate ${id}`, children: id });
    return createElement(dragUI.StackGallery, { session: drag ? dragUI.stackSession(drag.payload, revision) : undefined,
      notice: notice => notices.push(notice), children: [
        createElement('button', { key: 'source', className: 'source', onPointerDown: (event: PointerEvent<HTMLElement>) => start(event,
          () => ({ payload: { kind: 'assets', count: 2, paths, sets: [], sourceCategories: [] }, preview: 'files' })) }),
        card('set', { set: pair.id, title: pair.title, size: pair.members.length }),
        card('member', { path: 'member.png', title: 'member.png', memberOf }),
        card('picked', { path: paths[0], title: paths[0], memberOf }),
        card('loose', { path: 'loose.png', title: 'loose.png', category: 'art' }),
      ],
    });
  }
  await render(createElement(Wall));
  async function drop(target: string, label: string) {
    hit = mount.querySelector(target);
    const pointer = { bubbles: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse' };
    await act(async () => mount.querySelector('.source')!.dispatchEvent(new win.PointerEvent('pointerdown', pointer)));
    await act(async () => win.dispatchEvent(new win.PointerEvent('pointermove', { ...pointer, clientX: 10, clientY: 10 })));
    assert.match(hit?.querySelector('[data-pointer-feedback]')?.textContent ?? '', new RegExp(label));
    await act(async () => win.dispatchEvent(new win.PointerEvent('pointerup', { ...pointer, clientX: 10, clientY: 10 })));
  }
  for (const target of ['.set', '.member']) await drop(target, `加入「${pair.title}」`);
  await drop('.picked', '將 2 件素材組成一組');
  await drop('.loose', '與「loose.png」組成一組');
  assert.deepEqual(requests.map(({ url, method, body }) => [url, method, body]), [
    [`/api/set?id=${pair.id}`, 'PATCH', { add: paths }], [`/api/set?id=${pair.id}`, 'PATCH', { add: paths }],
    ['/api/sets', 'POST', { title: 'a', paths }], ['/api/sets', 'POST', { title: 'loose', paths: ['loose.png', ...paths], category: 'art' }],
  ]);
  assert.deepEqual(notices.map(notice => notice.undoable), [true, true, true, true]);
  rejectNext = true;
  await drop('.member', `加入「${pair.title}」`);
  assert.equal(hit?.querySelector('[role="alert"]')?.textContent, '檔案已移除');
  assert.equal(notices.length, 4);
});
