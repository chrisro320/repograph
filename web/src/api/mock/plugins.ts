import type { PackInfo, PackInstalled, PackLibraryResult, PackState, PluginDetail, PluginList, PluginPoint, PluginProgram } from '@contract';
import { configuredMeta } from '../../../mock/snapshot/taxonomy';
import { RequestError } from '../client';
import type { Client } from '../client';
import { examplePlugin, graphDemo } from './graphFixtures';
import { readOnly, requireWritable } from './jobs';
import { judgeDemo, scenario } from './scenario';

function fixture(id: string, name: string, description: string, point: PluginPoint): PluginDetail {
  return { id, name, description, source: 'package', author: '範例工作室', author_verified: false, source_url: null, version: '1.0',
    extensions: [{ point, version: 1 }], permissions: [], permissions_approved: false, enabled: false, recommended: false, revision: `${id}-1`, previous_version: null, last_result: null, programs: [] };
}
const judge = fixture('asset-judge', '素材判讀', '依模型順序看縮圖，提出適合的類別。', 'judge');
judge.permissions = [
  { kind: 'read', target: '縮圖與類別說明', purpose: '比對圖片內容與分類用途。' },
  { kind: 'network', target: 'models.example.org', purpose: '把縮圖交給你選的模型。' },
];
const systemPrograms: Record<string, string> = { pandoc: '/usr/bin/pandoc' };
function programStatus(name: string, purpose: string, custom: string | null): PluginProgram {
  const path = custom ?? systemPrograms[name] ?? null;
  return { name, purpose, path, custom: custom !== null, problem: path ? null : `找不到 ${name}，相關功能會略過；請安裝後加入 PATH，或指定程式位置。` };
}
const panel = fixture('file-notes', '檔案筆記', '在檔案頁整理閱讀筆記。', 'panel');
panel.permissions = [
  { kind: 'exec', target: 'pandoc', purpose: '把 Word 文件轉成可讀的文字。' },
  { kind: 'exec', target: 'pdftotext', purpose: '讀出 PDF 的文字層。' },
];
panel.programs = panel.permissions.map(p => programStatus(p.target, p.purpose, null));
const preview = fixture('image-preview', '圖片預覽', '提供選取圖片的預覽。', 'previewer');
const codeSymbols = fixture(examplePlugin.id, examplePlugin.name, examplePlugin.description, 'extractor');
const samples = new Map([judge, panel, preview, codeSymbols].map(p => [`/demo/plugins/${p.id}`, p]));
samples.set('/demo/plugins/asset-judge-v2', { ...judge, version: '2.0' });
const installed = new Map<string, PluginDetail>();
const previous = new Map<string, PluginDetail>();
const controllers = new Map<string, AbortController>();
const recommended = scenario === 'plugins' ? [judge.id, preview.id] : [];
if (scenario === 'plugins' || scenario === 'models') installed.set(judge.id, { ...judge, enabled: true, permissions_approved: true, recommended: recommended.includes(judge.id) });
if (judgeDemo) installed.set(judge.id, { ...judge, name: '示範判讀', enabled: true, permissions_approved: true,
  extensions: [{ point: 'judge', version: 1, commands: ['rehome', 'estimate', 'classify', 'draft_taxonomy'] }] });
if (scenario === 'plugins') installed.set(panel.id, { ...panel });
if (scenario === 'phase3-installed') installed.set(codeSymbols.id, { ...codeSymbols });
const approvalKey = (p: PluginDetail) => JSON.stringify(p.permissions.map(({ kind, target, purpose }) => JSON.stringify([kind, target, purpose])).sort());
const approvals = new Map<string, Set<string>>();
function approve(p: PluginDetail) {
  const keys = approvals.get(p.id) ?? new Set<string>();
  keys.add(approvalKey(p)); approvals.set(p.id, keys); p.permissions_approved = true;
}
for (const p of installed.values()) if (p.enabled) approve(p);
let codeReadyAt = 0;
export function codeExtractState() {
  return !installed.get(codeSymbols.id)?.enabled ? 'off' : Date.now() < codeReadyAt ? 'running' : 'ready';
}
export const codeExtractInstalled = () => installed.has(codeSymbols.id);

const projectPacks = new Set(configuredMeta.packs.map(p => p.name));
const extraPacks: PackInfo[] = [
  { name: 'docs-knowledge', label: '文件庫與知識營運倉庫', description: '解析文件導覽配置與圖表、簡報、PDF 報告連結，排除靜態站台輸出目錄。', recommended_plugins: ['docs-office-suite', 'notebook-data-workbench', 'vlm-semantic-judge'] },
  { name: 'unity', label: 'Unity 引擎', description: '解析 Unity 場景與預製件的 .meta GUID 參照，排除快取目錄並配對 .meta 附屬檔。', recommended_plugins: ['unity-bridge', 'media-3d-pipeline', 'vlm-semantic-judge'] },
];
const packChoices = new Map<string, boolean>();
export const visualPackEnabled = () => packChoices.get('visual-assets') ?? projectPacks.has('visual-assets');
const dismissedPacks = new Set<string>();
const userPacks = new Map<string, { info: PackInfo; content: string }>();
const userPath = (name: string) => `~/.local/share/repograph/packs/${name}.toml`;
const zero = { count: 0, examples: [] };
const impactSample = { zone_changed: zero, kind_changed: { count: 1, examples: ['docs/report.pdf'] }, broken_refs_resolved: zero,
  cover_priority_changed: zero, set_keys_changed: zero, set_roles_changed: zero, 
  units_added: zero, sidecar_pairs_added: zero, family_pairs_added: zero, newly_protected: zero, newly_excluded: zero };
function packStates(): PackState[] {
  const bundled = [...configuredMeta.packs, ...extraPacks].filter(p => !userPacks.has(p.name));
  const sources = [...bundled.map(info => ({ info, source: 'bundled' as const, path: `packs/${info.name}.toml` })),
    ...[...userPacks.values()].map(({ info }) => ({ info, source: 'user' as const, path: userPath(info.name) }))];
  return sources.sort((a, b) => a.info.name.localeCompare(b.info.name)).map(({ info: p, source, path }) => {
    const project_default = projectPacks.has(p.name), choice = packChoices.get(p.name) ?? null;
    const evidence: PackState['evidence'] = p.name === 'docs-knowledge' ? [{ rule: null, condition: 'marker', marker: 'mkdocs.yml', path: 'mkdocs.yml' }] : [];
    const enabled = choice ?? project_default, dismissed = dismissedPacks.has(p.name);
    return { ...p, source, path, enabled, project_default, choice, required_by: [], suggested: evidence.length > 0, evidence, dismissed,
      impact: evidence.length && !enabled && !dismissed ? structuredClone(impactSample) : null };
  });
}
function packHeader(content: string): PackInfo {
  const field = (key: string) => content.match(new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']*)["']`, 'm'))?.[1];
  const name = field('name'), label = field('label');
  if (!/^\s*\[pack\]/m.test(content) || !name || !/^[a-z0-9][a-z0-9-]*$/.test(name) || !label) {
    throw new RequestError(400, 'bad_request', '這不是可用的規則包：請加入 [pack] 資料包說明，並填寫 name 與 label。');
  }
  return { name, label, description: field('description') ?? '', recommended_plugins: [] };
}
function installUserPack(content: string, replace: boolean): PackLibraryResult<PackInstalled> {
  requireWritable();
  const info = packHeader(content);
  const previous = userPacks.get(info.name)?.content ?? null;
  if (previous !== null && previous !== content && !replace) conflict(`你的規則包裡已經有「${info.label}」（${info.name}），要取代嗎？`);
  userPacks.set(info.name, { info, content });
  return { item: { name: info.name, label: info.label, path: userPath(info.name), previous }, packs: packStates() };
}
export function enabledPacks(): PackInfo[] {
  return packStates().filter(p => p.enabled).map(({ name, label, description, recommended_plugins }) => ({ name, label, description, recommended_plugins }));
}
const conflict = (message: string): never => { throw new RequestError(409, 'conflict', message); };
function installedPlugin(id: string) {
  const plugin = installed.get(id);
  if (!plugin) throw new RequestError(404, 'not_found', '這台電腦沒有安裝這個外掛。');
  return plugin;
}
function checked(id: string, revision: string) {
  const plugin = installedPlugin(id);
  if (plugin.revision !== revision) conflict('外掛版本已變更，請重新查看用途與權限。');
  return plugin;
}
function cancel(id: string) { controllers.get(id)?.abort(); controllers.delete(id); }
export function judgeIds() { return [...installed.values()].filter(p => p.enabled && p.extensions.some(e => e.point === 'judge')).map(p => p.id).sort(); }
export function judgeFeatures() {
  const plugin = judgeIds().map(id => installed.get(id)!).find(row => row.extensions.some(extension => extension.commands?.includes('classify')));
  const commands = plugin?.extensions.find(extension => extension.point === 'judge')?.commands ?? [];
  return { plugin: plugin?.id ?? null, label: plugin?.name ?? null, draft_taxonomy: commands.includes('draft_taxonomy'),
    classify: commands.includes('classify'), rerank: commands.includes('rerank') };
}
export function requireJudge(id: string) {
  const p = installedPlugin(id);
  if (!p.enabled) conflict('這個外掛尚未在本專案啟用。');
  if (!p.extensions.some(e => e.point === 'judge')) throw new RequestError(400, 'bad_request', '這個外掛沒有提供判讀功能。');
  return p;
}
export function judgeSignal(id: string) {
  requireJudge(id);
  let controller = controllers.get(id);
  if (!controller) { controller = new AbortController(); controllers.set(id, controller); }
  return controller.signal;
}
export function notePluginResult(id: string, message: string) {
  installedPlugin(id).last_result = { at: new Date().toISOString(), ok: true, message, fix: null };
}
function changeProgram(id: string, name: string, custom: string | null) {
  requireWritable();
  const p = installedPlugin(id);
  const current = p.programs.find(program => program.name === name);
  if (!current) throw new RequestError(400, 'bad_request', `這個外掛沒有宣告執行 "${name}" 的權限。`);
  if (custom !== null && !custom.startsWith('/')) throw new RequestError(400, 'bad_request', `請為 ${name} 選擇專案外可執行檔的完整路徑。`);
  p.programs = p.programs.map(program => program === current ? programStatus(name, current.purpose, custom) : program);
  return structuredClone(p);
}
export const pluginMethods: Pick<Client, 'plugins' | 'plugin' | 'installPlugin' | 'enablePlugin' | 'removePlugin' | 'rollbackPlugin' | 'setPluginProgram' | 'clearPluginProgram' | 'choosePack' | 'packSuggestions' | 'setPackSuggestion' | 'installPack' | 'removePack' | 'copyPack'> = {
  installPack: async ({ content, replace }) => installUserPack(content, replace ?? false),
  removePack: async name => {
    requireWritable();
    const pack = userPacks.get(name);
    if (!pack) throw new RequestError(404, 'not_found', `你的規則包裡沒有「${name}」；附帶或專案內的規則包只能關閉，不能從這裡刪除。`);
    userPacks.delete(name);
    return { item: { name, content: pack.content }, packs: packStates() };
  },
  copyPack: async name => {
    const pack = packStates().find(p => p.name === name);
    if (!pack) throw new RequestError(404, 'not_found', '找不到這個規則包。');
    if (pack.source === 'user') throw new RequestError(400, 'bad_request', `「${pack.label}」已經在你的規則包裡，可以直接修改 ${pack.path}。`);
    return installUserPack(`[pack]\nname = "${pack.name}"\nlabel = "${pack.label}"\ndescription = "${pack.description}"\n`, false);
  },
  packSuggestions: async signal => {
    signal?.throwIfAborted();
    return { pending: false, packs: packStates().flatMap(({ name, label, description, evidence, impact }) => impact ? [{ name, label, description, evidence, impact }] : []) };
  },
  setPackSuggestion: async (name, { dismissed }) => {
    if (!packStates().some(p => p.name === name)) throw new RequestError(404, 'not_found', '找不到這個規則包。');
    if (dismissed) dismissedPacks.add(name); else dismissedPacks.delete(name);
    return { dismissed };
  },
  setPluginProgram: async (id, name, { path }) => changeProgram(id, name, path.trim()),
  clearPluginProgram: async (id, name) => changeProgram(id, name, null),
  plugins: async (signal): Promise<PluginList> => {
    signal?.throwIfAborted();
    return { installed: structuredClone([...installed.values()].sort((a, b) => a.id.localeCompare(b.id))), recommended_missing: recommended.filter(id => !installed.has(id)),
      bundled: (graphDemo ? [codeSymbols] : scenario === 'plugins' ? [preview] : []).map(plugin => ({
        id: plugin.id, name: plugin.name, description: plugin.description, permissions: plugin.permissions,
        version: plugin.version!, path: `/demo/plugins/${plugin.id}`, status: !installed.has(plugin.id) ? 'not_installed' : installed.get(plugin.id)?.version === plugin.version ? 'installed' : 'different_version',
      })),
      packs: packStates(), read_only: readOnly, warning: null };
  },
  choosePack: async (name, { choice }) => {
    requireWritable();
    const pack = packStates().find(p => p.name === name);
    if (!pack) throw new RequestError(404, 'not_found', '找不到這個規則包。');
    if (choice === null || choice === pack.project_default) packChoices.delete(name); else packChoices.set(name, choice);
    return packStates();
  },
  plugin: async (id, signal) => { signal?.throwIfAborted(); return structuredClone(installedPlugin(id)); },
  installPlugin: async ({ path }) => {
    requireWritable();
    const sample = samples.get(path);
    if (!sample) throw new RequestError(400, 'bad_request', '範例模式支援 /demo/plugins/image-preview 等示範外掛。');
    const prior = installed.get(sample.id);
    if (prior) previous.set(sample.id, prior);
    const next = { ...structuredClone(sample), recommended: recommended.includes(sample.id), enabled: prior?.enabled ?? false,
      revision: crypto.randomUUID(), previous_version: prior?.version ?? null };
    next.permissions_approved = approvals.get(next.id)?.has(approvalKey(next)) ?? false;
    if (!next.permissions_approved) next.enabled = false;
    installed.set(sample.id, next); cancel(sample.id);
    return structuredClone(next);
  },
  enablePlugin: async (id, { enabled, revision }) => {
    requireWritable();
    const p = checked(id, revision);
    p.enabled = enabled;
    if (enabled) approve(p);
    if (id === codeSymbols.id && enabled) codeReadyAt = Date.now() + 1400;
    if (!enabled) cancel(id);
    return structuredClone(p);
  },
  removePlugin: async id => {
    requireWritable(); installedPlugin(id);
    installed.delete(id); previous.delete(id); approvals.delete(id); cancel(id);
    return { id };
  },
  rollbackPlugin: async (id, { revision }) => {
    requireWritable();
    const current = checked(id, revision);
    const prior = previous.get(id) ?? conflict('沒有可還原的上一版。');
    previous.set(id, current);
    const restored = { ...prior, enabled: current.enabled, previous_version: current.version, last_result: null };
    restored.permissions_approved = approvals.get(restored.id)?.has(approvalKey(restored)) ?? false;
    if (!restored.permissions_approved) restored.enabled = false;
    installed.set(id, restored); cancel(id);
    return structuredClone(restored);
  },
};
