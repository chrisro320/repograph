import { t } from '../../i18n';
import type { ChangeEntry, CommitDetail, CommitFile, DiffSide, GitStatus } from '@contract';
import { WORKTREE } from './gitRoutes';

export type ChangedFile = CommitFile | ChangeEntry;
export const changeLabel = { added: t.git.statusAdded, modified: t.git.statusModified, deleted: t.git.statusDeleted, renamed: t.git.statusRenamed, copied: t.git.statusCopied,
  untracked: t.git.statusUntracked, conflicted: t.git.statusConflicted, typechange: t.git.statusTypeChange } satisfies Record<ChangedFile['status'], string>;

export function filename(path: string) { return path.slice(path.lastIndexOf('/') + 1); }
export function version(rev: string) { return rev === WORKTREE ? t.git.currentFile : rev === 'HEAD' ? t.git.latestVersion : /^[\da-f]{8,}$/i.test(rev) ? rev.slice(0, 7) : rev; }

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
  return [{ label: t.git.staged, files: staged }, { label: t.git.unstaged, files: unstaged }, { label: t.git.untracked, files: untracked }];
}
