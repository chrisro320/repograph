import { href } from '../../routes';

export const HISTORY_LIMIT = 32;
export const WORKTREE = 'WORKTREE';
export interface GitLocation {
  rev: string | null;
  path: string | null;
  skip: number;
  scope: string;
  q: string;
  filePage: number;
  part: number;
  imagesOnly: boolean;
}

function natural(value: string | null) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

export function readGitLocation(params: URLSearchParams): GitLocation {
  const path = params.get('path') || null;
  return {
    rev: params.get('worktree') === '1' ? WORKTREE : params.get('sha') || (path ? WORKTREE : null),
    path, skip: natural(params.get('skip')),
    scope: params.get('scope') || 'current', q: params.get('q')?.trim() || '',
    filePage: natural(params.get('files')), part: natural(params.get('part')) || 1,
    imagesOnly: params.get('images') === '1',
  };
}

export type HistoryLocation = Pick<GitLocation, 'skip' | 'scope' | 'q'>;

export function logQuery({ skip, scope, q }: HistoryLocation) {
  return { limit: HISTORY_LIMIT, skip, scope: scope === 'current' ? undefined : scope, q: q || undefined };
}

export function gitHref({ rev, path, skip, scope, q, filePage, part, imagesOnly }: Partial<GitLocation> = {}) {
  return href('git', { sha: rev === WORKTREE ? null : rev, worktree: rev === WORKTREE ? 1 : null, path,
    skip: skip || null, scope: scope === 'current' ? null : scope, q, files: filePage || null, part: part && part > 1 ? part : null,
    images: imagesOnly ? 1 : null });
}
