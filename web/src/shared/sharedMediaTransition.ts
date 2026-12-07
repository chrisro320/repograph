import { spring } from '../design/motion';
import type { SpringName } from '../design/motion';
import { flightCanvasSize, flightKeyframes, intersectRect, renderedImageRect, stageImageRect, visibleCoverage } from './sharedMediaGeometry';
import type { MediaDimensions, Rect } from './sharedMediaGeometry';

export type SharedMediaRole = 'drawer' | 'card';

export interface SharedMediaMatch {
  host: HTMLElement;
  image: HTMLImageElement;
  rect: Rect;
  radius: string;
}

export interface SharedMediaSnapshot {
  path: string;
  src: string;
  image?: HTMLImageElement;
  rect: Rect;
  radius: string;
}

interface ActiveFlight {
  cancel: () => void;
  finish: () => void;
  to: Rect;
  progress: () => number | null;
}

let activeFlight: ActiveFlight | null = null;

export function cancelSharedMediaFlight() {
  activeFlight?.cancel();
  activeFlight = null;
}

export function sharedMediaInFlight() {
  return activeFlight !== null;
}

function overlayRect(overlay: HTMLElement): Rect | null {
  if (overlay.hasAttribute('data-opening')) {
    const rect = { left: overlay.offsetLeft, top: overlay.offsetTop, width: overlay.offsetWidth, height: overlay.offsetHeight };
    return rect.width >= 4 && rect.height >= 4 ? rect : null;
  }
  if (typeof overlay.checkVisibility === 'function' && !overlay.checkVisibility({ visibilityProperty: true })) return null;
  const rect = toRect(overlay.getBoundingClientRect());
  return rect.width >= 4 && rect.height >= 4 ? rect : null;
}

export function sharedMediaCovering(overlay: HTMLElement | null, threshold = 1) {
  if (!activeFlight || !overlay) return false;
  const box = overlayRect(overlay);
  if (!box || !intersectRect(activeFlight.to, box)) return false;
  const progress = activeFlight.progress();
  return progress == null || progress < threshold;
}

export function finishSharedMediaCovering(overlay: HTMLElement | null) {
  if (!activeFlight || !overlay) return;
  const box = overlayRect(overlay);
  if (box && intersectRect(activeFlight.to, box)) activeFlight.finish();
}

function toRect(box: DOMRect): Rect {
  return { left: box.left, top: box.top, width: box.width, height: box.height };
}

function imageRect(image: HTMLImageElement): Rect | null {
  const box = toRect(image.getBoundingClientRect());
  if (box.width < 4 || box.height < 4) return null;
  const style = getComputedStyle(image);
  const rect = renderedImageRect(box, image.naturalWidth, image.naturalHeight, style.objectFit || 'contain');
  return rect.width >= 4 && rect.height >= 4 ? rect : null;
}

function visibleClip(element: HTMLElement): Rect | null {
  let bounds: Rect = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  for (let current = element.parentElement; current; current = current.parentElement) {
    const style = getComputedStyle(current);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const clipped = intersectRect(bounds, toRect(current.getBoundingClientRect()));
    if (!clipped) return null;
    bounds = clipped;
  }
  return bounds;
}

function occluded(rect: Rect) {
  for (const overlay of document.querySelectorAll<HTMLElement>('[data-overlay]')) {
    const box = overlayRect(overlay);
    if (box && intersectRect(rect, box)) return true;
  }
  return false;
}

function imageRadius(host: HTMLElement, image: HTMLImageElement): string {
  const imageStyle = getComputedStyle(image).borderRadius;
  if (imageStyle && imageStyle !== '0px') return imageStyle;
  return getComputedStyle(host).borderRadius || '0px';
}

function loadedImage(host: HTMLElement): HTMLImageElement | null {
  const images = host.matches('img') ? [host as HTMLImageElement] : Array.from(host.querySelectorAll<HTMLImageElement>('img'));
  return images.find(img => !img.hidden && img.complete && img.naturalWidth > 0 && (img.currentSrc || img.src)) ?? null;
}

export function findSharedMedia(path: string, preferRole: SharedMediaRole): SharedMediaMatch | null {
  const selector = `[data-shared-media="${CSS.escape(path)}"]`;
  const candidates: (SharedMediaMatch & { rank: number })[] = [];
  for (const host of document.querySelectorAll<HTMLElement>(selector)) {
    if (host.closest('dialog, .is-covered, [inert], [aria-hidden="true"], [data-leaving], [hidden], .asset-aside[data-entering]')) continue;
    if (typeof host.checkVisibility === 'function' && !host.checkVisibility()) continue;
    const image = loadedImage(host);
    if (!image) continue;
    const rect = imageRect(image);
    if (!rect) continue;
    const clip = visibleClip(image);
    if (!clip || visibleCoverage(rect, clip) < 0.35 || occluded(rect)) continue;
    const role = host.dataset.sharedRole;
    const rank = role === preferRole ? 0 : 1;
    candidates.push({ host, image, rect, radius: imageRadius(host, image), rank });
  }
  candidates.sort((a, b) => a.rank - b.rank);
  return candidates[0] ?? null;
}

export function snapshotStageImage(container: HTMLElement | null, path: string): SharedMediaSnapshot | null {
  if (!container) return null;
  const image = loadedImage(container);
  if (!image) return null;
  const rect = imageRect(image);
  if (!rect) return null;
  return { path, src: image.currentSrc || image.src, image, rect, radius: imageRadius(container, image) };
}

function createFlightMedia(bitmap: HTMLImageElement | undefined, src: string, from: Rect, to: Rect): HTMLElement {
  if (bitmap && bitmap.complete && bitmap.naturalWidth > 0 && bitmap.naturalHeight > 0) {
    try {
      const size = flightCanvasSize(bitmap.naturalWidth, bitmap.naturalHeight, from, to, window.devicePixelRatio || 1);
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const context = canvas.getContext('2d');
      if (context) {
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        return canvas;
      }
    } catch {}
  }
  const img = document.createElement('img');
  img.decoding = 'sync';
  img.alt = '';
  img.src = src;
  return img;
}

function mountFlightLayer(media: HTMLElement, to: Rect): HTMLDivElement {
  const layer = document.createElement('div');
  layer.className = 'shared-media-flight';
  layer.popover = 'manual';
  layer.setAttribute('aria-hidden', 'true');
  layer.style.left = `${to.left}px`;
  layer.style.top = `${to.top}px`;
  layer.style.width = `${to.width}px`;
  layer.style.height = `${to.height}px`;
  layer.append(media);
  document.body.append(layer);
  if (typeof layer.showPopover === 'function') {
    try { layer.showPopover(); } catch {}
  }
  return layer;
}

function runFlight({ bitmap, src, from, to, fromRadius, toRadius, hideDuring, motion, deferLayer = false }: {
  bitmap?: HTMLImageElement;
  src: string;
  from: Rect;
  to: Rect;
  fromRadius: string;
  toRadius: string;
  hideDuring: HTMLElement[];
  motion: SpringName;
  deferLayer?: boolean;
}) {
  cancelSharedMediaFlight();
  const distance = Math.hypot(from.left - to.left, from.top - to.top) + Math.abs(from.width - to.width) + Math.abs(from.height - to.height);
  if (distance < 4) return false;
  const media = createFlightMedia(bitmap, src, from, to);
  const saved = hideDuring.map(el => [el, el.style.opacity] as const);
  for (const el of hideDuring) el.style.opacity = '0';
  let finished = false;
  let layer: HTMLDivElement | null = null;
  let animation: Animation | null = null;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    for (const [el, opacity] of saved) el.style.opacity = opacity;
    if (layer) {
      if (layer.matches(':popover-open')) {
        try { layer.hidePopover(); } catch {}
      }
      layer.remove();
      layer = null;
    }
    if (activeFlight?.cancel === cancel) activeFlight = null;
  };
  const cancel = () => {
    animation?.cancel();
    cleanup();
  };
  const finish = () => {
    animation?.finish();
    cleanup();
  };
  const progress = () => {
    if (finished) return 1;
    if (!animation) return 0;
    if (animation.playState !== 'running') return 1;
    return animation.effect?.getComputedTiming().progress ?? 0;
  };
  const start = () => {
    if (finished) return;
    layer = mountFlightLayer(media, to);
    animation = layer.animate(flightKeyframes(from, to, fromRadius, toRadius), spring(motion));
    void animation.finished.then(cleanup, cleanup);
  };
  activeFlight = { cancel, finish, to, progress };
  if (deferLayer) queueMicrotask(start);
  else start();
  return true;
}

export function launchSharedOpen(
  path: string,
  stageContainer: HTMLElement | null,
  preferRole: SharedMediaRole,
  intrinsic?: MediaDimensions,
): boolean {
  if (!stageContainer) return false;
  const source = findSharedMedia(path, preferRole);
  if (!source) return false;
  const target = loadedImage(stageContainer);
  const to = intrinsic !== undefined
    ? stageImageRect(
      toRect(stageContainer.getBoundingClientRect()),
      intrinsic,
      target?.naturalWidth || source.image.naturalWidth,
      target?.naturalHeight || source.image.naturalHeight,
    ) ?? (target ? imageRect(target) : null)
    : target ? imageRect(target) : null;
  if (!to) return false;
  const bitmap = target && target.naturalWidth > source.image.naturalWidth ? target : source.image;
  const src = bitmap.currentSrc || bitmap.src;
  return runFlight({
    bitmap,
    src,
    from: source.rect,
    to,
    fromRadius: source.radius,
    toRadius: '0px',
    hideDuring: [source.image, stageContainer],
    motion: 'smooth',
    deferLayer: true,
  });
}

export function launchSharedClose(snapshot: SharedMediaSnapshot, preferRole: SharedMediaRole = 'drawer'): boolean {
  const destination = findSharedMedia(snapshot.path, preferRole);
  if (!destination) return false;
  return runFlight({
    bitmap: snapshot.image,
    src: snapshot.src,
    from: snapshot.rect,
    to: destination.rect,
    fromRadius: snapshot.radius,
    toRadius: destination.radius,
    hideDuring: [destination.image],
    motion: 'snappy',
  });
}
