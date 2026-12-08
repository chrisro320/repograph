import type { ManageNotice } from '../shared/manageNotice';

export type NavPlacement = 'primary' | 'tools';
export type NavPreferences = Readonly<Partial<Record<string, NavPlacement>>>;
export interface NavSettings {
  value: NavPreferences;
  notice?: ManageNotice & { previous?: NavPreferences };
}

export function changeNavPlacement(previous: NavPreferences, key: string, label: string, place: NavPlacement | ''): NavSettings {
  const value = { ...previous };
  if (place) value[key] = place;
  else delete value[key];
  const message = place === 'primary' ? `已將「${label}」固定至主要導覽` : place === 'tools' ? `已將「${label}」移到工具選單` : `已自動安排「${label}」`;
  return { value, notice: { message, previous, undoable: true } };
}

export function undoNavPlacement(settings: NavSettings): NavSettings {
  return settings.notice?.previous ? { value: settings.notice.previous } : settings;
}

const key = 'repograph.project.navigation';
const storageKey = (root: string) => typeof window !== 'undefined' && 'repographPreferences' in window ? key : `${key}:${root}`;

export function readNavPreferences(root: string, storage?: Pick<Storage, 'getItem'>): NavPreferences {
  try {
    const value: unknown = JSON.parse((storage ?? localStorage).getItem(storageKey(root)) ?? 'null');
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).filter(([, place]) => place === 'primary' || place === 'tools'));
    }
  } catch {}
  return {};
}

export function saveNavPreferences(root: string, preferences: NavPreferences, storage?: Pick<Storage, 'setItem' | 'removeItem'>) {
  const target = storage ?? localStorage;
  const name = storageKey(root);
  if (!Object.keys(preferences).length) target.removeItem(name);
  else target.setItem(name, JSON.stringify(preferences));
}
