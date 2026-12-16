import assert from 'node:assert/strict';
import { test } from 'node:test';
import { environmentManager } from '@tanstack/query-core';
import { Window, type HTMLButtonElement } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { LinkedFolders } from '../src/features/assets/LinkedFolders';
import { api } from '../src/api';
import { t as messages } from '../src/i18n';

type LinkedMedia = Parameters<typeof api.setLinkedMedia>[0];

test('gallery links consent only to the selected alias and target and open or revoke a saved link', async t => {
  const window = new Window({ url: 'http://127.0.0.1/#/assets?category=old' });
  const { document } = window;
  environmentManager.setIsServer(() => true);
  Object.assign(globalThis, { window, document, localStorage: window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
    Element: window.Element, HTMLElement: window.HTMLElement, HTMLDialogElement: window.HTMLDialogElement, Node: window.Node,
    getComputedStyle: window.getComputedStyle.bind(window), requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window) });
  document.documentElement.dataset.motion = 'off';
  Object.defineProperty(window.HTMLElement.prototype, 'getAnimations', { value: () => [] });
  const root = createRoot(document.body.appendChild(document.createElement('div')) as unknown as HTMLElement);
  t.after(async () => { await act(async () => root.unmount()); window.close(); });
  const writes: LinkedMedia[] = [];
  const transitions: string[][] = [];
  const deferred = Promise.withResolvers<LinkedMedia>();
  t.mock.method(api, 'setLinkedMedia', async (folder: LinkedMedia) => {
    writes.push(folder);
    return folder.enabled ? deferred.promise : folder;
  });
  const first = { path: 'reverse', target: '/outside/other', enabled: false };
  const chosen = { path: 'design/art', target: '/outside/原稿 資料夾', enabled: false };
  const view = async (enabled: boolean) => act(async () => root.render(createElement(LinkedFolders, {
    folders: [first, { ...chosen, enabled }], onBrowse: (...args) => transitions.push(['open', ...args]), onRevoke: (...args) => transitions.push(['revoke', ...args]),
  })));
  const click = async (selector: string) => {
    const button = document.querySelector<HTMLButtonElement>(selector);
    assert.ok(button, selector);
    await act(async () => button.click());
  };
  await view(false);
  await click('button[aria-haspopup="dialog"]');
  const row = '.linked-folder-row:last-child';
  assert.equal(document.querySelector(`${row} strong`)?.textContent, chosen.path);
  assert.equal(document.querySelector(`${row} .linked-folder-target`)?.textContent, chosen.target);
  assert.equal(document.querySelector(`${row} .button`)?.textContent, messages.assets.gallery.allowReadOnly);
  await click(`${row} .button`);
  assert.equal(document.querySelectorAll('.linked-folder-actions button:disabled').length, 2);
  assert.deepEqual(writes, [{ ...chosen, enabled: true }]);
  assert.equal(transitions.length, 0);
  await act(async () => deferred.resolve(writes[0]));
  assert.deepEqual(transitions, [['open', chosen.path, '#/assets?category=old']]);
  await view(true);
  await click('button[aria-haspopup="dialog"]');
  await click(`${row} .button:first-child`);
  assert.equal(writes.length, 1);
  assert.equal(transitions[1][0], 'open');
  await click('button[aria-haspopup="dialog"]');
  await click(`${row} .button:last-child`);
  assert.deepEqual(writes[1], chosen);
  assert.deepEqual(transitions[2], ['revoke', chosen.path, '#/assets?category=old']);
});
