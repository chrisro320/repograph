import { t } from '../i18n';
import { UserFacingError } from '../api';
const kinds = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const side = 2048;
const budget = 4 << 20;

export const imageLimit = 4;

export function isImage(file: Blob) {
  return kinds.includes(file.type);
}

export function decodeImage(url: string): Promise<void> {
  const image = new Image();
  image.src = url;
  return image.decode().catch(() => undefined);
}

export async function prepareImage(file: Blob): Promise<Blob> {
  if (!isImage(file)) throw new UserFacingError(t.shared.general.imageTypesOnly);
  const bitmap = await createImageBitmap(file).catch(() => { throw new UserFacingError(t.shared.assistantImages.imageReadFailed); });
  try {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= budget) return file;
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 });
  } finally {
    bitmap.close();
  }
}

export async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}
