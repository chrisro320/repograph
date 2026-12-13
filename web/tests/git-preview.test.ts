import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { notifyManager } from '@tanstack/query-core';
import { Window, type EventTarget, type HTMLAnchorElement } from 'happy-dom';
import { act, createElement } from 'react';
import { createApiState } from '../src/api/cache';

test('history previews use log data after dwell or keyboard focus, never load diffs or request an explanation', async t => {
  const win = new Window({ url: 'http://127.0.0.1/#/git' });
  const doc = win.document;
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  t.after(() => { hooks.deregister(); return win.close(); });
  Object.assign(globalThis, { window: win, document: doc, location: win.location, sessionStorage: win.sessionStorage,
    localStorage: win.localStorage, HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, Event: win.Event,
    AbortController: win.AbortController, ResizeObserver: win.ResizeObserver, CSS: win.CSS, IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: win.getComputedStyle.bind(win), requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });
  const matches = win.HTMLElement.prototype.matches;
  Object.defineProperties(win.HTMLElement.prototype, {
    matches: { value(selector: string) { return selector === ':focus-visible' ? this.hasAttribute('data-keyboard') : matches.call(this, selector); } },
    showPopover: { value() { this.setAttribute('data-open', ''); } },
    hidePopover: { value() { this.removeAttribute('data-open'); } },
    animate: { value: () => ({ cancel() {} }) },
    scrollIntoView: { value() {} },
  });
  const { api: mock } = await import('../src/api/mock');
  const { api } = await import('../src/api/fetch');
  const { createRoot } = await import('react-dom/client');
  const { default: Git } = await import('../src/features/git/Git');
  notifyManager.setScheduler(queueMicrotask);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  t.mock.timers.tick(3000);
  Object.defineProperties(win, { setTimeout: { value: setTimeout }, clearTimeout: { value: clearTimeout } });
  const log = await mock.gitLog({ limit: 2 });
  const [first, second] = log.commits;
  assert.ok(first.body_preview);
  assert.ok(first.decorations.includes('HEAD'));
  assert.equal(second.sample_paths.length, 4);
  assert.equal(second.cached_summary, null);
  const scoped = await mock.gitLog({ path: first.sample_paths[0], limit: 1 });
  assert.deepEqual(scoped.commits[0].sample_paths, first.sample_paths);
  second.cached_summary = 'Saved only <img src="invalid">';
  const summary = await mock.gitSummary();
  const logs = t.mock.method(api, 'gitLog', async (query: Parameters<typeof api.gitLog>[0]) =>
    query?.scope || query?.q || query?.skip ? mock.gitLog(query) : log);
  t.mock.method(api, 'gitSummary', async () => summary);
  const unexpected = (['gitDiff', 'gitCommit', 'gitNote', 'explainCommit'] as const).map(name =>
    t.mock.method(api, name, async () => { throw new Error(name); }));
  const mount = doc.createElement('div');
  doc.body.append(mount);
  const root = createRoot(mount as unknown as HTMLElement);
  t.after(async () => { await act(async () => root.unmount()); });
  const meta = await mock.meta();
  await act(async () => { root.render(createElement(Git, { params: new URLSearchParams(), meta })); });
  const [a, b] = mount.querySelectorAll<HTMLAnchorElement>('a[data-git="commit"]');
  assert.ok(a && b);
  const preview = () => mount.querySelector('[role="tooltip"][data-open]');
  const tick = (ms: number) => act(async () => { t.mock.timers.tick(ms); });
  const pointer = (target: EventTarget, type: string, relatedTarget?: EventTarget, pointerType = 'mouse') => act(async () => {
    target.dispatchEvent(new win.PointerEvent(type, { pointerType, relatedTarget, buttons: 0, bubbles: true }));
  });
  const escape = () => act(async () => { win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' })); });
  await pointer(a, 'pointerover', undefined, 'touch');
  await tick(600);
  assert.equal(preview(), null);
  await pointer(a, 'pointerover');
  await tick(400);
  assert.equal(preview(), null);
  await pointer(a, 'pointerout', b);
  await tick(100);
  assert.equal(preview(), null);
  await tick(350);
  const card = preview()!;
  assert.equal(b.getAttribute('aria-describedby'), card.id);
  assert.ok(card.textContent?.includes(second.subject));
  assert.ok(card.textContent?.includes(second.cached_summary));
  assert.equal(card.querySelector('img'), null);
  assert.deepEqual([...card.querySelectorAll('li')].map(item => item.textContent), second.sample_paths);
  await pointer(b, 'pointerout', card);
  assert.equal(preview(), card);
  await pointer(card, 'pointerout');
  assert.equal(preview(), null);
  await pointer(a, 'pointerover');
  await escape();
  await tick(600);
  assert.equal(preview(), null);
  a.setAttribute('data-keyboard', '');
  await act(async () => { a.focus(); });
  assert.equal(a.getAttribute('aria-describedby'), preview()!.id);
  for (const text of [first.subject, first.decorations, first.body_preview, first.short, `+${first.insertions}`, `−${first.deletions}`]) {
    assert.ok(preview()!.textContent?.includes(text), text);
  }
  await escape();
  assert.equal(preview(), null);
  assert.equal(doc.activeElement, a);
  assert.equal(a.hasAttribute('aria-describedby'), false);
  await act(async () => { a.blur(); a.focus(); });
  assert.ok(preview());
  await act(async () => { a.blur(); });
  assert.equal(preview(), null);
  assert.equal(logs.mock.callCount(), 1);
  const scope = mount.querySelector('select')!;
  await act(async () => {
    scope.value = 'all';
    scope.dispatchEvent(new win.Event('change', { bubbles: true }));
  });
  assert.equal(win.location.hash, '#/git?scope=all');
  const renderRoute = async () => {
    const params = new URLSearchParams(win.location.hash.split('?')[1]);
    await act(async () => { root.render(createElement(Git, { params, meta })); });
  };
  await renderRoute();
  assert.equal(mount.querySelectorAll('a[data-git="commit"]')[0].querySelectorAll('[data-git-parent-lane]').length, 2);
  assert.equal(mount.querySelector('[data-git="older"]'), null);
  assert.equal(mount.querySelectorAll('a[data-git="commit"]').length, (await mock.gitLog({ scope: 'all' })).commits.length);
  const search = mount.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(search, 'review');
    search.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
  assert.equal(logs.mock.callCount(), 2);
  await act(async () => { mount.querySelector('form')!.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true })); });
  assert.equal(win.location.hash, '#/git?scope=all&q=review');
  await renderRoute();
  assert.equal(mount.querySelector('[data-git-lane]'), null);
  assert.match(mount.querySelector('a[data-git="commit"]')!.getAttribute('href')!, /scope=all&q=review/);
  assert.equal(mount.querySelector('.git-filtered a')!.getAttribute('href'), '#/git?scope=all');
  win.location.hash = '#/git';
  await renderRoute();
  const older = mount.querySelector('[data-git="older"]')!;
  await act(async () => { older.focus(); older.click(); });
  const appended = mount.querySelectorAll('a[data-git="commit"]');
  assert.deepEqual([...appended].map(row => row.getAttribute('data-sha')), (await mock.gitLog()).commits.map(row => row.sha));
  assert.equal(doc.activeElement, appended[2]);
  assert.equal(mount.querySelector('[data-git="older"]'), null);
  assert.deepEqual(unexpected.map(method => method.mock.callCount()), [0, 0, 0, 0]);
});

test('an explicitly saved explanation invalidates history previews and the detail note together', async () => {
  const { api } = await import('../src/api/fetch');
  const { mockLog } = await import('../src/api/mock/gitHistory');
  let saved = false;
  const state = createApiState({ ...api, gitLog: async query => {
    const log = mockLog(query);
    return { ...log, commits: log.commits.map(commit => ({ ...commit, cached_summary: saved ? 'Saved note' : null })) };
  }, gitNote: async () => null, explainCommit: async () => { saved = true; } });
  const query = { skip: 0, limit: 2 };
  await state.loadRead('gitLog', [query]);
  const [first] = (await state.loadHistory(query)).pages[0].commits;
  assert.equal(first.cached_summary, null);
  await state.loadRead('gitNote', [first.sha]);
  assert.ok(state.cachedRead('gitLog', [query]));
  assert.equal(state.cachedRead('gitNote', [first.sha]), null);
  assert.equal(saved, false);
  await state.api.explainCommit(first.sha, { plugin: 'test', revision: '1' }, () => {}, new AbortController().signal);
  assert.equal(saved, true);
  assert.equal(state.cachedRead('gitLog', [query]), undefined);
  assert.equal((await state.loadHistory(query)).pages[0].commits[0].cached_summary, 'Saved note');
  assert.equal(state.cachedRead('gitNote', [first.sha]), undefined);
});
