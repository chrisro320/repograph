import type { AgentPolicy, EffectiveStatus, FileKind, RefMatch, ZoneRole } from '@contract';
import { t, number } from '../i18n';
export { number, shortDate, fullDate } from '../i18n';

export const roles = t.shared.format.roles satisfies Record<ZoneRole, string>;
export const policies = t.shared.format.policies satisfies Record<AgentPolicy, string>;
export const kinds = t.shared.format.kinds satisfies Record<FileKind, string>;
export const statuses = t.shared.general.statuses satisfies Record<EffectiveStatus, string>;
export const changedContentLabel = t.shared.format.changedContent;
export const refMatches = t.shared.format.refMatches satisfies Record<RefMatch, string>;
export const orphanLabels = t.shared.format.orphanLabels;
export const dayKey = (iso: string) => new Date(iso).toLocaleDateString('en-CA');

const units = ['B', 'KB', 'MB', 'GB', 'TB'];
export function bytes(value: number) {
  const unit = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(value || 1) / Math.log(1024))));
  return `${number.format(unit ? Math.round(value / 1024 ** unit * 10) / 10 : Math.round(value))} ${units[unit]}`;
}
