import type { AssetMeta, ClassifyScope, DocMeta, JudgeAnswer, JudgeBatch, JudgeBatchInput, JudgeDispute, JudgePlan, JudgePlanInput, Suggestion } from '@contract';
import { assetMeta, docMeta } from '../../../mock/catalog';
import { docs } from '../../../mock/snapshot/documents';
import { RequestError } from '../client';
import type { Client } from '../client';
import { authorize, changed, docEntries, entries, revision } from './catalog';
import { contentHash, secondOpinion } from './content';
import { assets, missing, nodes } from './files';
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
function selected({ kinds: scopes }: JudgePlanInput) {
  const items: Record<ClassifyScope, MockFile[]> = { assets: [], docs: [] };
  for (const kind of scopes) items[kind] = inventory(kind).filter(unjudged);
  return items;
}

const plans = new Map<string, { plan: JudgePlan; expires: number; basis: string }>();
function startPlan(input: JudgeBatchInput) {
  requireWritable();
  requireJudge();
  const saved = plans.get(input.token);
  if (!saved || saved.expires <= Date.now()) return conflict('確認已逾時，請重新估算。');
  const { plan } = saved;
  const items = selected(plan);
  if (kinds.some(kind => items[kind].length !== plan.items[kind]) || saved.basis !== plan.kinds.map(treeSignature).join()) return conflict('檔案或分類樹已變更，請重新估算。');
  if (!plan.free_models.length && !input.allow_paid) invalid('請先同意使用付費模型。');
  plans.delete(input.token);
  return { plan, items, cap: input.allow_paid ? plan.paid?.max_usd ?? null : null };
}

interface Judged extends WorkItem { answer: JudgeAnswer }
interface BatchRun {
  view: JudgeBatch;
  files: WorkItem[];
  results: Judged[];
  tick: number;
  pause: boolean;
  bootstrap: ClassifyScope[];
  paidOnly: boolean;
  bootstrapReceipt?: string;
  receipt?: string;
}
let batch: BatchRun | null = null;
const active = (view?: JudgeBatch) => view && !view.finished;

function put(item: WorkItem, patch: Partial<AssetMeta & DocMeta>) {
  const next = { sha256: item.sha256, updated_at: now(), ...patch };
  if (item.kind === 'assets') entries.set(item.path, { ...(entries.get(item.path) ?? assetMeta()), ...next });
  else docEntries.set(item.path, { ...(docEntries.get(item.path) ?? docMeta()), ...next });
  if (patch.second_opinion === undefined) delete (item.kind === 'assets' ? entries : docEntries).get(item.path)!.second_opinion;
}

function organize(run: BatchRun) {
  const pending = run.bootstrap.filter(kind => !treeFor(kind).length);
  run.bootstrap = [];
  if (!pending.length) return;
  runUndoable(() => {
    for (const kind of pending) {
      const labels = kind === 'assets' ? ['場景與道具', '角色與生物', '圖示與介面'] : ['設計規格', '製作手冊', '決策記錄'];
      const replace = kind === 'assets' ? replaceAssetNodes : replaceDocNodes;
      replace(labels.map((label, i) => ({ id: i === 0 ? 'cat' : `cat-${i + 1}`, label, note: `放入主要用途是「${label}」的檔案。` })));
    }
    run.bootstrapReceipt = changed();
  });
  if (run.paidOnly) run.view.cost_usd = Math.round((run.view.cost_usd + unitPrice * pending.length) * 1000) / 1000;
}

function finish(run: BatchRun, cancelled: boolean) {
  const { view } = run;
  const applicable = run.results.filter(result => {
    const current = file(result.kind, result.path);
    return current && current.sha256 === result.sha256 && unjudged(current) &&
      (!result.answer.category || knownCategory(result.kind, result.answer.category));
  });
  view.skipped = run.results.length - applicable.length;
  if (applicable.length) runUndoable(() => {
    for (const result of applicable) {
      const { answer, sha256 } = result;
      if (answer.category && answer.confidence >= 0.8) {
        put(result, { category: answer.category, category_source: 'agent', suggestion: null });
        view.placed++;
        view.agreed++;
      } else {
        const suggestion: Suggestion = { category: answer.category, confidence: answer.confidence, reason: answer.reason, model: answer.model,
          sha256, by: '示範判讀', at: now(), tags: [], maturity: null, needs_vision: false };
        put(result, { suggestion });
        view.disputed++;
      }
    }
    run.receipt = changed();
  });
  view.state = cancelled ? 'cancelled' : 'done';
  view.finished = now();
}

export function advanceJudge() {
  const time = Date.now();
  if (!batch || time < batch.tick) return;
  if (batch.bootstrap.length) {
    organize(batch);
    if (batch.view.state === 'cancelling') finish(batch, true);
    else { batch.view.state = 'running'; batch.tick = time + 850; }
    return;
  }
  const { view, files, results } = batch;
  if (view.state !== 'running' && view.state !== 'cancelling' && view.state !== 'applying') return;
  const cancelling = view.state === 'cancelling';
  if (view.state === 'applying') { finish(batch, view.done < view.total); return; }
  const step = Math.max(1, Math.ceil(files.length / 5));
  const end = Math.min(view.total, view.done + (cancelling ? 1 : step * (1 + Math.floor((time - batch.tick) / 850))));
  for (let i = view.done; i < end; i++) {
    const item = files[i];
    const tree = treeFor(item.kind);
    const failed = !tree.length || i % 7 === 2;
    const category = failed || i % 4 === 3 ? null : tree[(i % 3 === 1 ? 1 : 0) % tree.length];
    const confidence = !category ? 0 : i % 4 === 1 ? 0.74 : i % 4 === 0 ? 0.8 : 0.93;
    const reason = failed ? '模型未能完成判讀。' : !category ? '沒有合適的類別。'
      : confidence < 0.8 ? '檔案可能符合這個類別，但用途不明確。' : '主要內容符合這個類別的用途。';
    if (batch.paidOnly) view.cost_usd = Math.round((view.cost_usd + unitPrice) * 1000) / 1000;
    if (failed) view.failed++;
    results.push({ ...item, answer: { category: category?.id ?? null, label: category?.label ?? null,
      confidence, model: batch.paidOnly ? paid : free, reason } });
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
  const current = revision();
  return { ...batch.view, undoable: !!batch.view.finished && (batch.receipt === current || batch.bootstrapReceipt === current) };
}

function currentBatch(id: string) {
  requireJudge(); requireWritable(); advanceJudge();
  return batch?.view.id === id ? batch : missing(id);
}

export const judgeMethods: Pick<Client, 'judgeBatch' | 'judgeDisputes' | 'planJudge' | 'startJudgeBatch' | 'cancelJudgeBatch' |
  'resumeJudgeBatch' | 'resolveDisputes'> = {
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
  planJudge: async input => {
    await waitForScan(); requireWritable(); requireJudge(); advanceJudge();
    if (input.work !== 'classify' || !input.kinds.length || new Set(input.kinds).size !== input.kinds.length || input.kinds.some(kind => !kinds.includes(kind))) invalid('請選擇需要處理的檔案種類。');
    const files = selected(input);
    const items = { assets: files.assets.length, docs: files.docs.length };
    const bootstrap = input.kinds.filter(kind => items[kind] > 0 && !treeFor(kind).length);
    if (bootstrap.length && !judgeFeatures().draft_taxonomy) invalid('沒有支援自動建立資料夾的判讀外掛。');
    const count = items.assets + items.docs;
    const token = crypto.randomUUID();
    if (scenario === 'judge-paid-only') await new Promise(resolve => setTimeout(resolve, 1800));
    const plan: JudgePlan = { ...input, token, items, bootstrap,
      free_models: scenario === 'judge-paid-only' && input.kinds.includes('assets') ? [] : [free],
      paid: { label: paid, max_usd: Math.round((count + bootstrap.length) * unitPrice * 1000) / 1000 } };
    const time = Date.now();
    for (const [key, saved] of plans) if (saved.expires <= time) plans.delete(key);
    plans.set(token, { plan, expires: time + 600_000, basis: plan.kinds.map(treeSignature).join() });
    return plan;
  },
  startJudgeBatch: async input => {
    advanceJudge();
    if (active(batch?.view)) conflict('已有工作正在進行或暫停。');
    const { plan, items, cap } = startPlan(input);
    const files = [...items.assets, ...items.docs].map(({ kind, path, sha256 }) => ({ kind, path, sha256 }));
    const view: JudgeBatch = { id: crypto.randomUUID(), state: plan.bootstrap.length ? 'organizing' : 'running', kinds: plan.kinds, total: files.length, done: 0,
      agreed: 0, disputed: 0, failed: 0, skipped: 0, placed: 0, cost_usd: 0, max_usd: cap, started: now(), finished: null, error: null, undoable: false };
    batch = { view, files, results: [], bootstrap: plan.bootstrap, paidOnly: !plan.free_models.length,
      tick: Date.now() + (plan.bootstrap.length ? 1750 : 850), pause: !batch && scenario === 'judge-paused' };
    return batchView()!;
  },
  cancelJudgeBatch: async id => {
    const run = currentBatch(id);
    if (run.view.state === 'paused') finish(run, true);
    else if (run.view.state === 'organizing') run.view.state = 'cancelling';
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
};
