import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { placeAssistant } from './assistantPlacement.ts';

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

test('floating assistant flips around its bubble and clamps within the viewport', () => {
  const viewport = { width: 1200, height: 900 }, panel = { width: 420, height: 620 };
  const left = placeAssistant({ right: 28, bottom: 104 }, viewport, panel);
  assert.equal(left.side, 'left');
  assert.equal(left.left + panel.width + 12, viewport.width - 28 - 48);
  assert.ok(left.top >= 12 && left.top + panel.height <= viewport.height - 12);
  const right = placeAssistant({ right: 1120, bottom: 104 }, viewport, panel);
  assert.equal(right.side, 'right');
  assert.equal(right.left, viewport.width - 1120 + 12);
  const above = placeAssistant({ right: 28, bottom: 20 }, { width: 400, height: 900 }, { width: 376, height: 480 });
  assert.equal(above.side, 'above');
  assert.equal(above.left, 12);
  const below = placeAssistant({ right: 28, bottom: 832 }, { width: 400, height: 900 }, { width: 376, height: 480 });
  assert.equal(below.side, 'below');
  assert.equal(below.top, 80);
  assert.ok(above.top >= 12 && above.top + 480 <= 900 - 20 - 48 - 12);
  const clamped = placeAssistant({ right: 130, bottom: 100 }, { width: 360, height: 400 }, { width: 336, height: 376 });
  assert.deepEqual([clamped.left, clamped.top], [12, 12]);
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
  assert.deepEqual(positions.at(-1), { right: 28, bottom: 104 });
  await act(async () => {
    bubble.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, isPrimary: true, button: 0, pointerId: 1, clientX: 300, clientY: 200 }));
    bubble.dispatchEvent(new window.PointerEvent('pointermove', { bubbles: true, isPrimary: true, pointerId: 1, clientX: 240, clientY: 150 }));
    bubble.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, isPrimary: true, pointerId: 1, clientX: 240, clientY: 150 }));
    bubble.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
  });
  assert.deepEqual(positions.at(-1), { right: 88, bottom: 154 });
  assert.equal(bubble.getAttribute('aria-expanded'), 'false');
  await act(async () => bubble.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 0 })));
  assert.equal(bubble.getAttribute('aria-expanded'), 'true');
  await act(async () => store.closeAssistant());
});
