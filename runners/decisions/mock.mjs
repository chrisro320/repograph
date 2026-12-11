import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalog } from './cli-messages.mjs';

const mock = catalog['zh-TW'].mock;

export const linux = process.platform === 'linux';

export function serverEnvironment(home) {
  return {
    ...process.env,
    REPOGRAPH_LANG: 'zh-TW',
    REPOGRAPH_BUNDLED_EXTENSIONS: fileURLToPath(new URL('..', import.meta.url)),
    REPOGRAPH_NODE: process.execPath,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'roaming'),
    LOCALAPPDATA: join(home, 'local'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_CACHE_HOME: join(home, 'cache'),
  };
}

export function judgeSettingsDir(home) {
  const data = linux ? join(home, 'data') : process.platform === 'win32' ? join(home, 'roaming') : join(home, 'Library', 'Application Support');
  return join(data, 'repograph', 'plugins', 'settings', 'decisions', '.config', 'repograph');
}

export async function enableBundledJudge(origin, signal) {
  const plugins = await fetch(`${origin}/api/plugins`, { signal });
  assert.equal(plugins.status, 200);
  const bundle = (await plugins.json()).bundled.find(plugin => plugin.id === 'decisions');
  assert.ok(bundle, 'Decisions runner was not discovered in the bundled extension directory');
  const installed = await fetch(`${origin}/api/plugins`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: bundle.path }), signal,
  });
  const detail = await installed.json();
  assert.equal(installed.status, 201, JSON.stringify(detail));
  const enabled = await fetch(`${origin}/api/plugins/decisions/enabled`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, revision: detail.revision }), signal,
  });
  assert.equal(enabled.status, 200, await enabled.text());
}

const OVERVIEW = 'design/studies/overview.jpg';
const PREVIEWS = 'design/studies/previews/';
const STATION_CATEGORY = 'instrument/station/survey';
const ROUTER_MODEL = 'perplexity/pplx-decider-v1.3-20261112';
const OPENAI_MODEL = 'gpt-6-luna-mock';
const scenarios = {
  [OVERVIEW]: { router: 'instrument', confidence: 0.8 },
  [`${PREVIEWS}receiver-front.jpg`]: { router: 'instrument/receiver' },
  [`${PREVIEWS}receiver-side.jpg`]: { router: 'refusal', openai: 'instrument/marker', cost: 0.0003 },
  [`${PREVIEWS}tripod-study.jpg`]: { router: 502, openai: 'instrument/station' },
  [`${PREVIEWS}beacon-front.jpg`]: { router: STATION_CATEGORY, confidence: 0.7 },
  [`${PREVIEWS}beacon-side.jpg`]: { router: 'invalid-category', openai: 'instrument/marker' },
  'design/markers/waypoint-diamond.png': { router: 'instrument/marker/waypoint', retry: 429 },
  'design/studies/station-proof.png': { router: 'unclear' },
  'design/models/receiver-closed.jpg': { router: 'refusal', openai: 'refusal' },
};
const groupScenarios = {
  'cover-mark-preview.jpg': { router: 'illustration/key-art', subject: 'yes' },
  'cover-export-check.jpg': { router: 'illustration/key-art', subject: 'no' },
  'widget-receiver.png': { router: 'symbol/equipment', subject: 'yes', subjectConfidence: 0.6 },
  'beacon-front.jpg': { router: STATION_CATEGORY, openai: STATION_CATEGORY, subject: 'refusal' },
  'scale-toggle.png': { router: 'symbol/equipment', subject: 'yes', retry: 429 },
  'waypoint-ring.png': { router: 'instrument/marker/waypoint', subject: 'yes', subjectConfidence: 0.6 },
};
const stats = { normal: { openrouter: [], openai: [] }, disable: { openrouter: [], openai: [] }, invalid: 0 };
const port = Number(process.argv[2] ?? 7912);

function json(response, status, value, headers = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  response.end(JSON.stringify(value));
}

function verifyImage(dataUrl) {
  const data = /^data:image\/(jpeg|webp|png);base64,(.+)$/.exec(dataUrl);
  assert.ok(data);
  const image = Buffer.from(data[2], 'base64');
  if (data[1] === 'jpeg') assert.deepEqual([...image.subarray(0, 3)], [255, 216, 255]);
  if (data[1] === 'webp') assert.equal(image.toString('ascii', 8, 12), 'WEBP');
  if (data[1] === 'png') assert.equal(image.toString('ascii', 1, 4), 'PNG');
}

function evidence(text, images, questions) {
  for (const url of images) verifyImage(url);
  const category = questions.get('category');
  assert.ok(category);
  if (questions.has('basis')) {
    assert.equal(images.length, 1);
    assert.ok(text.startsWith(mock.asset));
    const { path, name } = JSON.parse(text.slice(mock.asset.length));
    assert.equal(text, `${mock.asset}${JSON.stringify({ path, name })}`);
    assert.equal(path.split('/').at(-1), name);
    return { path, category, basis: questions.get('basis') };
  }
  assert.equal(questions.size, 2);
  const subject = questions.get('same_subject');
  assert.deepEqual([...subject.keys()], ['yes', 'no']);
  const header = mock.setHeader.exec(text);
  assert.ok(header);
  assert.equal(images.length, Number(header[1]));
  const [line, more, extra] = text.slice(header[0].length).split('\n');
  assert.equal(extra, undefined);
  const members = JSON.parse(line);
  assert.ok(Array.isArray(members) && members.length >= images.length && members.length <= 40);
  if (more !== undefined) {
    assert.equal(members.length, 40);
    assert.match(more, mock.more);
  }
  assert.equal(new Set(members.map(member => member.path)).size, members.length);
  for (const { path, name, role, ...other } of members) {
    assert.deepEqual(other, {});
    assert.equal(path.split('/').at(-1), name);
    assert.ok(role === null || typeof role === 'string');
  }
  const previews = members.slice(0, images.length);
  assert.ok(previews.every(member => /\.(?:png|jpe?g|webp)$/i.test(member.name)));
  return { path: members[0].path, category, subject, previews, shown: members.length, more };
}

function requestParts(payload, router) {
  const questions = new Map();
  if (router) {
    assert.equal(payload.model, 'perplexity/pplx-decider-v1.3:free');
    const [common, text, ...parts] = payload.state;
    const images = parts.map(part => {
      assert.equal(part.type, 'image_url');
      return part.image_url.url;
    });
    for (const [name, question] of Object.entries(payload.questions)) {
      assert.equal(question.type, 'choice');
      assert.ok(question.instructions);
      questions.set(name, new Map(Object.entries(question.criteria)));
    }
    return { common, ...evidence(text, images, questions) };
  }
  assert.match(payload.model, /^gpt-6-luna(?:-reconfigured)?$/);
  assert.deepEqual(payload.prompt_cache_options, { mode: 'explicit' });
  assert.equal(payload.input.length, 1);
  const [{ role, content: [guidance, text, ...parts] }] = payload.input;
  assert.equal(role, 'user');
  assert.equal(guidance.type, 'input_text');
  assert.deepEqual(guidance.prompt_cache_breakpoint, { mode: 'explicit' });
  assert.equal(text.type, 'input_text');
  const images = parts.map(part => {
    assert.equal(part.type, 'input_image');
    return part.image_url;
  });
  for (const { name, type, instructions, choices } of payload.questions) {
    assert.equal(type, 'choice');
    assert.ok(instructions);
    questions.set(name, new Map(choices.map(({ value, description }) => [value, description])));
  }
  return { common: guidance.text, ...evidence(text.text, images, questions) };
}

function mockAnswer(type, name, choice, confidence, probabilities, router) {
  if (choice === 'refusal') return router ? { type: 'refusal' } : { name, type: 'refusal' };
  return { type, choice, confidence, ...(router ? { probabilities } : {
    name, probabilities: Object.entries(probabilities).map(([value, probability]) => ({ value, probability })),
  }) };
}

export function chatProvider(catalog, answer) {
  return createServer(async (request, response) => {
    if (request.url === '/api/v1/models') return json(response, 200, { data: catalog });
    try {
      assert.equal(request.method, 'POST');
      assert.ok(['/api/v1/chat/completions', '/v1/chat/completions'].includes(request.url));
      assert.equal(request.headers.authorization, 'Bearer sk-or-local-mock');
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks));
      for (const part of payload.messages[1].content) if (part.type === 'image_url') verifyImage(part.image_url.url);
      const { status = 200, model = payload.model, result, usage } = await answer(payload);
      json(response, status, { model, choices: [{ message: { content: JSON.stringify(result) } }], usage });
    } catch (error) { json(response, 400, { error: error.message }); }
  });
}
export function modelSourceProvider(routes, answer) {
  return createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const payload = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
      const route = routes[request.url];
      if (route) return json(response, 200, route(request, payload));
      const native = request.method === 'POST' && request.url === '/api/chat';
      if (!native && (request.method !== 'POST' || !request.url.endsWith('/chat/completions'))) return json(response, 404, {});
      const { status = 200, model = payload.model, result, usage } = await answer(request, payload);
      if (native) return json(response, status, { model, message: { role: 'assistant', content: JSON.stringify(result) }, prompt_eval_count: usage?.prompt_tokens, eval_count: usage?.completion_tokens, done: true });
      json(response, status, { model, choices: [{ message: { content: JSON.stringify(result) } }], usage });
    } catch { json(response, 400, {}); }
  });
}

export function mockCloud(origin, paths) {
  const source = `
    const routes = ${JSON.stringify(paths)};
    const fetch = globalThis.fetch;
    globalThis.fetch = (resource, options) => {
      const url = new URL(resource);
      if (routes[url.origin] === undefined) throw new Error(${JSON.stringify(mock.missingRoute)});
      return fetch(${JSON.stringify(origin)} + routes[url.origin] + url.pathname + url.search, options);
    };
  `;
  return ['--import', `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`];
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? '')) createServer(async (request, response) => {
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
    const { common, path, category, subject, basis, ...members } = requestParts(payload, router);
    assert.match(common, subject ? mock.setPrompt : mock.assetPrompt);
    assert.equal(category.size, 47);
    assert.match(category.get(STATION_CATEGORY), mock.category);
    assert.ok(category.has('unclear'));

    const disabled = Boolean(route[1]);
    const calls = stats[disabled ? 'disable' : 'normal'][router ? 'openrouter' : 'openai'];
    const scenario = subject ? groupScenarios[path.split('/').at(-1)] ?? {} : scenarios[path] ?? {};
    const choice = (router ? scenario.router : scenario.openai) ?? 'unclear';
    const http = router ? disabled ? 404 : typeof choice === 'number' ? choice
      : scenario.retry && !calls.some(previous => previous.path === path) ? scenario.retry : 200 : 200;
    calls.push({ path, http, at: received, model: payload.model, ...members });
    if (http !== 200) {
      json(response, http, { error: { code: http, message: 'mock failure' } }, http === 429 ? { 'Retry-After': '1' } : {});
      return;
    }
    const alternatives = ['props', 'ui', 'texture'];
    const probabilities = Object.fromEntries([...category.keys()].map(id => [id,
      id === choice ? 0.95 : id === alternatives[0] ? 0.01 : id === alternatives[1] ? 0.03 : id === alternatives[2] ? 0.01 : 0]));
    const confidence = scenario.confidence ?? 0.93;
    const answer = mockAnswer('choice', 'category', choice, confidence, probabilities, router);
    const subjectChoice = scenario.subject ?? 'yes';
    const subjectAnswer = subject && mockAnswer('choice', 'same_subject', subjectChoice, scenario.subjectConfidence ?? 0.93,
      { yes: subjectChoice === 'yes' ? 0.8 : 0.2, no: subjectChoice === 'no' ? 0.8 : 0.2 }, router);
    const basisAnswer = basis && mockAnswer('choice', 'basis', 'subject', 0.9, { subject: 1 }, router);
    if (router) {
      const answers = { category: answer, ...(subjectAnswer && { same_subject: subjectAnswer }), ...(basisAnswer && { basis: basisAnswer }) };
      json(response, 200, { model: ROUTER_MODEL, provider: 'Perplexity', answers,
        usage: { input_tokens: 2396, output_tokens: 1, cost: 0 } });
    } else {
      const answers = [answer, subjectAnswer ?? basisAnswer];
      json(response, 200, { model: OPENAI_MODEL, answers, usage: {
        input_tokens: 2000, input_tokens_details: { cached_tokens: 1024, cache_write_tokens: 0 },
        output_tokens: 0, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2000,
        ...(scenario.cost === undefined ? {} : { cost: scenario.cost }),
      } });
    }
  } catch (error) {
    stats.invalid++;
    console.error(mock.invalid(error.code ?? error.name));
    json(response, 400, { error: { code: 400, message: 'invalid request' } });
  }
}).listen(port, '127.0.0.1', () => console.log(`Decisions mock：http://127.0.0.1:${port}`));
