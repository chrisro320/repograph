import { apiKey, catalogLookup, chatEndpoint, modelName, openaiPrices, routerUrl } from './model-settings.mjs';

const outputLimits = { classify: 384, draft: 8192, rerank: 2048 };
const units = dollars => Math.ceil(dollars * 1e12);
const usd = units => units / 1e12;
const nonnegative = n => Number.isFinite(n) && n >= 0;
const modality = kind => kind === 'assets' ? 'image' : 'text';
const errorText = { no_model: '沒有符合資料種類與條件的模型。', budget: '剩餘金額不足以支付下一次判讀。', provider: '模型未能完成判讀或未回傳有效答案。' };
const identity = id => id.replace(/^(?:openrouter:|openai[:/])/, '').replace(/:free$/, '').replace(/^(gpt-.+)-\d{4}-\d{2}-\d{2}$/, '$1');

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

function capability(p, row) {
  const price = p.name === 'openai' && openaiPrices.get(p.model);
  if (price) {
    const [context, input, output] = price;
    return { context, modalities: ['text', 'image'], rate: { prompt: input / 1e6, completion: output / 1e6, request: 0, image: 0 } };
  }
  if (!row || !row.architecture?.output_modalities?.includes('text') || !Array.isArray(row.architecture.input_modalities)) return null;
  const rate = rates(row.pricing);
  if (!rate || !Number.isSafeInteger(row.context_length) || row.context_length <= 0) return null;
  const output = row.top_provider?.max_completion_tokens;
  return { context: row.context_length, maxOutput: Number.isSafeInteger(output) && output > 0 ? output : row.context_length,
    modalities: row.architecture.input_modalities, canonical: row.canonical_slug, rate };
}

export async function workModels(settings) {
  const lookup = catalogLookup(), router = routerUrl(settings.active);
  const models = [], seen = new Set();
  for (const p of settings.active) {
    if (seen.has(p.id)) continue;
    const key = apiKey(p.keyFile, p.keyEnv, p.barePrefix);
    if (!key) continue;
    const listed = p.name !== 'openai' ? p : openaiPrices.has(p.model) ? null : { name: 'openrouter', url: router, model: `openai/${p.model}` };
    const spec = capability(p, listed && await lookup(listed));
    if (!spec) continue;
    if (p.modalities) spec.modalities = spec.modalities.filter(m => p.modalities.includes(m));
    const url = chatEndpoint(p);
    const free = Object.values(spec.rate).every(n => n === 0);
    const aliases = new Set([p.model, spec.canonical].filter(Boolean).map(identity));
    models.push({ ...spec, name: p.name, model: p.model, key, url, free, aliases });
    seen.add(p.id);
  }
  return models.filter(m => m.free).concat(models.filter(m => !m.free));
}

function price(rate, input, output, images) {
  return input * units(rate.prompt) + output * units(rate.completion) + units(rate.request) + images * units(rate.image);
}

function maxTokens(model, work) {
  return Math.min(outputLimits[work], model.maxOutput ?? model.context, model.context);
}

function quote(model, work, images) {
  const { rate, context } = model;
  return price(rate, context, maxTokens(model, work), images);
}

export function estimate(models, { work, assets, docs, lanes }) {
  const kinds = [['assets', assets], ['docs', docs]].filter(([, count]) => count > 0);
  const free = models.filter(m => m.free && kinds.some(([k]) => m.modalities.includes(modality(k))));
  const distinct_free = kinds.length > 0 && kinds.every(([k]) => new Set(free.filter(m => m.modalities.includes(modality(k))).map(m => identity(m.canonical ?? m.model))).size >= 2);
  let total = 0, perCall = 0;
  const labels = new Set();
  for (const [kind, count] of kinds) {
    const paid = models.filter(m => !m.free && m.modalities.includes(modality(kind)));
    if (!paid.length) continue;
    const images = kind === 'assets' ? work === 'draft' ? count : 1 : 0;
    let highest = 0;
    for (const m of paid) {
      labels.add(m.model);
      highest = Math.max(highest, quote(m, work, images));
    }
    total += highest * (work === 'draft' ? 1 : count * lanes);
    perCall = Math.max(perCall, highest);
  }
  return { free_models: [...new Set(free.map(m => m.model))], distinct_free,
    paid: labels.size ? { label: [...labels].join('、'), max_usd: usd(total), max_usd_per_call: usd(perCall) } : null };
}

function charge(usage, m, images, worst) {
  if (nonnegative(usage?.cost)) return units(usage.cost);
  if (!nonnegative(usage?.prompt_tokens) || !nonnegative(usage?.completion_tokens)) return worst;
  return price(m.rate, usage.prompt_tokens, usage.completion_tokens, images);
}

export async function ask(models, work, input, request) {
  const avoid = (input.avoid_models ?? []).map(identity), images = request.content.filter(p => p.type === 'image_url').length;
  const needed = modality(input.kind ?? input.item?.kind);
  let spent = 0, blocked = false, attempted = false, invalid = false;
  for (const m of models) {
    if (!m.modalities.includes(needed) || avoid.some(id => m.aliases.has(id))) continue;
    const worst = quote(m, work, images);
    if (!m.free) {
      if (work === 'rerank' || input.allow_paid !== true) continue;
      if (!nonnegative(input.budget_usd) || usd(spent + worst) > input.budget_usd) { blocked = true; continue; }
    }
    const { prompt, completion, request: perRequest, image } = m.rate;
    const body = JSON.stringify({ model: m.model, messages: [{ role: 'system', content: request.prompt }, { role: 'user', content: request.content }],
      max_tokens: maxTokens(m, work), ...(m.name === 'openrouter'
        ? { provider: { allow_fallbacks: false, require_parameters: true, max_price: { prompt: prompt * 1e6, completion: completion * 1e6, request: perRequest, image } } } : { service_tier: 'default' }) });
    attempted = true;
    let envelope;
    try {
      const reply = await fetch(m.url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(16000),
        headers: { Authorization: `Bearer ${m.key}`, 'Content-Type': 'application/json' }, body });
      envelope = await reply.json();
      spent += charge(envelope?.usage, m, images, worst);
      if (!reply.ok) { if (invalid) break; continue; }
    } catch { spent += worst; if (invalid) break; continue; }
    const actual = envelope?.model;
    if (modelName(actual) && actual !== m.key && !avoid.includes(identity(actual))) {
      m.aliases.add(identity(actual));
      let answer;
      try { answer = request.parse(JSON.parse(envelope.choices[0].message.content)); } catch {}
      if (answer) return { ...answer, model: actual, ...(work !== 'rerank' && { cost_usd: usd(spent) }) };
    }
    if (work === 'classify') {
      if (invalid) break;
      invalid = true;
    }
  }
  const code = blocked ? 'budget' : attempted ? 'provider' : 'no_model';
  return { decision: 'unavailable', code, message: errorText[code], cost_usd: usd(spent) };
}
