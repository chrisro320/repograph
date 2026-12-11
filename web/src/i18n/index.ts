import { locale } from './locale';
import { en } from './messages/en';
import { zhCN } from './messages/zh-CN';
import { zhTW } from './messages/zh-TW';
import type { Messages } from './types';

export const catalogs: Record<typeof locale, Messages> = { en, 'zh-CN': zhCN, 'zh-TW': zhTW };
export const t: Messages = catalogs[locale];
export type { Messages } from './types';
export * from './locale';
