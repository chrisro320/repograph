import type { JudgeConnection, JudgeModelSource, JudgeModels, JudgeSourceInput, JudgeSourcePreset, JudgeToolConfig, JudgeToolDescription, JudgeToolUpdate } from '@contract';
import type { Client } from '../client';
import { RequestError } from '../client';
import { readOnly, requireWritable } from './jobs';
import { judgeIds, notePluginResult, requireJudge } from './plugins';

const tool: JudgeToolDescription = {
  name: '素材判讀', version: '1.0', capabilities: ['settings', 'list_models', 'test_connection', 'rehome', 'model_sources'],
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
const removedSources = new Map<string, JudgeModelSource[]>();
const defaultSources: JudgeModelSource[] = [
  { id: 'openrouter', kind: 'openrouter', label: 'OpenRouter', base: 'https://openrouter.ai/api/v1', key_status: 'configured', local: false },
  { id: 'openai', kind: 'openai', label: 'OpenAI', base: 'https://api.openai.com/v1', key_status: 'configured', local: false },
];
const presets: JudgeSourcePreset[] = [
  { kind: 'ollama', label: 'Ollama', base: 'http://127.0.0.1:11434/v1', key: 'none' },
  { kind: 'google', label: 'Google AI Studio', base: 'https://generativelanguage.googleapis.com/v1beta/openai', key: 'required' },
  { kind: 'openrouter', label: 'OpenRouter', base: 'https://openrouter.ai/api/v1', key: 'required' },
  { kind: 'compatible', label: 'OpenAI 相容', base: '', key: 'optional' },
];
const current = (id: string): JudgeToolConfig => configs.get(id) ?? { model_order: ['rapid-vision', 'studio-vision'], key_status: 'configured', sources: defaultSources, source_presets: presets };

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
    const next = { ...config, model_order: [...model_order] };
    configs.set(id, next);
    notePluginResult(id, '儲存模型順序完成。');
    return structuredClone(next);
  },
  async test(id: string): Promise<JudgeConnection> {
    requireJudge(id);
    notePluginResult(id, '測試連線完成。');
    return { ok: true };
  },
  async addSource(id: string, input: JudgeSourceInput): Promise<JudgeToolConfig> {
    requireJudge(id);
    requireWritable();
    if (!/^https?:\/\/[^\s/@]+/.test(input.base)) throw new RequestError(400, 'bad_request', '請輸入 http:// 或 https:// 開頭、不含帳號密碼的網址。');
    const config = current(id), sources = config.sources ?? [];
    const taken = new Set(sources.map(source => source.id));
    let sourceId: string = input.kind;
    for (let n = 2; taken.has(sourceId); n++) sourceId = `${input.kind}-${n}`;
    const local = /^https?:\/\/(127\.|localhost|\[::1\]|192\.168\.|10\.)/.test(input.base);
    const added: JudgeModelSource = { id: sourceId, kind: input.kind, label: presets.find(p => p.kind === input.kind)?.label ?? input.kind, base: input.base, key_status: input.key ? 'configured' : local ? 'not_needed' : 'missing', local };
    const next = { ...config, sources: [...sources, added] };
    configs.set(id, next);
    notePluginResult(id, '新增模型來源完成。');
    return structuredClone(next);
  },
  async removeSource(id: string, source: string): Promise<JudgeToolConfig> {
    requireJudge(id);
    requireWritable();
    const config = current(id), target = config.sources?.find(row => row.id === source);
    if (!target) throw new RequestError(404, 'not_found', '找不到這個模型來源。');
    removedSources.set(id, [...removedSources.get(id) ?? [], target]);
    const next = { ...config, sources: config.sources!.filter(row => row.id !== source), model_order: config.model_order.filter(model => !model.startsWith(`${source}:`)) };
    configs.set(id, next);
    return { ...structuredClone(next), removed: source };
  },
  async restoreSource(id: string, source: string): Promise<JudgeToolConfig> {
    requireJudge(id);
    requireWritable();
    const trash = removedSources.get(id) ?? [], target = trash.find(row => row.id === source);
    if (!target) throw new RequestError(404, 'not_found', '找不到這個模型來源。');
    removedSources.set(id, trash.filter(row => row !== target));
    const config = current(id), next = { ...config, sources: [...config.sources ?? [], target] };
    configs.set(id, next);
    return structuredClone(next);
  },
};
