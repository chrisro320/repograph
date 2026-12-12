import type { CommitDetail, CommitNote, GitLog } from '@contract';
import { commits } from '../../../mock/snapshot/git';
import type { LogQuery } from '../client';
import { advanceGitLanes } from '../gitLanes';
import { isUnder, missing } from './files';
import { scenario } from './scenario';

const branch = scenario === 'git-worktree' ? 'fixture/git-worktree' : 'main';
const review: CommitDetail = {
  sha: 'cba7a355a0afe8e9d6509f53168c3c327eaefc62', short: 'cba7a35', author: commits[0].author, date: '2026-11-20T08:00:00Z',
  subject: 'Record the chart viewer review', body: 'The field team has approved the existing viewer.',
  parents: [commits[6].sha], files: [], files_changed: 0, insertions: 0, deletions: 0,
};
const merge: CommitDetail = {
  ...review, sha: 'b20eeef81f53154cddcc0a2a4f03d93c14e34e48', short: 'b20eeef', date: '2026-11-26T09:30:00Z',
  subject: 'Merge the field review into integration', body: 'Include the review checkpoint with the latest charts.',
  parents: [commits[0].sha, review.sha],
};
const all = [merge, ...commits.slice(0, 6), review, ...commits.slice(6)];
const branches = new Map([
  [`refs/heads/${branch}`, commits], ['refs/heads/integration', all],
  ['refs/remotes/origin/review', [review, ...commits.slice(6)]],
]);
const refs = new Map([
  [commits[0], `HEAD -> ${branch}`], [merge, 'integration'], [review, 'origin/review'], [commits[6], 'tag: viewer-v1'],
]);

export const commitNotes = new Map<string, CommitNote>();
export const commitOf = (sha: string) => all.find(commit => commit.sha.startsWith(sha)) ?? missing(sha);

function previewText(value: string) {
  const chars = Array.from(value.trim());
  return chars.length > 320 ? `${chars.slice(0, 320).join('')}…` : chars.join('');
}

export function mockLog({ limit = 50, skip = 0, path, scope = 'current', q = '' }: LogQuery = {}): GitLog {
  const source = scope === 'current' ? commits : scope === 'all' ? all : branches.get(scope) ?? missing(scope);
  const query = q.trim().toLowerCase();
  const matches = source.filter(commit => (!path || commit.files.some(file => isUnder(file.path, path))) &&
    (!query || [commit.author, commit.subject, commit.body].some(text => text.toLowerCase().includes(query)) ||
      (query.length >= 4 && commit.sha.startsWith(query))));
  const end = skip + Math.min(200, limit);
  const lanes: (string | null)[] | null = path || query ? null : [];
  if (lanes) for (const commit of matches.slice(0, skip)) advanceGitLanes(lanes, commit);
  return { branches: [...branches.keys()], lanes, has_more: end < matches.length,
    commits: matches.slice(skip, end).map(commit => {
      const { sha, short, author, date, subject, parents } = commit;
      const files = path ? commit.files.filter(file => isUnder(file.path, path)) : commit.files;
      return { sha, short, author, date, subject, parents, files_changed: files.length,
        insertions: files.reduce((sum, file) => sum + (file.additions ?? 0), 0),
        deletions: files.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
        body_preview: previewText(commit.body), decorations: refs.get(commit) ?? '',
        sample_paths: files.slice(0, 4).map(file => file.path),
        cached_summary: previewText(commitNotes.get(commit.sha)?.text ?? '') || null };
    }) };
}
