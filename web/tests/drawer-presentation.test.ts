import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fileUrl, thumbUrl } from '../src/api';
import { prepareImage } from '../src/shared/imagePreparation';

const css = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { MediaPreview } = await import('../src/shared/previews');
const { drawerExpanded, drawerKey, drawerKind, drawerLabel, hasDecodedPreview, isDrawerReady, prepareDrawerTarget } =
  await import('../src/features/assets/useDrawerPresentation');
css.deregister();

function installFakeImages(t: test.TestContext) {
  const requests: Array<{ src: string; resolve: () => void; reject: (reason?: unknown) => void }> = [];
  const previous = globalThis.Image;
  class FakeImage {
    src = '';
    decode() {
      const deferred = Promise.withResolvers<void>();
      requests.push({ src: this.src, resolve: deferred.resolve, reject: deferred.reject });
      return deferred.promise;
    }
  }
  globalThis.Image = FakeImage as unknown as typeof Image;
  t.after(() => { globalThis.Image = previous; });
  return requests;
}

function flush() {
  const { promise, resolve } = Promise.withResolvers<void>();
  setImmediate(resolve);
  return promise;
}

test('drawer helpers classify asset, set, set preview, and plan targets consistently', () => {
  const asset = { path: 'art/hero.png', setId: '', planId: '', preview: null };
  const set = { path: '', setId: 'set-1', planId: '', preview: null };
  const member = { path: 'art/hero.png', setId: 'set-1', planId: '', preview: null };
  const setPreview = { path: '', setId: 'set-1', planId: '', preview: '1' };
  const plan = { path: '', setId: '', planId: 'plan-1', preview: null };

  assert.equal(drawerKind(null), null);
  assert.equal(drawerKind(asset), 'asset');
  assert.equal(drawerKind(set), 'set');
  assert.equal(drawerKind(member), 'asset');
  assert.equal(drawerKind(setPreview), 'set');
  assert.equal(drawerKind(plan), 'plan');

  assert.equal(drawerExpanded(asset), false);
  assert.equal(drawerExpanded(set), false);
  assert.equal(drawerExpanded(setPreview), true);
  assert.equal(drawerExpanded({ ...asset, preview: '1' }), true);

  assert.equal(drawerLabel(asset), '素材');
  assert.equal(drawerLabel(set), '素材組');
  assert.equal(drawerLabel(plan), '需求單');
  assert.notEqual(drawerKey(asset), drawerKey(member));
  assert.notEqual(drawerKey(set), drawerKey(setPreview));
});

test('MediaPreview falls back to an already-decoded 320px thumbnail while 640px decodes and upgrades once ready', async t => {
  const requests = installFakeImages(t);
  const path = 'drawer-test/fallback.png';
  const mtime = '2026-12-06T00:00:00Z';
  const url320 = thumbUrl(path, 320, mtime);
  const url640 = thumbUrl(path, 640, mtime);

  assert.equal(hasDecodedPreview({ path, kind: 'image', mtime }), false);

  const p320 = prepareImage(url320);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].src, url320);
  requests[0].resolve();
  await p320;

  assert.equal(hasDecodedPreview({ path, kind: 'image', mtime }), true);

  const htmlWhile640Pending = renderToStaticMarkup(createElement(MediaPreview, { path, kind: 'image', mtime, w: 640 }));
  assert.ok(htmlWhile640Pending.includes(url320.replaceAll('&', '&amp;')));
  assert.ok(htmlWhile640Pending.includes('decoding="sync"'));

  const p640 = prepareImage(url640);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].src, url640);
  requests[1].resolve();
  await p640;

  const htmlAfter640Ready = renderToStaticMarkup(createElement(MediaPreview, { path, kind: 'image', mtime, w: 640 }));
  assert.ok(htmlAfter640Ready.includes(url640.replaceAll('&', '&amp;')));
  assert.ok(htmlAfter640Ready.includes('decoding="sync"'));

  const htmlWorkbenchFallback = renderToStaticMarkup(createElement(MediaPreview, { path, kind: 'image', mtime, w: 1024 }));
  assert.ok(htmlWorkbenchFallback.includes(url640.replaceAll('&', '&amp;')));
});

test('prepareDrawerTarget starts 640px image decode in parallel with review fetch using known mtime', async t => {
  const requests = installFakeImages(t);
  const path = 'drawer-test/parallel.png';
  const mtime = '2026-12-06T01:02:03Z';
  const target = { path, setId: '', planId: '', preview: null };
  const reviewReply = Promise.withResolvers<Response>();
  const fetched: string[] = [];

  t.mock.method(globalThis, 'fetch', async (url: string) => {
    fetched.push(url);
    if (url.startsWith('/api/asset?')) return reviewReply.promise;
    if (url === '/api/catalog/planned') return Response.json({ revision: 'r1', items: [] });
    return Response.json({});
  });
  assert.equal(isDrawerReady(target), false);
  const controller = new AbortController();
  const preparing = prepareDrawerTarget(target, '/repo', controller.signal, requestedPath =>
    requestedPath === path ? { path, kind: 'image', mtime, size: 1024 } : undefined);

  assert.equal(requests.length, 1);
  assert.equal(requests[0].src, thumbUrl(path, 640, mtime));
  await flush();
  assert.ok(fetched.some(url => url.startsWith('/api/asset?')));
  requests[0].resolve();
  reviewReply.resolve(Response.json({
    path, name: 'parallel.png', ext: 'png', kind: 'image', zone: 'art', size: 1024, mtime, width: 800, height: 600,
    status: 'unreviewed', tags: [], used_in: [], refs: [], cleanup: null, category: null, meta: null,
  }));

  await preparing;
  assert.equal(isDrawerReady(target), true);
  assert.equal(isDrawerReady({ ...target, preview: '1' }), true);
  assert.equal(fileUrl(path, mtime).includes(encodeURIComponent(mtime)), true);
});

test('set preview drawer stays unready until both set detail and cover review are cached', async t => {
  const requests = installFakeImages(t);
  const coverPath = 'drawer-test/set-cover.png';
  const mtime = '2026-12-06T02:03:04Z';
  const setTarget = { path: '', setId: 'set-ready-test', planId: '', preview: null };
  const setPreviewTarget = { path: '', setId: 'set-ready-test', planId: '', preview: '1' };
  const coverItem = {
    path: coverPath, name: 'set-cover.png', ext: 'png', kind: 'image', zone: 'art', size: 1024, mtime, width: 800, height: 600,
    status: 'unreviewed', tags: [], used_in: [], refs: [], cleanup: null, category: null, meta: null,
  };
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/catalog/planned') return Response.json({ revision: 'r1', items: [] });
    if (url.startsWith('/api/set/similar?')) return Response.json({ items: [] });
    if (url.startsWith('/api/set?')) return Response.json({
      id: 'set-ready-test', title: 'Test Set', state: 'confirmed', category: null, note: '', reason: '', confidence: null,
      by: 'manual', created_at: mtime, updated_at: mtime, revision: 'r1', cover_path: coverPath,
      members: [{ path: coverPath, role: 'primary' }], items: [coverItem], missing: [],
    });
    if (url.startsWith('/api/asset?')) return Response.json(coverItem);
    return Response.json({});
  });

  const setPrep = prepareDrawerTarget(setTarget, '/repo', new AbortController().signal);
  await flush();
  while (requests.length) requests.shift()!.resolve();
  await setPrep;

  assert.equal(isDrawerReady(setTarget), true);
  assert.equal(isDrawerReady(setPreviewTarget), false);

  const previewPrep = prepareDrawerTarget(setPreviewTarget, '/repo', new AbortController().signal);
  await previewPrep;
  assert.equal(isDrawerReady(setPreviewTarget), true);
});
