import { useEffect, useState } from 'react';
import { fileUrl } from '../../api';
import { useMeta } from '../../api/hooks';
import { modelThumbnailKey, subscribeModelThumbnail } from '../../shared/modelThumbnailCache';
import type { Snapshot } from './catalog';

interface DecodedOriginal {
  src: string;
  image: HTMLImageElement | null;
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
  useEffect(() => {
    if (!source || source === decoded?.src) return;
    const image = new Image();
    let pending = true;
    // A decoded model poster holds the canvas until the interactive viewer paints its first frame.
    const finish = (image: HTMLImageElement | null) => {
      if (!pending) return;
      pending = false;
      setDecoded({ src: source, image });
    };
    const decode = (url: string | null) => {
      if (!url) { finish(null); return; }
      image.src = url;
      void image.decode().then(() => finish(image), () => finish(null));
    };
    const release = modelPath ? subscribeModelThumbnail(source, modelPath, decode) : undefined;
    if (!modelPath) decode(source);
    return () => {
      release?.();
      if (pending) {
        pending = false;
        image.removeAttribute('src');
      }
    };
  }, [source, modelPath, decoded?.src]);
  // Keep the old image with its own snapshot until both parts of the new frame are ready.
  const frame = expanded ? selectPreviewFrame(previous, snapshot, source, decoded) : null;
  if (frame !== previous) setPrevious(frame);
  if (!expanded && decoded) setDecoded(null);
  return frame;
}
