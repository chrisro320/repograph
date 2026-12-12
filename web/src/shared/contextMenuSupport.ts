import type { KeyboardEvent, MouseEvent } from 'react';
import { hasOpenDialog, isMoveShortcut, isTypingTarget } from './shortcuts';
import type { ShortcutEventLike } from './shortcuts';

export interface MenuPosition {
  left: number;
  top: number;
}

export interface AssetContextResolution {
  preserveSelection: boolean;
  paths: string[];
  count: number;
}

export function shouldUseNativeContextMenu(target: EventTarget | null, selectedText?: string): boolean {
  if (isTypingTarget(target)) return true;
  const text = selectedText ?? (typeof window !== 'undefined' ? window.getSelection()?.toString() ?? '' : '');
  return text.trim().length > 0;
}

export function isContextMenuKey(event: ShortcutEventLike): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  if (isTypingTarget(event.target) || hasOpenDialog(event.target)) return false;
  if (event.key === 'ContextMenu') return !event.ctrlKey && !event.metaKey && !event.altKey;
  return event.shiftKey && event.key === 'F10' && !event.ctrlKey && !event.metaKey && !event.altKey;
}

export function cardContext(open: (x: number, y: number, trigger: HTMLElement) => void, move?: (trigger: HTMLElement) => void) {
  return {
    onContextMenu(event: MouseEvent<HTMLElement>) {
      if (shouldUseNativeContextMenu(event.target)) return;
      event.preventDefault();
      open(event.clientX, event.clientY, event.currentTarget);
    },
    onContextKeyDown(event: KeyboardEvent<HTMLElement>) {
      const el = event.currentTarget;
      if (move && isMoveShortcut(event)) { event.preventDefault(); move(el); return; }
      if (!isContextMenuKey(event)) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      open(rect.left + Math.min(rect.width * .5, 120), rect.bottom, el);
    },
  };
}

export function clampMenuPosition(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8,
): MenuPosition {
  const maxLeft = Math.max(margin, viewportWidth - menuWidth - margin);
  const maxTop = Math.max(margin, viewportHeight - menuHeight - margin);
  return {
    left: Math.max(margin, Math.min(x, maxLeft)),
    top: Math.max(margin, Math.min(y, maxTop)),
  };
}

export function resolveAssetContextTarget(
  assetPath: string,
  selectedPaths: ReadonlySet<string> | null | undefined,
): AssetContextResolution {
  if (selectedPaths && selectedPaths.size > 0 && selectedPaths.has(assetPath)) {
    const paths = [...selectedPaths];
    return { preserveSelection: true, paths, count: paths.length };
  }
  return { preserveSelection: false, paths: [assetPath], count: 1 };
}

export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof window !== 'undefined' && window.repographDesktop?.copyText) {
    try {
      return await window.repographDesktop.copyText(text);
    } catch {
      return false;
    }
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
    }
  }
  if (typeof document === 'undefined') return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  area.style.pointerEvents = 'none';
  const focused = document.activeElement;
  const host = focused?.closest('dialog[open]') ?? Array.from(document.querySelectorAll('dialog[open]')).at(-1) ?? document.body;
  host.append(area);
  area.focus({ preventScroll: true });
  area.select();
  let ok = false;
  try {
    ok = document.activeElement === area && area.selectionEnd === text.length && document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    area.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
  return ok;
}

export function downloadFile(href: string, name: string) {
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  link.click();
}

export function canCopyImage() {
  return typeof window !== 'undefined' && window.isSecureContext && typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write;
}

export async function copyImage(image: HTMLImageElement): Promise<boolean> {
  const png = new Promise<Blob>((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) { reject(new Error('canvas')); return; }
    context.drawImage(image, 0, 0);
    canvas.toBlob(blob => { if (blob) resolve(blob); else reject(new Error('blob')); }, 'image/png');
  });
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    return true;
  } catch {
    return false;
  }
}
