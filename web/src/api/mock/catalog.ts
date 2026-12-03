import type { AssetMeta, AssetMetaPatch, AssetStatus, BulkAssetResult, PlannedEntry, PlannedItem } from '@contract';
import { RequestError } from '../client';
import type { Client } from '../client';
import { protection } from './assetFacts';
import { assets, missing, nodes } from './files';
import { delay, requireWritable, waitForScan } from './jobs';
import { cleanupSample, scenario } from './scenario';

const stampTime = '2026-12-02T09:35:00Z';
const keyArt = 'docs/art/review-batch/key-art/';
const date = () => new Date().toISOString();
const metaFor = (status: AssetStatus, review_note = ''): AssetMeta => ({ status, category: null, review_note,
  tags: [], cleanup: null, provenance: null, updated_at: stampTime });
export const entries = new Map<string, AssetMeta>(Object.entries({
  [`${keyArt}candidate-A-last-stand.jpg`]: { ...metaFor('in_review', '保留前景輪廓與火點；留意標題區的對比。'), tags: ['主視覺', '第一章'], provenance: {
    tool: 'Google Gemini', model: 'Nano Banana Pro', prompt: 'A last stand at a medieval river ford. Low torchlight, cool blue night fill, and visible silhouettes.',
    seed: '', ref_ids: '01、07', human_edit_note: '以人工方式檢查安全裁切範圍。', steam_ai_disclose: true,
  } },
  [`${keyArt}candidate-B-lone-fire.jpg`]: metaFor('in_review', '比較單一暖光源能否帶出視線落點。'),
  [`${keyArt}candidate-C-standoff.jpg`]: metaFor('rejected', '角色與城牆剪影重疊，縮小後難以辨識。'),
  [`${keyArt}final-with-logo.jpg`]: metaFor('approved'),
  'docs/art/review-batch/portraits/portrait-architect.png': metaFor('in_review'),
  'docs/art/review-batch/portraits/portrait-roland.png': metaFor('in_review'),
  'docs/art/review-batch/prologue/prologue-01-blight-seep.jpg': metaFor('draft'),
  'docs/art/style-reference/07-night-ford-golden-frame.jpg': metaFor('approved'),
  'prototype/dist/ui/base/build-barricade.png': { ...metaFor('archived'), cleanup: 'to_clean' },
} satisfies Record<string, AssetMeta>));
if (scenario === 'cleanup') {
  for (const path of Object.values(cleanupSample)) {
    entries.set(path, { ...(entries.get(path) ?? metaFor('archived')), cleanup: 'to_clean' });
  }
}
export let plans: PlannedEntry[] = [
  { id: 'pl-08e4bf21', title: '第一章・霧中的渡口哨站', category: 'environment', target_path: 'docs/art/review-batch/prologue/prologue-12-ford-outpost.jpg',
    used_in_hint: '第一章開場過場', prompt_brief: '冷藍月光，近景只留一支火把。', priority: 'high', status: 'planned', note: '', created_at: stampTime, updated_at: stampTime },
  { id: 'pl-83e2f1aa', title: '建築師 Edmund 立繪', category: 'portrait', target_path: 'docs/art/review-batch/portraits/portrait-architect.png',
    used_in_hint: '建造模式與劇情對白', prompt_brief: '', priority: 'normal', status: 'planned', note: '已找到目標路徑，下輪審閱。', created_at: stampTime, updated_at: stampTime },
  { id: 'pl-b1a2047a', title: '夜晚渡口煙霧循環', category: 'vfx', target_path: 'bledsian-godot/art/vfx/ford-night-fog.png',
    used_in_hint: '第一章夜間防守', prompt_brief: '', priority: 'low', status: 'planned', note: '', created_at: stampTime, updated_at: stampTime },
] satisfies PlannedEntry[];
let serial = 1;
const revision = () => serial.toString(16).padStart(16, '0');
const changed = () => { serial++; return revision(); };
export const planItem = (plan: PlannedEntry): PlannedItem => ({ ...plan, fulfilled: nodes.get(plan.target_path)?.type === 'file' });
let writeFault = scenario === 'write-error' || scenario === 'conflict' ? scenario : null;
function authorize(match?: string, reviewPath?: string): Promise<never> | undefined {
  requireWritable();
  if (writeFault === 'conflict' && match === revision()) {
    writeFault = null;
    if (reviewPath) {
      const previous = entries.get(reviewPath) ?? metaFor('in_review');
      entries.set(reviewPath, { ...previous, review_note: '另一位審稿者已更新這份素材的審閱備註。', updated_at: date() });
    }
    changed();
  }
  if (match !== undefined && match !== revision()) throw new RequestError(409, 'conflict', `型錄已變更（${revision()}）`);
  if (writeFault === 'write-error') {
    writeFault = null;
    return delay(600).then(() => { throw new RequestError(500, 'internal', '無法儲存型錄，請重試。'); });
  }
}
function validatePlan({ title, target_path: path }: { title: string; target_path: string }) {
  if (!title.trim() || !path || path.startsWith('/') || path.split('/').some(p => p === '..' || !p) || /[\\\0]/.test(path)) {
    throw new RequestError(400, 'bad_request', '請填寫標題與有效的目標路徑。');
  }
}
function assetEdit(path: string, patch: AssetMetaPatch) {
  const asset = assets.get(path);
  if (!asset || !nodes.has(path)) return missing(path);
  const current = entries.get(path);
  const proposed = { ...(current ?? metaFor('in_review')), ...patch };
  // A combined patch cannot clear an existing protection to sneak the path into the basket,
  // nor introduce approval/disclosure and mark it for cleanup in the same write.
  const reasons = patch.cleanup === 'to_clean' ? protection(asset, current, proposed) : [];
  const unchanged = current && Object.entries(patch).every(([key, value]) =>
    JSON.stringify(current[key as keyof AssetMetaPatch]) === JSON.stringify(value));
  return { path, reasons, changed: !unchanged, item: unchanged ? current : { ...proposed, updated_at: date() } };
}
export const catalogMethods: Pick<Client, 'planned' | 'addPlan' | 'patchPlan' | 'deletePlan' | 'patchAsset' | 'patchAssets'> = {
  planned: async signal => { await waitForScan(signal); return { revision: revision(), items: plans.map(planItem) }; },
  addPlan: async (input, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    validatePlan(input);
    const plan = { category: null, used_in_hint: '', prompt_brief: '', priority: 'normal', note: '', ...input,
      id: `pl-${crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, '0')}`,
      status: 'planned', created_at: date(), updated_at: date() } satisfies PlannedEntry;
    plans = [...plans, plan];
    return { revision: changed(), item: planItem(plan) };
  },
  patchPlan: async (id, patch, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    const found = plans.find(plan => plan.id === id) ?? missing(id);
    const plan = { ...found, ...patch, updated_at: date() };
    validatePlan(plan);
    plans = plans.map(item => item.id === id ? plan : item);
    return { revision: changed(), item: planItem(plan) };
  },
  deletePlan: async (id, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    if (!plans.some(plan => plan.id === id)) missing(id);
    plans = plans.filter(plan => plan.id !== id);
    return { revision: changed() };
  },
  patchAsset: async (path, patch, match) => {
    const failure = authorize(match, path);
    if (failure) return failure;
    const edit = assetEdit(path, patch);
    if (edit.reasons.length) throw new RequestError(422, 'protected', `無法加入清理籃：${edit.reasons.join(', ')}`);
    if (edit.changed) entries.set(path, edit.item);
    return { revision: edit.changed ? changed() : revision(), item: structuredClone(edit.item) };
  },
  patchAssets: async ({ paths, patch }, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    const edits = [...new Set(paths)].map(path => assetEdit(path, patch));
    const item: BulkAssetResult = { updated: [], rejected: [] };
    let mutated = false;
    for (const edit of edits) {
      if (edit.reasons.length) item.rejected.push({ path: edit.path, reasons: edit.reasons });
      else {
        if (edit.changed) {
          entries.set(edit.path, edit.item);
          mutated = true;
        }
        item.updated.push(edit.path);
      }
    }
    return { revision: mutated ? changed() : revision(), item };
  },
};
