import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { text } from './i18n.mjs';
const messages = () => text('settings');

const KEY_DIR = '.config/repograph';
export const DEFAULT_SETTINGS = join(homedir(), KEY_DIR, 'decisions.json');
export const DEFAULT_OPENAI = { api: 'openai', model: 'gpt-6-luna', key_file: `~/${KEY_DIR}/openai.env` };
const KINDS = {
  openrouter: { label: 'OpenRouter', base: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY', barePrefix: 'sk-or-' },
  openai: { label: 'OpenAI', base: 'https://api.openai.com/v1', keyEnv: 'OPENAI_API_KEY', barePrefix: 'sk-' },
  google: { label: 'Google AI Studio', base: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  ollama: { label: 'Ollama', base: 'http://127.0.0.1:11434/v1' },
  compatible: { label: 'OpenAI compatible' },
};
const kindLabel = kind => kind === 'compatible' ? text('compatible') : KINDS[kind].label;
export const openaiPrices = new Map([
  ['gpt-4o-mini', [128000, 0.15, 0.60]], ['gpt-4o', [128000, 2.50, 10]],
  ['gpt-4.1-mini', [1047576, 0.40, 1.60]], ['gpt-4.1', [1047576, 2, 8]],
]);
export class ToolError extends Error {}
export function optionalFile(file) {
  try { return readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function apiKey(file, name, barePrefix) {
  try {
    const text = optionalFile(file) ?? '';
    const bare = text.trim();
    const key = bare.startsWith(barePrefix) && !/\s/.test(bare) ? bare : parseEnv(text)[name];
    return key?.trim() || process.env[name]?.trim();
  } catch { throw new Error(messages().keyFile); }
}
export function modelName(value) {
  return typeof value === 'string' && /^[\w./:+-]+$/.test(value);
}
export function httpUrl(value, label) {
  let url;
  try { url = new URL(value); } catch { throw new Error(messages().url(label)); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(messages().urlCredentials(label));
  return url;
}
function endpoint(base, suffix, replace) {
  const url = new URL(base);
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = `${replace ? path.replace(replace, '') : path}${suffix}`;
  return url;
}

function settingsPath(file, base) {
  return file.startsWith('~/') ? resolve(homedir(), file.slice(2)) : resolve(base, file);
}

function sourceBase(value) {
  if (typeof value !== 'string' || value.length > 512 || value.includes('#') || /[\x00-\x20\x7f]/.test(value)) throw new ToolError('invalid_request');
  const url = httpUrl(value, messages().source);
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}${url.search}`;
}

function localBase(base) {
  const host = new URL(base).hostname.replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.local') || host === '[::1]' || /^\[(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):/i.test(host)) return true;
  const mapped = /^\[::ffff:([\da-f]{1,4}):[\da-f]{1,4}\]$/i.exec(host);
  if (!mapped && isIP(host) !== 4) return false;
  const [a, b] = mapped ? [parseInt(mapped[1], 16) >> 8, parseInt(mapped[1], 16) & 255] : host.split('.').slice(0, 2).map(Number);
  return a === 127 || a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 169 && b === 254;
}

export const sourceId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
const idOf = ({ api, model }) => `${api}:${model}`;
const unique = values => [...new Set(values)];
const keyPath = id => join(homedir(), 'keys', `${id}.key`);
const availableSource = (id, kind, base, extra = {}) => ({
  id, kind, label: id === kind ? kindLabel(kind) : `${kindLabel(kind)} ${id.slice(kind.length + 1)}`,
  base, local: localBase(base), ...extra,
});

function provider(config, index, file) {
  const at = `providers[${index}]`;
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(messages().object(at));
  const { api, model, key_file, key_env, base, rpm, free, modalities, protocol } = config;
  if (api !== 'openrouter' && api !== 'openai') throw new Error(messages().api(at));
  if (!modelName(model)) throw new Error(messages().model(at));
  if (typeof key_file !== 'string' || !key_file.trim() || key_file.includes('\0')) throw new Error(messages().keyPath(at));
  if (key_env !== undefined && (typeof key_env !== 'string' || !/^[a-zA-Z_][\w]*$/.test(key_env))) throw new Error(messages().keyEnv(at));
  if (base !== undefined && typeof base !== 'string') throw new Error(messages().base(at));
  if (rpm !== undefined && (!Number.isSafeInteger(rpm) || rpm < 1)) throw new Error(messages().rpm(at));
  if (free !== undefined && typeof free !== 'boolean') throw new Error(messages().free(at));
  if (modalities !== undefined && (!Array.isArray(modalities) || !modalities.length || !modalities.every(m => ['text', 'image'].includes(m)))) throw new Error(messages().modalities(at));
  if (protocol !== undefined && !['decisions', 'chat'].includes(protocol)) throw new Error(messages().protocol(at));
  const spec = KINDS[api];
  const url = httpUrl(base ?? spec.base, `${at}.base`);
  const prefix = api === 'openrouter' ? '/api/alpha' : '/v1';
  const path = url.pathname.replace(/\/+$/, '').replace(/\/decisions$/, '');
  url.pathname = path.endsWith(prefix) ? path : api === 'openrouter' && path.endsWith('/api/v1') ? path.replace(/\/api\/v1$/, prefix) : `${path}${prefix}`;
  const decision = endpoint(url, '/decisions');
  if (api === 'openrouter') url.pathname = url.pathname.replace(/\/api\/alpha$/, '/api/v1');
  const key = { keyFile: settingsPath(key_file, dirname(file)), keyEnv: key_env ?? spec.keyEnv, barePrefix: spec.barePrefix };
  return { ...availableSource(api, api, sourceBase(url.href), { legacy: true, ...key }),
    id: idOf(config), name: api, at, model, rpm, free: free ?? model.endsWith(':free'), modalities, protocol, decision, raw: config };
}

function explicitSource({ id, kind, base, has_key }) {
  if (!sourceId(id) || id !== kind && !id.startsWith(`${kind}-`) || !Object.hasOwn(KINDS, kind)) throw new ToolError('invalid_request');
  if (has_key !== undefined && typeof has_key !== 'boolean') throw new ToolError('invalid_request');
  return availableSource(id, kind, sourceBase(base ?? KINDS[kind].base), { keyFile: has_key ? keyPath(id) : undefined });
}

function validOrder(order) {
  return Array.isArray(order) && order.length <= 128 && new Set(order).size === order.length
    && order.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256);
}

function snapshot(file, text) {
  let doc;
  try { doc = text === null ? {} : JSON.parse(text); }
  catch { throw new Error(messages().invalidJson); }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(messages().invalidObject);
  const { providers = [], sources: explicit = [], removed_sources: removed = [], manual_models: manual = [] } = doc;
  if (![providers, explicit, removed, manual].every(Array.isArray)) throw new Error(messages().sourcesArray);
  const legacy = providers.map((row, i) => provider(row, i, file));
  const sources = new Map();
  for (const p of legacy) {
    if (!sources.has(p.kind)) sources.set(p.kind, { ...p, id: p.kind });
  }
  for (const row of explicit) {
    const source = explicitSource(row);
    if (sources.has(source.id)) throw new ToolError('invalid_request');
    sources.set(source.id, source);
  }
  if (manual.some(id => typeof id !== 'string' || id.length > 256 || !sourceId(id.split(':', 1)[0]) || !modelName(id.slice(id.indexOf(':') + 1)) || !id.includes(':'))) throw new ToolError('invalid_request');
  const removedIds = new Set(removed.map(row => row.id));
  const usedIds = new Set([...sources.keys(), ...removedIds]);
  for (const id of removedIds) sources.delete(id);
  const order = doc.model_order === undefined ? unique(legacy.filter(p => sources.has(p.kind)).map(p => p.id)) : doc.model_order;
  if (!validOrder(order)) throw new Error(messages().invalidOrder);
  const active = doc.model_order === undefined ? legacy.filter(p => sources.has(p.kind)) : order.flatMap(id => {
    const split = id.indexOf(':');
    const source = sources.get(id.slice(0, split)), model = id.slice(split + 1);
    if (split < 0 || !source || !modelName(model)) throw new Error(messages().unknownSourceOrModel);
    if (!source.legacy) return [{ ...source, id, name: source.id, model, at: source.label, protocol: source.kind === 'openrouter' ? undefined : 'chat' }];
    const matches = legacy.filter(p => p.id === id);
    if (!matches.length) throw new Error(messages().unknownModel);
    return matches;
  });
  return { file, text, doc, sources, usedIds, legacy, order, active, manual };
}

export function readSettings(path) {
  const file = settingsPath(path, process.cwd());
  return snapshot(file, optionalFile(file));
}

export function loadSettings(path) {
  return readSettings(path).active;
}

export function sourceKey(source) {
  if (!source?.keyFile) return undefined;
  if (source.legacy) return apiKey(source.keyFile, source.keyEnv, source.barePrefix);
  try { return optionalFile(source.keyFile) || undefined; }
  catch { throw new Error(messages().sourceKey); }
}

export function needsKey(source) {
  const base = KINDS[source.kind]?.base;
  return source.legacy || Boolean(source.keyFile) || Boolean(!source.local && base && new URL(base).origin === new URL(source.base).origin);
}

export const authorization = key => key ? { Authorization: `Bearer ${key}` } : {};
export const containsKey = (value, key) => Boolean(key && (typeof value === 'string' ? value.includes(key)
  : value && typeof value === 'object' && Object.values(value).some(item => containsKey(item, key))));

const presets = () => [['ollama', 'none'], ['google', 'required'], ['openrouter', 'required'], ['openai', 'required'], ['compatible', 'optional']]
  .map(([kind, key]) => ({ kind, label: kindLabel(kind), base: KINDS[kind].base ?? '', key }));
export function publicConfig({ order, active: [primary], sources }) {
  return { model_order: order, key_status: sourceKey(primary) ? 'configured' : 'missing',
    sources: [...sources.values()].map(source => {
      const { id, kind, label, base, local } = source;
      return { id, kind, label, base, key_status: sourceKey(source) ? 'configured' : needsKey(source) ? 'missing' : 'not_needed', local };
    }), source_presets: presets() };
}

export const publicCatalogUrl = endpoint(KINDS.openrouter.base, '/models');
export const modelsEndpoint = source => endpoint(source.base, '/models');
export const chatEndpoint = source => endpoint(source.base, '/chat/completions');
export const decisionEndpoint = source => source.decision ?? endpoint(source.base,
  new URL(source.base).pathname.replace(/\/+$/, '').endsWith('/api/v1') ? '/api/alpha/decisions' : '/decisions', /\/api\/v1$/);

export async function fetchJson(url, options, timeout = 6500) {
  try {
    const reply = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) });
    if (!reply.ok) { await reply.body?.cancel(); return null; }
    return await reply.json();
  } catch { return null; }
}

const json = value => `${JSON.stringify(value, null, 2)}\n`;
function persist(settings, doc, newKey) {
  const dir = dirname(settings.file), lock = `${settings.file}.lock`;
  let tmp, locked = false, keyWritten = false, oldKey;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { mkdirSync(lock, { mode: 0o700 }); locked = true; }
    catch (error) { if (error.code === 'EEXIST') throw new ToolError('conflict'); throw error; }
    if (optionalFile(settings.file) !== settings.text) throw new ToolError('conflict');
    const text = json(doc);
    const next = snapshot(settings.file, text);
    if (newKey) {
      mkdirSync(dirname(newKey.path), { recursive: true, mode: 0o700 });
      oldKey = optionalFile(newKey.path);
      if (oldKey !== null && !newKey.replace) throw new ToolError('storage');
      const keyTemp = mkdtempSync(join(dirname(newKey.path), '.key-'));
      try {
        writeFileSync(join(keyTemp, 'next'), newKey.value, { mode: 0o600, flag: 'wx' });
        renameSync(join(keyTemp, 'next'), newKey.path);
        keyWritten = true;
      } finally { rmSync(keyTemp, { recursive: true, force: true }); }
    }
    const response = publicConfig(next);
    tmp = mkdtempSync(join(dir, '.decisions-'));
    writeFileSync(join(tmp, 'next'), text, { mode: 0o600 });
    writeFileSync(join(tmp, 'previous'), settings.text ?? json(settings.doc), { mode: 0o600 });
    renameSync(join(tmp, 'previous'), `${settings.file}.before-settings`);
    renameSync(join(tmp, 'next'), settings.file);
    return response;
  } catch (error) {
    if (keyWritten) {
      if (oldKey === null) rmSync(newKey.path, { force: true });
      else writeFileSync(newKey.path, oldKey, { mode: 0o600 });
    }
    throw error instanceof ToolError ? error : new ToolError('storage');
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    if (locked) rmSync(lock, { recursive: true, force: true });
  }
}

export async function saveConfig(settings, input, discover) {
  const keys = Object.keys(input), { doc, order } = settings;
  if (keys.length === 1 && keys[0] === 'add_source') {
    const data = input.add_source;
    if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(key => !['kind', 'base', 'key'].includes(key))) throw new ToolError('invalid_request');
    const { kind, key } = data;
    if (typeof kind !== 'string' || !Object.hasOwn(KINDS, kind) || key !== undefined
      && (typeof key !== 'string' || Buffer.byteLength(key) > 4096 || /[\p{Cc}]/u.test(key))) throw new ToolError('invalid_request');
    let base;
    try { base = sourceBase(data.base === undefined ? KINDS[kind].base : data.base); }
    catch { throw new ToolError('invalid_request'); }
    if (key && base.includes(key)) throw new ToolError('invalid_request');
    let id = kind;
    for (let n = 2; settings.usedIds.has(id); n++) id = `${kind}-${n}`;
    const row = { id, kind, base, ...(key && { has_key: true }) };
    return persist(settings, { ...doc, sources: [...doc.sources ?? [], row], model_order: order },
      key ? { path: keyPath(id), value: key } : undefined);
  }
  if (keys.length === 1 && keys[0] === 'update_source') {
    const data = input.update_source;
    if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(key => !['id', 'base', 'key'].includes(key))) throw new ToolError('invalid_request');
    const source = settings.sources.get(data.id);
    if (!source) throw new ToolError('unknown_source');
    const key = data.key;
    if (key !== undefined && (typeof key !== 'string' || !key || Buffer.byteLength(key) > 4096 || /[\p{Cc}]/u.test(key))) throw new ToolError('invalid_request');
    let base;
    try { base = sourceBase(data.base ?? source.base); } catch { throw new ToolError('invalid_request'); }
    if (containsKey(base, key) || containsKey(base, sourceKey(source))) throw new ToolError('invalid_request');
    if (source.legacy) {
      const path = join(dirname(settings.file), 'source-keys', `${source.id}.key`);
      const providers = doc.providers.map(p => p.api === source.kind ? {
        ...p, base, ...(key && { key_file: path, key_env: 'REPOGRAPH_MODEL_KEY' }),
      } : p);
      const value = key && `REPOGRAPH_MODEL_KEY=${JSON.stringify(key)}\n`;
      return persist(settings, { ...doc, providers, model_order: order }, key ? { path, value, replace: source.keyFile === path } : undefined);
    }
    const sources = doc.sources.map(row => row.id === source.id ? { ...row, base, ...(key && { has_key: true }) } : row);
    return persist(settings, { ...doc, sources, model_order: order }, key ? { path: keyPath(source.id), value: key, replace: Boolean(source.keyFile) } : undefined);
  }
  if (keys.length === 1 && keys[0] === 'remove_source') {
    const id = input.remove_source;
    if (!sourceId(id)) throw new ToolError('invalid_request');
    if (!settings.sources.has(id)) throw new ToolError('unknown_source');
    const row = doc.sources?.find(row => row.id === id) ?? { id };
    return { ...persist(settings, { ...doc, sources: (doc.sources ?? []).filter(row => row.id !== id),
      removed_sources: [...doc.removed_sources ?? [], row], model_order: order.filter(model => !model.startsWith(`${id}:`)) }), removed: id };
  }
  if (keys.length === 1 && keys[0] === 'restore_source') {
    const id = input.restore_source;
    if (!sourceId(id)) throw new ToolError('invalid_request');
    const row = doc.removed_sources?.find(row => row.id === id);
    if (!row) throw new ToolError('unknown_source');
    return persist(settings, { ...doc, sources: [...doc.sources ?? [], ...(row.kind ? [row] : [])],
      removed_sources: doc.removed_sources.filter(row => row.id !== id), model_order: order });
  }
  const { model_order, expected_order, manual_model } = input;
  if (keys.some(key => !['model_order', 'expected_order', 'manual_model'].includes(key)) || !validOrder(model_order)
      || expected_order !== undefined && !validOrder(expected_order)) throw new ToolError('invalid_request');
  if (expected_order && JSON.stringify(expected_order) !== JSON.stringify(order)) throw new ToolError('conflict');
  const manual = [...settings.manual];
  if (manual_model !== undefined) {
    if (typeof manual_model !== 'string' || !model_order.includes(manual_model) || manual_model.length > 256) throw new ToolError('invalid_request');
    const split = manual_model.indexOf(':'), source = settings.sources.get(manual_model.slice(0, split)), model = manual_model.slice(split + 1);
    if (split < 1 || !source || !modelName(model) || containsKey(model, sourceKey(source))) throw new ToolError('invalid_request');
    if (!manual.includes(manual_model)) manual.push(manual_model);
  }
  const legacy = new Map(settings.legacy.map(p => [p.id, p]));
  const selected = new Set(model_order.filter(id => !order.includes(id) || legacy.has(id) && !legacy.get(id).protocol));
  const entries = selected.size ? await discover({ ...settings, manual }, selected) : new Map();
  if (model_order.some(id => !order.includes(id) && !entries.has(id))) throw new ToolError('invalid_order');
  const providers = (doc.providers ?? []).map(p => {
    const meta = entries.get(idOf(p))?.legacy;
    return meta ? { ...p, protocol: meta.protocol, modalities: meta.modalities, free: meta.free } : p;
  }).concat(model_order.filter(id => !legacy.has(id) && entries.get(id)?.legacy).map(id => entries.get(id).legacy));
  return persist(settings, { ...doc, ...(doc.providers || providers.length ? { providers } : {}), ...(manual.length && { manual_models: manual }), model_order });
}
