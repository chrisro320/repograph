import { href, parseHash } from '../../routes';

type Changes = Record<string, string | null>;
export function galleryUrl(params: URLSearchParams, changes: Changes) {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) {
    if (value) next.set(key, value); else next.delete(key);
  }
  return href('assets', next);
}

/** Card links share the same non-drawer parameters for the lifetime of the wall. */
export function galleryCardLinks(base: string) {
  const prefix = base + (base.includes('?') ? '&' : '?');
  const encode = encodeURIComponent;
  return {
    assetUrl(path: string, expand = false, fromSet: string | null = null) {
      if (expand && fromSet) return `${prefix}set=${encode(fromSet)}${path ? `&preview=${encode(path)}` : ''}`;
      let query = path ? `path=${encode(path)}` : '';
      if (fromSet) query += `${query ? '&' : ''}set=${encode(fromSet)}`;
      if (expand) query += `${query ? '&' : ''}preview=1`;
      return query ? `${prefix}${query}` : base;
    },
    setUrl: (id: string) => id ? `${prefix}set=${encode(id)}` : base,
    planUrl: (id: string) => id ? `${prefix}plan=${encode(id)}` : base,
  };
}

export function setChanges(id: string): Changes {
  return { set: id, path: null, plan: null, preview: null };
}

export function setPreviewChanges(id: string, member: string): Changes {
  // No file drawer was opened. Closing the stage must reveal the set dossier, not an extra file layer.
  return { set: id, path: null, plan: null, preview: member };
}

export function adjacentAssetChanges(path: string, expanded: boolean, collapsedSet?: string): Changes {
  // A preview follows the current sequence (gallery covers or members of an explicitly opened set).
  // Change the file without changing that scope or replacing the lightbox with the set drawer.
  if (expanded) return { path, plan: null };
  return collapsedSet ? setChanges(collapsedSet) : { path, plan: null, set: null, preview: null };
}

export function navigateFilters(changes: Changes, replace = false, snapshot = window.location.hash) {
  const { view, params } = parseHash(snapshot);
  if (view !== 'assets' || snapshot !== window.location.hash) return;
  const next = galleryUrl(params, changes);
  if (next === snapshot) return;
  if (replace) window.location.replace(next); else window.location.hash = next;
}

// Cancel on the *event*, not just a changed value: Back and Forward may return to an identical hash.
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
