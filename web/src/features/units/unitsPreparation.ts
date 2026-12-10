import { loadRead, RequestError, thumbUrl } from '../../api';
import { prepareImage } from '../../shared/imagePreparation';
import { modelThumbnailKey, prepareModelThumbnail } from '../../shared/modelThumbnailCache';

export async function prepareUnits(params: URLSearchParams, repoRoot: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const typeId = params.get('type');
  const id = params.get('id');
  const [list, detail] = await Promise.allSettled([loadRead('units', []), typeId && id ? loadRead('unit', [typeId, id]) : undefined]);
  if (detail.status === 'rejected' && detail.reason instanceof RequestError && detail.reason.status === 404) throw detail.reason;
  if (signal.aborted || list.status !== 'fulfilled' || detail.status !== 'fulfilled' || !detail.value ||
    !list.value.types.some(type => type.id === typeId)) return;

  await Promise.allSettled(detail.value.media.map(item => {
    if (signal.aborted) return;
    if (item.kind === 'image' || item.kind === 'video') return prepareImage(thumbUrl(item.path, 320, item.mtime));
    if (item.kind === 'model' && /\.(glb|gltf)$/i.test(item.path)) {
      return prepareModelThumbnail(modelThumbnailKey(repoRoot, item.path, item.mtime, item.size), item.path, signal);
    }
  }));
}
