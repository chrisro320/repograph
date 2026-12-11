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
  type?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
  matches?: (selector: string) => boolean;
}

const TEXT_INPUT_TYPES: Record<string, true> = { text: true, search: true, email: true, url: true, tel: true, password: true, number: true, date: true, 'datetime-local': true, month: true, time: true, week: true };
const FIELD_KEYS: Record<string, true> = { ' ': true, Enter: true, ArrowLeft: true, ArrowRight: true, ArrowUp: true, ArrowDown: true, Home: true, End: true, PageUp: true, PageDown: true };
const TYPING_ROLES: Record<string, true> = { textbox: true, combobox: true, searchbox: true };
const TYPING_SELECTOR = 'textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [role="combobox"], [role="searchbox"]';

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as ElementLike;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'INPUT') return TEXT_INPUT_TYPES[el.type ?? 'text'] === true;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  const editable = el.getAttribute?.('contenteditable');
  if (editable === '' || editable === 'true') return true;
  const role = el.getAttribute?.('role');
  if (role && TYPING_ROLES[role]) return true;
  if (typeof el.closest === 'function' && el.closest(TYPING_SELECTOR)) return true;
  return false;
}

export function usesFieldKey(event: Pick<ShortcutEventLike, 'key' | 'target'>) {
  return isTypingTarget(event.target) || ((event.target as ElementLike | null)?.tagName?.toUpperCase() === 'INPUT' && FIELD_KEYS[event.key] === true);
}

export function hasOpenDialog(target: EventTarget | null): boolean {
  if (target && typeof target === 'object') {
    const el = target as ElementLike;
    if (typeof el.closest === 'function' && el.closest('dialog[open]')) return true;
  }
  return typeof document !== 'undefined' && !!document.querySelector('dialog[open]');
}

export function shortcutLabel(key: string, userAgent = globalThis.navigator?.userAgent ?? ''): string {
  if (!/Mac|iPad|iPhone/.test(userAgent)) return `Ctrl+${key}`;
  const shift = key.startsWith('Shift+');
  return `${shift ? '⇧' : ''}⌘${shift ? key.slice('Shift+'.length) : key}`;
}

export function isUndoShortcut(event: ShortcutEventLike): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return false;
  if (event.key.toLowerCase() !== 'z') return false;
  const target = event.target as ElementLike | null;
  if (target?.matches?.('[data-picker-row]')) return true;
  return (target?.tagName?.toUpperCase() === 'SELECT' || !isTypingTarget(event.target)) && !hasOpenDialog(event.target);
}

export function isMoveShortcut(event: ShortcutEventLike): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  if (event.key.toLowerCase() !== 'm') return false;
  return !isTypingTarget(event.target) && !hasOpenDialog(event.target);
}
