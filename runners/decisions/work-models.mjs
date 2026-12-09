import { authorization, chatEndpoint, containsKey, fetchJson, modelName, modelsEndpoint, needsKey, openaiPrices, publicCatalogUrl, sourceKey } from './model-settings.mjs';

const outputLimits = { classify: 384, draft: 8192, rerank: 2048 };
const attemptLimits = { classify: 45_000, draft: 110_000, rerank: 16_000 };
const workBudgets = { classify: 110_000, draft: 115_000, rerank: 18_000 };
const contextSizes = [8192, 16384, 32768, 65536, 131072];
const units = dollars => Math.ceil(dollars * 1e12);
const usd = units => units / 1e12;
const nonnegative = n => Number.isFinite(n) && n >= 0;
const modality = kind => kind === 'assets' ? 'image' : 'text';
const errorText = { no_model: '沒有符合資料種類與條件的模型。', budget: '剩餘金額不足以支付下一次判讀。', provider: '模型未能完成判讀或未回傳有效答案。' };
const identity = id => id.replace(/^(?:openrouter|openai|google|ollama|compatible)(?:-\d+)?:/, '').replace(/^(?:openai|google)\//, '')
  .replace(/:free$/, '').replace(/^(gpt-.+)-\d{4}-\d{2}-\d{2}$/, '$1');

const priced = new Set(['prompt', 'completion', 'image', 'request', 'input_cache_read', 'web_search', 'audio', 'input_audio_cache', 'image_output', 'input_cache_write', 'internal_reasoning']);
function tier(pricing) {
  if (!pricing || typeof pricing !== 'object' || Array.isArray(pricing)) return null;
  const p = {};
  for (const [k, value] of Object.entries(pricing)) {
    if (k === 'overrides' || k === 'min_prompt_tokens') continue;
    const n = typeof value === 'number' || typeof value === 'string' && value.trim() ? Number(value) : NaN;
    if (!nonnegative(n) || !priced.has(k) && n !== 0) return null;
    p[k] = n;
  }
  return p.internal_reasoning ? null : p;
}
function rates(pricing) {
  if (!pricing || pricing.prompt == null || pricing.completion == null) return null;
  const overrides = pricing.overrides ?? [];
  if (!Array.isArray(overrides)) return null;
  const tiers = [pricing, ...overrides].map(tier);
  if (tiers.some(p => !p)) return null;
  const top = key => Math.max(0, ...tiers.map(p => p[key] ?? 0));
  return { prompt: Math.max(top('prompt'), top('input_cache_write'), top('input_cache_read')), completion: top('completion'), image: top('image'), request: top('request') };
}

const freeRate = { prompt: 0, completion: 0, request: 0, image: 0 };
const isFree = rate => Boolean(rate && Object.values(rate).every(n => n === 0));
const validLimit = n => Number.isSafeInteger(n) && n > 0;

function catalogProfile(row, legacyRouter) {
  if (!row) return null;
  const inputs = row.architecture?.input_modalities ?? (legacyRouter ? ['image'] : ['text']);
  const modalities = Array.isArray(inputs) ? inputs.filter(m => m === 'image' || m === 'text') : [];
  const outputs = row.architecture?.output_modalities ?? (legacyRouter ? modalities.includes('image') ? ['decisions'] : [] : ['text']);
  const protocol = !Array.isArray(outputs) ? null : outputs.includes('decisions') ? 'decisions' : outputs.includes('text') ? 'chat' : null;
  return { modalities: protocol ? modalities : [], protocol, chat: Array.isArray(outputs) && outputs.includes('text') };
}

function legacyProfile(p) {
  const knownChat = p.kind === 'openai' && openaiPrices.has(p.model);
  const defaultModel = p.model === (p.kind === 'openrouter' ? 'perplexity/pplx-decider-v1.3:free' : 'gpt-6-luna');
  const standard = new URL(p.base).origin === (p.kind === 'openrouter' ? 'https://openrouter.ai' : 'https://api.openai.com');
  const decisions = defaultModel || !standard;
  const modalities = p.modalities ?? (knownChat || decisions && p.protocol !== 'chat' ? ['text', 'image'] : ['text']);
  return { modalities, protocol: p.protocol ?? (knownChat || !decisions || !modalities.includes('image') ? 'chat' : 'decisions') };
}

function inventory(sources) {
  const requests = new Map(), shows = new Map();
  const listing = (url, key, sourceId) => {
    const id = key ? `${url.href}\0${sourceId}` : url.href;
    if (!requests.has(id)) requests.set(id, fetchJson(url, { headers: authorization(key) })
      .then(body => Array.isArray(body?.data) ? body.data : null));
    return requests.get(id);
  };
  const readSource = source => listing(modelsEndpoint(source),
    source.kind === 'openrouter' && source.legacy ? undefined : sourceKey(source), source.id);
  const legacyRouter = sources.find(source => source.legacy && source.kind === 'openrouter');
  async function priceRow(source) {
    const { kind, model, legacy } = source;
    const endpointSource = legacy ? kind === 'openrouter' ? source : legacyRouter : undefined;
    const rows = (endpointSource ? await readSource(endpointSource) : await listing(publicCatalogUrl)) ?? [];
    if (kind === 'openai' || kind === 'google') return rows.find(row => row?.id === `${kind}/${model}`);
    if (kind === 'openrouter') return rows.find(row => row?.id === model);
    const matches = rows.filter(row => typeof row?.id === 'string' && row.id.endsWith(`/${model}`));
    return matches.length === 1 ? matches[0] : undefined;
  }
  async function ollamaProfile(source) {
    const url = new URL('/api/show', source.base);
    const id = `${url.href}\0${source.name}\0${source.model}`;
    if (!shows.has(id)) shows.set(id, fetchJson(url, { method: 'POST', headers: { ...authorization(sourceKey(source)), 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: source.model }) }));
    const info = await shows.get(id);
    const capabilities = info?.capabilities;
    const context = Object.entries(info?.model_info ?? {}).find(([name, value]) => name.endsWith('.context_length') && validLimit(value))?.[1];
    if (Array.isArray(capabilities) && !capabilities.some(value => value === 'completion' || value === 'vision')) return { modalities: [], context };
    return { modalities: Array.isArray(capabilities) && capabilities.includes('vision') ? ['text', 'image'] : ['text'], context };
  }
  async function meta(p, listed, forWork = false) {
    if (p.legacy) {
      const price = p.kind === 'openai' && openaiPrices.get(p.model);
      const needsRow = !price && (forWork || !p.local || p.kind === 'openrouter' && !(p.protocol && p.modalities));
      const row = p.kind === 'openai' && needsRow ? await priceRow(p) : listed ?? (needsRow ? await priceRow(p) : null);
      const profile = p.kind === 'openrouter' && catalogProfile(row, true);
      const routing = profile && !(p.modalities && p.protocol)
        ? { modalities: profile.modalities.filter(m => !p.modalities || p.modalities.includes(m)), protocol: p.protocol ?? profile.protocol }
        : legacyProfile(p);
      const context = price ? price[0] : row?.context_length;
      const inputs = row?.architecture?.input_modalities;
      const outputs = row?.architecture?.output_modalities;
      return { ...routing, chat: Boolean(price || Array.isArray(outputs) && outputs.includes('text')), context, reasoning: p.kind === 'openrouter' && thinks(row),
        maxOutput: row?.top_provider?.max_completion_tokens, canonical: row?.canonical_slug,
        workModalities: (price ? ['text', 'image'] : Array.isArray(inputs) ? inputs : []).filter(m => !p.modalities || p.modalities.includes(m)),
        rate: price ? { ...freeRate, prompt: price[1] / 1e6, completion: price[2] / 1e6 } : rates(row?.pricing) };
    }
    const row = p.kind === 'openrouter' ? listed ?? (await readSource(p))?.find(row => row?.id === p.model)
      : p.local && p.kind === 'ollama' ? undefined : await priceRow(p);
    const profile = catalogProfile(row, false) ?? catalogProfile(listed, false);
    const ollama = !profile && p.kind === 'ollama' ? await ollamaProfile(p) : null;
    const modalities = profile?.modalities ?? ollama?.modalities ?? ['text'];
    return { modalities, workModalities: modalities, chat: p.kind !== 'openrouter' || (profile?.chat ?? true),
      protocol: p.kind === 'openrouter' ? profile?.protocol ?? 'chat' : 'chat',
      context: p.local ? row?.context_length ?? ollama?.context ?? 8192 : row?.context_length,
      maxOutput: row?.top_provider?.max_completion_tokens, canonical: row?.canonical_slug, reasoning: p.kind === 'openrouter' && thinks(row),
      rate: p.local ? freeRate : rates(row?.pricing) };
  }
  return { readSource, meta, preloadCatalog: () => listing(publicCatalogUrl) };
}

export async function routingProfiles(providers) {
  const { meta } = inventory(providers);
  return Promise.all(providers.map(async p => {
    const spec = await meta(p);
    return { ...p, modalities: spec.modalities, protocol: spec.protocol,
      priced: p.local || Boolean(spec.rate), free: spec.rate ? isFree(spec.rate) : Boolean(p.local && p.free) };
  }));
}

export async function discoverModels(settings, selected, onlySource) {
  const sources = [...settings.sources.values()].filter(source => !onlySource || source.id === onlySource);
  const { readSource, meta, preloadCatalog } = inventory(sources);
  const ids = selected && new Set([...selected].map(id => id.split(':', 1)[0]));
  const groups = await Promise.all(sources.map(async source => {
    if (ids && !ids.has(source.id)) return { status: 'complete', entries: [] };
    const key = sourceKey(source);
    const pending = readSource(source);
    if (!source.local && source.kind !== 'openrouter') void preloadCatalog();
    const rows = await pending;
    const candidates = new Map();
    const prior = source.legacy ? settings.legacy.filter(p => p.kind === source.kind) : settings.active.filter(p => p.name === source.id);
    for (const p of prior) if (!selected || selected.has(p.id)) candidates.set(p.id, { p });
    for (const id of settings.manual ?? []) {
      if (!id.startsWith(`${source.id}:`) || selected && !selected.has(id) || candidates.has(id)) continue;
      candidates.set(id, { p: { ...source, name: source.id, id, model: id.slice(source.id.length + 1), free: false, raw: undefined, protocol: source.kind === 'openrouter' ? undefined : 'chat', modalities: undefined }, manual: true });
    }
    for (const listed of rows ?? []) {
      const name = source.kind === 'google' && typeof listed?.id === 'string' ? listed.id.replace(/^models\//, '') : listed?.id;
      const id = `${source.id}:${name}`;
      if (!modelName(name) || id.length > 256 || containsKey(name, key) || selected && !selected.has(id)) continue;
      const old = candidates.get(id);
      candidates.set(id, { p: old?.p ?? { ...source, name: source.id, id, model: name, free: name.endsWith(':free'), raw: undefined, protocol: source.kind === 'openrouter' ? undefined : 'chat', modalities: undefined }, listed, manual: old?.manual });
    }
    const entries = await Promise.all([...candidates.values()].map(async ({ p, listed, manual }) => {
      if (containsKey(p.model, key)) return null;
      const outputs = listed?.architecture?.output_modalities;
      if (!p.raw && Array.isArray(outputs) && !outputs.includes('text') && !outputs.includes('decisions')) return null;
      const spec = await meta(p, source.kind === 'openrouter' ? listed : undefined);
      if (!spec.modalities.length && !p.raw) return null;
      const label = typeof listed?.name === 'string' && listed.name.trim() && listed.name.length <= 160 && !containsKey(listed.name, key) ? listed.name : p.model;
      const is_free = spec.rate ? isFree(spec.rate) : Boolean(p.local && p.free);
      const note = !p.local && (!spec.rate || !validLimit(spec.context)) ? '查不到價格' : !listed && p.legacy && !manual ? '本機設定' : null;
      const raw = p.raw ?? source.raw;
      const legacy = raw && (listed || manual) && spec.protocol && spec.modalities.length ? {
        ...raw, model: p.model, protocol: spec.protocol, modalities: spec.modalities, free: is_free,
      } : undefined;
      return [p.id, { model: { id: p.id, label, api: source.id, is_free, modalities: spec.modalities, note,
        ...(validLimit(spec.context) && { context_length: spec.context }) }, legacy }];
    }));
    return { id: source.id, status: rows ? 'complete' : 'local_only', entries: entries.filter(Boolean) };
  }));
  const entries = new Map(groups.flatMap(group => group.entries));
  return selected ? entries : { models: [...entries.values()].map(entry => entry.model),
    catalog_status: groups.some(group => group.status === 'local_only') ? 'local_only' : 'complete',
    ...(groups.length && { source_status: Object.fromEntries(groups.map(group => [group.id, group.status])) }) };
}

export async function workModels(settings) {
  const { meta } = inventory([...settings.sources.values()]);
  const models = (await Promise.all(settings.active.map(async p => {
    const key = sourceKey(p);
    if ((!key && needsKey(p)) || containsKey(p.model, key)) return null;
    const spec = await meta(p, undefined, true);
    if (!spec.chat || !spec.rate || !validLimit(spec.context)) return null;
    const aliases = new Set([p.model, spec.canonical].filter(name => modelName(name) && !containsKey(name, key)).map(identity));
    return { ...spec, modalities: spec.workModalities, maxOutput: validLimit(spec.maxOutput) ? spec.maxOutput : undefined,
      id: p.id, kind: p.kind, model: p.model, key, url: chatEndpoint(p), local: p.local && !p.legacy, free: isFree(spec.rate), aliases };
  }))).filter(Boolean);
  const unique = models.filter((model, i) => models.findIndex(candidate => candidate.id === model.id) === i);
  return unique.filter(m => m.free).concat(unique.filter(m => !m.free));
}

function price(rate, input, output, images) {
  return input * units(rate.prompt) + output * units(rate.completion) + units(rate.request) + images * units(rate.image);
}

const reasoningLimits = { classify: 2048, draft: 8192, rerank: 1024 };
const thinks = row => Array.isArray(row?.supported_parameters) && row.supported_parameters.includes('reasoning');
function maxTokens(model, work) {
  return Math.min(outputLimits[work] + (model.reasoning ? reasoningLimits[work] : 0), model.maxOutput ?? model.context, model.context);
}

function quote(model, work, images, input = model.context) {
  return price(model.rate, Math.min(model.context, input), maxTokens(model, work), images);
}
const promptAllowance = 1024, imageTokens = 1024, imageLabel = 64;
const boundTokens = (chars, images) => 2 * (chars + promptAllowance + images * (imageTokens + imageLabel)) + 256;

export function estimate(models, { work, assets, docs, lanes, item_chars }) {
  const kinds = [['assets', assets], ['docs', docs]].filter(([, count]) => count > 0);
  const free = models.filter(m => m.free && kinds.some(([k]) => m.modalities.includes(modality(k))));
  const distinct_free = kinds.length > 0 && kinds.every(([k]) => new Set(free.filter(m => m.modalities.includes(modality(k))).map(m => identity(m.canonical ?? m.model))).size >= 2);
  let total = 0, perCall = 0;
  const labels = new Set();
  for (const [kind, count] of kinds) {
    const paid = models.filter(m => !m.free && m.modalities.includes(modality(kind)));
    if (!paid.length) continue;
    const images = kind === 'assets' ? work === 'draft' ? count : 1 : 0;
    const chars = item_chars?.[kind];
    const input = Number.isSafeInteger(chars) && chars >= 0 ? boundTokens(chars, images) : undefined;
    let highest = 0;
    for (const m of paid) {
      labels.add(m.model);
      highest = Math.max(highest, quote(m, work, images, input));
    }
    total += highest * (work === 'draft' ? 1 : count * lanes);
    perCall = Math.max(perCall, highest);
  }
  return { free_models: [...new Set(free.map(m => m.model))], distinct_free,
    paid: labels.size ? { label: [...labels].join('、'), max_usd: usd(total), max_usd_per_call: usd(perCall) } : null };
}

function charge(usage, m, images, worst) {
  if (m.local) return 0;
  if (nonnegative(usage?.cost)) return units(usage.cost);
  if (!nonnegative(usage?.prompt_tokens) || !nonnegative(usage?.completion_tokens)) return worst;
  return price(m.rate, usage.prompt_tokens, usage.completion_tokens, images);
}

const wide = /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/gu;
function roughTokens(request) {
  const text = request.prompt + request.content.filter(p => p.type === 'text').map(p => p.text).join('\n');
  const wideChars = text.match(wide)?.length ?? 0;
  return wideChars + Math.ceil((text.length - wideChars) / 3) + request.content.filter(p => p.type === 'image_url').length * imageTokens;
}
function ollamaCall(m, work, request) {
  const input = roughTokens(request) + 512, wanted = maxTokens(m, work), room = m.context - input;
  if (room < Math.min(wanted, 4096)) return null;
  const num_predict = Math.min(wanted, room);
  const num_ctx = Math.min(m.context, contextSizes.find(size => size >= input + num_predict) ?? m.context);
  const images = request.content.filter(p => p.type === 'image_url').map(p => p.image_url.url.replace(/^data:[^,]*,/, ''));
  const content = request.content.filter(p => p.type === 'text').map(p => p.text).join('\n');
  return { url: new URL('/api/chat', m.url), body: JSON.stringify({ model: m.model, stream: false, format: 'json',
    options: { num_ctx, num_predict },
    messages: [{ role: 'system', content: request.prompt }, { role: 'user', content, ...(images.length && { images }) }] }) };
}
const fromOllama = reply => reply && typeof reply === 'object' ? { model: reply.model, choices: [{ message: { content: reply.message?.content } }],
  usage: { prompt_tokens: reply.prompt_eval_count, completion_tokens: reply.eval_count } } : reply;

export async function ask(models, work, input, request) {
  const avoid = (input.avoid_models ?? []).map(identity), images = request.content.filter(p => p.type === 'image_url').length;
  const needed = modality(input.kind ?? input.item?.kind);
  const deadline = Date.now() + workBudgets[work];
  let spent = 0, blocked = false, attempted = false, invalid = false;
  for (const m of models) {
    if (!m.modalities.includes(needed) || avoid.some(id => m.aliases.has(id))) continue;
    const worst = quote(m, work, images, 2 * roughTokens(request) + 256);
    if (!m.free) {
      if (work === 'rerank' || input.allow_paid !== true) continue;
      if (!nonnegative(input.budget_usd) || usd(spent + worst) > input.budget_usd) { blocked = true; continue; }
    }
    const native = m.kind === 'ollama' ? ollamaCall(m, work, request) : undefined;
    if (native === null) continue;
    const wait = Math.min(attemptLimits[work], deadline - Date.now());
    if (wait < 1000) break;
    const { prompt, completion, request: perRequest, image } = m.rate;
    const openai = m.kind === 'openai' && m.url.hostname === 'api.openai.com';
    const body = native?.body ?? JSON.stringify({ model: m.model, messages: [{ role: 'system', content: request.prompt }, { role: 'user', content: request.content }],
      [openai ? 'max_completion_tokens' : 'max_tokens']: maxTokens(m, work), ...(m.kind === 'openrouter'
        ? { ...(m.reasoning && { reasoning: { effort: 'low', exclude: true } }),
          provider: { allow_fallbacks: false, require_parameters: true, max_price: { prompt: prompt * 1e6, completion: completion * 1e6, request: perRequest, image } } }
        : openai ? { service_tier: 'default' } : {}) });
    attempted = true;
    let envelope;
    try {
      const reply = await fetch(native?.url ?? m.url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(wait),
        headers: { ...authorization(m.key), 'Content-Type': 'application/json' }, body });
      envelope = native ? fromOllama(await reply.json()) : await reply.json();
      spent += charge(envelope?.usage, m, images, worst);
      if (!reply.ok) { if (invalid) break; continue; }
    } catch { spent += worst; if (invalid) break; continue; }
    const actual = envelope?.model;
    if (modelName(actual) && !containsKey(actual, m.key) && !avoid.includes(identity(actual))) {
      m.aliases.add(identity(actual));
      let answer;
      try { answer = request.parse(JSON.parse(envelope.choices[0].message.content)); } catch {}
      if (answer && !containsKey(answer, m.key)) return { ...answer, model: actual, ...(work !== 'rerank' && { cost_usd: usd(spent) }) };
    }
    if (work === 'classify') {
      if (invalid) break;
      invalid = true;
    }
  }
  const code = blocked ? 'budget' : attempted ? 'provider' : 'no_model';
  return { decision: 'unavailable', code, message: errorText[code], cost_usd: usd(spent) };
}
