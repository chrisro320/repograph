import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { text } from './i18n.mjs';

const presets = [
  { kind: 'ollama', label: 'Ollama', base: 'http://127.0.0.1:11434/v1', key: 'none' },
  { kind: 'openrouter', label: 'OpenRouter', base: 'https://openrouter.ai/api/v1', key: 'required' },
  { kind: 'openai', label: 'OpenAI', base: 'https://api.openai.com/v1', key: 'required' },
  { kind: 'google', label: 'Google AI Studio', base: 'https://generativelanguage.googleapis.com/v1beta/openai', key: 'required' },
  { kind: 'compatible', label: 'OpenAI compatible', base: '', key: 'optional' },
];
const kinds = new Map(presets.map(preset => [preset.kind, preset]));
const levels = new Set(['off', 'low', 'medium', 'high']);
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const validModel = value => typeof value === 'string' && value.trim().length > 0 && Buffer.byteLength(value) <= 256 && !/[\p{Cc}]/u.test(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const only = (value, fields) => object(value) && Object.keys(value).every(key => fields.includes(key));
const has = (value, key) => Object.hasOwn(value, key);
const hasSecret = (value, sources) => typeof value === 'string' && sources.some(row => row.key && value.includes(row.key));

function privateFields(sources, removed, chosen) {
  const all = [...sources, ...removed];
  return sources.every(row => !hasSecret(row.base, all)) && (!chosen || !hasSecret(chosen.id, all));
}

export class ToolError extends Error {}

function baseUrl(value) {
  if (typeof value !== 'string' || value.length > 512 || /[\x00-\x20\x7f#]/.test(value)) throw new ToolError('invalid_request');
  let url;
  try { url = new URL(value); } catch { throw new ToolError('invalid_request'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new ToolError('invalid_request');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}${url.search}`;
}

function validKey(key) {
  return typeof key === 'string' && Buffer.byteLength(key) <= 4096 && !/[\p{Cc}]/u.test(key);
}

function localBase(base) {
  const host = new URL(base).hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.local') || host === '[::1]' || /^\[(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):/i.test(host)) return true;
  if (isIP(host) !== 4) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 127 || a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 169 && b === 254;
}

function source(row) {
  if (!only(row, ['id', 'kind', 'base', 'key']) || !validId(row.id) || !kinds.has(row.kind)
      || row.key !== undefined && !validKey(row.key)) throw new ToolError('invalid_config');
  let base;
  try { base = baseUrl(row.base); } catch { throw new ToolError('invalid_config'); }
  if (row.key && base.includes(row.key)) throw new ToolError('invalid_config');
  return { id: row.id, kind: row.kind, base, ...(row.key ? { key: row.key } : {}) };
}

function model(value) {
  return value === null || only(value, ['source', 'id']) && validId(value.source) && validModel(value.id);
}

function textAt(file) {
  try { return readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw new ToolError('storage'); }
}

export function settingsPath() {
  const file = process.env.PI_ASSISTANT_SETTINGS || join(homedir(), '.config', 'repograph', 'pi-assistant.json');
  if (!isAbsolute(file)) throw new ToolError('invalid_config');
  return file;
}

export function readSettings(file = settingsPath()) {
  const text = textAt(file);
  let value;
  try { value = text === null ? {} : JSON.parse(text); } catch { throw new ToolError('invalid_config'); }
  if (!only(value, ['sources', 'removed_sources', 'model', 'thinking'])) throw new ToolError('invalid_config');
  const sources = value.sources ?? [], removed = value.removed_sources ?? [];
  const chosen = value.model ?? null, thinking = value.thinking ?? null;
  if (!Array.isArray(sources) || !Array.isArray(removed) || !model(chosen) || thinking !== null && !levels.has(thinking)) throw new ToolError('invalid_config');
  const current = sources.map(source), deleted = removed.map(source);
  if (new Set([...current, ...deleted].map(row => row.id)).size !== current.length + deleted.length) throw new ToolError('invalid_config');
  if (!privateFields(current, deleted, chosen)) throw new ToolError('invalid_config');
  return { file, text, sources: current, removed: deleted, model: chosen, thinking,
    revision: createHash('sha256').update(text ?? '').digest('hex') };
}

export function selectedModel(settings) {
  const source = settings.model && settings.sources.find(row => row.id === settings.model.source);
  return source ? { ...source, model: settings.model.id, provider: `repograph-${source.id}` } : null;
}

export function publicConfig(settings, extra = {}) {
  const selected = selectedModel(settings);
  return {
    model_order: [], key_status: selected?.key ? 'configured' : 'missing',
    sources: settings.sources.map(row => {
      const preset = kinds.get(row.kind), local = localBase(row.base);
      const label = row.kind === 'compatible' ? text('compatible') : preset.label;
      return { id: row.id, kind: row.kind, label: row.id === row.kind ? label : `${label} ${row.id.slice(row.kind.length + 1)}`,
        base: row.base, key_status: row.key ? 'configured' : !local && preset.key === 'required' ? 'missing' : 'not_needed', local };
    }),
    source_presets: presets.map(preset => preset.kind === 'compatible' ? { ...preset, label: text('compatible') } : preset), model: settings.model, thinking: settings.thinking, ...extra,
  };
}

function persist(settings, next, extra) {
  const dir = dirname(settings.file), lock = `${settings.file}.lock`;
  let tmp, locked = false;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { mkdirSync(lock, { mode: 0o700 }); locked = true; }
    catch (error) { if (error.code === 'EEXIST') throw new ToolError('conflict'); throw error; }
    if (textAt(settings.file) !== settings.text) throw new ToolError('conflict');
    tmp = mkdtempSync(join(dir, '.pi-assistant-'));
    const file = join(tmp, 'next');
    writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(file, settings.file);
    return publicConfig(readSettings(settings.file), extra);
  } catch (error) {
    throw error instanceof ToolError ? error : new ToolError('storage');
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    if (locked) rmSync(lock, { recursive: true, force: true });
  }
}

export function saveConfig(settings, input) {
  if (!object(input)) throw new ToolError('invalid_request');
  const keys = Object.keys(input);
  let { sources, removed, model: chosen, thinking } = settings;
  let extra;
  if (keys.length === 1 && has(input, 'add_source')) {
    const data = input.add_source;
    if (!only(data, ['kind', 'base', 'key']) || !kinds.has(data.kind) || data.key !== undefined && !validKey(data.key)) throw new ToolError('invalid_request');
    const base = baseUrl(data.base ?? kinds.get(data.kind).base);
    if (data.key && base.includes(data.key)) throw new ToolError('invalid_request');
    const used = new Set([...sources, ...removed].map(row => row.id));
    let id = data.kind;
    for (let n = 2; used.has(id); n++) id = `${data.kind}-${n}`;
    sources = [...sources, { id, kind: data.kind, base, ...(data.key ? { key: data.key } : {}) }];
  } else if (keys.length === 1 && has(input, 'update_source')) {
    const data = input.update_source;
    if (!only(data, ['id', 'base', 'key']) || !validId(data.id) || !has(data, 'base') && !has(data, 'key')
        || has(data, 'key') && !validKey(data.key)) throw new ToolError('invalid_request');
    const old = sources.find(row => row.id === data.id);
    if (!old) throw new ToolError('unknown_source');
    const base = has(data, 'base') ? baseUrl(data.base) : old.base;
    const key = has(data, 'key') ? data.key : old.key;
    if (key && (base.includes(key) || chosen?.source === data.id && chosen.id.includes(key))) throw new ToolError('invalid_request');
    sources = sources.map(row => row.id === data.id ? { id: old.id, kind: old.kind, base, ...(key ? { key } : {}) } : row);
  } else if (keys.length === 1 && has(input, 'remove_source')) {
    if (!validId(input.remove_source)) throw new ToolError('invalid_request');
    const old = sources.find(row => row.id === input.remove_source);
    if (!old) throw new ToolError('unknown_source');
    sources = sources.filter(row => row.id !== old.id);
    removed = [...removed, old];
    extra = { removed: old.id };
  } else if (keys.length === 1 && has(input, 'restore_source')) {
    if (!validId(input.restore_source)) throw new ToolError('invalid_request');
    const old = removed.find(row => row.id === input.restore_source);
    if (!old) throw new ToolError('unknown_source');
    sources = [...sources, old];
    removed = removed.filter(row => row.id !== old.id);
  } else {
    if (!keys.length || keys.some(key => !['model', 'thinking'].includes(key))) throw new ToolError('invalid_request');
    if (has(input, 'model')) {
      if (!model(input.model)) throw new ToolError('invalid_request');
      const active = input.model && sources.find(row => row.id === input.model.source);
      if (active?.key && input.model.id.includes(active.key)) throw new ToolError('invalid_request');
      chosen = input.model;
    }
    if (has(input, 'thinking')) {
      if (input.thinking !== null && !levels.has(input.thinking)) throw new ToolError('invalid_request');
      thinking = input.thinking;
    }
  }
  if (!privateFields(sources, removed, chosen)) throw new ToolError('invalid_request');
  return persist(settings, { sources, removed_sources: removed, model: chosen, thinking }, extra);
}

export async function models(settings, id) {
  if (!validId(id)) throw new ToolError('invalid_request');
  const selected = settings.sources.find(row => row.id === id);
  if (!selected) throw new ToolError('unknown_source');
  const url = new URL(selected.base);
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/models`;
  let rows;
  try {
    const response = await fetch(url, { headers: selected.key ? { Authorization: `Bearer ${selected.key}` } : {}, redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > 8 * 1024 * 1024) throw new Error();
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024) throw new Error();
      chunks.push(Buffer.from(chunk));
    }
    rows = JSON.parse(Buffer.concat(chunks).toString('utf8')).data;
    if (!Array.isArray(rows)) throw new Error();
  } catch { return { status: 'failed', models: [], error: text('modelListFailed') }; }
  const seen = new Set();
  const list = [];
  const local = localBase(selected.base);
  const amount = value => typeof value === 'number' || typeof value === 'string' && value.trim() ? Number(value) : NaN;
  const sensitive = [...settings.sources, ...settings.removed];
  for (const row of rows) {
    if (!object(row) || !validModel(row.id) || seen.has(row.id) || hasSecret(row.id, sensitive)) continue;
    seen.add(row.id);
    const label = validModel(row.name) && row.name.length <= 120 && !hasSecret(row.name, sensitive) ? row.name : row.id;
    const context = row.context_length ?? row.context_window;
    const pricing = row.pricing;
    const rates = object(pricing) ? Object.entries(pricing).filter(([key]) => key !== 'min_prompt_tokens') : [];
    const known = object(pricing) && pricing.prompt != null && pricing.completion != null
      && rates.every(([key, value]) => key === 'overrides' ? Array.isArray(value) && !value.length : Number.isFinite(amount(value)) && amount(value) >= 0);
    const free = local || known && rates.filter(([key]) => key !== 'overrides').every(([, value]) => amount(value) === 0);
    const inputs = row.architecture?.input_modalities;
    const modalities = Array.isArray(inputs) && inputs.includes('image') ? ['text', 'image'] : ['text'];
    list.push({ id: row.id, label, api: id, is_free: Boolean(free), modalities, note: local || known ? null : text('noPrice'),
      ...(Number.isSafeInteger(context) && context > 0 ? { context_length: context } : {}) });
  }
  return { status: 'complete', models: list };
}
