import { useRead } from '../api/hooks';
import { SetThumb } from './SetThumb';

export function JudgeThumbnail({ path }: { path: string }) {
  const { resource } = useRead('asset', [path]);
  const item = resource.state === 'ready' ? resource.data : undefined;
  return <span className="judge-thumb"><SetThumb item={item} kind={item?.kind ?? 'image'} /></span>;
}
