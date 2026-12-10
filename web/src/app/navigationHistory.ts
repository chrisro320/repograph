import { href, parseHash } from '../routes';

const prefix = 'repograph.nav.';
let scope = '';

function navigationHash(key: string, hash: string) {
  return key === href('tree') ? href('tree', { noise: parseHash(hash).params.get('noise') === '1' ? 1 : null }) : hash;
}

function storageKey(key: string) {
  return `${prefix}${scope}|${key}`;
}

export function scopeNavigation(project: string) {
  scope = project;
}

export function navigationKey(hash: string) {
  const { view, params } = parseHash(hash);
  const [path] = hash.split('?', 1);
  if (path !== href(view)) return null;
  if (view !== 'units') return path;
  const type = params.get('type');
  return type ? href(view, { type }) : null;
}

export function rememberNavigation(hash: string, storage?: Pick<Storage, 'setItem'>) {
  const key = navigationKey(hash);
  if (!key) return;
  try { (storage ?? sessionStorage).setItem(storageKey(key), navigationHash(key, hash)); } catch {}
}

export function forgetNavigation(key: string, storage?: Pick<Storage, 'removeItem'>) {
  try { (storage ?? sessionStorage).removeItem(storageKey(key)); } catch {}
}

export function rememberedHref(key: string, storage?: Pick<Storage, 'getItem'>) {
  try {
    const hash = (storage ?? sessionStorage).getItem(storageKey(key));
    if (hash && navigationKey(hash) === key) return navigationHash(key, hash);
  } catch {}
  return key;
}
