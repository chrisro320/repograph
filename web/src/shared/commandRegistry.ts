import { useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';

export interface Shortcut { keys: readonly string[]; label: string }
export interface Command { label: string; detail?: string; run: () => void; frequent?: boolean }
export interface CommandSection { title: string; shortcuts?: readonly Shortcut[]; commands?: readonly Command[] }
export interface RegisteredSection { section: CommandSection; level: number; anchor: RefObject<HTMLElement | null> | null }
export interface ShortcutGroup { title: string; shortcuts: Shortcut[] }

export const sectionLevel = { site: 0, page: 1, panel: 2, overlay: 3 } as const;

const registered = new Set<RegisteredSection>();

export function useCommandSection(section: CommandSection | null, level: number, anchor?: RefObject<HTMLElement | null>) {
  const [entry] = useState<RegisteredSection>(() => ({ section: section ?? { title: '' }, level, anchor: anchor ?? null }));
  useLayoutEffect(() => {
    if (!section) {
      registered.delete(entry);
      return;
    }
    entry.section = section;
    registered.add(entry);
  });
  useLayoutEffect(() => () => { registered.delete(entry); }, [entry]);
}

export function currentSections(): readonly RegisteredSection[] {
  return [...registered].sort((a, b) => a.level - b.level);
}

export function shortcutGroups(sections: readonly RegisteredSection[], layer: (entry: RegisteredSection) => boolean): ShortcutGroup[] {
  const groups = new Map<string, ShortcutGroup>();
  for (const entry of [...sections].sort((a, b) => b.level - a.level)) {
    if (!entry.section.shortcuts?.length || (entry.level !== sectionLevel.site && !layer(entry))) continue;
    const group = groups.get(entry.section.title) ?? { title: entry.section.title, shortcuts: [] };
    groups.set(entry.section.title, group);
    for (const shortcut of entry.section.shortcuts) {
      if (!group.shortcuts.some(known => known.label === shortcut.label && known.keys.join() === shortcut.keys.join())) group.shortcuts.push(shortcut);
    }
  }
  return [...groups.values()];
}

export function shortcutsFor(layer: Element | null) {
  return shortcutGroups(currentSections(), entry => (entry.anchor?.current?.closest('dialog') ?? null) === layer);
}
