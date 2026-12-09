import type { JudgeConnection, JudgeModelSource, JudgeModels, JudgeSourceInput, JudgeSourcePreset, JudgeSourceUpdate, JudgeToolConfig, JudgeToolDescription, JudgeToolUpdate, ToolAssistantSettings } from '@contract';
import type { Client } from '../client';
import { RequestError } from '../client';
import { readOnly, requireWritable } from './jobs';
import { judgeIds, notePluginResult, requireJudge } from './plugins';
import { graphDemo, mockAssistant } from './graphFixtures';

const tool: JudgeToolDescription = {
  name: '素材判讀', version: '1.0', capabilities: ['settings', 'list_models', 'test_connection', 'rehome', 'model_sources'],
  settings_schema: { model_order: 'ordered_model_ids' },
};
const catalog: JudgeModels = {
  catalog_status: 'complete',
  models: [
    { id: 'openrouter:rapid-vision', label: 'Rapid Vision', api: 'openrouter', is_free: true, modalities: ['image'], note: null, context_length: 32768 },
    { id: 'openai:studio-vision', label: 'Studio Vision', api: 'openai', is_free: false, modalities: ['image'], note: null, context_length: 128000 },
    { id: 'openrouter:atlas-vision', label: 'Atlas Vision', api: 'openrouter', is_free: true, modalities: ['image'], note: null },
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
const current = (id: string): JudgeToolConfig => configs.get(id) ?? (graphDemo && id === mockAssistant.plugin
  ? { model_order: [], key_status: 'missing', sources: [], source_presets: presets, model: null, thinking: null }
  : { model_order: ['openrouter:rapid-vision', 'openai:studio-vision'], key_status: 'configured', sources: defaultSources, source_presets: presets });
function requireAiTool(id: string) {
  if (graphDemo && id === mockAssistant.plugin) return;
  requireJudge(id);
}

export const modelReads: Pick<Client, 'judgeTools' | 'judgeTool' | 'judgeModels' | 'judgeConfig'> = {
  judgeTools: async signal => { signal?.throwIfAborted(); return { tools: judgeIds(), read_only: readOnly }; },
  judgeTool: async id => {
    if (graphDemo && id === mockAssistant.plugin) return { ...tool, name: mockAssistant.label, capabilities: ['settings', 'list_models', 'model_sources'], settings_schema: null };
    const row = requireJudge(id);
    const commands = row.extensions.find(extension => extension.point === 'judge')?.commands;
    notePluginResult(id, '讀取外掛資料完成。');
    const extra = (['estimate', 'classify', 'draft_taxonomy', 'rerank'] as const).filter(command => commands?.includes(command));
    return { ...tool, name: row.name, version: row.version ?? tool.version, capabilities: [...tool.capabilities, ...extra] };
  },
  judgeModels: async id => {
    requireJudge(id); notePluginResult(id, '取得模型清單完成。');
    const sources = current(id).sources ?? [];
    const ids = new Set(sources.map(source => source.id));
    return { ...structuredClone(catalog), models: catalog.models.filter(model => ids.has(model.api)),
      source_status: Object.fromEntries(sources.map(source => [source.id, 'complete' as const])) };
  },
  judgeConfig: async id => { requireJudge(id); notePluginResult(id, '讀取模型順序完成。'); return structuredClone(current(id)); },
};

export const modelWrites = {
  async describe(id: string) { return modelReads.judgeTool(id); },
  async config(id: string) {
    requireAiTool(id);
    return structuredClone(current(id));
  },
  async sourceModels(id: string, source: string) {
    requireAiTool(id);
    if (!current(id).sources?.some(item => item.id === source)) throw new RequestError(404, 'not_found', '找不到這個模型來源。');
    return { status: 'complete' as const, models: catalog.models.filter(model => model.api === source).map(model => ({
      ...model, id: model.id.slice(source.length + 1),
    })) };
  },
  async saveAssistant(id: string, input: ToolAssistantSettings) {
    requireAiTool(id); requireWritable();
    const next = { ...current(id), model: input.model, thinking: input.thinking };
    configs.set(id, next);
    return structuredClone(next);
  },
  async save(id: string, input: JudgeToolUpdate) {
    requireJudge(id);
    requireWritable();
    const { expected_order, model_order } = input;
    const config = current(id);
    if (expected_order.length !== config.model_order.length || expected_order.some((model, index) => model !== config.model_order[index])) {
      throw new RequestError(409, 'conflict', '模型順序已在別處變更。請重新讀取。');
    }
    if (new Set(model_order).size !== model_order.length || model_order.some(model => !catalog.models.some(m => m.id === model) && model !== input.manual_model)) {
      throw new RequestError(400, 'bad_request', '請選擇不重複的模型。');
    }
    if (input.manual_model && !catalog.models.some(model => model.id === input.manual_model)) {
      const split = input.manual_model.indexOf(':');
      const source = input.manual_model.slice(0, split), model = input.manual_model.slice(split + 1);
      catalog.models.push({ id: input.manual_model, label: model, api: source, is_free: false, modalities: ['text'], note: '查不到價格' });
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
    requireAiTool(id);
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
    if (!(graphDemo && id === mockAssistant.plugin)) notePluginResult(id, '新增模型來源完成。');
    return structuredClone(next);
  },
  async updateSource(id: string, source: string, input: JudgeSourceUpdate): Promise<JudgeToolConfig> {
    requireAiTool(id); requireWritable();
    const config = current(id), target = config.sources?.find(item => item.id === source);
    if (!target) throw new RequestError(404, 'not_found', '找不到這個模型來源。');
    const next = { ...config, sources: config.sources!.map(item => item.id === source ? {
      ...item, base: input.base ?? item.base, key_status: input.key ? 'configured' as const : item.key_status,
    } : item) };
    configs.set(id, next);
    return structuredClone(next);
  },
  async removeSource(id: string, source: string): Promise<JudgeToolConfig> {
    requireAiTool(id);
    requireWritable();
    const config = current(id), target = config.sources?.find(row => row.id === source);
    if (!target) throw new RequestError(404, 'not_found', '找不到這個模型來源。');
    removedSources.set(id, [...removedSources.get(id) ?? [], target]);
    const next = { ...config, sources: config.sources!.filter(row => row.id !== source), model_order: config.model_order.filter(model => !model.startsWith(`${source}:`)) };
    configs.set(id, next);
    return { ...structuredClone(next), removed: source };
  },
  async restoreSource(id: string, source: string): Promise<JudgeToolConfig> {
    requireAiTool(id);
    requireWritable();
    const trash = removedSources.get(id) ?? [], target = trash.find(row => row.id === source);
    if (!target) throw new RequestError(404, 'not_found', '找不到這個模型來源。');
    removedSources.set(id, trash.filter(row => row !== target));
    const config = current(id), next = { ...config, sources: [...config.sources ?? [], target] };
    configs.set(id, next);
    return structuredClone(next);
  },
};
