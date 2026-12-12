import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { cornerSpot, moveAssistant, placeAssistant } from './assistantPlacement.ts';

const window = new Window({ url: 'http://localhost/#assets' });
const document = window.document;
let store, bridge, api, Drawer, Bubble, hooks, root;

before(async () => {
  class ResizeObserver { observe() {} disconnect() {} }
  Object.assign(globalThis, {
    window, document, ResizeObserver, localStorage: window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
    HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node, HTMLDialogElement: window.HTMLDialogElement,
    getComputedStyle: window.getComputedStyle.bind(window), requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  });
  Object.defineProperty(window.HTMLElement.prototype, 'getAnimations', { value: () => [] });
  Object.defineProperty(window.HTMLElement.prototype, 'setPointerCapture', { value: () => {}, configurable: true });
  hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  store = await import('../../shared/assistantStore.ts');
  bridge = await import('../../shared/assistantGalleryContext.ts');
  api = (await import('../../api/index.ts')).api;
  Drawer = (await import('./AssistantDrawer.tsx')).AssistantDrawer;
  Bubble = (await import('./AssistantBubble.tsx')).AssistantBubble;
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = undefined;
  document.body.textContent = '';
});

after(async () => {
  hooks?.deregister();
  await window.close();
});

test('floating assistant grows out of its bubble corner, clamps within the viewport and hands its corner back', () => {
  const viewport = { width: 1200, height: 900 }, panel = { width: 420, height: 620 };
  const placed = placeAssistant({ right: 28, bottom: 104 }, viewport, panel);
  assert.deepEqual([placed.left + panel.width, placed.top + panel.height], [1200 - 28, 900 - 104]);
  assert.deepEqual([placed.originX, placed.originY], [420 - 24, 620 - 24]);
  assert.deepEqual(cornerSpot(placed, viewport, panel), { right: 28, bottom: 104 });
  const clamped = placeAssistant({ right: 1120, bottom: 800 }, viewport, panel);
  assert.deepEqual([clamped.left, clamped.top], [12, 12]);
  assert.deepEqual(cornerSpot(clamped, viewport, panel), { right: 1200 - 12 - 420, bottom: 900 - 12 - 620 });
});

test('gallery chips track multi-selection, remain removable, reattach and reach the turn payload', async t => {
  const topic = { id: 'topic', plugin: 'assistant', title: '', created: 1, updated: 1 };
  const turns = [];
  t.mock.method(api, 'assistantTopics', async () => []);
  t.mock.method(api, 'createAssistantTopic', async () => topic);
  t.mock.method(api, 'openAssistant', async () => ({ session_id: 'session', label: '助理' }));
  t.mock.method(api, 'assistantTurn', async (_session, input, onEvent) => {
    turns.push(input);
    onEvent({ event: 'turn_done', data: { cancelled: false, incomplete: false } });
  });
  const listeners = new Set();
  let selected = new Set(['art/a.png', 'art/b.png']);
  let snapshot = { draft: { paths: selected } };
  const source = {
    snapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const setSelection = paths => {
    selected = new Set(paths);
    snapshot = { draft: { paths: selected } };
    for (const listener of listeners) listener();
  };
  const unregister = bridge.registerAssistantGallerySelection(source);
  t.after(async () => { await act(async () => unregister()); });
  const mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount);
  const meta = { assistants: [{ plugin: 'assistant', revision: '1', label: '助理' }], read_only: false };
  await act(async () => root.render(createElement('div', null,
    createElement(Drawer, { meta, spot: { right: 28, bottom: 104 } }),
    createElement('button', { id: 'assistant-trigger' }, '助理'))));
  await act(async () => { store.openAssistant(['notes/readme.md']); });
  const chips = () => [...mount.querySelectorAll('.assistant-compose .assistant-chip[title]')].map(chip => chip.getAttribute('title'));
  const remove = path => mount.querySelector(`button[aria-label="不要附上 ${path}"]`);
  assert.deepEqual(chips(), ['notes/readme.md', 'art/a.png', 'art/b.png']);
  await act(async () => remove('art/a.png').click());
  assert.deepEqual(chips(), ['notes/readme.md', 'art/b.png']);
  await act(async () => setSelection(['art/a.png', 'art/c.png']));
  assert.deepEqual(chips(), ['notes/readme.md', 'art/c.png']);
  await act(async () => mount.querySelector('.assistant-add-selection').click());
  assert.deepEqual(chips(), ['notes/readme.md', 'art/c.png', 'art/a.png']);
  await act(async () => { assert.equal(await store.send('看看素材'), true); });
  assert.deepEqual(turns[0].paths, ['notes/readme.md', 'art/c.png', 'art/a.png']);
  assert.deepEqual(chips(), []);
  await act(async () => mount.querySelector('.assistant-add-selection').click());
  assert.deepEqual(chips(), ['art/a.png', 'art/c.png']);
  await act(async () => remove('art/a.png').click());
  assert.deepEqual(chips(), ['art/c.png']);
  const outside = document.createElement('button');
  document.body.append(outside);
  outside.focus();
  await act(async () => outside.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  assert.equal(mount.querySelector('#assistant-drawer').hasAttribute('data-open'), false);
  assert.equal(document.activeElement.id, 'assistant-trigger');
  await act(async () => { store.openAssistant(); });
  assert.deepEqual(chips(), ['art/c.png', 'art/a.png']);
  await act(async () => mount.querySelector('button[aria-label="關閉助理"]').click());
  assert.equal(document.activeElement.id, 'assistant-trigger');
  outside.remove();
});

test('dragging the bubble updates the anchor without toggling the chat', async () => {
  window.localStorage.removeItem('repograph.assistant.bubble');
  const positions = [];
  const mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount);
  await act(async () => root.render(createElement(Bubble, { onPositionChange: spot => positions.push(spot) })));
  const bubble = mount.querySelector('#assistant-trigger');
  assert.equal(bubble.getAttribute('title'), bubble.getAttribute('aria-label'));
  assert.deepEqual(positions.at(-1), { right: 28, bottom: 104 });
  await act(async () => {
    bubble.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, isPrimary: true, button: 0, pointerId: 1, clientX: 300, clientY: 200 }));
    bubble.dispatchEvent(new window.PointerEvent('pointermove', { bubbles: true, isPrimary: true, pointerId: 1, clientX: 240, clientY: 150 }));
    bubble.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, isPrimary: true, pointerId: 1, clientX: 240, clientY: 150 }));
    bubble.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
  });
  assert.deepEqual(positions.at(-1), { right: 88, bottom: 154 });
  assert.equal(bubble.getAttribute('aria-expanded'), 'false');
  assert.equal(bubble.hasAttribute('data-hidden'), false);
  await act(async () => bubble.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 0 })));
  assert.equal(bubble.getAttribute('aria-expanded'), 'true');
  assert.equal(bubble.hasAttribute('data-hidden'), true);
  await act(async () => moveAssistant({ right: 300, bottom: 200 }));
  assert.deepEqual(positions.at(-1), { right: 300, bottom: 200 });
  assert.deepEqual(JSON.parse(window.localStorage.getItem('repograph.assistant.bubble')), { right: 300, bottom: 200 });
  await act(async () => store.closeAssistant());
  assert.equal(bubble.hasAttribute('data-hidden'), false);
});
