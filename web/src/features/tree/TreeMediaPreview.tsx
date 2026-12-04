import type { AssetDetail } from '@contract';
import type { Resource } from '../../api/hooks';
import { Loading } from '../../design/ui';
import { MediaPreview } from '../../shared/previews';
import { Failure } from '../../shared/ui';

export function TreeMediaPreview({ resource, retry }: { resource: Resource<Pick<AssetDetail, 'path' | 'kind' | 'mtime'>>; retry: () => void }) {
  if (resource.state === 'loading') return <Loading>讀取預覽…</Loading>;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  return <MediaPreview kind={resource.data.kind} path={resource.data.path} mtime={resource.data.mtime} />;
}
