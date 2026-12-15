import { t } from '../../i18n';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { AssetItem } from '@contract';
import { cachedRead, cachedReview, loadRead, loadReview, thumbUrl } from '../../api';
import { imageState, prepareImage } from '../../shared/imagePreparation';
import { fullImageUrl } from '../../shared/imageUrls';
import { prepareMediaThumbnail } from './galleryPreparation';
import type { KnownMediaAsset } from './galleryPreparation';

export interface DrawerTarget {
  path: string;
  setId: string;
  planId: string;
  preview: string | null;
}

export type DrawerKind = 'asset' | 'set' | 'plan';

export interface DrawerFailure {
  key: string;
  target: DrawerTarget;
  error: unknown;
}

export function drawerKey(target: DrawerTarget | null): string {
  return target ? `${target.setId}\0${target.path}\0${target.planId}\0${target.preview ?? ''}` : '';
}

export function drawerKind(target: DrawerTarget | null): DrawerKind | null {
  return !target ? null : target.path ? 'asset' : target.setId ? 'set' : target.planId ? 'plan' : null;
}

export function drawerExpanded(target: DrawerTarget | null): boolean {
  return !!(target?.preview && (target.path || target.setId));
}

export function drawerLabel(target: DrawerTarget | null): string {
  return !target ? '' : target.path ? t.assets.shared.asset : target.setId ? t.assets.shared.assetSet : t.assets.shared.request;
}

export function hasDecodedPreview(asset: Pick<AssetItem, 'path' | 'kind' | 'mtime'>, width = 640): boolean {
  if (asset.kind !== 'image') return true;
  if (imageState(thumbUrl(asset.path, width, asset.mtime)) === 'ready') return true;
  if (imageState(fullImageUrl(asset.path, asset.mtime)) === 'ready') return true;
  if (width > 320 && imageState(thumbUrl(asset.path, 320, asset.mtime)) === 'ready') return true;
  return width > 160 && imageState(thumbUrl(asset.path, 160, asset.mtime)) === 'ready';
}

export function isDrawerReady(target: DrawerTarget): boolean {
  if (target.path) {
    const review = cachedReview(target.path);
    if (!review) return false;
    if (target.setId && !cachedRead('set', [target.setId])) return false;
    if (!drawerExpanded(target) && review.asset.kind === 'image' && !hasDecodedPreview(review.asset)) return false;
    return true;
  }
  if (target.setId) {
    const set = cachedRead('set', [target.setId]);
    if (!set) return false;
    if (drawerExpanded(target)) {
      const previewPath = target.preview === '1' ? set.cover_path : target.preview!;
      return !previewPath || cachedReview(previewPath) !== undefined;
    }
    const cover = set.items.find(item => item.path === set.cover_path) ?? set.items[0];
    if (cover && cover.kind === 'image' && !hasDecodedPreview(cover)) return false;
    return true;
  }
  return !!target.planId && cachedRead('planned', []) !== undefined;
}

function warmReadyTarget(target: DrawerTarget, repoRoot: string) {
  if (target.path) {
    const review = cachedReview(target.path);
    if (review?.asset.kind === 'image') void prepareImage(thumbUrl(review.asset.path, 640, review.asset.mtime));
    return;
  }
  if (target.setId) {
    const set = cachedRead('set', [target.setId]);
    if (!set) return;
    if (drawerExpanded(target)) {
      const previewPath = target.preview === '1' ? set.cover_path : target.preview!;
      const review = previewPath ? cachedReview(previewPath) : undefined;
      if (review?.asset.kind === 'image') {
        void prepareImage(fullImageUrl(review.asset.path, review.asset.mtime));
        void prepareImage(thumbUrl(review.asset.path, 640, review.asset.mtime));
      }
      return;
    }
    const cover = set.items.find(item => item.path === set.cover_path) ?? set.items[0];
    if (cover) void prepareMediaThumbnail(cover, 640, repoRoot);
    for (const member of set.items.slice(0, 12)) void prepareMediaThumbnail(member, 160, repoRoot);
    void loadRead('setSimilar', [target.setId, 24]).catch(() => {});
  }
}

export async function prepareDrawerTarget(
  target: DrawerTarget,
  repoRoot: string,
  signal: AbortSignal,
  findAsset?: (path: string) => KnownMediaAsset | undefined,
) {
  if (target.path) {
    const known = findAsset?.(target.path);
    const expanded = drawerExpanded(target);
    const knownMedia = !expanded && known?.kind === 'image' ? prepareImage(thumbUrl(known.path, 640, known.mtime)) : undefined;
    const setPromise = target.setId ? loadRead('set', [target.setId]) : undefined;
    const [review] = await Promise.all([loadReview(target.path), setPromise]);
    if (signal.aborted) return;
    if (review.asset.kind === 'image') {
      const target640 = thumbUrl(review.asset.path, 640, review.asset.mtime);
      const media = known && known.mtime === review.asset.mtime && knownMedia ? knownMedia : prepareImage(target640);
      if (!expanded && !hasDecodedPreview(review.asset)) await media;
      else void media;
    }
    return;
  }
  if (target.setId) {
    const expanded = drawerExpanded(target);
    const directPreview = expanded && target.preview && target.preview !== '1' ? target.preview : '';
    const [set] = await Promise.all([loadRead('set', [target.setId]), directPreview ? loadReview(directPreview) : undefined]);
    if (signal.aborted) return;
    if (expanded) {
      const previewPath = directPreview || set.cover_path;
      if (previewPath && !directPreview) await loadReview(previewPath);
      if (signal.aborted) return;
      const review = previewPath ? cachedReview(previewPath) : undefined;
      if (review?.asset.kind === 'image') {
        void prepareImage(fullImageUrl(review.asset.path, review.asset.mtime));
        void prepareImage(thumbUrl(review.asset.path, 640, review.asset.mtime));
      }
      return;
    }
    void loadRead('setSimilar', [target.setId, 24]).catch(() => {});
    const cover = set.items.find(item => item.path === set.cover_path) ?? set.items[0];
    for (const member of set.items.slice(0, 12)) void prepareMediaThumbnail(member, 160, repoRoot, signal);
    if (cover && cover.kind === 'image') {
      const media = prepareImage(thumbUrl(cover.path, 640, cover.mtime));
      if (!hasDecodedPreview(cover)) await media;
      else void media;
    }
    return;
  }
  if (target.planId) {
    await loadRead('planned', []);
  }
}

export function useDrawerPresentation(
  requested: DrawerTarget | null,
  repoRoot: string,
  findAsset?: (path: string) => KnownMediaAsset | undefined,
) {
  const requestedKey = drawerKey(requested);
  const requestedRef = useRef(requested);
  requestedRef.current = requested;
  const findRef = useRef(findAsset);
  findRef.current = findAsset;
  const [presented, setPresented] = useState<DrawerTarget | null>(() => requested && isDrawerReady(requested) ? requested : null);
  const presentedRef = useRef(presented);
  presentedRef.current = presented;
  const [waitingKey, setWaitingKey] = useState<string>();
  const [failure, setFailure] = useState<DrawerFailure>();
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setFailure(undefined);
    setAttempt(value => value + 1);
  }, []);

  useLayoutEffect(() => {
    const follow = (event: Event) => {
      const change = (event as CustomEvent<{ from: string; to: string }>).detail;
      const current = presentedRef.current;
      if (!change || !current || current.path !== change.from && current.preview !== change.from) return;
      const next = { ...current, path: current.path === change.from ? change.to : current.path,
        preview: current.preview === change.from ? change.to : current.preview };
      presentedRef.current = next;
      setPresented(next);
      setWaitingKey(undefined);
      setFailure(undefined);
    };
    window.addEventListener('repograph:asset-renamed', follow);
    return () => window.removeEventListener('repograph:asset-renamed', follow);
  }, []);

  useLayoutEffect(() => {
    const target = requestedRef.current;
    if (!target) {
      setPresented(null);
      setWaitingKey(undefined);
      setFailure(undefined);
      return;
    }
    const current = presentedRef.current;
    if (drawerKey(current) === requestedKey) {
      setWaitingKey(undefined);
      setFailure(undefined);
      return;
    }
    setWaitingKey(undefined);
    if ((drawerExpanded(target) && drawerExpanded(current)) || isDrawerReady(target)) {
      warmReadyTarget(target, repoRoot);
      setPresented(target);
      setFailure(undefined);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const deadline = window.setTimeout(() => setWaitingKey(requestedKey), 350);
    void prepareDrawerTarget(target, repoRoot, signal, findRef.current).then(() => {
      if (signal.aborted) return;
      setPresented(target);
      setWaitingKey(undefined);
      setFailure(undefined);
    }).catch(error => {
      if (signal.aborted) return;
      setWaitingKey(undefined);
      setFailure({ key: requestedKey, target, error });
    }).finally(() => window.clearTimeout(deadline));
    return () => {
      controller.abort();
      window.clearTimeout(deadline);
    };
  }, [requestedKey, repoRoot, attempt]);

  const error = failure?.key === requestedKey ? failure : null;
  const waiting = !!requested && waitingKey === requestedKey && !error;
  return { presented: requested ? presented : null, waiting, error, retry };
}
