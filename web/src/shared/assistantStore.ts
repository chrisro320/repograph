import { useSyncExternalStore } from 'react';
import type { AssistantEvent, AssistantLink, AssistantPlugin, AssistantTurnInput, ChangePlan } from '@contract';
import { api, RequestError } from '../api';
import { errorMessage } from '../api/hooks';

export interface Message {
  id: number;
  role: 'user' | 'assistant' | 'note';
  text: string;
  paths: string[];
  links: AssistantLink[];
  proposals: ChangePlan[];
  error: string;
  cancelled: boolean;
  streaming: boolean;
}

export interface AssistantState {
  assistants: AssistantPlugin[];
  plugin: string;
  open: boolean;
  opened: number;
  messages: Message[];
  busy: boolean;
  stopping: boolean;
  status: string;
  attached: string[];
}

interface Turn { controller: AbortController; reply: number; session: string | null; ended: boolean }

const forgotten = '助理重新啟動了，之前的對話它已經不記得。';
const listeners = new Set<() => void>();
let state: AssistantState = { assistants: [], plugin: '', open: false, opened: 0, messages: [], busy: false, stopping: false, status: '', attached: [] };
let session: { id: string; plugin: string } | null = null;
let turn: Turn | null = null;
let forgot = false;
let nextId = 1;

function set(patch: Partial<AssistantState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function update(id: number, change: (message: Message) => Partial<Message>) {
  set({ messages: state.messages.map(message => message.id === id ? { ...message, ...change(message) } : message) });
}

function message(role: Message['role'], text: string, extra: Partial<Message> = {}): Message {
  return { id: nextId++, role, text, paths: [], links: [], proposals: [], error: '', cancelled: false, streaming: false, ...extra };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const snapshot = () => state;

export function useAssistant() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

function endTurn() {
  const current = turn;
  if (!current) return;
  turn = null;
  current.controller.abort();
  update(current.reply, () => ({ streaming: false, cancelled: true }));
  set({ busy: false, stopping: false, status: '' });
}

function endSession() {
  endTurn();
  const old = session;
  session = null;
  forgot = false;
  if (old) void api.closeAssistant(old.id).catch(() => undefined);
}

export function resetConversation() {
  endSession();
  for (const plan of state.messages.flatMap(item => item.proposals)) {
    if (plan.plan_id) void api.discardPlan(plan.plan_id).catch(() => undefined);
  }
  set({ messages: [], status: '', attached: [] });
}

export function configure(assistants: AssistantPlugin[]) {
  const key = (list: AssistantPlugin[]) => list.map(item => `${item.plugin}\n${item.revision}\n${item.label}`).join('\n\n');
  if (key(assistants) === key(state.assistants)) return;
  const plugin = assistants.some(item => item.plugin === state.plugin) ? state.plugin : assistants[0]?.plugin ?? '';
  if (plugin !== state.plugin) endSession();
  set({ assistants, plugin, open: state.open && assistants.length > 0 });
}

export function choose(plugin: string) {
  if (plugin === state.plugin || !state.assistants.some(item => item.plugin === plugin)) return;
  resetConversation();
  set({ plugin });
}

export function openAssistant(paths: string[] = []) {
  if (!state.assistants.length) return;
  set({ open: true, opened: state.opened + 1, attached: [...new Set([...state.attached, ...paths])] });
}

export function closeAssistant() {
  if (state.open) set({ open: false });
}

export function toggleAssistant() {
  if (state.open) closeAssistant();
  else openAssistant();
}

export function detach(path: string) {
  set({ attached: state.attached.filter(item => item !== path) });
}

function receive(current: Turn, event: AssistantEvent) {
  if (turn !== current) return;
  const reply = current.reply;
  switch (event.event) {
    case 'text_delta': update(reply, item => ({ text: item.text + event.data.text })); break;
    case 'status': set({ status: event.data.text }); break;
    case 'evidence_links': update(reply, item => ({
      links: [...item.links, ...event.data.links.filter(link => !item.links.some(seen => seen.path === link.path && seen.line === link.line))],
    })); break;
    case 'proposal': update(reply, item => ({ proposals: [...item.proposals, event.data] })); break;
    case 'turn_done': current.ended = true; update(reply, () => ({ cancelled: event.data.cancelled })); break;
    case 'error':
      if (event.data.session_closed) { session = null; forgot = true; }
      current.ended = true;
      update(reply, item => ({ error: item.error || event.data.message }));
      break;
  }
}

async function ask(current: Turn, assistant: AssistantPlugin, question: number, input: AssistantTurnInput, retry: boolean): Promise<void> {
  if (!session || session.plugin !== assistant.plugin) {
    const opened = await api.openAssistant(assistant.plugin, { revision: assistant.revision });
    if (turn !== current) { void api.closeAssistant(opened.session_id).catch(() => undefined); return; }
    session = { id: opened.session_id, plugin: assistant.plugin };
    if (forgot) {
      forgot = false;
      const at = state.messages.findIndex(item => item.id === question);
      set({ messages: [...state.messages.slice(0, at), message('note', forgotten), ...state.messages.slice(at)] });
    }
  }
  current.session = session.id;
  try {
    await api.assistantTurn(session.id, input, event => receive(current, event), current.controller.signal);
  } catch (failure) {
    if (retry && failure instanceof RequestError && failure.status === 410 && turn === current) {
      session = null;
      forgot = true;
      current.session = null;
      return ask(current, assistant, question, input, false);
    }
    throw failure;
  }
}

export async function send(text: string, extra: string[] = []) {
  const body = text.trim();
  const assistant = state.assistants.find(item => item.plugin === state.plugin);
  if (!body || state.busy || !assistant) return false;
  const paths = [...new Set([...state.attached, ...extra])];
  const question = message('user', body, { paths });
  const reply = message('assistant', '', { streaming: true });
  const current: Turn = { controller: new AbortController(), reply: reply.id, session: null, ended: false };
  turn = current;
  set({ messages: [...state.messages, question, reply], attached: [], busy: true, stopping: false, status: '' });
  try {
    await ask(current, assistant, question.id, { text: body, paths }, true);
    if (turn === current && !current.ended) update(reply.id, () => ({ error: '連線中斷了，這段回答可能不完整。' }));
  } catch (failure) {
    if (turn === current) update(reply.id, () => current.controller.signal.aborted ? { cancelled: true } : { error: errorMessage(failure) });
  } finally {
    if (turn === current) {
      turn = null;
      update(reply.id, () => ({ streaming: false }));
      set({ busy: false, stopping: false, status: '' });
    }
  }
  return true;
}

export function stop() {
  const current = turn;
  if (!current || state.stopping) return;
  set({ stopping: true });
  if (!current.session) { current.controller.abort(); return; }
  api.cancelAssistant(current.session).catch(() => current.controller.abort());
}
