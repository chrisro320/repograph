import { Files, GitCommitHorizontal } from 'lucide-react';
import { RequestError, UserFacingError } from '../../api';
import type { Resource } from '../../api/hooks';
import { ArrowLink, Button, Empty, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { number, t } from '../../i18n';
import { Failure } from '../../shared/ui';

export function unavailable(error: unknown) {
  return error instanceof RequestError && (error.status === 501 || error.code === 'git_unavailable');
}

export function Unavailable({ retry }: { retry?: () => void }) {
  return <Empty page icon={GitCommitHorizontal} title={t.git.unavailable}
    action={<>{retry && <Button onClick={retry}>{t.common.retry}</Button>}<ArrowLink to={href('tree')}>{t.git.openStructure}</ArrowLink></>}>
    {t.git.unavailableHelp}</Empty>;
}

export function Pending({ resource, retry, label, missing }: {
  resource: Exclude<Resource<unknown>, { state: 'ready' }>; retry: () => void; label: string; missing?: string;
}) {
  if (resource.state === 'loading') return <Skeleton variant="rows" count={6} label={label} />;
  const { error } = resource;
  if (unavailable(error)) return <Unavailable retry={retry} />;
  return <Failure retry={retry} error={missing && error instanceof RequestError && error.status === 404 ? new UserFacingError(missing) : error} />;
}

export function FileTotal({ total, listed }: { total: number; listed?: number }) {
  return <span className="git-file-total" role="img" aria-label={listed === undefined ? t.git.fileCount(total) : t.git.commitFiles(total, listed)}>
    <Files size={14} aria-hidden="true" /><span aria-hidden="true">{number.format(total)}</span>
  </span>;
}

export function Delta({ added, deleted, hints = true }: { added: number; deleted: number; hints?: boolean }) {
  return <span className="git-delta"><span data-empty={added === 0 ? '' : undefined} title={hints ? t.git.addedLines(added) : undefined}><span className="visually-hidden">{t.git.addedLinesLabel}</span>+{number.format(added)}</span>
    <span data-empty={deleted === 0 ? '' : undefined} title={hints ? t.git.deletedLines(deleted) : undefined}><span className="visually-hidden">{t.git.deletedLinesLabel}</span>−{number.format(deleted)}</span></span>;
}
