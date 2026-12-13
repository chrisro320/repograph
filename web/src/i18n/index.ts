import { locale } from './locale';
import type { Locale } from './locale';
import type { Messages } from './types';

const loaders: Record<Locale, () => Promise<Messages>> = {
  en: () => import('./messages/en').then(module => module.en),
  'zh-CN': () => import('./messages/zh-CN').then(module => module.zhCN),
  'zh-TW': () => import('./messages/zh-TW').then(module => module.zhTW),
};

let pending: Promise<Messages> | undefined;
export let t: Messages;

export function loadActiveCatalog(): Promise<Messages> {
  return pending ??= loaders[locale]().then(messages => {
    t = messages;
    return messages;
  }).catch(error => {
    pending = undefined;
    throw error;
  });
}

export function loadDisputeReasons() {
  return import('./disputeReasons').then(module => module.noCategoryReasons);
}
export type { Messages } from './types';
export * from './locale';
