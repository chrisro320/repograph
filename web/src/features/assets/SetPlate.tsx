import type { MouseEventHandler } from 'react';
import { AudioLines, Box, FileImage, Film, Layers3 } from 'lucide-react';
import type { AssetItem, MediaKind, SetRef } from '@contract';
import { useRead } from '../../api/hooks';
import { number } from '../../shared/format';
import { ModelThumbnail } from '../../shared/ModelThumbnail';
import { ContactImage } from '../../shared/previews';

const kindLabels: Record<MediaKind, string> = { image: '圖', model: '模型', video: '影片', audio: '音訊' };
const kindIcons = { image: FileImage, model: Box, video: Film, audio: AudioLines };

export function SetThumb({ item, kind }: { item: AssetItem | undefined; kind: MediaKind }) {
  const Icon = kindIcons[kind];
  const placeholder = <span className="set-thumb-token"><Icon size={20} aria-hidden="true" /><span className="visually-hidden">{kindLabels[kind]}</span></span>;
  return <span className="set-thumb">{!item ? placeholder : item.kind === 'image' || item.kind === 'video'
    ? <ContactImage path={item.path} kind={item.kind} mtime={item.mtime} w={160} />
    : item.kind === 'model' ? <ModelThumbnail path={item.path} mtime={item.mtime} size={item.size} fallback={placeholder} /> : placeholder}</span>;
}

export function SetPlate({ set, cover, href, current, rememberOrigin }: {
  set: SetRef; cover: AssetItem; href: string; current: boolean; rememberOrigin: MouseEventHandler<HTMLAnchorElement>;
}) {
  const paths = set.previews.slice(0, 2);
  const count = number.format(set.size);
  const remaining = set.size - 1 - paths.length;
  return <article role="listitem" className="plate set-plate">
    <a className="plate-link" href={href} aria-current={current ? 'true' : undefined} onClick={rememberOrigin}>
      <span className="plate-image set-mosaic" data-thumbs={1 + paths.length}>
        <SetThumb item={cover} kind={cover.kind} />
        {paths.length > 0 && <SetPreviews id={set.id} paths={paths} />}
        {remaining > 0 && <span className="set-more-count" aria-label={`另有 ${number.format(remaining)} 件`}>+{number.format(remaining)}</span>}
      </span>
      <span className="plate-name set-plate-name" title={set.title}>{set.title}</span>
      <span className="set-plate-summary"><Layers3 size={13} aria-hidden="true" />{count} 件 · {set.kinds.map(kind => kindLabels[kind]).join('、')}</span>
      {set.state === 'proposed' ? <span className="set-plate-summary"><span className="plate-category plate-suggested">建議成組</span></span>
        : set.pending_members > 0 && <span className="set-plate-summary">{number.format(set.pending_members)} 件例外</span>}
    </a>
  </article>;
}

function SetPreviews({ id, paths }: { id: string; paths: string[] }) {
  // The summary has paths, not file versions. Share the detail read with the drawer for versioned thumbnails.
  const { resource } = useRead('set', [id]);
  const detail = resource.state === 'ready' ? resource.data : null;
  return paths.map(path => {
    const item = detail?.items.find(member => member.path === path);
    return <SetThumb key={path} item={item} kind={item?.kind ?? 'image'} />;
  });
}
