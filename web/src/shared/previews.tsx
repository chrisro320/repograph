import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { ReactNode, SyntheticEvent } from 'react';
import { FileImage, FileVideo } from 'lucide-react';
import type { MediaKind, TextFile } from '@contract';
import { fileUrl, thumbUrl } from '../api';
import { Empty, Loading } from '../design/ui';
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
  return <img className="media-preview" src={src} alt={path.split('/').at(-1) ?? path} onError={() => setFailed(true)} />;
}

function prepareContactImage(image: HTMLImageElement | null) {
  if (!image) return;
  if (image.complete && image.naturalWidth > 0) {
    // A memory hit belongs in the same paint as its card, not in a later decode.
    image.decoding = 'sync';
  } else {
    image.setAttribute('data-contact-pending', '');
  }
}

function revealContactImage({ currentTarget: image }: SyntheticEvent<HTMLImageElement>) {
  if (!image.hasAttribute('data-contact-pending')) return;
  const reveal = () => image.removeAttribute('data-contact-pending');
  // Start the fade when pixels can be painted, not merely when the response arrives.
  void image.decode().then(reveal, reveal);
}

export function ContactImage({ path, kind, mtime, w = 320, eager = false }: { path: string; kind: 'image' | 'video'; mtime: string; w?: number; eager?: boolean }) {
  const [failedSrc, setFailedSrc] = useState<string>();
  const src = thumbUrl(path, w, mtime);
  const Icon = kind === 'video' ? FileVideo : FileImage;
  return failedSrc === src ? <span className="contact-missing"><Icon size={24} aria-hidden="true" /></span>
    : <img key={src} src={src} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async"
      className={eager ? 'contact-image' : undefined} ref={eager ? prepareContactImage : undefined}
      onLoad={eager ? revealContactImage : undefined} onError={() => setFailedSrc(src)} />;
}
