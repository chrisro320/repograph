import type { JudgeToolDescription } from '@contract';
import { loadRead } from '../../api';

export function orderable(tool: JudgeToolDescription) {
  return tool.capabilities.includes('settings') && tool.capabilities.includes('list_models') && tool.settings_schema?.model_order === 'ordered_model_ids';
}

export async function prepareSettings(_params: URLSearchParams, _repoRoot: string, signal: AbortSignal) {
  const [list] = await Promise.all([loadRead('judgeTools', []).catch(() => null), loadRead('previewStatus', []).catch(() => null)]);
  const id = list?.tools[0];
  if (!id || signal.aborted) return;
  const tool = await loadRead('judgeTool', [id]).catch(() => null);
  if (!tool || signal.aborted || !orderable(tool)) return;
  await Promise.allSettled([loadRead('judgeConfig', [id]), loadRead('judgeModels', [id])]);
}
