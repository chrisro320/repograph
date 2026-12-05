import { href, parseHash } from '../routes';

const prefix = 'repograph.nav.';

// Path and zone links reveal a target; the primary entrance restores the tree's own saved expansion.
function navigationHash(key: string, hash: string) {
  return key === href('tree') ? href('tree', { noise: parseHash(hash).params.get('noise') === '1' ? 1 : null }) : hash;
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
  try { (storage ?? sessionStorage).setItem(prefix + key, navigationHash(key, hash)); } catch { /* optional preference */ }
}

export function rememberedHref(key: string, storage?: Pick<Storage, 'getItem'>) {
  try {
    const hash = (storage ?? sessionStorage).getItem(prefix + key);
    if (hash && navigationKey(hash) === key) return navigationHash(key, hash);
  } catch { /* optional preference */ }
  return key;
}
