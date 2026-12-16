import type { AssetSet, JudgeJob, MoveInput, RehomeInput, TaxCreateInput, TaxPatchInput } from '@contract';
import { assetMeta } from '../../../mock/catalog';
import { sidecarTemplates } from '../../../mock/snapshot/taxonomy';
import { t } from '../../i18n';
import { RequestError } from '../client';
import type { Client } from '../client';
import { authorize, changed, docEntries, entries, plans, revision, setPlans, trackMember } from './catalog';
import { contentHash } from './content';
import { assets, isUnder, missing, nodes, pathRefs, renameFile } from './files';
import { inboundIndex } from './assetFacts';
import { markProjectConfigured, requireWritable, scanAfterMove, waitForScan } from './jobs';
import { judgeIds, judgeSignal, notePluginResult } from './plugins';
import { replaceSet, setOf, sets } from './setFacts';
import { addDocNode, assetRuleCategory, classified, currentAssetNodes, currentDocNodes, knownCategory, replaceAssetNodes, ruleOverrides } from './taxonomy';
import type { AssetNodeDef } from './taxonomy';
import { applyUndo, registerUndoSource, runUndoable } from './undo';
import { membersFollow } from './sets';

let renames: { from: string; to: string }[][] = [];
registerUndoSource({
  capture: () => renames.length,
  validate: (snapshot, operation) => {
    if (operation !== 'rename') return;
    for (const { from, to } of renames.slice(snapshot as number).flat().reverse()) {
      if (!nodes.has(to) || nodes.has(from)) throw new RequestError(409, 'conflict', t.errors.conflict);
    }
  },
  restore: snapshot => {
    const count = snapshot as number;
    if (count === renames.length) return;
    for (const { from, to } of renames.slice(count).flat().reverse()) {
      renameFile(to, from);
      if (assets.has(from)) {
        inboundIndex.delete(to);
        inboundIndex.set(from, pathRefs(from).inbound);
      }
    }
    renames = renames.slice(0, count);
    scanAfterMove();
  },
});
function validName(value: string) {
  const reserved = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
  return !!value.trim() && !/[\/\\\p{Cc}<>:"|?*]/u.test(value) && !value.includes('..')
    && !/[. ]$/.test(value) && !reserved.test(value.split('.')[0].trimEnd());
}
const sidecarName = (template: string, path: string) =>
  template.replace('{path}', path).replace('{stem}', path.replace(/\.[^/.]*$/, ''));
const invalid = (message: string): never => { throw new RequestError(400, 'bad_request', message); };
const parentOf = (id: string) => id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : null;
const underSubtree = (value: string | null | undefined, root: string): value is string =>
  value != null && (value === root || value.startsWith(`${root}/`));

function uniqueSegment(parent: string | null, desired: string, existing: ReadonlySet<string>): string {
  const base = desired || `cat-${crypto.getRandomValues(new Uint32Array(1))[0].toString(16).slice(0, 4)}`;
  const full = (seg: string) => parent ? `${parent}/${seg}` : seg;
  if (!existing.has(full(base))) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!existing.has(full(candidate))) return candidate;
  }
}

function slugify(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

function insertAfterSubtree(list: AssetNodeDef[], parent: string | null, items: AssetNodeDef[]): AssetNodeDef[] {
  if (parent === null) return [...list, ...items];
  let index = -1;
  for (let i = 0; i < list.length; i++) {
    if (underSubtree(list[i].id, parent)) index = i;
  }
  const next = [...list];
  next.splice(index + 1, 0, ...items);
  return next;
}

function validateMoveTargets(paths: readonly string[], setIds: readonly string[]) {
  for (const path of paths) {
    if (!assets.has(path) || !nodes.has(path)) invalid(`找不到素材：${path}`);
  }
  for (const id of setIds) {
    if (!sets.has(id)) invalid(`找不到素材組：${id}`);
  }
}

function applyMove(category: string | null, rawPaths: readonly string[], rawSets: readonly string[]): number {
  const now = new Date().toISOString();
  const uniquePaths = [...new Set(rawPaths)];
  const uniqueSets = [...new Set(rawSets)];
  for (const path of uniquePaths) {
    const current = entries.get(path) ?? assetMeta();
    entries.set(path, {
      ...current,
      sha256: contentHash(path),
      category,
      category_source: category === null ? null : 'human',
      suggestion: null,
      updated_at: now,
    });
  }
  for (const id of uniqueSets) {
    const current = sets.get(id)!;
    if (current.state === 'proposed') for (const member of current.members) trackMember(member, true, now);
    const updated: AssetSet = { ...current, category, state: 'confirmed', updated_at: now };
    membersFollow(updated, now);
    replaceSet(id, updated);
  }
  return uniquePaths.length + uniqueSets.length;
}

function rewriteReferences(oldRoot: string, nextCategory: (oldId: string) => string | null) {
  const now = new Date().toISOString();
  for (const [path, entry] of entries) {
    let touched = false;
    const next = { ...entry };
    if (underSubtree(next.category, oldRoot)) {
      const mapped = nextCategory(next.category);
      next.category = mapped;
      if (mapped === null) next.category_source = null;
      touched = true;
    }
    if (next.suggestion && underSubtree(next.suggestion.category, oldRoot)) {
      next.suggestion = { ...next.suggestion, category: nextCategory(next.suggestion.category) };
      touched = true;
    }
    if (touched) {
      next.sha256 = contentHash(path) ?? entry.sha256;
      next.updated_at = now;
      entries.set(path, next);
    }
  }
  setPlans(plans.map(plan => underSubtree(plan.category, oldRoot)
    ? { ...plan, category: nextCategory(plan.category), updated_at: now }
    : plan));
  for (const [id, set] of [...sets]) {
    if (underSubtree(set.category, oldRoot)) {
      replaceSet(id, { ...set, category: nextCategory(set.category), updated_at: now });
    }
  }
  for (const [path, asset] of assets) {
    const rule = assetRuleCategory(path, asset.category);
    if (underSubtree(rule, oldRoot)) {
      ruleOverrides.set(path, nextCategory(rule));
    }
  }
}

let judgeJob: JudgeJob = { state: 'idle', target: null, total: 0, done: 0, suggested: 0, error: null };
let judgeTimer: NodeJS.Timeout | null = null;

function stopJudgeTimer() {
  if (judgeTimer !== null) {
    clearTimeout(judgeTimer);
    judgeTimer = null;
  }
}

export const manageMethods: Pick<
  Client,
  'createAssetCategory' | 'createDocCategory' | 'createProjectConfig' | 'patchAssetCategory' | 'deleteAssetCategory' | 'moveAssets' | 'renameAsset' | 'undo' | 'startRehome' | 'judge'
> = {
  createProjectConfig: async () => {
    requireWritable();
    markProjectConfigured();
    return { path: '/mock/repograph.toml' };
  },

  createDocCategory: async (input: TaxCreateInput, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    const label = input.label.trim();
    if (!label) invalid('類別名稱不可為空白。');
    if (input.parent !== null && !knownCategory('docs', input.parent)) invalid(`找不到上層類別：${input.parent}`);
    const segment = uniqueSegment(input.parent, slugify(label), new Set(currentDocNodes().map(node => node.id)));
    const id = input.parent ? `${input.parent}/${segment}` : segment;
    return runUndoable(() => {
      addDocNode({ id, label, note: (input.note ?? '').trim() });
      return { revision: changed(), item: { id } };
    });
  },

  createAssetCategory: async (input: TaxCreateInput, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    const label = input.label.trim();
    if (!label) invalid('類別名稱不可為空白。');
    if (input.parent !== null && !knownCategory('assets', input.parent)) invalid(`找不到上層類別：${input.parent}`);
    const paths = input.paths ?? [];
    const setIds = input.sets ?? [];
    validateMoveTargets(paths, setIds);
    const movesAssets = paths.length > 0 || setIds.length > 0;
    return runUndoable(() => {
      const list = [...currentAssetNodes()];
      const existingIds = new Set(list.map(node => node.id));
      const segment = uniqueSegment(input.parent, slugify(label), existingIds);
      const id = input.parent ? `${input.parent}/${segment}` : segment;
      const created: AssetNodeDef = { id, label, note: (input.note ?? '').trim() };
      replaceAssetNodes(insertAfterSubtree(list, input.parent, [created]));
      if (movesAssets) applyMove(id, paths, setIds);
      return { revision: movesAssets ? changed() : revision(), item: { id } };
    }, !movesAssets);
  },

  patchAssetCategory: async (id: string, patch: TaxPatchInput, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    const list = [...currentAssetNodes()];
    const target = list.find(node => node.id === id) ?? missing(id);
    const nextLabel = patch.label !== undefined ? patch.label.trim() : target.label;
    if (!nextLabel) invalid('類別名稱不可為空白。');
    const nextNote = patch.note !== undefined ? patch.note.trim() : target.note;
    const currentParent = parentOf(id);
    const nextParent = patch.parent !== undefined ? patch.parent : currentParent;
    if (nextParent !== null && !knownCategory('assets', nextParent)) invalid(`找不到上層類別：${nextParent}`);
    if (nextParent !== null && underSubtree(nextParent, id)) invalid('不能將類別移到自己或子類別底下。');
    if (nextLabel === target.label && nextNote === target.note && nextParent === currentParent) {
      return { revision: revision(), item: { id } };
    }
    return runUndoable(() => {
      let nextId = id;
      if (nextParent !== currentParent) {
        const remaining = list.filter(node => !underSubtree(node.id, id));
        const existingIds = new Set(remaining.map(node => node.id));
        const segment = uniqueSegment(nextParent, id.split('/').at(-1)!, existingIds);
        nextId = nextParent ? `${nextParent}/${segment}` : segment;
        const subtree = list
          .filter(node => underSubtree(node.id, id))
          .map(node => ({
            ...node,
            id: nextId + node.id.slice(id.length),
            ...(node.id === id ? { label: nextLabel, note: nextNote } : {}),
          }));
        replaceAssetNodes(insertAfterSubtree(remaining, nextParent, subtree));
        rewriteReferences(id, old => nextId + old.slice(id.length));
      } else {
        replaceAssetNodes(list.map(node => node.id === id ? { ...node, label: nextLabel, note: nextNote } : node));
      }
      return { revision: changed(), item: { id: nextId } };
    });
  },

  deleteAssetCategory: async (id: string, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    const list = [...currentAssetNodes()];
    if (!list.some(node => node.id === id)) missing(id);
    const parentId = parentOf(id);
    return runUndoable(() => {
      replaceAssetNodes(list.filter(node => !underSubtree(node.id, id)));
      rewriteReferences(id, () => parentId);
      return { revision: changed(), item: parentId ? { id: parentId } : null };
    });
  },

  moveAssets: async (input: MoveInput, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    if (input.category !== null && !knownCategory('assets', input.category)) {
      invalid(`分類樹中沒有 ${input.category}`);
    }
    validateMoveTargets(input.paths, input.sets);
    return runUndoable(() => {
      const moved = applyMove(input.category, input.paths, input.sets);
      return { revision: moved ? changed() : revision(), item: { moved } };
    });
  },

  renameAsset: async ({ path, name }, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    if (!validName(name)) invalid(t.errors.invalid);
    if (!assets.has(path) || !nodes.has(path)) return missing(path);
    const filename = path.slice(path.lastIndexOf('/') + 1);
    const dot = filename.lastIndexOf('.');
    const extension = dot > 0 ? filename.slice(dot) : '';
    const next = path.slice(0, path.length - filename.length) + name + extension;
    const broken_refs = pathRefs(path).inbound.filter(ref => ref.match === 'exact' && ref.source === 'official'
      && (nodes.get(ref.from)?.kind === 'code' || nodes.get(ref.from)?.kind === 'data' || ref.kind !== 'mention')).length;
    if (next === path) return { revision: revision(), item: { path, broken_refs } };
    const pairs = [{ from: path, to: next }, ...sidecarTemplates.map(template => ({
      from: sidecarName(template, path), to: sidecarName(template, next),
    })).filter(({ from, to }) => from !== path && to !== next && from !== to)];
    if (pairs.some(({ to }) => nodes.has(to)) || new Set(pairs.map(({ to }) => to)).size !== pairs.length) {
      throw new RequestError(409, 'conflict', t.errors.conflict);
    }
    const moves = pairs.filter(({ from }) => nodes.has(from));
    if (moves.some(({ to }) => entries.has(to) || docEntries.has(to) || [...sets.values()].some(set => set.members.includes(to)))) {
      throw new RequestError(409, 'conflict', t.errors.conflict);
    }
    return runUndoable(() => {
      for (const { from, to } of moves) {
        renameFile(from, to);
        const entry = entries.get(from);
        if (entry) { entries.delete(from); entries.set(to, entry); }
        const doc = docEntries.get(from);
        if (doc) { docEntries.delete(from); docEntries.set(to, doc); }
        for (const [key, value] of docEntries) if (value.replaced_by === from) docEntries.set(key, { ...value, replaced_by: to });
        setPlans(plans.map(plan => plan.target_path === from ? { ...plan, target_path: to } : plan));
        for (const [id, set] of sets) if (set.members.includes(from)) {
          const roles = { ...set.roles };
          if (from in roles) { roles[to] = roles[from]; delete roles[from]; }
          replaceSet(id, { ...set, members: set.members.map(member => member === from ? to : member),
            cover: set.cover === from ? to : set.cover, roles });
        }
        if (assets.has(to)) {
          inboundIndex.delete(from);
          inboundIndex.set(to, pathRefs(to).inbound);
        }
      }
      renames = [...renames, moves];
      const result = { revision: changed(), item: { path: next, broken_refs } };
      scanAfterMove();
      return result;
    }, false, 'rename');
  },

  undo: async match => applyUndo(match),

  startRehome: async (input: RehomeInput) => {
    requireWritable();
    const id = judgeIds()[0];
    if (!id) throw new RequestError(501, 'bad_request', '請先啟用判讀外掛。');
    const signal = judgeSignal(id);
    const targetNode = currentAssetNodes().find(node => node.id === input.target) ?? invalid(`找不到目標類別：${input.target}`);
    if (judgeJob.state === 'running') {
      throw new RequestError(409, 'conflict', '已有重新歸位作業正在執行中。');
    }
    const sources = input.sources.filter(Boolean);
    if (!sources.length) invalid('請至少選擇一個來源類別。');

    const candidates: string[] = [];
    for (const [path, asset] of assets) {
      const file = nodes.get(path);
      if (!file || file.noise || asset.kind !== 'image' || setOf(path)) continue;
      const eff = classified('assets', path, assetRuleCategory(path, asset.category), entries.get(path), null).category;
      if (underSubtree(eff, input.target)) continue;
      const matched = sources.some(src => src === '_none' ? eff === null : eff !== null && isUnder(eff, src));
      if (matched) candidates.push(path);
    }
    candidates.sort();

    stopJudgeTimer();
    const total = candidates.length;
    if (total === 0) {
      judgeJob = { state: 'done', target: input.target, total: 0, done: 0, suggested: 0, error: null };
      return structuredClone(judgeJob);
    }

    const picked = candidates.slice(0, Math.min(5, Math.max(1, Math.ceil(total * 0.25)))).map(path => ({ path, sha256: contentHash(path) }));
    const note = input.note?.trim() || targetNode.note;
    const reason = note
      ? `符合「${targetNode.label}」界線說明（${note}），建議改歸此類。`
      : `視覺特徵接近「${targetNode.label}」，建議改歸此類。`;

    judgeJob = { state: 'running', target: input.target, total, done: 0, suggested: 0, error: null };
    const steps = [Math.max(1, Math.floor(total / 3)), Math.max(1, Math.floor((total * 2) / 3)), total];
    let stepIndex = 0;

    const advance = () => {
      if (signal.aborted) {
        judgeJob = { ...judgeJob, state: 'error', error: '外掛已停用或換版，工作已停止。' };
        stopJudgeTimer();
        return;
      }
      const done = steps[stepIndex++];
      if (stepIndex < steps.length) {
        judgeJob = { ...judgeJob, done };
        judgeTimer = setTimeout(advance, 280);
        return;
      }
      const now = new Date().toISOString();
      const eligible = picked.filter(({ path, sha256 }) => sha256 === contentHash(path) && !setOf(path));
      if (eligible.length) runUndoable(() => {
        for (const { path, sha256 } of eligible) {
          const current = entries.get(path) ?? assetMeta();
          entries.set(path, {
            ...current,
            sha256,
            suggestion: {
              sha256,
              category: input.target,
              tags: [],
              maturity: null,
              needs_vision: false,
              reason,
              confidence: 0.9,
              by: id,
              at: now,
            },
            updated_at: now,
          });
        }
        changed();
      });
      notePluginResult(id, '重新歸位完成。');
      judgeJob = { state: 'done', target: input.target, total, done: total, suggested: eligible.length, error: null };
      judgeTimer = null;
    };
    judgeTimer = setTimeout(advance, 280);
    return structuredClone(judgeJob);
  },

  judge: async signal => {
    await waitForScan(signal);
    return structuredClone(judgeJob);
  },
};
