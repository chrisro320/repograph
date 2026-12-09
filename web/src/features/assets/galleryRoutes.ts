import { href, parseHash } from '../../routes';

type Changes = Record<string, string | null>;
export function galleryUrl(params: URLSearchParams, changes: Changes) {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) {
    if (value) next.set(key, value); else next.delete(key);
  }
  return href('assets', next);
}

export const gallerySelectionClear = { path: null, plan: null, set: null, preview: null, quick: null };

export function quickLookChanges(path: string, setId: string | null = null): Changes {
  return { ...gallerySelectionClear, quick: path, set: setId };
}

export function galleryCardLinks(base: string) {
  const prefix = base + (base.includes('?') ? '&' : '?');
  const encode = encodeURIComponent;
  return {
    assetUrl(path: string, expand = false, fromSet: string | null = null) {
      if (expand) return `${prefix}quick=${encode(path)}${fromSet ? `&set=${encode(fromSet)}` : ''}`;
      let query = path ? `path=${encode(path)}` : '';
      if (fromSet) query += `${query ? '&' : ''}set=${encode(fromSet)}`;
      return query ? `${prefix}${query}` : base;
    },
    setUrl: (id: string) => id ? `${prefix}set=${encode(id)}` : base,
    planUrl: (id: string) => id ? `${prefix}plan=${encode(id)}` : base,
  };
}

export function setChanges(id: string): Changes {
  return { ...gallerySelectionClear, set: id };
}

export function setPreviewChanges(id: string, member: string): Changes {
  return { ...gallerySelectionClear, set: id, preview: member };
}

export function adjacentAssetChanges(path: string, expanded: boolean, collapsedSet?: string): Changes {
  if (expanded) return { path, plan: null };
  return collapsedSet ? setChanges(collapsedSet) : { ...gallerySelectionClear, path };
}

export function navigateFilters(changes: Changes, replace = false, snapshot = window.location.hash) {
  const { view, params } = parseHash(snapshot);
  if (view !== 'assets' || snapshot !== window.location.hash) return;
  const next = galleryUrl(params, changes);
  if (next === snapshot) return;
  if (replace) window.location.replace(next); else window.location.hash = next;
}

export function deferFilterEdit(snapshot: string, current: () => string, navigation: EventTarget, commit: () => void, delay = 250) {
  let active = true;
  const cancel = () => {
    active = false;
    clearTimeout(timer);
    navigation.removeEventListener('hashchange', cancel);
  };
  const timer = setTimeout(() => {
    const valid = active && current() === snapshot;
    cancel();
    if (valid) commit();
  }, delay);
  navigation.addEventListener('hashchange', cancel);
  return cancel;
}
