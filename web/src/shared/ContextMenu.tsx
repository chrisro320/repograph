import { t } from '../i18n';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { clampMenuPosition } from './contextMenuSupport';
import { usePresenceMotion } from '../design/motion';
import { sectionLevel, useCommandSection } from './commandRegistry';
import { shortcutLabel } from './shortcuts';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  title?: string;
  shortcut?: string;
  separated?: boolean;
  onSelect: () => void;
}

export interface ContextMenuProps {
  label: string;
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: (restoreFocus: boolean) => void;
  restoreOnSelect?: boolean;
  testId?: string;
}

export function ContextMenu({ label, x, y, items, onClose, restoreOnSelect = false, testId }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const exit = usePresenceMotion(menuRef);
  useCommandSection({
    title: t.shared.contextMenu.namedMenu(label),
    shortcuts: [
      { keys: ['↑', '↓'], label: t.shared.contextMenu.previousNextItem },
      { keys: ['Home', 'End'], label: t.shared.contextMenu.firstLastItem },
      ...items.flatMap(item => item.shortcut && !item.disabled ? [{ keys: [item.shortcut], label: item.label }] : []),
      { keys: ['Esc'], label: t.shared.contextMenu.closeMenu },
    ],
  }, sectionLevel.overlay, menuRef);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    if (!el.matches(':popover-open')) el.showPopover();
    const width = el.offsetWidth || 210;
    const height = el.offsetHeight || Math.max(44, items.length * 36 + 8);
    const pos = clampMenuPosition(x, y, width, height, document.documentElement.clientWidth, document.documentElement.clientHeight);
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
    const first = el.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)');
    first?.focus({ preventScroll: true });
  }, [x, y, items.length]);

  useEffect(() => {
    const closeOutside = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      onClose(false);
    };
    const onResize = () => onClose(false);
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      onClose(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose(true);
      }
    };
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('contextmenu', closeOutside, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('contextmenu', closeOutside, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [onClose]);

  function choose(item: ContextMenuItem) {
    if (item.disabled) return;
    onClose(restoreOnSelect);
    item.onSelect();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const el = menuRef.current;
    if (!el) return;
    if (event.key !== ' ' && !event.nativeEvent.isComposing && !event.altKey && (!event.shiftKey || event.key === '+') && !event.repeat) {
      const key = event.ctrlKey || event.metaKey ? shortcutLabel(event.key) : event.key;
      const action = items.find(item => !item.disabled && item.shortcut?.toLowerCase() === key.toLowerCase());
      if (action) { event.preventDefault(); choose(action); return; }
    }
    const buttons = [...el.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')];
    if (!buttons.length) return;
    const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      buttons[(currentIndex + 1 + buttons.length) % buttons.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      buttons[(currentIndex - 1 + buttons.length) % buttons.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      buttons[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      buttons.at(-1)?.focus();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      onClose(true);
    }
  }

  return (
    <div
      ref={exit}
      className="context-menu"
      popover="manual"
      role="menu"
      aria-label={label}
      data-context-menu={testId ?? 'true'}
      onKeyDown={handleKeyDown}
      onContextMenu={event => event.preventDefault()}
    >
      {items.map(item => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          data-context-action={item.id}
          className={`context-menu-item${item.separated ? ' is-separated' : ''}`}
          disabled={item.disabled}
          aria-keyshortcuts={item.shortcut}
          title={item.title}
          onClick={() => choose(item)}
        >
          {item.icon}
          <span>{item.label}</span>
          {item.shortcut && <kbd>{item.shortcut}</kbd>}
        </button>
      ))}
    </div>
  );
}
