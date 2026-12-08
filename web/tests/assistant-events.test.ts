import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type { AssistantRecord } from '@contract';
import { readEvents, StreamStalled, takeEvents } from '../src/api/events';
import { applyEvent, fromRecords, message, streamingMarkdown, unfinished } from '../src/shared/assistantMessages';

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

const flush = () => new Promise(resolve => setImmediate(resolve));

test('readEvents delivers what arrived and then fails as stalled when the server goes silent', async t => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode('event: text_delta\ndata: {"text":"半"}\n\n')); },
    cancel() { cancelled = true; },
  });
  const seen: string[] = [];
  const reading = readEvents(body, event => seen.push(event.event), 40);
  await flush();
  mock.timers.tick(40);
  await assert.rejects(reading, StreamStalled);
  assert.deepEqual(seen, ['text_delta']);
  assert.equal(cancelled, true);
});

test('keep-alive comments reset the stall timer so a slow but live answer is not cut off', async t => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const wire = new TextEncoder();
  let feed!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { feed = controller; } });
  const seen: string[] = [];
  const reading = readEvents(body, event => seen.push(event.event), 60);
  for (let n = 0; n < 4; n++) {
    await flush();
    mock.timers.tick(50);
    feed.enqueue(wire.encode(': keep-alive\n\n'));
  }
  await flush();
  feed.enqueue(wire.encode('event: turn_done\ndata: {"cancelled":false,"incomplete":false}\n\n'));
  feed.close();
  await reading;
  assert.deepEqual(seen, ['turn_done']);
});

test('applying a retry rewind removes the partial attempt before the new answer streams', () => {
  let reply = message('assistant', '', { streaming: true });
  const events = [
    { event: 'text_delta', data: { text: '先看圖😀一半' } },
    { event: 'text_rewind', data: { length: 3 } },
    { event: 'text_delta', data: { text: '完整回答' } },
    { event: 'evidence_links', data: { links: [{ path: 'a.png' }, { path: 'a.png' }] } },
    { event: 'turn_done', data: { cancelled: false, incomplete: true } },
    { event: 'error', data: { code: 'x', message: '第一個錯誤', session_closed: false } },
    { event: 'error', data: { code: 'y', message: '第二個錯誤', session_closed: false } },
  ] as const;
  for (const event of events) reply = { ...reply, ...applyEvent(reply, event) };
  assert.equal(reply.text, '先看圖完整回答');
  assert.deepEqual(reply.links, [{ path: 'a.png' }]);
  assert.equal(reply.incomplete, true);
  assert.equal(reply.error, '第一個錯誤');
  assert.equal(applyEvent(reply, { event: 'text_rewind', data: { length: 99 } }), null);
});

test('history marks a question whose answer never arrived and resolves image names to URLs', () => {
  const records: AssistantRecord[] = [
    { role: 'user', text: '這張圖哪裡怪？', paths: ['art/a.psd'], images: ['1.png'], at: 1 },
    { role: 'assistant', text: '邊緣有鋸齒。', links: [{ path: 'art/a.psd' }], proposals: [], error: null, cancelled: false, incomplete: false, at: 2 },
    { role: 'user', text: '再看一次', paths: [], images: [], at: 3 },
  ];
  const messages = fromRecords(records, name => `/img/${name}`);
  assert.deepEqual(messages.map(item => [item.role, item.text, item.images, item.error]), [
    ['user', '這張圖哪裡怪？', ['/img/1.png'], ''],
    ['assistant', '邊緣有鋸齒。', [], ''],
    ['user', '再看一次', [], ''],
    ['assistant', '', [], unfinished],
  ]);
  assert.deepEqual(messages[0]!.paths, ['art/a.psd']);
});

test('a streaming answer renders half-arrived Markdown without showing raw markers', () => {
  assert.equal(streamingMarkdown('- **crate.tga 上的文'), '- **crate.tga 上的文**');
  assert.equal(streamingMarkdown('- **完成**\n- **'), '- **完成**\n- ');
  assert.equal(streamingMarkdown('檔名是 `texture_at'), '檔名是 `texture_at`');
  assert.equal(streamingMarkdown('檔名是 `'), '檔名是 ');
  assert.equal(streamingMarkdown('用 `a**b` 比對'), '用 `a**b` 比對');
  assert.equal(streamingMarkdown('範例：\n```js\nconst a = "**";'), '範例：\n```js\nconst a = "**";\n```');
  assert.equal(streamingMarkdown('```\n**\n```\n**粗'), '```\n**\n```\n**粗**');
});
