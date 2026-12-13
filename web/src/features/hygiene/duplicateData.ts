import type { AssetDetail, DuplicateGroup, FileKind, RefHit, TreeNode } from '@contract';
import { loadRead, thumbUrl } from '../../api';
import { imageState, prepareImage } from '../../shared/imagePreparation';

type CopyAsset = Pick<AssetDetail, 'path' | 'name' | 'kind' | 'mtime' | 'zone' | 'protect' | 'dup_group' | 'cleanup'>
  & Partial<Pick<AssetDetail, 'set' | 'content_changed'>>;
export interface DuplicateCopy { path: string; asset?: CopyAsset; file?: TreeNode; refs?: RefHit[]; planned?: boolean }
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
  const planned = loadRead('planned', []).then(({ items }) => new Set(items.map(item => item.target_path))).catch(() => undefined);
  const list = await Promise.all(Array.from(directories, async ([path, dir]): Promise<DuplicateCopy> => {
    const folder = await folders.get(dir);
    const file = folder?.children.find(node => node.path === path && node.type === 'file');
    const asset = !file || (file.kind && media[file.kind]) ? await loadRead('asset', [path]).catch(() => undefined) : undefined;
    const links = !asset && file ? await loadRead('refs', [path]).catch(() => undefined) : undefined;
    const refs = asset?.refs ?? (links?.type === 'file' && links.path === path ? links.inbound : undefined);
    return { path, asset, file, refs, planned: (await planned)?.has(path) ?? true };
  }));
  return new Map(list.map(copy => [copy.path, copy]));
}

function keepPriority({ asset, file, refs }: DuplicateCopy) {
  if (asset?.protect.includes('used') || refs?.some(r => r.match === 'exact' && r.source === 'official' && r.strength !== 'informal')) return 5;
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
    if (copy.file?.noise || copy.asset?.cleanup) continue;
    const rank = keepPriority(copy);
    if (rank > best) { keep = copy.path; best = rank; }
    else if (rank === best) keep = undefined;
  }
  return keep;
}

function knownCopy(group: DuplicateGroup, copy: DuplicateCopy) {
  const { path, asset, file } = copy;
  if (file?.noise || (file && (file.path !== path || file.type !== 'file' || file.size !== group.size))) return false;
  if (asset) return asset.path === path && asset.dup_group === group.hash;
  return !!file?.kind && !media[file.kind];
}

export function duplicateRepair(group: DuplicateGroup, copies: Evidence['copies'] | undefined, choice?: string) {
  const keepers = new Set<string>();
  const movable = new Set<string>();
  let complete = !!copies;
  for (const path of group.paths) {
    const copy = copies?.get(path);
    if (!copy || copy.path !== path || !knownCopy(group, copy) || !copy.file || !copy.refs) {
      complete = false;
      continue;
    }
    const { asset, file, refs } = copy;
    if (group.noise || asset?.cleanup || /(^|\/)(\.git|\.repograph)(\/|$)/i.test(path)) continue;
    keepers.add(path);
    if (!refs.length && !asset?.protect.length && !asset?.content_changed && asset?.set?.state !== 'confirmed' && !copy.planned
      && file.role !== 'canonical' && file.role !== 'production' && file.role !== 'code' && file.role !== 'ephemeral'
      && !/(^|\/)(repograph\.toml|\.gitignore|\.gitattributes|\.gitmodules|\.ignore)$/.test(path)) movable.add(path);
  }
  const suggestion = complete && copies ? suggestedCopy(copies) : undefined;
  const proposed = choice ?? suggestion;
  const keep = proposed && keepers.has(proposed) ? proposed : undefined;
  const paths = keep ? [...movable].filter(path => path !== keep) : [];
  const skipped = group.paths.filter(path => path !== keep && !movable.has(path)).length;
  return { keepers, movable, keep, suggested: !!keep && !choice, paths, skipped, bytes: group.size * paths.length };
}

export function duplicateSelection(group: DuplicateGroup, copies: Evidence['copies'] | undefined, picked: ReadonlySet<string>, keep?: string) {
  const eligible = new Set<string>();
  let outsideBasket = 0;
  for (const path of group.paths) {
    const copy = copies?.get(path);
    if (!copy || copy.path !== path || !knownCopy(group, copy) || copy.asset?.cleanup) continue;
    outsideBasket++;
    if (path !== keep && copy.asset && !copy.asset.protect.length) eligible.add(path);
  }
  const paths = [...picked].filter(path => eligible.has(path));
  const limit = Math.max(0, outsideBasket - 1);
  const valid = paths.length <= limit;
  return { eligible, paths, limit, valid, bytes: valid ? group.size * paths.length : 0 };
}
