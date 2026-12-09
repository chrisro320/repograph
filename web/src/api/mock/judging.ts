import type { AssetMeta, ClassifyScope, DocMeta, DraftNode, JudgeAnswer, JudgeBatch, JudgeDispute, JudgePlan, JudgePlanInput, SecondOpinion, Suggestion, TaxonomyDraft } from '@contract';
import { assetMeta, docMeta } from '../../../mock/catalog';
import { docs } from '../../../mock/snapshot/documents';
import { RequestError } from '../client';
import type { Client } from '../client';
import { authorize, changed, docEntries, entries, revision } from './catalog';
import { contentHash, secondOpinion } from './content';
import { assets, missing, nodes, rasterCover } from './files';
import { requireWritable, waitForScan } from './jobs';
import { comparePath } from './order';
import { judgeFeatures } from './plugins';
import { judgeDemo, scenario } from './scenario';
import { setOf } from './setFacts';
import { assetRuleCategory, classified, currentAssetNodes, currentDocNodes, knownCategory, needsDecision, replaceAssetNodes, replaceDocNodes } from './taxonomy';
import { runUndoable } from './undo';

const free = '示範 Flash 免費版';
const paid = '示範 Pro 付費版';
const unitPrice = 0.003;
const kinds: ClassifyScope[] = ['assets', 'docs'];
const documents = new Map(docs.map(doc => [doc.path, doc]));
const treeFor = (kind: ClassifyScope) => kind === 'assets' ? currentAssetNodes() : currentDocNodes();
const treeSignature = (kind: ClassifyScope) => JSON.stringify(treeFor(kind));
const parentOf = (id: string) => id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : null;
const now = () => new Date().toISOString();
const conflict = (message: string): never => { throw new RequestError(409, 'conflict', message); };
const invalid = (message: string): never => { throw new RequestError(400, 'bad_request', message); };
function requireJudge() {
  if (!judgeDemo || !judgeFeatures().classify) throw new RequestError(501, 'bad_request', '沒有支援這項工作的判讀外掛。');
}

interface WorkItem { kind: ClassifyScope; path: string; sha256: string }
interface MockFile extends WorkItem {
  title: string;
  meta: AssetMeta | DocMeta | undefined;
  category: string | null;
  category_unknown: boolean;
  suggestion: Suggestion | null;
}

function file(kind: ClassifyScope, path: string): MockFile | null {
  const node = nodes.get(path), sha256 = contentHash(path);
  if (!node || (kind === 'assets' && node.noise) || !sha256) return null;
  const asset = kind === 'assets' ? assets.get(path) : undefined;
  const doc = kind === 'docs' ? documents.get(path) : undefined;
  if (!asset && !doc) return null;
  const set = asset && setOf(path);
  const meta = (kind === 'assets' ? entries : docEntries).get(path);
  const classification = classified(kind, path, asset ? assetRuleCategory(path, asset.category) : doc?.category ?? null, meta,
    set?.state === 'confirmed' ? set.category : null);
  return { kind, path, title: doc?.title ?? node.name, sha256, meta, ...classification };
}

function inventory(kind: ClassifyScope) {
  return [...(kind === 'assets' ? assets : documents).keys()].flatMap(path => {
    const item = file(kind, path);
    return item ? [item] : [];
  }).sort((a, b) => comparePath(a.path, b.path));
}

const unjudged = (item: MockFile) => (!item.category || item.category_unknown) && !item.suggestion;
function selected({ work, kinds: scopes }: JudgePlanInput) {
  const items: Record<ClassifyScope, MockFile[]> = { assets: [], docs: [] };
  for (const kind of scopes) {
    const files = inventory(kind);
    items[kind] = work === 'classify' ? files.filter(unjudged) : kind === 'assets'
      ? files.filter(({ path }) => rasterCover(path)).slice(0, 40) : files.slice(0, 80);
  }
  return items;
}

const plans = new Map<string, { plan: JudgePlan; expires: number; basis: string }>();
function startPlan(input: { token: string; allow_paid: boolean }, work: JudgePlanInput['work']) {
  requireWritable();
  requireJudge();
  const saved = plans.get(input.token);
  if (!saved || saved.expires <= Date.now() || saved.plan.work !== work) return conflict('確認已逾時，請重新估算。');
  const { plan } = saved;
  const items = selected(plan);
  if (kinds.some(kind => items[kind].length !== plan.items[kind]) || saved.basis !== plan.kinds.map(treeSignature).join()) return conflict('檔案或分類樹已變更，請重新估算。');
  plans.delete(input.token);
  return { plan, items, cap: input.allow_paid ? plan.paid?.max_usd ?? null : null };
}

interface Judged extends WorkItem { first: JudgeAnswer; second: JudgeAnswer | null; agreed: boolean }
interface BatchRun { view: JudgeBatch; files: WorkItem[]; results: Judged[]; tick: number; pause: boolean; receipt?: string }
let batch: BatchRun | null = null;
let draft: { view: TaxonomyDraft; readyAt: number; basis: string; nodes: DraftNode[]; beforeAdopt?: string } | null = null;
const active = (view?: JudgeBatch) => view && !view.finished;

function put(item: WorkItem, patch: Partial<AssetMeta & DocMeta>) {
  const next = { sha256: item.sha256, updated_at: now(), ...patch };
  if (item.kind === 'assets') entries.set(item.path, { ...(entries.get(item.path) ?? assetMeta()), ...next });
  else docEntries.set(item.path, { ...(docEntries.get(item.path) ?? docMeta()), ...next });
  if (patch.second_opinion === undefined) delete (item.kind === 'assets' ? entries : docEntries).get(item.path)!.second_opinion;
}

function finish(run: BatchRun, cancelled: boolean) {
  const { view } = run;
  const applicable = run.results.filter(result => {
    const current = file(result.kind, result.path);
    return current && current.sha256 === result.sha256 && unjudged(current) &&
      [result.first.category, result.second?.category].every(category => !category || knownCategory(result.kind, category));
  });
  view.skipped = run.results.length - applicable.length;
  if (applicable.length) runUndoable(() => {
    for (const result of applicable) {
      const { first, second, agreed, sha256 } = result;
      const at = now();
      const suggestion: Suggestion = { category: first.category, confidence: first.confidence, reason: first.reason, model: first.model,
        sha256, by: '示範判讀', at, tags: [], maturity: null, needs_vision: false };
      const opinion: SecondOpinion | undefined = second ? {
        sha256, suggestion_at: at, category: second.category, provider: 'asset-judge', model: second.model,
        confidence: second.confidence, reason: second.reason, judged_at: at, ...(agreed ? { accepted_first: suggestion } : {}),
      } : undefined;
      put(result, { ...(agreed ? { category: first.category, category_source: 'agent' } as const : {}), suggestion: agreed ? null : suggestion, second_opinion: opinion });
      if (agreed) view.placed++;
    }
    run.receipt = changed();
  });
  view.state = cancelled ? 'cancelled' : 'done';
  view.finished = now();
}

export function advanceJudge() {
  const time = Date.now();
  if (draft && draft.view.state === 'running' && time >= draft.readyAt) {
    draft.view = { ...draft.view, state: 'ready', nodes: draft.nodes,
      reason: draft.view.kind === 'assets' ? '樣本可依使用情境拆分為場景、角色與介面素材，方便從用途找圖。' : '依讀者要找的資訊分成設計規格、製作手冊與決策記錄。', model: free };
  }
  if (!batch || time < batch.tick) return;
  const { view, files, results } = batch;
  if (view.state !== 'running' && view.state !== 'cancelling' && view.state !== 'applying') return;
  const cancelling = view.state === 'cancelling';
  if (view.state === 'applying') { finish(batch, view.done < view.total); return; }
  const step = Math.max(1, Math.ceil(files.length / 5));
  const end = Math.min(view.total, view.done + (cancelling ? 1 : step * (1 + Math.floor((time - batch.tick) / 850))));
  for (let i = view.done; i < end; i++) {
    const item = files[i];
    const tree = treeFor(item.kind);
    if (!tree.length || i % 7 === 2) { view.failed++; continue; }
    const base = tree[(i % 3 === 1 ? 1 : 0) % tree.length];
    const first = { category: base.id, label: base.label, confidence: 0.93, model: free, reason: '主要內容符合這個類別的用途。' };
    let second: JudgeAnswer | null = null;
    if (view.max_usd !== null && i % 4 !== 1 && view.cost_usd + unitPrice <= view.max_usd + 1e-8) {
      view.cost_usd = Math.round((view.cost_usd + unitPrice) * 1000) / 1000;
      const other = i % 4 === 0 ? base : tree.find(node => node.id !== base.id);
      second = { category: other?.id ?? null, label: other?.label ?? null, confidence: other?.id === base.id ? 0.9 : 0.74,
        model: paid, reason: other?.id === base.id ? '檔案的主題與用途都符合分類。' : '內容也包含其他用途，仍需要人工確認。' };
    }
    const agreed = second?.category === first.category && second.confidence >= 0.8;
    if (agreed) view.agreed++;
    else view.disputed++;
    results.push({ ...item, first, second, agreed });
  }
  view.done = end;
  batch.tick = time + 850;
  if (cancelling || end === view.total) {
    if (cancelling) finish(batch, true);
    else view.state = 'applying';
  } else if (batch.pause) {
    batch.pause = false;
    view.state = 'paused';
  }
}

function batchView() {
  if (!batch) return null;
  return { ...batch.view, undoable: batch.receipt !== undefined && batch.receipt === revision() };
}

function currentBatch(id: string) {
  requireJudge(); requireWritable(); advanceJudge();
  return batch?.view.id === id ? batch : missing(id);
}

function currentDraft(id: string) {
  requireJudge(); advanceJudge();
  return draft?.view.id === id && Date.now() - Date.parse(draft.view.created) < 3_600_000 ? draft : missing(id);
}

function draftNodes(kind: ClassifyScope, samples: { path: string; title: string }[]): DraftNode[] {
  const existing = treeFor(kind).map(({ id, label, note }) => ({ key: id, parent: parentOf(id), label, note, existing: id, examples: [] }));
  const labels = kind === 'assets' ? ['場景與道具', '角色與生物', '圖示與介面'] : ['設計規格', '製作手冊', '決策記錄'];
  const proposed = labels.map((label, i) => ({ key: `draft-${i}`, label, parent: null, note: `放入主要用途是「${label}」的檔案。`, existing: null,
    examples: samples.filter((_, index) => index % labels.length === i).slice(0, 4).map(({ path, title }) => ({ path, title })) }));
  return [...existing, ...proposed];
}

export const judgeMethods: Pick<Client, 'judgeBatch' | 'judgeDisputes' | 'taxonomyDraft' | 'planJudge' | 'startJudgeBatch' | 'cancelJudgeBatch' |
  'resumeJudgeBatch' | 'resolveDisputes' | 'startTaxonomyDraft' | 'discardTaxonomyDraft' | 'adoptTaxonomyDraft'> = {
  judgeBatch: async signal => { signal?.throwIfAborted(); requireJudge(); advanceJudge(); return batchView(); },
  judgeDisputes: async ({ kind, limit = 50, offset = 0 } = {}, signal) => {
    signal?.throwIfAborted(); requireJudge(); advanceJudge();
    const label = (scope: ClassifyScope, id: string | null) => treeFor(scope).find(node => node.id === id)?.label ?? null;
    const items: JudgeDispute[] = [];
    for (const scope of kind ? [kind] : kinds) for (const row of inventory(scope)) {
      const { suggestion } = row;
      if (!suggestion || !needsDecision(scope, row.path, row.category, row.meta)) continue;
      const second = secondOpinion(row.path, row.meta);
      items.push({ kind: scope, path: row.path, title: row.title, sha256: row.sha256,
        first: { category: suggestion.category, label: label(scope, suggestion.category), confidence: suggestion.confidence, reason: suggestion.reason, model: suggestion.model ?? suggestion.by },
        second: second ? { category: second.category, label: label(scope, second.category), confidence: second.confidence, reason: second.reason ?? '', model: second.model } : null });
    }
    items.sort((a, b) => comparePath(a.path, b.path));
    return { items: items.slice(offset, offset + limit), total: items.length };
  },
  taxonomyDraft: async (id, signal) => { signal?.throwIfAborted(); return currentDraft(id).view; },
  planJudge: async input => {
    await waitForScan(); requireWritable(); requireJudge(); advanceJudge();
    if (!input.kinds.length || new Set(input.kinds).size !== input.kinds.length || (input.work === 'draft' && input.kinds.length !== 1)) invalid('請選擇需要處理的檔案種類。');
    if (input.work === 'classify' && input.kinds.some(kind => !treeFor(kind).length)) invalid('請先建立分類。');
    const files = selected(input);
    const items = { assets: files.assets.length, docs: files.docs.length };
    const count = items.assets + items.docs;
    const token = crypto.randomUUID();
    if (scenario === 'judge-paid-only') await new Promise(resolve => setTimeout(resolve, 1800));
    const plan: JudgePlan = { ...input, token, items, distinct_free: false, free_models: scenario === 'judge-paid-only' && input.kinds.includes('assets') ? [] : [free], paid: { label: paid, max_usd: Math.round(count * unitPrice * 1000) / 1000 } };
    const time = Date.now();
    for (const [key, saved] of plans) if (saved.expires <= time) plans.delete(key);
    plans.set(token, { plan, expires: time + 600_000, basis: plan.kinds.map(treeSignature).join() });
    return plan;
  },
  startJudgeBatch: async input => {
    advanceJudge();
    if (active(batch?.view) || draft?.view.state === 'running') conflict('已有工作正在進行或暫停。');
    const { plan, items, cap } = startPlan(input, 'classify');
    const files = [...items.assets, ...items.docs].map(({ kind, path, sha256 }) => ({ kind, path, sha256 }));
    const view: JudgeBatch = { id: crypto.randomUUID(), state: 'running', kinds: plan.kinds, total: files.length, done: 0,
      agreed: 0, disputed: 0, failed: 0, skipped: 0, placed: 0, cost_usd: 0, max_usd: cap, started: now(), finished: null, error: null, undoable: false };
    batch = { view, files, results: [], tick: Date.now() + 850, pause: !batch && scenario === 'judge-paused' };
    return batchView()!;
  },
  cancelJudgeBatch: async id => {
    const run = currentBatch(id);
    if (run.view.state === 'paused') finish(run, true);
    else if (run.view.state === 'running') { run.view.state = 'cancelling'; run.tick = Date.now() + 400; }
    else conflict('這批判讀無法取消。');
    return batchView()!;
  },
  resumeJudgeBatch: async id => {
    const run = currentBatch(id);
    if (run.view.state !== 'paused') conflict('這批判讀並未暫停。');
    run.view.state = 'running'; run.tick = Date.now() + 850;
    return batchView()!;
  },
  resolveDisputes: async ({ items }, match) => {
    requireJudge();
    const failure = authorize(match);
    if (failure) return failure;
    for (const item of items) {
      const current = file(item.kind, item.path);
      if (!current || current.sha256 !== item.sha256 || !needsDecision(item.kind, item.path, current.category, current.meta)) conflict('檔案或判讀建議已有變更，請重新確認。');
      if (!knownCategory(item.kind, item.category)) invalid('找不到選取的類別。');
    }
    return runUndoable(() => {
      for (const item of items) put(item, { category: item.category, category_source: 'human', suggestion: null });
      return { revision: items.length ? changed() : revision(), item: { placed: items.length } };
    });
  },
  startTaxonomyDraft: async input => {
    advanceJudge();
    if (active(batch?.view)) conflict('請先結束整批判讀。');
    const { plan, items } = startPlan(input, 'draft');
    const kind = plan.kinds[0];
    const view: TaxonomyDraft = { id: crypto.randomUUID(), kind, state: 'running', nodes: [], reason: '', model: null,
      cost_usd: 0, samples: items[kind].length, error: null, created: now() };
    draft = { view, readyAt: Date.now() + 1750, basis: treeSignature(kind), nodes: draftNodes(kind, items[kind]) };
    return view;
  },
  discardTaxonomyDraft: async id => { requireWritable(); currentDraft(id); draft = null; return { id }; },
  adoptTaxonomyDraft: async (id, { nodes }, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    const ready = currentDraft(id);
    const { kind } = ready.view;
    if (ready.view.state !== 'ready' || treeSignature(kind) !== ready.basis) conflict('分類草稿尚未備妥，或分類樹已變更。');
    const before = revision();
    if (ready.beforeAdopt !== undefined && ready.beforeAdopt !== before) conflict('草稿已採用；請先復原上一次採用。');
    const existing = treeFor(kind), next = [...existing], ids = new Set(existing.map(row => row.id));
    const keys = new Map<string, string>();
    for (const node of nodes) {
      const label = node.label.trim();
      if (!label || keys.has(node.key) || (node.parent !== null && !keys.has(node.parent))) invalid('類別名稱、識別碼或上層類別無效。');
      const parent = node.parent === null ? null : keys.get(node.parent)!;
      if (node.existing !== null) {
        const previous = existing.find(row => row.id === node.existing);
        if (!previous || node.key !== node.existing || label !== previous.label || node.note !== previous.note || parentOf(previous.id) !== parent) invalid('既有類別不可修改。');
        keys.set(node.key, node.existing);
      } else {
        const base = label.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'cat';
        const prefix = parent === null ? '' : `${parent}/`;
        let id = prefix + base;
        for (let suffix = 2; ids.has(id); suffix++) id = `${prefix}${base}-${suffix}`;
        ids.add(id); keys.set(node.key, id);
        next.push({ id, label, note: node.note.trim() });
      }
    }
    if (existing.some(row => keys.get(row.id) !== row.id)) invalid('草稿必須保留既有類別。');
    return runUndoable(() => {
      (kind === 'assets' ? replaceAssetNodes : replaceDocNodes)(next);
      if (next.length > existing.length) ready.beforeAdopt = before;
      return { revision: next.length > existing.length ? changed() : revision(), item: { created: next.length - existing.length } };
    });
  },
};
