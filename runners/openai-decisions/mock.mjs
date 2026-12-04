import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

const OVERVIEW = 'art-lab/buildings-v1/overview.jpg';
const PREVIEWS = 'art-lab/buildings-v1/previews/';
const scenarios = {
  [OVERVIEW]: { choice: 'building', confidence: 0.8 },
  [`${PREVIEWS}barracks-d1.jpg`]: { choice: 'building/functional/command' },
  [`${PREVIEWS}barracks-d2.jpg`]: { choice: 'building/enemy' },
  [`${PREVIEWS}barricade-d1.jpg`]: { refusal: true },
  [`${PREVIEWS}beacon-d1.jpg`]: { choice: 'building/functional/command', confidence: 0.7 },
  [`${PREVIEWS}beacon-d2.jpg`]: { choice: 'building/functional/landmark' },
  [`${PREVIEWS}blight-forge-d1.jpg`]: { choice: 'building/functional/crafting', retry: 429 },
  [`${PREVIEWS}blight-forge-d2.jpg`]: { choice: 'building/functional/service', retry: 503 },
  [`${PREVIEWS}gatehouse-d1.jpg`]: { choice: 'unclear' },
  [`${PREVIEWS}gatehouse-d2.jpg`]: { choice: 'building/functional/gates-obstacles', delay: 1000 },
};
const attempts = Object.create(null);
const retries = { 429: 0, 503: 0 };
let successful = 0;
let invalid = 0;
let shared;
const port = Number(process.argv[2] ?? 7912);

function json(response, status, value, headers = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  response.end(JSON.stringify(value));
}

createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/stats') {
    json(response, 200, { attempts, retries, successful, invalid });
    return;
  }
  if (request.method !== 'POST' || request.url !== '/v1/decisions') {
    json(response, 404, { error: 'not found' });
    return;
  }
  try {
    assert.equal(request.headers.authorization, 'Bearer sk-local-mock');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(payload.model, 'gpt-6-luna');
    assert.deepEqual(payload.prompt_cache_options, { mode: 'explicit' });
    assert.equal(payload.input.length, 1);
    const [{ role, content }] = payload.input;
    assert.equal(role, 'user');
    assert.equal(content.length, 3);
    assert.equal(content[0].type, 'input_text');
    assert.deepEqual(content[0].prompt_cache_breakpoint, { mode: 'explicit' });
    assert.ok(content[0].text.length);
    shared ??= content[0].text;
    assert.equal(content[0].text, shared);
    assert.equal(content[1].type, 'input_text');
    assert.ok(content[1].text.startsWith('素材：'));
    const { path, name } = JSON.parse(content[1].text.slice('素材：'.length));
    assert.deepEqual(content[1], { type: 'input_text', text: `素材：${JSON.stringify({ path, name })}` });
    assert.equal(path.split('/').at(-1), name);
    assert.equal(content[2].type, 'input_image');
    const data = /^data:image\/(jpeg|webp|png);base64,(.+)$/.exec(content[2].image_url);
    assert.ok(data);
    const image = Buffer.from(data[2], 'base64');
    if (data[1] === 'jpeg') assert.deepEqual([...image.subarray(0, 3)], [255, 216, 255]);
    if (data[1] === 'webp') assert.equal(image.toString('ascii', 8, 12), 'WEBP');
    if (data[1] === 'png') assert.equal(image.toString('ascii', 1, 4), 'PNG');
    assert.equal(payload.questions.length, 1);
    const [question] = payload.questions;
    assert.equal(question.name, 'category');
    assert.equal(question.type, 'choice');
    assert.ok(question.instructions.length);
    assert.equal(question.choices.length, 47);
    const choices = new Map(question.choices.map(({ value, description }) => [value, description]));
    assert.equal(choices.size, 47);
    assert.match(choices.get('building/functional/command'), /^建築 › 功能建築 › 基地指揮與領地 — /);
    assert.ok(choices.has('unclear'));

    const scenario = scenarios[path] ?? { choice: 'unclear' };
    attempts[path] = (attempts[path] ?? 0) + 1;
    if (attempts[path] === 1 && scenario.retry) {
      retries[scenario.retry]++;
      json(response, scenario.retry, { error: 'mock retry' }, { 'Retry-After': 1 });
      return;
    }
    if (scenario.delay) await sleep(scenario.delay);
    const { choice, confidence = 0.93 } = scenario;
    assert.ok(scenario.refusal || choices.has(choice));
    const alternatives = ['props', 'ui', 'texture'].filter(id => id !== choice);
    const answer = scenario.refusal ? { type: 'refusal', name: 'category' } : {
      type: 'choice', name: 'category', choice, confidence,
      probabilities: [
        { value: alternatives[0], probability: 0.01 },
        { value: choice, probability: 0.95 },
        { value: alternatives[1], probability: 0.03 },
        { value: alternatives[2], probability: 0.01 },
        ...[...choices.keys()].filter(id => id !== choice && !alternatives.includes(id)).map(value => ({ value, probability: 0 })),
      ],
    };
    successful++;
    json(response, 200, {
      model: 'gpt-6-luna', answers: [answer],
      usage: {
        input_tokens: 2000, input_tokens_details: { cached_tokens: successful === 1 ? 0 : 1024, cache_write_tokens: successful === 1 ? 1024 : 0 },
        output_tokens: 0, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2000,
      },
    });
  } catch (error) {
    invalid++;
    console.error(`無效的 mock 請求：${error.code ?? error.name}`);
    json(response, 400, { error: 'invalid request' });
  }
}).listen(port, '127.0.0.1', () => console.log(`Decisions mock：http://127.0.0.1:${port}`));
