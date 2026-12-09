import type { TreeNode } from '@contract';
import { loadRead, thumbUrl } from '../../api';
import { prepareImage } from '../../shared/imagePreparation';
import { prepareMarkdownImages } from '../../shared/MarkdownPreview';
import { UNZONED } from '../../shared/zones';
import { readModuleLocation } from './moduleState';
import { firstOpenFolders, folderTrail, isTreeText, parentPath, readOpenFolders, readTreeLocation, visibleTreeNode } from './treeState';

export async function prepareTree(params: URLSearchParams, repoRoot: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const graph = readModuleLocation(params);
  if (graph.modules) {
    await loadRead('modules', [{ scope: graph.scope, docs: graph.docs || undefined }]).catch(() => undefined);
    return;
  }
  const [overviewResult, rootResult] = await Promise.allSettled([loadRead('overview', []), loadRead('tree', ['', true])]);
  if (signal.aborted || rootResult.status !== 'fulfilled') return;
  const root = rootResult.value;
  const overview = overviewResult.status === 'fulfilled' ? overviewResult.value : null;
  const route = readTreeLocation(params, overview);
  const { zone, zoneMeta, path, target, includeNoise, line, heading } = route;
  const parent = parentPath(target);
  const listing = parent ? loadRead('tree', [parent, true]) : Promise.resolve(root);
  const node = target ? await listing.then(data => data.children.find(child => child.path === target), () => undefined) : undefined;
  if (signal.aborted) return;

  const saved = readOpenFolders(repoRoot);
  const open = target ? folderTrail(node?.type === 'dir' ? target : parent) : saved ?? firstOpenFolders(root.children, overview, includeNoise);
  if (target && saved) for (const folder of saved) open.add(folder);
  const visibility = { ...route, noiseFolder: path && node?.type === 'dir' && node.noise ? target : undefined };

  async function prepareBranches(nodes: TreeNode[], unzoned?: boolean) {
    if (signal.aborted) return;
    const pending = [];
    for (const child of nodes) {
      if (!child.has_children || !open.has(child.path) || !visibleTreeNode(child, visibility, unzoned)) continue;
      const branch = child.path === parent ? listing : loadRead('tree', [child.path, true]);
      pending.push(branch.then(data => prepareBranches(data.children)));
    }
    await Promise.allSettled(pending);
  }

  async function preparePreview(file: TreeNode) {
    if (isTreeText(file)) {
      const text = await loadRead('text', [file.path]);
      if (!signal.aborted && text.language === 'markdown' && line === null && heading === null) {
        await prepareMarkdownImages(text.content, file.path, signal);
      }
    } else {
      const asset = await loadRead('asset', [file.path]);
      if (!signal.aborted && asset.kind === 'image') await prepareImage(thumbUrl(asset.path, 640, asset.mtime));
    }
  }

  const selected = path;
  const impact = selected && (node?.type === 'dir' || params.get('tab') === 'impact');
  await Promise.allSettled([
    zoneMeta?.files !== 0 && open.has('') ? prepareBranches(root.children, zone === UNZONED) : undefined,
    selected && !impact ? loadRead('refs', [selected]) : undefined,
    impact ? loadRead('impact', [selected, includeNoise]) : selected && node?.type === 'file' ? preparePreview(node) : undefined,
  ]);
}
