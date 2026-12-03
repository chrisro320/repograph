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

test('server conflict is exposed without replaying a catalog write against a newer revision', async t => {
  const http = t.mock.method(globalThis, 'fetch', async () => Response.json({error:{code:'conflict',message:'revision OLD is stale'}}, {status:409}));
  await assert.rejects(api.addPlan({title:'渡口概念圖', target_path:'art/ford.jpg'}, 'OLD'), err => err instanceof RequestError && err.status === 409 && err.code === 'conflict');
  assert.equal(http.mock.callCount(), 1);
});
