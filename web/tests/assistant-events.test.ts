import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readEvents, takeEvents } from '../src/api/events';

test('takeEvents keeps an unfinished block and skips keep-alive comments', () => {
  const { events, rest } = takeEvents(': keep-alive\n\nevent: text_delta\ndata: {"text":"你好"}\n\nevent: turn_done\ndata: {"cancel');
  assert.deepEqual(events, [{ event: 'text_delta', data: { text: '你好' } }]);
  assert.equal(rest, 'event: turn_done\ndata: {"cancel');
});

test('readEvents reassembles events split across arbitrary byte chunks', async () => {
  const wire = new TextEncoder().encode('event: status\ndata: {"text":"讀取 a.md"}\n\nevent: proposal\ndata: {"plan_id":"p","label":"助理的修改","summary":"s","skipped":0,"files":[]}\n\nevent: turn_done\ndata: {"cancelled":false}\n\n');
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < wire.length; at += 7) controller.enqueue(wire.slice(at, at + 7));
      controller.close();
    },
  });
  const seen: string[] = [];
  await readEvents(body, event => seen.push(event.event === 'status' ? event.data.text : event.event));
  assert.deepEqual(seen, ['讀取 a.md', 'proposal', 'turn_done']);
});
