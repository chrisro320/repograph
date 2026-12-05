import type { TreeNode } from '@contract';
import { loadRead, thumbUrl } from '../../api';
import { prepareImage } from '../../shared/imagePreparation';
import { prepareMarkdownImages } from '../../shared/MarkdownPreview';
import { UNZONED } from '../../shared/zones';
import { treePreviewScene } from '../../routes';
import { firstOpenFolders, folderTrail, isTreeText, parentPath, readOpenFolders, readTreeLocation, visibleTreeNode } from './treeState';

export async function prepareTree(params: URLSearchParams, repoRoot: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const status = loadRead('previewStatus', []).catch(() => undefined);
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

  async function prepareBranches(nodes: TreeNode[], unzoned?: boolean) {
    if (signal.aborted) return;
    const pending = [];
    for (const child of nodes) {
      if (!child.has_children || !open.has(child.path) || !visibleTreeNode(child, route, unzoned)) continue;
      const branch = child.path === parent ? listing : loadRead('tree', [child.path, true]);
      pending.push(branch.then(data => prepareBranches(data.children)));
    }
    await Promise.allSettled(pending);
  }

  async function preparePreview(file: TreeNode, hasReference = line !== null || heading !== null) {
    if (isTreeText(file)) {
      const text = await loadRead('text', [file.path]);
      if (!signal.aborted && text.language === 'markdown' && !hasReference) {
        await prepareMarkdownImages(text.content, file.path, signal);
      }
    } else {
      const asset = await loadRead('asset', [file.path]);
      if (!signal.aborted && asset.kind === 'image') await prepareImage(thumbUrl(asset.path, 640, asset.mtime));
    }
  }

  const selected = node?.type !== 'dir' ? path : '';
  const scene = treePreviewScene(params);
  const sceneListing = scene && (scene !== selected || line !== null || heading !== null)
    ? loadRead('tree', [parentPath(scene), true]) : null;
  await Promise.allSettled([
    status,
    zoneMeta?.files !== 0 && open.has('') ? prepareBranches(root.children, zone === UNZONED) : undefined,
    selected ? loadRead('refs', [selected]) : undefined,
    selected && node?.type === 'file' ? preparePreview(node) : undefined,
    sceneListing?.then(data => {
      const sceneFile = data.children.find(child => child.path === scene && child.type === 'file');
      if (sceneFile && !signal.aborted) return preparePreview(sceneFile, false);
    }),
    sceneListing && scene ? loadRead('refs', [scene]) : undefined,
  ]);
}
