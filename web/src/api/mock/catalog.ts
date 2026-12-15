import type { AssetMeta, AssetMetaPatch, BulkAssetResult, ClassifyScope, DocMeta, PlannedEntry, PlannedItem, Suggestion } from '@contract';
import { assetMeta, docMeta, sampleCatalog } from '../../../mock/catalog';
import { archivedSetScenarioAsset, cleanupSample, setSamples } from '../../../mock/scenarios';
import { RequestError } from '../client';
import type { Client } from '../client';
import { evidence, protection } from './assetFacts';
import { equal, patchAssetMeta, patchDocMeta, validateCategory } from './catalogEdits';
import { contentHash, pendingSuggestion, visibleMeta } from './content';
import { assets, missing, nodes } from './files';
import { delay, requireWritable, waitForScan } from './jobs';
import { changed, revision } from './revision';
import { judgeDemo, scenario } from './scenario';
import { knownCategory } from './taxonomy';
import { registerUndoSource, runUndoable } from './undo';

export { changed, revision };
const date = () => new Date().toISOString();
export const entries = new Map(Object.entries(sampleCatalog.assets));
export const docEntries = new Map(Object.entries(sampleCatalog.docs));
if (scenario === 'missing-newer-doc') {
  const path = 'docs/drafts/layer-picker.md';
  docEntries.set(path, docMeta({ ...docEntries.get(path), suggestion: null, maturity: 'settled', maturity_source: 'human',
    replaced_by: 'docs/drafts/layer-picker-v2.md' }));
}
if (scenario === 'cleanup') {
  for (const path of Object.values(cleanupSample)) {
    entries.set(path, { ...(entries.get(path) ?? assetMeta({ status: 'archived' })), cleanup: 'to_clean' });
  }
}
if (scenario === 'sets') {
  entries.set(archivedSetScenarioAsset, assetMeta({ status: 'archived' }));
  const [receiver, keyArt] = setSamples;
  const [first, reference] = receiver.members;
  const proposal = entries.get(first)?.suggestion;
  if (proposal) entries.set(reference, assetMeta({ suggestion: { ...proposal, category: 'reference', reason: 'Keep this side view as a dimension reference.' } }));
  for (const path of keyArt.members) {
    const entry = entries.get(path);
    if (entry?.suggestion) entries.set(path, { ...entry, suggestion: null });
  }
}
if (!scenario) {
  const peer = 'design/covers/cover-crop-check.jpg';
  entries.set(peer, assetMeta({ suggestion: {
    category: 'illustration/key-art', reason: 'The crop keeps both the atlas title and the outer-channel marker.',
    by: 'Atlas review', confidence: 0.9, at: '2026-12-02T09:35:00Z', tags: [], needs_vision: false, maturity: null, sha256: null,
  } }));
}
for (const records of [entries, docEntries]) {
  for (const [path, m] of records) {
    const hash = contentHash(path);
    m.sha256 = hash;
    if ('status' in m && m.status === 'approved') m.status_sha256 = hash;
    if (m.suggestion) m.suggestion.sha256 = hash;
  }
}
for (const [path, category, reason] of [
  ['design/studies/previews/receiver-front.jpg', 'reference', 'Treat the two views as dimensional reference material.'],
  ['design/covers/cover-b-mist.jpg', 'illustration/story', 'Prioritize the surveyed route over the cover composition.'],
]) {
  const m = entries.get(path);
  if (m?.suggestion?.sha256) m.second_opinion = { sha256: m.suggestion.sha256, suggestion_at: m.suggestion.at,
    category, reason, provider: 'openrouter', model: 'sample-visual-review', confidence: 0.86, judged_at: '2026-12-02T09:42:07Z' };
}
const older = entries.get('design/covers/cover-c-crossing.jpg');
if (older?.suggestion?.sha256) {
  older.second_opinion = {
    sha256: older.suggestion.sha256, suggestion_at: '2026-12-01T09:35:00Z', category: 'illustration/key-art',
    reason: 'An earlier review assessed this as cover art.', provider: 'openrouter', model: 'sample-visual-review', confidence: 0.81,
    judged_at: '2026-12-01T09:42:07Z',
  };
}
const agreed = entries.get('design/models/receiver-closed.jpg');
if (agreed?.sha256 && agreed.category) {
  const at = '2026-12-02T09:35:00Z';
  const reason = 'This sealed case is the handheld receiver used in the field.';
  agreed.second_opinion = {
    sha256: agreed.sha256, suggestion_at: at, category: agreed.category, reason,
    provider: 'openrouter', model: 'sample-visual-review', confidence: 0.93, judged_at: '2026-12-02T09:42:07Z',
    accepted_first: { category: agreed.category, reason, by: 'Atlas review', confidence: 0.92, at,
      tags: [], needs_vision: false, maturity: null, sha256: agreed.sha256 },
  };
}
if (judgeDemo) {
  for (const records of [entries, docEntries]) for (const [path, entry] of records) {
    const next = { ...entry, category: null, category_source: null, suggestion: null };
    delete next.second_opinion;
    if (records === entries) entries.set(path, next as AssetMeta);
    else docEntries.set(path, next as DocMeta);
  }
}

export function trackMember(path: string, clear: boolean, now: string) {
  const current = entries.get(path);
  const hash = contentHash(path);
  if ((!hash || current?.sha256 === hash) && !(clear && current?.suggestion)) return false;
  entries.set(path, { ...(current ?? assetMeta()), sha256: hash ?? current?.sha256 ?? null,
    suggestion: clear ? null : current?.suggestion ?? null, updated_at: now });
  return true;
}

export let plans: PlannedEntry[] = sampleCatalog.planned;
export function setPlans(next: PlannedEntry[]) { plans = next; }
export const planItem = (plan: PlannedEntry): PlannedItem => ({ ...plan, fulfilled: nodes.get(plan.target_path)?.type === 'file' });

registerUndoSource({
  capture: () => ({ entries: structuredClone(entries), docEntries: structuredClone(docEntries), plans: structuredClone(plans) }),
  restore: snapshot => {
    const saved = snapshot as { entries: Map<string, AssetMeta>; docEntries: Map<string, DocMeta>; plans: PlannedEntry[] };
    entries.clear();
    for (const [k, v] of saved.entries) entries.set(k, structuredClone(v));
    docEntries.clear();
    for (const [k, v] of saved.docEntries) docEntries.set(k, structuredClone(v));
    plans = structuredClone(saved.plans);
  },
});
let writeFault = scenario === 'write-error' || scenario === 'conflict' ? scenario : null;
export function authorize(match?: string, reviewPath?: string): Promise<never> | undefined {
  requireWritable();
  if (writeFault === 'conflict' && match === revision()) {
    writeFault = null;
    if (reviewPath) {
      const previous = entries.get(reviewPath) ?? assetMeta({ status: 'in_review' });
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
function assetEdit(path: string, { allow_protected: allowProtected = false, ...patch }: AssetMetaPatch) {
  const asset = assets.get(path);
  if (!asset || !nodes.has(path)) return missing(path);
  const current = entries.get(path);
  const proposed = patchAssetMeta(current ?? assetMeta(), patch);
  if (patch.status !== undefined && (patch.status === 'approved' || current?.status_sha256 != null
    || current?.sha256 !== contentHash(path) || !equal(current, proposed))) proposed.status_sha256 = contentHash(path);
  const reasons = patch.cleanup === 'to_clean' && !allowProtected ? protection(asset, current, proposed) : [];
  const unchanged = current && equal(current, proposed);
  return { path, reasons, changed: !unchanged, item: unchanged ? current : { ...proposed, sha256: contentHash(path), updated_at: date() } };
}

function resolveSuggestions<R extends 'unknown_category'>(paths: string[],
  apply: (scope: ClassifyScope, next: AssetMeta | DocMeta, proposal: Suggestion) => R | undefined) {
  const updated: string[] = [];
  const skipped: { path: string; reason: 'not_found' | 'no_suggestion' | R }[] = [];
  const now = date();
  for (const path of new Set(paths)) {
    const scope = assets.has(path) ? 'assets' : nodes.get(path)?.kind === 'doc' ? 'docs' : null;
    if (!scope || !nodes.has(path)) { skipped.push({ path, reason: 'not_found' }); continue; }
    const current = scope === 'assets' ? entries.get(path) : docEntries.get(path);
    const suggestion = pendingSuggestion(path, current?.suggestion);
    if (!current || !suggestion) { skipped.push({ path, reason: 'no_suggestion' }); continue; }
    const next = { ...current, sha256: contentHash(path), suggestion: null, updated_at: now };
    const reason = apply(scope, next, suggestion);
    if (reason) { skipped.push({ path, reason }); continue; }
    if ('tags' in next) entries.set(path, next);
    else docEntries.set(path, next);
    updated.push(path);
  }
  return { updated, skipped, revision: updated.length ? changed() : revision() };
}

export function reviewSuggestions(paths: string[], action: 'accept' | 'dismiss') {
  return resolveSuggestions<'unknown_category'>(paths, (scope, next, suggestion) => {
    if (action === 'dismiss') return;
    if (suggestion.category !== null) {
      if (!knownCategory(scope, suggestion.category)) return 'unknown_category';
      next.category = suggestion.category;
      next.category_source = 'agent';
    }
    if ('maturity' in next && suggestion.maturity !== null) { next.maturity = suggestion.maturity; next.maturity_source = 'agent'; }
    if ('tags' in next && suggestion.tags.length) next.tags = suggestion.tags;
  });
}

export const catalogMethods: Pick<Client, 'planned' | 'addPlan' | 'patchPlan' | 'deletePlan' | 'patchAsset' | 'patchAssets' | 'patchDoc' | 'acceptSuggestions' | 'dismissSuggestions'> = {
  planned: async signal => { await waitForScan(signal); return { revision: revision(), items: plans.map(planItem) }; },
  addPlan: async (input, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    validatePlan(input);
    validateCategory('assets', input.category);
    return runUndoable(() => {
      const plan = { category: null, used_in_hint: '', prompt_brief: '', priority: 'normal', note: '', ...input,
        id: `pl-${crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, '0')}`,
        status: 'planned', created_at: date(), updated_at: date() } satisfies PlannedEntry;
      plans = [...plans, plan];
      return { revision: changed(), item: planItem(plan) };
    });
  },
  patchPlan: async (id, patch, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    const found = plans.find(plan => plan.id === id) ?? missing(id);
    const plan = { ...found, ...patch };
    validatePlan(plan);
    validateCategory('assets', patch.category);
    if (equal(plan, found)) return { revision: revision(), item: planItem(found) };
    return runUndoable(() => {
      plan.updated_at = date();
      plans = plans.map(item => item.id === id ? plan : item);
      return { revision: changed(), item: planItem(plan) };
    });
  },
  deletePlan: async (id, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    if (!plans.some(plan => plan.id === id)) missing(id);
    return runUndoable(() => {
      plans = plans.filter(plan => plan.id !== id);
      return { revision: changed() };
    });
  },
  patchAsset: async (path, patch, match) => {
    const failure = authorize(match, path);
    if (failure) return failure;
    const edit = assetEdit(path, patch);
    if (edit.reasons.length) throw new RequestError(422, 'protected', `受保護的檔案：${edit.reasons.join(', ')}`);
    if (!edit.changed) return { revision: revision(), item: visibleMeta(path, edit.item) };
    return runUndoable(() => {
      entries.set(path, edit.item);
      return { revision: changed(), item: visibleMeta(path, edit.item) };
    });
  },
  patchAssets: async ({ paths, patch }, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    const edits = [...new Set(paths)].map(path => assetEdit(path, patch));
    return runUndoable(() => {
      const item: BulkAssetResult = { updated: [], rejected: [] };
      let mutated = false;
      for (const edit of edits) {
        if (edit.reasons.length) {
          const node = nodes.get(edit.path)!;
          item.rejected.push({ path: edit.path, zone: node.zone, role: node.role, reasons: edit.reasons, evidence: evidence(edit.path, edit.reasons) });
        } else {
          if (edit.changed) {
            entries.set(edit.path, edit.item);
            mutated = true;
          }
          item.updated.push(edit.path);
        }
      }
      return { revision: mutated ? changed() : revision(), item };
    });
  },
  patchDoc: async (path, patch, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    if (nodes.get(path)?.kind !== 'doc') return missing(path);
    if (typeof patch.replaced_by === 'string') {
      if (nodes.get(patch.replaced_by)?.kind !== 'doc') return missing(patch.replaced_by);
      const seen = new Set([path]);
      let next: string | undefined = patch.replaced_by;
      while (next !== undefined) {
        if (seen.has(next)) throw new RequestError(400, 'bad_request', '不能讓文件互相取代，請選另一份文件。');
        seen.add(next);
        next = docEntries.get(next)?.replaced_by;
      }
    }
    const current = docEntries.get(path);
    const item = patchDocMeta(current ?? docMeta(), patch);
    if (current && equal(current, item)) return { revision: revision(), item: visibleMeta(path, current) };
    return runUndoable(() => {
      item.updated_at = date();
      item.sha256 = contentHash(path);
      if (patch.replaced_by && !docEntries.get(patch.replaced_by)?.sha256) {
        docEntries.set(patch.replaced_by, docMeta({ ...docEntries.get(patch.replaced_by), sha256: contentHash(patch.replaced_by) }));
      }
      docEntries.set(path, item);
      return { revision: changed(), item: visibleMeta(path, item) };
    });
  },
  acceptSuggestions: async (paths, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    return runUndoable(() => {
      const { revision: rev, updated: accepted, skipped } = reviewSuggestions(paths, 'accept');
      return { revision: rev, item: { accepted, skipped } };
    });
  },
  dismissSuggestions: async (paths, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    return runUndoable(() => {
      const { revision: rev, updated: dismissed, skipped } = resolveSuggestions<never>(paths, () => undefined);
      return { revision: rev, item: { dismissed, skipped } };
    });
  },
};
