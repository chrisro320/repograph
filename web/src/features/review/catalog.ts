import { t } from '../../i18n';
import type { AssetDetail, AssetMeta, AssetMetaPatch, EffectiveStatus, Provenance } from '@contract';

export interface Snapshot { asset: AssetDetail; revision: string }

export const actions = { approved: t.review.approve, rejected: t.review.sendBack, archived: t.review.archive, in_review: t.review.awaitingReview, draft: t.review.draft } as const;
export type StampAction = keyof typeof actions;
export type SaveAction = StampAction | 'fields';
export const isStamp = (action: SaveAction): action is StampAction => Object.hasOwn(actions, action);
export const fieldLabels = { review_note: t.review.reviewNotes, tags: t.review.tags, cleanup: t.review.cleanupMarker, provenance: t.review.aiProvenance, fields: t.review.projectReviewFields } as const;
export type Field = keyof typeof fieldLabels;
export type Fields = Pick<AssetMeta, Field>;
const keys = Object.keys(fieldLabels) as Field[];

export const provenanceLabels = {
  tool: t.review.generationTool, model: t.review.modelAndVersion, prompt: t.review.fullPrompt, seed: t.review.seed, ref_ids: t.review.referenceImageIds,
  human_edit_note: t.review.humanEditingNotes,
} satisfies Record<keyof Provenance, string>;
export const provenanceKeys = Object.keys(provenanceLabels) as (keyof Provenance)[];
export const emptyProvenance: Provenance = { tool: '', model: '', prompt: '', seed: '', ref_ids: '', human_edit_note: '' };
export const cleanupLabels = { to_clean: t.review.toClean, to_archive: t.review.toArchive } as const;

export function fieldsOf(meta: AssetMeta | null): Fields {
  return { review_note: meta?.review_note ?? '', tags: meta?.tags ?? [],
    cleanup: meta?.cleanup ?? null, provenance: meta?.provenance ?? null, fields: meta?.fields ?? {} };
}

export function hasReviewDetails(status: EffectiveStatus, fields: Fields) {
  return status !== 'unreviewed' || fields.review_note !== '' || fields.tags.length > 0 || fields.cleanup === 'to_archive' ||
    fields.provenance !== null || Object.values(fields.fields).some(Boolean);
}

export function withPendingTags(fields: Fields, input: string): Fields {
  const extra = input.split(/[,，\n]/u).map(tag => tag.trim()).filter(Boolean);
  const added = [...new Set(extra)].filter(tag => !fields.tags.includes(tag));
  return added.length ? { ...fields, tags: [...fields.tags, ...added] } : fields;
}

function equal(field: Field, a: Fields, b: Fields) {
  if (a[field] === b[field]) return true;
  if (field === 'tags') return a.tags.length === b.tags.length && a.tags.every((tag, i) => tag === b.tags[i]);
  if (field === 'fields') {
    const ids = Object.keys(a.fields);
    return ids.length === Object.keys(b.fields).length && ids.every(id => a.fields[id] === b.fields[id]);
  }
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

function reviewFieldChanges(base: Fields['fields'], draft: Fields['fields']) {
  const patch: NonNullable<AssetMetaPatch['fields']> = {};
  for (const id of new Set([...Object.keys(base), ...Object.keys(draft)])) {
    if (base[id] !== draft[id]) patch[id] = draft[id] ?? null;
  }
  return patch;
}

export function reconcile(base: Fields, mine: Fields, latest: Fields) {
  const local = changes(base, mine);
  const next: Fields = { ...latest, ...local };
  const conflicts = keys.filter(key => key in local && !equal(key, base, latest) && !equal(key, mine, latest));
  if (local.fields) {
    next.fields = { ...latest.fields };
    let overlap = false;
    for (const [id, value] of Object.entries(reviewFieldChanges(base.fields, mine.fields))) {
      if (latest.fields[id] !== base.fields[id] && latest.fields[id] !== (value ?? undefined)) overlap = true;
      if (value === null) delete next.fields[id]; else next.fields[id] = value;
    }
    if (!overlap && conflicts.includes('fields')) conflicts.splice(conflicts.indexOf('fields'), 1);
  }
  const provenanceIndex = conflicts.indexOf('provenance');
  const before = base.provenance, edited = mine.provenance, remote = latest.provenance;
  if (provenanceIndex >= 0 && edited && remote) {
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

export function reviewPatch(action: SaveAction, base: Fields, draft: Fields): AssetMetaPatch {
  if (action !== 'fields') return { status: action };
  const { fields, ...patch } = changes(base, draft);
  return fields ? { ...patch, fields: reviewFieldChanges(base.fields, fields) } : patch;
}
