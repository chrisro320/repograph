import { useEffect, useRef, useState } from 'react';
import { thumbUrl } from '../../api';
import { useMeta } from '../../api/hooks';
import { prepareImage, preparedImage } from '../../shared/imagePreparation';
import { fullImageUrl } from '../../shared/imageUrls';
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
  const wasExpanded = useRef(expanded);
  const freshOpen = expanded && !wasExpanded.current;
  wasExpanded.current = expanded;
  const asset = expanded ? snapshot?.asset : undefined;
  const { meta } = useMeta();
  const modelPath = asset?.kind === 'model' && asset.ext === 'glb' ? asset.path : null;
  const source = asset?.kind === 'image' ? fullImageUrl(asset.path, asset.mtime)
    : modelPath && meta && asset ? modelThumbnailKey(meta.repo_root, modelPath, asset.mtime, asset.size) : null;
  const thumbnail = asset?.kind === 'image' ? thumbUrl(asset.path, 1024, asset.mtime) : null;
  useEffect(() => {
    if (!source || source === decoded?.src) return;
    let live = true;
    if (!modelPath) {
      void (async () => {
        await prepareImage(source);
        const original = preparedImage(source);
        if (live && !original && thumbnail) await prepareImage(thumbnail);
        if (live) setDecoded({ src: source, image: original ?? (thumbnail ? preparedImage(thumbnail) ?? null : null), fullSize: !!original });
      })();
      return () => { live = false; };
    }
    const image = new Image();
    const release = subscribeModelThumbnail(source, modelPath, url => {
      if (!url) { if (live) setDecoded({ src: source, image: null, fullSize: false }); return; }
      image.src = url;
      void image.decode().then(
        () => { if (live) setDecoded({ src: source, image, fullSize: false }); },
        () => { if (live) setDecoded({ src: source, image: null, fullSize: false }); },
      );
    });
    return () => { live = false; release(); };
  }, [source, thumbnail, modelPath, decoded?.src]);
  const warm = source && !modelPath ? preparedImage(source) : null;
  if (source && warm && source !== decoded?.src) {
    setDecoded({ src: source, image: warm, fullSize: true });
  }
  const base = freshOpen ? null : previous;
  const frame = expanded ? selectPreviewFrame(base, snapshot, source, decoded) : null;
  if (frame !== previous) setPrevious(frame);
  return frame;
}
