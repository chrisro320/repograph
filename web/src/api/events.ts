import type { AssistantEvent } from '@contract';

export function takeEvents(buffer: string): { events: AssistantEvent[]; rest: string } {
  const blocks = buffer.split('\n\n');
  const rest = blocks.pop() ?? '';
  const events: AssistantEvent[] = [];
  for (const block of blocks) {
    let name = '';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) name = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (name && data.length) events.push({ event: name, data: JSON.parse(data.join('\n')) } as AssistantEvent);
  }
  return { events, rest };
}

export async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (event: AssistantEvent) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    const { events, rest } = takeEvents(buffer + (done ? decoder.decode() : decoder.decode(value, { stream: true })));
    buffer = rest;
    for (const event of events) onEvent(event);
    if (done) return;
  }
}
