export const views = ['overview', 'assets', 'docs', 'tree', 'git', 'hygiene', 'cleanup', 'units', 'inbox', 'settings'] as const;
export type View = (typeof views)[number];
type Param = string | number | boolean | null | undefined;

export function href(view: View, values: Record<string, Param> | URLSearchParams = {}) {
  const params = new URLSearchParams();
  const entries = values instanceof URLSearchParams ? values.entries() : Object.entries(values);
  for (const [key, value] of entries) if (value != null && value !== '') params.append(key, String(value));
  return `#/${view}${params.size ? `?${params}` : ''}`;
}

export function parseHash(hash: string) {
  const [path, query] = hash.slice(1).split(/\?(.*)/s);
  const view = views.find(name => path === `/${name}`) ?? 'overview';
  return { view, params: new URLSearchParams(query) };
}

export const treePreviewScene = (params: URLSearchParams) => params.get('preview') || null;

export function treePreviewHref(params: URLSearchParams, scene: string | null) {
  const next = new URLSearchParams(params);
  if (scene) next.set('preview', scene); else next.delete('preview');
  return href('tree', next);
}

export function treePreviewFileHref(params: URLSearchParams, scene: string) {
  return href('tree', { path: scene, noise: params.get('noise') });
}
