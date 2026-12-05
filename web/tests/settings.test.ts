import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JudgeModel, JudgeToolConfig, JudgeToolUpdate } from '@contract';
import { api, judgeTools } from '../src/api/fetch';
import { api as demoApi, judgeTools as demo } from '../src/api/mock';
import { availableModels, changeOrder, moveModel, readUndo, rememberUndo, sameOrder } from '../src/features/settings/order';

const models: JudgeModel[] = ['one', 'two', 'three', 'four'].map((id, i) => ({ id, label: `圖像 ${i + 1}`, api: 'local', is_free: i < 2, modalities: ['image'], note: null }));
test('moving a row repeatedly or dropping on a distant row preserves identity and the primary position', () => {
  const saved = ['one', 'two', 'three', 'four'];
  let draft = moveModel(saved, 'four', 0);
  assert.deepEqual(draft, ['four', 'one', 'two', 'three']);
  for (let n = 0; n < 6; n++) draft = moveModel(draft, 'four', draft.indexOf('four') + 1);
  assert.deepEqual(draft, saved);
  assert.equal(moveModel(saved, 'one', -1), saved);
  assert.equal(moveModel(saved, 'missing', 1), saved);
  assert.equal(sameOrder(saved, draft), true);
});
test('the model menu searches provider, name, ID and price without offering selected rows again', () => {
  const ids = (q: string) => availableModels(models, ['one'], q).map(m => m.id);
  assert.deepEqual(ids('免費'), ['two']); assert.deepEqual(ids('付費'), ['three', 'four']);
  assert.deepEqual(ids(' ONE '), []); assert.deepEqual(ids('LoCaL'), ['two', 'three', 'four']);
  assert.deepEqual(ids('圖像 3'), ['three']);
});
test('save and undo send only the ordered IDs and the expected saved order, not the key status', async t => {
  let stored: JudgeToolConfig = { model_order: ['one', 'two'], key_status: 'missing' };
  const calls: JudgeToolUpdate[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    assert.equal(url, '/api/tools/art/config');
    if (init?.method === 'PUT') {
      assert.equal(new Headers(init.headers).get('Content-Type'), 'application/json');
      const update = JSON.parse(String(init.body));
      assert.deepEqual(Object.keys(update).sort(), ['expected_order', 'model_order']);
      assert.deepEqual(update.expected_order, stored.model_order); calls.push(update);
      stored = { ...stored, model_order: update.model_order };
    }
    return Response.json(stored);
  });
  const before = await api.judgeConfig('art');
  const result = await judgeTools.save('art', changeOrder(before, moveModel(before.model_order, 'two', 0)));
  assert.deepEqual((await api.judgeConfig('art')).model_order, ['two', 'one']);
  await judgeTools.save('art', changeOrder(result, before.model_order));
  assert.deepEqual(await api.judgeConfig('art'), before);
  assert.deepEqual(calls, [{ model_order: ['two', 'one'], expected_order: ['one', 'two'] }, { model_order: ['one', 'two'], expected_order: ['two', 'one'] }]);
});

test('returning to settings restores undo for that tool and only its last saved order', t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key),
  } });
  t.after(() => { if (old) Object.defineProperty(globalThis, 'sessionStorage', old); else Reflect.deleteProperty(globalThis, 'sessionStorage'); });
  rememberUndo('one', ['a'], ['b', 'a']);
  assert.deepEqual(readUndo('one', ['b', 'a']), ['a']);
  assert.equal(readUndo('other', ['b', 'a']), null); assert.equal(readUndo('one', ['b']), null);
  rememberUndo('one', null, ['a']); assert.equal(readUndo('one', ['b', 'a']), null);
});

test('the demo cannot read or change a real local tool, even with a guessed ID', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('demo must not contact the server'));
  assert.deepEqual((await demoApi.judgeTools()).tools, []);
  await assert.rejects(demoApi.judgeConfig('local'));
  await assert.rejects(demo.save('local', { model_order: ['a'], expected_order: ['b'] }));
  await assert.rejects(demo.test('local'));
});
