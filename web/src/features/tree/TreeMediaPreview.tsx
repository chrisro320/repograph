import { t } from '../../i18n';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { AssetDetail } from '@contract';
import { thumbUrl } from '../../api';
import { useRead } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { Skeleton } from '../../design/ui';
import { imageState, prepareImage, watchImage } from '../../shared/imagePreparation';
import { MediaPreview } from '../../shared/previews';
import { Failure } from '../../shared/ui';

export type TreeMediaRead = { resource: Resource<AssetDetail>; retry: () => void };

export function useTreeMediaPreview(path: string | null): TreeMediaRead {
  const { resource, retry } = useRead('asset', path ? [path] : null);
  const asset = resource.state === 'ready' ? resource.data : null;
  const source = asset?.kind === 'image' ? thumbUrl(asset.path, 640, asset.mtime) : null;
  const subscribe = useCallback((notify: () => void) => source ? watchImage(source, notify) : () => {}, [source]);
  const pending = useSyncExternalStore(subscribe, () => source !== null && imageState(source) === 'pending');
  useEffect(() => { if (source && pending) void prepareImage(source); }, [source, pending]);
  return { resource: pending ? { state: 'loading' } : resource, retry };
}

export function TreeMediaPreview({ resource, retry }: TreeMediaRead) {
  if (resource.state === 'loading') return <Skeleton variant="media" label={t.tree.loadingPreview} />;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  return <MediaPreview kind={resource.data.kind} path={resource.data.path} mtime={resource.data.mtime} />;
}
