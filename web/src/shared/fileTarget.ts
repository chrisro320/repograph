import { parseHash } from '../routes';
import { galleryReviewAddress } from './reviewNavigation';

export type FileTarget = { kind: 'file' | 'folder' | 'tree' | 'path' | 'commit' | 'set'; value: string };

export function linkTarget(hash: string): FileTarget | null {
  const { view, params } = parseHash(hash);
  if (view === 'assets') {
    const { path, setId } = galleryReviewAddress(params);
    return path ? { kind: 'file', value: path } : setId ? { kind: 'set', value: setId } : null;
  }
  if (view === 'units') {
    const id = params.get('id');
    return id ? { kind: 'folder', value: id } : null;
  }
  const path = params.get('path');
  if (!path || (view !== 'docs' && view !== 'tree')) return null;
  return { kind: view === 'docs' || params.has('line') ? 'file' : 'tree', value: path };
}

const targetSelector = '[data-file-path], [data-folder-path], [data-copy-path], [data-commit-id], [data-file-set], a[href^="#/"]';

export function fileTarget(source: EventTarget | null) {
  if (!(source instanceof Element) || source.closest('[role="menu"], [inert], [data-leaving], [aria-disabled="true"], :disabled')) return null;
  const element = source.closest<HTMLElement>(targetSelector);
  if (!element) return null;
  const control = source.closest('button, a, input, textarea, select, summary, [role="button"], [popover]');
  if (control && control !== element && element.contains(control)) return null;
  const { filePath, folderPath, copyPath, commitId, fileSet } = element.dataset;
  let target: FileTarget | null;
  if (filePath) target = { kind: 'file', value: filePath };
  else if (folderPath) target = { kind: 'folder', value: folderPath };
  else if (copyPath) target = { kind: 'path', value: copyPath };
  else if (commitId) target = { kind: 'commit', value: commitId };
  else if (fileSet) target = { kind: 'set', value: fileSet };
  else {
    if (element.matches('.button, [role="tab"], [data-no-file-menu], [download]') || element.closest('.app-sidebar')) return null;
    target = linkTarget(element.getAttribute('href') ?? '');
  }
  return target && { element, target };
}
