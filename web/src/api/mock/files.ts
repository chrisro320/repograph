import type { CoverPreview, FileExtracts, Ref, RefHit, RefSource, RefsResponse, TextFile, TreeNode } from '@contract';
import { cleanupAssets, cleanupNodes, fingerprints } from '../../../mock/snapshot/cleanup';
import { texts } from '../../../mock/snapshot/documents';
import { assets as curatedAssets, nodes as curatedNodes } from '../../../mock/snapshot/files';
import { worktreeDiff, worktreePreview } from '../../../mock/snapshot/git';
import { mediaRefs } from '../../../mock/snapshot/mediaRefs';
import { pagingAssets, pagingNodes } from '../../../mock/snapshot/paging';
import { refs as sampledRefs } from '../../../mock/snapshot/refs';
import { RequestError } from '../client';
import { entryPoint, graphCodeRefs } from './graphFixtures';
import { comparePath } from './order';
import { codeExtractState } from './plugins';
import { scenario } from './scenario';

export const isUnder = (path: string, parent: string) => path === parent || !parent || path.startsWith(`${parent}/`);
export const missing = (path: string): never => { throw new RequestError(404, 'not_found', path); };
const structureTexts: Record<string, TextFile> = {};
if (scenario === 'structure') {
  const examples = {
    'manifest.json': JSON.stringify({
      title: '專案目錄', directory: 'docs', active: true,
      options: { order: 'name', compact: false }, batches: Array.from({ length: 12 }, (_, i) => i + 1),
    }, null, 2),
    'invalid.json': '{"title": }',
  };
  for (const [path, content] of Object.entries(examples)) {
    structureTexts[path] = { path, content, language: 'json', size: new TextEncoder().encode(content).length, truncated: false };
  }
}
const structureNodes: Record<string, TreeNode> = Object.fromEntries(Object.values(structureTexts).map(({ path, size }) =>
  [path, { path, name: path, type: 'file', kind: 'data', size, files: null, zone: null, role: null, noise: false, has_children: false, git: null }]));
const extra = scenario === 'paging' ? pagingNodes : scenario === 'cleanup' ? cleanupNodes : structureNodes;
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

export const fileEdits = new Map<string, string | null>();
export type TextEdit = { text: TextFile; refs: Map<string, Ref> };
export const textEdits = new Map<string, TextEdit>();
export const refPosition = (ref: Ref) => JSON.stringify([ref.line, ref.col, ref.kind, ref.raw]);
export let fileGeneration = 0;
const originals = new Map<string, string>();
export function renameMedia(path: string, next: string) {
  if (!assets.has(path)) missing(path);
  renameFile(path, next);
}
export function renameFile(path: string, next: string) {
  const node = nodes.get(path) ?? missing(path);
  const asset = assets.get(path);
  if (nodes.has(next) || parent(path) !== parent(next)) throw new RequestError(409, 'conflict', next);
  const name = next.slice(next.lastIndexOf('/') + 1);
  const target = { ...node, path: next, name };
  const siblings = dirChildren.get(parent(path))!;
  siblings[siblings.findIndex(item => item.path === path)] = target;
  siblings.sort((a, b) => Number(a.type === 'file') - Number(b.type === 'file') || comparePath(a.name, b.name));
  nodes.delete(path);
  nodes.set(next, target);
  originalNodes.set(next, target);
  if (asset) {
    assets.delete(path);
    assets.set(next, { ...asset, path: next, name, ext: name.slice(name.lastIndexOf('.') + 1) });
  }
  if (fileEdits.has(path)) {
    const source = fileEdits.get(path)!;
    fileEdits.delete(path);
    fileEdits.set(next, source);
  }
  if (textEdits.has(path)) {
    const edit = textEdits.get(path)!;
    textEdits.delete(path);
    textEdits.set(next, { ...edit, text: { ...edit.text, path: next } });
  }
  const original = originals.get(path) ?? path;
  originals.delete(path);
  if (next !== original) originals.set(next, original);
  fingerprints[next] = fingerprints[original];
  fileGeneration++;
}
export function sourceOf(path: string): string | null {
  const source = fileEdits.get(path);
  return source === undefined ? path : source;
}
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
  const original = originals.get(source) ?? source;
  const text = textEdits.get(source)?.text ?? structureTexts[original] ?? texts[original];
  if (!text) throw new RequestError(415, 'bad_request', '此檔案沒有文字預覽。');
  return text.path === path ? text : { ...text, path };
}
const refs = [...sampledRefs.filter(ref => (ref.kind !== 'import' || ref.from === entryPoint)
  && (ref.target === null || !Object.hasOwn(mediaRefs, ref.target))), ...Object.values(mediaRefs).flat()]
  .sort((a, b) => comparePath(a.from, b.from) || a.line - b.line || a.col - b.col);
function liveRef(row: Ref): Ref {
  const ref = textEdits.get(row.from)?.refs.get(refPosition(row)) ?? row;
  return ref.target !== null && (fileEdits.get(ref.target) === null || ref.target_type === 'file' && !nodes.has(ref.target))
    ? { ...ref, target_type: 'missing', broken: true } : ref;
}

export function currentRefs() {
  return (codeExtractState() === 'ready' ? [...refs, ...graphCodeRefs] : refs).map(liveRef);
}

function refSource(ref: Ref): RefSource {
  const node = nodes.get(ref.from);
  if (node?.noise || node?.role === 'ephemeral') return 'ephemeral';
  return node?.role === 'experiment' || node?.role === 'tool' || node?.role === 'archive' || ref.strength === 'informal' ? 'informal' : 'official';
}

export function pathRefs(path: string): RefsResponse {
  const type = nodes.get(path)?.type ?? 'missing';
  const rows = currentRefs();
  const inbound: RefHit[] = [];
  for (const ref of rows) {
    if (ref.target === null) continue;
    const match = ref.target === path ? 'exact'
      : ref.target && ref.target_type === 'dir' && isUnder(path, ref.target) ? 'via_dir'
      : type === 'dir' && isUnder(ref.target, path) ? 'inside' : null;
    if (match) inbound.push({ ...ref, match, source: refSource(ref) });
  }
  return { path, type, inbound, outbound: rows.filter(ref => ref.from === path || type === 'dir' && isUnder(ref.from, path)) };
}

export function fileExtracts(path: string): FileExtracts {
  if (nodes.get(path)?.type !== 'file') return missing(path);
  return { path, contributions: [] };
}

export function localUrl(path: string) {
  return `${import.meta.env?.BASE_URL ?? './'}assets-local/${path.split('/').map(encodeURIComponent).join('/')}`;
}
export function mediaUrl(path: string, suffix: string) {
  const source = sourceOf(path);
  return localUrl(source === null ? `missing/${path}${suffix}` : `file/${originals.get(source) ?? source}${suffix}`);
}
export function capturedUrl(source: string) {
  const kind = originalNodes.get(source)?.kind;
  if (kind === 'image' || kind === 'model' || kind === 'video' || kind === 'audio') return localUrl(`file/${source}${kind === 'image' ? '.webp' : ''}`);
  const text = structureTexts[source] ?? texts[source];
  return text ? `data:text/plain;charset=utf-8,${encodeURIComponent(text.content)}` : localUrl(`file/${source}`);
}
export function fileUrl(path: string) {
  const sample = textEdits.get(path)?.text;
  if (sample) return `data:text/plain;charset=utf-8,${encodeURIComponent(sample.content)}`;
  const source = sourceOf(path);
  return source === null ? localUrl(`missing/${path}`) : capturedUrl(originals.get(source) ?? source);
}
