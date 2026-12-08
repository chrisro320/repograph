import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { FileImage, FileVideo } from 'lucide-react';
import type { MediaKind, TextFile } from '@contract';
import { fileUrl, thumbUrl } from '../api';
import { Empty, Skeleton } from '../design/ui';
import { CodeText, syntaxLimitNotice } from './CodeText';
import { CodeViewport, centerCodeLine } from './CodeViewport';
import { syntaxLanguage } from './syntaxLanguage';
import type { HighlightedCode } from './syntaxMarkup';
import { prepareImage, preparedImage, watchImage } from './imagePreparation';
import './previews.css';

const ModelPreview = lazy(() => import('./ModelPreview'));

export function CodePreview({ text, line, highlighted, late }: { text: TextFile; line: number | null; highlighted?: HighlightedCode | null; late?: boolean }) {
  const { content, path } = text;
  const notice = syntaxLimitNotice(content, syntaxLanguage(text.language, path));
  const virtual = content.length > 32 * 1024 || (highlighted?.chunks.length ?? 0) > 2;
  const marked = useRef<HTMLSpanElement>(null);
  const numbers = useMemo(() => {
    if (virtual) return '';
    let result = '1';
    for (let at = content.indexOf('\n'), n = 2; at !== -1; at = content.indexOf('\n', at + 1), n++) result += `\n${n}`;
    return result;
  }, [content, virtual]);
  useLayoutEffect(() => {
    const target = marked.current;
    const viewport = target?.closest('pre');
    if (target && viewport && line !== null) centerCodeLine(viewport, line);
  }, [content, line, path]);
  if (virtual) return <>{notice && <p className="code-size-note">{notice}</p>}
    <CodeViewport content={content} highlighted={highlighted ?? null} line={line} late={!!late} /></>;
  return <>{notice && <p className="code-size-note">{notice}</p>}
    <pre className="code-preview" tabIndex={0} aria-label="原文，可上下及左右捲動"><span className="code-layout">
      <span className="line-number" aria-hidden="true">{numbers}</span>
      <CodeText content={content} highlighted={highlighted} late={late} line={line} marked={marked} />
    </span></pre>
  </>;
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
    return <Suspense fallback={modelPoster ?? <Skeleton variant="media" label="載入模型檢視器…" />}><ModelPreview key={url} src={url} poster={modelPoster} /></Suspense>;
  }
  return <Empty title="沒有適用的預覽" />;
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
  if (image === null) return <div className="media-missing"><FileImage size={24} aria-hidden="true" />無法載入圖片</div>;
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
    {pending && <span className="contact-missing" aria-busy="true">讀取縮圖…</span>}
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
  return <span className="contact-missing" role="img" aria-label="無法載入縮圖"><Icon size={24} aria-hidden="true" /></span>;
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
