import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window, type HTMLDivElement } from 'happy-dom';
import { act, createElement } from 'react';
import type { ReactNode } from 'react';
import type { createRoot as CreateRoot, Root } from 'react-dom/client';
import '@tanstack/query-core';
import type { AssistantTopic, ChangePlan, Meta } from '@contract';
import type { api as Api } from '../src/api';
import type { state as ApiState } from '../src/api/runtime';
import type { AssistantDrawer as Drawer } from '../src/features/assistant/AssistantDrawer';
import type { DuplicateEvidence as Evidence } from '../src/features/hygiene/DuplicateEvidence';
import type * as Repairs from '../src/features/hygiene/PathRepairs';
import type * as RadarRoute from '../src/features/hygiene/route';
import type { StagedProposalCard as Card } from '../src/shared/StagedProposalCard';
import type * as AssistantGallery from '../src/shared/assistantGalleryContext';
import type * as AssistantStore from '../src/shared/assistantStore';
import { api as transport } from '../src/api/fetch';

const win = new Window({ url: 'http://127.0.0.1/#/overview' });
const doc = win.document;
const plugin = { plugin: 'assistant', revision: 'r1', label: '助理' };
const meta = {
  read_only: false, catalog_writable: true, switchable: true, assistants: [plugin], catalog_version: 0, catalog_revision: 'r1',
  repo_root: '/project', scan: { state: 'ready', version: 0 }, watch: { state: 'active' },
  hygiene: { state: 'ready' }, checks: { running: false, finished: 0, plugins: [] },
  extracts: { running: false, finished: 0, plugins: [] }, panels: [], previewers: [],
} as unknown as Meta;
let transportMeta = meta;
const topic: AssistantTopic = { id: 't1', plugin: 'assistant', title: '自訂名稱', created: 1, updated: 1 };
const records = [{ role: 'user' as const, text: '  第一行問題\n第二行', paths: [], images: [], at: 1 }];
const group = { hash: 'abc', size: 2049, paths: ['lab/a.ogg', 'lab/b.ogg'], wasted: 2049 };
const protectedGroup = { hash: 'def', size: 2049, paths: ['lab/safe.ogg', 'lab/used.ogg'], wasted: 2049 };
const groups = [group, protectedGroup];
const assets = new Map(groups.flatMap(item => item.paths.map(path => [path, {
  path, name: path.split('/').at(-1)!, kind: 'audio' as const, mtime: '2026-12-01', zone: null,
  dup_group: item.hash, cleanup: null, protect: path.endsWith('used.ogg') ? ['used'] : [], refs: [],
}] as const)));
let root: Root | undefined;
let createRoot: typeof CreateRoot;
let mount: HTMLDivElement;
let api: typeof Api;
let state: typeof ApiState;
let AssistantDrawer: typeof Drawer;
let StagedProposalCard: typeof Card;
let DuplicateEvidence: typeof Evidence;
let repairs: typeof Repairs;
let store: typeof AssistantStore;
let gallery: typeof AssistantGallery;
let route: typeof RadarRoute;

before(async () => {
  Object.assign(globalThis, {
    window: win, document: doc, HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, NodeFilter: win.NodeFilter,
    HTMLInputElement: win.HTMLInputElement, HTMLTextAreaElement: win.HTMLTextAreaElement, HTMLDialogElement: win.HTMLDialogElement,
    MutationObserver: win.MutationObserver, ResizeObserver: win.ResizeObserver, getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  createRoot = (await import('react-dom/client')).createRoot;
  Object.defineProperties(win.HTMLElement.prototype, {
    getAnimations: { value: () => [] }, animate: { value: () => ({ cancel() {} }) },
  });
  transport.meta = async () => transportMeta;
  transport.tree = async path => ({ path, children: [...assets.keys()].map(name => ({ path: name, type: 'file', kind: 'audio', size: group.size, noise: false })) }) as never;
  transport.planned = async () => ({ revision: 'r1', items: [] });
  transport.asset = async path => assets.get(path) as never;
  transport.assistantTopics = async () => [topic];
  transport.assistantMessages = async () => records;
  transport.renameAssistantTopic = async (_id, input) => ({ ...topic, title: input.title });
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(() => { hooks.deregister(); return win.close(); });
  api = (await import('../src/api')).api;
  state = (await import('../src/api/runtime')).state;
  await state.loadRead('planned', []);
  AssistantDrawer = (await import('../src/features/assistant/AssistantDrawer')).AssistantDrawer;
  StagedProposalCard = (await import('../src/shared/StagedProposalCard')).StagedProposalCard;
  DuplicateEvidence = (await import('../src/features/hygiene/DuplicateEvidence')).DuplicateEvidence;
  repairs = await import('../src/features/hygiene/PathRepairs');
  store = await import('../src/shared/assistantStore');
  gallery = await import('../src/shared/assistantGalleryContext');
  route = await import('../src/features/hygiene/route');
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  mount?.remove();
});

async function render(element: ReactNode) {
  mount = doc.createElement('div');
  doc.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => root!.render(element));
}

async function settle(condition: () => boolean) {
  for (let attempt = 0; attempt < 30 && !condition(); attempt++) await act(async () => { await setImmediate(); });
  assert.ok(condition(), mount.innerHTML);
}
function button(text: string) {
  const found = [...mount.querySelectorAll('button')].find(item => item.textContent?.includes(text));
  assert.ok(found, `${text}: ${mount.innerHTML}`);
  return found;
}

async function click(element: { click(): void }) {
  await act(async () => element.click());
}

test('selected duplicate files move together and can be undone', async () => {
  const { RadarRepairs } = await import('../src/features/hygiene/RadarRepairs');
  const requests: string[][] = [];
  let undone = false;
  api.discard = async input => {
    requests.push(input.paths);
    return { batch: { id: 'batch', created_at: '', reason: '', bytes: 0, restored: [],
      items: input.paths.map(path => ({ path, size: 0, sha256: '', sidecars: [], git: null, acknowledged_reasons: [] })) }, skipped: [] };
  };
  api.undo = async () => { undone = true; return { revision: 'r1', files: true }; };
  const selected = route.readRoute(new URLSearchParams('section=duplicates'));
  await render(createElement(RadarRepairs, {
    meta: { ...meta, project_session: 'discard-copies' }, route: selected, ready: true, drift: null, retry() {},
    children: createElement(DuplicateEvidence, { group, route: selected, zones: new Map(),
      access: { revision: 'r1', scanVersion: 0, writable: true, reviewFields: [] }, position: 0 }),
  }));
  await settle(() => mount.querySelectorAll('input[type=checkbox]').length === 2);
  assert.equal(button('移到回收區').disabled, true);
  const [first, last] = [...mount.querySelectorAll('input[type=checkbox]')];
  await click(first);
  await click(last);
  await click(button('移到回收區'));
  assert.deepEqual(requests, [['lab/a.ogg', 'lab/b.ogg']]);
  await click(mount.querySelector<HTMLElement>('[data-manage-undo]')!);
  assert.equal(undone, true);
});

test('ambiguous duplicate repair requires a keeper and sends only the other path', async () => {
  const { RadarRepairs } = await import('../src/features/hygiene/RadarRepairs');
  const requests: unknown[] = [];
  api.deduplicate = async input => {
    requests.push(input);
    return { batch: null, skipped: [] };
  };
  const selected = route.readRoute(new URLSearchParams('section=duplicates'));
  const screen = (ready: boolean) => createElement(RadarRepairs, {
    meta: { ...meta, project_session: 'copies' }, route: selected, ready, drift: null, retry() {},
    children: createElement(DuplicateEvidence, {
      group, route: selected, zones: new Map(), position: 0,
      access: { revision: 'r1', scanVersion: 0, writable: true, reviewFields: [] },
    }),
  });
  await render(screen(true));
  await settle(() => mount.querySelectorAll('.radar-keep-copy').length === 2);
  const recycle = mount.querySelector<HTMLButtonElement>('.radar-recycle-line button')!;
  assert.equal(recycle.disabled, true);
  assert.equal(mount.querySelector('.radar-keeper code'), null);
  await click(mount.querySelector<HTMLButtonElement>('.radar-keep-copy')!);
  assert.equal(mount.querySelector('.radar-keeper code')?.textContent, group.paths[0]);
  assert.equal(mount.querySelectorAll('input[type=checkbox]').length, 2);
  assert.equal(recycle.disabled, false);
  await act(async () => root!.render(screen(false)));
  assert.equal(recycle.disabled, true);
  await act(async () => root!.render(screen(true)));
  await click(recycle);
  assert.deepEqual(requests, [{ hash: group.hash, keep: group.paths[0], paths: [group.paths[1]] }]);
});

test('bulk repairs send every eligible item once and causes name the commit that removed a target', async () => {
  const { RadarRepairs } = await import('../src/features/hygiene/RadarRepairs');
  const { BrokenBulkActions, FixAllExtensions, LinkCauseNote } = repairs;
  const { linkCauses } = await import('../src/features/hygiene/model');
  const requests: unknown[] = [];
  api.repairHygieneBatch = async input => {
    requests.push(input.items);
    return { batch_id: 'b1', label: 'fix', files: 3, repaired: input.items.length - 1, skipped: [{ path: 'art/b.png', reason: '目的地已存在' }] };
  };
  const commit = { sha: 'c0ffee', short: 'c0ffee', date: '', subject: '移除舊文件' };
  const findings = [
    { kind: 'renamed' as const, line: 1, col: 2, raw: 'old.md', old_path: 'old.md', new_path: 'docs/new.md', replacement: 'docs/new.md', commit },
    { kind: 'gone' as const, line: 2, col: 2, raw: 'gone.md', old_path: 'gone.md', commit },
  ];
  const drift = { state: 'ready' as const, git: true, complete: true, dismissed: 0, docs: [{ path: 'README.md', title: 'Readme', sha256: 's', since: null, basis: 'b', findings }] };
  const link = (line: number, raw: string, noise = false) => ({ from: 'README.md', line, col: 2, raw, kind: 'md_link' as const, target: raw, anchor: null,
    target_type: 'missing' as const, broken: true, source_zone: null, source_noise: noise });
  const refs = [link(1, 'old.md'), link(2, 'gone.md'), { ...link(1, 'old.md', true), from: 'tmp/README.md' }];
  const mismatch = (path: string, noise = false) => ({ path, ext: 'png', detected: 'jpg', size: 1, zone: null, noise });
  const selected = route.readRoute(new URLSearchParams('section=formats'));
  await render(createElement(RadarRepairs, {
    meta: { ...meta, project_session: 'bulk' }, route: selected, ready: true, drift, retry() {},
    children: [createElement(FixAllExtensions, { key: 'formats', items: [mismatch('art/a.png'), mismatch('art/b.png'), mismatch('tmp/c.png', true)] }),
      createElement(BrokenBulkActions, { key: 'links', refs }),
      createElement(LinkCauseNote, { key: 'cause', link: refs[1], cause: linkCauses(drift)(refs[1])! })],
  }));
  assert.match(mount.querySelector('.radar-link-cause')!.textContent!, /c0ffee 移除舊文件/);
  assert.equal(mount.querySelector('.radar-link-cause a')?.getAttribute('href'), '#/git?sha=c0ffee');
  await click(mount.querySelector<HTMLButtonElement>('[data-fix-all-extensions]')!);
  await settle(() => /已更正 1 個副檔名/.test(mount.textContent!));
  assert.match(mount.textContent!, /art\/b\.png · 目的地已存在/);
  await click(mount.querySelector<HTMLButtonElement>('[data-relink-moved]')!);
  assert.match(mount.querySelector('[data-unlink-gone]')!.textContent!, /全部移除失效連結1/);
  await click(mount.querySelector<HTMLButtonElement>('[data-unlink-gone]')!);
  assert.deepEqual(requests, [
    [{ kind: 'format', path: 'art/a.png', detected: 'jpg' }, { kind: 'format', path: 'art/b.png', detected: 'jpg' }],
    [{ kind: 'broken', path: 'README.md', line: 1, col: 2, raw: 'old.md', new_path: 'docs/new.md' }],
    [{ kind: 'unlink', path: 'README.md', line: 2, col: 2, raw: 'gone.md' }],
  ]);
  const single: unknown[] = [];
  api.repairHygiene = async input => { single.push(input); return { batch_id: 'b2', label: 'unlink', files: 1 }; };
  await click(mount.querySelector<HTMLButtonElement>('[data-unlink="gone.md"]')!);
  assert.deepEqual(single, [{ kind: 'unlink', path: 'README.md', line: 2, col: 2, raw: 'gone.md' }]);
});

test('protected duplicate copies can be selected and discarded', async () => {
  const { RadarRepairs } = await import('../src/features/hygiene/RadarRepairs');
  let paths: string[] = [];
  api.discard = async input => {
    paths = input.paths;
    return { batch: { id: 'protected', created_at: '', reason: '', bytes: 0, restored: [],
      items: input.paths.map(path => ({ path, size: 0, sha256: '', sidecars: [], git: null, acknowledged_reasons: ['used'] })) }, skipped: [] };
  };
  const selected = route.readRoute(new URLSearchParams('section=duplicates'));
  await render(createElement(RadarRepairs, {
    meta: { ...meta, project_session: 'protected-copies' }, route: selected, ready: true, drift: null, retry() {},
    children: createElement(DuplicateEvidence, { group: protectedGroup, route: selected, zones: new Map(),
      access: { revision: 'r1', scanVersion: 0, writable: true, reviewFields: [] }, position: 0 }),
  }));
  await settle(() => !!mount.querySelector<HTMLInputElement>('[data-file-path="lab/used.ogg"] input'));
  await click(mount.querySelector<HTMLInputElement>('[data-file-path="lab/used.ogg"] input')!);
  await click(button('移到回收區'));
  assert.deepEqual(paths, ['lab/used.ogg']);
});

test('selected copies can be discarded while background evidence is unavailable', async () => {
  const { RadarRepairs } = await import('../src/features/hygiene/RadarRepairs');
  let paths: string[] = [];
  api.discard = async input => { paths = input.paths; return { batch: null, skipped: [{ path: input.paths[0], reason: 'missing' }] }; };
  const selected = route.readRoute(new URLSearchParams('section=duplicates'));
  await render(createElement(RadarRepairs, {
    meta: { ...meta, project_session: 'background-evidence', extracts: { ...meta.extracts, running: true } },
    route: selected, ready: false, drift: null, retry() {},
    children: createElement(DuplicateEvidence, { group: protectedGroup, route: selected, zones: new Map(),
      access: { revision: null, scanVersion: 0, writable: true, reviewFields: [] }, position: 0 }),
  }));
  await settle(() => !!mount.querySelector<HTMLInputElement>('[data-file-path="lab/used.ogg"] input:not(:disabled)'));
  await click(mount.querySelector<HTMLInputElement>('[data-file-path="lab/used.ogg"] input')!);
  assert.equal(button('移到回收區').disabled, false);
  await click(button('移到回收區'));
  assert.deepEqual(paths, ['lab/used.ogg']);
});

test('read-only duplicate selection remains usable with an unlock reason next to the action', async () => {
  transportMeta = { ...meta, read_only: true, catalog_writable: false };
  await act(async () => state.scan.filesChanged());
  try {
    await render(createElement(DuplicateEvidence, {
      group, route: route.readRoute(new URLSearchParams('section=duplicates')), zones: new Map(),
      access: { revision: 'r1', scanVersion: 0, writable: false, reviewFields: [] }, position: 0,
    }));
    await settle(() => mount.querySelectorAll('input[type=checkbox]:not(:disabled)').length === 2);
    await click(mount.querySelector<HTMLInputElement>('input[type=checkbox]')!);
    assert.match(mount.textContent!, /已選 1 份/);
    assert.equal(button('移到回收區').disabled, true);
    assert.ok(button('解除唯讀').closest('.radar-duplicate-actions'));
  } finally {
    transportMeta = meta;
    await act(async () => state.scan.filesChanged());
  }
});

test('protected duplicate rows show references without blocking selection', async () => {
  await render(createElement(DuplicateEvidence, {
    group: protectedGroup, route: route.readRoute(new URLSearchParams('section=duplicates')), zones: new Map(),
    access: { revision: 'r1', scanVersion: 0, writable: true, reviewFields: [] }, position: 0,
  }));
  await settle(() => !!mount.querySelector('[data-file-path="lab/used.ogg"] input'));
  const row = mount.querySelector('[data-file-path="lab/used.ogg"]')!;
  assert.match(row.textContent!, /正式內容直接引用這個檔案或附屬檔/);
  assert.ok(row.querySelector('input'));
});

test('read-only proposal can be discarded, reports failure, and cannot be applied', async () => {
  const plan: ChangePlan = { plan_id: 'p1', label: '修改', summary: '摘要', skipped: 0, files: [
    { path: 'a.txt', op: 'replace', before: 1, after: 2, derived_from: null, diff: null, truncated: false },
  ] };
  let attempts = 0;
  api.discardPlan = async id => {
    attempts++;
    if (attempts === 1) throw new Error('暫存服務無法回應');
    return { plan_id: id };
  };
  await render(createElement(StagedProposalCard, { plan, variant: 'inline', readOnly: true, meta: { ...meta, read_only: true } }));
  assert.equal(button('套用').disabled, true);
  assert.equal(button('捨棄').disabled, false);
  assert.ok(button('解除唯讀'));
  await click(button('捨棄'));
  assert.match(mount.textContent!, /暫存服務無法回應/);
  assert.equal(button('捨棄').disabled, false);
  await click(button('捨棄'));
  assert.match(mount.textContent!, /已捨棄這份提案/);
  assert.equal(attempts, 2);
});

test('empty topic names use the first message, unchanged names close, and attached selection is a status', async () => {
  const renamed: string[] = [];
  api.renameAssistantTopic = async (_id, input) => { renamed.push(input.title); return { ...topic, title: input.title }; };
  await act(async () => { store.configure([plugin]); store.openAssistant(); });
  await render(createElement(AssistantDrawer, { meta, spot: null }));
  await settle(() => !!mount.querySelector('[data-open]'));
  await settle(() => mount.querySelector('.assistant-topic')?.textContent?.includes(topic.title) ?? false);
  await act(async () => store.newTopic());
  const newThread = mount.querySelector<HTMLButtonElement>('[aria-label="開新主題"]')!;
  assert.equal(newThread.disabled, false);
  await click(newThread);
  assert.equal(doc.activeElement, mount.querySelector('textarea'));
  const selection = new Set(['lab/a.ogg', 'lab/b.ogg']);
  let release = () => {};
  await act(async () => { release = gallery.registerAssistantGallerySelection({ snapshot: () => ({ draft: { paths: selection } }), subscribe: () => () => {} }); });
  assert.match(mount.querySelector('[role=status]')?.textContent ?? '', /已附加（2）/);
  assert.equal([...mount.querySelectorAll('button')].some(item => item.textContent?.includes('已附加')), false);
  await click(mount.querySelector<HTMLButtonElement>('.assistant-topic')!);
  await click(mount.querySelector<HTMLButtonElement>('[aria-label^="重新命名"]')!);
  await act(async () => mount.querySelector('form.assistant-topic-edit')!.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true })));
  assert.deepEqual(renamed, []);
  assert.equal(mount.querySelector('.assistant-topic-edit'), null);
  await click(mount.querySelector<HTMLButtonElement>('[aria-label^="重新命名"]')!);
  const field = mount.querySelector<HTMLInputElement>('[aria-label="主題名稱"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(field, '   ');
    field.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
  assert.equal(mount.querySelector<HTMLButtonElement>('[aria-label="儲存名稱"]')!.disabled, false);
  const readMessages = api.assistantMessages;
  api.assistantMessages = async () => { throw new Error('無法讀取對話'); };
  await act(async () => mount.querySelector('form.assistant-topic-edit')!.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true })));
  assert.equal(field.getAttribute('aria-describedby'), 'assistant-topic-title-error');
  assert.match(mount.querySelector('#assistant-topic-title-error')?.textContent ?? '', /無法讀取對話/);
  api.assistantMessages = readMessages;
  await act(async () => mount.querySelector('form.assistant-topic-edit')!.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true })));
  assert.deepEqual(renamed, ['第一行問題']);
  assert.match(mount.querySelector('.assistant-topic-row')?.textContent ?? '', /第一行問題/);
  await act(async () => release());
});
