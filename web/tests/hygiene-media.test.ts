import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { environmentManager } from '@tanstack/query-core';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import type { Hygiene, Meta, Orphan } from '../../contract/api';
import type { createRoot as createReactRoot } from 'react-dom/client';
import type { state as apiState } from '../src/api/runtime';
import type { Orphans as OrphanSection } from '../src/features/hygiene/Orphans';
import type { Duplicates as DuplicateSection } from '../src/features/hygiene/StorageSections';
import { api as transport } from '../src/api/fetch';
import { readRoute } from '../src/features/hygiene/route';

const win = new Window({ url: 'http://localhost/' });
const decoded: string[] = [];
const calls: string[] = [];
let version = 7;
let blockFolder = false;
let resumeFolder: (() => void) | undefined;
let Orphans: typeof OrphanSection;
let Duplicates: typeof DuplicateSection;
let createRoot: typeof createReactRoot;
let state: typeof apiState;

const orphan = (path: string, kind: Orphan['kind'] = 'image'): Orphan => ({ path, kind, size: 1024, zone: null, role: null, via_dir: 0, ephemeral_refs: 0, noise: false });
const empty: Hygiene = { state: 'ready', progress: { state: 'ready', done: 0, total: 0, error: null },
  hotspots: [], duplicates: [], duplicate_wasted_bytes: 0, orphans: [], broken: [], naming_enabled: false, naming: [],
  format_mismatches: [], ref_scope: { analysed: [], skipped: [] } };
const meta = () => ({ repo_root: '/radar-media', project_session: 'session', read_only: false, catalog_writable: true,
  catalog_revision: 'revision', review_fields: [], scan: { version, state: 'ready' }, watch: { state: 'active' },
  checks: { plugins: [] }, extracts: { plugins: [] }, hygiene: { state: 'ready' }, panels: [], previewers: [] }) as unknown as Meta;

before(async () => {
  environmentManager.setIsServer(() => true);
  Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement, HTMLImageElement: win.HTMLImageElement,
    Element: win.Element, Node: win.Node, NodeFilter: win.NodeFilter, MutationObserver: win.MutationObserver, ResizeObserver: win.ResizeObserver,
    HTMLDialogElement: win.HTMLDialogElement, Image: win.Image, CSS: win.CSS, localStorage: win.localStorage,
    getComputedStyle: win.getComputedStyle.bind(win), requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win), IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperties(win.HTMLElement.prototype, { getAnimations: { value: () => [] }, animate: { value: () => ({ cancel() {} }) },
    showPopover: { value: () => {} }, hidePopover: { value: () => {} } });
  Object.defineProperty(win.HTMLImageElement.prototype, 'decode', { value: function (this: HTMLImageElement) { decoded.push(this.src); return Promise.resolve(); } });
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(() => { hooks.deregister(); return win.close(); });
  transport.meta = async () => meta();
  transport.planned = async () => ({ revision: 'revision', items: [] }) as never;
  transport.refs = async path => ({ path, inbound: [] }) as never;
  transport.tree = async dir => {
    if (blockFolder && dir === 'second') {
      const pending = Promise.withResolvers<void>();
      resumeFolder = pending.resolve;
      await pending.promise;
    }
    return { children: [`${dir}/one.jpg`, `${dir}/two.jpg`].map(path => ({ type: 'file', path, kind: 'image', size: dir === 'first' ? 100 : 200, role: null, zone: null, noise: false })) } as never;
  };
  transport.asset = async path => {
    calls.push(path);
    return { path, name: path.split('/').at(-1), kind: 'image', mtime: '2026-12-12', zone: null,
      protect: [], cleanup: null, refs: [], dup_group: path.startsWith('first/') ? 'first' : 'second' } as never;
  };
  ({ state } = await import('../src/api/runtime'));
  ({ Orphans } = await import('../src/features/hygiene/Orphans'));
  ({ Duplicates } = await import('../src/features/hygiene/StorageSections'));
  ({ createRoot } = await import('react-dom/client'));
});

async function settle(condition: () => boolean) {
  for (let attempt = 0; attempt < 30 && !condition(); attempt++) await act(async () => { await setImmediate(); });
  assert.ok(condition(), win.document.body.textContent ?? '');
}

test('orphan thumbnails and zoom stay tied to the selected path, with safe loading and failure states', async t => {
  const container = win.document.createElement('div');
  win.document.body.append(container);
  const root = createRoot(container as unknown as HTMLElement);
  const release = state.scan.retain();
  t.after(async () => { await act(async () => root.unmount()); release(); container.remove(); });
  const report: Hygiene = { ...empty, orphans: [orphan('art/one.jpg'), orphan('art/two.png'), orphan('art/vector.svg'), orphan('audio/clip.wav', 'audio')] };
  const render = async (path: string) => act(async () => root.render(createElement(Orphans, {
    report, header: null, zones: new Map(), route: readRoute(new URLSearchParams({ section: 'orphans', selected: path })),
  })));
  await render('art/one.jpg');
  await settle(() => !!container.querySelector('[data-radar-preview="art/one.jpg"]'));
  const rows = [...container.querySelectorAll('[data-radar-row]')];
  const firstThumb = rows[0].querySelector('img')!;
  assert.equal(firstThumb.getAttribute('loading'), 'lazy');
  assert.match(firstThumb.getAttribute('src')!, /\/api\/thumb\?.*w=160/);
  assert.equal(rows[2].querySelector('img'), null);
  assert.ok(rows[2].querySelector('.lucide-file-image'));
  assert.ok(rows[3].querySelector('.lucide-file-audio'));
  assert.ok(rows[0].textContent?.includes('one.jpg'));
  assert.ok(rows[0].textContent?.includes('art/'));
  assert.deepEqual(calls, ['art/one.jpg']);
  const preview = container.querySelector('[data-radar-preview="art/one.jpg"]')!;
  const image = preview.querySelector('img')!;
  assert.match(image.getAttribute('src')!, /\/api\/thumb\?.*w=640/);
  assert.equal(preview.querySelector('button'), null);
  assert.equal(decoded.some(src => src.includes('/api/file?')), false);
  Object.defineProperties(image, { naturalWidth: { value: 400 }, naturalHeight: { value: 200 } });
  await act(async () => image.dispatchEvent(new win.Event('load')));
  assert.ok(image.classList.contains('still-image'));
  assert.equal(image.style.getPropertyValue('--still-ratio'), '2');
  const trigger = preview.querySelector('button')!;
  trigger.focus();
  await act(async () => trigger.click());
  assert.ok(container.querySelector('dialog[open] .image-comparison'));
  assert.ok(container.querySelector('.image-compare-zoom button'));
  assert.ok(decoded.some(src => src.includes('/api/file?') && src.includes('art%2Fone.jpg')));
  await act(async () => container.querySelector('dialog')!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  assert.equal(!!container.querySelector('dialog[open]'), false);
  assert.equal(win.document.activeElement === trigger, true);
  await act(async () => trigger.click());
  await render('art/two.png');
  assert.equal(!!container.querySelector('dialog[open]'), false);
  assert.equal(container.querySelector('[data-radar-preview]')?.getAttribute('data-radar-preview'), 'art/two.png');
  await act(async () => image.dispatchEvent(new win.Event('load')));
  assert.equal(container.querySelector('[data-radar-preview]')?.getAttribute('data-state'), 'loading');
  const next = container.querySelector('[data-radar-preview] img')!;
  await act(async () => next.dispatchEvent(new win.Event('error')));
  assert.equal(container.querySelector('[data-radar-preview]')?.getAttribute('data-state'), 'error');
  assert.equal(container.querySelector('[data-radar-preview] button'), null);
  assert.ok(container.querySelector('[data-radar-inspect]')?.textContent?.includes('art/two.png'));
  await act(async () => firstThumb.dispatchEvent(new win.Event('error')));
  assert.equal(rows[0].querySelector('img'), null);
  assert.ok(rows[0].querySelector('.lucide-file-image'));
  const previousUrl = next.getAttribute('src');
  version++;
  await act(async () => { await state.scan.filesChanged(); });
  const refreshed = container.querySelector('[data-radar-preview] img')!;
  assert.notEqual(refreshed.getAttribute('src'), previousUrl);
  assert.equal(container.querySelector('[data-radar-preview]')?.getAttribute('data-state'), 'loading');
  assert.equal(container.querySelector('[data-radar-preview] button'), null);
  await render('audio/clip.wav');
  assert.equal(container.querySelector('[data-radar-preview]'), null);
});

test('duplicate rows keep visual identity and copy evidence while fast selection changes', async t => {
  const container = win.document.createElement('div');
  win.document.body.append(container);
  const root = createRoot(container as unknown as HTMLElement);
  const release = state.scan.retain();
  t.after(async () => { resumeFolder?.(); await act(async () => root.unmount()); release(); container.remove(); });
  const report: Hygiene = { ...empty, duplicates: [
    { hash: 'first', paths: ['first/one.jpg', 'first/two.jpg'], size: 100, wasted: 100, noise: false },
    { hash: 'second', paths: ['second/one.jpg', 'second/two.jpg'], size: 200, wasted: 200, noise: false },
    { hash: 'code', paths: ['src/one.ts', 'src/two.ts'], size: 300, wasted: 300, noise: false },
  ] };
  const access = { writable: true, reviewFields: [], revision: 'revision', scanVersion: version };
  const render = async (selected: string) => act(async () => root.render(createElement(Duplicates, {
    report, header: null, zones: new Map(), duplicateAccess: access, route: readRoute(new URLSearchParams({ section: 'duplicates', selected })),
  })));
  await render('first');
  await settle(() => container.querySelectorAll('[data-radar-copies] input').length === 2);
  const rows = [...container.querySelectorAll('[data-radar-row]')];
  assert.equal(rows[0].querySelector('img')?.getAttribute('loading'), 'lazy');
  assert.equal(rows[0].querySelector('[data-measure="copies"]')?.getAttribute('aria-label'), '2 份');
  assert.equal(rows[0].querySelector('[data-measure="copies"] b')?.textContent, '2');
  assert.equal(container.querySelectorAll('.copy-stack [data-measure="copies"]').length, 1);
  assert.doesNotMatch(container.querySelector('.radar-duplicates')?.textContent ?? '', /同一份內容|個位置/);
  assert.ok(rows[2].querySelector('.lucide-file-code'));
  assert.ok(container.querySelector('[data-radar-copies] [data-radar-thumbnail="first/one.jpg"]'));
  assert.ok(container.querySelector('[data-radar-copies]')?.textContent?.includes('first/one.jpg'));
  assert.ok(container.querySelector('.radar-duplicate-actions button'));
  blockFolder = true;
  await render('second');
  assert.equal(container.querySelector('[data-radar-inspect]')?.getAttribute('data-radar-inspect'), 'second');
  assert.ok(container.querySelector('[data-radar-copies]')?.textContent?.includes('second/one.jpg'));
  assert.equal(container.querySelector('[data-radar-copies]')?.textContent?.includes('first/one.jpg'), false);
  assert.equal(container.querySelector('[data-radar-preview="first/one.jpg"]'), null);
  blockFolder = false;
  await act(async () => resumeFolder?.());
  await settle(() => container.querySelectorAll('[data-radar-copies] input').length === 2);
});
