import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Window } from 'happy-dom';
import { act, createElement, Fragment } from 'react';
import type { Meta, Taxonomy } from '@contract';
import { motionEnabled, setMotionEnabled, slideMotion, spring, switchIn } from '../src/design/motion';
import { launchSharedClose, launchSharedOpen } from '../src/shared/sharedMediaTransition';

function environment(reduced: boolean) {
  const win = new Window({ url: 'http://127.0.0.1/' });
  const query = '(prefers-reduced-motion: reduce)';
  const match = win.matchMedia.bind(win);
  const media = match(query);
  Object.defineProperty(media, 'matches', { get: () => reduced });
  win.matchMedia = name => name === query ? media : match(name);
  Object.assign(win.document, { getAnimations: () => [] });
  Object.assign(globalThis, {
    window: win, document: win.document, localStorage: win.localStorage, sessionStorage: win.sessionStorage,
    HTMLElement: win.HTMLElement, Node: win.Node, Element: win.Element, CSS: win.CSS, devicePixelRatio: 1,
    MutationObserver: win.MutationObserver, ResizeObserver: win.ResizeObserver,
    getComputedStyle: win.getComputedStyle.bind(win), IS_REACT_ACT_ENVIRONMENT: true,
  });
  return { win, change(reduce: boolean) { reduced = reduce; media.dispatchEvent(new win.Event('change')); } };
}

test('Appearance radios follow live system changes and override motion without interrupting the pending preview', async t => {
  const { win, change } = environment(true);
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  t.after(() => { hooks.deregister(); return win.close(); });
  const { createRoot } = await import('react-dom/client');
  const { SettingsScreen } = await import('../src/features/settings/Settings');
  const { ClassificationFlow } = await import('../src/features/overview/ClassificationFlow');
  const style = document.createElement('style');
  style.textContent = readFileSync(new URL('../src/features/overview/classificationFlow.css', import.meta.url), 'utf8');
  document.head.append(style);
  const mount = document.body.appendChild(document.createElement('div'));
  const root = createRoot(mount);
  const taxonomy = { counts: { assets: { unjudged: 0 }, docs: { unjudged: 1 } },
    unjudged_previews: { assets: [], docs: [{ path: 'guide.md', title: 'Guide', excerpt: '' }] } } as Taxonomy;
  await act(async () => root.render(createElement(Fragment, null,
    createElement(SettingsScreen, { params: new URLSearchParams('section=appearance'), meta: { assistants: [] } as Meta }),
    createElement(ClassificationFlow, { taxonomy, total: 1, actionable: 0, starting: false, onStart() {} }))));
  const radios = [...mount.querySelectorAll<HTMLInputElement>('input[name="appearance-motion"]')];
  assert.equal(mount.querySelector('#appearance-motion-label')?.textContent, '動效');
  assert.deepEqual(radios.map(input => [input.value, input.closest('label')?.textContent]),
    [['system', '跟隨系統'], ['on', '開啟'], ['off', '關閉']]);
  const choose = async (value: string) => {
    const input = radios.find(input => input.value === value)!;
    await act(async () => { input.click(); });
    assert.ok(input.checked);
    assert.equal(localStorage.getItem('repograph.motion'), value);
  };
  assert.ok(radios[0].checked);
  assert.equal(document.documentElement.dataset.motion, 'off');
  assert.equal(spring('smooth').duration, 0);
  assert.equal(slideMotion().duration, 0);
  switchIn(mount);
  change(false);
  assert.equal(motionEnabled(), true);
  change(true);
  assert.equal(motionEnabled(), false);
  await choose('on');
  assert.equal(document.documentElement.dataset.motion, 'on');
  change(false);
  change(true);
  assert.equal(motionEnabled(), true);
  const trigger = mount.querySelector<HTMLButtonElement>('button.ov-flow-input')!;
  const popup = mount.querySelector<HTMLElement>('.ov-samples')!;
  const face = trigger.querySelector<HTMLElement>('.ov-stack-face')!;
  Object.assign(popup, { showPopover() {}, hidePopover() {} });
  t.mock.method(trigger, 'getClientRects', () => [trigger.getBoundingClientRect()]);
  const point = (target: HTMLElement, type: string, relatedTarget?: HTMLElement) =>
    target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, pointerType: 'mouse', relatedTarget }) as unknown as Event);
  await act(async () => { point(trigger, 'pointerover'); await delay(300); });
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  assert.equal(getComputedStyle(face).transform, 'translateY(-4px)');
  await act(async () => { point(trigger, 'pointerout', popup); await delay(250); });
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  assert.equal(getComputedStyle(face).transform, 'translateY(-4px)');
  await act(async () => { point(popup, 'pointerout'); await delay(250); });
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.notEqual(getComputedStyle(face).transform, 'translateY(-4px)');
  change(false);
  await choose('off');
  change(true);
  change(false);
  assert.equal(motionEnabled(), false);
  await act(async () => { trigger.click(); });
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  assert.notEqual(getComputedStyle(face).transform, 'translateY(-4px)');
  assert.equal(popup.querySelector('a')?.getAttribute('href'), '#/docs?path=guide.md');
  await act(async () => { win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' })); });
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  await choose('system');
  assert.equal(motionEnabled(), true);
  change(true);
  assert.equal(motionEnabled(), false);
  await act(async () => root.unmount());
});

test('turning motion off finishes active effects and releases review media without a return flight', async t => {
  const { win } = environment(false);
  t.after(() => win.close());
  setMotionEnabled(true);
  const finish = t.mock.fn();
  const animation = { playState: 'running', playbackRate: 1, effect: { getComputedTiming: () => ({ endTime: 450 }) }, finish };
  Object.assign(document, { getAnimations: () => [animation, { ...animation, effect: { getComputedTiming: () => ({ endTime: Infinity }) } }] });
  setMotionEnabled(false);
  assert.equal(finish.mock.callCount(), 1);
  const host = document.body.appendChild(document.createElement('div'));
  assert.equal(launchSharedOpen('guide.png', host, null), null);
  const reveal = t.mock.fn();
  const held = { origin: { host, role: 'card' as const, path: 'guide.png', snapshot: null }, settled: Promise.resolve(), reveal };
  assert.equal(launchSharedClose(null, null, undefined, held, null), false);
  assert.equal(reveal.mock.callCount(), 1);
  assert.equal(document.querySelector('.shared-media-flight'), null);
});

test('restored motion overrides win before render and invalid preferences follow the system', async () => {
  for (const [value, reduced, enabled] of [['on', true, true], ['off', false, false], ['unknown', true, false], ['system', false, true]] as const) {
    const { win } = environment(reduced);
    try {
      localStorage.setItem('repograph.motion', value);
      await import(`../src/design/theme.ts?restore=${value}`);
      assert.equal(motionEnabled(), enabled, value);
    } finally { await win.close(); }
  }
});
