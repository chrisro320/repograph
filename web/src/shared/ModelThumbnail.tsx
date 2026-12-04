import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useMeta } from '../api/hooks';
import { modelThumbnailKey, subscribeModelThumbnail } from './modelThumbnailCache';
import './previews.css';

const visibility = new Map<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;

function observe(element: Element, onVisibility: (visible: boolean) => void) {
  observer ??= new IntersectionObserver(entries => {
    for (const entry of entries) visibility.get(entry.target)?.(entry.isIntersecting);
  });
  visibility.set(element, onVisibility);
  observer.observe(element);
  return () => {
    observer?.unobserve(element);
    visibility.delete(element);
  };
}

interface ThumbnailState {
  key: string;
  url?: string | null;
}

export function ModelThumbnail({ path, mtime, size, fallback }: { path: string; mtime: string; size: number; fallback: ReactNode }) {
  const { meta } = useMeta();
  const host = useRef<HTMLSpanElement>(null);
  const [state, setState] = useState<ThumbnailState>();
  const key = meta && /\.(glb|gltf)$/i.test(path) ? modelThumbnailKey(meta.repo_root, path, mtime, size) : null;
  useEffect(() => {
    if (!key || !host.current || !window.IntersectionObserver) return;
    let release: (() => void) | undefined;
    const stop = observe(host.current, visible => {
      if (visible && !release) {
        setState({ key });
        release = subscribeModelThumbnail(key, path, url => {
          stop();
          setState({ key, url });
        });
      } else if (!visible && release) {
        release();
        release = undefined;
        setState(undefined);
      }
    });
    return () => {
      stop();
      release?.();
    };
  }, [key, path]);

  const current = key === state?.key ? state : undefined;
  const waiting = current !== undefined && current.url === undefined;
  return <span className="model-thumbnail" ref={host} aria-busy={waiting || undefined}>
    {current?.url ? <img src={current.url} alt="" decoding="async" onError={() => setState({ key: current.key, url: null })} /> : fallback}
    {waiting && <span className="model-thumbnail-wait">產生縮圖…</span>}
  </span>;
}
