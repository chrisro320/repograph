import { t } from '../i18n';
import { useSyncExternalStore } from 'react';
import type { AssistantEvent, AssistantPlugin, AssistantTopic, AssistantTurnInput, ContextFocus } from '@contract';
import { api, RequestError, StreamStalled } from '../api';
import { errorMessage } from '../api/hooks';
import { appendFocus, focusKey } from './assistantFocus';
import { base64, decodeImage, imageLimit, isImage, prepareImage } from './assistantImages';
import type { Message } from './assistantMessages';
import { applyEvent, fromRecords, message } from './assistantMessages';

export type { Message } from './assistantMessages';

export interface PendingImage {
  id: number;
  url: string;
  blob: Blob;
}

export interface AssistantState {
  assistants: AssistantPlugin[];
  plugin: string;
  open: boolean;
  opened: number;
  topics: AssistantTopic[];
  topic: string | null;
  loading: boolean;
  messages: Message[];
  busy: boolean;
  stopping: boolean;
  status: string;
  since: number;
  attached: string[];
  galleryAttached: string[];
  focus: ContextFocus[];
  focusNames: Record<string, string>;
  images: PendingImage[];
  notice: string;
}

interface Turn { controller: AbortController; reply: number; session: string | null; ended: boolean; titled: boolean }

const listeners = new Set<() => void>();
let state: AssistantState = {
  assistants: [], plugin: '', open: false, opened: 0, topics: [], topic: null, loading: false, messages: [],
  busy: false, stopping: false, status: '', since: 0, attached: [], galleryAttached: [], focus: [], focusNames: {}, images: [], notice: '',
};
let session: { id: string; topic: string } | null = null;
let turn: Turn | null = null;
let listed = false;
let loading = 0;
let nextImage = 1;

function set(patch: Partial<AssistantState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function update(id: number, change: (message: Message) => Partial<Message>) {
  set({ messages: state.messages.map(item => item.id === id ? { ...item, ...change(item) } : item) });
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
  set({ busy: false, stopping: false, status: '', since: 0 });
}

function endSession() {
  endTurn();
  const old = session;
  session = null;
  if (old) void api.closeAssistant(old.id).catch(() => undefined);
}

function refreshTopics() {
  void api.assistantTopics().then(topics => set({ topics })).catch(() => undefined);
}

async function loadTopics() {
  listed = true;
  try {
    const topics = await api.assistantTopics();
    set({ topics });
    const latest = topics.find(topic => topic.plugin === state.plugin);
    if (latest && state.topic === null && !state.messages.length && !state.busy) await selectTopic(latest.id);
  } catch (failure) {
    listed = false;
    set({ notice: errorMessage(failure) });
  }
}

export async function selectTopic(id: string) {
  if (state.busy || (id === state.topic && !state.loading && state.messages.length)) return;
  endSession();
  const token = ++loading;
  set({ topic: id, messages: [], loading: true, notice: '' });
  try {
    const records = await api.assistantMessages(id);
    if (token === loading) set({ messages: fromRecords(records, name => api.assistantImageUrl(id, name)), loading: false });
  } catch (failure) {
    if (token === loading) set({ loading: false, notice: errorMessage(failure) });
  }
}

export function newTopic() {
  if (state.busy) return;
  endSession();
  loading++;
  set({ topic: null, messages: [], loading: false, notice: '' });
}

export async function renameTopic(id: string, title: string) {
  try {
    const renamed = await api.renameAssistantTopic(id, { title });
    set({ topics: state.topics.map(topic => topic.id === id ? renamed : topic) });
    return true;
  } catch (failure) {
    set({ notice: errorMessage(failure) });
    return false;
  }
}

export async function deleteTopic(id: string) {
  if (state.busy && state.topic === id) return false;
  try {
    await api.deleteAssistantTopic(id);
    if (session?.topic === id) session = null;
    set({ topics: state.topics.filter(topic => topic.id !== id) });
    if (state.topic === id) newTopic();
    return true;
  } catch (failure) {
    set({ notice: errorMessage(failure) });
    return false;
  }
}

export function configure(assistants: AssistantPlugin[]) {
  const key = (list: AssistantPlugin[]) => list.map(item => `${item.plugin}\n${item.revision}\n${item.label}`).join('\n\n');
  if (key(assistants) === key(state.assistants)) return;
  const plugin = assistants.some(item => item.plugin === state.plugin) ? state.plugin : assistants[0]?.plugin ?? '';
  if (plugin !== state.plugin) newTopic();
  set({ assistants, plugin, open: state.open && assistants.length > 0 });
}

export function choose(plugin: string) {
  if (state.busy || plugin === state.plugin || !state.assistants.some(item => item.plugin === plugin)) return;
  newTopic();
  set({ plugin });
  const latest = state.topics.find(topic => topic.plugin === plugin);
  if (latest) void selectTopic(latest.id);
}

export function openAssistant(paths: string[] = [], entry?: ContextFocus, name?: string) {
  if (!state.assistants.length) return;
  const focus = entry ? appendFocus(state.focus, [entry]) : state.focus;
  const key = entry && focusKey(entry);
  const retained = key && focus.some(item => focusKey(item) === key);
  set({
    open: true, opened: state.opened + 1, attached: [...new Set([...state.attached, ...paths])], focus,
    focusNames: retained && name ? { ...state.focusNames, [key]: name } : state.focusNames,
    ...(entry && !retained ? { notice: t.shared.assistantStore.maxFindings } : {}),
  });
  if (!listed) void loadTopics();
}

export function closeAssistant() {
  if (state.open) set({ open: false });
}

export function toggleAssistant() {
  if (state.open) closeAssistant();
  else openAssistant();
}

export function attachGallerySelection(paths: ReadonlySet<string>) {
  const galleryAttached = [...new Set([...state.galleryAttached, ...paths])];
  if (galleryAttached.length !== state.galleryAttached.length) set({ galleryAttached });
}

export function syncGallerySelection(paths: ReadonlySet<string>, previous: ReadonlySet<string> | null) {
  const retained = state.galleryAttached.filter(path => paths.has(path));
  const added = [...paths].filter(path => !previous || !previous.has(path));
  const galleryAttached = [...new Set([...retained, ...added])];
  if (galleryAttached.length !== state.galleryAttached.length || galleryAttached.some((path, index) => path !== state.galleryAttached[index])) set({ galleryAttached });
}

export function detach(path: string) {
  set({ attached: state.attached.filter(item => item !== path), galleryAttached: state.galleryAttached.filter(item => item !== path) });
}

export function detachFocus(key: string) {
  const focusNames = { ...state.focusNames };
  delete focusNames[key];
  set({ focus: state.focus.filter(entry => focusKey(entry) !== key), focusNames });
}

export function dismissNotice() {
  if (state.notice) set({ notice: '' });
}

export async function addImages(files: Blob[]) {
  const usable = files.filter(isImage);
  if (!usable.length) {
    if (files.length) set({ notice: t.shared.general.imageTypesOnly });
    return;
  }
  for (const file of usable) {
    if (state.images.length >= imageLimit) {
      set({ notice: t.shared.assistantStore.imageAttachmentLimit(imageLimit) });
      return;
    }
    try {
      const blob = await prepareImage(file);
      const url = URL.createObjectURL(blob);
      await decodeImage(url);
      if (state.images.length >= imageLimit) {
        URL.revokeObjectURL(url);
        continue;
      }
      set({ images: [...state.images, { id: nextImage++, url, blob }], notice: '' });
    } catch (failure) {
      set({ notice: errorMessage(failure) });
    }
  }
}

export function removeImage(id: number) {
  const image = state.images.find(item => item.id === id);
  if (!image) return;
  URL.revokeObjectURL(image.url);
  set({ images: state.images.filter(item => item.id !== id) });
}

function receive(current: Turn, event: AssistantEvent) {
  if (turn !== current) return;
  if (!current.titled) {
    current.titled = true;
    if (!state.topics.find(topic => topic.id === state.topic)?.title) refreshTopics();
  }
  if (event.event === 'status') {
    set({ status: event.data.text });
    return;
  }
  if (event.event === 'text_delta' && state.status) set({ status: '' });
  if (event.event === 'turn_done') current.ended = true;
  if (event.event === 'error') {
    current.ended = true;
    if (event.data.session_closed) session = null;
  }
  const reply = state.messages.find(item => item.id === current.reply);
  const change = reply && applyEvent(reply, event);
  if (change) update(current.reply, () => change);
}

async function topicFor(assistant: AssistantPlugin) {
  if (state.topic) return state.topic;
  const created = await api.createAssistantTopic({ plugin: assistant.plugin });
  set({ topics: [created, ...state.topics], topic: created.id });
  return created.id;
}

async function ask(current: Turn, assistant: AssistantPlugin, topic: string, input: AssistantTurnInput, retry: boolean): Promise<void> {
  if (!session || session.topic !== topic) {
    const opened = await api.openAssistant(assistant.plugin, { revision: assistant.revision, topic });
    session = { id: opened.session_id, topic };
    if (turn !== current) return;
  }
  current.session = session.id;
  try {
    await api.assistantTurn(session.id, input, event => receive(current, event), current.controller.signal);
  } catch (failure) {
    if (retry && failure instanceof RequestError && failure.status === 410 && turn === current) {
      session = null;
      current.session = null;
      return ask(current, assistant, topic, input, false);
    }
    throw failure;
  }
}

async function showUploaded(id: number, topic: string, names: string[], shots: PendingImage[]) {
  const urls = names.map(name => api.assistantImageUrl(topic, name));
  await Promise.all(urls.map(decodeImage));
  if (state.messages.some(item => item.id === id)) update(id, () => ({ images: urls }));
  for (const shot of shots) URL.revokeObjectURL(shot.url);
}

export async function send(text: string, extra: string[] = []) {
  const body = text.trim();
  const assistant = state.assistants.find(item => item.plugin === state.plugin);
  if (!body || state.busy || state.loading || !assistant) return false;
  const paths = [...new Set([...state.attached, ...state.galleryAttached, ...extra])];
  const focus = state.focus;
  const shots = state.images;
  const question = message('user', body, { paths, images: shots.map(shot => shot.url) });
  const reply = message('assistant', '', { streaming: true });
  const current: Turn = { controller: new AbortController(), reply: reply.id, session: null, ended: false, titled: false };
  turn = current;
  set({ messages: [...state.messages, question, reply], attached: [], galleryAttached: [], focus: [], focusNames: {}, images: [], busy: true, stopping: false, status: '', since: Date.now(), notice: '' });
  try {
    const topic = await topicFor(assistant);
    const names: string[] = [];
    for (const shot of shots) {
      if (turn !== current) return true;
      names.push((await api.uploadAssistantImage(topic, { data: await base64(shot.blob) })).name);
    }
    if (names.length) void showUploaded(question.id, topic, names, shots);
    if (turn !== current) return true;
    await ask(current, assistant, topic, { text: body, paths, images: names, ...(focus.length ? { focus } : {}) }, true);
    if (turn === current && !current.ended) update(reply.id, () => ({ error: t.shared.assistantStore.connectionInterrupted }));
  } catch (failure) {
    if (turn === current) {
      if (failure instanceof StreamStalled && current.session) void api.cancelAssistant(current.session).catch(() => undefined);
      update(reply.id, () => current.controller.signal.aborted ? { cancelled: true } : { error: errorMessage(failure) });
    }
  } finally {
    if (turn === current) {
      turn = null;
      update(reply.id, () => ({ streaming: false }));
      set({ busy: false, stopping: false, status: '', since: 0 });
      refreshTopics();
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
