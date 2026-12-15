import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { environmentManager } from '@tanstack/query-core';
import { Window } from 'happy-dom';
import { act, createElement, useState } from 'react';
import type { Root, createRoot as CreateRoot } from 'react-dom/client';
import type { AppliedChange, BrokenRef, DriftReport, Meta } from '../../contract/api';
import type { api as Api } from '../src/api';
import type { Relink as RelinkComponent } from '../src/features/hygiene/PathRepairs';
import type { RadarRepairs as RepairsComponent } from '../src/features/hygiene/RadarRepairs';
import { api as transport } from '../src/api/fetch';
import { t } from '../src/i18n';

const win = new Window({ url: 'http://localhost/#/hygiene?section=broken' });
const link: BrokenRef = {
  from: 'docs/guide.md', line: 7, col: 12, raw: '../old.md?raw#part', kind: 'md_link',
  target: 'old.md', anchor: 'part', target_type: 'missing', broken: true, source_zone: null, source_noise: false,
};
const meta = {
  project_session: 'path-repairs', read_only: false, catalog_writable: true, catalog_version: 0, catalog_revision: 'r1',
  scan: { version: 0, state: 'ready' }, watch: { state: 'active' }, checks: { finished: 0, plugins: [] },
  extracts: { running: false, finished: 0, plugins: [] }, hygiene: { state: 'ready' }, panels: [], previewers: [],
} as unknown as Meta;
const route = { section: 'broken' as const, noise: false, orphan: 'silent' as const, drift: 'all' as const,
  dir: '', page: 1, selected: null, detailPage: 1 };
let api: typeof Api;
let Relink: typeof RelinkComponent;
let RadarRepairs: typeof RepairsComponent;
let createRoot: typeof CreateRoot;
let root: Root;
let mount: HTMLElement;

function driftWithRename(newPath: string): DriftReport {
  return { state: 'ready', git: true, complete: true, dismissed: 0, docs: [{ path: link.from, title: 'Guide', basis: 'basis', sha256: 'hash', since: null,
    findings: [{ kind: 'renamed', line: link.line, col: link.col, raw: link.raw, old_path: 'old.md', new_path: newPath, replacement: newPath, commit: null }] }] };
}

function RelinkHarness({ current }: { current: BrokenRef }) {
  const [expanded, setExpanded] = useState(false);
  return createElement('li', { className: 'radar-broken-link' }, createElement(Relink, {
    link: current, expanded, toggle: () => setExpanded(value => !value),
  }));
}

async function render(options: { session: string; drift: DriftReport | null; ready?: boolean; meta?: Partial<Meta>; link?: BrokenRef; retry?: () => void }) {
  await act(async () => root.render(createElement(RadarRepairs, {
    meta: { ...meta, ...options.meta, project_session: options.session }, route, ready: options.ready ?? true, drift: options.drift,
    retry: options.retry ?? (() => {}), children: createElement(RelinkHarness, { current: options.link ?? link }),
  })));
}

async function settle(condition: () => boolean) {
  for (let attempt = 0; attempt < 30 && !condition(); attempt++) await act(async () => { await setImmediate(); });
  assert.ok(condition(), mount.innerHTML);
}

before(async () => {
  environmentManager.setIsServer(() => true);
  Object.assign(globalThis, {
    window: win, document: win.document, HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, NodeFilter: win.NodeFilter,
    HTMLInputElement: win.HTMLInputElement, HTMLDialogElement: win.HTMLDialogElement, MutationObserver: win.MutationObserver,
    ResizeObserver: win.ResizeObserver, getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.defineProperties(win.HTMLElement.prototype, { getAnimations: { value: () => [] }, animate: { value: () => ({ cancel() {} }) } });
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(() => { hooks.deregister(); return win.close(); });
  transport.meta = async () => meta;
  ({ api } = await import('../src/api'));
  ({ Relink } = await import('../src/features/hygiene/PathRepairs'));
  ({ RadarRepairs } = await import('../src/features/hygiene/RadarRepairs'));
  ({ createRoot } = await import('react-dom/client'));
});

beforeEach(() => {
  mount = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.append(mount as never);
  root = createRoot(mount);
});

afterEach(async () => {
  await act(async () => root.unmount());
  mount.remove();
});

test('a known rename repairs the exact link in one click, prevents duplicate requests, and undoes the receipt', async () => {
  const target = `資料/${'nested/'.repeat(18)}renamed-file.md`;
  const pending = Promise.withResolvers<AppliedChange>();
  const calls: unknown[] = [];
  api.repairHygiene = input => { calls.push(['repair', input]); return pending.promise; };
  api.undoChange = async id => { calls.push(['undo', id]); return { batch_id: id }; };
  await render({ session: 'direct', drift: driftWithRename(target) });
  const direct = mount.querySelector<HTMLButtonElement>('[data-direct-relink]')!;
  assert.ok(direct);
  assert.equal(direct.disabled, false);
  assert.equal(direct.querySelector('code')?.textContent, target);
  assert.equal(direct.querySelector('code bdi')?.getAttribute('dir'), 'ltr');
  assert.equal(direct.title, `${t.hygiene.text.relinkTo} ${target}`);
  assert.equal(direct.getAttribute('aria-label'), `${t.hygiene.text.relinkTo} ${target} · ${link.raw}:${link.line}`);
  assert.equal(mount.querySelector('.radar-target-picker'), null);
  await act(async () => direct.click());
  assert.equal(direct.disabled, true);
  assert.equal(mount.querySelector<HTMLButtonElement>('.radar-relink')!.disabled, true);
  await act(async () => direct.click());
  assert.deepEqual(calls, [['repair', { kind: 'broken', path: link.from, line: link.line, col: link.col, raw: link.raw, new_path: target }]]);
  await act(async () => pending.resolve({ batch_id: 'repair-b1', label: 'Relink', files: 1 }));
  const undo = mount.querySelector<HTMLButtonElement>('[data-manage-undo]');
  assert.ok(undo);
  await act(async () => undo.click());
  assert.deepEqual(calls.at(-1), ['undo', 'repair-b1']);
  assert.match(mount.textContent!, new RegExp(t.hygiene.text.undone));
});

test('the secondary action chooses a different target and returns focus after repair', async () => {
  const target = 'docs/renamed.md';
  const alternate = 'docs/other.md';
  const calls: unknown[] = [];
  transport.search = async () => ({ match: 'literal', files: [{ path: alternate, hidden: false }], symbols: [], text: [], partial: false });
  api.repairHygiene = async input => { calls.push(input); return { batch_id: 'repair-b2', label: 'Relink', files: 1 }; };
  await render({ session: 'alternate', drift: driftWithRename(target) });
  const picker = mount.querySelector<HTMLButtonElement>('.radar-relink')!;
  assert.match(picker.textContent!, new RegExp(t.hygiene.text.chooseAnotherTarget));
  await act(async () => picker.click());
  assert.equal(mount.querySelector<HTMLInputElement>('.radar-target-search input')?.value, target);
  assert.deepEqual(calls, []);
  await settle(() => !!mount.querySelector(`[data-relink-to="${alternate}"]`));
  await act(async () => mount.querySelector<HTMLButtonElement>(`[data-relink-to="${alternate}"]`)!.click());
  assert.deepEqual(calls, [{ kind: 'broken', path: link.from, line: link.line, col: link.col, raw: link.raw, new_path: alternate }]);
  assert.equal(mount.querySelector('.radar-target-picker'), null);
  assert.equal(win.document.activeElement, picker);
  assert.ok(mount.querySelector('[data-manage-undo]'));
});

test('unknown rename paths and other causes retain the original picker flow', async () => {
  const target = 'docs/other.md';
  const calls: unknown[] = [];
  transport.search = async () => ({ match: 'literal', files: [{ path: target, hidden: false }], symbols: [], text: [], partial: false });
  api.repairHygiene = async input => { calls.push(input); return { batch_id: 'repair-b3', label: 'Relink', files: 1 }; };
  const gone = driftWithRename('');
  gone.docs[0].findings = [{ kind: 'gone', line: link.line, col: link.col, raw: link.raw, old_path: 'old.md', commit: null }];
  for (const drift of [driftWithRename(''), gone, null]) {
    await render({ session: 'unknown', drift });
    assert.equal(mount.querySelector('[data-direct-relink]'), null);
    assert.match(mount.querySelector('.radar-relink')!.textContent!, new RegExp(t.hygiene.text.relink));
  }
  await act(async () => mount.querySelector<HTMLButtonElement>('.radar-relink')!.click());
  await settle(() => !!mount.querySelector(`[data-relink-to="${target}"]`));
  await act(async () => mount.querySelector<HTMLButtonElement>(`[data-relink-to="${target}"]`)!.click());
  assert.deepEqual(calls, [{ kind: 'broken', path: link.from, line: link.line, col: link.col, raw: link.raw, new_path: target }]);
});

test('an empty rename target opens the project tree for manual relinking', async () => {
  const target = 'other.md';
  const calls: unknown[] = [];
  transport.tree = async path => ({ path, children: [{ path: target, name: target, type: 'file', size: 1, files: null,
    kind: 'doc', zone: null, role: null, noise: false, git: null, has_children: false }] });
  api.repairHygiene = async input => { calls.push(input); return { batch_id: 'repair-empty', label: 'Relink', files: 1 }; };
  await render({ session: 'empty', drift: driftWithRename('') });
  assert.equal(mount.querySelector('[data-direct-relink]'), null);
  await act(async () => mount.querySelector<HTMLButtonElement>('.radar-relink')!.click());
  assert.equal(mount.querySelector<HTMLInputElement>('.radar-target-search input')?.value, '');
  await settle(() => !!mount.querySelector(`[data-relink-to="${target}"]`));
  await act(async () => mount.querySelector<HTMLButtonElement>(`[data-relink-to="${target}"]`)!.click());
  assert.deepEqual(calls, [{ kind: 'broken', path: link.from, line: link.line, col: link.col, raw: link.raw, new_path: target }]);
});

test('direct relink still works while the alternate-target picker is open', async () => {
  const target = 'docs/new.md';
  const calls: unknown[] = [];
  transport.search = async () => ({ match: 'literal', files: [], symbols: [], text: [], partial: false });
  api.repairHygiene = async input => { calls.push(input); return { batch_id: 'repair-open', label: 'Relink', files: 1 }; };
  await render({ session: 'open', drift: driftWithRename(target) });
  await act(async () => mount.querySelector<HTMLButtonElement>('.radar-relink')!.click());
  assert.ok(mount.querySelector('.radar-target-picker'));
  await act(async () => mount.querySelector<HTMLButtonElement>('[data-direct-relink]')!.click());
  assert.deepEqual(calls, [{ kind: 'broken', path: link.from, line: link.line, col: link.col, raw: link.raw, new_path: target }]);
  assert.equal(mount.querySelector('.radar-target-picker'), null);
  assert.ok(mount.querySelector('[data-manage-undo]'));
});

test('known renames respect stale, read-only, and non-relinkable states', async () => {
  const drift = driftWithRename('docs/new.md');
  await render({ session: 'guards', drift, ready: false });
  assert.equal(mount.querySelector<HTMLButtonElement>('[data-direct-relink]')!.disabled, true);
  assert.equal(mount.querySelector<HTMLButtonElement>('.radar-relink')!.disabled, true);
  await render({ session: 'guards', drift, meta: { extracts: { ...meta.extracts, running: true } } });
  assert.equal(mount.querySelector<HTMLButtonElement>('[data-direct-relink]')!.disabled, true);
  assert.equal(mount.querySelector<HTMLButtonElement>('.radar-relink')!.disabled, true);
  await render({ session: 'guards', drift, meta: { read_only: true } });
  assert.equal(mount.querySelector('.radar-relink-actions'), null);
  await render({ session: 'guards', drift, meta: { catalog_writable: false } });
  assert.equal(mount.querySelector('.radar-relink-actions'), null);
  await render({ session: 'guards', drift, link: { ...link, source_noise: true } });
  assert.equal(mount.querySelector('.radar-relink-actions'), null);
});

test('a failed one-click repair reports the error and remains available to retry', async () => {
  let retries = 0;
  let attempts = 0;
  api.repairHygiene = async () => {
    attempts++;
    if (attempts === 1) throw new Error('stale link');
    return { batch_id: 'repair-b4', label: 'Relink', files: 1 };
  };
  await render({ session: 'failure', drift: driftWithRename('docs/new.md'), retry: () => { retries++; } });
  const direct = mount.querySelector<HTMLButtonElement>('[data-direct-relink]')!;
  await act(async () => direct.click());
  assert.equal(retries, 1);
  assert.equal(mount.querySelector('[role=alert]')!.textContent, t.errors.unknown);
  assert.equal(direct.disabled, false);
  await act(async () => direct.click());
  assert.equal(attempts, 2);
  assert.ok(mount.querySelector('[data-manage-undo]'));
});
