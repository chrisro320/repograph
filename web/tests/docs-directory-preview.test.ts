import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { Window, type HTMLDivElement } from 'happy-dom';
import { Activity, act, createElement } from 'react';
import { notifyManager } from '@tanstack/query-core';
import type { createRoot as createRootFunction, Root } from 'react-dom/client';
import type { DocPage, DocPageQuery, DocSummary } from '@contract';
import type { DocDirectory as DocDirectoryComponent } from '../src/features/docs/DocDirectory';
import type { DocSection } from '../src/features/docs/groups';
import type { api as HttpApi } from '../src/api/fetch';
import { shelfKey } from '../src/features/docs/groups';
import { href } from '../src/routes';

const win = new Window({ url: 'http://127.0.0.1/' });
const document = win.document;
const counts = (settled: number) => ({ discussing: 0, settled, archived: 0, none: 0 });
const section = (id: string, count: number, children: DocSection[] = []): DocSection => ({
  id: `category:${id}`, label: id, counts: counts(count), children, scope: { scope: 'category', id },
});
const summary = (name: string): DocSummary => ({
  path: `docs/${name}.md`, title: name, excerpt: `Prose about ${name}.`, category: null, category_source: null, category_unknown: false,
  maturity: 'settled', maturity_source: null, unit: null, suggestion: null, size: 1, mtime: '2026-01-01T00:00:00Z', headings: 1, outbound: 0, broken: 0, zone: null,
});
const response = (...names: string[]): DocPage => ({ docs: names.map(summary), total: names.length, revision: 'test' });
let createRoot: typeof createRootFunction;
let DocDirectory: typeof DocDirectoryComponent;
let transport: typeof HttpApi;
let root: Root | undefined;
let mount: HTMLDivElement;
let clock = 0;
let nextTimer = 0;
const timers = new Map<number, { at: number; run: () => void }>();

before(async () => {
  Object.assign(globalThis, {
    window: win, document, sessionStorage: win.sessionStorage, localStorage: win.localStorage,
    HTMLElement: win.HTMLElement, HTMLInputElement: win.HTMLInputElement, HTMLButtonElement: win.HTMLButtonElement,
    HTMLDialogElement: win.HTMLDialogElement, Element: win.Element, Node: win.Node, NodeFilter: win.NodeFilter,
    Event: win.Event, PointerEvent: win.PointerEvent, ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver,
    AbortController: win.AbortController, getComputedStyle: win.getComputedStyle.bind(win), CSS: win.CSS,
    devicePixelRatio: 1, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  });
  Object.defineProperties(win, {
    setTimeout: { value: (run: () => void, delay = 0) => { const id = ++nextTimer; timers.set(id, { at: clock + delay, run }); return id; } },
    clearTimeout: { value: (id: number) => timers.delete(id) },
  });
  notifyManager.setScheduler(queueMicrotask);
  const matches = win.HTMLElement.prototype.matches;
  Object.defineProperties(win.HTMLElement.prototype, {
    getAnimations: { value: () => [] },
    getClientRects: { value: () => [{ left: 10, right: 210, top: 100, bottom: 130, width: 200, height: 30 }] },
    getBoundingClientRect: { value: () => ({ left: 10, right: 210, top: 100, bottom: 130, width: 200, height: 30 }) },
    showPopover: { value() { this.setAttribute('data-open-test', ''); } },
    hidePopover: { value() { this.removeAttribute('data-open-test'); } },
    matches: { value(selector: string) { return selector === ':popover-open' ? this.hasAttribute('data-open-test') : matches.call(this, selector); } },
    animate: { value: () => ({ cancel() {} }) },
  });
  Object.defineProperty(document.documentElement, 'clientWidth', { value: 1024 });
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(() => { hooks.deregister(); return win.close(); });
  createRoot = (await import('react-dom/client')).createRoot;
  DocDirectory = (await import('../src/features/docs/DocDirectory')).DocDirectory;
  transport = (await import('../src/api/fetch')).api;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  mount?.remove();
  timers.clear();
  clock = 0;
});

async function render(sections: DocSection[]) {
  mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => { root!.render(createElement(DocDirectory, { sections, total: 10, maturity: 'settled', shelf: '', home: false })); });
}
function row(group: DocSection) {
  return mount.querySelector(`[data-doc-directory-row="${shelfKey('', group.id)}"]`)!;
}
async function pointer(target: Element, type: 'pointerover' | 'pointerout', relatedTarget: EventTarget | null = document.body) {
  await act(async () => { target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, pointerType: 'mouse', buttons: 0, relatedTarget })); });
}
async function advance(ms: number) {
  const end = clock + ms;
  await act(async () => {
    for (;;) {
      const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      clock = next[1].at;
      next[1].run();
      await Promise.resolve();
    }
    clock = end;
  });
}
function popup() { return mount.querySelector('[data-doc-directory-preview]')!; }

test('direct documents outrank empty children, load only after dwell, and stay reachable across the gap', async t => {
  const calls: DocPageQuery[] = [];
  t.mock.method(transport, 'docPage', async query => { calls.push(query); return response('One', 'Two', 'Three', 'Four'); });
  const parent = section('atlas', 4, Array.from({ length: 5 }, (_, i) => section(`atlas/empty${i}`, 0)));
  const emptyNeighbor = section('empty-neighbor', 0);
  await render([parent, emptyNeighbor]);
  const anchor = row(parent);
  assert.equal(anchor.querySelector('[title]'), null);
  await pointer(anchor, 'pointerover');
  await advance(100);
  await pointer(anchor, 'pointerout');
  await advance(200);
  assert.equal(calls.length, 0);
  await pointer(anchor, 'pointerover');
  await advance(300);
  assert.deepEqual(calls, [{ scope: 'category', id: 'atlas', maturity: 'settled', page: 1 }]);
  assert.equal(popup().getAttribute('data-side'), 'right');
  assert.equal(popup().querySelectorAll('[data-doc-preview-category]').length, 0);
  const cards = popup().querySelectorAll('[data-doc-preview-path]');
  assert.equal(cards.length, 4);
  assert.match(cards[0].textContent!, /One.*Prose about One/);
  assert.equal(cards[0].getAttribute('title'), null);
  assert.equal(cards[0].getAttribute('href'), href('docs', { path: 'docs/One.md', shelf: shelfKey('', parent.id), maturity: 'settled' }));
  await pointer(anchor, 'pointerout', row(emptyNeighbor));
  await pointer(row(emptyNeighbor), 'pointerover', anchor);
  await advance(100);
  await pointer(row(emptyNeighbor), 'pointerout', popup());
  await pointer(popup(), 'pointerover', row(emptyNeighbor));
  await advance(250);
  assert.ok(popup().hasAttribute('data-open-test'));
  await pointer(popup(), 'pointerout');
  await advance(170);
  assert.equal(popup().hasAttribute('data-open-test'), false);
});

test('parents expose populated children and bounded direct cards; stale responses never replace a new leaf', async t => {
  const slow = Promise.withResolvers<DocPage>();
  t.mock.method(transport, 'docPage', query => query.scope === 'category' && query.id === 'slow' ? slow.promise
    : Promise.resolve(query.scope === 'category' && query.id === 'parent' ? response('Direct A', 'Direct B', 'Direct C') : response('Leaf')));
  const parent = section('parent', 5, [section('parent/first', 2), section('parent/second', 1), section('parent/empty', 0)]);
  const waiting = section('slow', 2, [section('slow/child', 1)]);
  const leaf = section('leaf', 1);
  await render([parent, waiting, leaf]);
  await pointer(row(parent), 'pointerover');
  await advance(300);
  const child = popup().querySelector('[data-doc-preview-category]')!;
  assert.equal(child.textContent?.includes('parent/first'), true);
  assert.equal(child.getAttribute('href'), href('docs', { shelf: shelfKey(shelfKey('', parent.id), parent.children[0].id), maturity: 'settled' }));
  assert.equal(popup().querySelectorAll('[data-doc-preview-category]').length, 2);
  assert.equal(popup().querySelectorAll('[data-doc-preview-category], [data-doc-preview-path]').length, 4);
  await pointer(row(parent), 'pointerout');
  await pointer(row(waiting), 'pointerover');
  await advance(300);
  assert.match(popup().textContent!, /slow\/child/);
  await pointer(row(waiting), 'pointerout');
  await pointer(row(leaf), 'pointerover');
  await advance(300);
  await act(async () => { slow.resolve(response('Old response')); });
  assert.match(popup().textContent!, /Leaf/);
  assert.doesNotMatch(popup().textContent!, /Direct A|parent\/first|Old response/);
  await act(async () => { window.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  assert.equal(popup().hasAttribute('data-open-test'), false);
});

test('child-only parents need no page read, fit at the edge, and retain maturity when followed', async t => {
  const calls: DocPageQuery[] = [];
  t.mock.method(transport, 'docPage', async query => { calls.push(query); return response(); });
  const field = section('field', 3, [section('field/notes', 2), section('field/maps', 1), section('field/empty', 0)]);
  await render([field]);
  const anchor = row(field);
  const disclosure = anchor.querySelector('button')!;
  await act(async () => { disclosure.click(); });
  assert.equal(disclosure.getAttribute('aria-expanded'), 'true');
  assert.ok(mount.querySelector(`[data-doc-directory-row="${shelfKey(shelfKey('', field.id), field.children[0].id)}"]`));
  const rect = { left: 850, right: 1010, top: 100, bottom: 130, width: 160, height: 30 };
  Object.defineProperty(anchor, 'getBoundingClientRect', { value: () => rect });
  Object.defineProperty(mount.querySelector('nav'), 'getBoundingClientRect', { value: () => rect });
  await pointer(anchor, 'pointerover');
  await advance(300);
  assert.equal(calls.length, 0);
  assert.equal(popup().getAttribute('data-side'), 'left');
  const cards = popup().querySelectorAll('[data-doc-preview-category]');
  assert.equal(cards.length, 2);
  const destination = href('docs', { shelf: shelfKey(shelfKey('', field.id), field.children[0].id), maturity: 'settled' });
  await act(async () => { (cards[0] as unknown as HTMLAnchorElement).focus(); });
  await pointer(popup(), 'pointerout');
  await advance(200);
  assert.ok(popup().hasAttribute('data-open-test'));
  await act(async () => { (cards[0] as unknown as HTMLAnchorElement).click(); });
  assert.equal(win.location.hash, destination);
  assert.equal(popup().hasAttribute('data-open-test'), false);
});

test('uncategorized suggestions overlap direct documents without suppressing them', async t => {
  const calls: DocPageQuery[] = [];
  t.mock.method(transport, 'docPage', async query => { calls.push(query); return response('Unsorted A', 'Unsorted B'); });
  const suggestion: DocSection = { id: 'suggested:methods', label: 'Methods', counts: counts(2), children: [], scope: { scope: 'suggested', id: 'methods' } };
  const archived: DocSection = { id: 'suggested:archive', label: 'Archived', counts: { ...counts(0), archived: 3 }, children: [], scope: { scope: 'suggested', id: 'archive' } };
  const unsorted: DocSection = { id: 'uncategorized', label: 'Unsorted', counts: counts(2), children: [suggestion, archived], scope: { scope: 'uncategorized' } };
  await render([unsorted]);
  await pointer(row(unsorted), 'pointerover');
  await advance(300);
  assert.deepEqual(calls, [{ scope: 'uncategorized', maturity: 'settled', page: 1 }]);
  assert.equal(popup().querySelectorAll('[data-doc-preview-category]').length, 1);
  assert.equal(popup().querySelectorAll('[data-doc-preview-path]').length, 2);
  assert.equal(popup().querySelector('[data-doc-preview-category]')?.getAttribute('href'),
    href('docs', { shelf: shelfKey(shelfKey('', unsorted.id), suggestion.id), maturity: 'settled' }));
  assert.doesNotMatch(popup().textContent!, /Archived/);
});

test('changing maturity or shelf dismisses the old target without a speculative page read', async t => {
  const calls: DocPageQuery[] = [];
  t.mock.method(transport, 'docPage', async query => { calls.push(query); return response('Current'); });
  const group = section('changing', 1);
  group.counts.discussing = 1;
  const sections = [group];
  await render(sections);
  await pointer(row(group), 'pointerover');
  await advance(300);
  assert.ok(popup().hasAttribute('data-open-test'));
  await act(async () => { root!.render(createElement(DocDirectory, { sections, total: 1, maturity: 'discussing', shelf: '', home: false })); });
  assert.equal(popup().hasAttribute('data-open-test'), false);
  assert.deepEqual(calls.map(call => call.maturity), ['settled']);
  await pointer(row(group), 'pointerout');
  await pointer(row(group), 'pointerover');
  await advance(300);
  assert.deepEqual(calls.map(call => call.maturity), ['settled', 'discussing']);
  await act(async () => { root!.render(createElement(DocDirectory, { sections, total: 1, maturity: 'discussing', shelf: shelfKey('', group.id), home: false })); });
  assert.equal(popup().hasAttribute('data-open-test'), false);
  assert.equal(calls.length, 2);
});

test('a retained screen releases its top layer when navigating away', async () => {
  const group = section('parent', 1, [section('parent/child', 1)]);
  const sections = [group];
  const directory = createElement(DocDirectory, { sections, total: 1, maturity: 'settled', shelf: '', home: false });
  const show = (mode: 'visible' | 'hidden') => act(async () => {
    root!.render(createElement(Activity, { mode }, directory));
  });
  await render(sections);
  await show('visible');
  await pointer(row(group), 'pointerover');
  await advance(300);
  const layer = popup();
  assert.ok(layer.hasAttribute('data-open-test'));
  await show('hidden');
  assert.equal(layer.hasAttribute('data-open-test'), false);
  await show('visible');
  assert.equal(popup().hasAttribute('data-open-test'), false);
});

test('empty rows remain silent and do not read a page', async t => {
  const calls: DocPageQuery[] = [];
  t.mock.method(transport, 'docPage', async query => { calls.push(query); return response(); });
  const empty = section('empty', 0);
  await render([empty]);
  await pointer(row(empty), 'pointerover');
  await advance(300);
  assert.equal(calls.length, 0);
  assert.equal(popup().hasAttribute('data-open-test'), false);
});
