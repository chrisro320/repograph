import type { AssetItem } from '@contract';
import { fileUrl, loadRead, loadReview, loadAssetPage, loadPreviewTarget, thumbUrl } from '../../api';
import { assetPageSize } from '../../api/hooks';
import { prepareImage } from '../../shared/imagePreparation';
import { modelThumbnailKey, prepareModelThumbnail } from '../../shared/modelThumbnailCache';
import { columnCount, galleryGap, galleryLayoutPreference, minCardWidth, plateHeight } from './galleryLayout';
import { galleryPageQuery, readQuery } from './galleryQuery';
import { onlyPlans } from './gallerySelection';

export function prepareGalleryThumbnail(item: AssetItem, sets: boolean, repoRoot: string, signal?: AbortSignal): Promise<unknown> | undefined {
  const cover = prepareMediaThumbnail(item, 320, repoRoot, signal);
  const set = sets ? item.set : null;
  if (!set?.previews.length) return cover;
  const neighbours = loadRead('set', [set.id]).then(detail => Promise.all(set.previews.slice(0, 2).map(path => {
    const member = detail.items.find(candidate => candidate.path === path);
    return member ? prepareMediaThumbnail(member, 160, repoRoot, signal) : undefined;
  })), () => undefined);
  return cover ? Promise.all([cover, neighbours]) : neighbours;
}

function prepareMemberThumbnails(items: AssetItem[], repoRoot: string, signal?: AbortSignal) {
  if (!signal?.aborted) return Promise.allSettled(items.map(item => prepareMediaThumbnail(item, 160, repoRoot, signal)));
}

export async function prepareSetDetail(id: string, members: boolean, repoRoot: string, signal?: AbortSignal) {
  if (signal?.aborted) return;
  await Promise.allSettled([
    loadRead('setSimilar', [id, 24]).then(similar => members ? prepareMemberThumbnails(similar.items, repoRoot, signal) : undefined),
    loadRead('set', [id]).then(set => {
      if (signal?.aborted) return;
      const cover = set.items.find(item => item.path === set.cover_path) ?? set.items[0];
      return Promise.allSettled([
        cover && prepareMediaThumbnail(cover, 640, repoRoot, signal),
        members ? prepareMemberThumbnails(set.items, repoRoot, signal) : undefined,
      ]);
    }),
  ]);
}

export async function prepareFileDetail(path: string, repoRoot: string, signal?: AbortSignal, expanded = false) {
  if (signal?.aborted) return;
  await Promise.allSettled([loadReview(path).then(async ({ asset }) => {
    if (signal?.aborted) return;
    if (!expanded) return asset.kind === 'image' ? prepareMediaThumbnail(asset, 640, repoRoot, signal) : undefined;
    const filmstrip = asset.set ? loadRead('set', [asset.set.id]).then(
      set => prepareMemberThumbnails(set.items, repoRoot, signal),
      () => prepareMediaThumbnail(asset, 160, repoRoot, signal),
    ) : prepareMediaThumbnail(asset, 160, repoRoot, signal);
    const photo = asset.kind === 'image';
    await Promise.allSettled([
      filmstrip,
      photo ? prepareImage(fileUrl(asset.path, asset.mtime)) : undefined,
      photo || (asset.kind === 'model' && asset.ext === 'glb') ? prepareMediaThumbnail(asset, 1024, repoRoot, signal) : undefined,
    ]);
  })]);
}

export function prepareMediaThumbnail(item: AssetItem, size: number, repoRoot: string, signal?: AbortSignal) {
  if (signal?.aborted) return;
  if (item.kind === 'image' || item.kind === 'video') return prepareImage(thumbUrl(item.path, size, item.mtime));
  if (item.kind === 'model' && /\.(glb|gltf)$/i.test(item.path)) {
    return prepareModelThumbnail(modelThumbnailKey(repoRoot, item.path, item.mtime, item.size), item.path, signal);
  }
}

async function prepareGalleryDetail(params: URLSearchParams, repoRoot: string, signal: AbortSignal) {
  const setId = params.get('set');
  const selected = params.get('path');
  const preview = params.get('preview');
  const set = setId ? loadRead('set', [setId]) : undefined;
  async function prepareReview(path: string) {
    if (signal.aborted || !path) return null;
    const { asset } = await loadReview(path);
    if (signal.aborted) return null;
    const eligibility = asset.kind === 'image' ? loadPreviewTarget(asset.path, signal) : null;
    if (preview && asset.kind === 'image') await prepareImage(fileUrl(asset.path, asset.mtime));
    else if (asset.kind === 'image' || (preview && asset.kind === 'model')) await prepareMediaThumbnail(asset, 640, repoRoot, signal);
    return eligibility;
  }
  try {
    if (selected) {
      const [review] = await Promise.allSettled([prepareReview(selected), set]);
      return review.status === 'fulfilled' ? review.value : null;
    }
    const detail = await set;
    if (signal.aborted || !detail) return null;
    if (preview) return await prepareReview(preview === '1' ? detail.cover_path : preview);
    const cover = detail.items.find(item => item.path === detail.cover_path) ?? detail.items[0];
    if (cover) await prepareMediaThumbnail(cover, 640, repoRoot, signal);
  } catch { return null; }
  return null;
}

export async function prepareGallery(params: URLSearchParams, repoRoot: string, signal: AbortSignal, detailOnly = false) {
  const detail = prepareGalleryDetail(params, repoRoot, signal);
  if (detailOnly) return detail;
  const query = readQuery(params);
  const { request } = galleryPageQuery(query, params);
  await Promise.allSettled([loadRead('planned', [])]);
  if (signal.aborted) return;
  const support = Promise.allSettled([
    loadRead('taxonomy', []), loadRead('overview', []),
    query.ref?.includes('orphan') ? loadRead('hygiene', []) : undefined,
  ]);
  const thumbnails = onlyPlans(query) ? undefined : loadAssetPage(request, { layout: true }).then(async page => {
    if (signal.aborted) return;
    const { density, arrange } = galleryLayoutPreference();
    const height = window.innerHeight;
    const width = document.documentElement.clientWidth;
    const aspect = Number(getComputedStyle(document.documentElement).getPropertyValue('--card-aspect'));
    const maxColumns = columnCount(width, density);
    let count = 0;
    for (let columns = 1; columns <= maxColumns; columns++) {
      const ends = Array<number>(columns).fill(0);
      const cell = columns === 1 ? Math.max(1, Math.min(width - 64, minCardWidth[density])) : minCardWidth[density];
      let i = 0;
      for (; i < page.total; i++) {
        let lane = 0;
        for (let n = 1; n < columns; n++) if (ends[n] < ends[lane]) lane = n;
        if (ends[lane] >= height) break;
        ends[lane] += plateHeight(cell, aspect, arrange, page.layout?.[i]) + galleryGap;
      }
      count = Math.max(count, i);
    }
    const prepare = (items: AssetItem[], offset: number) => signal.aborted ? undefined :
      Promise.all(items.slice(0, count - offset).map(item => prepareGalleryThumbnail(item, !!query.sets, repoRoot, signal)));
    const pending: (Promise<unknown> | undefined)[] = [prepare(page.items, 0)];
    for (let offset = assetPageSize; offset < count; offset += assetPageSize) {
      pending.push(loadAssetPage(request, { offset }).then(next => prepare(next.items, offset)));
    }
    await Promise.allSettled(pending);
  });
  const [previewTarget] = await Promise.all([detail, support, Promise.resolve(thumbnails).catch(() => undefined)]);
  return previewTarget;
}
