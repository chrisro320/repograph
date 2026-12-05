import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api as http } from '../src/api/fetch';
import { api as snapshot } from '../src/api/mock';

test('moves carry the displayed revision and exact directory id; conflicts keep the server explanation', async t => {
  const input = { type: 'visits', id: 'field/海岸 & 六月', group: 'filed' };
  const receipt = { revision: 'next', item: { id: 'records/海岸 & 六月' } };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/unit/move');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(String(init.body)), input);
    const match = new Headers(init.headers).get('If-Match');
    assert.ok(match === 'observed' || match === 'outdated');
    return match === 'observed' ? Response.json(receipt)
      : Response.json({ error: { code: 'conflict', message: '目的地已有同名項目' } }, { status: 409 });
  });
  assert.deepEqual(await http.moveUnit(input, 'observed'), receipt);
  await assert.rejects(http.moveUnit(input, 'outdated'), { status: 409, message: '目的地已有同名項目' });
});

test('an immutable unit snapshot offers no drop targets and never claims it moved a directory', async () => {
  const { types } = await snapshot.units();
  assert.ok(types.every(type => type.groups.every(group => !group.accepts_moves)));
  const [unit] = types.flatMap(type => type.groups.flatMap(group => group.units));
  const { catalog_revision } = await snapshot.meta();
  assert.ok(unit && catalog_revision);
  await assert.rejects(snapshot.moveUnit({ type: unit.type, id: unit.id, group: unit.group }, catalog_revision),
    { code: 'bad_request', message: '這一組未設定搬移規則' });
  assert.deepEqual((await snapshot.units()).types, types);
});
