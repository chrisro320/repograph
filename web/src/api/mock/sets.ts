import type { AssetSet, SetDetail, SetStackResult, WriteResult } from '@contract';
import { similarSetSamples } from '../../../mock/scenarios';
import { RequestError } from '../client';
import type { Client } from '../client';
import { assetItem } from './assetFacts';
import { authorize, changed, entries, reviewSuggestions, revision, trackMember } from './catalog';
import { equal, validateCategory } from './catalogEdits';
import { assets, missing, nodes } from './files';
import { hygieneState, requireWritable, waitForScan } from './jobs';
import { replaceSet, roleOf, knownRole, setFacts, setOf, setSummary, sets } from './setFacts';
import { registerUndoSource, runUndoable } from './undo';
import { assetMeta } from '../../../mock/catalog';
function invalid(message: string): never { throw new RequestError(400, 'bad_request', message); }

function detail(set: AssetSet, rev = revision()): SetDetail {
  const { ordered, cover } = setFacts(set);
  const ready = hygieneState() === 'ready';
  return { ...structuredClone(set), revision: rev, cover_path: cover,
    missing: set.members.filter(path => !nodes.has(path)),
    items: ordered.map(path => ({ ...assetItem(assets.get(path)!, entries.get(path), ready), role: roleOf(set, path) })) };
}

function stacked(set: AssetSet, revision: string): WriteResult<SetStackResult> {
  return { revision, item: { id: set.id, title: set.title, size: set.members.length } };
}

function validatePaths(paths: string[]) {
  for (const path of paths) if (!assets.has(path) || !nodes.has(path)) missing(path);
}

function removePaths(set: AssetSet, paths: ReadonlySet<string>, now: string): AssetSet {
  const members = set.members.filter(path => !paths.has(path));
  const roles = Object.fromEntries(Object.entries(set.roles).filter(([path]) => !paths.has(path)));
  return { ...set, members, roles, cover: set.cover && paths.has(set.cover) ? null : set.cover, updated_at: now };
}

function inherited(set: AssetSet | null) {
  return set?.state === 'confirmed' ? set.category : null;
}

function keepInherited(set: AssetSet, paths: Iterable<string>, now: string) {
  const category = inherited(set);
  if (!category) return;
  for (const path of paths) {
    const entry = entries.get(path);
    if (entry?.category && entry.category_source) continue;
    entries.set(path, assetMeta({ ...entry, category, category_source: 'human', updated_at: now }));
  }
}

export function membersFollow(set: AssetSet, now: string) {
  let changed = false;
  if (set.state !== 'confirmed') return false;
  for (const path of set.members) {
    const entry = entries.get(path);
    if (!entry || !(entry.category || entry.category_source || entry.suggestion)) continue;
    entries.set(path, { ...entry, category: null, category_source: null, suggestion: null, updated_at: now });
    changed = true;
  }
  return changed;
}

function movePaths(target: AssetSet | null, paths: string[], now: string) {
  const previousSets = new Map<string, Set<string>>();
  for (const path of paths) {
    const owner = setOf(path);
    if (!owner || owner.id === target?.id) continue;
    const previous = previousSets.get(owner.id);
    if (previous) previous.add(path);
    else previousSets.set(owner.id, new Set([path]));
  }
  for (const [previousId, removals] of previousSets) {
    const original = sets.get(previousId)!;
    const previous = removePaths(original, removals, now);
    if (!inherited(target)) keepInherited(original, removals, now);
    if (previous.members.length < 2) keepInherited(original, previous.members, now);
    replaceSet(previousId, previous.members.length >= 2 ? previous : null);
  }
}

let dismissedMemberships = new Set<string>();
registerUndoSource({
  capture: () => new Set(dismissedMemberships),
  restore: snapshot => { dismissedMemberships = snapshot as Set<string>; },
});

async function membershipKey(paths: string[]) {
  const bytes = new TextEncoder().encode([...paths].sort().map(path => `${path}\0`).join(''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

const warmedSimilar = new Set<string>();
export const setMethods: Pick<Client, 'sets' | 'set' | 'setSimilar' | 'setFolder' | 'setCandidates' | 'createSet' | 'setCandidateDismissal' | 'stackSet' | 'patchSet' | 'confirmSet' | 'deleteSet' | 'decideSuggestionBatch'> = {
  sets: async ({ state, q } = {}, signal) => {
    await waitForScan(signal);
    const needle = q?.trim().toLowerCase();
    const items = [...sets.values()].filter(set => set.members.some(path => nodes.has(path)) && (!state || set.state === state) && (!needle || set.title.toLowerCase().includes(needle)))
      .sort((a, b) => a.title.localeCompare(b.title)).map(set => {
        const { cover, kinds } = setFacts(set);
        return setSummary(set, cover, kinds);
      });
    return { items, revision: revision() };
  },
  set: async (id, signal) => { await waitForScan(signal); return detail(sets.get(id) ?? missing(id)); },
  setSimilar: async (id, limit = 24, signal) => {
    await waitForScan(signal);
    const current = sets.get(id) ?? missing(id);
    const ready = hygieneState() === 'ready';
    const matches = similarSetSamples.flatMap(({ path, match, distance }) => {
      const asset = assets.get(path);
      return asset && nodes.has(path) && nodes.has(match) && !setOf(path) && current.members.includes(match)
        ? [{ ...assetItem(asset, entries.get(path), ready), source: 'visual' as const, match, distance }] : [];
    });
    if (matches.length && !warmedSimilar.has(id)) {
      warmedSimilar.add(id);
      return { revision: revision(), ready: false, items: [] };
    }
    return { revision: revision(), ready: true, items: matches.slice(0, limit) };
  },
  setFolder: async (path, signal) => {
    await waitForScan(signal);
    if (!assets.has(path) || !nodes.has(path)) missing(path);
    const slash = path.lastIndexOf('/');
    const folder = slash === -1 ? '' : path.slice(0, slash);
    const suggested_title = folder ? folder.slice(folder.lastIndexOf('/') + 1) : '';
    const ready = hygieneState() === 'ready';
    const items = [...assets.values()]
      .filter(file => {
        const node = nodes.get(file.path);
        if (!node || node.noise || setOf(file.path)) return false;
        const fileSlash = file.path.lastIndexOf('/');
        return (fileSlash === -1 ? '' : file.path.slice(0, fileSlash)) === folder;
      })
      .sort((a, b) => a.path.localeCompare(b.path))
      .map(file => assetItem(file, entries.get(file.path), ready));
    const subject_folder = Boolean(folder) && items.length >= 2 && items.every(item => /\b(layer|pasted|front|back|left|right|side)\b/i.test(item.name));
    return { revision: revision(), folder, suggested_title, subject_folder, items };
  },
  setCandidates: async signal => {
    await waitForScan(signal);
    const members = similarSetSamples.flatMap(({ path }) => {
      const asset = assets.get(path);
      const node = nodes.get(path);
      return asset && node && !node.noise && !setOf(path)
        ? [{ path, kind: asset.kind, mtime: asset.mtime, size: node.size }] : [];
    });
    if (members.length < 2) return { revision: revision(), ready: true, items: [] };
    const key = await membershipKey(members.map(({ path }) => path));
    signal?.throwIfAborted();
    return { revision: revision(), ready: true,
      items: dismissedMemberships.has(key) ? [] : [{ key, members, title: '主視覺比較', clues: ['圖像構圖相近'] }] };
  },
  setCandidateDismissal: async ({ key, dismissed }, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    if (!/^[0-9a-f]{64}$/.test(key)) invalid('無效的素材組候選編號。');
    if (dismissedMemberships.has(key) === dismissed) return { revision: revision() };
    return runUndoable(() => {
      if (dismissed) dismissedMemberships.add(key);
      else dismissedMemberships.delete(key);
      return { revision: changed() };
    });
  },
  createSet: async ({ title, paths, category = null }, match, unowned) => {
    const key = unowned ? await membershipKey(paths) : null;
    const failure = authorize(match);
    if (failure) return failure;
    const members = [...new Set(paths)];
    if (!title.trim() || !members.length) invalid('請輸入組名並選取素材。');
    if (members.length !== paths.length) invalid('素材不能重複列入。');
    validatePaths(members);
    validateCategory('assets', category);
    if (key && (dismissedMemberships.has(key) || members.some(setOf))) {
      throw new RequestError(409, 'conflict', '這組素材已略過，或有檔案已加入素材組，請重新查看候選。');
    }
    return runUndoable(() => {
      const now = new Date().toISOString();
      const id = `set-${crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, '0')}`;
      const set: AssetSet = { id, title: title.trim(), category, members, cover: null, roles: {}, note: '', reason: '', confidence: null,
        by: 'human', state: 'confirmed', created_at: now, updated_at: now };
      movePaths(set, members, now);
      for (const path of members) trackMember(path, true, now);
      replaceSet(id, set);
      const rev = changed();
      return { revision: rev, item: detail(set, rev) };
    });
  },
  stackSet: async ({ source, target }, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    async function add(id: string, path: string) {
      if (sets.get(id)?.members.includes(path)) invalid('該素材已在組內。');
      const result = await setMethods.patchSet(id, { add: [path] }, match);
      return stacked(result.item!, result.revision);
    }
    if ('path' in source) {
      if ('set' in target) return add(target.set, source.path);
      if (source.path === target.path) invalid('不能疊到同一張卡片。');
      validatePaths([source.path, target.path]);
      const file = assetItem(assets.get(target.path)!, entries.get(target.path), hygieneState() === 'ready');
      const folder = await setMethods.setFolder(target.path);
      const title = folder.subject_folder && source.path.slice(0, source.path.lastIndexOf('/') + 1) === `${folder.folder}/`
        ? folder.suggested_title : file.name.replace(/(.+)\.[^.]+$/, '$1');
      const result = await setMethods.createSet({ title, paths: [target.path, source.path], category: file.category }, match);
      return stacked(result.item, result.revision);
    }
    if ('path' in target) return add(source.set, target.path);
    if (source.set === target.set) invalid('不能疊到同一個素材組。');
    const from = sets.get(source.set) ?? missing(source.set);
    const to = sets.get(target.set) ?? missing(target.set);
    const [winner, donor] = from.members.length > to.members.length ? [from, to] : [to, from];
    return runUndoable(() => {
      const set = { ...winner, members: [...winner.members, ...donor.members], roles: { ...winner.roles, ...donor.roles }, updated_at: new Date().toISOString() };
      if (!inherited(winner)) keepInherited(donor, donor.members, set.updated_at);
      replaceSet(donor.id, null);
      replaceSet(set.id, set);
      return stacked(set, changed());
    });
  },
  patchSet: async (id, patch, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    const current = sets.get(id) ?? missing(id);
    const { title = current.title, category = current.category, note = current.note, add = [], remove = [] } = patch;
    const removals = new Set(remove);
    const set = removePaths(current, removals, current.updated_at);
    if (!title.trim()) invalid('請輸入組名。');
    validateCategory('assets', patch.category);
    validatePaths(add);
    set.title = title.trim();
    set.category = category;
    set.note = note;
    set.members = [...new Set([...set.members, ...add])];
    if (patch.cover !== undefined) {
      if (patch.cover !== null && !set.members.includes(patch.cover)) invalid('封面必須是組內成員。');
      set.cover = patch.cover;
    }
    for (const [path, role] of Object.entries(patch.roles ?? {})) {
      if (!set.members.includes(path) || (role !== null && !knownRole(role))) invalid('角色只能設定在有效組員上。');
      if (role === null) delete set.roles[path]; else set.roles[path] = role;
    }
    const removed = current.members.filter(path => removals.has(path));
    const dissolved = set.members.length < 2 && removed.length ? await membershipKey(current.members) : null;
    return runUndoable(() => {
      const now = new Date().toISOString();
      const modified = !equal(set, current);
      if (modified) {
        movePaths(dissolved ? null : set, add, now);
        for (const path of add) trackMember(path, false, now);
        keepInherited(current, dissolved ? current.members : removed, now);
      }
      const followed = !dissolved && patch.category !== undefined && membersFollow(set, now);
      if (!followed && !modified) return { revision: revision(), item: detail(current) };
      set.updated_at = now;
      replaceSet(id, dissolved ? null : set);
      if (dissolved) dismissedMemberships.add(dissolved);
      const rev = changed();
      return { revision: rev, item: dissolved ? null : detail(set, rev) };
    });
  },
  confirmSet: async (id, { category }, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    const current = sets.get(id) ?? missing(id);
    validateCategory('assets', category);
    const selected = category === undefined ? current.category : category;
    return runUndoable(() => {
      const now = new Date().toISOString();
      let mutated = current.state !== 'confirmed' || selected !== current.category;
      for (const path of current.members) {
        if (trackMember(path, true, now)) mutated = true;
      }
      if (!mutated) return { revision: revision(), item: detail(current) };
      const set: AssetSet = { ...current, state: 'confirmed', category: selected, updated_at: now };
      replaceSet(id, set);
      const rev = changed();
      return { revision: rev, item: detail(set, rev) };
    });
  },
  deleteSet: async (id, match) => {
    const failure = authorize(match);
    if (failure) return failure;
    const set = sets.get(id) ?? missing(id);
    const key = await membershipKey(set.members);
    return runUndoable(() => {
      keepInherited(set, set.members, new Date().toISOString());
      replaceSet(id, null);
      dismissedMemberships.add(key);
      return { revision: changed() };
    });
  },
  decideSuggestionBatch: async (input, match) => {
    requireWritable();
    const selected = [...new Set(input.sets)].map(id => {
      const set = sets.get(id);
      if (!set || set.state !== 'proposed') throw new RequestError(409, 'conflict', '素材組提案已變更。');
      if (input.action === 'accept') validateCategory('assets', set.category);
      return set;
    });
    const keys = input.action === 'dismiss' ? await Promise.all(selected.map(set => membershipKey(set.members))) : [];
    const failure = authorize(match);
    if (failure) return failure;
    return runUndoable(() => {
      const now = new Date().toISOString();
      for (const [index, set] of selected.entries()) {
        if (input.action === 'accept') {
          for (const path of set.members) trackMember(path, true, now);
          replaceSet(set.id, { ...set, state: 'confirmed', updated_at: now });
        } else {
          replaceSet(set.id, null);
          dismissedMemberships.add(keys[index]);
        }
      }
      const { updated, skipped, revision: fileRevision } = reviewSuggestions(input.paths, input.action);
      return { revision: updated.length ? fileRevision : selected.length ? changed() : fileRevision,
        item: { groups: selected.length, files: updated.length, skipped } };
    });
  },
};
