import { href, parseHash } from '../routes';

const prefix = 'repograph.nav.';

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
  try { (storage ?? sessionStorage).setItem(prefix + key, hash); } catch { /* optional preference */ }
}

export function rememberedHref(key: string, storage?: Pick<Storage, 'getItem'>) {
  try {
    const hash = (storage ?? sessionStorage).getItem(prefix + key);
    if (hash && navigationKey(hash) === key) return hash;
  } catch { /* optional preference */ }
  return key;
}
