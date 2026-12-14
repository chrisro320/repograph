import assert from 'node:assert/strict';
import test from 'node:test';
import { clipRadii, coverFlightKeyframes, flightCanvasSize, flightKeyframes, formatRadii, groundKeyframes, intersectRect, renderedImageRect, visibleCoverage } from '../src/shared/sharedMediaGeometry.ts';
import { clearSharedMediaOrigin, isPlainNavigationClick, markSharedMediaOrigin, sharedPreviewHold, takeSharedMediaOrigin } from '../src/shared/sharedMediaTransition.ts';

test('renderedImageRect computes exact painted bounds for contain, cover, fill and scale-down', () => {
  const box = { left: 100, top: 50, width: 300, height: 200 };
  const tall = renderedImageRect(box, 100, 200, 'contain');
  assert.deepEqual(tall, { left: 200, top: 50, width: 100, height: 200 });

  const wide = renderedImageRect(box, 600, 200, 'contain');
  assert.deepEqual(wide, { left: 100, top: 100, width: 300, height: 100 });

  assert.deepEqual(renderedImageRect(box, 100, 200, 'cover'), box);
  assert.deepEqual(renderedImageRect(box, 100, 200, 'fill'), box);

  const small = renderedImageRect(box, 80, 60, 'scale-down');
  assert.deepEqual(small, { left: 210, top: 120, width: 80, height: 60 });

  assert.deepEqual(renderedImageRect(box, 0, 100, 'contain'), box);
});

test('intersectRect and visibleCoverage accurately measure viewport clipping', () => {
  const viewport = { left: 0, top: 0, width: 1600, height: 1000 };
  assert.equal(visibleCoverage({ left: 100, top: 100, width: 200, height: 200 }, viewport), 1);
  assert.equal(visibleCoverage({ left: 100, top: -150, width: 200, height: 200 }, viewport), 0.25);
  assert.equal(visibleCoverage({ left: 100, top: -50, width: 200, height: 200 }, viewport), 0.75);
  assert.equal(visibleCoverage({ left: 100, top: 1100, width: 200, height: 200 }, viewport), 0);
  assert.equal(intersectRect({ left: 0, top: 0, width: 10, height: 10 }, { left: 20, top: 0, width: 10, height: 10 }), null);
});

test('flightKeyframes maps center translation, scale ratio and border radius between source and destination', () => {
  const from = { left: 100, top: 200, width: 200, height: 150 };
  const to = { left: 400, top: 100, width: 800, height: 600 };
  const [start, end] = flightKeyframes(from, to, '10px', '0px');
  assert.equal(start.transform, 'translate(-600px, -125px) scale(0.25, 0.25)');
  assert.equal(start.borderRadius, '40px');
  assert.equal(end.transform, 'translate(0px, 0px) scale(1, 1)');
  assert.equal(end.borderRadius, '0px');
});

test('flightKeyframes scales every corner of a per-corner radius', () => {
  const from = { left: 0, top: 0, width: 100, height: 100 };
  const to = { left: 0, top: 0, width: 400, height: 400 };
  const [start, end] = flightKeyframes(from, to, '8px 8px 0px 0px', '0px');
  assert.equal(start.borderRadius, '32px 32px 0px 0px');
  assert.equal(end.borderRadius, '0px');
});

test('clipRadii rounds only the image corners that reach a rounded clipping corner', () => {
  const clip = { left: 10, top: 10, width: 200, height: 260 };
  const filling = { left: 10, top: 10, width: 200, height: 200 };
  assert.deepEqual(clipRadii(filling, clip, [7, 7, 7, 7], [0, 0, 0, 0]), [7, 7, 0, 0]);
  const inset = { left: 60, top: 10, width: 100, height: 100 };
  assert.deepEqual(clipRadii(inset, clip, [7, 7, 7, 7], [0, 0, 0, 0]), [0, 0, 0, 0]);
  const overflowing = { left: 0, top: 0, width: 220, height: 280 };
  assert.deepEqual(clipRadii(overflowing, clip, [7, 7, 7, 7], [2, 0, 9, 0]), [7, 7, 9, 7]);
  assert.equal(formatRadii([7, 7, 7, 7]), '7px');
  assert.equal(formatRadii([7.004, 7, 0, 0]), '7px 7px 0px 0px');
});

test('groundKeyframes keeps the ground in screen space from the source box to the destination box', () => {
  const from = { left: 100, top: 200, width: 120, height: 120 };
  const to = { left: 400, top: 100, width: 600, height: 600 };
  const [start, end] = groundKeyframes(from, to, '7px 7px 0px 0px', '0px', 1, 0);
  assert.deepEqual(start, { left: '100px', top: '200px', width: '120px', height: '120px', borderRadius: '7px 7px 0px 0px', opacity: 1 });
  assert.deepEqual(end, { left: '400px', top: '100px', width: '600px', height: '600px', borderRadius: '0px', opacity: 0 });
});

test('flightCanvasSize bounds bitmap buffer by larger flight rect and caps dpr at 2', () => {
  const card = { left: 0, top: 0, width: 300, height: 200 };
  const stage = { left: 100, top: 100, width: 1000, height: 700 };
  assert.deepEqual(flightCanvasSize(4000, 2000, card, stage, 1), { width: 1000, height: 500 });
  assert.deepEqual(flightCanvasSize(4000, 2000, stage, card, 1), { width: 1000, height: 500 });
  assert.deepEqual(flightCanvasSize(4000, 2000, card, stage, 3), { width: 2000, height: 1000 });
  assert.deepEqual(flightCanvasSize(320, 240, card, stage, 2), { width: 320, height: 240 });
});

test('coverFlightKeyframes preserves uniform scale and clip-path crop in both open and close directions', () => {
  const thumb = { left: 1000, top: 100, width: 100, height: 100 };
  const stage = { left: 200, top: 100, width: 800, height: 400 };
  const [openStart, openEnd] = coverFlightKeyframes(thumb, stage, '8px', '0px', 'open');
  assert.equal(openStart.transform, 'translate(450px, -150px) scale(0.25, 0.25)');
  assert.equal(openStart.clipPath, 'inset(0px 200px round 32px)');
  assert.equal(openEnd.transform, 'translate(0px, 0px) scale(1, 1)');
  assert.equal(openEnd.clipPath, 'inset(0px 0px round 0px)');
  const [closeStart, closeEnd] = coverFlightKeyframes(thumb, stage, '8px', '0px', 'close');
  assert.deepEqual(closeStart, openEnd);
  assert.deepEqual(closeEnd, openStart);
});

class FakeElement {
  dataset: Record<string, string | undefined>;
  isConnected = true;
  classList = { contains: () => false };
  private root: { nodeType: number };
  constructor(path: string, role: string, root: { nodeType: number }) {
    this.dataset = { sharedMedia: path, sharedRole: role };
    this.root = root;
  }
  matches(selector: string) { return selector === '[data-shared-media]'; }
  closest() { return null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  getRootNode() { return this.root; }
  contains(other: unknown) { return other === this; }
}

function installOriginEnv(t: test.TestContext, initialHash = '#/assets') {
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevHTMLElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  const prevMutationObserver = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver');
  const listeners = new Map<string, Set<EventListener>>();
  const location = { hash: initialHash };
  const fakeWindow = {
    location,
    addEventListener(type: string, fn: EventListener) {
      let set = listeners.get(type);
      if (!set) { set = new Set(); listeners.set(type, set); }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, event = new Event(type)) {
      for (const fn of Array.from(listeners.get(type) ?? [])) fn(event);
    },
  };
  let activeObservers = 0;
  const observerCallbacks = new Set<() => void>();
  class FakeMutationObserver {
    private callback: () => void;
    private active = false;
    constructor(callback: () => void) { this.callback = callback; }
    observe() {
      if (!this.active) {
        this.active = true;
        activeObservers++;
        observerCallbacks.add(this.callback);
      }
    }
    disconnect() {
      if (this.active) {
        this.active = false;
        activeObservers--;
        observerCallbacks.delete(this.callback);
      }
    }
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
  Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: FakeElement });
  Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: FakeMutationObserver });
  t.after(() => {
    clearSharedMediaOrigin();
    if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (prevHTMLElement) Object.defineProperty(globalThis, 'HTMLElement', prevHTMLElement); else Reflect.deleteProperty(globalThis, 'HTMLElement');
    if (prevMutationObserver) Object.defineProperty(globalThis, 'MutationObserver', prevMutationObserver); else Reflect.deleteProperty(globalThis, 'MutationObserver');
  });
  const root = { nodeType: 9 };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return {
    location,
    fakeWindow,
    root,
    listenerCount: () => Array.from(listeners.values()).reduce((sum, set) => sum + set.size, 0),
    observerCount: () => activeObservers,
    flushMutations: () => { for (const cb of Array.from(observerCallbacks)) cb(); },
    flushTurn: async () => { await Promise.resolve(); t.mock.timers.tick(0); },
    host: (path: string, role = 'card') => new FakeElement(path, role, root) as unknown as HTMLElement & { isConnected: boolean },
  };
}
test('isPlainNavigationClick accepts plain left clicks and rejects modified, non-primary, prevented or new-tab clicks', () => {
  const base = { defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, currentTarget: { target: '' } };
  assert.equal(isPlainNavigationClick(base), true);
  assert.equal(isPlainNavigationClick({ ...base, currentTarget: { target: '_self' } }), true);
  assert.equal(isPlainNavigationClick({ ...base, ctrlKey: true }), false);
  assert.equal(isPlainNavigationClick({ ...base, metaKey: true }), false);
  assert.equal(isPlainNavigationClick({ ...base, shiftKey: true }), false);
  assert.equal(isPlainNavigationClick({ ...base, altKey: true }), false);
  assert.equal(isPlainNavigationClick({ ...base, button: 1 }), false);
  assert.equal(isPlainNavigationClick({ ...base, defaultPrevented: true }), false);
  assert.equal(isPlainNavigationClick({ ...base, currentTarget: { target: '_blank' } }), false);
});

test('pending origin survives long preparation without TTL rejection while destination hash remains active', async t => {
  const env = installOriginEnv(t, '#/assets');
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const host = env.host('art/hero.png', 'card');
  markSharedMediaOrigin(host, 'art/hero.png', 'card', '#/assets?path=art%2Fhero.png&preview=1');
  env.location.hash = '#/assets?path=art%2Fhero.png&preview=1';
  env.fakeWindow.dispatch('popstate');
  env.fakeWindow.dispatch('hashchange');
  await env.flushTurn();
  now += 15000;
  const taken = takeSharedMediaOrigin('art/hero.png');
  assert.equal(taken?.host, host);
  assert.equal(taken?.role, 'card');
  assert.equal(env.listenerCount(), 0);
  assert.equal(env.observerCount(), 0);
});

test('superseded navigation releases pending origin and its listeners immediately', async t => {
  const env = installOriginEnv(t, '#/assets');
  const host = env.host('art/hero.png', 'card');
  markSharedMediaOrigin(host, 'art/hero.png', 'card', '#/assets?path=art%2Fhero.png&preview=1');
  env.location.hash = '#/assets?path=art%2Fhero.png&preview=1';
  env.fakeWindow.dispatch('hashchange');
  await env.flushTurn();
  assert.ok(env.listenerCount() > 0);
  env.location.hash = '#/docs';
  env.fakeWindow.dispatch('hashchange');
  assert.equal(env.listenerCount(), 0);
  assert.equal(env.observerCount(), 0);
  assert.equal(takeSharedMediaOrigin('art/hero.png'), null);
});

test('abandoned origin without navigation releases itself on the next task without leaking listeners or host', async t => {
  const env = installOriginEnv(t, '#/assets');
  const host = env.host('art/hero.png', 'card');
  markSharedMediaOrigin(host, 'art/hero.png', 'card', '#/assets?path=art%2Fhero.png&preview=1');
  assert.ok(env.listenerCount() > 0);
  assert.equal(env.observerCount(), 1);
  await env.flushTurn();
  assert.equal(env.listenerCount(), 0);
  assert.equal(env.observerCount(), 0);
  assert.equal(takeSharedMediaOrigin('art/hero.png'), null);
});

test('disconnecting host releases pending origin immediately on mutation and rejects synchronous reads', async t => {
  const env = installOriginEnv(t, '#/assets');
  const first = env.host('art/one.png', 'card');
  markSharedMediaOrigin(first, 'art/one.png', 'card', '#/assets?path=art%2Fone.png&preview=1');
  env.location.hash = '#/assets?path=art%2Fone.png&preview=1';
  env.fakeWindow.dispatch('hashchange');
  await env.flushTurn();
  first.isConnected = false;
  env.flushMutations();
  assert.equal(env.listenerCount(), 0);
  assert.equal(env.observerCount(), 0);
  assert.equal(takeSharedMediaOrigin('art/one.png'), null);

  env.location.hash = '#/assets';
  const second = env.host('art/two.png', 'drawer');
  markSharedMediaOrigin(second, 'art/two.png', 'drawer');
  env.location.hash = '#/assets?path=art%2Ftwo.png&preview=1';
  second.isConnected = false;
  assert.equal(takeSharedMediaOrigin('art/two.png'), null);
  assert.equal(env.listenerCount(), 0);
});

function installPreview(t: test.TestContext) {
  const attributes = new Set<string>();
  const preview = {
    setAttribute: (name: string) => { attributes.add(name); },
    removeAttribute: (name: string) => { attributes.delete(name); },
  } as unknown as HTMLElement;
  const queries: string[] = [];
  const prevDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const prevCSS = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: (selector: string) => { queries.push(selector); return preview; } } });
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (value: string) => value } });
  t.after(() => {
    clearSharedMediaOrigin();
    if (prevDocument) Object.defineProperty(globalThis, 'document', prevDocument); else Reflect.deleteProperty(globalThis, 'document');
    if (prevCSS) Object.defineProperty(globalThis, 'CSS', prevCSS); else Reflect.deleteProperty(globalThis, 'CSS');
  });
  return { preview, attributes, queries };
}

test('an open hover preview of the clicked media is held until the taken origin settles', async t => {
  const env = installOriginEnv(t, '#/assets');
  const { preview, attributes, queries } = installPreview(t);
  const host = env.host('art/hero.png', 'card');
  const target = '#/assets?quick=art%2Fhero.png';
  markSharedMediaOrigin(host, 'art/hero.png', 'card', target);
  assert.equal(queries[0], '[data-shared-preview="art/hero.png"]:popover-open:not([inert])');
  const hold = sharedPreviewHold(preview);
  assert.ok(hold);
  let released = false;
  void hold.then(() => { released = true; });
  env.location.hash = target;
  env.fakeWindow.dispatch('hashchange');
  await env.flushTurn();
  assert.equal(sharedPreviewHold(preview), hold);
  const taken = takeSharedMediaOrigin('art/hero.png');
  assert.equal(taken?.preview, preview);
  assert.equal(sharedPreviewHold(preview), hold);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(released, true);
  assert.equal(sharedPreviewHold(preview), null);
  assert.equal(attributes.has('data-shared-handoff'), false);
});

test('a dropped origin releases its held hover preview immediately', t => {
  const env = installOriginEnv(t, '#/assets');
  const { preview } = installPreview(t);
  const host = env.host('art/hero.png', 'card');
  markSharedMediaOrigin(host, 'art/hero.png', 'card', '#/assets?quick=art%2Fhero.png');
  assert.ok(sharedPreviewHold(preview));
  clearSharedMediaOrigin();
  assert.equal(sharedPreviewHold(preview), null);
  markSharedMediaOrigin(host, 'art/hero.png', 'card', '#/assets?quick=art%2Fhero.png');
  assert.equal(takeSharedMediaOrigin('art/other.png'), null);
  assert.equal(sharedPreviewHold(preview), null);
});

test('newer mark and pagehide release prior pending origin cleanly', t => {
  const env = installOriginEnv(t, '#/assets');
  const first = env.host('art/one.png', 'card');
  const second = env.host('art/two.png', 'drawer');
  markSharedMediaOrigin(first, 'art/one.png', 'card');
  markSharedMediaOrigin(second, 'art/two.png', 'drawer');
  assert.equal(env.observerCount(), 1);
  assert.equal(takeSharedMediaOrigin('art/two.png')?.host, second);
  assert.equal(env.listenerCount(), 0);

  markSharedMediaOrigin(first, 'art/one.png', 'card');
  env.fakeWindow.dispatch('pagehide');
  assert.equal(env.listenerCount(), 0);
  assert.equal(env.observerCount(), 0);
  assert.equal(takeSharedMediaOrigin('art/one.png'), null);
});
