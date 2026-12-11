import { t } from '../i18n';
import { lazy, Suspense, useLayoutEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { FileImage, FileVideo } from 'lucide-react';
import type { MediaKind, TextFile } from '@contract';
import { fileUrl, thumbUrl } from '../api';
import { Empty, Skeleton } from '../design/ui';
import { syntaxLimitNotice } from './CodeText';
import { CodeViewport } from './CodeViewport';
import { syntaxLanguage } from './syntaxLanguage';
import type { HighlightedCode } from './syntaxMarkup';
import { prepareImage, preparedImage, watchImage } from './imagePreparation';
import './previews.css';

const ModelPreview = lazy(() => import('./ModelPreview'));

export function CodePreview({ text, line, highlighted, late, pending }: { text: TextFile; line: number | null; highlighted?: HighlightedCode | null; late?: boolean; pending?: boolean }) {
  const { content, path } = text;
  const notice = syntaxLimitNotice(content, syntaxLanguage(text.language, path));
  return <>{notice && <p className="code-size-note">{notice}</p>}
    <CodeViewport content={content} highlighted={highlighted ?? null} line={line} late={!!late} pending={!!pending} /></>;
}

export function CodePreviewSkeleton({ bytes }: { bytes: number }) {
  const lines = Math.max(1, Math.min(30, Math.ceil(bytes / 36)));
  return <div className="code-preview-skeleton" role="status" aria-label={t.shared.previews.loadingFileContent}>
    <pre aria-hidden="true" inert className="code-preview code-viewport"><span className="code-viewport-track"
      style={{ '--code-total-lines': lines } as CSSProperties} /></pre>
    <span className="skeleton-block" aria-hidden="true" />
  </div>;
}

export function MediaPreview({ path, kind, w = 640, mtime, modelPoster }: { path: string; kind: MediaKind; w?: number; mtime: string; modelPoster?: ReactNode }) {
  if (kind === 'image') {
    const src = thumbUrl(path, w, mtime);
    const fallbacks = [fileUrl(path, mtime), ...(w > 640 ? [thumbUrl(path, 640, mtime)] : []), ...(w > 320 ? [thumbUrl(path, 320, mtime)] : []), ...(w > 160 ? [thumbUrl(path, 160, mtime)] : [])];
    return <PreviewImage key={src} path={path} src={src} fallbacks={fallbacks} />;
  }
  if (kind === 'video') return <video className="media-preview" key={path} controls preload="metadata" src={fileUrl(path, mtime)} aria-label={path} />;
  if (kind === 'audio') return <audio className="audio-preview" key={path} controls preload="metadata" src={fileUrl(path, mtime)} aria-label={path} />;
  if (kind === 'model' && /\.(glb|gltf)$/i.test(path)) {
    const url = fileUrl(path, mtime);
    return <Suspense fallback={modelPoster ?? <Skeleton variant="media" label={t.shared.previews.loadingModelViewer} />}><ModelPreview key={url} src={url} poster={modelPoster} /></Suspense>;
  }
  return <Empty title={t.shared.previews.noPreviewAvailable} />;
}

function ratioOf(image: HTMLImageElement | null | undefined) {
  return image?.naturalWidth && image.naturalHeight ? image.naturalWidth / image.naturalHeight : undefined;
}

function still(ratio: number | undefined, className?: string) {
  if (!ratio) return { className };
  return { className: className ? `${className} still-image` : 'still-image', style: { '--still-ratio': ratio } as CSSProperties };
}

function usePreparedImage(src: string) {
  const [image, setImage] = useState(() => preparedImage(src));
  useLayoutEffect(() => {
    const current = preparedImage(src);
    setImage(current);
    if (current !== undefined) return;
    const update = () => setImage(preparedImage(src));
    const unwatch = watchImage(src, update);
    if (preparedImage(src) === undefined) void prepareImage(src);
    else update();
    return unwatch;
  }, [src]);
  return [image, () => setImage(null)] as const;
}

function PreviewImage({ path, src, fallbacks = [] }: { path: string; src: string; fallbacks?: readonly string[] }) {
  const [image, fail] = usePreparedImage(src);
  if (image === null) return <div className="media-missing"><FileImage size={24} aria-hidden="true" />{t.shared.previews.imageLoadFailed}</div>;
  const displaySrc = image ? src : fallbacks.find(candidate => preparedImage(candidate));
  if (!displaySrc) {
    return <img className="media-preview" src={src} alt={path.split('/').at(-1) ?? path} onError={fail} />;
  }
  return <img {...still(ratioOf(image ?? preparedImage(displaySrc)), 'media-preview')} src={displaySrc} decoding="sync"
    alt={path.split('/').at(-1) ?? path} onError={() => { if (displaySrc === src) fail(); }} />;
}

function PreparedContactImage({ src, kind, fallbacks = [] }: { src: string; kind: 'image' | 'video'; fallbacks?: readonly string[] }) {
  const [image, fail] = usePreparedImage(src);
  if (image === null) return <MissingContactImage kind={kind} />;
  const displaySrc = image ? src : fallbacks.find(candidate => preparedImage(candidate));
  const pending = !displaySrc;
  const fitted = pending ? { className: 'contact-pending-image' } : still(kind === 'image' ? ratioOf(image ?? preparedImage(displaySrc)) : undefined);
  return <>
    <img {...fitted} src={pending ? undefined : displaySrc} hidden={pending}
      alt="" decoding="sync" onError={() => { if (displaySrc === src) fail(); }} />
    {pending && <span className="contact-missing" aria-busy="true">{t.shared.previews.loadingThumbnail}</span>}
  </>;
}

function LazyContactImage({ src, kind, fail }: { src: string; kind: 'image' | 'video'; fail: () => void }) {
  const prepared = preparedImage(src);
  const [ratio, setRatio] = useState(() => kind === 'image' ? ratioOf(prepared) : undefined);
  return <img {...still(ratio)} src={src} alt="" loading={prepared ? undefined : 'lazy'} decoding={prepared ? 'sync' : 'async'}
    onLoad={kind === 'image' && !ratio ? event => {
      const loaded = ratioOf(event.currentTarget);
      if (loaded) flushSync(() => setRatio(loaded));
    } : undefined} onError={fail} />;
}

function MissingContactImage({ kind }: { kind: 'image' | 'video' }) {
  const Icon = kind === 'video' ? FileVideo : FileImage;
  return <span className="contact-missing" role="img" aria-label={t.shared.previews.thumbnailLoadFailed}><Icon size={24} aria-hidden="true" /></span>;
}

export function ContactImage({ path, kind, mtime, w = 320, eager = false }: { path: string; kind: 'image' | 'video'; mtime: string; w?: number; eager?: boolean }) {
  const [failedSrc, setFailedSrc] = useState<string>();
  const src = thumbUrl(path, w, mtime);
  if (eager) {
    const fallbacks = [...(w > 640 ? [thumbUrl(path, 640, mtime)] : []), ...(w > 320 ? [thumbUrl(path, 320, mtime)] : []), ...(w > 160 ? [thumbUrl(path, 160, mtime)] : [])];
    return <PreparedContactImage key={src} src={src} kind={kind} fallbacks={fallbacks} />;
  }
  return failedSrc === src || preparedImage(src) === null ? <MissingContactImage kind={kind} />
    : <LazyContactImage key={src} src={src} kind={kind} fail={() => setFailedSrc(src)} />;
}
