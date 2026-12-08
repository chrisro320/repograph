import { AudioLines, Box, FileImage, Film } from 'lucide-react';
import type { AssetItem, MediaKind } from '@contract';
import { ModelThumbnail } from './ModelThumbnail';
import { ContactImage } from './previews';

const kindLabels: Record<MediaKind, string> = { image: '圖', model: '模型', video: '影片', audio: '音訊' };
const kindIcons = { image: FileImage, model: Box, video: Film, audio: AudioLines };

export function SetThumb({ item, kind, width = 160, eager }: {
  item: Pick<AssetItem, 'path' | 'kind' | 'mtime' | 'size'> | undefined; kind: MediaKind; width?: number; eager?: boolean;
}) {
  const Icon = kindIcons[kind];
  const placeholder = <span className="set-thumb-token"><Icon size={20} aria-hidden="true" /><span className="visually-hidden">{kindLabels[kind]}</span></span>;
  return <span className="set-thumb">{!item ? placeholder : item.kind === 'image' || item.kind === 'video'
    ? <ContactImage path={item.path} kind={item.kind} mtime={item.mtime} w={width} eager={eager} />
    : item.kind === 'model' ? <ModelThumbnail path={item.path} mtime={item.mtime} size={item.size} fallback={placeholder} eager={eager} /> : placeholder}</span>;
}
