import { fileUrl, thumbUrl } from '../api';
import { browserDecodable, extension } from './mediaTypes';

export function fullImageUrl(path: string, mtime: string) {
  return browserDecodable(extension(path)) ? fileUrl(path, mtime) : `${thumbUrl(path, 1024, mtime)}&full=1`;
}
