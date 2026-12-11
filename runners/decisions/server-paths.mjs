import { realpathSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';

function withoutNamespace(path) {
  return path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\(?=[a-z]:\\)/i, '');
}

export function canonicalDir(path, platform = process.platform, realpath = realpathSync.native) {
  const windows = platform === 'win32';
  const normal = windows ? withoutNamespace(path) : path;
  try {
    const resolved = realpath(normal);
    return windows ? withoutNamespace(resolved) : resolved;
  } catch {
    return (windows ? win32 : posix).resolve(normal);
  }
}

export function sameCanonicalPath(left, right, platform = process.platform, stat = statSync) {
  if (left === right) return true;
  if (!left || !right || !['win32', 'darwin'].includes(platform) || left.toLowerCase() !== right.toLowerCase()) return false;
  try {
    const a = stat(left, { bigint: true }), b = stat(right, { bigint: true });
    return a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}
