import { useState } from 'react';
import type { CSSProperties } from 'react';
import { FileImage, Folder, ZoomIn } from 'lucide-react';
import type { FileKind } from '@contract';
import { fileUrl, thumbUrl } from '../../api';
import { useMeta } from '../../api/hooks';
import { Dialog } from '../../design/ui';
import { t } from '../../i18n';
import { ImageComparison } from '../../shared/ImageComparison';
import { iconForKind } from '../../shared/fileKindIcons';
import { ContactImage } from '../../shared/previews';
import { syntaxLanguage } from '../../shared/syntaxLanguage';

const images = /^(png|jpg|jpeg|webp|gif|bmp|tga|svg|avif)$/;
const rasters = /^(png|jpg|jpeg|webp|gif|bmp|tga)$/;

const extension = (path: string) => path.slice(path.lastIndexOf('/') + 1).split('.').slice(1).at(-1)?.toLowerCase() ?? '';

function inferredKind(path: string): FileKind {
  const ext = extension(path);
  if (images.test(ext)) return 'image';
  if (/^(mp4|webm|mov|m4v)$/.test(ext)) return 'video';
  if (/^(wav|mp3|ogg|flac|m4a)$/.test(ext)) return 'audio';
  if (/^(glb|gltf|fbx|obj|blend)$/.test(ext)) return 'model';
  if (/^(md|markdown|txt|pdf)$/.test(ext)) return 'doc';
  if (syntaxLanguage('', path)) return 'code';
  return 'other';
}

export function radarImage(path: string, kind?: FileKind) {
  return (kind ?? inferredKind(path)) === 'image';
}

export function radarRaster(path: string, kind?: FileKind) {
  return radarImage(path, kind) && rasters.test(extension(path));
}

function useImageVersion() {
  const { meta } = useMeta();
  return meta ? `${meta.project_session}:${meta.scan.version}` : '0';
}

export function RadarFileVisual({ path, kind, directory, thumbnail = true }: { path: string; kind?: FileKind; directory?: boolean; thumbnail?: boolean }) {
  const version = useImageVersion();
  const resolved = kind ?? inferredKind(path);
  const Icon = directory ? Folder : iconForKind[resolved];
  const showImage = thumbnail && !directory && radarRaster(path, resolved);
  return <span className="radar-file-visual" aria-hidden="true" data-radar-thumbnail={showImage ? path : undefined}>
    {showImage ? <ContactImage path={path} kind="image" mtime={version} w={160} /> : <Icon size={24} />}
  </span>;
}

export function RadarImagePreview({ path }: { path: string }) {
  const version = useImageVersion();
  return <RadarPreviewContent key={`${path}:${version}`} path={path} version={version} />;
}

function RadarPreviewContent({ path, version }: { path: string; version: string }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [ratio, setRatio] = useState<number>();
  const name = path.slice(path.lastIndexOf('/') + 1);
  const image = { id: path, name, filePath: path, src: fileUrl(path, version), fallback: thumbUrl(path, 1024, version) };
  return <>
    <div className="radar-image-preview" data-radar-preview={path} data-state={status}>
      {status !== 'error' && <img className={`media-preview${ratio ? ' still-image' : ''}`} src={thumbUrl(path, 640, version)} alt=""
        style={ratio ? { '--still-ratio': ratio } as CSSProperties : undefined}
        onLoad={event => {
          const { naturalWidth, naturalHeight } = event.currentTarget;
          if (naturalWidth && naturalHeight) setRatio(naturalWidth / naturalHeight);
          setStatus('ready');
        }} onError={() => setStatus('error')} />}
      {status === 'loading' && <span className="radar-preview-status" role="status">{t.shared.previews.loadingThumbnail}</span>}
      {status === 'error' && <div className="media-missing" role="status"><FileImage size={24} aria-hidden="true" />{t.shared.previews.imageLoadFailed}</div>}
      {status === 'ready' && <button type="button" className="radar-image-trigger" aria-label={t.hygiene.dynamic.enlargeImage(name)} aria-haspopup="dialog" onClick={() => setOpen(true)}><ZoomIn size={20} aria-hidden="true" /></button>}
    </div>
    {open && <Dialog title={t.hygiene.text.imagePreview} open onClose={() => setOpen(false)} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); setOpen(false); }
    }}><ImageComparison items={[image]} /></Dialog>}
  </>;
}
