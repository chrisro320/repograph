import type { AssetItem, SetDetail } from '@contract';
import { api } from '../api';
import { t } from '../i18n';
import type { ManageNotice } from './manageNotice';

export type MemberSet = Pick<SetDetail, 'id' | 'title' | 'revision'>;

export function draggedMemberPaths(path: string, members: readonly Pick<AssetItem, 'path'>[], selected: ReadonlySet<string>): string[] {
  return selected.has(path) ? members.filter(member => selected.has(member.path)).map(member => member.path) : [path];
}

export interface LiftTarget { id: string; label: string; revision: string }

export async function liftMembers(target: LiftTarget, paths: string[], singleName?: string): Promise<ManageNotice> {
  const result = await api.moveAssets({ category: target.id, paths, sets: [] }, target.revision);
  return {
    message: paths.length === 1 && singleName ? t.assets.taxonomy.movedItem(singleName, target.label) : t.assets.taxonomy.movedCount(paths.length, target.label),
    undoable: result.revision !== target.revision,
  };
}

export async function removeSetMembers(set: MemberSet, paths: string[], singleName?: string): Promise<ManageNotice> {
  const result = await api.patchSet(set.id, { remove: paths }, set.revision);
  const title = paths.length === 1 && singleName ? t.shared.objectActions.quotedName(singleName) : t.shared.objectActions.assetCount(paths.length);
  return { message: t.shared.objectActions.removedFromSet(title, set.title, !result.item), undoable: result.revision !== set.revision };
}
