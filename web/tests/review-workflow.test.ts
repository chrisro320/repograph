import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { environmentManager } from '@tanstack/query-core';
import { Window } from 'happy-dom';
import type { HTMLTextAreaElement } from 'happy-dom';
import { act, createElement } from 'react';
import type { createRoot as createReactRoot, Root } from 'react-dom/client';
import type { AssetDetail, Suggestion, TaxNode } from '@contract';
import type { ReviewDrawer } from '../src/features/review/ReviewDrawer';

const window = new Window({ url: 'http://127.0.0.1/' });
const document = window.document;
const mtime = '2026-12-08T00:00:00Z';
let Drawer: typeof ReviewDrawer;
let createRoot: typeof createReactRoot;
let root: Root | undefined;
let serial = 0;

before(async () => {
  class ResizeObserver { observe() {} unobserve() {} disconnect() {} }
  environmentManager.setIsServer(() => true);
  Object.assign(globalThis, {
    window, document, ResizeObserver, IS_REACT_ACT_ENVIRONMENT: true,
    Element: window.Element, HTMLElement: window.HTMLElement, HTMLDialogElement: window.HTMLDialogElement,
    MutationObserver: window.MutationObserver, localStorage: window.localStorage,
    Node: window.Node, NodeFilter: window.NodeFilter, CSS: window.CSS, Image: window.Image,
    getComputedStyle: window.getComputedStyle.bind(window), requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  });
  Object.defineProperties(window.HTMLElement.prototype, {
    getAnimations: { value: () => [] },
    showPopover: { value: () => {} },
    hidePopover: { value: () => {} },
  });
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(() => { hooks.deregister(); return window.close(); });
  ({ createRoot } = await import('react-dom/client'));
  ({ ReviewDrawer: Drawer } = await import('../src/features/review/ReviewDrawer'));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

async function settle(condition: () => boolean) {
  for (let attempt = 0; attempt < 30 && !condition(); attempt++) await act(async () => { await setImmediate(); });
  assert.ok(condition(), document.body.textContent ?? '');
}

async function open(t: test.TestContext, { expanded = false, readOnly = false, suggestion, categories = [], missingConfig = false }: {
  expanded?: boolean; readOnly?: boolean; suggestion?: Suggestion; categories?: TaxNode[]; missingConfig?: boolean;
} = {}) {
  const path = `review-test/${++serial}.wav`;
  let revision = `review-${serial}-0`;
  let configured = !missingConfig;
  let note = '';
  const events: string[] = [];
  const saves: string[] = [];
  const asset: AssetDetail = { path, name: '審閱素材', ext: 'wav', kind: 'audio', zone: null, size: 8, mtime, width: null, height: null,
    status: 'in_review', content_changed: false, category: null, tags: [], cleanup: null, inbound: 0, dup_group: null, has_provenance: false,
    protect: [], category_unknown: false, category_source: null, fields: {}, suggestion: suggestion ?? null, unit: null, set: null,
    refs: [], duplicates: [], git_last: null, meta: null };
  const pending = Promise.withResolvers<Response>();
  let defer = false;
  let createInput: unknown;
  t.mock.method(globalThis, 'fetch', async (source: string, init?: RequestInit) => {
    const url = new URL(source, window.location.href);
    if (url.pathname === '/api/catalog/asset') {
      events.push('save');
      saves.push(JSON.parse(String(init?.body)).review_note);
      if (defer) { defer = false; return pending.promise; }
      note = JSON.parse(String(init?.body)).review_note;
      revision += '-saved';
      return Response.json({ revision, item: { status: 'in_review', review_note: note } });
    }
    if (url.pathname === '/api/cleanup/discard') {
      events.push('discard');
      assert.deepEqual(JSON.parse(String(init?.body)), { paths: [path], reason: asset.name });
      return Response.json({ batch: { id: 'batch-1', created_at: mtime, reason: asset.name, bytes: 8,
        items: [{ path, size: 8, sha256: '', sidecars: [], git: null, acknowledged_reasons: [] }], restored: [] }, skipped: [] });
    }
    if (url.pathname === '/api/project/config' && init?.method === 'POST') {
      events.push('config');
      configured = true;
      return Response.json({});
    }
    if (url.pathname === '/api/taxonomy/assets' && init?.method === 'POST') {
      events.push('create');
      createInput = JSON.parse(String(init?.body));
      return Response.json({ revision: `${revision}-taxonomy`, item: { id: 'scenes/ruins' } });
    }
    if (url.pathname === '/api/catalog/planned') return Response.json({ revision, items: [] });
    if (url.pathname === '/api/asset') return Response.json(note ? { ...asset, meta: { status: 'in_review', review_note: note } } : asset);
    if (url.pathname === '/api/taxonomy') return Response.json({ assets: categories, max_leaf: null });
    if (url.pathname === '/api/meta') return Response.json({ repo_root: '/repograph-review-test', catalog_revision: revision, catalog_writable: !readOnly,
      taxonomy_editable: configured && !readOnly, config_creatable: !configured && !readOnly, read_only: readOnly, set_roles: [], assistants: [],
      scan: { state: 'ready', version: 1 }, watch: { state: 'active' }, hygiene: { state: 'ready' }, checks: { plugins: [] },
      extracts: { plugins: [] }, panels: [], previewers: [] });
    return Response.json({ items: [] });
  });
  window.location.hash = `#/assets?path=${encodeURIComponent(path)}`;
  const mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => root?.render(createElement(Drawer, {
    path, writable: !readOnly, expanded, setPage: false, setPanel: () => null,
    onClose: () => events.push('close'), onExpand: state => { if (!state) events.push('close'); }, onOpenSet: () => {}, onSaved: () => {},
    onManageAction: () => {}, onUndo: () => {}, undoing: false, notice: null, moveShortcutBlocked: false,
    navigation: { previous: false, next: true, neighbours: [asset], inSet: false, suggestionQueue: false,
      find: async () => () => { events.push('next'); }, findNextSet: async () => null, choose: () => {}, retry: () => {} },
  })));
  const panel = expanded ? document.querySelector('dialog')! : mount;
  const field = () => panel.querySelector('textarea[data-review="review_note"]')!;
  await settle(() => !!field() && !!panel.querySelector('button[data-object-action="discard"]'));
  return { path, panel, field, events, saves, pending, deferSave: () => { defer = true; }, createInput: () => createInput };
}

async function typeNote(field: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

test('next stays enabled and waits for the draft save before leaving', async t => {
  const { panel, field, events, pending, deferSave } = await open(t, { expanded: true });
  await typeNote(field(), '自動儲存');
  deferSave();
  const next = panel.querySelector('button[aria-label="下一張"]')!;
  assert.equal(next.disabled, false);
  await act(async () => next.click());
  assert.deepEqual(events, ['save']);
  await act(async () => pending.resolve(Response.json({ revision: 'review-next-saved', item: { status: 'in_review', review_note: '自動儲存' } })));
  await settle(() => events.includes('next'));
  assert.deepEqual(events, ['save', 'next']);
});

test('navigation drains edits made while an autosave is in flight', async t => {
  const { panel, field, events, saves, pending, deferSave } = await open(t, { expanded: true });
  deferSave();
  await typeNote(field(), '第一稿');
  await act(async () => field().dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })));
  assert.deepEqual(events, ['save']);
  assert.equal(field().disabled, false);
  await typeNote(field(), '後續修改');
  const next = panel.querySelector('button[aria-label="下一張"]')!;
  assert.equal(next.disabled, false);
  await act(async () => next.click());
  assert.deepEqual(events, ['save']);
  await act(async () => pending.resolve(Response.json({ revision: 'review-first-saved', item: { status: 'in_review', review_note: '第一稿' } })));
  await settle(() => events.includes('next'));
  assert.deepEqual(events, ['save', 'save', 'next']);
  assert.deepEqual(saves, ['第一稿', '後續修改']);
});

test('an idle autosave failure retains the draft and retries in place', async t => {
  const { panel, field, events, pending, deferSave } = await open(t);
  deferSave();
  await typeNote(field(), '重試草稿');
  await act(async () => field().dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })));
  await act(async () => pending.reject(new Error('連線失敗')));
  await settle(() => !!panel.querySelector('[data-review="retry"]'));
  assert.equal(field().value, '重試草稿');
  assert.deepEqual(events, ['save']);
  await act(async () => panel.querySelector<HTMLButtonElement>('[data-review="retry"]')!.click());
  await settle(() => events.length === 2);
  assert.deepEqual(events, ['save', 'save']);
  assert.equal(field().value, '重試草稿');
  assert.equal(panel.querySelector('[data-review="write-error"]'), null);
});

test('a read-only autosave failure offers an inline retry without a blocked navigation', async t => {
  const { panel, field, events, pending, deferSave } = await open(t);
  deferSave();
  await typeNote(field(), '保留唯讀草稿');
  await act(async () => field().dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })));
  await act(async () => pending.resolve(Response.json({ error: { code: 'read_only', message: '目前為唯讀' } }, { status: 403 })));
  await settle(() => !!panel.querySelector('[data-review="retry"]'));
  assert.equal(field().value, '保留唯讀草稿');
  await act(async () => panel.querySelector<HTMLButtonElement>('[data-review="retry"]')!.click());
  await settle(() => events.length === 2);
  assert.deepEqual(events, ['save', 'save']);
  assert.equal(field().value, '保留唯讀草稿');
});

for (const routeChanges of [false, true]) test(`resolved conflict ${routeChanges ? 'does not resume a stale' : 'resumes the requested'} close`, async t => {
  const { panel, field, events, pending, deferSave } = await open(t, { expanded: true });
  const timeouts = new Map<number, () => void>();
  const setTimeout = window.setTimeout.bind(window), clearTimeout = window.clearTimeout.bind(window);
  let id = 0;
  t.mock.method(window, 'setTimeout', (callback: () => void, delay?: number) => {
    if (delay !== 700) return setTimeout(callback, delay);
    timeouts.set(--id, callback);
    return id;
  });
  t.mock.method(window, 'clearTimeout', (timer?: number) => {
    if (timer !== undefined && timer < 0) timeouts.delete(timer); else clearTimeout(timer);
  });
  deferSave();
  await typeNote(field(), '衝突中的草稿');
  await act(async () => panel.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!.click());
  await act(async () => pending.resolve(Response.json({ error: { code: 'conflict', message: '目錄已更新' } }, { status: 409 })));
  await settle(() => !!panel.querySelector('[data-review="conflict-refresh"]'));
  await act(async () => panel.querySelector<HTMLButtonElement>('[data-review="conflict-refresh"]')!.click());
  await settle(() => !!panel.querySelector('[data-review="conflict-confirm"]'));
  await act(async () => panel.querySelector<HTMLButtonElement>('[data-review="conflict-confirm"]')!.click());
  if (routeChanges) await act(async () => { window.location.hash = '#/assets?path=another'; });
  assert.equal(timeouts.size, 1);
  await act(async () => { const callbacks = [...timeouts.values()]; timeouts.clear(); callbacks.forEach(callback => callback()); });
  await settle(() => events.length >= 2);
  assert.deepEqual(events, routeChanges ? ['save', 'save'] : ['save', 'save', 'close']);
  assert.equal(panel.querySelector('[data-review="save"]'), null);
});

test('discard saves drafts before moving the asset and opening the next one', async t => {
  const { panel, field, events } = await open(t);
  await typeNote(field(), '先儲存');
  await act(async () => panel.querySelector('button[data-object-action="discard"]')!.click());
  await settle(() => events.includes('next'));
  assert.deepEqual(events, ['save', 'discard', 'next']);
  assert.equal(document.querySelector('dialog'), null);
});

test('a failed autosave aborts a shared asset action until it is selected again', async t => {
  const { panel, field, events, pending, deferSave } = await open(t);
  const action = () => panel.querySelector('button[data-object-action="discard"]')!;
  await typeNote(field(), '先保留草稿');
  deferSave();
  await act(async () => action().click());
  await act(async () => pending.reject(new Error('網路連線中斷')));
  const discard = () => Array.from(panel.querySelectorAll('button')).find(button => button.textContent === '放棄修改');
  await settle(() => !!discard());
  assert.deepEqual(events, ['save']);
  assert.equal(field().value, '先保留草稿');
  await act(async () => discard()!.click());
  assert.deepEqual(events, ['save']);
  assert.equal(field().value, '');
  await act(async () => action().click());
  await settle(() => events.includes('discard'));
  assert.deepEqual(events, ['save', 'discard', 'next']);
});

for (const failure of [
  { title: 'conflict', status: 409, code: 'conflict', message: '目錄已被其他操作更新' },
  { title: 'read-only', status: 403, code: 'read_only', message: '目前為唯讀' },
  { title: 'network', status: null, code: '', message: '連線失敗' },
]) test(`${failure.title} preserves the draft until discard continues closing`, async t => {
  const { panel, field, events, pending, deferSave } = await open(t, { expanded: true, readOnly: failure.code === 'read_only' });
  await typeNote(field(), '不能遺失的草稿');
  deferSave();
  await act(async () => panel.querySelector('button[aria-label="關閉"]')!.click());
  await act(async () => {
    if (failure.status) pending.resolve(Response.json({ error: { code: failure.code, message: failure.message } }, { status: failure.status }));
    else pending.reject(new Error(failure.message));
  });
  const discard = () => Array.from(panel.querySelectorAll('button')).find(button => button.textContent === '放棄修改並繼續');
  await settle(() => !!discard());
  assert.deepEqual(events, ['save']);
  assert.equal(field().value, '不能遺失的草稿');
  assert.ok(discard()!.closest('.review-feedback')?.textContent?.includes(failure.message));
  assert.equal(discard()!.closest('[data-review="sheet"]')?.parentElement?.hasAttribute('open'), true);
  if (failure.code === 'read_only') {
    assert.ok(panel.querySelector('[data-review="read-only"].access-note'));
    assert.equal(document.querySelectorAll('[data-review="read-only"].access-note').length, 1);
  }
  await act(async () => discard()!.click());
  assert.deepEqual(events, ['save', 'close']);
});

test('missing suggestion category is offered again and created with the asset in one request', async t => {
  const { panel, events, path, createInput } = await open(t, {
    missingConfig: true, categories: [{ id: 'scenes', label: '場景', children: [] } as TaxNode],
    suggestion: { category: 'scenes/ruins', reason: '破損的石牆', model: 'test', by: 'test', confidence: 0.8, tags: [], maturity: null,
      needs_vision: false, at: mtime, sha256: null },
  });
  const rebuild = () => Array.from(panel.querySelectorAll('button')).find(button => button.textContent?.startsWith('重建「ruins」並放入'));
  await settle(() => !!rebuild());
  assert.match(panel.textContent ?? '', /原類別已移除/);
  assert.equal(rebuild()!.disabled, false);
  await act(async () => rebuild()!.click());
  await settle(() => events.includes('create'));
  assert.deepEqual(events, ['config', 'create']);
  assert.deepEqual(createInput(), { label: 'ruins', parent: 'scenes', paths: [path] });
});
