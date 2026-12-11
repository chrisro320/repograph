import { t } from '../i18n';
import type { ContextFocus } from '@contract';

const kinds = { impact: t.shared.assistantFocus.impact, module: t.shared.assistantFocus.module, rule: t.shared.assistantFocus.moduleBoundary, drift: t.shared.assistantFocus.staleDocument } satisfies Record<ContextFocus['kind'], string>;

export const focusTarget = (entry: ContextFocus) => 'path' in entry ? entry.path : entry.id;
export const focusKey = (entry: ContextFocus) => JSON.stringify([entry.kind, focusTarget(entry)]);

export function focusLabel(entry: ContextFocus, name?: string) {
  const target = focusTarget(entry);
  return t.shared.general.labelValue(kinds[entry.kind], name || target.split('/').at(-1)?.replace(/^group:/, '') || t.shared.assistantFocus.projectRoot);
}

export function appendFocus(current: ContextFocus[], next: readonly ContextFocus[]): ContextFocus[] {
  const indexed = new Map(current.map(entry => [focusKey(entry), entry]));
  for (const entry of next) {
    if (indexed.size === 4) break;
    indexed.set(focusKey(entry), entry);
  }
  return indexed.size === current.length ? current : [...indexed.values()];
}
