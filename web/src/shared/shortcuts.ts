export interface ShortcutEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  target: EventTarget | null;
}

interface ElementLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
  matches?: (selector: string) => boolean;
}

const TYPING_TAGS: Record<string, true> = { INPUT: true, TEXTAREA: true, SELECT: true };
const TYPING_ROLES: Record<string, true> = { textbox: true, combobox: true, searchbox: true };
const TYPING_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"], [role="searchbox"]';

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as ElementLike;
  if (el.tagName && TYPING_TAGS[el.tagName.toUpperCase()]) return true;
  if (el.isContentEditable) return true;
  const editable = el.getAttribute?.('contenteditable');
  if (editable === '' || editable === 'true') return true;
  const role = el.getAttribute?.('role');
  if (role && TYPING_ROLES[role]) return true;
  if (typeof el.closest === 'function' && el.closest(TYPING_SELECTOR)) return true;
  return false;
}

export function hasOpenDialog(target: EventTarget | null): boolean {
  if (target && typeof target === 'object') {
    const el = target as ElementLike;
    if (typeof el.closest === 'function' && el.closest('dialog[open]')) return true;
  }
  return typeof document !== 'undefined' && !!document.querySelector('dialog[open]');
}

export function shortcutLabel(key: string, userAgent = globalThis.navigator?.userAgent ?? ''): string {
  return /Mac|iPad|iPhone/.test(userAgent) ? `⌘${key}` : `Ctrl+${key}`;
}

export function isUndoShortcut(event: ShortcutEventLike): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return false;
  if (event.key.toLowerCase() !== 'z') return false;
  const target = event.target as ElementLike | null;
  if (target?.matches?.('[data-picker-row]')) return true;
  return (!isTypingTarget(event.target) || !!target?.matches?.('select[aria-keyshortcuts~="Control+Z"]')) && !hasOpenDialog(event.target);
}

export function isMoveShortcut(event: ShortcutEventLike): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  if (event.key.toLowerCase() !== 'm') return false;
  return !isTypingTarget(event.target) && !hasOpenDialog(event.target);
}
