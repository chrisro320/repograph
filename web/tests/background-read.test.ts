import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { useBackgroundRead } from '../src/shared/backgroundRead';

test('pending background reads pause while hidden and refresh on return or focus', async t => {
  const win = new Window({ url: 'http://127.0.0.1/' });
  const doc = win.document;
  const saved = new Map(['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  t.after(async () => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await win.close();
  });
  let hidden = false, nextId = 0, retries = 0;
  const timers = new Map<number, { run: () => void; delay: number }>();
  Object.defineProperty(doc, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperties(win, {
    setInterval: { configurable: true, value: (run: () => void, delay: number) => {
      const id = ++nextId;
      timers.set(id, { run, delay });
      return id;
    } },
    clearInterval: { configurable: true, value: (id: number) => timers.delete(id) },
  });
  const retry = () => { retries++; };
  function Reader({ pending }: { pending: boolean }) {
    useBackgroundRead(pending, retry);
    return null;
  }
  const element = doc.createElement('div');
  doc.body.append(element);
  const root = createRoot(element as unknown as HTMLElement);
  await act(async () => { root.render(createElement(Reader, { pending: true })); });
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].delay, 1200);
  [...timers.values()][0].run();
  assert.equal(retries, 1);
  hidden = true;
  doc.dispatchEvent(new win.Event('visibilitychange'));
  assert.equal(timers.size, 0);
  win.dispatchEvent(new win.Event('focus'));
  assert.equal(retries, 1);
  hidden = false;
  doc.dispatchEvent(new win.Event('visibilitychange'));
  assert.equal(retries, 2);
  assert.equal(timers.size, 1);
  const firstTimer = [...timers.keys()][0];
  win.dispatchEvent(new win.Event('focus'));
  assert.equal(retries, 3);
  assert.equal(timers.size, 1);
  assert.notEqual([...timers.keys()][0], firstTimer);
  await act(async () => { root.render(createElement(Reader, { pending: false })); });
  assert.equal(timers.size, 0);
  win.dispatchEvent(new win.Event('focus'));
  assert.equal(retries, 3);
  await act(async () => { root.unmount(); });
});
