import type { PlanningConfig } from '@contract';
import { planningLabel } from '../src/shared/planning';

export const planning: PlanningConfig = {
  enabled: false,
  label: planningLabel,
  used_in_hint_label: '使用位置',
  used_in_hint_placeholder: '例如：頁面、章節或模組',
  prompt_brief_label: '需求簡述',
  prompt_brief_placeholder: '簡述用途與要求',
};
