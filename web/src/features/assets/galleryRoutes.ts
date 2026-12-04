import type { AssetItem } from '@contract';
import { href, parseHash } from '../../routes';

type Changes = Record<string, string | null>;
export function galleryUrl(params: URLSearchParams, changes: Changes) {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) {
    if (value) next.set(key, value); else next.delete(key);
  }
  return href('assets', next);
}

export function setChanges(id: string): Changes {
  return { set: id, path: null, plan: null, preview: null };
}

export function setPreviewChanges(id: string, member: string): Changes {
  // No file drawer was opened. Closing the stage must reveal the set dossier, not an extra file layer.
  return { set: id, path: null, plan: null, preview: member };
}

export function nextGallerySet(items: readonly Pick<AssetItem, 'set' | 'path'>[], current: string) {
  const seen = new Set<string>();
  for (const item of items) {
    const id = item.set?.id;
    if (!id || seen.has(id)) continue;
    if (seen.has(current)) return { id, path: item.path };
    seen.add(id);
  }
  return null;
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
