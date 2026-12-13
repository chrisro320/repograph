import { blobUrl, currentMeta, fileUrl, loadHistory, loadRead, RequestError } from '../../api';
import { prepareImage } from '../../shared/imagePreparation';
import { revisionFiles, selectedRevisionPath, sideUrl } from './changes';
import { logQuery, readGitLocation, WORKTREE } from './gitRoutes';

const raw = { fileUrl, blobUrl };

export async function prepareGit(params: URLSearchParams, _repoRoot: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted || currentMeta()?.git_available === false) return;
  const route = readGitLocation(params);
  const { rev, path, imagesOnly } = route;
  if (!rev) {
    await Promise.allSettled([loadRead('gitSummary', []), loadHistory(logQuery(route))]);
    return;
  }
  const [revision] = await Promise.allSettled([rev === WORKTREE ? loadRead('gitStatus', []) : loadRead('gitCommit', [rev])]);
  if (revision.status === 'rejected' && revision.reason instanceof RequestError && revision.reason.status === 404) throw revision.reason;
  if (signal.aborted || revision.status !== 'fulfilled') return;
  const selected = selectedRevisionPath(path, revisionFiles(revision.value, imagesOnly), imagesOnly);
  if (!selected) return;
  const [comparison] = await Promise.allSettled([loadRead('gitDiff', [selected, rev])]);
  if (signal.aborted || comparison.status !== 'fulfilled') return;
  const diff = comparison.value;
  if (!diff.binary || diff.kind !== 'image') return;
  const before = sideUrl(diff.before, raw), after = sideUrl(diff.after, raw);
  await Promise.allSettled([before ? prepareImage(before) : undefined, after ? prepareImage(after) : undefined]);
}
