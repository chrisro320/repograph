import type { AssetDetail } from '@contract';
import type { Resource } from '../../api/hooks';
import { Loading } from '../../design/ui';
import { MediaPreview } from '../../shared/previews';
import { Failure } from '../../shared/ui';

export function TreeImagePreview({ resource, retry }: { resource: Resource<Pick<AssetDetail, 'path' | 'mtime'>>; retry: () => void }) {
  if (resource.state === 'loading') return <Loading>讀取圖片…</Loading>;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  return <MediaPreview kind="image" path={resource.data.path} mtime={resource.data.mtime} />;
}
