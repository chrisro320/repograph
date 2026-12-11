import { GitBranch } from 'lucide-react';
import { RequestError } from '../../api';
import type { Resource } from '../../api/hooks';
import { ArrowLink, Button, Empty, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { number } from '../../shared/format';
import { Failure } from '../../shared/ui';

export function unavailable(error: unknown) {
  return error instanceof RequestError && (error.status === 501 || error.code === 'git_unavailable');
}

export function Unavailable({ retry }: { retry?: () => void }) {
  return <div className="git-unavailable"><GitBranch size={24} aria-hidden="true" /><Empty title="無法使用 Git">
    目前目錄不是 Git 儲存庫，或本機沒有可用的 Git。仍可在專案結構中瀏覽檔案。</Empty>
    {retry && <Button onClick={retry}>重試</Button>} <ArrowLink to={href('tree')}>開啟專案結構</ArrowLink></div>;
}

export function Pending({ resource, retry, label, missing }: {
  resource: Exclude<Resource<unknown>, { state: 'ready' }>; retry: () => void; label: string; missing?: string;
}) {
  if (resource.state === 'loading') return <Skeleton variant="rows" count={6} label={label} />;
  const { error } = resource;
  if (unavailable(error)) return <Unavailable retry={retry} />;
  return <Failure retry={retry} error={missing && error instanceof RequestError && error.status === 404 ? new Error(missing) : error} />;
}

export function Delta({ added, deleted }: { added: number; deleted: number }) {
  return <span className="git-delta"><span data-empty={added === 0 ? '' : undefined} title={`新增 ${number.format(added)} 行`}><span className="visually-hidden">新增行數：</span>+{number.format(added)}</span>
    <span data-empty={deleted === 0 ? '' : undefined} title={`刪除 ${number.format(deleted)} 行`}><span className="visually-hidden">刪除行數：</span>−{number.format(deleted)}</span></span>;
}
