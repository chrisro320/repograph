import type { AssetItem, AssetMeta, CleanupCandidate, DuplicateGroup, EvidenceRef, ProtectReason, RefEvidence, RefSource } from '@contract';
import { fingerprints } from '../../../mock/snapshot/cleanup';
import { configuredMeta, sidecarTemplates } from '../../../mock/snapshot/taxonomy';
import { contentChanged, secondOpinion } from './content';
import { assets, fileEdits, fileGeneration, missing, nodes, pathRefs, sourceOf } from './files';
import { scan } from './hygieneData';
import { comparePath } from './order';
import { setOf, setRef } from './setFacts';
import { assetRuleCategory, classified } from './taxonomy';

export const inboundIndex = new Map(Array.from(assets.keys(), path => [path, pathRefs(path).inbound]));
let duplicateGeneration = -1;
let groups: DuplicateGroup[] = [];
let byPath = new Map<string, DuplicateGroup>();

export function duplicateIndex() {
  if (duplicateGeneration !== fileGeneration) {
    groups = scan.duplicates;
    if (fileEdits.size) {
      const copies = new Map(groups.map(group => [group.hash, { size: group.size, paths: new Set(group.paths) }]));
      for (const [path, asset] of assets) {
        const hash = fingerprints[path];
        if (!copies.has(hash)) copies.set(hash, { size: asset.size, paths: new Set([path]) });
      }
      for (const [path, source] of fileEdits) {
        copies.get(fingerprints[path])?.paths.delete(path);
        if (source !== null) copies.get(fingerprints[source])?.paths.add(path);
      }
      groups = [];
      for (const [hash, { size, paths }] of copies) {
        if (paths.size > 1) groups.push({ hash, size, paths: [...paths].sort(comparePath), wasted: size * (paths.size - 1), noise: false });
      }
      groups.sort((a, b) => b.wasted - a.wasted || comparePath(a.hash, b.hash));
    }
    byPath = new Map(groups.flatMap(group => group.paths.map(path => [path, group] as const)));
    duplicateGeneration = fileGeneration;
  }
  return { groups, byPath };
}

export function protection(asset: Pick<AssetItem, 'path' | 'protect'>, meta?: AssetMeta, proposed?: AssetMeta): ProtectReason[] {
  const reasons: ProtectReason[] = [];
  if (asset.protect.includes('used')) reasons.push('used');
  if ([meta, proposed].some(m => m?.status === 'approved' && !contentChanged(asset.path, m))) reasons.push('approved');
  if (asset.protect.includes('protected_zone')) reasons.push('protected_zone');
  for (const field of configuredMeta.review_fields) {
    if (field.protects && (meta?.fields[field.id] || proposed?.fields[field.id])) reasons.push(`field:${field.id}`);
  }
  return reasons;
}

export function assetItem(asset: Omit<AssetItem, 'set'>, entry: AssetMeta | undefined, ready: boolean): AssetItem {
  const source = sourceOf(asset.path) ?? missing(asset.path);
  const content = assets.get(source)!;
  const set = setOf(asset.path);
  const changed = contentChanged(asset.path, entry);
  const second = secondOpinion(asset.path, entry);
  return { ...asset, size: content.size, width: content.width, height: content.height, mtime: content.mtime,
    ...classified('assets', asset.path, assetRuleCategory(asset.path, asset.category), entry, set?.state === 'confirmed' ? set.category : null),
    disagreement: !!second && !!entry?.suggestion && entry.suggestion.category !== second.category,
    set: set ? setRef(set, asset.path) : null, status: changed ? 'in_review' : entry?.status ?? 'unreviewed', content_changed: changed, fields: entry?.fields ?? {}, tags: entry?.tags ?? [],
    cleanup: entry?.cleanup ?? null, has_provenance: entry?.provenance != null, protect: protection(asset, entry),
    dup_group: ready ? duplicateIndex().byPath.get(asset.path)?.hash ?? null : null, inbound: inboundIndex.get(asset.path)!.length };
}

function refSource(path: string): RefSource {
  const role = nodes.get(path)?.role;
  return role === 'ephemeral' ? 'ephemeral' : role === 'experiment' || role === 'tool' || role === 'archive' ? 'informal' : 'official';
}

export function evidence(path: string, reasons: readonly ProtectReason[]): RefEvidence {
  const inbound = inboundIndex.get(path)!;
  const exact: EvidenceRef[] = inbound.filter(hit => hit.match === 'exact').map(hit => ({ from: hit.from, line: hit.line, kind: hit.kind, source: refSource(hit.from) }));
  const hard = reasons.includes('used') ? exact : [];
  const soft = hard.length ? [] : exact;
  return { hard: hard.slice(0, 5), hard_total: hard.length, soft: soft.slice(0, 5), soft_total: soft.length,
    via_dir: inbound.filter(hit => hit.match === 'via_dir').length };
}

export function candidate(path: string, entry: AssetMeta): CleanupCandidate {
  const node = nodes.get(path) ?? missing(path);
  const asset = assets.get(path) ?? missing(path);
  const reasons = protection(asset, entry);
  const sidecars = sidecarTemplates.map(template => template.replaceAll('{path}', path)).filter(p => nodes.get(p)?.type === 'file');
  const duplicates = duplicateIndex().byPath.get(path)?.paths.filter(p => p !== path) ?? [];
  const inbound = inboundIndex.get(path)!;
  const viaDir = inbound.some(hit => hit.match === 'via_dir');
  const ephemeralOnly = !reasons.includes('used') && inbound.some(hit => hit.match === 'exact');
  const tracked = node.git === 'tracked';
  const notes: string[] = [];
  if (duplicates.length) notes.push(`另有 ${duplicates.length} 份相同內容。`);
  for (const field of configuredMeta.review_fields) if (reasons.includes(`field:${field.id}`)) notes.push(field.protect_label);
  if (viaDir) notes.push('有引用指向上層資料夾。');
  if (ephemeralOnly) notes.push('只有過程檔直接提到這份素材。');
  notes.push(tracked ? 'Git 歷史保留一份副本。' : '不在 Git 中，永久清除後無法從版本紀錄救回。');
  return { path, size: sidecars.reduce((size, p) => size + nodes.get(p)!.size, node.size), kind: asset.kind,
    zone: node.zone, role: node.role, git: node.git, sha256: fingerprints[sourceOf(path)!], sidecars, duplicates,
    risk: reasons.length ? 'protected' : viaDir || ephemeralOnly || (!tracked && !duplicates.length) ? 'review' : 'safe', reasons,
    evidence: evidence(path, reasons), notes };
}
