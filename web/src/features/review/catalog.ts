import type { AssetDetail, AssetMeta, AssetMetaPatch, Provenance } from '@contract';

export interface Snapshot { asset: AssetDetail; revision: string }

export const actions = { approved: '通過', rejected: '退修', archived: '封存', in_review: '待審', draft: '草稿' } as const;
export type StampAction = keyof typeof actions;
export type SaveAction = StampAction | 'fields' | 'basket';
export const isStamp = (action: SaveAction): action is StampAction => Object.hasOwn(actions, action);
export const fieldLabels = { review_note: '審閱備註', category: '分類', tags: '標籤', cleanup: '整理標記', provenance: 'AI 溯源' } as const;
export type Field = keyof typeof fieldLabels;
export type Fields = Pick<AssetMeta, Field>;
const keys = Object.keys(fieldLabels) as Field[];

export const provenanceLabels = {
  tool: '生成工具', model: '模型與版本', prompt: '完整提示詞', seed: '種子值', ref_ids: '參考圖編號',
  human_edit_note: '人工校修說明', steam_ai_disclose: '列入 Steam AI 內容申報',
} satisfies Record<keyof Provenance, string>;
export const provenanceKeys = Object.keys(provenanceLabels) as (keyof Provenance)[];
export const emptyProvenance: Provenance = { tool: '', model: '', prompt: '', seed: '', ref_ids: '', human_edit_note: '', steam_ai_disclose: false };
export const cleanupLabels = { to_clean: '待清理', to_archive: '待封存' } as const;

export function fieldsOf(meta: AssetMeta | null): Fields {
  return { review_note: meta?.review_note ?? '', category: meta?.category ?? null, tags: meta?.tags ?? [],
    cleanup: meta?.cleanup ?? null, provenance: meta?.provenance ?? null };
}

export function withPendingTags(fields: Fields, input: string): Fields {
  const extra = input.split(/[,，\n]/u).map(tag => tag.trim()).filter(Boolean);
  const added = [...new Set(extra)].filter(tag => !fields.tags.includes(tag));
  return added.length ? { ...fields, tags: [...fields.tags, ...added] } : fields;
}

function equal(field: Field, a: Fields, b: Fields) {
  if (a[field] === b[field]) return true;
  if (field === 'tags') return a.tags.length === b.tags.length && a.tags.every((tag, i) => tag === b.tags[i]);
  if (field !== 'provenance' || !a.provenance || !b.provenance) return false;
  const left = a.provenance, right = b.provenance;
  return provenanceKeys.every(key => left[key] === right[key]);
}

export function changes(base: Fields, draft: Fields): Partial<Fields> {
  const patch: Partial<Fields> = {};
  function compare<K extends Field>(key: K) {
    if (!equal(key, base, draft)) patch[key] = draft[key];
  }
  keys.forEach(compare);
  return patch;
}

export function reconcile(base: Fields, mine: Fields, latest: Fields) {
  const local = changes(base, mine);
  const next: Fields = { ...latest, ...local };
  const conflicts = keys.filter(key => key in local && !equal(key, base, latest) && !equal(key, mine, latest));
  const provenanceIndex = conflicts.indexOf('provenance');
  const before = base.provenance, edited = mine.provenance, remote = latest.provenance;
  if (provenanceIndex >= 0 && edited && remote) {
    // The API replaces the whole record. Preserve remote edits to independent subfields.
    const original = before ?? emptyProvenance;
    const merged = { ...remote };
    let overlap = false;
    function merge<K extends keyof Provenance>(key: K, localRecord: Provenance, newRecord: Provenance) {
      if (localRecord[key] === original[key]) return;
      merged[key] = localRecord[key];
      if (newRecord[key] !== original[key] && newRecord[key] !== localRecord[key]) overlap = true;
    }
    provenanceKeys.forEach(key => merge(key, edited, remote));
    next.provenance = merged;
    if (!overlap) conflicts.splice(provenanceIndex, 1);
  }
  return { draft: next, conflicts };
}

// Independent actions never submit unrelated edits from the working copy.
export function reviewPatch(action: SaveAction, base: Fields, draft: Fields): AssetMetaPatch {
  if (action === 'basket') return { cleanup: 'to_clean' };
  return action === 'fields' ? changes(base, draft) : { status: action };
}
