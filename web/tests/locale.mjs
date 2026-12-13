import { register } from 'tsx/esm/api';

process.env.REPOGRAPH_LOCALE ??= 'zh-TW';
register();
const { loadActiveCatalog } = await import('../src/i18n/index.ts');
await loadActiveCatalog();
