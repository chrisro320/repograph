import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { notifyManager } from '@tanstack/query-core';
import { Window, type EventTarget, type HTMLAnchorElement } from 'happy-dom';
import { act, createElement } from 'react';
import { createApiState } from '../src/api/cache';
import { t as messages } from '../src/i18n';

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
  const summaryRead = Promise.withResolvers<typeof summary>();
  t.mock.method(api, 'gitSummary', () => summaryRead.promise);
  const unexpected = (['gitDiff', 'gitCommit', 'gitNote', 'explainCommit'] as const).map(name =>
    t.mock.method(api, name, async () => { throw new Error(name); }));
  const mount = doc.createElement('div');
  doc.body.append(mount);
  const root = createRoot(mount as unknown as HTMLElement);
  t.after(async () => { await act(async () => root.unmount()); });
  const meta = await mock.meta();
  await act(async () => { root.render(createElement(Git, { params: new URLSearchParams(), meta })); });
  assert.equal(mount.querySelector('.git-worktree-status'), null);
  await act(async () => { summaryRead.resolve(summary); });
  const status = () => mount.querySelector('.git-worktree-status')!;
  assert.equal(status().querySelector('.git-current-branch code')!.textContent, summary.branch);
  assert.equal(status().querySelector('.git-worktree-clean')!.getAttribute('aria-label'), messages.git.noUncommitted);
  assert.equal(status().querySelector('.git-worktree-count'), null);
  const rerender = () => act(async () => { root.render(createElement(Git, { params: new URLSearchParams(), meta })); });
  Object.assign(summary, { changed: 3, untracked: 2 });
  await rerender();
  assert.equal(status().querySelector('[data-kind="changed"] b')!.textContent, '3');
  assert.equal(status().querySelector('[data-kind="untracked"] b')!.textContent, '2');
  assert.equal(status().querySelector('[data-kind="changed"]')!.getAttribute('aria-label'), `${messages.git.changedFiles}: 3`);
  assert.equal(status().querySelector('[data-kind="untracked"]')!.getAttribute('aria-label'), `${messages.git.untracked}: 2`);
  Object.assign(summary, { changed: 0 });
  await rerender();
  assert.equal(status().querySelector('[data-kind="changed"] b')!.textContent, '0');
  assert.equal(status().querySelector('.git-worktree-clean'), null);
  assert.notEqual(status().querySelector('[data-kind="changed"] svg')!.outerHTML, status().querySelector('[data-kind="untracked"] svg')!.outerHTML);
  Object.assign(summary, { branch: null });
  await rerender();
  assert.equal(status().querySelector('.git-current-branch code')!.textContent, summary.head!.short);
  const head = summary.head;
  Object.assign(summary, { head: null });
  await rerender();
  assert.equal(status().querySelector('.git-current-branch code'), null);
  Object.assign(summary, { branch: 'main', head, changed: 0, untracked: 0 });
  await rerender();
  const [a, b] = mount.querySelectorAll<HTMLAnchorElement>('a[data-git="commit"]');
  assert.ok(a && b);
  Object.defineProperties(doc.documentElement, {
    clientWidth: { configurable: true, value: 1000 },
    clientHeight: { configurable: true, value: 700 },
  });
  Object.defineProperties(win, { innerWidth: { configurable: true, value: 1000 }, innerHeight: { configurable: true, value: 700 } });
  Object.defineProperties(win.HTMLElement.prototype, {
    offsetWidth: { configurable: true, get() { return this.classList.contains('git-preview') ? 260 : 0; } },
    offsetHeight: { configurable: true, get() {
      return this.classList.contains('git-preview') ? Math.min(180, Number.parseFloat(this.style.maxBlockSize) || 180) : 0;
    } },
  });
  let anchorTop = 100;
  Object.defineProperty(a, 'getBoundingClientRect', { value: () => ({
    left: 100, right: 940, top: anchorTop, bottom: anchorTop + 44, width: 840, height: 44,
  }) });
  const preview = () => mount.querySelector<HTMLElement>('[role="tooltip"][data-open]');
  const tick = (ms: number) => act(async () => { t.mock.timers.tick(ms); });
  const pointer = (target: EventTarget, type: string, relatedTarget?: EventTarget, pointerType = 'mouse', point = { x: 200, y: 200 }) => act(async () => {
    target.dispatchEvent(new win.PointerEvent(type, { pointerType, relatedTarget, clientX: point.x, clientY: point.y, buttons: 0, bubbles: true }));
  });
  const escape = () => act(async () => { win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' })); });
  await pointer(a, 'pointerover', undefined, 'mouse', { x: 100, y: 125 });
  await tick(300);
  await pointer(a, 'pointermove', undefined, 'mouse', { x: 328, y: 130 });
  await tick(300);
  assert.equal(preview(), null);
  await pointer(a, 'pointermove', undefined, 'mouse', { x: 330, y: 130 });
  await tick(149);
  assert.equal(preview(), null);
  await tick(1);
  assert.equal(preview()!.style.left, '340px');
  assert.equal(preview()!.style.top, '110px');
  await pointer(a, 'pointermove', undefined, 'mouse', { x: 420, y: 200 });
  assert.equal(preview()!.style.left, '340px');
  await pointer(a, 'pointerout');
  await tick(150);
  const reachable = preview()!;
  await pointer(reachable, 'pointerover');
  await tick(200);
  assert.equal(preview(), reachable);
  await pointer(reachable, 'pointerout');
  await tick(239);
  assert.equal(preview(), reachable);
  await tick(1);
  assert.equal(preview(), null);
  for (const { point, left, top } of [
    { point: { x: 20, y: 20 }, left: '30px', top: '12px' },
    { point: { x: 990, y: 20 }, left: '718px', top: '12px' },
    { point: { x: 20, y: 690 }, left: '30px', top: '508px' },
    { point: { x: 990, y: 690 }, left: '718px', top: '508px' },
  ]) {
    await pointer(a, 'pointerover', undefined, 'mouse', point);
    await tick(450);
    assert.equal(preview()!.style.left, left);
    assert.equal(preview()!.style.top, top);
    await escape();
  }
  Object.defineProperty(doc.documentElement, 'clientWidth', { configurable: true, value: 300 });
  await pointer(a, 'pointerover', undefined, 'mouse', { x: 150, y: 20 });
  await tick(450);
  assert.equal(preview()!.style.left, '20px');
  assert.equal(preview()!.style.top, '30px');
  await escape();
  await pointer(a, 'pointerover', undefined, 'mouse', { x: 150, y: 690 });
  await tick(450);
  assert.equal(preview()!.style.left, '20px');
  assert.equal(preview()!.style.top, '498px');
  await escape();
  anchorTop = 100;
  await pointer(a, 'pointerover', undefined, 'mouse', { x: 150, y: 142 });
  await tick(450);
  assert.equal(preview()!.style.top, '144px');
  await escape();
  anchorTop = 648;
  await pointer(a, 'pointerover', undefined, 'mouse', { x: 150, y: 650 });
  await tick(450);
  assert.equal(preview()!.style.top, '468px');
  await escape();
  anchorTop = 100;
  Object.defineProperty(doc.documentElement, 'clientWidth', { configurable: true, value: 1000 });
  await pointer(a, 'pointerover', undefined, 'mouse', { x: 330, y: 130 });
  await tick(450);
  Object.defineProperty(doc.documentElement, 'clientWidth', { configurable: true, value: 300 });
  await act(async () => { win.dispatchEvent(new win.Event('resize')); });
  assert.equal(preview()!.style.left, '18px');
  await act(async () => { win.dispatchEvent(new win.Event('scroll')); });
  assert.equal(preview(), null);
  Object.defineProperty(doc.documentElement, 'clientWidth', { configurable: true, value: 1000 });
  await pointer(a, 'pointerover');
  await tick(450);
  await pointer(a, 'pointerout', b);
  assert.equal(preview(), null);
  await tick(450);
  assert.ok(preview()!.textContent?.includes(second.subject));
  await pointer(b, 'pointerout');
  await tick(240);
  assert.equal(preview(), null);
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
  assert.equal(card.querySelector('.git-preview-note [role="img"]')!.getAttribute('aria-label'), messages.git.cachedAiSummary);
  assert.ok(card.querySelector('.git-file-total[role="img"][aria-label]'));
  assert.equal(card.querySelector('img'), null);
  assert.deepEqual([...card.querySelectorAll('li')].map(item => item.textContent), second.sample_paths);
  await pointer(b, 'pointerout', card);
  assert.equal(preview(), card);
  await pointer(card, 'pointerout');
  await tick(240);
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
  await pointer(a, 'pointerout');
  await tick(240);
  assert.ok(preview());
  await act(async () => { preview()!.focus(); });
  assert.equal(doc.activeElement, preview());
  await act(async () => { a.focus(); });
  assert.ok(preview());
  await act(async () => { preview()!.dispatchEvent(new win.Event('scroll', { bubbles: true })); });
  assert.ok(preview());
  anchorTop = 180;
  await act(async () => { win.dispatchEvent(new win.Event('scroll')); });
  assert.equal(preview()!.style.top, '182px');
  anchorTop = -100;
  await act(async () => { win.dispatchEvent(new win.Event('scroll')); });
  assert.equal(preview(), null);
  anchorTop = 100;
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
  for (const variant of ['A', 'B', 'C', 'D']) {
    doc.documentElement.dataset.signals = variant;
    for (const row of mount.querySelectorAll<HTMLElement>('.git-entry')) {
      assert.equal(row.style.getPropertyValue('--git-lane-color'), row.querySelector('[data-git-node]')!.getAttribute('stroke'));
      assert.ok(row.querySelector('.git-entry-refs'));
      assert.ok(row.querySelector('.git-entry-subject strong'));
    }
  }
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
  await act(async () => { root.render(createElement(Git, { params: new URLSearchParams(), meta: { ...meta, git_available: false } })); });
  assert.equal(mount.querySelector('.git-worktree-status'), null);
  assert.equal(mount.querySelector('.git-worktree-clean'), null);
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
