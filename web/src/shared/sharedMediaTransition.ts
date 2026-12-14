import { motionEnabled, spring } from '../design/motion';
import type { SpringName } from '../design/motion';
import { clipRadii, coverFlightKeyframes, flightCanvasSize, flightKeyframes, formatRadii, groundKeyframes, intersectRect, renderedImageRect, visibleCoverage } from './sharedMediaGeometry';
import type { Radii, Rect } from './sharedMediaGeometry';

export type SharedMediaRole = 'drawer' | 'card';

export interface SharedMediaGround {
  color: string;
  image: string;
  size: string;
  position: string;
  repeat: string;
}

export interface SharedMediaMatch {
  host: HTMLElement;
  image: HTMLImageElement;
  rect: Rect;
  radius: string;
  filter: string;
  cover: boolean;
  ground: SharedMediaGround | null;
}

export interface SharedMediaOrigin {
  path: string;
  role: SharedMediaRole;
  host: HTMLElement;
  snapshot: SharedMediaMatch | null;
  preview?: HTMLElement | null;
}
export interface SharedMediaSnapshot {
  path: string;
  src: string;
  image?: HTMLImageElement;
  rect: Rect;
  radius: string;
  filter: string;
  ground: SharedMediaGround | null;
}

export interface SharedReviewSource {
  origin: SharedMediaOrigin;
  settled: Promise<void>;
  reveal: (afterOverlay?: HTMLElement | null) => void;
}

interface ActiveFlight {
  cancel: () => void;
  finish: () => void;
  promote: () => void;
  to: Rect;
  progress: () => number | null;
  settled: Promise<void>;
  reverseTo: (target: SharedMediaMatch, onEnd?: () => void) => boolean;
}

interface PendingOriginEntry {
  origin: SharedMediaOrigin;
  fromHash: string;
  expectedHash: string | null;
  committedHash: string | null;
  cleanup: () => void;
}

let activeFlight: ActiveFlight | null = null;
let pendingOrigin: PendingOriginEntry | null = null;
const retainedSources = new WeakMap<HTMLElement, object>();
const heldPreviews = new Map<HTMLElement, PromiseWithResolvers<void>>();

export function sharedPreviewHold(preview: HTMLElement): Promise<void> | null {
  return heldPreviews.get(preview)?.promise ?? null;
}

function holdPreview(path: string): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const preview = document.querySelector<HTMLElement>(`[data-shared-preview="${CSS.escape(path)}"]:popover-open:not([inert])`);
  if (!preview) return null;
  preview.removeAttribute('data-shared-handoff');
  if (!heldPreviews.has(preview)) heldPreviews.set(preview, Promise.withResolvers<void>());
  return preview;
}

function releasePreview(preview: HTMLElement | null | undefined, handoff: boolean) {
  if (!preview) return;
  if (handoff) preview.setAttribute('data-shared-handoff', '');
  const hold = heldPreviews.get(preview);
  if (!hold) return;
  heldPreviews.delete(preview);
  hold.resolve();
}
export function cancelSharedMediaFlight() {
  activeFlight?.cancel();
  activeFlight = null;
}

export function promoteSharedMediaFlight() {
  activeFlight?.promote();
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

function imageRect(image: HTMLImageElement, style: CSSStyleDeclaration): Rect | null {
  const box = image.getBoundingClientRect();
  const left = (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.paddingLeft) || 0);
  const right = (parseFloat(style.borderRightWidth) || 0) + (parseFloat(style.paddingRight) || 0);
  const top = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.paddingTop) || 0);
  const bottom = (parseFloat(style.borderBottomWidth) || 0) + (parseFloat(style.paddingBottom) || 0);
  const rect = renderedImageRect({
    left: box.left + left, top: box.top + top, width: box.width - left - right, height: box.height - top - bottom,
  }, image.naturalWidth, image.naturalHeight, style.objectFit || 'contain');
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

function occluded(rect: Rect, host?: HTMLElement) {
  for (const overlay of document.querySelectorAll<HTMLElement>('[data-overlay]')) {
    const box = overlayRect(overlay);
    if (box && intersectRect(rect, box)) return true;
  }
  if (!host?.closest('.asset-aside')) {
    for (const aside of document.querySelectorAll<HTMLElement>('.asset-aside:not([data-leaving]):not([data-entering])')) {
      if (getComputedStyle(aside).position !== 'fixed') continue;
      const box = overlayRect(aside);
      if (box && intersectRect(rect, box)) return true;
    }
  }
  return false;
}

function cornerRadii(style: CSSStyleDeclaration, box: Rect, inset: Radii = [0, 0, 0, 0]): Radii {
  return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map((value, index) => {
    const first = (value || '0px').trim().split(/\s+/)[0];
    const amount = parseFloat(first) || 0;
    return Math.max(0, (first.endsWith('%') ? amount / 100 * Math.min(box.width, box.height) : amount) - inset[index]);
  }) as Radii;
}

function imageRadius(image: HTMLImageElement, rect: Rect): string {
  let radii = cornerRadii(getComputedStyle(image), toRect(image.getBoundingClientRect()));
  for (let current = image.parentElement; current; current = current.parentElement) {
    const style = getComputedStyle(current);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const box = toRect(current.getBoundingClientRect());
    const top = parseFloat(style.borderTopWidth) || 0, right = parseFloat(style.borderRightWidth) || 0;
    const bottom = parseFloat(style.borderBottomWidth) || 0, left = parseFloat(style.borderLeftWidth) || 0;
    const clip = { left: box.left + left, top: box.top + top, width: box.width - left - right, height: box.height - top - bottom };
    const inset: Radii = [Math.max(top, left), Math.max(top, right), Math.max(bottom, right), Math.max(bottom, left)];
    radii = clipRadii(rect, clip, cornerRadii(style, box, inset), radii);
  }
  return formatRadii(radii);
}

function transparentColor(color: string) {
  return !color || color === 'transparent' || /^rgba\(.*,\s*0\)$/.test(color) || /\/\s*0\)$/.test(color);
}

function groundOf(host: HTMLElement, image: HTMLImageElement): SharedMediaGround | null {
  for (let current: HTMLElement | null = image; current; current = current.parentElement) {
    const style = getComputedStyle(current);
    if (style.backgroundImage !== 'none' || !transparentColor(style.backgroundColor)) {
      return { color: style.backgroundColor, image: style.backgroundImage, size: style.backgroundSize, position: style.backgroundPosition, repeat: style.backgroundRepeat };
    }
    if (current === host) break;
  }
  return null;
}

function loadedImage(host: HTMLElement): HTMLImageElement | null {
  const images = host.matches('img')
    ? [host as HTMLImageElement]
    : host.classList.contains('set-mosaic')
      ? Array.from(host.querySelectorAll<HTMLImageElement>(':scope > :first-child img'))
      : Array.from(host.querySelectorAll<HTMLImageElement>('img'));
  return images.find(img => !img.hidden && img.complete && img.naturalWidth > 0 && (img.currentSrc || img.src)) ?? null;
}

function measureHost(host: HTMLElement): SharedMediaMatch | null {
  const image = loadedImage(host);
  if (!image) return null;
  const style = getComputedStyle(image);
  const rect = imageRect(image, style);
  if (!rect) return null;
  return { host, image, rect, radius: imageRadius(image, rect), filter: style.filter, cover: style.objectFit === 'cover', ground: groundOf(host, image) };
}

function measureVisibleHost(host: HTMLElement): SharedMediaMatch | null {
  if (host.closest('dialog, .is-covered, [inert], [aria-hidden="true"], [data-leaving], [hidden], .asset-aside[data-entering]')) return null;
  if (typeof host.checkVisibility === 'function' && !host.checkVisibility()) return null;
  const measured = measureHost(host);
  if (!measured) return null;
  const clip = visibleClip(measured.image);
  if (!clip || visibleCoverage(measured.rect, clip) < 0.35 || occluded(measured.rect, host)) return null;
  return measured;
}

function currentHash() {
  return typeof window === 'undefined' ? '' : window.location.hash;
}

export function isPlainNavigationClick(event: {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  currentTarget?: { target?: string };
}) {
  return !event.defaultPrevented
    && event.button === 0
    && !event.metaKey
    && !event.ctrlKey
    && !event.shiftKey
    && !event.altKey
    && (!event.currentTarget?.target || event.currentTarget.target === '_self');
}

export function clearSharedMediaOrigin(within?: Element | null) {
  if (!pendingOrigin) return;
  if (within && pendingOrigin.origin.host.isConnected && !within.contains(pendingOrigin.origin.host)) return;
  const current = pendingOrigin;
  pendingOrigin = null;
  current.cleanup();
  releasePreview(current.origin.preview, false);
}

export function markSharedMediaOrigin(source: Element | null, path?: string, role?: SharedMediaRole, targetHash?: string) {
  clearSharedMediaOrigin();
  const host = source instanceof HTMLElement && source.matches('[data-shared-media]')
    ? source
    : source?.closest<HTMLElement>('[data-shared-media]') ?? source?.querySelector<HTMLElement>('[data-shared-media]') ?? null;
  if (!host || !host.isConnected) return;
  const resolvedPath = path || host.dataset.sharedMedia || '';
  if (!resolvedPath) return;
  const resolvedRole = role ?? (host.dataset.sharedRole === 'drawer' ? 'drawer' : 'card');
  const fromHash = currentHash();
  const expectedHash = targetHash || null;
  const entry: PendingOriginEntry = {
    origin: {
      path: resolvedPath,
      role: resolvedRole,
      host,
      snapshot: measureHost(host),
      preview: holdPreview(resolvedPath),
    },
    fromHash,
    expectedHash,
    committedHash: null,
    cleanup: () => {},
  };
  const matchesTarget = (nowHash: string) =>
    nowHash !== entry.fromHash && (entry.expectedHash === null || nowHash === entry.expectedHash);
  const onPageHide = () => clearSharedMediaOrigin();
  const onNavigate = () => {
    if (pendingOrigin !== entry) return;
    if (!entry.origin.host.isConnected) { clearSharedMediaOrigin(); return; }
    const nowHash = currentHash();
    if (entry.committedHash === null) {
      if (matchesTarget(nowHash)) {
        entry.committedHash = nowHash;
        clearTimeout(timer);
        return;
      }
      clearSharedMediaOrigin();
      return;
    }
    if (nowHash !== entry.committedHash) clearSharedMediaOrigin();
  };
  const timer = setTimeout(() => {
    if (pendingOrigin !== entry) return;
    if (!entry.origin.host.isConnected) { clearSharedMediaOrigin(); return; }
    if (entry.committedHash !== null) return;
    const nowHash = currentHash();
    if (matchesTarget(nowHash)) {
      entry.committedHash = nowHash;
      return;
    }
    clearSharedMediaOrigin();
  }, 0);
  let observer: MutationObserver | null = null;
  if (typeof MutationObserver === 'function' && typeof host.getRootNode === 'function') {
    const root = host.getRootNode();
    if (root && typeof (root as Node).nodeType === 'number') {
      observer = new MutationObserver(() => {
        if (pendingOrigin === entry && !entry.origin.host.isConnected) clearSharedMediaOrigin();
      });
      observer.observe(root as Node, { childList: true, subtree: true });
    }
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('hashchange', onNavigate);
    window.addEventListener('popstate', onNavigate);
    window.addEventListener('pagehide', onPageHide);
  }
  entry.cleanup = () => {
    clearTimeout(timer);
    observer?.disconnect();
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('hashchange', onNavigate);
      window.removeEventListener('popstate', onNavigate);
      window.removeEventListener('pagehide', onPageHide);
    }
  };
  pendingOrigin = entry;
  queueMicrotask(() => {
    if (pendingOrigin !== entry) return;
    if (!entry.origin.host.isConnected) { clearSharedMediaOrigin(); return; }
    if (entry.committedHash !== null) return;
    const nowHash = currentHash();
    if (matchesTarget(nowHash)) {
      entry.committedHash = nowHash;
      clearTimeout(timer);
    }
  });
}

export function takeSharedMediaOrigin(path: string): SharedMediaOrigin | null {
  if (!pendingOrigin) return null;
  const current = pendingOrigin;
  pendingOrigin = null;
  current.cleanup();
  const { origin } = current;
  if (origin.path !== path || !origin.host.isConnected || origin.host.dataset.sharedMedia && origin.host.dataset.sharedMedia !== path) {
    releasePreview(origin.preview, false);
    return null;
  }
  if (origin.preview) queueMicrotask(() => releasePreview(origin.preview, false));
  return origin;
}

export function findSharedMedia(path: string, preferRole: SharedMediaRole, onlyRole = false): SharedMediaMatch | null {
  const selector = `[data-shared-media="${CSS.escape(path)}"]`;
  const candidates: (SharedMediaMatch & { rank: number })[] = [];
  for (const host of document.querySelectorAll<HTMLElement>(selector)) {
    const role = host.dataset.sharedRole;
    if (onlyRole && role !== preferRole) continue;
    const measured = measureVisibleHost(host);
    if (!measured) continue;
    const rank = role === preferRole ? 0 : 1;
    candidates.push({ ...measured, rank });
  }
  candidates.sort((a, b) => a.rank - b.rank);
  return candidates[0] ?? null;
}

export function snapshotStageImage(container: HTMLElement | null, path: string): SharedMediaSnapshot | null {
  const match = container && measureHost(container);
  if (!match) return null;
  const { image, rect, radius, filter, ground } = match;
  return { path, src: image.currentSrc || image.src, image, rect, radius, filter, ground };
}

function retainReviewSource(origin: SharedMediaOrigin, settled: Promise<void>): SharedReviewSource {
  const { host, path } = origin;
  const owner = {};
  retainedSources.set(host, owner);
  host.removeAttribute('data-shared-review-reveal');
  host.setAttribute('data-shared-review-origin', '');
  const release = (fade: boolean) => {
    if (retainedSources.get(host) !== owner) return;
    retainedSources.delete(host);
    invalidated.disconnect();
    if (fade && host.isConnected && host.dataset.sharedMedia === path) host.setAttribute('data-shared-review-reveal', '');
    host.removeAttribute('data-shared-review-origin');
    if (!host.hasAttribute('data-shared-review-reveal')) return;
    const animations = host.getAnimations({ subtree: true }).filter(animation =>
      animation instanceof CSSAnimation && animation.animationName === 'shared-review-source-reveal');
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (!retainedSources.has(host)) host.removeAttribute('data-shared-review-reveal');
    });
  };
  const invalidated = new MutationObserver(() => {
    if (!host.isConnected || host.dataset.sharedMedia !== path || retainedSources.get(host) !== owner) {
      invalidated.disconnect();
      release(false);
    }
  });
  invalidated.observe(host, { attributes: true, attributeFilter: ['data-shared-media', 'data-shared-review-origin'] });
  return { origin, settled, reveal(afterOverlay) {
    if (afterOverlay === undefined) { release(false); return; }
    const animations = afterOverlay?.getAnimations({ subtree: true }).filter(animation => {
      const effect = animation.effect;
      return effect instanceof KeyframeEffect && Number.isFinite(effect.getComputedTiming().endTime) &&
        (effect.target === afterOverlay || effect.target?.parentElement === afterOverlay);
    });
    void Promise.allSettled(animations?.map(animation => animation.finished) ?? []).then(() => release(true));
  } };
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

function groundLayer(ground: SharedMediaGround): HTMLDivElement {
  const element = document.createElement('div');
  element.className = 'shared-media-flight-ground';
  element.style.backgroundColor = ground.color;
  element.style.backgroundImage = ground.image;
  element.style.backgroundSize = ground.size;
  element.style.backgroundPosition = ground.position;
  element.style.backgroundRepeat = ground.repeat;
  return element;
}

function sameGround(a: SharedMediaGround, b: SharedMediaGround) {
  return a.color === b.color && a.image === b.image && a.size === b.size && a.position === b.position && a.repeat === b.repeat;
}

function mountFlightLayer(media: HTMLElement, box: Rect, grounds: HTMLElement[]): { root: HTMLDivElement; layer: HTMLDivElement } {
  const root = document.createElement('div');
  root.className = 'shared-media-flight';
  root.popover = 'manual';
  root.setAttribute('aria-hidden', 'true');
  const layer = document.createElement('div');
  layer.className = 'shared-media-flight-image';
  layer.style.left = `${box.left}px`;
  layer.style.top = `${box.top}px`;
  layer.style.width = `${box.width}px`;
  layer.style.height = `${box.height}px`;
  layer.append(media);
  root.append(...grounds, layer);
  document.body.append(root);
  if (typeof root.showPopover === 'function') {
    try { root.showPopover(); } catch {}
  }
  return { root, layer };
}

function aspectsDiffer(a: Rect, b: Rect) {
  const ra = a.width / Math.max(a.height, 1);
  const rb = b.width / Math.max(b.height, 1);
  return Math.abs(ra - rb) / Math.max(ra, rb) > 0.02;
}

function runFlight({ bitmap, src, from, to, fromRadius, toRadius, fromFilter, toFilter, fromGround, toGround, hideHost, hideElements, motion, coverDirection, reversible, onEnd }: {
  bitmap?: HTMLImageElement;
  src: string;
  from: Rect;
  to: Rect;
  fromRadius: string;
  toRadius: string;
  fromFilter: string;
  toFilter: string;
  fromGround?: SharedMediaGround | null;
  toGround?: SharedMediaGround | null;
  hideHost?: HTMLElement | null;
  hideElements: HTMLElement[];
  motion: SpringName;
  coverDirection?: 'open' | 'close';
  reversible?: boolean;
  onEnd?: () => void;
}) {
  cancelSharedMediaFlight();
  const distance = Math.hypot(from.left - to.left, from.top - to.top) + Math.abs(from.width - to.width) + Math.abs(from.height - to.height);
  if (distance < 4) return null;
  const media = createFlightMedia(bitmap, src, from, to);
  const saved = hideElements.map(el => [el, el.style.opacity] as const);
  for (const el of hideElements) el.style.opacity = '0';
  if (hideHost) hideHost.setAttribute('data-shared-flight-hidden', '');
  let finished = false;
  let reversed = false;
  let root: HTMLDivElement | null = null;
  let layer: HTMLDivElement | null = null;
  let animation: Animation | null = null;
  let stageFades: Animation[] = [];
  const landingGround = hideElements.length ? null : toGround;
  const groundSpecs = fromGround && landingGround && sameGround(fromGround, landingGround)
    ? [{ ground: fromGround, opacity: [1, 1] as const }]
    : [
      ...fromGround ? [{ ground: fromGround, opacity: [1, 0] as const }] : [],
      ...landingGround ? [{ ground: landingGround, opacity: [0, 1] as const }] : [],
    ];
  const grounds = groundSpecs.map(({ ground, opacity }) => ({
    element: groundLayer(ground),
    frames: groundKeyframes(from, to, fromRadius, toRadius, opacity[0], opacity[1]),
  }));
  const { promise: settled, resolve } = Promise.withResolvers<void>();
  const cleanup = () => {
    if (finished) return;
    finished = true;
    for (const fade of stageFades) fade.cancel();
    for (const [el, opacity] of saved) el.style.opacity = opacity;
    if (hideHost) hideHost.removeAttribute('data-shared-flight-hidden');
    if (root) {
      if (root.matches(':popover-open')) {
        try { root.hidePopover(); } catch {}
      }
      root.remove();
      root = null;
      layer = null;
    }
    onEnd?.();
    resolve();
    if (activeFlight?.cancel === cancel) activeFlight = null;
  };
  const cancel = () => {
    const current = animation;
    animation = null;
    current?.cancel();
    cleanup();
  };
  const finish = () => {
    const current = animation;
    animation = null;
    current?.finish();
    cleanup();
  };
  const progress = () => {
    if (finished) return 1;
    if (!animation) return 0;
    if (animation.playState !== 'running') return 1;
    const value = animation.effect?.getComputedTiming().progress ?? 0;
    return reversed ? 1 - value : value;
  };
  const useCover = !!coverDirection && aspectsDiffer(from, to);
  const layerBox = useCover && coverDirection === 'close' ? from : to;
  const keyframes = useCover
    ? coverDirection === 'open'
      ? coverFlightKeyframes(from, to, fromRadius, toRadius, 'open')
      : coverFlightKeyframes(to, from, toRadius, fromRadius, 'close')
    : flightKeyframes(from, to, fromRadius, toRadius);
  const bindAnimation = (atTime?: CSSNumberish | null) => {
    if (finished || !layer) return;
    const frames = fromFilter === 'none' && toFilter === 'none' ? keyframes
      : [{ ...keyframes[0], filter: fromFilter }, { ...keyframes[1], filter: toFilter }];
    const timing = { ...spring(motion), fill: 'both' } as const;
    const next = layer.animate(hideElements.length ? [
      { ...frames[0], offset: 0, opacity: 1 }, { offset: .998, opacity: 1 }, { ...frames[1], offset: 1, opacity: 0 },
    ] : frames, timing);
    for (const fade of stageFades) fade.cancel();
    stageFades = [
      ...hideElements.map(el => el.animate([
        { opacity: 0 }, { offset: .996, opacity: 0 }, { offset: .998, opacity: 1 }, { opacity: 1 },
      ], timing)),
      ...grounds.map(({ element, frames }) => element.animate(frames, timing)),
    ];
    if (atTime != null) for (const fade of stageFades) fade.currentTime = atTime;
    if (atTime != null) next.currentTime = atTime;
    animation = next;
    void next.finished.then(() => {
      if (animation === next) cleanup();
    }, () => {
      if (animation === next) cleanup();
    });
  };
  const promote = () => {
    if (finished || !root) return;
    const current = animation;
    const atTime = current?.currentTime ?? null;
    animation = null;
    if (root.matches(':popover-open')) {
      try { root.hidePopover(); } catch {}
    }
    if (typeof root.showPopover === 'function') {
      try { root.showPopover(); } catch {}
    }
    if (current && current.playState === 'running') {
      animation = current;
    } else {
      current?.cancel();
      bindAnimation(atTime);
    }
  };
  const flight: ActiveFlight = { cancel, finish, promote, to, progress, settled, reverseTo(target, returnLanded) {
    const box = target.rect;
    if (!reversible || reversed || target.host !== hideHost || !animation || animation.playState !== 'running' ||
        Math.max(Math.abs(box.left - from.left), Math.abs(box.top - from.top), Math.abs(box.width - from.width), Math.abs(box.height - from.height)) > 2) return false;
    reversed = true;
    onEnd = returnLanded;
    flight.to = box;
    animation.reverse();
    for (const fade of stageFades) fade.reverse();
    promote();
    return true;
  } };
  activeFlight = flight;
  ({ root, layer } = mountFlightLayer(media, layerBox, grounds.map(({ element }) => element)));
  bindAnimation();
  return flight;
}

export function launchSharedOpen(
  path: string,
  stageContainer: HTMLElement | null,
  origin: SharedMediaOrigin | null,
  onlyRole?: SharedMediaRole,
): SharedReviewSource | null {
  const preview = origin?.preview ?? null;
  if (!stageContainer || !motionEnabled()) {
    releasePreview(preview, false);
    return null;
  }
  const liveOrigin = origin && origin.path === path && origin.host.isConnected && origin.host.dataset.sharedMedia === path
    ? measureHost(origin.host)
    : null;
  const source = liveOrigin ?? (origin && origin.path === path && origin.host.isConnected ? origin.snapshot : null) ?? findSharedMedia(path, onlyRole ?? 'drawer', !!onlyRole);
  const target = measureHost(stageContainer);
  if (!source || !target || !source.host.isConnected || source.host.dataset.sharedMedia !== path) {
    releasePreview(preview, false);
    return null;
  }
  const lead = preview?.isConnected && preview.matches(':popover-open') ? measureHost(preview) : null;
  const start = lead ?? source;
  const { image } = target;
  const flight = runFlight({
    bitmap: image,
    src: image.currentSrc || image.src,
    from: start.rect,
    to: target.rect,
    fromRadius: start.radius,
    toRadius: target.radius,
    fromFilter: start.filter,
    toFilter: target.filter,
    fromGround: start.ground,
    toGround: target.ground,
    hideHost: source.host,
    hideElements: [stageContainer],
    motion: 'smooth',
    coverDirection: !lead && source.cover ? 'open' : undefined,
    reversible: true,
  });
  releasePreview(preview, !!flight);
  const role = source.host.dataset.sharedRole === 'drawer' ? 'drawer' : 'card';
  return flight ? retainReviewSource({ path, role, host: source.host, snapshot: source }, flight.settled) : null;
}

export function launchSharedClose(
  snapshot: SharedMediaSnapshot | null,
  origin: SharedMediaOrigin | null,
  onlyRole: SharedMediaRole | undefined,
  held: SharedReviewSource | null,
  overlay: HTMLElement | null,
): boolean {
  if (!motionEnabled()) {
    held?.reveal();
    return false;
  }
  const source = held?.origin ?? origin;
  const sameOrigin = snapshot && source && (!onlyRole || source.role === onlyRole) && source.path === snapshot.path &&
    source.host.isConnected && source.host.dataset.sharedMedia === snapshot.path ? measureVisibleHost(source.host) : null;
  const destination = snapshot && (sameOrigin ?? findSharedMedia(snapshot.path, onlyRole ?? source?.role ?? 'drawer', !!onlyRole));
  const landed = held && destination && destination.host === held.origin.host ? () => held.reveal() : undefined;
  if (!landed) held?.reveal(overlay);
  if (!snapshot || !destination) return false;
  if (activeFlight?.reverseTo(destination, landed)) return true;
  const flight = runFlight({
    bitmap: snapshot.image,
    src: snapshot.src,
    from: snapshot.rect,
    to: destination.rect,
    fromRadius: snapshot.radius,
    toRadius: destination.radius,
    fromFilter: snapshot.filter,
    toFilter: destination.filter,
    fromGround: snapshot.ground,
    toGround: destination.ground,
    hideHost: destination.host,
    hideElements: [],
    motion: 'snappy',
    coverDirection: destination.cover ? 'close' : undefined,
    onEnd: landed,
  });
  if (!flight) landed?.();
  return !!flight;
}
