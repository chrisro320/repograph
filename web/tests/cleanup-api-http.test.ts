import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { BulkAssetPatch, CleanupPlan, TrashBatch } from '@contract';
import { api } from '../src/api/fetch';
import { errorMessage } from '../src/api/hooks';

const path = '草稿/a #1.png', sha256 = 'a'.repeat(64), id = 'tr-20261203-120000-abcd';
const batch: TrashBatch = { id, created_at: '2026-12-03T12:00:00Z', reason: '淘汰草稿', bytes: 9,
  items: [{ path, size: 9, sha256, git: 'tracked', sidecars: [`${path}.import`] }], restored: [] };
const plan: CleanupPlan = { items: [{ ...batch.items[0], kind: 'image', zone: null, role: null,
  risk: 'safe', reasons: [], notes: [], duplicates: [] }], bytes: 9, protected: 0 };

test('cleanup speaks the HTTP contract: methods, encoded paths, exact JSON, optional If-Match, statuses and aborts', { timeout: 5000 }, async t => {
  const trash = { batches: [batch], bytes: 9 };
  const patch: BulkAssetPatch = { paths: [path, 'used.png'], patch: { cleanup: 'to_clean' } };
  const bulk = { revision: 'updated', item: { updated: [path], rejected: [{ path: 'used.png', reasons: ['used'] }] } };
  const move = { items: [{ path, sha256 }], reason: batch.reason }, receipt = { batch, skipped: [] };
  const full = { batch_id: id }, partial = { batch_id: id, paths: [path] }, restored = { restored: [path], skipped: [] };
  const purge = { batch_id: id, confirm: id }, wrong = { ...purge, confirm: 'other' };
  const protectedMessage = '受保護：正式內容引用、審閱通過。';
  const error = (code: string, message: string) => ({ error: { code, message } });
  const replies: [number, unknown][] = [[200, plan], [200, trash], [200, bulk], [200, bulk],
    [409, error('conflict', 'current: updated')], [422, error('protected', protectedMessage)], [200, receipt],
    [403, error('read_only', 'cannot move files')], [200, restored], [200, restored],
    [400, error('bad_request', 'batch id does not match')], [200, { purged: id }]];
  const calls: unknown[][] = [];
  const lastRead = Promise.withResolvers<void>();
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const index = calls.length;
    calls.push([req.method, req.url, req.headers['content-type'], req.headers['if-match'], raw ? JSON.parse(raw) : undefined]);
    if (index === replies.length) { lastRead.resolve(); return; }
    const [status, body] = replies[index] ?? [500, error('internal', 'unexpected call')];
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close'); server.close(); server.closeAllConnections(); await closed;
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const nativeFetch = globalThis.fetch, signals: (AbortSignal | null | undefined)[] = [];
  // Supply the browser's relative-URL resolution; everything else crosses a real socket.
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    if (!init.method) signals.push(init.signal);
    return nativeFetch(new URL(url, origin), init);
  });
  const controller = new AbortController();
  assert.deepEqual(await api.cleanupPlan(controller.signal), plan);
  assert.deepEqual(await api.trash(controller.signal), trash);
  assert.deepEqual(await api.patchAssets(patch, 'before'), bulk);
  assert.deepEqual(await api.patchAssets(patch), bulk);
  await assert.rejects(api.patchAssets(patch, 'stale'), { status: 409, code: 'conflict', message: 'current: updated' });
  await assert.rejects(api.patchAsset(path, patch.patch, 'updated'), err => {
    assert.match(String(err), /受保護/);
    assert.equal(errorMessage(err), protectedMessage);
    assert.ok(err && typeof err === 'object' && 'status' in err && err.status === 422 && 'code' in err && err.code === 'protected');
    return true;
  });
  assert.deepEqual(await api.applyCleanup(move), receipt);
  await assert.rejects(api.applyCleanup(move), { status: 403, code: 'read_only' });
  assert.deepEqual(await api.restoreTrash(full), restored);
  assert.deepEqual(await api.restoreTrash(partial), restored);
  await assert.rejects(api.purgeTrash(wrong), { status: 400, code: 'bad_request' });
  assert.deepEqual(await api.purgeTrash(purge), { purged: id });
  const cancelled = api.trash(controller.signal);
  await lastRead.promise;
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.deepEqual(signals, Array(3).fill(controller.signal));
  const get = (endpoint: string) => ['GET', `/api/${endpoint}`, undefined, undefined, undefined];
  const write = (method: string, endpoint: string, body: object, revision?: string) =>
    [method, `/api/${endpoint}`, 'application/json', revision, body];
  assert.deepEqual(calls, [get('cleanup/plan'), get('trash'), write('PATCH', 'catalog/assets', patch, 'before'),
    write('PATCH', 'catalog/assets', patch), write('PATCH', 'catalog/assets', patch, 'stale'),
    write('PATCH', `catalog/asset?${new URLSearchParams({ path })}`, patch.patch, 'updated'),
    write('POST', 'cleanup/apply', move), write('POST', 'cleanup/apply', move), write('POST', 'trash/restore', full),
    write('POST', 'trash/restore', partial), write('POST', 'trash/purge', wrong), write('POST', 'trash/purge', purge), get('trash')]);
});
