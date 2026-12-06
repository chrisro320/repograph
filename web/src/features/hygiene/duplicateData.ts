import type { AssetDetail, DuplicateGroup, FileKind, RefHit, TreeNode } from '@contract';
import { loadRead, thumbUrl } from '../../api';
import { imageState, prepareImage } from '../../shared/imagePreparation';

type CopyAsset = Pick<AssetDetail, 'path' | 'name' | 'kind' | 'mtime' | 'zone' | 'protect' | 'dup_group' | 'cleanup'>;
export interface DuplicateCopy { path: string; asset?: CopyAsset; file?: TreeNode; refs?: RefHit[] }
export interface DuplicateContext { scanVersion: number; revision: string | null }
export interface Evidence { copies: ReadonlyMap<string, DuplicateCopy>; cover?: CopyAsset }
interface Prepared { key: string; data?: Evidence; pending?: Promise<void> }

const retained = new WeakMap<DuplicateGroup, Prepared>();
const media: Partial<Record<FileKind, true>> = { image: true, video: true, audio: true, model: true };
export const duplicateThumb = 288;
const evidenceKey = ({ scanVersion, revision }: DuplicateContext) => `${scanVersion}:${revision ?? ''}`;

export function preparedDuplicates(group: DuplicateGroup, context: DuplicateContext) {
  const entry = retained.get(group);
  return { data: entry?.data, fresh: entry?.key === evidenceKey(context) && !entry.pending };
}

export function prepareDuplicates(group: DuplicateGroup, context: DuplicateContext) {
  const previous = retained.get(group);
  const key = evidenceKey(context);
  if (previous?.key === key) return previous.pending;
  const entry: Prepared = { key, data: previous?.data };
  retained.set(group, entry);
  entry.pending = readCopies(group).then(async copies => {
    const assets = [...copies.values()].flatMap(copy => copy.asset?.kind === 'image' || copy.asset?.kind === 'video' ? [copy.asset] : []);
    const keep = suggestedCopy(copies);
    const best = assets.findIndex(asset => asset.path === keep);
    if (best > 0) assets.unshift(assets.splice(best, 1)[0]);
    let cover: CopyAsset | undefined;
    for (const asset of assets) {
      const src = thumbUrl(asset.path, duplicateThumb, asset.mtime);
      await prepareImage(src);
      if (imageState(src) === 'ready') { cover = asset; break; }
    }
    entry.data = { copies, cover };
    entry.pending = undefined;
  });
  return entry.pending;
}

async function readCopies(group: DuplicateGroup) {
  const directories = new Map(group.paths.map(path => [path, path.slice(0, Math.max(0, path.lastIndexOf('/')))]));
  const folders = new Map([...new Set(directories.values())].map(dir => [dir, loadRead('tree', [dir, true]).catch(() => undefined)]));
  const list = await Promise.all(Array.from(directories, async ([path, dir]): Promise<DuplicateCopy> => {
    const folder = await folders.get(dir);
    const file = folder?.children.find(node => node.path === path && node.type === 'file');
    const asset = !file || (file.kind && media[file.kind]) ? await loadRead('asset', [path]).catch(() => undefined) : undefined;
    const refs = asset?.refs ?? (file ? (await loadRead('refs', [path]).catch(() => undefined))?.inbound : undefined);
    return { path, asset, file, refs };
  }));
  return new Map(list.map(copy => [copy.path, copy]));
}

function keepPriority({ asset, file }: DuplicateCopy) {
  if (asset?.protect.includes('used')) return 5;
  if (asset?.protect.includes('approved')) return 4;
  if (asset?.protect.some(reason => reason.startsWith('field:'))) return 3;
  if (file?.role === 'canonical') return 2;
  if (asset?.protect.includes('protected_zone') || file?.role === 'production' || file?.role === 'code') return 1;
  return 0;
}

export function suggestedCopy(copies: ReadonlyMap<string, DuplicateCopy>): string | undefined {
  let best = 0;
  let keep: string | undefined;
  for (const copy of copies.values()) {
    if ((!copy.asset && !copy.file) || (copy.file?.kind && media[copy.file.kind] && !copy.asset)) return;
    const rank = keepPriority(copy);
    if (rank > best) { keep = copy.path; best = rank; }
    else if (rank === best) keep = undefined;
  }
  return keep;
}

export function duplicateSelection(group: DuplicateGroup, copies: Evidence['copies'] | undefined, picked: ReadonlySet<string>) {
  const eligible = new Set<string>();
  let outsideBasket = 0;
  for (const copy of copies?.values() ?? []) {
    if (copy.asset?.dup_group === group.hash || (copy.file?.kind && !media[copy.file.kind])) {
      if (copy.asset?.cleanup !== 'to_clean') outsideBasket++;
      if (copy.asset?.dup_group === group.hash && !copy.asset.protect.length && copy.asset.cleanup !== 'to_clean') eligible.add(copy.path);
    }
  }
  const paths = [...picked].filter(path => eligible.has(path));
  const limit = Math.max(0, outsideBasket - 1);
  const valid = paths.length <= limit;
  return { eligible, paths, limit, valid, bytes: valid ? group.size * paths.length : 0 };
}
