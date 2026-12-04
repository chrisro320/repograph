import assert from 'node:assert/strict';
import { createServer } from 'node:http';

const OVERVIEW = 'art-lab/buildings-v1/overview.jpg';
const PREVIEWS = 'art-lab/buildings-v1/previews/';
const BUILD_COMMAND = 'building/functional/command';
const ROUTER_MODEL = 'perplexity/pplx-decider-v1.3-20261112';
const OPENAI_MODEL = 'gpt-6-luna-mock';
const scenarios = {
  [OVERVIEW]: { router: 'building', confidence: 0.8 },
  [`${PREVIEWS}barracks-d1.jpg`]: { router: 'building/enemy' },
  [`${PREVIEWS}barracks-d2.jpg`]: { router: 'refusal', openai: 'building/functional/landmark', cost: 0.0003 },
  [`${PREVIEWS}barricade-d1.jpg`]: { router: 502, openai: 'building/functional/gates-obstacles' },
  [`${PREVIEWS}beacon-d1.jpg`]: { router: BUILD_COMMAND, confidence: 0.7 },
  [`${PREVIEWS}beacon-d2.jpg`]: { router: 'invalid-category', openai: 'building/functional/landmark' },
  [`${PREVIEWS}blight-forge-d1.jpg`]: { router: 'building/functional/crafting', retry: 429 },
  [`${PREVIEWS}blight-forge-d2.jpg`]: { router: 'unclear' },
  [`${PREVIEWS}gatehouse-d1.jpg`]: { router: 'refusal', openai: 'refusal' },
};
const stats = { normal: { openrouter: [], openai: [] }, disable: { openrouter: [], openai: [] }, invalid: 0 };
const port = Number(process.argv[2] ?? 7912);

function json(response, status, value, headers = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  response.end(JSON.stringify(value));
}

function evidence(evidenceText, dataUrl) {
  assert.ok(evidenceText.startsWith('素材：'));
  const { path, name } = JSON.parse(evidenceText.slice('素材：'.length));
  assert.equal(evidenceText, `素材：${JSON.stringify({ path, name })}`);
  assert.equal(path.split('/').at(-1), name);
  const data = /^data:image\/(jpeg|webp|png);base64,(.+)$/.exec(dataUrl);
  assert.ok(data);
  const image = Buffer.from(data[2], 'base64');
  if (data[1] === 'jpeg') assert.deepEqual([...image.subarray(0, 3)], [255, 216, 255]);
  if (data[1] === 'webp') assert.equal(image.toString('ascii', 8, 12), 'WEBP');
  if (data[1] === 'png') assert.equal(image.toString('ascii', 1, 4), 'PNG');
  return path;
}

function requestParts(payload, router) {
  if (router) {
    assert.equal(payload.model, 'perplexity/pplx-decider-v1.3:free');
    assert.equal(payload.state.length, 3);
    const [common, text, part] = payload.state;
    assert.equal(part.type, 'image_url');
    assert.deepEqual(Object.keys(payload.questions), ['category']);
    const question = payload.questions.category;
    assert.equal(question.type, 'choice');
    assert.ok(question.instructions);
    return { common, path: evidence(text, part.image_url.url), choices: new Map(Object.entries(question.criteria)) };
  }
  assert.match(payload.model, /^gpt-6-luna(?:-reconfigured)?$/);
  assert.deepEqual(payload.prompt_cache_options, { mode: 'explicit' });
  assert.equal(payload.input.length, 1);
  const [{ role, content }] = payload.input;
  assert.equal(role, 'user');
  assert.equal(content.length, 3);
  assert.equal(content[0].type, 'input_text');
  assert.deepEqual(content[0].prompt_cache_breakpoint, { mode: 'explicit' });
  assert.equal(content[1].type, 'input_text');
  assert.equal(content[2].type, 'input_image');
  assert.equal(payload.questions.length, 1);
  const [question] = payload.questions;
  assert.equal(question.name, 'category');
  assert.equal(question.type, 'choice');
  assert.ok(question.instructions);
  return { common: content[0].text, path: evidence(content[1].text, content[2].image_url),
    choices: new Map(question.choices.map(({ value, description }) => [value, description])) };
}

createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/stats') {
    json(response, 200, stats);
    return;
  }
  const route = /^(\/disable)?\/(api\/alpha|v1)\/decisions$/.exec(request.url);
  if (request.method !== 'POST' || !route) {
    json(response, 404, { error: 'not found' });
    return;
  }
  const received = performance.now();
  try {
    const router = route[2] === 'api/alpha';
    assert.equal(request.headers.authorization, router ? 'Bearer sk-or-local-mock' : 'Bearer sk-local-mock');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    const { common, path, choices } = requestParts(payload, router);
    assert.match(common, /^你要獨立判斷單一素材的主類別/);
    assert.equal(choices.size, 47);
    assert.match(choices.get(BUILD_COMMAND), /^建築 › 功能建築 › 基地指揮與領地 — /);
    assert.ok(choices.has('unclear'));

    const disabled = Boolean(route[1]);
    const calls = stats[disabled ? 'disable' : 'normal'][router ? 'openrouter' : 'openai'];
    const scenario = scenarios[path] ?? {};
    const choice = (router ? scenario.router : scenario.openai) ?? 'unclear';
    const http = router ? disabled ? 404 : typeof choice === 'number' ? choice
      : scenario.retry && !calls.some(previous => previous.path === path) ? scenario.retry : 200 : 200;
    calls.push({ path, http, at: received, model: payload.model });
    if (http !== 200) {
      json(response, http, { error: { code: http, message: 'mock failure' } }, http === 429 ? { 'Retry-After': '1' } : {});
      return;
    }
    const alternatives = ['props', 'ui', 'texture'];
    const probabilities = Object.fromEntries([...choices.keys()].map(id => [id,
      id === choice ? 0.95 : id === alternatives[0] ? 0.01 : id === alternatives[1] ? 0.03 : id === alternatives[2] ? 0.01 : 0]));
    const confidence = scenario.confidence ?? 0.93;
    const answer = choice === 'refusal' ? { type: 'refusal' } : { type: 'choice', choice, confidence };
    if (router) {
      if (choice !== 'refusal') answer.probabilities = probabilities;
      json(response, 200, { model: ROUTER_MODEL, provider: 'Perplexity', answers: { category: answer },
        usage: { input_tokens: 2396, output_tokens: 1, cost: 0 } });
    } else {
      if (choice !== 'refusal') answer.probabilities = Object.entries(probabilities).map(([value, probability]) => ({ value, probability }));
      json(response, 200, { model: OPENAI_MODEL, answers: [{ name: 'category', ...answer }], usage: {
        input_tokens: 2000, input_tokens_details: { cached_tokens: 1024, cache_write_tokens: 0 },
        output_tokens: 0, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2000,
        ...(scenario.cost === undefined ? {} : { cost: scenario.cost }),
      } });
    }
  } catch (error) {
    stats.invalid++;
    console.error(`無效的 mock 請求：${error.code ?? error.name}`);
    json(response, 400, { error: { code: 400, message: 'invalid request' } });
  }
}).listen(port, '127.0.0.1', () => console.log(`Decisions mock：http://127.0.0.1:${port}`));
