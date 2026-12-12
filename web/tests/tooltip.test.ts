import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { Window, type HTMLDivElement } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AnchorTooltip as AnchorTooltipComponent } from '../src/design/tooltip';

const win = new Window({ url: 'http://127.0.0.1/' });
const doc = win.document;
const timers = new Map<number, { at: number; run: () => void }>();
let clock = 0, nextTimer = 0;
let AnchorTooltip: typeof AnchorTooltipComponent;
let root: Root;
let mount: HTMLDivElement;

function advance(ms: number) {
  const end = clock + ms;
  while (true) {
    const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
    if (!next) break;
    timers.delete(next[0]);
    clock = next[1].at;
    next[1].run();
  }
  clock = end;
}

function button(title: string) {
  const element = doc.createElement('button');
  element.title = title;
  element.setAttribute('aria-label', title);
  doc.body.append(element);
  return element;
}

function pointer(target: EventTarget, type: string, x: number, y = 100, relatedTarget: EventTarget | null = null) {
  target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y, relatedTarget }));
}

function tooltip() {
  return doc.querySelector('.anchor-tooltip');
}

function open() {
  return !!tooltip()?.hasAttribute('data-test-open');
}

before(async () => {
  Object.assign(globalThis, {
    window: win, document: doc, HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node,
    NodeFilter: win.NodeFilter, MutationObserver: win.MutationObserver, AbortController: win.AbortController,
    ResizeObserver: class { observe() {} disconnect() {} }, devicePixelRatio: 1, IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.defineProperties(win, {
    setTimeout: { value: (run: () => void, delay = 0) => {
      const id = ++nextTimer;
      timers.set(id, { at: clock + delay, run });
      return id;
    } },
    clearTimeout: { value: (id: number) => timers.delete(id) },
  });
  const matches = win.Element.prototype.matches;
  const closest = win.Element.prototype.closest;
  Object.defineProperties(win.Element.prototype, {
    matches: { value(this: Element, selector: string) {
      if (selector === ':popover-open') return this.hasAttribute('data-test-open');
      if (selector === ':focus-visible') return this.hasAttribute('data-test-focus');
      return matches.call(this, selector);
    } },
    closest: { value(this: Element, selector: string) {
      return selector === 'dialog[open], :popover-open' ? null : closest.call(this, selector);
    } },
  });
  Object.defineProperties(win.HTMLElement.prototype, {
    showPopover: { value(this: Element) { this.setAttribute('data-test-open', ''); } },
    hidePopover: { value(this: Element) { this.removeAttribute('data-test-open'); } },
    getClientRects: { value: () => [{ left: 100, top: 100, right: 240, bottom: 130, width: 140, height: 30 }] },
    getBoundingClientRect: { value: () => ({ left: 100, top: 100, right: 240, bottom: 130, width: 140, height: 30 }) },
    offsetWidth: { get: () => 140 }, offsetHeight: { get: () => 30 },
    clientWidth: { get: () => 140 }, clientHeight: { get: () => 30 }, scrollHeight: { get: () => 30 },
  });
  Object.defineProperties(doc.documentElement, { clientWidth: { value: 1024 }, clientHeight: { value: 768 } });
  Object.defineProperty(win.Range.prototype, 'getBoundingClientRect', { value: () => ({ width: 100, height: 20 }) });
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  after(() => { hooks.deregister(); return win.close(); });
  AnchorTooltip = (await import('../src/design/tooltip')).AnchorTooltip;
});

beforeEach(async () => {
  clock = 0;
  mount = doc.createElement('div');
  doc.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => { root.render(createElement(AnchorTooltip)); });
});

afterEach(async () => {
  await act(async () => root.unmount());
  assert.equal(timers.size, 0);
  doc.body.replaceChildren();
});

test('a fixed five-pixel rest radius absorbs jitter without cumulative creep and rearms the same item', () => {
  const anchor = button('First tip');
  anchor.setAttribute('aria-describedby', 'status');
  pointer(anchor, 'pointerover', 100);
  advance(250);
  pointer(anchor, 'pointermove', 104);
  advance(249);
  assert.equal(open(), false);
  pointer(anchor, 'pointermove', 106);
  advance(499);
  assert.equal(open(), false);
  assert.equal(anchor.title, '');
  advance(1);
  assert.equal(open(), true);
  const tip = tooltip() as unknown as HTMLElement;
  assert.equal(anchor.getAttribute('aria-describedby'), `status ${tip.id}`);
  const position = [tip.style.left, tip.style.top];
  pointer(anchor, 'pointermove', 110, 103);
  assert.equal(tip.hasAttribute('data-leaving'), false);
  assert.deepEqual([tip.style.left, tip.style.top], position);
  pointer(anchor, 'pointermove', 112);
  assert.equal(tip.hasAttribute('data-leaving'), true);
  assert.equal(anchor.title, '');
  assert.equal(anchor.getAttribute('aria-describedby'), 'status');
  assert.deepEqual([tip.style.left, tip.style.top], position);
  advance(139);
  assert.equal(open(), true);
  advance(1);
  assert.equal(open(), false);
  advance(359);
  assert.equal(open(), false);
  advance(1);
  assert.equal(open(), true);
  assert.equal(tip.textContent, 'First tip');
  assert.equal(anchor.getAttribute('aria-describedby'), `status ${tip.id}`);
  anchor.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(anchor.getAttribute('aria-describedby'), 'status');
});

test('leaving freezes the old tip and crossing back cancels the adjacent item timer', () => {
  const first = button('First tip'), second = button('Second tip');
  const child = doc.createElement('span');
  first.append(child);
  pointer(first, 'pointerover', 100);
  advance(500);
  const tip = tooltip() as unknown as HTMLElement;
  const position = [tip.style.left, tip.style.top];
  pointer(first, 'pointerout', 100, 100, child);
  assert.equal(tip.hasAttribute('data-leaving'), false);
  pointer(first, 'pointerout', 200, 100, second);
  pointer(second, 'pointerover', 200);
  assert.equal(first.title, 'First tip');
  assert.equal(second.title, '');
  assert.equal(tip.textContent, 'First tip');
  assert.deepEqual([tip.style.left, tip.style.top], position);
  assert.equal(tip.hasAttribute('data-leaving'), true);
  advance(70);
  pointer(second, 'pointerout', 100, 100, first);
  pointer(first, 'pointerover', 100);
  assert.equal(first.title, '');
  advance(70);
  assert.equal(open(), false);
  advance(429);
  assert.equal(open(), false);
  advance(1);
  assert.equal(open(), true);
  assert.equal(tip.textContent, 'First tip');
});

test('a new target gets its own full dwell without moving the fading tip', () => {
  const first = button('First tip'), second = button('Second tip');
  pointer(first, 'pointerover', 100);
  advance(500);
  const tip = tooltip() as unknown as HTMLElement;
  const position = [tip.style.left, tip.style.top];
  pointer(second, 'pointermove', 200);
  assert.equal(first.title, 'First tip');
  assert.equal(second.title, '');
  assert.equal(tip.hasAttribute('data-leaving'), true);
  assert.equal(tip.textContent, 'First tip');
  assert.deepEqual([tip.style.left, tip.style.top], position);
  advance(140);
  assert.equal(open(), false);
  advance(359);
  assert.equal(open(), false);
  advance(1);
  assert.equal(open(), true);
  assert.equal(tip.textContent, 'Second tip');
});

test('keyboard focus interrupts a fade immediately and Escape, click and wheel dismiss immediately', () => {
  const first = button('First tip'), second = button('Second tip');
  pointer(first, 'pointerover', 100);
  advance(500);
  pointer(first, 'pointerout', 200, 100, second);
  pointer(second, 'pointerover', 200);
  second.setAttribute('data-test-focus', '');
  second.dispatchEvent(new win.FocusEvent('focusin', { bubbles: true }));
  const tip = tooltip() as unknown as HTMLElement;
  assert.equal(open(), true);
  assert.equal(tip.hasAttribute('data-leaving'), false);
  assert.equal(tip.hasAttribute('data-pointer'), false);
  assert.equal(tip.textContent, 'Second tip');
  advance(500);
  assert.equal(tip.textContent, 'Second tip');
  second.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true }));
  assert.equal(open(), false);
  second.removeAttribute('data-test-focus');
  for (const type of ['pointerdown', 'wheel', 'keydown']) {
    pointer(first, 'pointerover', 100);
    advance(500);
    pointer(first, 'pointermove', 106);
    assert.equal(tip.hasAttribute('data-leaving'), true);
    const event = type === 'keydown' ? new win.KeyboardEvent(type, { key: 'Escape', bubbles: true }) : new win.Event(type, { bubbles: true });
    first.dispatchEvent(event);
    assert.equal(open(), false);
    assert.equal(tip.hasAttribute('data-leaving'), false);
    assert.equal(first.title, '');
    advance(500);
    assert.equal(open(), false);
    pointer(first, 'pointerout', 200);
    assert.equal(first.title, 'First tip');
  }
});

test('unclipped duplicate labels stay suppressed and restore their titles on leave', () => {
  const anchor = button('Visible label');
  anchor.textContent = 'Visible label';
  pointer(anchor, 'pointerover', 100);
  advance(500);
  assert.equal(open(), false);
  assert.equal(anchor.title, '');
  pointer(anchor, 'pointerout', 200);
  assert.equal(anchor.title, 'Visible label');
  Object.defineProperty(anchor, 'scrollWidth', { value: 200 });
  pointer(anchor, 'pointerover', 100);
  advance(500);
  assert.equal(open(), true);
  assert.equal(anchor.title, '');
});
