import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window, type HTMLButtonElement, type HTMLDivElement, type HTMLInputElement } from 'happy-dom';
import { act, createElement } from 'react';
import type { createRoot as CreateRootFn, Root } from 'react-dom/client';
import { timeoutManager } from '@tanstack/query-core';
import type { JudgeBatch, JudgeDisputes, JudgePlan, Meta, Taxonomy } from '@contract';
import type * as ApiModule from '../src/api';
import type { DisputeReview as DisputeReviewComponent } from '../src/features/assets/DisputeReview';
import type { JudgingModule as JudgingModuleComponent } from '../src/features/overview/OverviewBlocks';
import type { JudgeEntryButton as JudgeEntryButtonComponent } from '../src/shared/JudgeEntryButton';
import type { JudgePlanDialog as JudgePlanDialogComponent } from '../src/shared/JudgePlanDialog';

const win = new Window({ url: 'http://127.0.0.1/' });
const doc = win.document;

let createRootFn: typeof CreateRootFn;
let JudgingModule: typeof JudgingModuleComponent;
let JudgePlanDialog: typeof JudgePlanDialogComponent;
let JudgeEntryButton: typeof JudgeEntryButtonComponent;
let DisputeReview: typeof DisputeReviewComponent;
let apiMod: typeof ApiModule;
let root: Root | undefined;
let mount: HTMLDivElement;
const baseMeta: Meta = {
  repo_name: 'demo',
  repo_root: '/tmp/demo',
  project_name: 'demo',
  version: '0.1.0',
  build_commit: null,
  build_date: null,
  build_dirty: false,
  read_only: false,
  catalog_writable: true,
  taxonomy_editable: true,
  config_creatable: false,
  config_home: '/tmp/home',
  catalog_path: '/tmp/demo/catalog.json',
  cache_dir: '/tmp/demo/cache',
  switchable: true,
  project_session: 'sess-1',
  scan_version: 1,
  catalog_revision: 'rev-1',
  hygiene: { state: 'ready', phase: null, done: 0, total: 0, error: null },
  watch: { state: 'watching', since: null, message: null },
  packs: [],
  pack_suggestions: [],
  set_roles: [],
  planning: { enabled: false, label: '規劃項目', singular: '規劃', path_label: '路徑', note_label: '說明' },
  review_fields: [],
  judge: true,
  judging: { plugin: 'decisions', label: '檔案判讀', classify: true, draft_taxonomy: true, rerank: false },
  assistants: [],
  panels: [],
  checks: { plugins: [], running: false },
  extracts: { plugins: [], running: false },
  workbenches: [],
  nav: { primary: ['assets', 'docs'], tools: [] },
};

const baseTaxonomy: Taxonomy = {
  assets: [{ id: 'cat', label: '場景與道具', note: '', children: [], count: 2, suggested: 0, oversized: false, cover: null, previews: [] }],
  docs: [{ id: 'spec', label: '設計規格', note: '', children: [], count: 1, suggested: 0, oversized: false, cover: null, previews: [] }],
  guide: false,
  max_leaf: null,
  tags: [],
  counts: {
    assets: { total: 10, none: 5, human: 5, agent: 0, rule: 0, set: 0, suggested: 2, suggested_sets: 0, needs_vision: 0, unjudged: 3, disputed: 2 },
    docs: { total: 5, none: 2, human: 3, agent: 0, rule: 0, set: 0, suggested: 1, suggested_sets: 0, needs_vision: 0, unjudged: 1, disputed: 1 },
  },
};

function makeBatch(patch: Partial<JudgeBatch> = {}): JudgeBatch {
  return {
    id: 'batch-1',
    state: 'done',
    kinds: ['assets', 'docs'],
    total: 10,
    done: 10,
    agreed: 6,
    disputed: 4,
    failed: 0,
    skipped: 0,
    placed: 6,
    cost_usd: 0.01,
    max_usd: 0.2,
    undoable: true,
    started: '2026-12-09T00:00:00Z',
    finished: '2026-12-09T00:01:00Z',
    error: null,
    ...patch,
  };
}

async function flush() {
  for (let i = 0; i < 6; i++) await act(async () => { await setImmediate(); });
}

async function render(node: ReturnType<typeof createElement>) {
  if (!mount || !mount.isConnected) {
    mount = doc.createElement('div');
    doc.body.append(mount);
    root = createRootFn(mount as unknown as HTMLElement);
  }
  await act(async () => { root!.render(node); });
  await flush();
}

let nextFrame = 0;

before(async () => {
  timeoutManager.setTimeoutProvider({
    setTimeout(callback, delay) {
      const timer = setTimeout(callback, delay);
      timer.unref();
      return timer;
    },
    clearTimeout(id) { clearTimeout(id); },
    setInterval(callback, delay) {
      const timer = setInterval(callback, delay);
      timer.unref();
      return timer;
    },
    clearInterval(id) { clearInterval(id); },
  });
  Object.assign(globalThis, {
    window: win,
    document: doc,
    localStorage: win.localStorage,
    sessionStorage: win.sessionStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLDialogElement: win.HTMLDialogElement,
    Element: win.Element,
    Node: win.Node,
    NodeFilter: win.NodeFilter,
    Event: win.Event,
    CustomEvent: win.CustomEvent,
    MouseEvent: win.MouseEvent,
    KeyboardEvent: win.KeyboardEvent,
    ResizeObserver: win.ResizeObserver,
    MutationObserver: win.MutationObserver,
    getComputedStyle: win.getComputedStyle.bind(win),
    CSS: win.CSS,
    requestAnimationFrame: () => ++nextFrame,
    cancelAnimationFrame: () => {},
    fetch: async () => Response.json(baseMeta),
  });
  Object.defineProperties(win.HTMLElement.prototype, {
    getAnimations: { value: () => [] },
    animate: { value: () => ({ cancel() {} }) },
    showPopover: { value: () => {} },
    hidePopover: { value: () => {} },
    showModal: { value(this: HTMLElement) { this.setAttribute('open', ''); } },
    close: { value(this: HTMLElement) { this.removeAttribute('open'); } },
  });
  const hooks = registerHooks({
    load(url, context, next) {
      return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
    },
  });
  after(() => {
    hooks.deregister();
    return win.close();
  });
  createRootFn = (await import('react-dom/client')).createRoot;
  apiMod = await import('../src/api');
  JudgingModule = (await import('../src/features/overview/OverviewBlocks')).JudgingModule;
  JudgePlanDialog = (await import('../src/shared/JudgePlanDialog')).JudgePlanDialog;
  JudgeEntryButton = (await import('../src/shared/JudgeEntryButton')).JudgeEntryButton;
  DisputeReview = (await import('../src/features/assets/DisputeReview')).DisputeReview;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  mount?.remove();
  doc.body.innerHTML = '';
});

test('JudgingModule uses native indeterminate progress for organizing/applying/cancelling, hides CTA while active, and distinguishes two-stage undo', async () => {
  for (const state of ['organizing', 'applying', 'cancelling'] as const) {
    await render(createElement(JudgingModule, {
      meta: baseMeta,
      taxonomy: baseTaxonomy,
      batch: makeBatch({ state, done: 0, finished: null, undoable: false }),
      batchError: '',
      canUndo: false,
      undone: null,
      retry: () => {},
      undoBatch: async () => {},
    }));
    const bar = mount.querySelector('progress');
    assert.ok(bar);
    assert.equal(bar.hasAttribute('value'), false);
    assert.equal(mount.querySelector('.ov-judge-cta'), null);
    if (state === 'organizing') {
      assert.match(mount.textContent ?? '', /共 10 個檔案/);
      assert.doesNotMatch(mount.textContent ?? '', /已放入 0/);
    }
  }

  await render(createElement(JudgingModule, {
    meta: baseMeta,
    taxonomy: baseTaxonomy,
    batch: makeBatch({ state: 'running', done: 4, finished: null, undoable: false }),
    batchError: '',
    canUndo: false,
    undone: null,
    retry: () => {},
    undoBatch: async () => {},
  }));
  const runningBar = mount.querySelector('progress');
  assert.ok(runningBar);
  assert.equal(runningBar.getAttribute('value'), '4');
  assert.equal(mount.querySelector('.ov-judge-cta'), null);

  const undoCalls: string[] = [];
  const doneBatch = makeBatch({ state: 'done', placed: 6, disputed: 4, undoable: true });
  await render(createElement(JudgingModule, {
    meta: baseMeta, taxonomy: baseTaxonomy, batch: doneBatch, batchError: '',
    canUndo: true, undone: null, retry: () => {}, undoBatch: async b => { undoCalls.push(b.id); },
  }));
  const firstUndo = [...mount.querySelectorAll('button')].find(b => b.textContent === '復原放入');
  assert.ok(firstUndo);
  await act(async () => { (firstUndo as unknown as HTMLButtonElement).click(); });
  assert.deepEqual(undoCalls, ['batch-1']);

  await render(createElement(JudgingModule, {
    meta: baseMeta, taxonomy: baseTaxonomy, batch: doneBatch, batchError: '',
    canUndo: true, undone: 'batch-1', retry: () => {}, undoBatch: async b => { undoCalls.push(b.id); },
  }));
  assert.match(mount.textContent ?? '', /已收回放好的檔案/);
  const secondUndo = [...mount.querySelectorAll('button')].find(b => b.textContent === '刪除自動建立的資料夾');
  assert.ok(secondUndo);
  await act(async () => { (secondUndo as unknown as HTMLButtonElement).click(); });
  assert.deepEqual(undoCalls, ['batch-1', 'batch-1']);

  await render(createElement(JudgingModule, {
    meta: baseMeta, taxonomy: baseTaxonomy, batch: makeBatch({ undoable: false }), batchError: '',
    canUndo: false, undone: 'batch-1', retry: () => {}, undoBatch: async () => {},
  }));
  assert.match(mount.textContent ?? '', /已刪除自動建立的資料夾/);
  assert.equal([...mount.querySelectorAll('button')].some(b => b.textContent?.includes('復原') || b.textContent?.includes('刪除自動建立')), false);
});

test('JudgePlanDialog renders single model inline, priority/fallback labels for multiple models, and count=0 notice', async t => {
  const plans: JudgePlan[] = [
    { work: 'classify', kinds: ['assets'], bootstrap: [], items: { assets: 5, docs: 0 }, free_models: [], paid: { label: 'Pro 付費版', max_usd: 0.05 }, token: 't1' },
    { work: 'classify', kinds: ['assets'], bootstrap: [], items: { assets: 5, docs: 0 }, free_models: ['Flash 免費版'], paid: { label: 'Pro 付費版', max_usd: 0.05 }, token: 't2' },
    { work: 'classify', kinds: ['assets'], bootstrap: [], items: { assets: 0, docs: 0 }, free_models: ['Flash 免費版'], paid: null, token: 't3' },
  ];
  let idx = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json(plans[idx++]));

  await render(createElement(JudgePlanDialog, { input: { work: 'classify', kinds: ['assets'] }, done: () => {}, close: () => {} }));
  assert.ok(doc.body.querySelector('.judge-model-single'));
  assert.equal(doc.body.querySelector('.judge-model-list'), null);
  assert.match(doc.body.textContent ?? '', /模型Pro 付費版/);

  await act(async () => root?.unmount());
  root = undefined;
  mount.remove();

  await render(createElement(JudgePlanDialog, { input: { work: 'classify', kinds: ['assets'] }, done: () => {}, close: () => {} }));
  assert.ok(doc.body.querySelector('.judge-model-list'));
  assert.match(doc.body.textContent ?? '', /優先Flash 免費版/);
  assert.match(doc.body.textContent ?? '', /備用Pro 付費版/);

  await act(async () => root?.unmount());
  root = undefined;
  mount.remove();

  await render(createElement(JudgePlanDialog, { input: { work: 'classify', kinds: ['assets'] }, done: () => {}, close: () => {} }));
  assert.match(doc.body.textContent ?? '', /目前沒有待分類檔案/);
  const startBtn = [...doc.body.querySelectorAll('button')].find(b => b.textContent === '開始判讀') as unknown as HTMLButtonElement | undefined;
  assert.equal(startBtn?.disabled, true);
});

test('JudgeEntryButton renders both 送去判讀 and 待決定 side by side when both counts are positive', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json(null));
  await render(createElement(JudgeEntryButton, { meta: baseMeta, scope: 'assets', taxonomy: baseTaxonomy }));
  assert.match(mount.textContent ?? '', /送去判讀3/);
  assert.match(mount.textContent ?? '', /待決定2/);
});

test('DisputeReview omits redundant empty fields, switches unified batch button, validates empty create, reuses matching top-level category, drops legacy second opinion, and renders AccessNote in read-only', async t => {
  const disputes: JudgeDisputes = {
    total: 2,
    items: [
      {
        kind: 'docs',
        path: 'docs/a.md',
        title: '文件 A',
        sha256: 'sha-a',
        first: { category: null, label: null, confidence: 0, reason: '沒有合適的類別。', model: 'Flash' },
        second: { category: 'spec', label: '設計規格', confidence: 0.7, reason: '備援意見', model: 'Pro' },
      },
      {
        kind: 'docs',
        path: 'docs/b.md',
        title: '文件 B',
        sha256: 'sha-b',
        first: { category: 'spec', label: '設計規格', confidence: 0.68, reason: '可能是規格', model: 'Flash' },
        second: null,
      },
    ],
  };
  const resolvedCalls: unknown[] = [];
  let createdCount = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/catalog/planned')) return Response.json({ revision: 'rev-1', items: [] });
    if (url.startsWith('/api/judge/disputes/resolve')) {
      resolvedCalls.push(JSON.parse(String(init?.body)));
      return Response.json({ revision: 'rev-2', item: { placed: 1 } });
    }
    if (url.startsWith('/api/judge/disputes')) return Response.json(disputes);
    if (url.startsWith('/api/docs')) return Response.json({ docs: [] });
    if (url.startsWith('/api/taxonomy/')) {
      createdCount++;
      return Response.json({ revision: 'rev-2', item: { id: 'new-cat' } });
    }
    return Response.json({});
  });

  await apiMod.api.planned();
  await render(createElement(DisputeReview, { meta: baseMeta, taxonomy: baseTaxonomy, page: 0 }));

  assert.doesNotMatch(mount.textContent ?? '', /左邊意見|右邊意見|備援意見/);
  const cards = [...mount.querySelectorAll('.judge-dispute')];
  assert.equal(cards.length, 2);
  assert.doesNotMatch(cards[0].textContent ?? '', /把握度|理由/);
  assert.match(cards[1].textContent ?? '', /把握度68%/);

  const batchBtn = [...mount.querySelectorAll('.judge-review-tools button')].find(b => b.textContent?.includes('整批採用建議'));
  assert.equal(batchBtn?.textContent, '整批採用建議（1）');

  const firstCheckbox = cards[0].querySelector('input[type="checkbox"]') as unknown as HTMLInputElement;
  await act(async () => { firstCheckbox.click(); });
  await flush();
  assert.match(mount.textContent ?? '', /所選項目無模型建議/);
  const selectedBtn = [...mount.querySelectorAll('.judge-review-tools button')].find(b => b.textContent?.includes('採用所選建議')) as unknown as HTMLButtonElement;
  assert.equal(selectedBtn.textContent, '採用所選建議（0）');
  assert.equal(selectedBtn.disabled, true);

  await act(async () => { firstCheckbox.click(); });
  await flush();
  const batchAgain = [...mount.querySelectorAll('.judge-review-tools button')].find(b => b.textContent === '整批採用建議（1）') as unknown as HTMLButtonElement;
  await act(async () => { batchAgain.click(); });
  await flush();
  assert.match(mount.textContent ?? '', /已分類 1 個檔案，略過 1 個無建議。/);
  assert.equal(resolvedCalls.length, 1);

  const newCatBtn = [...cards[0].querySelectorAll('button')].find(b => b.textContent === '新類別…') as unknown as HTMLButtonElement;
  await act(async () => { newCatBtn.click(); });
  await flush();
  const submitBtn = [...cards[0].querySelectorAll('button')].find(b => b.textContent === '建立並放入') as unknown as HTMLButtonElement;
  assert.ok(submitBtn.className.includes('primary'));
  assert.equal(submitBtn.disabled, false);

  await act(async () => { submitBtn.click(); });
  await flush();
  assert.match(cards[0].textContent ?? '', /請輸入名稱/);
  const input = cards[0].querySelector('input[type="text"]') as unknown as HTMLInputElement;
  assert.equal(doc.activeElement, input);

  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, '  設計規格  ');
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
  await flush();
  await act(async () => { submitBtn.click(); });
  await flush();
  assert.equal(createdCount, 0);
  assert.equal(resolvedCalls.length, 2);
  assert.deepEqual(resolvedCalls[1], { items: [{ kind: 'docs', path: 'docs/a.md', sha256: 'sha-a', category: 'spec' }] });

  await render(createElement(DisputeReview, { meta: { ...baseMeta, read_only: true, catalog_writable: false }, taxonomy: baseTaxonomy, page: 0 }));
  assert.match(mount.textContent ?? '', /唯讀模式/);
});
