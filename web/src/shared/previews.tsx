import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { FileImage, FileVideo } from 'lucide-react';
import type { MediaKind, TextFile } from '@contract';
import { fileUrl, thumbUrl } from '../api';
import { Empty, Loading } from '../design/ui';
import { imageState, prepareImage, watchImage } from './imagePreparation';
import './previews.css';

const ModelPreview = lazy(() => import('./ModelPreview'));

export function CodePreview({ text, line }: { text: TextFile; line: number | null }) {
  const marked = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    marked.current?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }, [line, text.path]);
  return <pre className="code-preview"><code>{text.content.split('\n').map((content, i) => <span key={i} className="code-line"
    ref={i + 1 === line ? marked : undefined} data-marked={i + 1 === line || undefined}>
    <span className="line-number" aria-hidden="true">{i + 1}</span><span>{content}</span>
  </span>)}</code></pre>;
}

export function MediaPreview({ path, kind, w = 640, mtime, modelPoster }: { path: string; kind: MediaKind; w?: number; mtime: string; modelPoster?: ReactNode }) {
  if (kind === 'image') {
    const src = thumbUrl(path, w, mtime);
    return <PreviewImage key={src} path={path} src={src} />;
  }
  if (kind === 'video') return <video className="media-preview" key={path} controls preload="metadata" src={fileUrl(path, mtime)} aria-label={path} />;
  if (kind === 'audio') return <audio className="audio-preview" key={path} controls preload="metadata" src={fileUrl(path, mtime)} aria-label={path} />;
  if (kind === 'model' && /\.(glb|gltf)$/i.test(path)) {
    const url = fileUrl(path, mtime);
    return <Suspense fallback={modelPoster ?? <Loading>載入模型檢視器…</Loading>}><ModelPreview key={url} src={url} poster={modelPoster} /></Suspense>;
  }
  return <Empty title="沒有適用的預覽" />;
}

function PreviewImage({ path, src }: { path: string; src: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <div className="media-missing"><FileImage size={24} aria-hidden="true" />無法載入圖片</div>;
  return <img className="media-preview" src={src} decoding={imageState(src) === 'ready' ? 'sync' : undefined}
    alt={path.split('/').at(-1) ?? path} onError={() => setFailed(true)} />;
}

function PreparedContactImage({ src, kind }: { src: string; kind: 'image' | 'video' }) {
  const [status, setStatus] = useState(() => imageState(src));
  useLayoutEffect(() => {
    if (status !== 'pending') return;
    const update = () => setStatus(imageState(src));
    const unwatch = watchImage(src, update);
    if (imageState(src) === 'pending') void prepareImage(src);
    else update();
    return unwatch;
  }, [src, status]);
  if (status === 'failed') return <MissingContactImage kind={kind} />;
  const pending = status === 'pending';
  return <>
    <img src={pending ? undefined : src} hidden={pending} className={pending ? 'contact-pending-image' : undefined}
      alt="" decoding="sync" onError={() => setStatus('failed')} />
    {pending && <span className="contact-missing" aria-busy="true">讀取縮圖…</span>}
  </>;
}

function MissingContactImage({ kind }: { kind: 'image' | 'video' }) {
  const Icon = kind === 'video' ? FileVideo : FileImage;
  return <span className="contact-missing" role="img" aria-label="無法載入縮圖"><Icon size={24} aria-hidden="true" /></span>;
}

export function ContactImage({ path, kind, mtime, w = 320, eager = false }: { path: string; kind: 'image' | 'video'; mtime: string; w?: number; eager?: boolean }) {
  const [failedSrc, setFailedSrc] = useState<string>();
  const src = thumbUrl(path, w, mtime);
  if (eager) return <PreparedContactImage key={src} src={src} kind={kind} />;
  const status = imageState(src);
  return failedSrc === src || status === 'failed' ? <MissingContactImage kind={kind} />
    : <img key={src} src={src} alt="" loading={status === 'ready' ? undefined : 'lazy'}
      decoding={status === 'ready' ? 'sync' : 'async'} onError={() => setFailedSrc(src)} />;
}
