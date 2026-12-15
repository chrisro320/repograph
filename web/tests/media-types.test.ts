import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { animatedCapable, browserDecodable, extension, imageExtensions, mediaKind } from '../src/shared/mediaTypes';
import { fullImageUrl } from '../src/shared/imageUrls';

const css = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { MediaPreview } = await import('../src/shared/previews');
const { assetComparisonImage } = await import('../src/shared/ImageComparison');
css.deregister();

const images = 'png apng jpg jpeg webp gif bmp tga svg avif ico tif tiff psd psb exr hdr dds qoi pnm pbm pgm ppm pam'.split(' ');

test('all supported image and video extensions share one case-insensitive classification', () => {
  assert.equal(imageExtensions.size, images.length);
  for (const ext of images) assert.equal(mediaKind(`dir/asset.${ext.toUpperCase()}`), 'image', ext);
  for (const ext of ['mp4', 'webm', 'mov', 'm4v', 'mkv']) assert.equal(mediaKind(`clip.${ext}`), 'video', ext);
  assert.equal(mediaKind('sound.ogg'), 'audio');
  assert.equal(mediaKind('asset.nope'), undefined);
  assert.equal(extension('folder.with.dots/file'), '');
  assert.equal(extension('folder/file.PSD'), 'psd');
});

test('animated images and browser-native images use raw files', () => {
  for (const ext of ['png', 'apng', 'gif', 'webp']) {
    assert.equal(animatedCapable(ext), true);
    assert.equal(browserDecodable(ext), true);
    assert.equal(new URL(fullImageUrl(`asset.${ext}`, 'v1'), 'http://localhost').pathname, '/api/file');
  }
  for (const ext of ['jpg', 'jpeg', 'bmp', 'ico', 'svg', 'avif']) assert.equal(browserDecodable(ext), true);
  assert.equal(animatedCapable('jpg'), false);
});

test('review previews animate browser formats while cards keep thumbnail sources', () => {
  for (const ext of ['gif', 'webp', 'apng', 'png']) {
    const path = `art/animated.${ext}`;
    const animated = renderToStaticMarkup(createElement(MediaPreview, { path, mtime: 'v1', kind: 'image', animate: true }));
    const still = renderToStaticMarkup(createElement(MediaPreview, { path, mtime: 'v1', kind: 'image' }));
    assert.match(animated, /src="\/api\/file\?/);
    assert.match(still, /src="\/api\/thumb\?/);
  }
});

test('comparison requests full rendered PSDs and native GIFs', () => {
  const psd = assetComparisonImage({ path: 'art/one.psd', name: 'one.psd', mtime: 'v1' });
  const gif = assetComparisonImage({ path: 'art/two.gif', name: 'two.gif', mtime: 'v1' });
  assert.equal(new URL(psd.src, 'http://localhost').searchParams.get('full'), '1');
  assert.equal(new URL(gif.src, 'http://localhost').pathname, '/api/file');
  assert.equal(new URL(psd.fallback!, 'http://localhost').searchParams.get('w'), '1024');
});

test('PSD, TGA, and other non-browser formats use versioned full renders', () => {
  for (const ext of ['psd', 'psb', 'tga', 'tif', 'tiff', 'exr', 'hdr', 'dds', 'qoi', 'pnm']) {
    assert.equal(browserDecodable(ext), false);
    const url = new URL(fullImageUrl(`folder/a + b.${ext.toUpperCase()}`, 'v1'), 'http://localhost');
    assert.equal(url.pathname, '/api/thumb');
    assert.equal(url.searchParams.get('path'), `folder/a + b.${ext.toUpperCase()}`);
    assert.equal(url.searchParams.get('v'), 'v1');
    assert.equal(url.searchParams.get('full'), '1');
  }
});
