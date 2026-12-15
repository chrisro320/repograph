import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import '@tanstack/query-core';
import type { DocDrift, DriftFinding, DriftReport, Hygiene, Meta } from '@contract';
import { api as transport } from '../src/api/fetch';
import { readRoute } from '../src/features/hygiene/route';
import { t as labels } from '../src/i18n';

const rename: DriftFinding = { kind: 'renamed', line: 7, col: 2, raw: '../old.png', old_path: 'old.png', new_path: 'art/new.png', replacement: '../art/new.png', commit: null };
const possible: DriftFinding = { kind: 'changed_after', line: 9, target: 'index.ts', commits: 4, lines: 100, last: { sha: 'abc', short: 'abc', date: '', subject: 'Change' } };
const guide: DocDrift = { path: 'docs/guide.md', title: 'Guide', basis: 'basis', sha256: 'sha', since: null, findings: [rename, possible] };
const report: DriftReport = { state: 'ready', git: true, complete: true, dismissed: 0, docs: [guide, { ...guide, path: 'other.md', findings: [possible] }] };
const meta = {
  read_only: false, catalog_writable: true, catalog_version: 1, catalog_revision: 'r1', review_fields: [],
  scan: { version: 0, state: 'ready' }, watch: { state: 'active' }, checks: { plugins: [] }, extracts: { plugins: [] }, hygiene: { state: 'ready' }, panels: [], previewers: [],
} as unknown as Meta;

test('hygiene inspector binds writes to the displayed evidence, guards stale and read-only states, and keeps undo receipts separate', async t => {
  const win = new Window({ url: 'http://localhost/#/hygiene?section=drift' });
  Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node,
    MutationObserver: win.MutationObserver, ResizeObserver: win.ResizeObserver, HTMLDialogElement: win.HTMLDialogElement, NodeFilter: win.NodeFilter, getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win), IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperties(win.HTMLElement.prototype, { getAnimations: { value: () => [] }, animate: { value: () => ({ cancel() {} }) } });
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  const calls: unknown[] = [];
  let current = meta;
  transport.meta = async () => current;
  transport.asset = async path => ({ path, cleanup: null, protect: [] }) as never;
  transport.refs = async path => ({ path, inbound: [
    { from: 'tmp.md', line: 2, raw: path, match: 'exact', source: 'ephemeral' },
    { from: 'doc.md', line: 3, raw: 'art/', match: 'via_dir', source: 'official' },
  ] }) as never;
  transport.planned = async () => ({ revision: current.catalog_revision, items: [] }) as never;
  transport.dismissDrift = async (input, revision) => {
    calls.push(['ack', input, revision]);
    return { revision: 'r2', item: { path: input.path } };
  };
  transport.undo = async revision => {
    calls.push(['undo', revision]);
    current = { ...current, catalog_revision: 'r3' };
    return { revision: 'r3', files: false };
  };
  transport.rewriteDrift = async input => { calls.push(['rewrite', input]); return { batch_id: 'b1', files: 1, label: 'Edit' }; };
  transport.undoChange = async id => { calls.push(['undoChange', id]); return { batch_id: id }; };
  transport.discard = async input => {
    calls.push(['discard', input]);
    return { batch: { id: 'tr-test', created_at: '', reason: input.reason ?? '', bytes: 10, restored: [],
      items: input.paths.map(path => ({ path, sha256: '', size: 10, git: null, sidecars: [], acknowledged_reasons: [] })) }, skipped: [] };
  };
  const { state } = await import('../src/api/runtime');
  const { DriftSection } = await import('../src/features/hygiene/DriftSection');
  const { Orphans } = await import('../src/features/hygiene/Orphans');
  const { createRoot } = await import('react-dom/client');
  const container = win.document.createElement('div');
  win.document.body.append(container);
  const root = createRoot(container as unknown as HTMLElement);
  const release = state.scan.retain();
  t.after(async () => { await act(async () => root.unmount()); release(); hooks.deregister(); await win.close(); });
  let retries = 0;
  const render = async (overrides: Partial<Parameters<typeof DriftSection>[0]> = {}) => {
    await act(async () => root.render(createElement(DriftSection, { route: readRoute(new URLSearchParams('section=drift')), header: null,
      resource: { state: 'ready', data: report }, fetching: false, retry() { retries++; }, meta, rescanning: false, ...overrides })));
  };
  const click = async (selector: string) => {
    const control = container.querySelector<HTMLButtonElement>(selector);
    assert.ok(control, selector);
    await act(async () => control.click());
  };
  await render({ meta: { ...meta, read_only: true } });
  assert.equal(container.querySelector('.radar-drift-actions button'), null);
  assert.equal(container.querySelectorAll('[data-radar-row]').length, 2);
  assert.match(container.textContent!, /確定過期 1.*可能過期 1/);
  await render({ route: readRoute(new URLSearchParams('section=drift&drift=possible')) });
  assert.equal(container.querySelector('[data-radar-inspect]')?.getAttribute('data-radar-inspect'), 'other.md');
  assert.equal(container.querySelector('.radar-rename'), null);
  for (const override of [{ fetching: true }, { rescanning: true }]) {
    await render(override);
    assert.equal(container.querySelectorAll('.radar-drift-actions button:disabled').length, 2);
  }
  for (const doc of [{ ...guide, sha256: null }, { ...guide, findings: [rename, { ...rename, new_path: 'other.png' }] }]) {
    await render({ resource: { state: 'ready', data: { ...report, docs: [doc] } } });
    assert.equal(container.querySelector('.radar-rename'), null);
  }
  await render();
  await click('.radar-drift-actions > button');
  await click('[data-manage-undo]');
  await click('.radar-rename button');
  await click('[data-manage-undo]');
  assert.deepEqual(calls, [
    ['ack', { path: guide.path, basis: 'basis', dismissed: true }, 'r1'], ['undo', 'r2'],
    ['rewrite', { path: guide.path, sha256: 'sha', old_path: 'old.png', new_path: 'art/new.png' }], ['undoChange', 'b1'],
  ]);
  transport.rewriteDrift = async () => { throw new Error('stale document'); };
  await click('.radar-rename button');
  assert.equal(retries, 1);
  assert.ok(container.querySelector('[role=alert]'));
  assert.equal(container.querySelector('[data-manage-undo]'), null);

  const asset = { path: 'art/old.png', via_dir: 1, ephemeral_refs: 1, kind: 'image', size: 10, noise: false, zone: null, role: null };
  const orphanReport = { state: 'ready', orphans: [asset], ref_scope: { analysed: [], skipped: [] } } as Hygiene;
  const orphanRoute = readRoute(new URLSearchParams('section=orphans&orphan=indirect'));
  await act(async () => root.render(createElement(Orphans, { report: orphanReport, header: null, route: orphanRoute, zones: new Map() })));
  assert.ok(container.querySelector('[data-radar-inbound]')?.textContent?.includes(labels.shared.refSection.processRefs));
  await click('.radar-discard-action button');
  assert.deepEqual(calls.at(-1), ['discard', { paths: [asset.path], reason: 'old.png' }]);
  current = { ...meta, read_only: true };
  await act(async () => state.scan.filesChanged());
  assert.equal(container.querySelector('.radar-discard-action button'), null);
});
