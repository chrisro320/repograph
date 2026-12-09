import type { ContextFocus } from '@contract';

const kinds = { impact: '影響範圍', module: '模組', rule: '模組邊界', drift: '文件過期' } satisfies Record<ContextFocus['kind'], string>;

export const focusTarget = (entry: ContextFocus) => 'path' in entry ? entry.path : entry.id;
export const focusKey = (entry: ContextFocus) => JSON.stringify([entry.kind, focusTarget(entry)]);

export function focusLabel(entry: ContextFocus, name?: string) {
  const target = focusTarget(entry);
  return `${ kinds[entry.kind] }：${ name || target.split('/').at(-1)?.replace(/^group:/, '') || '專案根目錄' }`;
}

export function appendFocus(current: ContextFocus[], next: readonly ContextFocus[]): ContextFocus[] {
  const indexed = new Map(current.map(entry => [focusKey(entry), entry]));
  for (const entry of next) {
    if (indexed.size === 4) break;
    indexed.set(focusKey(entry), entry);
  }
  return indexed.size === current.length ? current : [...indexed.values()];
}
