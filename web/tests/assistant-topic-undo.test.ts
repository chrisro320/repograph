import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { AssistantEvent, AssistantRecord, AssistantTopic, AssistantTurnInput, Meta } from '@contract';
import type * as AssistantStore from '../src/shared/assistantStore';
import type { api as AssistantApi } from '../src/api';
import type { AssistantDrawer } from '../src/features/assistant/AssistantDrawer';

const win = new Window({ url: 'http://localhost/#assets' });
const doc = win.document;
let store: typeof AssistantStore;
let api: typeof AssistantApi;
let Drawer: typeof AssistantDrawer;
let hooks: { deregister(): void } | undefined;

before(async () => {
  class ResizeObserver { observe() {} disconnect() {} }
  Object.assign(globalThis, {
    window: win, document: doc, ResizeObserver, localStorage: win.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
    HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, HTMLDialogElement: win.HTMLDialogElement,
    getComputedStyle: win.getComputedStyle.bind(win), requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  });
  Object.defineProperty(win.HTMLElement.prototype, 'getAnimations', { value: () => [] });
  hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  store = await import('../src/shared/assistantStore');
  api = (await import('../src/api')).api;
  Drawer = (await import('../src/features/assistant/AssistantDrawer')).AssistantDrawer;
});

after(() => { hooks?.deregister(); return win.close(); });

test('topic trash deletes immediately and undo preserves conversations across request races', async t => {
  const topics: AssistantTopic[] = ['alpha', 'bravo', 'charlie'].map((id, index) => ({
    id, title: id, plugin: 'assistant', created: 3 - index, updated: 3 - index,
  }));
  const records = (id: string): AssistantRecord[] => [
    { role: 'user', text: `${id} question`, paths: [], images: [`${id}.png`], at: 1 },
    { role: 'assistant', text: '', links: [], proposals: [], error: null, cancelled: false, incomplete: false, at: 2 },
  ];
  const active = new Map(topics.map(topic => [topic.id, { topic, records: records(topic.id) }]));
  const deleted = new Map<string, { topic: AssistantTopic; records: AssistantRecord[] }>();
  const cancelled = new Set<string>();
  const pending: { id: string; operation: string; finish: () => void; fail: () => void }[] = [];
  let delayRestore: (() => void) | undefined;
  let holdRestore = false;
  let failRestore = false;
  let holdLists = false;
  let holdMessages = false;
  const heldLists: (() => void)[] = [];
  const heldMessages: (() => void)[] = [];
  t.mock.method(api, 'assistantTopics', () => {
    const snapshot = [...active.values()].map(entry => entry.topic);
    if (!holdLists) return Promise.resolve(snapshot);
    const result = Promise.withResolvers<AssistantTopic[]>();
    heldLists.push(() => result.resolve(snapshot));
    return result.promise;
  });
  t.mock.method(api, 'assistantMessages', (id: string) => {
    const snapshot = structuredClone(active.get(id)!.records);
    if (!holdMessages) return Promise.resolve(snapshot);
    const result = Promise.withResolvers<AssistantRecord[]>();
    heldMessages.push(() => result.resolve(snapshot));
    return result.promise;
  });
  t.mock.method(api, 'openAssistant', async () => ({ session_id: 'session', label: '助理' }));
  t.mock.method(api, 'closeAssistant', async (id: string) => ({ session_id: id, closed: true }));
  t.mock.method(api, 'assistantTurn', async (_session: string, _input: AssistantTurnInput, emit: (event: AssistantEvent) => void) => {
    emit({ event: 'turn_done', data: { cancelled: false, incomplete: false } });
  });
  t.mock.method(api, 'assistantImageUrl', (id: string, name: string) => `/images/${id}/${name}`);
  t.mock.method(api, 'deleteAssistantTopic', (id: string, operation: string) => {
    const { promise, resolve, reject } = Promise.withResolvers<{ id: string; deleted: boolean }>();
    const key = `${id}:${operation}`;
    pending.push({ id, operation, finish: () => {
      if (cancelled.has(key)) return resolve({ id, deleted: false });
      const entry = active.get(id)!;
      active.delete(id);
      deleted.set(key, entry);
      resolve({ id, deleted: true });
    }, fail: () => reject(new Error('delete failed')) });
    return promise;
  });
  t.mock.method(api, 'restoreAssistantTopic', async (id: string, operation: string) => {
    if (failRestore) { failRestore = false; throw new Error('restore failed'); }
    if (holdRestore) {
      const gate = Promise.withResolvers<void>();
      delayRestore = gate.resolve;
      await gate.promise;
    }
    const key = `${id}:${operation}`;
    const entry = deleted.get(key);
    assert.ok(entry || active.has(id));
    cancelled.add(key);
    if (entry) { active.set(id, entry); deleted.delete(key); }
    return { id, restored: true };
  });

  const mount = doc.createElement('div');
  doc.body.append(mount);
  const root = createRoot(mount as unknown as HTMLElement);
  t.after(async () => { await act(async () => root.unmount()); mount.remove(); });
  const meta = { assistants: [{ plugin: 'assistant', revision: '1', label: '助理' }], read_only: false } as Meta;
  await act(async () => root.render(createElement(Drawer, { meta, spot: { right: 28, bottom: 104 } })));
  await act(async () => { store.openAssistant(); });
  assert.match(mount.querySelector('.assistant-topic')!.textContent!, /alpha/);
  assert.match(mount.querySelector('.assistant-log')!.textContent!, /alpha question/);
  await act(async () => (mount.querySelector('.assistant-topic') as unknown as HTMLButtonElement).click());
  const row = (id: string) => mount.querySelector(`li[data-topic="${id}"]`);
  const remove = async (id: string) => act(async () => {
    (row(id)!.querySelector('button[title="刪除"]') as unknown as HTMLButtonElement).click();
  });
  const undo = async () => act(async () => (mount.querySelector('.assistant-undo-action') as unknown as HTMLButtonElement).click());

  await remove('alpha');
  assert.equal(row('alpha'), null);
  assert.equal(mount.querySelector('[role="alertdialog"]'), null);
  assert.match(mount.querySelector('.assistant-topic')!.textContent!, /新主題/);
  assert.match(mount.querySelector('.assistant-undo')!.textContent!, /alpha/);
  assert.equal(active.has('alpha'), true);
  assert.equal(pending[0]!.operation[12], '7');
  assert.ok(Math.abs(Number.parseInt(pending[0]!.operation.slice(0, 12), 16) - Date.now()) < 5000);
  await undo();
  assert.equal(mount.querySelector('#assistant-topics'), null);
  assert.match(mount.querySelector('.assistant-topic')!.textContent!, /alpha/);
  await act(async () => pending[0]!.finish());
  assert.equal(active.has('alpha'), true);
  assert.match(mount.querySelector('.assistant-log')!.textContent!, /alpha question/);
  assert.equal(mount.querySelector('.assistant-shots img')!.getAttribute('src'), '/images/alpha/alpha.png');
  await act(async () => (mount.querySelector('.assistant-topic') as unknown as HTMLButtonElement).click());
  assert.ok(row('alpha'));

  await remove('bravo');
  await act(async () => pending[1]!.finish());
  await remove('charlie');
  await act(async () => pending[2]!.finish());
  assert.equal(active.has('bravo'), false);
  assert.equal(active.has('charlie'), false);
  await undo();
  assert.ok(row('charlie'));
  assert.match(mount.querySelector('.assistant-undo')!.textContent!, /bravo/);
  await undo();
  assert.ok(row('bravo'));
  assert.match(mount.querySelector('.assistant-topic')!.textContent!, /alpha/);
  assert.equal(mount.querySelector('.assistant-undo'), null);
  await act(async () => (row('bravo')!.querySelector('.assistant-topic-row') as unknown as HTMLButtonElement).click());
  assert.match(mount.querySelector('.assistant-log')!.textContent!, /bravo question/);
  assert.equal(mount.querySelector('.assistant-shots img')!.getAttribute('src'), '/images/bravo/bravo.png');

  await act(async () => (mount.querySelector('.assistant-topic') as unknown as HTMLButtonElement).click());
  await remove('bravo');
  await act(async () => pending[3]!.fail());
  assert.ok(mount.querySelector('.assistant-notice'));
  await undo();
  assert.equal(mount.querySelector('#assistant-topics'), null);
  assert.match(mount.querySelector('.assistant-topic')!.textContent!, /bravo/);
  assert.match(mount.querySelector('.assistant-log')!.textContent!, /bravo question/);
  await act(async () => (mount.querySelector('.assistant-topic') as unknown as HTMLButtonElement).click());

  await remove('bravo');
  await act(async () => pending[4]!.finish());
  holdRestore = true;
  await undo();
  assert.equal((mount.querySelector('.assistant-undo-action') as unknown as HTMLButtonElement).disabled, true);
  await act(async () => (row('alpha')!.querySelector('.assistant-topic-row') as unknown as HTMLButtonElement).click());
  await act(async () => delayRestore!());
  assert.match(mount.querySelector('.assistant-topic')!.textContent!, /alpha/);
  assert.match(mount.querySelector('.assistant-log')!.textContent!, /alpha question/);
  assert.equal(active.has('bravo'), true);

  holdRestore = false;
  await act(async () => (mount.querySelector('.assistant-topic') as unknown as HTMLButtonElement).click());
  await remove('bravo');
  await act(async () => pending[5]!.finish());
  failRestore = true;
  await undo();
  assert.equal(row('bravo'), null);
  assert.ok(mount.querySelector('.assistant-notice'));
  assert.equal((mount.querySelector('.assistant-undo-action') as unknown as HTMLButtonElement).disabled, false);
  await undo();
  assert.ok(row('bravo'));

  await act(async () => (mount.querySelector('.assistant-topic') as unknown as HTMLButtonElement).click());
  holdLists = true;
  await act(async () => { await store.send('new question'); });
  assert.equal(heldLists.length, 1);
  await act(async () => (mount.querySelector('.assistant-topic') as unknown as HTMLButtonElement).click());
  await remove('alpha');
  await act(async () => heldLists[0]!());
  assert.equal(row('alpha'), null);
  await act(async () => pending[6]!.finish());
  await undo();
  assert.equal(mount.querySelector('#assistant-topics'), null);
  assert.match(mount.querySelector('.assistant-log')!.textContent!, /alpha question/);
  assert.match(mount.querySelector('.assistant-log')!.textContent!, /new question/);

  holdMessages = true;
  await act(async () => (mount.querySelector('.assistant-topic') as unknown as HTMLButtonElement).click());
  await act(async () => (row('charlie')!.querySelector('.assistant-topic-row') as unknown as HTMLButtonElement).click());
  assert.match(mount.querySelector('.assistant-log')!.textContent!, /載入/);
  await act(async () => (mount.querySelector('.assistant-topic') as unknown as HTMLButtonElement).click());
  await remove('charlie');
  await act(async () => heldMessages[0]!());
  assert.match(mount.querySelector('.assistant-topic')!.textContent!, /新主題/);
  await act(async () => pending[7]!.finish());
  holdMessages = false;
  await undo();
  assert.match(mount.querySelector('.assistant-topic')!.textContent!, /charlie/);
  assert.match(mount.querySelector('.assistant-log')!.textContent!, /charlie question/);
  assert.equal(mount.querySelector('.assistant-shots img')!.getAttribute('src'), '/images/charlie/charlie.png');

  let clock = Date.now();
  let fire = () => {};
  const delays: number[] = [];
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(win, 'setTimeout', (callback: TimerHandler, delay?: number) => {
    assert.equal(typeof callback, 'function');
    fire = callback as () => void;
    delays.push(delay ?? 0);
    return 1;
  });
  t.mock.method(win, 'clearTimeout', () => {});
  await act(async () => { assert.equal(store.deleteTopic('charlie'), true); });
  await act(async () => pending[8]!.finish());
  assert.equal(delays.at(-1), 24 * 60 * 60 * 1000);
  clock += 24 * 60 * 60 * 1000 - 1;
  await act(async () => fire());
  assert.ok(mount.querySelector('.assistant-undo'));
  assert.equal(delays.at(-1), 1);
  clock++;
  await act(async () => fire());
  assert.equal(mount.querySelector('.assistant-undo'), null);
  assert.equal(active.has('charlie'), false);
});

test('mock topic retention expires deleted data and rejects delayed deletes after undo', async t => {
  const { graphAssistantMethods: mock } = await import('../src/api/mock/graphAssistant');
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  const token = (index: number) => `${clock.toString(16).padStart(12, '0')}7${index.toString(16).padStart(19, '0')}`;
  const first = await mock.createAssistantTopic({ plugin: 'graph-guide' });
  const expired = await mock.createAssistantTopic({ plugin: 'graph-guide' });
  const restored = await mock.createAssistantTopic({ plugin: 'graph-guide' });
  const image = await mock.uploadAssistantImage(first.id, { data: 'YWJj' });
  const firstOperation = token(1), expiredOperation = token(2), restoredOperation = token(3);
  await mock.deleteAssistantTopic(first.id, firstOperation);
  await mock.deleteAssistantTopic(expired.id, expiredOperation);
  await mock.restoreAssistantTopic(restored.id, restoredOperation);

  clock += 24 * 60 * 60 * 1000 - 1;
  await mock.assistantTopics();
  await mock.restoreAssistantTopic(first.id, firstOperation);
  assert.equal(mock.assistantImageUrl(first.id, image.name), 'data:image/png;base64,YWJj');

  clock += 2;
  const listed = await mock.assistantTopics();
  assert.ok(listed.some(topic => topic.id === first.id));
  assert.ok(listed.some(topic => topic.id === restored.id));
  assert.ok(!listed.some(topic => topic.id === expired.id));
  await assert.rejects(mock.restoreAssistantTopic(expired.id, expiredOperation));
  await assert.rejects(mock.deleteAssistantTopic(restored.id, restoredOperation));
  assert.ok((await mock.assistantTopics()).some(topic => topic.id === restored.id));
});
