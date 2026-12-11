import { t } from '../i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useMeta } from '../api/hooks';
import { modelThumbnailKey, preparedModelThumbnail, subscribeModelThumbnail } from './modelThumbnailCache';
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

export function ModelThumbnail({ path, mtime, size, fallback, eager }: { path: string; mtime: string; size: number; fallback: ReactNode; eager?: boolean }) {
  const { meta } = useMeta();
  const host = useRef<HTMLSpanElement>(null);
  const [state, setState] = useState<ThumbnailState>();
  const key = meta && /\.(glb|gltf)$/i.test(path) ? modelThumbnailKey(meta.repo_root, path, mtime, size) : null;
  const prepared = key ? preparedModelThumbnail(key) : undefined;
  useLayoutEffect(() => {
    if (key && eager) return subscribeModelThumbnail(key, path, url => setState({ key, url }));
  }, [key, path, eager]);
  useEffect(() => {
    if (eager || !key || !host.current || !window.IntersectionObserver) return;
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
  }, [key, path, eager]);

  const url = key === state?.key && state?.url !== undefined ? state.url : prepared;
  const waiting = url === undefined && !!key && (eager || state?.key === key);
  return <span className="model-thumbnail" ref={host} aria-busy={waiting || undefined}>
    {url && key ? <img src={url} alt="" decoding={eager || prepared ? 'sync' : 'async'} onError={() => setState({ key, url: null })} /> : fallback}
    {waiting && <span className="model-thumbnail-wait">{t.shared.modelThumbnail.generatingThumbnail}</span>}
  </span>;
}
