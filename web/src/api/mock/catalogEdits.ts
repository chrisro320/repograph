import type { AssetMeta, AssetMetaPatch, ClassifyScope, DocMeta, DocMetaPatch } from '@contract';
import { configuredMeta } from '../../../mock/snapshot/taxonomy';
import { RequestError } from '../client';
import { knownCategory } from './taxonomy';

export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.entries(a);
  return left.length === Object.keys(b).length && left.every(([key, value]) => Object.hasOwn(b, key) && equal(value, (b as Record<string, unknown>)[key]));
}
const invalid = (message: string): never => { throw new RequestError(400, 'bad_request', message); };
export function validateCategory(scope: ClassifyScope, category?: string | null) {
  if (category != null && !knownCategory(scope, category)) invalid(`分類樹中沒有 ${category}`);
}
function reconcile(meta: AssetMeta | DocMeta) {
  const s = meta.suggestion;
  if (!s || (s.category != null && s.category !== meta.category)) return;
  if ('maturity' in meta && s.maturity != null && s.maturity !== meta.maturity) return;
  if ('tags' in meta && s.tags.length && !equal(s.tags, meta.tags)) return;
  meta.suggestion = null;
}

export function patchAssetMeta(current: AssetMeta, patch: AssetMetaPatch): AssetMeta {
  validateCategory('assets', patch.category);
  if (patch.status === 'planned') invalid('待生狀態只能用於待生項目。');
  const { fields, ...changes } = structuredClone(patch);
  const next: AssetMeta = { ...current, ...changes };
  if (fields) {
    next.fields = { ...current.fields };
    for (const [key, value] of Object.entries(fields)) {
      const definition = configuredMeta.review_fields.find(f => f.id === key);
      if (!definition || (value !== null && typeof value !== (definition.type === 'bool' ? 'boolean' : 'string'))) invalid(`無效的審閱欄位：${key}`);
      if (value === null) delete next.fields[key];
      else next.fields[key] = value;
    }
  }
  if (patch.category !== undefined) next.category_source = patch.category === null ? null : 'human';
  if (patch.category !== undefined || patch.tags !== undefined) reconcile(next);
  return next;
}

export function patchDocMeta(current: DocMeta, patch: DocMetaPatch): DocMeta {
  validateCategory('docs', patch.category);
  if (patch.maturity != null && !['discussing', 'settled', 'archived'].includes(patch.maturity)) invalid(`無效的成熟度：${patch.maturity}`);
  const { replaced_by, ...fields } = patch;
  const next = { ...current, ...fields };
  if (replaced_by === null) delete next.replaced_by;
  else if (replaced_by !== undefined) next.replaced_by = replaced_by;
  if (patch.category !== undefined) next.category_source = patch.category === null ? null : 'human';
  if (patch.maturity !== undefined) next.maturity_source = patch.maturity === null ? null : 'human';
  if (patch.category !== undefined || patch.maturity !== undefined) reconcile(next);
  return next;
}
