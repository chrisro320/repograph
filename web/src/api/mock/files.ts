import type { CoverPreview, Ref, RefHit, RefsResponse, TreeNode } from '@contract';
import { cleanupAssets, cleanupNodes } from '../../../mock/snapshot/cleanup';
import { texts } from '../../../mock/snapshot/documents';
import { assets as curatedAssets, nodes as curatedNodes } from '../../../mock/snapshot/files';
import { worktreeDiff, worktreePreview } from '../../../mock/snapshot/git';
import { mediaRefs } from '../../../mock/snapshot/mediaRefs';
import { pagingAssets, pagingNodes } from '../../../mock/snapshot/paging';
import { refs as sampledRefs } from '../../../mock/snapshot/refs';
import { RequestError } from '../client';
import { comparePath } from './order';
import { scenario } from './scenario';

export const isUnder = (path: string, parent: string) => path === parent || !parent || path.startsWith(`${parent}/`);
export const missing = (path: string): never => { throw new RequestError(404, 'not_found', `找不到 ${path}`); };
const extra = scenario === 'paging' ? pagingNodes : scenario === 'cleanup' ? cleanupNodes : {};
export const originalNodes = new Map(Object.entries({ ...curatedNodes, ...extra }));
export const nodes = new Map(originalNodes);
export const assets = new Map([...curatedAssets, ...(scenario === 'paging' ? pagingAssets : scenario === 'cleanup' ? cleanupAssets : [])]
  .map(asset => [asset.path, asset]));
const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const dirChildren = new Map<string, TreeNode[]>();
for (const node of originalNodes.values()) {
  if (!node.path) continue;
  const dir = parent(node.path);
  const kids = dirChildren.get(dir) ?? [];
  kids.push(node);
  dirChildren.set(dir, kids);
}
for (const kids of dirChildren.values()) kids.sort((a, b) => Number(a.type === 'file') - Number(b.type === 'file') || comparePath(a.name, b.name));

// The writable filesystem is an overlay of immutable captured bytes. Null is a removed file.
// Manifests keep source keys, so a second file at the same destination cannot replace held content.
export const fileEdits = new Map<string, string | null>();
export let fileGeneration = 0;
export function sourceOf(path: string): string | null {
  const source = fileEdits.get(path);
  return source === undefined ? path : source;
}
/** Use a retained raster, including its current overlay bytes and thumbnail generation. */
export function rasterCover(path: string): CoverPreview | null {
  const source = sourceOf(path);
  const image = source === null ? undefined : assets.get(source);
  return image?.kind === 'image' && image.ext !== 'svg' && nodes.has(path) ? { path, mtime: image.mtime } : null;
}
export function setFileSource(path: string, source: string | null) {
  if (sourceOf(path) === source) return;
  const original = originalNodes.get(path) ?? missing(path);
  const before = nodes.get(path);
  const bytes = source === null ? null : originalNodes.get(source) ?? missing(source);
  if (bytes) nodes.set(path, source === path ? original : { ...original, size: bytes.size });
  else nodes.delete(path);
  if (source === path) fileEdits.delete(path);
  else fileEdits.set(path, source);
  fileGeneration++;
  const sizeDelta = (bytes?.size ?? 0) - (before?.size ?? 0);
  const fileDelta = Number(!!bytes) - Number(!!before);
  for (let dir = parent(path);; dir = parent(dir)) {
    const node = nodes.get(dir)!;
    nodes.set(dir, { ...node, size: node.size + sizeDelta, files: node.files! + fileDelta,
      has_children: !!dirChildren.get(dir)?.some(child => nodes.has(child.path)) });
    if (!dir) break;
  }
}
if (scenario === 'git-worktree') setFileSource(worktreeDiff.path, worktreePreview);

export function treeChildren(path: string, includeNoise: boolean) {
  if (nodes.get(path)?.type !== 'dir') missing(path);
  return (dirChildren.get(path) ?? []).flatMap(child => {
    const node = nodes.get(child.path);
    return node && (includeNoise || !node.noise) ? [node] : [];
  });
}
export function textFile(path: string) {
  const source = sourceOf(path);
  if (source === null || !nodes.has(path)) return missing(path);
  const text = texts[source];
  if (!text) throw new RequestError(415, 'bad_request', '此檔案沒有文字預覽。');
  return source === path ? text : { ...text, path };
}
// The complete media hits supersede the small document excerpt parser at those targets.
const refs = [...sampledRefs.filter(ref => ref.target === null || !Object.hasOwn(mediaRefs, ref.target)), ...Object.values(mediaRefs).flat()]
  .sort((a, b) => comparePath(a.from, b.from) || a.line - b.line || a.col - b.col);
const liveRef = (ref: Ref): Ref => ref.target !== null && fileEdits.get(ref.target) === null
  ? { ...ref, target_type: 'missing', broken: true } : ref;

export function pathRefs(path: string): RefsResponse {
  const type = nodes.get(path)?.type ?? 'missing';
  const inbound: RefHit[] = [];
  for (const ref of refs) {
    if (ref.target === path) inbound.push({ ...liveRef(ref), match: 'exact' });
    else if (ref.target !== null) {
      if (ref.target && ref.target_type === 'dir' && isUnder(path, ref.target)) inbound.push({ ...ref, match: 'via_dir' });
      else if (type === 'dir' && isUnder(ref.target, path)) inbound.push({ ...liveRef(ref), match: 'inside' });
    }
  }
  return { path, type, inbound, outbound: refs.filter(ref => ref.from === path || type === 'dir' && isUnder(ref.from, path)).map(liveRef) };
}
export function localUrl(path: string) {
  return `${import.meta.env?.BASE_URL ?? './'}assets-local/${path.split('/').map(encodeURIComponent).join('/')}`;
}
export function mediaUrl(path: string, suffix: string) {
  const source = sourceOf(path);
  return localUrl(source === null ? `missing/${path}${suffix}` : `file/${source}${suffix}`);
}
export function capturedUrl(source: string) {
  const kind = originalNodes.get(source)?.kind;
  if (kind === 'image' || kind === 'model' || kind === 'video') return localUrl(`file/${source}${kind === 'image' ? '.webp' : ''}`);
  const text = texts[source];
  return text ? `data:text/plain;charset=utf-8,${encodeURIComponent(text.content)}` : localUrl(`file/${source}`);
}
export function fileUrl(path: string) {
  const source = sourceOf(path);
  return source === null ? localUrl(`missing/${path}`) : capturedUrl(source);
}
