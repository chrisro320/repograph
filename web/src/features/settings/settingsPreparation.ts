import type { JudgeToolDescription } from '@contract';
import { loadRead } from '../../api';
import { chooseJudge, settingsView } from './pluginPresentation';

export function orderable(tool: JudgeToolDescription) {
  return tool.capabilities.includes('settings') && tool.capabilities.includes('list_models') && tool.settings_schema?.model_order === 'ordered_model_ids';
}

export async function prepareSettings(params: URLSearchParams, _repoRoot: string, signal: AbortSignal) {
  const view = settingsView(params);
  if (view === 'about' || view === 'appearance') return;
  const list = await loadRead('plugins', []).catch(() => null);
  if (!list || signal.aborted || view === 'plugins') return;
  const plugin = chooseJudge(list.installed, params.get('tool'));
  if (!plugin) return;
  const id = plugin.id;
  const tool = await loadRead('judgeTool', [id]).catch(() => null);
  if (tool && !signal.aborted && orderable(tool)) {
    await Promise.allSettled([loadRead('judgeConfig', [id]), loadRead('judgeModels', [id])]);
  }
}
