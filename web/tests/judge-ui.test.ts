import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window, type HTMLButtonElement, type HTMLDivElement, type HTMLInputElement } from 'happy-dom';
import { act, createElement } from 'react';
import type { createRoot as CreateRootFn, Root } from 'react-dom/client';
import { timeoutManager } from '@tanstack/query-core';
import type { JudgeBatch, JudgeBatchInput, JudgeDisputes, JudgePlan, JudgePlanInput, Meta, Overview, Taxonomy } from '@contract';
import { navigation } from '../src/app/registry';
import type * as ApiModule from '../src/api';
import type { DisputeReview as DisputeReviewComponent } from '../src/features/assets/DisputeReview';
import type { CoreJumpStrip as CoreJumpStripComponent, JudgingModule as JudgingModuleComponent, InboxModule as InboxModuleComponent } from '../src/features/overview/OverviewBlocks';
import type { JudgeEntryButton as JudgeEntryButtonComponent } from '../src/shared/JudgeEntryButton';

const win = new Window({ url: 'http://127.0.0.1/' });
const doc = win.document;

let createRootFn: typeof CreateRootFn;
let JudgingModule: typeof JudgingModuleComponent;
let CoreJumpStrip: typeof CoreJumpStripComponent;
let InboxModule: typeof InboxModuleComponent;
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

function makePlan(patch: Partial<JudgePlan> = {}): JudgePlan {
  return {
    work: 'classify',
    kinds: ['assets', 'docs'],
    bootstrap: [],
    items: { assets: 3, docs: 1 },
    free_models: [],
    paid: { label: 'Pro', max_usd: 0.2 },
    token: 'plan-1',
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
    devicePixelRatio: 1,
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
  ({ CoreJumpStrip, JudgingModule, InboxModule } = await import('../src/features/overview/OverviewBlocks'));
  JudgeEntryButton = (await import('../src/shared/JudgeEntryButton')).JudgeEntryButton;
  DisputeReview = (await import('../src/features/assets/DisputeReview')).DisputeReview;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  mount?.remove();
  doc.body.innerHTML = '';
});

test('overview combines the ECG, cleanup and nonempty issue links while Git stays in version management', async () => {
  const data: Overview = {
    project: { name: 'demo', description: '', key_docs: [] },
    totals: { files: 0, bytes: 0, kinds: { image: 0, model: 0, video: 0, audio: 0, doc: 0, code: 0, data: 0, other: 0 } },
    zones: [], ignored_dirs: [], ephemeral_hotspots: [], git: null,
    health: { hygiene_state: 'ready', broken_refs: 4, format_mismatches: 1, duplicate_groups: 1, duplicate_wasted_bytes: 10,
      orphan_assets: 0, naming_violations: 0, bloat: [] },
    catalog: { planned: 0, planned_fulfilled: 0, by_status: { planned: 0, draft: 0, in_review: 0, approved: 0, rejected: 0, archived: 0, unreviewed: 0 } },
  };
  await render(createElement(CoreJumpStrip, { data, taxonomy: null }));
  assert.equal(mount.querySelectorAll('.ov-jump-card').length, 4);
  assert.equal(mount.querySelectorAll('.ov-jumps > :last-child .ov-ecg-sweep').length, 1);
  assert.equal(mount.querySelector('.ov-health .ov-jump-metric')?.textContent, '6 項異常');
  assert.deepEqual(Array.from(mount.querySelectorAll('.ov-health a'), link => link.getAttribute('href')), [
    '#/hygiene', '#/cleanup', '#/hygiene?section=broken', '#/hygiene?section=formats', '#/hygiene?section=duplicates',
  ]);
  assert.equal(mount.querySelector('a a, .ov-health a[href*="git"]'), null);
  for (const hygiene_state of ['pending', 'running', 'error', 'ready'] as const) {
    const health = { ...data.health, hygiene_state, broken_refs: 0, format_mismatches: 0, duplicate_groups: hygiene_state === 'ready' ? 0 : null };
    await render(createElement(CoreJumpStrip, { data: { ...data, health }, taxonomy: null }));
    assert.equal(mount.querySelector('.ov-health-issues'), null);
    assert.equal(mount.querySelector('.ov-health .ov-jump-metric')?.textContent,
      hygiene_state === 'error' ? '健檢未完成' : hygiene_state === 'ready' ? '無異常' : '分析中');
  }
  for (const git of [true, false]) {
    const { entries } = navigation([], { files: 0, media: 0, code: 0, docs: 0 }, git);
    assert.equal(entries.some(entry => entry.view === 'git'), git);
  }
});

const emptyQueues = { assets: 0, docs: 0, review: 0, total: 0 };
const judgeProps = {
  meta: baseMeta, taxonomy: baseTaxonomy, batch: null, batchError: '', canUndo: false, undone: null,
  retry: () => {}, undoBatch: async () => {},
  review: { counts: emptyQueues, failed: false },
};

test('overview shows one pending stack and a single scale action until progress replaces both', async () => {
  const taxonomy: Taxonomy = { ...baseTaxonomy, unjudged_previews: {
    asset_counts: { image: 25 },
    assets: [{ path: 'art/card.png', kind: 'image', mtime: '1' }],
    docs: [{ path: 'docs/rules.md', title: '規則', excerpt: '內容' }],
  }, counts: {
    assets: { ...baseTaxonomy.counts.assets, total: 25, none: 25, unjudged: 25, disputed: 0, suggested: 0 },
    docs: { ...baseTaxonomy.counts.docs, total: 8, none: 8, unjudged: 8, disputed: 0, suggested: 0 },
  } };
  await render(createElement(JudgingModule, { ...judgeProps, taxonomy }));
  assert.equal(mount.querySelector('h2')?.textContent, '分類與審閱');
  assert.ok(mount.querySelector('h2 .lucide-scale'));
  assert.ok(mount.querySelector('.ov-flow .ov-judge-cta .lucide-scale'));
  const inputs = mount.querySelectorAll('.ov-flow button.ov-flow-input');
  assert.deepEqual(Array.from(inputs, input => input.textContent), ['33']);
  assert.ok(inputs[0].querySelector('.lucide-image'));
  assert.match(inputs[0].getAttribute('aria-label')!, /未分類檔案.*33/);
  assert.equal(mount.textContent?.match(/33/g)?.length, 1);
  assert.equal(mount.querySelectorAll('.ov-judge-cta').length, 1);
  assert.equal(mount.querySelector('.ov-judge-cta')?.textContent, '交給 AI 分類');
  assert.equal(mount.querySelector('.ov-flow img, .ov-flow a'), null);
  await render(createElement(JudgingModule, { ...judgeProps, taxonomy, batch: makeBatch({ state: 'running' }) }));
  assert.ok(mount.querySelector('.ov-flow progress'));
  assert.equal(mount.querySelector('.ov-flow-input'), null);
  assert.equal(mount.querySelector('.ov-judge-cta'), null);
});

test('stack cover follows full kind counts, not the first sample or the combined media count', async () => {
  for (const [dominant, icon] of [['image', 'image'], ['audio', 'music'], ['model', 'box'], ['video', 'film'], ['doc', 'file-text']]) {
    const taxonomy: Taxonomy = { ...baseTaxonomy, unjudged_previews: {
      asset_counts: { image: 3, model: 3, audio: 3, video: 3, ...(dominant === 'doc' ? {} : { [dominant]: 8 }) },
      assets: [{ path: 'art/a.png', kind: 'image', mtime: '1' }],
      docs: [{ path: 'guide.md', title: '說明', excerpt: '' }],
    }, counts: {
      assets: { ...baseTaxonomy.counts.assets, unjudged: dominant === 'doc' ? 12 : 17 },
      docs: { ...baseTaxonomy.counts.docs, unjudged: dominant === 'doc' ? 8 : 3 },
    } };
    await render(createElement(JudgingModule, { ...judgeProps, taxonomy }));
    assert.equal(mount.querySelector('.ov-flow-input')?.textContent, '20');
    assert.ok(mount.querySelector(`.ov-flow-input .lucide-${icon}`));
  }
});

test('one inspection reveals bounded links for each populated kind without starting AI, even with manual work', async t => {
  const plan = t.mock.method(apiMod.api, 'planJudge', async () => makePlan());
  const taxonomy: Taxonomy = { ...baseTaxonomy, unjudged_previews: {
    asset_counts: { image: 0, audio: 16, model: 2, video: 3 },
    assets: [
      { path: 'buoy.glb', kind: 'model', mtime: '1' },
      { path: 'clip.mp4', kind: 'video', mtime: '1' },
      ...Array.from({ length: 5 }, (_, i) => ({ path: `sounds/track ${i}.ogg`, kind: 'audio' as const, mtime: '1' })),
    ],
    docs: [{ path: 'guide.md', title: '使用說明', excerpt: '開始工作' }],
  }, counts: { ...baseTaxonomy.counts, assets: { ...baseTaxonomy.counts.assets, unjudged: 21 } } };
  await render(createElement(JudgingModule, { ...judgeProps, taxonomy }));
  const trigger = mount.querySelector('button.ov-flow-input') as unknown as HTMLButtonElement;
  const links = () => Array.from(mount.querySelectorAll('.ov-samples a'), a => a.getAttribute('href'));
  t.mock.method(trigger, 'getClientRects', () => [trigger.getBoundingClientRect()]);
  assert.equal(trigger.textContent, '22');
  assert.equal(mount.textContent?.match(/22/g)?.length, 1);
  await act(async () => { trigger.click(); });
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(Array.from(mount.querySelectorAll('.ov-sample-group'), group =>
    [group.getAttribute('data-kind'), group.querySelector('.ov-sample-count')?.textContent, group.querySelectorAll('a').length]),
    [['audio', '16', 4], ['video', '3', 1], ['model', '2', 1], ['doc', '1', 1]]);
  assert.equal(decodeURIComponent(links()[0]!), '#/assets?path=sounds/track+0.ogg&preview=1');
  assert.deepEqual(links().slice(4), ['#/assets?path=clip.mp4&preview=1', '#/assets?path=buoy.glb&preview=1', '#/docs?path=guide.md']);
  assert.equal(mount.querySelector('[data-kind=video] a')?.textContent, 'clip.mp4');
  assert.match(mount.querySelector('.ov-sample-docs a')!.textContent!, /使用說明開始工作/);
  await act(async () => { win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' })); });
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(links().length, 0);
  assert.equal(plan.mock.callCount(), 0);
});

test('very large stacks retain the exact number during inspection and expose it to screen readers', async t => {
  const taxonomy: Taxonomy = { ...baseTaxonomy, unjudged_previews: {
    asset_counts: { audio: 123456 }, assets: [{ path: 'track.wav', kind: 'audio', mtime: '1' }],
    docs: [{ path: 'guide.md', title: '說明', excerpt: '' }],
  }, counts: { ...baseTaxonomy.counts, assets: { ...baseTaxonomy.counts.assets, unjudged: 123456 } } };
  await render(createElement(JudgingModule, { ...judgeProps, taxonomy }));
  const trigger = mount.querySelector('button.ov-flow-input') as unknown as HTMLButtonElement;
  t.mock.method(trigger, 'getClientRects', () => [trigger.getBoundingClientRect()]);
  assert.match(trigger.getAttribute('aria-label')!, /123,457/);
  assert.ok(trigger.textContent!.length <= 6);
  await act(async () => { trigger.click(); });
  assert.match(mount.querySelector('.ov-samples')!.textContent!, /123,457/);
});

test('older snapshots with no media breakdown use a neutral cover and retain the true total', async () => {
  const taxonomy: Taxonomy = { ...baseTaxonomy, unjudged_previews: {
    assets: [{ path: 'art/card.png', kind: 'image', mtime: '1' }], docs: [],
  } };
  await render(createElement(JudgingModule, { ...judgeProps, taxonomy }));
  assert.ok(mount.querySelector('.ov-flow-input .lucide-files'));
  assert.equal(mount.querySelector('.ov-flow-input')?.textContent, '4');
});

test('empty and ineligible queues never expose a false action', async () => {
  const meta = { ...baseMeta, judging: { ...baseMeta.judging, draft_taxonomy: false } };
  const taxonomy = { ...baseTaxonomy, docs: [] };
  await render(createElement(JudgingModule, { ...judgeProps, meta, taxonomy }));
  assert.equal(mount.querySelector('.ov-judge-cta')?.textContent, '交給 AI 分類 · 3');
  await render(createElement(JudgingModule, { ...judgeProps, meta, taxonomy: { ...taxonomy, assets: [] } }));
  assert.equal(mount.querySelector('.ov-judge-cta, button.ov-flow-input'), null);
  const empty = { ...baseTaxonomy.counts.assets, unjudged: 0, disputed: 0 };
  await render(createElement(JudgingModule, { ...judgeProps, taxonomy: { ...taxonomy, counts: { assets: empty, docs: empty } } }));
  assert.equal(mount.querySelector('.ov-flow'), null);
  assert.match(mount.textContent!, /無未分類檔案/);
});

test('review rows link directly to nonempty queues and remain available without AI', async () => {
  const review = { counts: { ...emptyQueues, docs: 1, review: 2, total: 3 }, failed: false };
  const expectQueues = (...queues: string[]) => {
    const links = mount.querySelectorAll('a');
    assert.deepEqual(Array.from(links, link => link.getAttribute('href')?.split('queue=')[1]), queues);
  };
  await render(createElement(JudgingModule, { ...judgeProps, review }));
  expectQueues('disputes', 'docs', 'review');
  assert.ok(mount.querySelector('[data-manual] .ov-judge-cta'));
  for (const counts of [review.counts, emptyQueues]) {
    await render(createElement(InboxModule, { counts, failed: false }));
    if (counts.total) expectQueues('docs', 'review');
    else expectQueues();
  }
  assert.equal(mount.childElementCount, 0);
});

test('JudgingModule uses native indeterminate progress for organizing/applying/cancelling, hides CTA while active, and distinguishes two-stage undo', async () => {
  for (const state of ['organizing', 'applying', 'cancelling'] as const) {
    await render(createElement(JudgingModule, {
      review: judgeProps.review,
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
    assert.doesNotMatch(mount.textContent ?? '', /上限|已花|US\$|最多/);
    if (state === 'organizing') {
      assert.match(mount.textContent ?? '', /共 10 個檔案/);
      assert.doesNotMatch(mount.textContent ?? '', /已放入 0/);
      assert.equal(mount.querySelector('.ov-judge-meta')?.textContent?.trim(), '共 10 個檔案');
    }
  }

  await render(createElement(JudgingModule, {
    review: judgeProps.review,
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
  assert.equal(mount.querySelector('.ov-judge-meta')?.textContent?.trim(), '4／10 · 已放入 6 · 待決定 4');
  assert.doesNotMatch(mount.textContent ?? '', /上限|已花|US\$|最多/);

  const undoCalls: string[] = [];
  const doneBatch = makeBatch({ state: 'done', placed: 6, disputed: 4, undoable: true });
  await render(createElement(JudgingModule, {
    review: judgeProps.review,
    meta: baseMeta, taxonomy: baseTaxonomy, batch: doneBatch, batchError: '',
    canUndo: true, undone: null, retry: () => {}, undoBatch: async b => { undoCalls.push(b.id); },
  }));
  const firstUndo = [...mount.querySelectorAll('button')].find(b => b.textContent === '復原放入');
  assert.ok(firstUndo);
  await act(async () => { (firstUndo as unknown as HTMLButtonElement).click(); });
  assert.deepEqual(undoCalls, ['batch-1']);

  await render(createElement(JudgingModule, {
    review: judgeProps.review,
    meta: baseMeta, taxonomy: baseTaxonomy, batch: doneBatch, batchError: '',
    canUndo: true, undone: 'batch-1', retry: () => {}, undoBatch: async b => { undoCalls.push(b.id); },
  }));
  assert.match(mount.textContent ?? '', /已收回放好的檔案/);
  const secondUndo = [...mount.querySelectorAll('button')].find(b => b.textContent === '刪除自動建立的資料夾');
  assert.ok(secondUndo);
  await act(async () => { (secondUndo as unknown as HTMLButtonElement).click(); });
  assert.deepEqual(undoCalls, ['batch-1', 'batch-1']);

  await render(createElement(JudgingModule, {
    review: judgeProps.review,
    meta: baseMeta, taxonomy: baseTaxonomy, batch: makeBatch({ undoable: false }), batchError: '',
    canUndo: false, undone: 'batch-1', retry: () => {}, undoBatch: async () => {},
  }));
  assert.match(mount.textContent ?? '', /已刪除自動建立的資料夾/);
  assert.equal([...mount.querySelectorAll('button')].some(b => b.textContent?.includes('復原') || b.textContent?.includes('刪除自動建立')), false);
});

test('JudgingModule starts a paid plan in one click, disables duplicate starts, and refreshes', async t => {
  const plans: JudgePlanInput[] = [];
  const starts: JudgeBatchInput[] = [];
  const { promise: pending, resolve: finishPlan } = Promise.withResolvers<JudgePlan>();
  let refreshes = 0;
  t.mock.method(apiMod.api, 'planJudge', async input => { plans.push(input); return pending; });
  t.mock.method(apiMod.api, 'startJudgeBatch', async input => { starts.push(input); return makeBatch({ state: 'running', finished: null }); });

  await render(createElement(JudgingModule, {
    review: judgeProps.review,
    meta: baseMeta, taxonomy: baseTaxonomy, batch: null, batchError: '',
    canUndo: false, undone: null, retry: () => { refreshes++; }, undoBatch: async () => {},
  }));
  const button = mount.querySelector('.ov-judge-cta') as unknown as HTMLButtonElement;
  assert.equal(button.textContent, '交給 AI 分類');
  await act(async () => { button.click(); await setImmediate(); });
  assert.equal(button.disabled, true);
  assert.equal(button.getAttribute('aria-busy'), 'true');
  assert.equal(doc.body.querySelector('dialog'), null);
  await act(async () => { button.click(); });
  assert.deepEqual(plans, [{ work: 'classify', kinds: ['assets', 'docs'] }]);
  assert.deepEqual(starts, []);
  await act(async () => { finishPlan(makePlan()); await pending; });
  await flush();
  assert.deepEqual(starts, [{ token: 'plan-1', allow_paid: true }]);
  assert.equal(refreshes, 1);
  assert.equal(button.disabled, false);
  assert.doesNotMatch(mount.textContent ?? '', /上限|已花|US\$|最多/);
});

test('JudgingModule replans once after a start conflict and uses the new plan', async t => {
  const trace: unknown[] = [];
  let attempts = 0;
  let refreshes = 0;
  t.mock.method(apiMod.api, 'planJudge', async input => {
    trace.push(['plan', input]);
    return attempts === 0 ? makePlan() : makePlan({ token: 'plan-2', free_models: ['Flash'], paid: null });
  });
  t.mock.method(apiMod.api, 'startJudgeBatch', async input => {
    trace.push(['start', input]);
    if (attempts++ === 0) throw new apiMod.RequestError(409, 'conflict', 'stale');
    return makeBatch({ state: 'running', finished: null });
  });
  await render(createElement(JudgingModule, {
    review: judgeProps.review,
    meta: baseMeta, taxonomy: baseTaxonomy, batch: null, batchError: '',
    canUndo: false, undone: null, retry: () => { refreshes++; }, undoBatch: async () => {},
  }));
  await act(async () => { (mount.querySelector('.ov-judge-cta') as unknown as HTMLButtonElement).click(); });
  await flush();
  assert.deepEqual(trace, [
    ['plan', { work: 'classify', kinds: ['assets', 'docs'] }],
    ['start', { token: 'plan-1', allow_paid: true }],
    ['plan', { work: 'classify', kinds: ['assets', 'docs'] }],
    ['start', { token: 'plan-2', allow_paid: false }],
  ]);
  assert.equal(refreshes, 1);
  assert.equal(mount.querySelector('.judge-warning'), null);
  assert.equal(doc.body.querySelector('dialog'), null);
});

test('JudgingModule reports a second conflict without retrying again', async t => {
  let plans = 0;
  let starts = 0;
  let refreshes = 0;
  t.mock.method(apiMod.api, 'planJudge', async () => { plans++; return makePlan(); });
  t.mock.method(apiMod.api, 'startJudgeBatch', async () => {
    starts++;
    throw new apiMod.RequestError(409, 'conflict', 'stale');
  });
  await render(createElement(JudgingModule, {
    review: judgeProps.review,
    meta: baseMeta, taxonomy: baseTaxonomy, batch: null, batchError: '',
    canUndo: false, undone: null, retry: () => { refreshes++; }, undoBatch: async () => {},
  }));
  const button = mount.querySelector('.ov-judge-cta') as unknown as HTMLButtonElement;
  await act(async () => { button.click(); });
  await flush();
  assert.equal(plans, 2);
  assert.equal(starts, 2);
  assert.equal(refreshes, 0);
  assert.equal(button.disabled, false);
  assert.match(mount.querySelector('.judge-warning')?.textContent ?? '', /資料已在別處變更/);
});

test('JudgingModule shows the model settings link when no model is available', async t => {
  let starts = 0;
  t.mock.method(apiMod.api, 'planJudge', async () => makePlan({ free_models: [], paid: null }));
  t.mock.method(apiMod.api, 'startJudgeBatch', async () => { starts++; return makeBatch(); });
  await render(createElement(JudgingModule, {
    review: judgeProps.review,
    meta: baseMeta, taxonomy: baseTaxonomy, batch: null, batchError: '',
    canUndo: false, undone: null, retry: () => {}, undoBatch: async () => {},
  }));
  await act(async () => { (mount.querySelector('.ov-judge-cta') as unknown as HTMLButtonElement).click(); });
  await flush();
  const warning = mount.querySelector('.judge-warning');
  assert.match(warning?.textContent ?? '', /沒有可用的模型。/);
  assert.equal(warning?.querySelector('a')?.getAttribute('href'), '#/settings?section=models');
  assert.match(warning?.querySelector('a')?.textContent ?? '', /調整模型/);
  assert.equal(starts, 0);
  assert.equal(doc.body.querySelector('dialog'), null);
});

test('JudgingModule skips empty plans and refreshes without showing a model error', async t => {
  let starts = 0;
  let refreshes = 0;
  t.mock.method(apiMod.api, 'planJudge', async () => makePlan({ items: { assets: 0, docs: 0 }, free_models: [], paid: null }));
  t.mock.method(apiMod.api, 'startJudgeBatch', async () => { starts++; return makeBatch(); });
  await render(createElement(JudgingModule, {
    review: judgeProps.review,
    meta: baseMeta, taxonomy: baseTaxonomy, batch: null, batchError: '',
    canUndo: false, undone: null, retry: () => { refreshes++; }, undoBatch: async () => {},
  }));
  await act(async () => { (mount.querySelector('.ov-judge-cta') as unknown as HTMLButtonElement).click(); });
  await flush();
  assert.equal(starts, 0);
  assert.equal(refreshes, 1);
  assert.equal(mount.querySelector('.judge-warning'), null);
});

test('JudgingModule displays planning failures without retrying them', async t => {
  let plans = 0;
  let starts = 0;
  t.mock.method(apiMod.api, 'planJudge', async () => {
    plans++;
    throw new apiMod.RequestError(409, 'conflict', 'stale');
  });
  t.mock.method(apiMod.api, 'startJudgeBatch', async () => { starts++; return makeBatch(); });
  await render(createElement(JudgingModule, {
    review: judgeProps.review,
    meta: baseMeta, taxonomy: baseTaxonomy, batch: null, batchError: '',
    canUndo: false, undone: null, retry: () => {}, undoBatch: async () => {},
  }));
  const button = mount.querySelector('.ov-judge-cta') as unknown as HTMLButtonElement;
  await act(async () => { button.click(); });
  await flush();
  assert.equal(plans, 1);
  assert.equal(starts, 0);
  assert.equal(button.disabled, false);
  assert.match(mount.querySelector('.judge-warning')?.textContent ?? '', /資料已在別處變更/);
});

test('JudgeEntryButton keeps the overview scale and label beside the separate decision queue', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json(null));
  await render(createElement(JudgeEntryButton, { meta: baseMeta, scope: 'assets', taxonomy: baseTaxonomy }));
  assert.ok(mount.querySelector('button.judge-entry-btn .lucide-scale'));
  assert.match(mount.textContent ?? '', /交給 AI 分類3/);
  assert.match(mount.textContent ?? '', /待決定2/);
});

test('JudgeEntryButton shows the vision-model error and clears it on another attempt', async t => {
  let plans = 0;
  let starts = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json(null));
  t.mock.method(apiMod.api, 'planJudge', async input => {
    assert.deepEqual(input, { work: 'classify', kinds: ['assets'] });
    plans++;
    if (plans === 1) return makePlan({ kinds: ['assets'], free_models: [], paid: null });
    throw new apiMod.RequestError(500, 'internal', 'failed');
  });
  t.mock.method(apiMod.api, 'startJudgeBatch', async () => { starts++; return makeBatch(); });
  await render(createElement(JudgeEntryButton, { meta: baseMeta, scope: 'assets', taxonomy: baseTaxonomy }));
  const button = mount.querySelector('button.judge-entry-btn') as unknown as HTMLButtonElement;
  await act(async () => { button.click(); });
  await flush();
  let warning = mount.querySelector('.judge-warning');
  assert.match(warning?.textContent ?? '', /沒有能讀圖片的模型。/);
  assert.equal(warning?.querySelector('a')?.getAttribute('href'), '#/settings?section=models');
  assert.match(warning?.querySelector('a')?.textContent ?? '', /調整模型/);
  await act(async () => { button.click(); });
  await flush();
  warning = mount.querySelector('.judge-warning');
  assert.match(warning?.textContent ?? '', /本機服務暫時無法處理/);
  assert.doesNotMatch(warning?.textContent ?? '', /沒有能讀圖片的模型/);
  assert.equal(starts, 0);
  assert.equal(doc.body.querySelector('dialog'), null);
});

test('JudgeEntryButton starts a free-only plan on one click and reloads the active batch', async t => {
  const trace: unknown[] = [];
  let current: JudgeBatch | null = null;
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/judge/batch') {
      reads++;
      return Response.json(current);
    }
    if (url === '/api/judge/plan') {
      trace.push(['plan', JSON.parse(String(init?.body))]);
      return Response.json(makePlan({ kinds: ['docs'], items: { assets: 0, docs: 1 }, free_models: ['Flash'], paid: null }));
    }
    if (url === '/api/judge/batches') {
      trace.push(['start', JSON.parse(String(init?.body))]);
      current = makeBatch({ state: 'paused', kinds: ['docs'], finished: null });
      return Response.json(current);
    }
    return Response.json(baseMeta);
  });
  await render(createElement(JudgeEntryButton, { meta: baseMeta, scope: 'docs', taxonomy: baseTaxonomy }));
  const readsBefore = reads;
  const button = mount.querySelector('button.judge-entry-btn') as unknown as HTMLButtonElement;
  assert.ok(button.querySelector('.lucide-scale'));
  assert.equal(button.textContent, '交給 AI 分類1');
  await act(async () => { button.click(); });
  await flush();
  assert.deepEqual(trace, [
    ['plan', { work: 'classify', kinds: ['docs'] }],
    ['start', { token: 'plan-1', allow_paid: false }],
  ]);
  assert.ok(reads > readsBefore);
  assert.match(mount.querySelector('.judge-entry-btn.is-active')?.textContent ?? '', /判讀已暫停/);
  assert.ok(mount.querySelector('.judge-entry-btn.is-active .lucide-scale'));
  assert.equal(mount.querySelector('.judge-entry-btn.is-active')?.getAttribute('href'), '#/overview');
  assert.doesNotMatch(mount.textContent ?? '', /上限|已花|US\$|最多/);
  assert.equal(doc.body.querySelector('dialog'), null);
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
  await render(createElement(DisputeReview, { meta: baseMeta, taxonomy: baseTaxonomy, page: 0, title: '待處理收件匣' }));

  assert.doesNotMatch(mount.textContent ?? '', /左邊意見|右邊意見|備援意見/);
  const cards = [...mount.querySelectorAll('.judge-dispute')];
  assert.equal(cards.length, 2);
  assert.doesNotMatch(cards[0].textContent ?? '', /把握度|理由/);
  assert.match(cards[1].textContent ?? '', /把握度68%/);

  assert.equal(mount.querySelector('.page-heading .page-collection')?.textContent, '2 筆待處理');
  assert.equal(mount.querySelector('.judge-dispute .primary'), null);
  const batchBtn = [...mount.querySelectorAll('.heading-tools button')].find(b => b.textContent?.includes('整批採用建議'));
  assert.equal(batchBtn?.textContent, '整批採用建議（2）');

  const firstCheckbox = cards[0].querySelector('input[type="checkbox"]') as unknown as HTMLInputElement;
  await act(async () => { firstCheckbox.click(); });
  await flush();
  assert.match(mount.textContent ?? '', /所選項目無模型建議/);
  const selectedBtn = [...mount.querySelectorAll('.heading-tools button')].find(b => b.textContent?.includes('採用所選建議')) as unknown as HTMLButtonElement;
  assert.equal(selectedBtn.textContent, '採用所選建議（0）');
  assert.equal(selectedBtn.disabled, true);

  await act(async () => { firstCheckbox.click(); });
  await flush();
  const batchAgain = [...mount.querySelectorAll('.heading-tools button')].find(b => b.textContent === '整批採用建議（2）') as unknown as HTMLButtonElement;
  await act(async () => { batchAgain.click(); });
  await flush();
  assert.match(mount.textContent ?? '', /已分類 1 個檔案，略過 1 個。/);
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

  await render(createElement(DisputeReview, { meta: { ...baseMeta, read_only: true, catalog_writable: false }, taxonomy: baseTaxonomy, page: 0, title: '待處理收件匣' }));
  assert.match(mount.textContent ?? '', /唯讀模式/);
});

test('DisputeReview accepts every eligible dispute across server pages and undoes the batch once', async t => {
  const rows: JudgeDisputes['items'] = Array.from({ length: 513 }, (_, index) => ({
    kind: 'docs',
    path: `docs/${String(index).padStart(4, '0')}.md`,
    title: `File ${index}`,
    sha256: `sha-${index}`,
    first: { category: index < 12 ? null : 'spec', label: null, confidence: 0.8, reason: '', model: 'Flash' },
    second: null,
  }));
  const requests: Array<{ limit: number; offset: number }> = [];
  const writes: unknown[] = [];
  let undoCalls = 0;
  t.mock.method(globalThis, 'fetch', async (raw: string, init?: RequestInit) => {
    const url = new URL(raw, 'http://127.0.0.1');
    if (url.pathname === '/api/catalog/planned') return Response.json({ revision: 'rev-all-1', items: [] });
    if (url.pathname === '/api/judge/disputes/resolve') {
      writes.push(JSON.parse(String(init?.body)));
      return Response.json({ revision: 'rev-all-2', item: { placed: 501 } });
    }
    if (url.pathname === '/api/judge/disputes') {
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      requests.push({ limit, offset });
      return Response.json({ total: rows.length, items: rows.slice(offset, offset + limit) });
    }
    if (url.pathname === '/api/undo') {
      undoCalls++;
      return Response.json({ revision: 'rev-all-1', files: false });
    }
    if (url.pathname === '/api/docs') return Response.json({ docs: [] });
    return Response.json({});
  });
  await apiMod.api.planned();
  await render(createElement(DisputeReview, { meta: baseMeta, taxonomy: baseTaxonomy, page: 0, title: '待處理收件匣' }));
  const button = [...mount.querySelectorAll('.heading-tools button')].find(node => node.textContent === '整批採用建議（513）') as unknown as HTMLButtonElement;
  assert.ok(button);
  await act(async () => { button.click(); });
  await flush();
  assert.deepEqual(requests.filter(request => request.limit === 500), [{ limit: 500, offset: 0 }, { limit: 500, offset: 500 }]);
  assert.deepEqual(writes, [{ items: rows.slice(12).map(({ kind, path, sha256 }) => ({ kind, path, sha256, category: 'spec' })) }]);
  assert.match(mount.textContent ?? '', /已分類 501 個檔案，略過 12 個。/);
  const undo = [...mount.querySelectorAll('button')].find(node => node.textContent?.includes('復原')) as unknown as HTMLButtonElement;
  assert.ok(undo);
  await act(async () => { undo.click(); });
  await flush();
  assert.equal(undoCalls, 1);
});
