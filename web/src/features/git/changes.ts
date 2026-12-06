import type { ChangeEntry, CommitDetail, CommitFile, DiffSide, GitStatus } from '@contract';
import { WORKTREE } from './gitRoutes';

export type ChangedFile = CommitFile | ChangeEntry;
export const changeLabel = { added: '新增', modified: '修改', deleted: '刪除', renamed: '重新命名', copied: '複製',
  untracked: '新檔案', conflicted: '需要處理的衝突', typechange: '類型變更' } satisfies Record<ChangedFile['status'], string>;

export function filename(path: string) { return path.slice(path.lastIndexOf('/') + 1); }
export function version(rev: string) { return rev === WORKTREE ? '目前檔案' : rev === 'HEAD' ? '最新版本' : /^[\da-f]{8,}$/i.test(rev) ? rev.slice(0, 7) : rev; }

export function revisionFiles(data: CommitDetail | GitStatus | null, imagesOnly = false) {
  const files = data && ('changes' in data ? data.changes : data.files);
  return imagesOnly && files ? files.filter(file => file.kind === 'image') : files;
}

export function selectedRevisionPath(path: string | null, files: readonly ChangedFile[] | null, imagesOnly = false) {
  return (path && (!imagesOnly || files?.some(file => file.path === path)) ? path : files?.[0]?.path) ?? null;
}

interface RawUrls { fileUrl(path: string): string; blobUrl(rev: string, path: string): string }
export function sideUrl(side: DiffSide | null, urls: RawUrls): string | null {
  if (!side) return null;
  return side.rev === WORKTREE ? urls.fileUrl(side.path) : urls.blobUrl(side.rev, side.path);
}

export interface FileGroup { label: string; files: readonly ChangedFile[] }
export function worktreeGroups(changes: ChangeEntry[], imagesOnly = false): FileGroup[] {
  const staged: ChangeEntry[] = [], unstaged: ChangeEntry[] = [], untracked: ChangeEntry[] = [];
  for (const change of changes) {
    if (imagesOnly && change.kind !== 'image') continue;
    (change.status === 'untracked' ? untracked : change.staged ? staged : unstaged).push(change);
  }
  return [{ label: '已選入下次提交', files: staged }, { label: '其他已修改檔案', files: unstaged }, { label: '尚未加入版本記錄的新檔', files: untracked }];
}
