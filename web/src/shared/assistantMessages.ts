import { t } from '../i18n';
import type { AssistantEvent, AssistantLink, AssistantRecord, ChangePlan } from '@contract';

export interface Message {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  paths: string[];
  images: string[];
  links: AssistantLink[];
  proposals: ChangePlan[];
  error: string;
  cancelled: boolean;
  incomplete: boolean;
  streaming: boolean;
}

export const unfinished = t.shared.assistantMessages.answerIncomplete;

let nextId = 1;

export function message(role: Message['role'], text: string, extra: Partial<Message> = {}): Message {
  return { id: nextId++, role, text, paths: [], images: [], links: [], proposals: [], error: '', cancelled: false, incomplete: false, streaming: false, ...extra };
}

export function fromRecords(records: AssistantRecord[], image: (name: string) => string): Message[] {
  const messages: Message[] = [];
  records.forEach((record, at) => {
    if (record.role === 'user') {
      messages.push(message('user', record.text, { paths: record.paths, images: record.images.map(image) }));
      if (records[at + 1]?.role !== 'assistant') messages.push(message('assistant', '', { error: unfinished }));
    } else {
      messages.push(message('assistant', record.text, {
        links: record.links, proposals: record.proposals, error: record.error ?? '', cancelled: record.cancelled, incomplete: record.incomplete,
      }));
    }
  });
  return messages;
}

function unmatched(text: string, mark: string, count: number) {
  if (count % 2 === 0) return text;
  return text.endsWith(mark) ? text.slice(0, -mark.length) : text + mark;
}

export function streamingMarkdown(text: string) {
  if ((text.match(/^ {0,3}```/gm)?.length ?? 0) % 2) return `${text}\n\`\`\``;
  const prose = text.replace(/^ {0,3}```[\s\S]*?^ {0,3}```/gm, '');
  const ticks = prose.match(/`/g)?.length ?? 0;
  if (ticks % 2) return unmatched(text, '`', ticks);
  return unmatched(text, '**', prose.replace(/`[^`]*`/g, '').match(/\*\*/g)?.length ?? 0);
}

export function applyEvent(reply: Message, event: AssistantEvent): Partial<Message> | null {
  switch (event.event) {
    case 'text_delta': return { text: reply.text + event.data.text };
    case 'text_rewind': return event.data.length < reply.text.length ? { text: reply.text.slice(0, event.data.length) } : null;
    case 'evidence_links': {
      const links = [...reply.links];
      for (const link of event.data.links) if (!links.some(seen => seen.path === link.path && seen.line === link.line)) links.push(link);
      return { links };
    }
    case 'proposal': return { proposals: [...reply.proposals, event.data] };
    case 'turn_done': return { cancelled: event.data.cancelled, incomplete: event.data.incomplete };
    case 'error': return { error: reply.error || event.data.message };
    case 'status': return null;
  }
}
