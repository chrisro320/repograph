import type { JudgeConnection, JudgeModels, JudgeToolConfig, JudgeToolDescription, JudgeToolUpdate } from '@contract';
import type { Client } from '../client';
import { RequestError } from '../client';
import { readOnly, requireWritable } from './jobs';
import { judgeIds, notePluginResult, requireJudge } from './plugins';

const tool: JudgeToolDescription = {
  name: '素材判讀', version: '1.0', capabilities: ['settings', 'list_models', 'test_connection', 'rehome'],
  settings_schema: { model_order: 'ordered_model_ids' },
};
const catalog: JudgeModels = {
  catalog_status: 'complete',
  models: [
    { id: 'rapid-vision', label: 'Rapid Vision', api: 'OpenRouter', is_free: true, modalities: ['image'], note: null },
    { id: 'studio-vision', label: 'Studio Vision', api: 'OpenAI', is_free: false, modalities: ['image'], note: null },
    { id: 'atlas-vision', label: 'Atlas Vision', api: 'OpenRouter', is_free: true, modalities: ['image'], note: null },
  ],
};
const configs = new Map<string, JudgeToolConfig>();
const current = (id: string): JudgeToolConfig => configs.get(id) ?? { model_order: ['rapid-vision', 'studio-vision'], key_status: 'configured' };

export const modelReads: Pick<Client, 'judgeTools' | 'judgeTool' | 'judgeModels' | 'judgeConfig'> = {
  judgeTools: async signal => { signal?.throwIfAborted(); return { tools: judgeIds(), read_only: readOnly }; },
  judgeTool: async id => {
    const row = requireJudge(id);
    const commands = row.extensions.find(extension => extension.point === 'judge')?.commands;
    notePluginResult(id, '讀取外掛資料完成。');
    const extra = (['estimate', 'classify', 'draft_taxonomy', 'rerank'] as const).filter(command => commands?.includes(command));
    return { ...tool, name: row.name, version: row.version ?? tool.version, capabilities: [...tool.capabilities, ...extra] };
  },
  judgeModels: async id => { requireJudge(id); notePluginResult(id, '取得模型清單完成。'); return catalog; },
  judgeConfig: async id => { requireJudge(id); notePluginResult(id, '讀取模型順序完成。'); return structuredClone(current(id)); },
};

export const modelWrites = {
  async save(id: string, input: JudgeToolUpdate) {
    requireJudge(id);
    requireWritable();
    const { expected_order, model_order } = input;
    const config = current(id);
    if (expected_order.length !== config.model_order.length || expected_order.some((model, index) => model !== config.model_order[index])) {
      throw new RequestError(409, 'conflict', '模型順序已在別處變更。請重新讀取。');
    }
    if (!model_order.length || new Set(model_order).size !== model_order.length || model_order.some(model => !catalog.models.some(m => m.id === model))) {
      throw new RequestError(400, 'bad_request', '請選擇不重複的模型，並保留主要模型。');
    }
    const next = { model_order: [...model_order], key_status: config.key_status };
    configs.set(id, next);
    notePluginResult(id, '儲存模型順序完成。');
    return structuredClone(next);
  },
  async test(id: string): Promise<JudgeConnection> {
    requireJudge(id);
    notePluginResult(id, '測試連線完成。');
    return { ok: true };
  },
};
