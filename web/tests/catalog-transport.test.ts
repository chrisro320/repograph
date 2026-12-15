import assert from 'node:assert/strict';
import test from 'node:test';
import { api } from '../src/api/fetch';
import { RequestError } from '../src/api/client';

test('PATCH sends the loaded revision and only the edited fields; URL encoding preserves literal path characters', async t => {
  const calls: Array<{url: string; init: RequestInit}> = [];
  const path = 'docs/art/縮圖 #2?.jpg';
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({url, init});
    return Response.json({revision:'new',item:{status:'approved'}});
  });
  const result = await api.patchAsset(path, {status:'approved'}, 'previous');
  assert.equal(result.revision, 'new');
  assert.equal(calls.length, 1);
  const request = calls[0], url = new URL(request.url, 'http://localhost');
  assert.equal(url.pathname, '/api/catalog/asset');
  assert.equal(url.searchParams.get('path'), path);
  assert.equal(request.init.method, 'PATCH');
  const headers = new Headers(request.init.headers);
  assert.equal(headers.get('If-Match'), 'previous');
  assert.equal(headers.get('Content-Type'), 'application/json');
  assert.deepEqual(JSON.parse(String(request.init.body)), {status:'approved'});
});

test('asset rename sends its filename and revision once', async t => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json({ revision: 'new', item: { path: 'art/new.png', broken_refs: 2 } });
  });
  const input = { path: 'art/old.png', name: 'new' };
  const result = await api.renameAsset(input, 'previous');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/assets/rename');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(new Headers(calls[0].init.headers).get('If-Match'), 'previous');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), input);
  assert.deepEqual(result.item, { path: 'art/new.png', broken_refs: 2 });
});

test('server conflict is exposed without replaying a catalog write against a newer revision', async t => {
  const http = t.mock.method(globalThis, 'fetch', async () => Response.json({error:{code:'conflict',message:'revision OLD is stale'}}, {status:409}));
  await assert.rejects(api.addPlan({title:'渡口概念圖', target_path:'art/ford.jpg'}, 'OLD'), err => err instanceof RequestError && err.status === 409 && err.code === 'conflict');
  assert.equal(http.mock.callCount(), 1);
});

test('classification requests preserve exact tag filters, unit ids, and revisioned suggestion paths', async t => {
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url: new URL(url, 'http://localhost'), init });
    return Response.json({});
  });
  await api.assets({ tag: ['equipment', 'pickable'], category: ['props'], suggestion: 'building/tower', suggested: true });
  await api.unit('work', 'project/進行中 #4');
  await api.patchDoc('docs/phase.md', { maturity: 'discussing' }, 'r1');
  await api.acceptSuggestions(['art/1.png', 'docs/phase.md'], 'r2');
  await api.dismissSuggestions(['art/1.png'], 'r3');
  assert.deepEqual(calls.map(({ url }) => url.pathname), ['/api/assets', '/api/unit', '/api/catalog/doc', '/api/suggestions/accept', '/api/suggestions/dismiss']);
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { tag: 'equipment,pickable', category: 'props', suggestion: 'building/tower', suggested: '1' });
  assert.deepEqual(Object.fromEntries(calls[1].url.searchParams), { type: 'work', id: 'project/進行中 #4' });
  assert.deepEqual(calls.slice(2).map(({ init }) => [init.method, new Headers(init.headers).get('If-Match'), JSON.parse(String(init.body))]),
    [['PATCH', 'r1', { maturity: 'discussing' }], ['POST', 'r2', { paths: ['art/1.png', 'docs/phase.md'] }], ['POST', 'r3', { paths: ['art/1.png'] }]]);
});
