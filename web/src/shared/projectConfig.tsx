import type { Meta } from '@contract';
import { api, RequestError } from '../api';
import { refreshMeta } from '../api/hooks';

let creating: Promise<boolean> | null = null;

export function canOrganize(meta: Meta | null | undefined) {
  return !!meta && (meta.taxonomy_editable || meta.config_creatable);
}

export function ensureProjectConfig(meta: Meta | null | undefined): Promise<boolean> {
  if (!meta || meta.taxonomy_editable) return Promise.resolve(!!meta);
  if (!meta.config_creatable) return Promise.resolve(false);
  creating ??= api.createProjectConfig({ location: meta.config_home ? 'data' : 'repo' })
    .then(() => true, (failure: unknown) => {
      if (failure instanceof RequestError && failure.status === 409) return true;
      throw failure;
    })
    .finally(() => { creating = null; refreshMeta(); });
  return creating;
}

export async function requireProjectConfig(meta: Meta | null | undefined, reason: string) {
  if (await ensureProjectConfig(meta)) return;
  throw new Error(`${meta?.read_only ? '唯讀模式' : '圖錄無法寫入'}，無法${reason}。`);
}
