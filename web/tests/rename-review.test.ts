import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { environmentManager } from '@tanstack/query-core';
import { Window } from 'happy-dom';
import { act, createElement, useEffect, useState } from 'react';
import type { createRoot as createReactRoot, Root } from 'react-dom/client';
import type { AssetDetail } from '@contract';
import type { ReviewDrawer as DrawerComponent } from '../src/features/review/ReviewDrawer';
import type { api as Api } from '../src/api';
import type { followRenamedAsset as FollowRename } from '../src/shared/InlineName';
import type { renamedRound as RenamedRound } from '../src/features/assets/Inbox';
import type { useDrawerPresentation as DrawerPresentation } from '../src/features/assets/useDrawerPresentation';
import type { watchHistory as WatchHistory } from '../src/shared/sourceHistory';

const window = new Window({ url: 'http://127.0.0.1/#/assets?quick=art%2Fhero.wav' });
const document = window.document;
let createRoot: typeof createReactRoot;
let root: Root | undefined;
let ReviewDrawer: typeof DrawerComponent;
let api: typeof Api;
let followRenamedAsset: typeof FollowRename;
let renamedRound: typeof RenamedRound;
let useDrawerPresentation: typeof DrawerPresentation;
let watchHistory: typeof WatchHistory;

before(async () => {
  class ResizeObserver { observe() {} unobserve() {} disconnect() {} }
  environmentManager.setIsServer(() => true);
  Object.assign(globalThis, { window, document, ResizeObserver, IS_REACT_ACT_ENVIRONMENT: true,
    Element: window.Element, HTMLElement: window.HTMLElement, HTMLAnchorElement: window.HTMLAnchorElement,
    HTMLDialogElement: window.HTMLDialogElement, HTMLInputElement: window.HTMLInputElement,
    MutationObserver: window.MutationObserver, localStorage: window.localStorage, Node: window.Node, NodeFilter: window.NodeFilter,
    CSS: window.CSS, Image: window.Image, getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window), cancelAnimationFrame: window.cancelAnimationFrame.bind(window) });
  Object.defineProperties(window.HTMLElement.prototype, { getAnimations: { value: () => [] },
    showPopover: { value: () => {} }, hidePopover: { value: () => {} } });
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(() => { hooks.deregister(); return window.close(); });
  ({ createRoot } = await import('react-dom/client'));
  ({ ReviewDrawer } = await import('../src/features/review/ReviewDrawer'));
  ({ api } = await import('../src/api'));
  ({ followRenamedAsset } = await import('../src/shared/InlineName'));
  ({ renamedRound } = await import('../src/features/assets/Inbox'));
  ({ useDrawerPresentation } = await import('../src/features/assets/useDrawerPresentation'));
  ({ watchHistory } = await import('../src/shared/sourceHistory'));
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

test('renaming and undoing a workbench asset keep the same dialog and follow its route', async t => {
  const oldPath = 'art/hero.wav', newPath = 'art/knight.wav';
  const asset: AssetDetail = { path: oldPath, name: 'hero.wav', ext: 'wav', kind: 'audio', zone: null, size: 8, mtime: '', width: null, height: null,
    status: 'unreviewed', content_changed: false, category: null, tags: [], cleanup: null, inbound: 0, dup_group: null, has_provenance: false,
    protect: [], category_unknown: false, category_source: null, fields: {}, suggestion: null, unit: null, set: null,
    refs: [], duplicates: [], git_last: null, meta: null };
  const next = Promise.withResolvers<Response>();
  let closes = 0;
  const writes: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (source: string) => {
    const url = new URL(source, window.location.href);
    if (url.pathname === '/api/catalog/planned') return Response.json({ revision: 'r1', items: [] });
    if (url.pathname === '/api/asset') return url.searchParams.get('path') === newPath ? next.promise : Response.json(asset);
    if (url.pathname === '/api/taxonomy') return Response.json({ assets: [], max_leaf: null });
    if (url.pathname === '/api/meta') return Response.json({ repo_root: '/rename-review-test', catalog_revision: 'r1', catalog_writable: true,
      taxonomy_editable: true, config_creatable: false, read_only: false, set_roles: [], assistants: [],
      scan: { state: 'ready', version: 1 }, watch: { state: 'active' }, hygiene: { state: 'ready' }, checks: { plugins: [] },
      extracts: { plugins: [] }, panels: [], previewers: [] });
    return Response.json({ items: [] });
  });
  t.mock.method(api, 'renameAsset', async (input, revision) => {
    writes.push([input, revision]);
    return { revision: 'r2', item: { path: newPath, broken_refs: 0 } };
  });
  function View() {
    const [path, setPath] = useState(oldPath);
    useEffect(() => {
      const change = () => setPath(new URLSearchParams(window.location.hash.split('?')[1]).get('quick') ?? '');
      window.addEventListener('hashchange', change);
      return () => window.removeEventListener('hashchange', change);
    }, []);
    const { presented } = useDrawerPresentation({ path, setId: '', planId: '', preview: '1' }, '/rename-review-test');
    if (!presented) return null;
    return createElement(ReviewDrawer, { path: presented.path, writable: true, expanded: true, setPage: false, quickLook: true, setPanel: () => null,
      onClose: () => { closes++; }, onExpand: () => {}, onOpenSet: () => {}, onSaved: () => {}, onManageAction: () => {},
      onUndo: () => {}, undoing: false, notice: null, moveShortcutBlocked: false,
      navigation: { previous: false, next: false, neighbours: [asset], inSet: false, suggestionQueue: false,
        find: async () => null, findNextSet: async () => null, choose: () => {}, retry: () => {} } });
  }
  const mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => root?.render(createElement(View)));
  await settle(() => !!document.querySelector('.bench-file .inline-name'));
  const dialog = document.querySelector('dialog')!;
  const title = document.querySelector('.bench-file .inline-name')!;
  await act(async () => title.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true })));
  const input = title.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'knight.wav');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await settle(() => window.location.hash.includes('knight.wav'));
  assert.deepEqual(writes, [[{ path: oldPath, name: 'knight' }, 'r1']]);
  assert.equal(document.querySelector('dialog'), dialog);
  assert.equal(document.querySelector('.bench-file')?.getAttribute('data-file-path'), newPath);
  assert.match(document.querySelector('.bench-file')!.textContent!, /knight\.wav/);
  assert.equal(closes, 0);
  await act(async () => next.resolve(Response.json({ ...asset, path: newPath, name: 'knight.wav' })));
  await settle(() => document.querySelector('.bench-file')?.getAttribute('data-file-path') === newPath);
  await act(async () => followRenamedAsset(newPath, oldPath, 'r3'));
  assert.equal(window.location.hash, '#/assets?quick=art%2Fhero.wav');
  assert.equal(document.querySelector('dialog'), dialog);
  assert.equal(document.querySelector('.bench-file')?.getAttribute('data-file-path'), oldPath);
  assert.equal(closes, 0);
});

test('a renamed drawer is retargeted immediately without waiting for the new review read', async t => {
  const oldPath = 'drawer/old.wav', newPath = 'drawer/new.wav';
  window.history.replaceState(null, '', `#/assets?path=${encodeURIComponent(oldPath)}`);
  const newRead = Promise.withResolvers<Response>();
  t.mock.method(globalThis, 'fetch', async (source: string) => {
    const url = new URL(source, window.location.href);
    if (url.pathname === '/api/catalog/planned') return Response.json({ revision: 'r1', items: [] });
    if (url.pathname === '/api/asset') return url.searchParams.get('path') === newPath ? newRead.promise
      : Response.json({ path: oldPath, name: 'old.wav', kind: 'audio', mtime: '', size: 1 });
    return Response.json({});
  });
  function View() {
    const [path, setPath] = useState(oldPath);
    useEffect(() => {
      const change = () => setPath(new URLSearchParams(window.location.hash.split('?')[1]).get('path') ?? '');
      window.addEventListener('hashchange', change);
      return () => window.removeEventListener('hashchange', change);
    }, []);
    const { presented, error } = useDrawerPresentation({ path, setId: '', planId: '', preview: null }, '/rename-review-test');
    return createElement('div', { 'data-path': presented?.path ?? '', 'data-error': !!error });
  }
  const mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => root?.render(createElement(View)));
  await settle(() => mount.firstElementChild?.getAttribute('data-path') === oldPath);
  const content = mount.firstElementChild;
  await act(async () => followRenamedAsset(oldPath, newPath, 'r2'));
  assert.equal(mount.firstElementChild, content);
  assert.equal(content?.getAttribute('data-path'), newPath);
  assert.equal(content?.getAttribute('data-error'), 'false');
  await act(async () => followRenamedAsset(newPath, oldPath, 'r3'));
  assert.equal(content?.getAttribute('data-path'), oldPath);
});

test('route history publishes the renamed path without adding a history entry', () => {
  const oldPath = 'art/old.wav', newPath = 'art/new.wav';
  const hash = `#/assets?quick=${encodeURIComponent(oldPath)}&preview=${encodeURIComponent(oldPath)}&set=set-1`;
  window.history.replaceState(null, '', hash);
  const seen: string[] = [];
  const watcher = watchHistory('rename-test', entry => { seen.push(entry.hash); });
  const length = window.history.length;
  followRenamedAsset(oldPath, newPath, 'r2');
  assert.equal(window.history.length, length);
  assert.equal(new URLSearchParams(window.location.hash.split('?')[1]).get('quick'), newPath);
  assert.equal(new URLSearchParams(window.location.hash.split('?')[1]).get('preview'), newPath);
  assert.equal(seen.at(-1), window.location.hash);
  assert.equal(window.history.state.repograph.hash, window.location.hash);
  watcher.stop();
});

test('renames and undo preserve round order, set identity and completed entries', () => {
  const round = { scope: 'review|', kind: 'review' as const, entries: [
    { id: 'art/hero.wav', path: 'art/hero.wav', kind: 'review' as const },
    { id: 'set-1', path: 'art/hero.wav', kind: 'set' as const },
    { id: 'art/other.wav', path: 'art/other.wav', kind: 'review' as const },
  ], completed: new Set(['art/hero.wav']) };
  const changed = renamedRound(round, 'art/hero.wav', 'art/knight.wav')!;
  assert.deepEqual(changed.entries, [
    { id: 'art/knight.wav', path: 'art/knight.wav', kind: 'review' },
    { id: 'set-1', path: 'art/knight.wav', kind: 'set' },
    { id: 'art/other.wav', path: 'art/other.wav', kind: 'review' },
  ]);
  assert.deepEqual([...changed.completed], ['art/knight.wav']);
  assert.deepEqual(renamedRound(changed, 'art/knight.wav', 'art/hero.wav'), round);
});
