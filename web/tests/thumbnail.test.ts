import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { assets } from '../mock/snapshot/files';
import { api, thumbUrl } from '../src/api';

// A static import would load the CSS before this Node-only renderer hook is registered.
const css = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { TreeMediaPreview } = await import('../src/features/tree/TreeMediaPreview');
css.deregister();

const image = assets.find(asset => asset.kind === 'image')!;

test('Tree image previews use the selected asset version in the immutable thumbnail URL', () => {
  const afterRescan = new Date(Date.parse(image.mtime) + 1000).toISOString();
  const urls = [image.mtime, afterRescan].map(mtime => {
    const html = renderToStaticMarkup(createElement(TreeMediaPreview, {
      resource: { state: 'ready', data: { path: image.path, kind: 'image', mtime } }, retry: assert.fail,
    }));
    const match = html.match(/<img\b[^>]*\bsrc="([^"]+)"/);
    assert.ok(match, 'expected the image preview to render');
    const url = new URL(match[1].replaceAll('&amp;', '&'), 'http://localhost');
    assert.equal(url.searchParams.get('path'), image.path);
    assert.equal(url.searchParams.get('w'), '640');
    assert.equal(url.searchParams.get('v'), mtime);
    return url.href;
  });
  assert.notEqual(urls[0], urls[1]);
});

test('Tree does not emit an image URL while the asset version is loading', () => {
  const html = renderToStaticMarkup(createElement(TreeMediaPreview, { resource: { state: 'loading' }, retry: assert.fail }));
  assert.doesNotMatch(html, /<img\b/);
});

test('raw media previews reload changed bytes but not unrelated scans', () => {
  const render = (mtime: string) => renderToStaticMarkup(createElement(TreeMediaPreview, {
    resource: { state: 'ready', data: { path: 'clips/demo.mp4', kind: 'video', mtime } }, retry: assert.fail,
  }));
  const initial = render(image.mtime);
  assert.ok(initial.includes(`v=${encodeURIComponent(image.mtime)}`));
  assert.equal(render(image.mtime), initial);
  assert.notEqual(render(new Date(Date.parse(image.mtime) + 1000).toISOString()), initial);
});

test('neither public thumbnail entry point can emit an unversioned URL', () => {
  for (const build of [api.thumbUrl, thumbUrl]) {
    // Reflect supplies a real JavaScript caller without weakening the TypeScript client.
    assert.throws(() => Reflect.apply(build, undefined, [image.path, 640]));
    assert.throws(() => build(image.path, 640, ''));
  }
});

test('thumbnail query preserves escaped paths and the version', () => {
  const path = '素材/sub + #%&?.png';
  const url = new URL(thumbUrl(path, 320, image.mtime), 'http://localhost');
  assert.deepEqual(Object.fromEntries(url.searchParams), { path, w: '320', v: image.mtime });
});
