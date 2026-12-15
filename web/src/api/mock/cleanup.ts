import type { CleanupCandidate, CleanupSkip, RestoreResult, TrashBatch, TrashItem } from '@contract';
import { RequestError } from '../client';
import type { Client } from '../client';
import { assetMeta } from '../../../mock/catalog';
import { t } from '../../i18n';
import { candidate, duplicateIndex } from './assetFacts';
import { cleanupSample as sample } from '../../../mock/scenarios';
import { entries } from './catalog';
import { assets, fileEdits, missing, nodes, originalNodes, setFileSource, sourceOf } from './files';
import { requireWritable, scanAfterMove, waitForScan } from './jobs';
import { comparePath } from './order';
import { cleanupRace, scenario } from './scenario';
import { registerUndoSource, runUndoable } from './undo';

interface Batch {
  id: string;
  created_at: string;
  reason: string;
  items: TrashItem[];
  restored: Set<string>;
  files: Map<string, string>;
}
const batches = new Map<string, Batch>();

function manifest(batch: Batch): TrashBatch {
  let bytes = 0;
  for (const source of batch.files.values()) bytes += originalNodes.get(source)!.size;
  return { id: batch.id, created_at: batch.created_at, reason: batch.reason, bytes,
    items: structuredClone(batch.items), restored: [...batch.restored] };
}

function move(items: CleanupCandidate[], reason: string, created_at: string, id: string) {
  const files = new Map<string, string>();
  const records = items.map(({ path, size, sha256, sidecars, git, reasons }) => {
    for (const file of [path, ...sidecars]) files.set(file, sourceOf(file) ?? missing(file));
    return { path, size, sha256, sidecars, git, acknowledged_reasons: reasons };
  });
  for (const path of files.keys()) setFileSource(path, null);
  const batch: Batch = { id, created_at, reason, items: records, files, restored: new Set() };
  batches.set(id, batch);
  return batch;
}

if (scenario === 'cleanup') {
  const held = [sample.oldMap, sample.oldBeacon, sample.oldStudy].map(path => candidate(path, entries.get(path)!));
  const batch = move(held, 'Remove the previous chart markup and instrument studies', '2026-12-02T09:35:00Z', 'tr-20261202-093500-4a2f');
  if (cleanupRace === 'occupied') {
    setFileSource(sample.oldBeacon, sample.study);
    setFileSource(held[0].sidecars[0], candidate(sample.map, entries.get(sample.map)!).sidecars[0]);
  }
  if (cleanupRace === 'missing-in-trash') batch.files.delete(held[0].sidecars[0]);
}
let externalEditPending = cleanupRace === 'changed';

registerUndoSource({
  capture: () => ({ files: new Map(fileEdits), batches: new Set(batches.keys()) }),
  validate: (snapshot, operation) => {
    if (operation !== 'discard') return;
    const saved = snapshot as { files: Map<string, string | null>; batches: Set<string> };
    const created = [...batches.values()].filter(batch => !saved.batches.has(batch.id));
    if (created.length !== 1 || created[0].items.some(item => [item.path, ...item.sidecars].some(path => !created[0].files.has(path) || nodes.has(path)))) {
      throw new RequestError(409, 'conflict', t.errors.expiredUndo);
    }
  },
  restore: (snapshot, operation) => {
    if (operation !== 'discard') return;
    const saved = snapshot as { files: Map<string, string | null>; batches: Set<string> };
    const batch = [...batches.values()].find(candidate => !saved.batches.has(candidate.id))!;
    for (const path of batch.files.keys()) {
      const source = saved.files.has(path) ? saved.files.get(path)! : path;
      setFileSource(path, source);
    }
    batches.delete(batch.id);
    scanAfterMove();
  },
});

function recycle(accepted: CleanupCandidate[], skipped: CleanupSkip[], reason: string) {
  if (!accepted.length) return { batch: null, skipped };
  const now = new Date().toISOString();
  const prefix = `tr-${now.slice(0, 10).replaceAll('-', '')}-${now.slice(11, 19).replaceAll(':', '')}-`;
  let id: string;
  do { id = prefix + crypto.getRandomValues(new Uint16Array(1))[0].toString(16).padStart(4, '0'); } while (batches.has(id));
  const batch = manifest(move(accepted, reason, now, id));
  scanAfterMove();
  return { batch, skipped };
}

export const cleanupMethods: Pick<Client, 'cleanupPlan' | 'applyCleanup' | 'discard' | 'deduplicate' | 'trash' | 'restoreTrash' | 'purgeTrash'> = {
  discard: async ({ paths, reason }) => {
    requireWritable();
    const accepted: CleanupCandidate[] = [], skipped: CleanupSkip[] = [];
    for (const path of new Set(paths)) {
      if (nodes.get(path)?.type !== 'file' || !assets.has(path)) skipped.push({ path, reason: 'missing' });
      else accepted.push(candidate(path, entries.get(path) ?? assetMeta()));
    }
    if (!accepted.length) return { batch: null, skipped };
    return runUndoable(() => recycle(accepted, skipped, reason ?? ''), true, 'discard');
  },
  deduplicate: async ({ hash, keep, paths }) => {
    requireWritable();
    const group = duplicateIndex().byPath.get(keep);
    if (group?.hash !== hash || !nodes.has(keep) || entries.get(keep)?.cleanup === 'to_clean') {
      throw new RequestError(409, 'conflict', '保留的檔案已變更。');
    }
    const accepted: CleanupCandidate[] = [], skipped: CleanupSkip[] = [];
    for (const path of new Set(paths)) {
      if (path === keep || !group.paths.includes(path) || !nodes.has(path)) { skipped.push({ path, reason: 'changed' }); continue; }
      const item = candidate(path, entries.get(path) ?? assetMeta());
      if (nodes.get(path)?.noise || item.risk !== 'safe' || item.sidecars.length || entries.get(path)?.cleanup) skipped.push({ path, reason: 'protected' });
      else accepted.push(item);
    }
    return recycle(accepted, skipped, '重複檔案');
  },
  cleanupPlan: async signal => {
    await waitForScan(signal);
    const items: CleanupCandidate[] = [];
    let bytes = 0, protectedCount = 0;
    for (const [path, entry] of entries) {
      if (entry.cleanup !== 'to_clean' || !nodes.has(path)) continue;
      const item = candidate(path, entry);
      items.push(item);
      if (item.risk === 'protected') protectedCount++;
      else bytes += item.size;
    }
    return { items: items.sort((a, b) => comparePath(a.path, b.path)), bytes, protected: protectedCount };
  },
  applyCleanup: async ({ items, reason }) => {
    requireWritable();
    if (externalEditPending && nodes.has(sample.map) && items.some(item => item.path === sample.map)) {
      externalEditPending = false;
      setFileSource(sample.map, sample.oldMap);
    }
    const accepted: CleanupCandidate[] = [], skipped: CleanupSkip[] = [];
    const seen = new Set<string>();
    for (const { path, sha256, acknowledge_reasons: acknowledged = [], acknowledge_hard_refs: links = 0 } of items) {
      if (seen.has(path)) continue;
      seen.add(path);
      const entry = entries.get(path);
      if (nodes.get(path)?.type !== 'file') skipped.push({ path, reason: 'missing' });
      else if (entry?.cleanup !== 'to_clean') skipped.push({ path, reason: 'not_in_basket' });
      else {
        const current = candidate(path, entry);
        if (current.reasons.some(reason => !acknowledged.includes(reason)) || current.evidence.hard_total > links) skipped.push({ path, reason: 'protected' });
        else if (current.sha256 !== sha256) skipped.push({ path, reason: 'changed' });
        else accepted.push(current);
      }
    }
    return recycle(accepted, skipped, reason);
  },
  trash: async signal => {
    await waitForScan(signal);
    const list = Array.from(batches.values(), manifest).reverse().sort((a, b) => comparePath(b.created_at, a.created_at));
    return { batches: list, bytes: list.reduce((bytes, batch) => bytes + batch.bytes, 0) };
  },
  restoreTrash: async ({ batch_id, paths }) => {
    requireWritable();
    const batch = batches.get(batch_id) ?? missing(batch_id);
    const result: RestoreResult = { restored: [], skipped: [] };
    const items = new Map(batch.items.map(item => [item.path, item]));
    const requested = paths ?? batch.items.map(item => item.path).filter(path => !batch.restored.has(path));
    for (const path of new Set(requested)) {
      const item = items.get(path);
      const group = [path, ...(item?.sidecars ?? [])];
      if (group.some(file => nodes.has(file))) result.skipped.push({ path, reason: 'occupied' });
      else if (!item || group.some(file => !batch.files.has(file))) result.skipped.push({ path, reason: 'missing_in_trash' });
      else {
        for (const file of group) {
          setFileSource(file, batch.files.get(file)!);
          batch.files.delete(file);
        }
        batch.restored.add(path);
        result.restored.push(path);
      }
    }
    if (batch.items.every(item => batch.restored.has(item.path))) batches.delete(batch.id);
    scanAfterMove();
    return result;
  },
  purgeTrash: async ({ batch_id, confirm }) => {
    requireWritable();
    if (batch_id !== confirm) throw new RequestError(400, 'bad_request', '請輸入完整且相同的批次編號。');
    if (!batches.delete(batch_id)) return missing(batch_id);
    return { purged: batch_id };
  },
};
