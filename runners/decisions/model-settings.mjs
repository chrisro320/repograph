import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';

const KEY_DIR = '.config/repograph';
export const DEFAULT_SETTINGS = join(homedir(), KEY_DIR, 'decisions.json');
export const DEFAULT_OPENAI = { api: 'openai', model: 'gpt-6-luna', key_file: `~/${KEY_DIR}/openai.env` };
const DEFAULT_PROVIDERS = [
  { api: 'openrouter', model: 'perplexity/pplx-decider-v1.3:free', key_file: `~/${KEY_DIR}/openrouter.env`, rpm: 20 },
  DEFAULT_OPENAI,
];
const APIS = {
  openrouter: { base: 'https://openrouter.ai', endpoint: '/api/alpha', keyEnv: 'OPENROUTER_API_KEY', barePrefix: 'sk-or-' },
  openai: { base: 'https://api.openai.com', endpoint: '/v1', keyEnv: 'OPENAI_API_KEY', barePrefix: 'sk-' },
};
export const openaiPrices = new Map([
  ['gpt-4o-mini', [128000, 0.15, 0.60]], ['gpt-4o', [128000, 2.50, 10]],
  ['gpt-4.1-mini', [1047576, 0.40, 1.60]], ['gpt-4.1', [1047576, 2, 8]],
]);
export class ToolError extends Error {}
export function optionalFile(file) {
  try { return readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
export function apiKey(file, name, barePrefix) {
  try {
    const text = optionalFile(file) ?? '';
    const bare = text.trim();
    const key = bare.startsWith(barePrefix) && !/\s/.test(bare) ? bare : parseEnv(text)[name];
    return key?.trim() || process.env[name]?.trim();
  } catch { throw new Error('無法讀取或解析供應商金鑰檔'); }
}
export function modelName(value) {
  return typeof value === 'string' && /^[\w./:+-]+$/.test(value);
}
export function httpUrl(value, label) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${label} 必須是 HTTP(S) 網址`); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(`${label} 必須是無內嵌帳密的 HTTP(S) 網址`);
  return url;
}
function decisionUrl(base, label, prefix) {
  const url = httpUrl(base, label);
  const path = url.pathname.replace(/\/+$/, '');
  if (path.endsWith(`${prefix}/decisions`)) url.pathname = path;
  else if (path.endsWith(prefix)) url.pathname = `${path}/decisions`;
  else url.pathname = `${path}${prefix}/decisions`;
  return url;
}
function settingsPath(file, base) {
  return file.startsWith('~/') ? resolve(homedir(), file.slice(2)) : resolve(base, file);
}
const idOf = ({ api, model }) => `${api}:${model}`;
const unique = values => [...new Set(values)];
function provider(config, index, file) {
  const at = `providers[${index}]`;
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`${at} 必須是物件`);
  const { api, model, key_file, key_env, base, rpm, free } = config;
  if (typeof api !== 'string' || !Object.hasOwn(APIS, api)) throw new Error(`${at}.api 只支援 openrouter、openai`);
  if (!modelName(model)) throw new Error(`${at}.model 必須是有效的模型名稱`);
  if (typeof key_file !== 'string' || !key_file.trim() || key_file.includes('\0')) throw new Error(`${at}.key_file 必須是檔案路徑`);
  if (key_env !== undefined && (typeof key_env !== 'string' || !/^[a-zA-Z_][\w]*$/.test(key_env))) throw new Error(`${at}.key_env 必須是有效的環境變數名稱`);
  if (base !== undefined && typeof base !== 'string') throw new Error(`${at}.base 必須是 HTTP(S) 網址`);
  if (rpm !== undefined && (!Number.isSafeInteger(rpm) || rpm < 1)) throw new Error(`${at}.rpm 必須是正整數`);
  if (free !== undefined && typeof free !== 'boolean') throw new Error(`${at}.free 必須是布林值`);
  const { modalities, protocol } = config;
  if (modalities !== undefined && (!Array.isArray(modalities) || !modalities.length || !modalities.every(m => ['text', 'image'].includes(m)))) throw new Error(`${at}.modalities 只支援 text、image`);
  if (protocol !== undefined && !['decisions', 'chat'].includes(protocol)) throw new Error(`${at}.protocol 只支援 decisions、chat`);
  const spec = APIS[api];
  return { at, id: idOf(config), name: api, model, rpm, free: free ?? model.endsWith(':free'),
    modalities, protocol,
    url: decisionUrl(base ?? spec.base, `${at}.base`, spec.endpoint),
    keyFile: settingsPath(key_file, dirname(file)), keyEnv: key_env ?? spec.keyEnv, barePrefix: spec.barePrefix };
}
function validOrder(order) {
  return Array.isArray(order) && order.length > 0 && order.length <= 128 && new Set(order).size === order.length
    && order.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256);
}
function snapshot(file, text) {
  let doc;
  try { doc = text === null ? { providers: DEFAULT_PROVIDERS, model_order: [idOf(DEFAULT_PROVIDERS[0])] } : JSON.parse(text); }
  catch { throw new Error('複核設定檔不是有效的 JSON'); }
  if (!Array.isArray(doc?.providers) || !doc.providers.length) throw new Error('providers 必須是非空陣列');
  const all = doc.providers.map((row, i) => provider(row, i, file));
  const order = doc.model_order === undefined ? unique(all.map(p => p.id)) : doc.model_order;
  if (!validOrder(order) || !order.every(id => all.some(p => p.id === id))) throw new Error('model_order 必須是 providers 中不重複的有序模型清單');
  const active = doc.model_order === undefined ? all : order.flatMap(id => all.filter(p => p.id === id));
  return { file, text, doc, order, active };
}
export function readSettings(path) {
  const file = settingsPath(path, process.cwd());
  return snapshot(file, optionalFile(file));
}
export function loadSettings(path) {
  const settings = readSettings(path);
  if (settings.text === null) console.error('尚無複核設定檔，使用內建的免費模型。');
  return settings.active;
}
export function publicConfig({ order, active: [primary] }) {
  return { model_order: order, key_status: apiKey(primary.keyFile, primary.keyEnv, primary.barePrefix) ? 'configured' : 'missing' };
}

function localCatalog({ doc }) {
  const entries = new Map();
  function add(config, note) {
    const id = idOf(config);
    if (!entries.has(id)) entries.set(id, { config, model: { id, label: config.model, api: config.api,
      is_free: config.free ?? config.model.endsWith(':free'), modalities: localProfile(config).modalities, note } });
  }
  for (const config of doc.providers) add(config, '本機設定');
  for (const config of DEFAULT_PROVIDERS) {
    const template = doc.providers.find(p => p.api === config.api);
    if (!template) add(config, '工具內建');
    else if (!template.base || template.base === APIS[config.api].base) {
      add({ ...config, key_file: template.key_file, key_env: template.key_env, base: template.base, rpm: template.rpm }, '工具內建');
    }
  }
  return entries;
}
function freePricing(pricing) {
  const zero = n => (typeof n === 'number' || typeof n === 'string' && n.trim() !== '') && Number(n) === 0;
  return zero(pricing?.prompt) && zero(pricing?.completion) && Object.values(pricing).every(zero);
}
export async function routerCatalog(endpoint) {
  const url = new URL(endpoint);
  url.pathname = url.pathname.replace(/\/api\/alpha\/decisions$/, '/api/v1/models');
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(6500), redirect: 'error' });
    if (!res.ok) { await res.body?.cancel(); return null; }
    const { data } = await res.json();
    return Array.isArray(data) ? data : null;
  } catch { return null; }
}
export function chatEndpoint(provider) {
  const url = new URL(provider.url);
  url.pathname = url.pathname.replace(/(?:\/api\/alpha|\/v1)\/decisions$/, provider.name === 'openrouter' ? '/api/v1/chat/completions' : '/v1/chat/completions');
  return url;
}
function profile(row) {
  const inputs = row.architecture?.input_modalities ?? ['image'];
  const modalities = Array.isArray(inputs) ? inputs.filter(m => m === 'image' || m === 'text') : [];
  const outputs = row.architecture?.output_modalities ?? (modalities.includes('image') ? ['decisions'] : []);
  const protocol = !Array.isArray(outputs) ? null : outputs.includes('decisions') ? 'decisions' : outputs.includes('text') ? 'chat' : null;
  return { modalities: protocol ? modalities : [], protocol };
}
export function catalogLookup() {
  const requests = new Map();
  return async p => {
    if (p.name !== 'openrouter') return undefined;
    if (!requests.has(p.url.href)) requests.set(p.url.href, routerCatalog(p.url).then(rows => new Map(rows?.map(row => [row?.id, row]))));
    return (await requests.get(p.url.href)).get(p.model);
  };
}
export function routerUrl(providers) {
  return providers.find(p => p.name === 'openrouter')?.url ?? decisionUrl(APIS.openrouter.base, 'base', APIS.openrouter.endpoint);
}
function localProfile(p) {
  const api = p.name ?? p.api, origin = p.url?.origin ?? (p.base && new URL(p.base).origin);
  const knownChat = api === 'openai' && openaiPrices.has(p.model);
  const legacy = DEFAULT_PROVIDERS.some(row => row.api === api && row.model === p.model) || origin && origin !== APIS[api].base;
  const modalities = p.modalities ?? (knownChat || legacy && p.protocol !== 'chat' ? ['text', 'image'] : ['text']);
  return { modalities, protocol: p.protocol ?? (knownChat || !legacy || !modalities.includes('image') ? 'chat' : 'decisions') };
}
export async function routingProfiles(providers) {
  const lookup = catalogLookup();
  return Promise.all(providers.map(async p => {
    if (p.modalities && p.protocol) return p;
    const row = await lookup(p);
    if (!row) return { ...p, ...localProfile(p) };
    const info = profile(row);
    return { ...p, modalities: info.modalities.filter(m => !p.modalities || p.modalities.includes(m)), protocol: p.protocol ?? info.protocol };
  }));
}
async function discover(settings, entries) {
  const template = settings.doc.providers.find(p => p.api === 'openrouter');
  if (!template) return 'complete';
  const rows = await routerCatalog(decisionUrl(template.base ?? APIS.openrouter.base, 'base', APIS.openrouter.endpoint));
  if (!rows) return 'local_only';
  for (const row of rows) {
    if (!modelName(row?.id) || row.id.length > 230) continue;
    const { modalities, protocol } = profile(row);
    if (!modalities.length) continue;
    const free = row.pricing ? freePricing(row.pricing) : row.id.endsWith(':free');
    const config = { api: template.api, model: row.id, key_file: template.key_file, key_env: template.key_env, base: template.base, rpm: template.rpm, free, modalities, protocol };
    const id = idOf(config);
    const label = typeof row.name === 'string' && row.name.trim() && row.name.length <= 160 ? row.name : row.id;
    const existing = entries.get(id);
    if (existing) {
      existing.config = { ...existing.config, free, modalities, protocol };
      Object.assign(existing.model, { label, modalities, is_free: free });
    }
    else entries.set(id, { config, model: { id, label, api: template.api, is_free: free, modalities, note: null } });
  }
  return 'complete';
}
export async function models(settings) {
  const entries = localCatalog(settings);
  const catalog_status = await discover(settings, entries);
  return { models: [...entries.values()].map(e => e.model), catalog_status };
}
export async function saveOrder(settings, input) {
  const { model_order, expected_order } = input;
  if (Object.keys(input).some(key => !['model_order', 'expected_order'].includes(key)) || !validOrder(model_order)
      || expected_order !== undefined && !validOrder(expected_order)) throw new ToolError('invalid_request');
  if (expected_order && JSON.stringify(expected_order) !== JSON.stringify(settings.order)) throw new ToolError('conflict');
  const entries = localCatalog(settings);
  if (model_order.some(id => !entries.has(id) || entries.get(id).config.api === 'openrouter' && !entries.get(id).config.protocol)) await discover(settings, entries);
  if (!model_order.every(id => entries.has(id))) throw new ToolError('invalid_order');
  const known = new Set(settings.doc.providers.map(idOf));
  const providers = settings.doc.providers.map(p => {
    const meta = entries.get(idOf(p)).config;
    return model_order.includes(idOf(p)) && meta.protocol ? { ...p, protocol: meta.protocol, modalities: meta.modalities, free: meta.free } : p;
  }).concat(model_order.filter(id => !known.has(id)).map(id => entries.get(id).config));
  const json = value => `${JSON.stringify(value, null, 2)}\n`;
  const text = json({ ...settings.doc, providers, model_order });
  const response = publicConfig(snapshot(settings.file, text));
  const dir = dirname(settings.file);
  let tmp;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    tmp = mkdtempSync(join(dir, '.decisions-'));
    writeFileSync(join(tmp, 'next'), text, { mode: 0o600 });
    writeFileSync(join(tmp, 'previous'), settings.text ?? json(settings.doc), { mode: 0o600 });
    if (optionalFile(settings.file) !== settings.text) throw new ToolError('conflict');
    renameSync(join(tmp, 'previous'), `${settings.file}.before-settings`);
    renameSync(join(tmp, 'next'), settings.file);
  } catch (error) { throw error instanceof ToolError ? error : new ToolError('storage'); }
  finally { if (tmp) rmSync(tmp, { recursive: true, force: true }); }
  return response;
}
