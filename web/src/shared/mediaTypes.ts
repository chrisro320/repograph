import type { MediaKind } from '@contract';

export const imageExtensions = new Set('png apng jpg jpeg webp gif bmp tga svg avif ico tif tiff psd psb exr hdr dds qoi pnm pbm pgm ppm pam'.split(' '));
export const mediaExtensions: Record<MediaKind, ReadonlySet<string>> = {
  image: imageExtensions,
  model: new Set('glb gltf fbx obj blend'.split(' ')),
  video: new Set('mp4 webm mov m4v mkv'.split(' ')),
  audio: new Set('wav mp3 ogg flac m4a'.split(' ')),
};
const browserImages = new Set('png apng jpg jpeg webp gif bmp svg avif ico'.split(' '));
const animatedImages = new Set('png apng webp gif'.split(' '));

export function extension(path: string) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

export function mediaKind(path: string): MediaKind | undefined {
  const ext = extension(path);
  return (Object.keys(mediaExtensions) as MediaKind[]).find(kind => mediaExtensions[kind].has(ext));
}

export function matchesMediaKind(path: string, kinds?: readonly (MediaKind | 'psd')[]) {
  if (!kinds?.length) return true;
  const kind = mediaKind(path);
  return !!kind && (kinds.includes(kind) || kinds.includes('psd') && ['psd', 'psb'].includes(extension(path)));
}

export function browserDecodable(ext: string) { return browserImages.has(ext.toLowerCase()); }
export function animatedCapable(ext: string) { return animatedImages.has(ext.toLowerCase()); }
