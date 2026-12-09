import type { AssetItem } from '@contract';
import { currentMeta, fileUrl, loadRead, loadReview, loadAssetPage, thumbUrl } from '../../api';
import { assetPageSize } from '../../api/hooks';
import { prepareImage } from '../../shared/imagePreparation';
import { modelThumbnailKey, prepareModelThumbnail } from '../../shared/modelThumbnailCache';
import { planningAvailable } from '../../shared/planning';
import { columnCount, galleryGap, galleryLayoutPreference, minCardWidth, wallLayout } from './galleryLayout';
import { galleryFilterParams, galleryPageQuery, readQuery } from './galleryQuery';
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

export type KnownMediaAsset = Pick<AssetItem, 'path' | 'kind' | 'mtime' | 'size'>;

export async function prepareSetDetail(id: string, members: boolean, repoRoot: string, signal?: AbortSignal, knownCover?: KnownMediaAsset) {
  if (signal?.aborted) return;
  await Promise.allSettled([
    knownCover ? prepareMediaThumbnail(knownCover, 640, repoRoot, signal) : undefined,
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

export async function prepareFileDetail(path: string, repoRoot: string, signal?: AbortSignal, expanded = false, known?: KnownMediaAsset) {
  if (signal?.aborted) return;
  const knownThumb = known && !expanded && known.kind === 'image' ? prepareMediaThumbnail(known, 640, repoRoot, signal) : undefined;
  const knownFull = known && expanded && known.kind === 'image' ? prepareImage(fileUrl(known.path, known.mtime)) : undefined;
  const knownLarge = known && expanded && (known.kind === 'image' || (known.kind === 'model' && /\.(glb|gltf)$/i.test(known.path)))
    ? prepareMediaThumbnail(known, 1024, repoRoot, signal) : undefined;
  await Promise.allSettled([
    knownThumb,
    knownFull,
    knownLarge,
    loadReview(path).then(async ({ asset }) => {
      if (signal?.aborted) return;
      if (!expanded) return Promise.allSettled([asset.kind === 'image' ? prepareMediaThumbnail(asset, 640, repoRoot, signal) : undefined,
        asset.set ? loadRead('set', [asset.set.id]) : undefined]);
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
    }),
  ]);
}

export function prepareMediaThumbnail(item: KnownMediaAsset, size: number, repoRoot: string, signal?: AbortSignal) {
  if (signal?.aborted) return;
  if (item.kind === 'image' || item.kind === 'video') return prepareImage(thumbUrl(item.path, size, item.mtime));
  if (item.kind === 'model' && /\.(glb|gltf)$/i.test(item.path)) {
    return prepareModelThumbnail(modelThumbnailKey(repoRoot, item.path, item.mtime, item.size), item.path, signal);
  }
}

export async function prepareGallery(params: URLSearchParams, repoRoot: string, signal: AbortSignal) {
  const [catalog] = await Promise.allSettled([loadRead('planned', []), loadRead('overview', [])]);
  if (signal.aborted) return;
  const planning = planningAvailable(currentMeta()?.planning.enabled, catalog.status === 'fulfilled' ? catalog.value.items.length : 0);
  const filters = galleryFilterParams(params, planning);
  const query = readQuery(filters);
  const { request } = galleryPageQuery(query, filters, planning);
  const setId = params.get('set');
  const quick = params.get('quick');
  const selected = quick || params.get('path');
  const preview = params.get('preview');
  const detail = setId ? loadRead('set', [setId]).then(async set => {
    if (signal.aborted || selected) return;
    const cover = set.items.find(item => item.path === set.cover_path) ?? set.items[0];
    if (preview) await prepareReview(preview === '1' ? set.cover_path : preview);
    else await Promise.allSettled([
      cover && prepareMediaThumbnail(cover, 640, repoRoot, signal),
      prepareMemberThumbnails(set.items.slice(0, 12), repoRoot, signal),
    ]);
  }) : undefined;
  async function prepareReview(path: string) {
    if (!path) return;
    const { asset } = await loadReview(path);
    if (signal.aborted) return;
    await Promise.allSettled([asset.set && asset.set.id !== setId ? loadRead('set', [asset.set.id]) : undefined,
      (quick || preview) && asset.kind === 'image' ? prepareImage(fileUrl(asset.path, asset.mtime))
        : asset.kind === 'image' || (quick || preview) && asset.kind === 'model' ? prepareMediaThumbnail(asset, 640, repoRoot, signal) : undefined]);
  }
  const support = Promise.allSettled([
    loadRead('taxonomy', []), loadRead('overview', []),
    query.ref?.includes('orphan') ? loadRead('hygiene', []) : undefined,
    detail, selected ? prepareReview(selected) : undefined,
  ]);
  const thumbnails = onlyPlans(query) ? undefined : loadAssetPage(request, { layout: true }).then(async page => {
    if (signal.aborted) return;
    const { density, arrange } = galleryLayoutPreference();
    const height = window.innerHeight;
    const width = document.body.clientWidth;
    const aspect = Number(getComputedStyle(document.documentElement).getPropertyValue('--card-aspect'));
    const maxColumns = columnCount(width, density);
    const masonry = arrange === 'masonry';
    let count = 0;
    for (let columns = 1; columns <= maxColumns; columns++) {
      const wallWidth = columns === 1 ? Math.max(1, Math.min(width - 64, minCardWidth[density])) : columns * minCardWidth[density] + (columns - 1) * galleryGap;
      const { cells } = wallLayout({ width: wallWidth, density, arrange, aspect, count: page.total, pixelRatio: window.devicePixelRatio,
        ratios: masonry ? page.layout : undefined, widths: masonry ? page.layout_width : undefined });
      for (let i = cells.length - 1; i >= count; i--) if (cells[i].y < height) { count = i + 1; break; }
    }
    const prepare = (items: AssetItem[], offset: number) => signal.aborted ? undefined :
      Promise.all(items.slice(0, count - offset).map(item => prepareGalleryThumbnail(item, !!query.sets, repoRoot, signal)));
    const pending: (Promise<unknown> | undefined)[] = [prepare(page.items, 0)];
    for (let offset = assetPageSize; offset < count; offset += assetPageSize) {
      pending.push(loadAssetPage(request, { offset }).then(next => prepare(next.items, offset)));
    }
    await Promise.allSettled(pending);
  });
  await Promise.allSettled([support, thumbnails]);
}
