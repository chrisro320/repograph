export type NavPlacement = 'primary' | 'tools';
export type NavPreferences = Readonly<Partial<Record<string, NavPlacement>>>;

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
