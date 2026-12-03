import { href } from '../../routes';

export const HISTORY_LIMIT = 6;
export const WORKTREE = 'WORKTREE';
export interface GitLocation {
  rev: string | null;
  path: string | null;
  mode: 'split' | 'wipe';
  skip: number;
  filePage: number; // 0 opens the page containing the selected file.
  part: number;
}

function natural(value: string | null) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

export function readGitLocation(params: URLSearchParams): GitLocation {
  const path = params.get('path') || null;
  return {
    rev: params.get('worktree') === '1' ? WORKTREE : params.get('sha') || (path ? WORKTREE : null),
    path, mode: params.get('mode') === 'wipe' ? 'wipe' : 'split', skip: natural(params.get('skip')),
    filePage: natural(params.get('files')), part: natural(params.get('part')) || 1,
  };
}

export function gitHref({ rev, path, mode, skip, filePage, part }: Partial<GitLocation> = {}) {
  return href('git', { sha: rev === WORKTREE ? null : rev, worktree: rev === WORKTREE ? 1 : null, path,
    mode: mode === 'wipe' ? mode : null, skip: skip || null, files: filePage || null, part: part && part > 1 ? part : null });
}
