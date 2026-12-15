import type { AssetItem } from '@contract';

export interface PathSelection {
  paths: ReadonlySet<string>;
  anchor: string | null;
}

export const emptyPathSelection: PathSelection = { paths: new Set(), anchor: null };

export function togglePathSelection(selection: PathSelection, ordered: readonly Pick<AssetItem, 'path'>[], index: number, range: boolean): PathSelection {
  const { path } = ordered[index];
  const paths = new Set(selection.paths);
  const from = range && selection.anchor !== null ? ordered.findIndex(item => item.path === selection.anchor) : -1;
  if (from >= 0) {
    for (let i = Math.min(from, index); i <= Math.max(from, index); i++) paths.add(ordered[i].path);
    return { paths, anchor: selection.anchor };
  }
  if (!paths.delete(path)) paths.add(path);
  return { paths, anchor: path };
}

export function extendPathSelection(selection: PathSelection, members: readonly Pick<AssetItem, 'path'>[]): PathSelection {
  const paths = new Set(selection.paths);
  for (const { path } of members) paths.add(path);
  return { paths, anchor: null };
}
