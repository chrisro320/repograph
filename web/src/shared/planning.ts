import { t } from '../i18n';
export const planningLabel = t.shared.general.statuses.planned;

export function planningAvailable(enabled: boolean | undefined, itemCount = 0) {
  return enabled === true || itemCount > 0;
}

export function withoutPlanningStatus(value?: string | null) {
  if (!value?.includes('planned')) return value ?? '';
  return value.split(',').filter(status => status.trim() !== 'planned').join(',');
}
