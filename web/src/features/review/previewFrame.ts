import { useEffect, useState } from 'react';
import { fileUrl, thumbUrl } from '../../api';
import { useMeta } from '../../api/hooks';
import { imageState } from '../../shared/imagePreparation';
import { modelThumbnailKey, subscribeModelThumbnail } from '../../shared/modelThumbnailCache';
import type { Snapshot } from './catalog';

interface DecodedOriginal {
  src: string;
  image: HTMLImageElement | null;
  fullSize: boolean;
}

interface PreviewFrame {
  snapshot: Snapshot;
  original: DecodedOriginal | null;
}

export function selectPreviewFrame(previous: PreviewFrame | null, snapshot: Snapshot | null, source: string | null,
  decoded: DecodedOriginal | null): PreviewFrame | null {
  if (!snapshot || (source && source !== decoded?.src)) return previous;
  const original = source ? decoded : null;
  return previous?.snapshot === snapshot && previous.original === original ? previous : { snapshot, original };
}

export function usePreviewFrame(expanded: boolean, snapshot: Snapshot | null) {
  const [previous, setPrevious] = useState<PreviewFrame | null>(null);
  const [decoded, setDecoded] = useState<DecodedOriginal | null>(null);
  const asset = expanded ? snapshot?.asset : undefined;
  const { meta } = useMeta();
  const modelPath = asset?.kind === 'model' && asset.ext === 'glb' ? asset.path : null;
  const source = asset?.kind === 'image' ? fileUrl(asset.path, asset.mtime)
    : modelPath && meta && asset ? modelThumbnailKey(meta.repo_root, modelPath, asset.mtime, asset.size) : null;
  const thumbnail = asset?.kind === 'image' ? thumbUrl(asset.path, 1024, asset.mtime) : null;
  useEffect(() => {
    if (!source || source === decoded?.src) return;
    const image = new Image();
    let pending = true;
    const finish = (image: HTMLImageElement | null, fullSize = false) => {
      if (!pending) return;
      pending = false;
      setDecoded({ src: source, image, fullSize });
    };
    const decode = (url: string | null, fullSize = false) => {
      if (!url || !pending) { finish(null); return; }
      image.src = url;
      void image.decode().then(() => finish(image, fullSize), () => {
        if (fullSize && thumbnail && thumbnail !== url) decode(thumbnail);
        else finish(null);
      });
    };
    const release = modelPath ? subscribeModelThumbnail(source, modelPath, decode) : undefined;
    if (!modelPath) decode(source, true);
    return () => {
      release?.();
      if (pending) {
        pending = false;
        image.removeAttribute('src');
      }
    };
  }, [source, thumbnail, modelPath, decoded?.src]);
  if (source && !modelPath && source !== decoded?.src && imageState(source) === 'ready') {
    const image = new Image();
    image.decoding = 'sync';
    image.src = source;
    setDecoded({ src: source, image, fullSize: true });
  }
  const frame = expanded ? selectPreviewFrame(previous, snapshot, source, decoded) : null;
  if (frame !== previous) setPrevious(frame);
  if (!expanded && decoded) setDecoded(null);
  return frame;
}
