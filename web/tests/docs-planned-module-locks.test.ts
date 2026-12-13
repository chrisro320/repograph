import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window, type HTMLDivElement } from 'happy-dom';
import { act, createElement, type ReactNode } from 'react';
import type { createRoot as CreateRootFunction, Root } from 'react-dom/client';
import type { DocDetail, Meta, ModuleGraph, PlannedInput, PlannedItem } from '@contract';
import type * as ApiModule from '../src/api';
import type { CreatePlan as CreatePlanComponent } from '../src/features/assets/Planned';
import type { DocControls as DocControlsComponent } from '../src/features/docs/DocControls';
import type OverviewComponent from '../src/features/overview/Overview';
import type { ModuleMap as ModuleMapComponent } from '../src/features/tree/ModuleMap';

const win = new Window({ url: 'http://127.0.0.1/' });
const doc = win.document;
const planning = { enabled: true, label: '規劃項目', used_in_hint_label: '使用處', used_in_hint_placeholder: '', prompt_brief_label: '提示', prompt_brief_placeholder: '' };
const writable = { repo_root: '/work/repo', read_only: false, catalog_writable: true, taxonomy_editable: true, config_creatable: false,
  switchable: true, assistants: [], planning } as Meta;
let snapshot = { meta: writable, error: null, rescanning: false, rescanError: null };
let createRoot: typeof CreateRootFunction;
let apiMod: typeof ApiModule;
let CreatePlan: typeof CreatePlanComponent;
let DocControls: typeof DocControlsComponent;
let Overview: typeof OverviewComponent;
let ModuleMap: typeof ModuleMapComponent;
let root: Root | undefined;
let mount: HTMLDivElement;
let cleanup: () => Promise<void>;
const graph: ModuleGraph = {
  scope: null, docs: false,
  nodes: [
    { id: 'group:one', kind: 'group', label: '原名稱', paths: ['src/one'], files: 1, kinds: {}, layer: 0, order: 0, cycle: null, drill: false },
    { id: 'src/two', kind: 'dir', label: '另一個', paths: ['src/two'], files: 1, kinds: {}, layer: 0, order: 1, cycle: null, drill: false },
  ],
  edges: [], cycles: [], rules: [], violations: { total: 0, items: [] },
  coverage: { code_files: 2, covered: 2, pending: false, suggest: null },
};
const overview = {
  project: { name: '測試', description: '', key_docs: [
    { path: 'old.md', title: '舊版', exists: true, maturity: 'archived', has_newer_version: true, newer_version_missing: false },
    { path: 'missing.md', title: '已遺失', exists: false, maturity: null, has_newer_version: true, newer_version_missing: true },
    { path: 'other.md', title: '其他', exists: true, maturity: 'settled', has_newer_version: false, newer_version_missing: false },
  ] },
  totals: { files: 2, bytes: 1, kinds: { image: 0, model: 0, video: 0, audio: 0, doc: 2, code: 0, data: 0, other: 0 } },
  zones: [], ignored_dirs: [], ephemeral_hotspots: [], git: null,
  catalog: { planned: 0, planned_fulfilled: 0, by_status: { planned: 0, draft: 0, in_review: 0, approved: 0, rejected: 0, archived: 0, unreviewed: 0 } },
  health: { hygiene_state: 'ready', broken_refs: 0, duplicate_groups: 0, duplicate_wasted_bytes: 0, orphan_assets: 0, naming_violations: 0, format_mismatches: 0, bloat: [] },
};
const docs = [
  { path: 'old.md', title: '舊版', excerpt: '', maturity: null },
  { path: 'new.md', title: '新版', excerpt: '', maturity: null },
  { path: 'other.md', title: '其他', excerpt: '', maturity: null },
  { path: 'older.md', title: '更舊的文件', excerpt: '', maturity: null, replaced_by: { path: 'new.md', title: '新版' } },
  { path: 'missing-target.md', title: '新版位置未知', excerpt: '', maturity: null, pending_replaced_by: 'missing.md' },
];

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

before(async () => {
  const originalFetch = globalThis.fetch;
  const originalFormData = globalThis.FormData;
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    const timer = originalSetTimeout(handler as (...values: unknown[]) => void, timeout, ...args);
    if ((timeout ?? 0) >= 1000) timer.unref();
    return timer;
  }) as typeof globalThis.setTimeout;
  Object.assign(globalThis, {
    window: win, document: doc, localStorage: win.localStorage, ResizeObserver: ResizeObserverStub, IS_REACT_ACT_ENVIRONMENT: true,
    HTMLElement: win.HTMLElement, HTMLInputElement: win.HTMLInputElement, HTMLDialogElement: win.HTMLDialogElement, MutationObserver: win.MutationObserver,
    Element: win.Element, Node: win.Node, NodeFilter: win.NodeFilter, Event: win.Event, CustomEvent: win.CustomEvent,
    MouseEvent: win.MouseEvent, KeyboardEvent: win.KeyboardEvent, FormData: win.FormData,
    getComputedStyle: win.getComputedStyle.bind(win), CSS: win.CSS,
    requestAnimationFrame: (callback: FrameRequestCallback) => { queueMicrotask(() => callback(Date.now())); return 0; }, cancelAnimationFrame: () => {},
  });
  Object.defineProperties(win.HTMLElement.prototype, {
    getAnimations: { value: () => [] },
    animate: { value: () => ({ cancel() {}, finished: Promise.resolve() }) },
    showPopover: { value: () => {} },
  });
  const hooks = registerHooks({
    load(url, context, next) {
      return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
    },
  });
  globalThis.fetch = async input => {
    const url = String(input);
    const data = url.startsWith('/api/modules') ? graph : url.startsWith('/api/tree') ? { children: [] }
      : url.startsWith('/api/overview') ? overview : url.startsWith('/api/units') ? { types: [] } : url === '/api/docs' ? { docs } : null;
    return { ok: data !== null, json: async () => data, status: data === null ? 404 : 200, statusText: '' } as Response;
  };
  createRoot = (await import('react-dom/client')).createRoot;
  apiMod = await import('../src/api');
  const { state } = await import('../src/api/runtime');
  state.scan.getSnapshot = () => snapshot;
  state.scan.subscribe = () => () => {};
  state.scan.retain = () => () => {};
  CreatePlan = (await import('../src/features/assets/Planned')).CreatePlan;
  DocControls = (await import('../src/features/docs/DocControls')).DocControls;
  Overview = (await import('../src/features/overview/Overview')).default;
  ModuleMap = (await import('../src/features/tree/ModuleMap')).ModuleMap;
  globalThis.FormData = win.FormData as unknown as typeof globalThis.FormData;
  cleanup = async () => {
    hooks.deregister();
    await win.close();
    globalThis.fetch = originalFetch;
    globalThis.FormData = originalFormData;
    globalThis.setTimeout = originalSetTimeout;
  };
});

after(async () => { await cleanup(); });

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  mount?.remove();
  snapshot = { meta: writable, error: null, rescanning: false, rescanError: null };
});

async function render(node: ReactNode) {
  mount = doc.createElement('div');
  doc.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => root?.render(node));
}

async function settle(condition: () => boolean) {
  for (let attempt = 0; attempt < 40 && !condition(); attempt++) await act(async () => { await setImmediate(); });
  assert.ok(condition(), mount.innerHTML);
}

function setInput(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new win.Event('input', { bubbles: true }));
}

async function submit(form: Element) {
  await act(async () => { form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true })); });
}

function button(text: string) {
  const found = [...mount.querySelectorAll('button')].find(item => item.textContent?.includes(text));
  assert.ok(found, text);
  return found;
}

test('planned paths validate inline, default the title, and automatically reload conflicts without losing the form', async t => {
  const calls: { input: PlannedInput; revision: string }[] = [];
  let reads = 0;
  let saved: PlannedItem | undefined;
  t.mock.method(apiMod.api, 'planned', async () => { reads++; return { revision: 'fresh', items: [] }; });
  t.mock.method(apiMod.api, 'addPlan', async (input, revision) => {
    calls.push({ input, revision });
    if (calls.length === 1) throw new apiMod.RequestError(409, 'conflict', 'conflict');
    return { revision: 'saved', item: { ...input, id: 'new' } as PlannedItem };
  });
  await render(createElement(CreatePlan, { revision: 'old', writable: true, planning, categories: [], maxLeaf: null,
    initialCategory: null, onClose: () => {}, onSaved: item => { saved = item; } }));
  const form = mount.querySelector('form')!;
  const path = mount.querySelector<HTMLInputElement>('input[name="target_path"]')!;
  const title = mount.querySelector<HTMLInputElement>('input[name="title"]')!;
  const note = mount.querySelector<HTMLTextAreaElement>('textarea[name="note"]')!;
  assert.equal(button('新增').disabled, false);
  await act(async () => setInput(path, '/work/repo-other/hero.png'));
  await submit(form);
  assert.equal(calls.length, 0);
  assert.ok(doc.activeElement === path, 'invalid path receives focus');
  assert.match(doc.getElementById(path.getAttribute('aria-describedby')!)?.textContent ?? '', /專案內/);
  await act(async () => { setInput(path, '/work/repo/art/hero.png'); note.value = '保留內容'; });
  await submit(form);
  await settle(() => reads === 1 && !!mount.querySelector('[role="status"]'));
  assert.equal(title.value, 'hero.png');
  assert.equal(path.value, 'art/hero.png');
  assert.equal(note.value, '保留內容');
  assert.equal(calls[0].revision, 'old');
  assert.equal(button('新增').disabled, false);
  assert.doesNotMatch(mount.textContent ?? '', /重新讀取圖錄/);
  await submit(form);
  await settle(() => !!saved);
  assert.equal(calls[1].revision, 'fresh');
  assert.equal(calls[1].input.title, 'hero.png');
  assert.equal(calls[1].input.target_path, 'art/hero.png');
  assert.equal(calls[1].input.note, '保留內容');
});

test('a failed conflict reload is retried together with the next save', async t => {
  const revisions: string[] = [];
  let reads = 0;
  let saved = false;
  t.mock.method(apiMod.api, 'planned', async () => {
    if (++reads === 1) throw new Error('無法讀取圖錄');
    return { revision: 'fresh', items: [] };
  });
  t.mock.method(apiMod.api, 'addPlan', async (input, revision) => {
    revisions.push(revision);
    if (revisions.length === 1) throw new apiMod.RequestError(409, 'conflict', 'conflict');
    return { revision: 'saved', item: { ...input, id: 'new' } as PlannedItem };
  });
  await render(createElement(CreatePlan, { revision: 'old', writable: true, planning, categories: [], maxLeaf: null,
    initialCategory: null, onClose: () => {}, onSaved: () => { saved = true; } }));
  const form = mount.querySelector('form')!;
  const path = mount.querySelector<HTMLInputElement>('input[name="target_path"]')!;
  const title = mount.querySelector<HTMLInputElement>('input[name="title"]')!;
  await act(async () => { setInput(path, 'art/hero.png'); setInput(title, '指定標題'); });
  await submit(form);
  assert.match(mount.querySelector('[role="alert"]')?.textContent ?? '', /無法讀取圖錄/);
  assert.equal(title.value, '指定標題');
  await submit(form);
  assert.equal(saved, true);
  assert.equal(reads, 2);
  assert.deepEqual(revisions, ['old', 'fresh']);
});

test('planned form stays editable in read-only mode and displays backend path errors at the path field', async t => {
  snapshot = { ...snapshot, meta: { ...writable, read_only: true, catalog_writable: false } };
  t.mock.method(apiMod.api, 'addPlan', async () => { throw new apiMod.RequestError(400, 'bad_path', 'unsafe repository path'); });
  await render(createElement(CreatePlan, { revision: 'old', writable: false, planning, categories: [], maxLeaf: null,
    initialCategory: null, onClose: () => {}, onSaved: () => {} }));
  const path = mount.querySelector<HTMLInputElement>('input[name="target_path"]')!;
  assert.equal(path.disabled, false);
  assert.equal(button('新增').disabled, false);
  assert.match(mount.querySelector('.access-note')?.textContent ?? '', /唯讀模式.*解除唯讀/);
  await act(async () => setInput(path, 'art/link/hero.png'));
  await submit(mount.querySelector('form')!);
  assert.match(doc.getElementById(path.getAttribute('aria-describedby')!)?.textContent ?? '', /專案範圍/);
});

test('current replacement stays selectable and closes without a write, including in read-only mode', async t => {
  let writes = 0;
  t.mock.method(apiMod.api, 'patchDoc', async () => { writes++; throw new Error('unexpected write'); });
  const detail = { path: 'old.md', title: '舊版', category: null, maturity: null, revision: 'one', replaced_by: { path: 'new.md', title: '新版' } } as DocDetail;
  const categories = { resource: { state: 'ready' as const, data: { docs: [], max_leaf: null } }, retry: () => {} };
  await render(createElement(DocControls, { doc: detail, categories, accessIssue: null, onSaved: () => {} }));
  await act(async () => button('更換新版').click());
  await settle(() => !!mount.querySelector('.doc-picker-list'));
  const current = button('已指定的新版');
  assert.equal(current.disabled, false);
  assert.match(current.textContent ?? '', /新版/);
  await act(async () => current.click());
  assert.equal(mount.querySelector('dialog[open]'), null);
  assert.equal(writes, 0);
  snapshot = { ...snapshot, meta: { ...writable, read_only: true, catalog_writable: false } };
  await act(async () => root?.render(createElement(DocControls, { doc: detail, categories, accessIssue: '唯讀模式', onSaved: () => {} })));
  assert.match(mount.querySelector('.access-note')?.textContent ?? '', /唯讀模式/);
  assert.match(mount.querySelector('.access-note')?.textContent ?? '', /解除唯讀/);
  assert.equal(button('更換新版').disabled, false);
  await act(async () => button('更換新版').click());
  await settle(() => !!mount.querySelector('.doc-picker-list'));
  await act(async () => button('已指定的新版').click());
  assert.equal(writes, 0);
});

test('replacement direction, pin state and maturity remain independent', async t => {
  const patches: { path: string; patch: unknown; revision: string | undefined }[] = [];
  const pinWrites: { paths: string[]; revision: string | undefined }[] = [];
  t.mock.method(apiMod.api, 'patchDoc', async (path, patch, revision) => {
    patches.push({ path, patch, revision });
    return { revision: 'next', item: {} as never };
  });
  t.mock.method(apiMod.api, 'setKeyDocs', async (input, revision) => {
    pinWrites.push({ paths: input.paths, revision });
    return { revision: 'next', item: input };
  });
  const detail = { path: 'old.md', title: '舊版', category: null, maturity: 'archived', revision: 'one',
    replaced_by: { path: 'new.md', title: '新版' } } as DocDetail;
  const categories = { resource: { state: 'ready' as const, data: { docs: [], max_leaf: null } }, retry: () => {} };
  const draw = (value: DocDetail) => createElement(DocControls, { doc: value, categories, accessIssue: null, onSaved: () => {} });
  await render(draw(detail));
  await settle(() => !!mount.querySelector('button[aria-pressed="true"]'));
  assert.equal(button('取消總覽釘選').getAttribute('aria-pressed'), 'true');
  assert.match(mount.querySelector('.doc-replacement a')?.getAttribute('href') ?? '', /path=new.md/);
  assert.match(mount.querySelector('.doc-replacement')?.textContent ?? '', /這份文件已有新版.*新版/);
  await act(async () => button('更換新版').click());
  await settle(() => !!mount.querySelector('.doc-picker-list'));
  assert.equal(mount.querySelector('dialog h2')?.textContent, '選擇取代「舊版」的文件');
  assert.match(mount.querySelector('.doc-picker-caption')?.textContent ?? '', /這份文件的新版/);
  assert.doesNotMatch(mount.querySelector('.doc-picker-list')?.textContent ?? '', /更舊的文件|新版位置未知|舊版/);
  await act(async () => button('其他').click());
  await settle(() => patches.length === 1);
  assert.deepEqual(patches, [{ path: 'old.md', patch: { replaced_by: 'other.md' }, revision: 'one' }]);
  assert.deepEqual(pinWrites, []);

  const changed = { ...detail, revision: 'two', replaced_by: { path: 'other.md', title: '其他' } };
  await act(async () => root?.render(draw(changed)));
  assert.equal(button('取消總覽釘選').getAttribute('aria-pressed'), 'true');
  await act(async () => button('取消取代關係').click());
  await settle(() => patches.length === 2);
  assert.deepEqual(patches[1], { path: 'old.md', patch: { replaced_by: null }, revision: 'two' });
  assert.deepEqual(pinWrites, []);

  await act(async () => root?.render(draw({ ...changed, revision: 'three', replaced_by: undefined })));
  assert.ok(button('指定新版').classList.contains('quiet'));
  const maturity = mount.querySelector<HTMLSelectElement>('.doc-field select')!;
  await act(async () => { maturity.value = 'settled'; maturity.dispatchEvent(new win.Event('change', { bubbles: true })); });
  await settle(() => patches.length === 3);
  assert.deepEqual(patches[2], { path: 'old.md', patch: { maturity: 'settled' }, revision: 'three' });
  assert.deepEqual(pinWrites, []);
  await act(async () => root?.render(draw({ ...changed, revision: 'four', maturity: 'settled', replaced_by: undefined })));
  assert.equal(button('取消總覽釘選').getAttribute('aria-pressed'), 'true');
  await act(async () => button('取消總覽釘選').click());
  await settle(() => pinWrites.length === 1);
  assert.deepEqual(pinWrites, [{ paths: ['missing.md', 'other.md'], revision: 'four' }]);
  assert.equal(patches.length, 3);
});

test('missing replacement stays unlinked and read-only picker remains safe', async t => {
  let writes = 0;
  t.mock.method(apiMod.api, 'patchDoc', async () => { writes++; throw new Error('unexpected write'); });
  const detail = { path: 'old.md', title: '舊版', category: null, maturity: 'archived', revision: 'one',
    pending_replaced_by: 'missing.md' } as DocDetail;
  const categories = { resource: { state: 'ready' as const, data: { docs: [], max_leaf: null } }, retry: () => {} };
  await render(createElement(DocControls, { doc: detail, categories, accessIssue: '唯讀模式', onSaved: () => {} }));
  assert.match(mount.querySelector('.doc-suggestion')?.textContent ?? '', /新版位置待確認.*missing.md/);
  assert.equal(mount.querySelector('.doc-suggestion a'), null);
  assert.equal(button('不再指向新版').disabled, true);
  assert.equal(button('選擇新版位置').disabled, false);
  await act(async () => button('選擇新版位置').click());
  await settle(() => !!mount.querySelector('.doc-picker-list'));
  const candidate = [...mount.querySelectorAll<HTMLButtonElement>('.doc-picker-list button')].find(item => item.textContent?.includes('新版'));
  assert.ok(candidate);
  await act(async () => candidate.click());
  assert.equal(writes, 0);
  assert.equal(mount.querySelector('[role="alert"]')?.textContent, '唯讀模式');
});

test('overview retains pinned rows with distinct archived, newer and missing indicators', async t => {
  let writes = 0;
  t.mock.method(apiMod.api, 'patchDoc', async () => { writes++; throw new Error('unexpected write'); });
  t.mock.method(apiMod.api, 'setKeyDocs', async () => { writes++; throw new Error('unexpected write'); });
  const meta = { ...writable, read_only: true, taxonomy_editable: false, project_name: '測試', judging: { classify: false },
    panels: [], packs: [], checks: { plugins: [] }, extracts: { plugins: [] }, scan: { state: 'ready' }, hygiene: { state: 'ready' } } as unknown as Meta;
  snapshot = { ...snapshot, meta };
  await render(createElement(Overview, { meta, params: new URLSearchParams() }));
  await settle(() => !!mount.querySelector('.doc-chips'));
  const old = mount.querySelector('a.doc-chip[href*="old.md"]');
  assert.ok(old);
  assert.match(old.textContent ?? '', /舊版.*已封存.*已有新版/);
  const missing = mount.querySelector('.doc-chip.missing[data-copy-path="missing.md"]');
  assert.ok(missing);
  assert.equal(missing.querySelector('a'), null);
  assert.match(missing.textContent ?? '', /已遺失.*找不到檔案.*新版位置待確認/);
  const normal = mount.querySelector('a.doc-chip[href*="other.md"]');
  assert.ok(normal);
  assert.equal(normal.querySelector('.doc-chip-status'), null);
  assert.equal(writes, 0);
});

test('module coverage and details share one read-only notice', async t => {
  const previous = graph.coverage;
  t.after(() => { graph.coverage = previous; });
  graph.coverage = { code_files: 2, covered: 0, pending: false, suggest: { plugin_id: 'extractor', name: 'Extractor', files: 2, installed: false } };
  const meta = { ...writable, read_only: true };
  snapshot = { ...snapshot, meta };
  await render(createElement(ModuleMap, { docs: false, meta }));
  await settle(() => !!mount.querySelector('.module-coverage button'));
  assert.equal(mount.querySelectorAll('.access-note').length, 1);
  assert.ok(mount.querySelector('.module-panel .access-note'));
  assert.equal(mount.querySelector('.module-coverage .access-note'), null);
});

test('module names report empty values, close unchanged edits without writing, and explain missing merge selection', async t => {
  let writes = 0;
  t.mock.method(apiMod.api, 'saveModuleGroup', async () => { writes++; throw new Error('unexpected write'); });
  await render(createElement(ModuleMap, { docs: false, meta: writable }));
  await settle(() => !!mount.querySelector('.module-node'));
  await act(async () => mount.querySelector('.module-node')!.dispatchEvent(new win.MouseEvent('click', { bubbles: true })));
  await act(async () => button('重新命名').click());
  const form = mount.querySelector('.module-form')!;
  const name = form.querySelector<HTMLInputElement>('input')!;
  assert.equal(button('儲存名稱').disabled, false);
  await act(async () => setInput(name, '   '));
  await submit(form);
  assert.ok(doc.activeElement === name, 'empty module name receives focus');
  assert.equal(doc.getElementById(name.getAttribute('aria-describedby')!)?.textContent, '請輸入名稱');
  assert.equal(writes, 0);
  await act(async () => setInput(name, '原名稱'));
  await submit(form);
  assert.ok(!mount.querySelector('.module-form'), 'unchanged name closes the form');
  assert.equal(writes, 0);
  await act(async () => button('與另一個模組合併').click());
  const merge = mount.querySelector('.module-form')!;
  assert.equal(button('合併模組').disabled, false);
  await submit(merge);
  const select = merge.querySelector('select')!;
  assert.ok(doc.activeElement === select, 'missing merge selection receives focus');
  assert.equal(doc.getElementById(select.getAttribute('aria-describedby')!)?.textContent, '請選擇模組');
  assert.equal(writes, 0);
});
