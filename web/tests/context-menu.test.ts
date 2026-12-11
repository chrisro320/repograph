import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampMenuPosition,
  isContextMenuKey,
  resolveAssetContextTarget,
  shouldUseNativeContextMenu,
} from '../src/shared/contextMenuSupport';
import { GallerySelection } from '../src/features/assets/gallerySelection';

test('shouldUseNativeContextMenu yields to inputs and active text selections', () => {
  assert.equal(shouldUseNativeContextMenu({ tagName: 'INPUT' } as unknown as EventTarget, ''), true);
  assert.equal(shouldUseNativeContextMenu({ tagName: 'TEXTAREA' } as unknown as EventTarget, ''), true);
  assert.equal(shouldUseNativeContextMenu({ isContentEditable: true } as unknown as EventTarget, ''), true);
  assert.equal(shouldUseNativeContextMenu({ tagName: 'A' } as unknown as EventTarget, 'selected text'), true);
  assert.equal(shouldUseNativeContextMenu({ tagName: 'A' } as unknown as EventTarget, '   '), false);
  assert.equal(shouldUseNativeContextMenu({ tagName: 'BUTTON' } as unknown as EventTarget, ''), false);
});

test('isContextMenuKey recognizes Shift+F10 and ContextMenu while ignoring inputs', () => {
  const base = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, target: { tagName: 'A' } as unknown as EventTarget };
  assert.equal(isContextMenuKey({ ...base, key: 'F10', shiftKey: true }), true);
  assert.equal(isContextMenuKey({ ...base, key: 'ContextMenu' }), true);
  assert.equal(isContextMenuKey({ ...base, key: 'F10', shiftKey: false }), false);
  assert.equal(isContextMenuKey({ ...base, key: 'F10', shiftKey: true, ctrlKey: true }), false);
  assert.equal(isContextMenuKey({ ...base, key: 'F10', shiftKey: true, target: { tagName: 'INPUT' } as unknown as EventTarget }), false);
});

test('clampMenuPosition keeps menu inside viewport edges', () => {
  assert.deepEqual(clampMenuPosition(120, 200, 200, 120, 1280, 800), { left: 120, top: 200 });
  assert.deepEqual(clampMenuPosition(1250, 780, 200, 120, 1280, 800), { left: 1072, top: 672 });
  assert.deepEqual(clampMenuPosition(-10, -5, 200, 120, 1280, 800), { left: 8, top: 8 });
});

test('resolveAssetContextTarget preserves multi-selection when right-clicking a selected item and switches when unselected', () => {
  const picked = new Set(['a.png', 'b.png', 'c.png']);
  assert.deepEqual(resolveAssetContextTarget('b.png', picked), {
    preserveSelection: true,
    paths: ['a.png', 'b.png', 'c.png'],
    count: 3,
  });
  assert.deepEqual(resolveAssetContextTarget('d.png', picked), {
    preserveSelection: false,
    paths: ['d.png'],
    count: 1,
  });
  assert.deepEqual(resolveAssetContextTarget('a.png', null), {
    preserveSelection: false,
    paths: ['a.png'],
    count: 1,
  });
});

test('the context-menu move uses the same current draft as M and cannot resume after invalidation', async () => {
  const sel = new GallerySelection({ collectAssetSelection: async () => [] }, () => '#/assets');
  const ordered = ['art/one.png', 'art/two.png', 'art/three.png'].map(path => ({ path, cleanup: null, protect: [], category: null }));
  sel.enter('rev-1');
  sel.toggle(ordered, 0, false);
  sel.toggle(ordered, 2, true);
  assert.deepEqual([...(sel.snapshot().draft?.paths ?? [])], ['art/one.png', 'art/two.png', 'art/three.png']);

  const multi = sel.snapshot().draft;
  assert.ok(multi);
  sel.clear();
  sel.toggle(ordered, 0, false);
  const single = sel.snapshot().draft!;
  assert.equal(await sel.perform('rev-1', multi, assert.fail), null);
  assert.deepEqual([...single.paths], ['art/one.png']);
  await sel.reconcile('rev-2', new Map([[ordered[0].path, ordered[0]]]), false, {}, new AbortController().signal);
  assert.equal(await sel.perform('rev-2', single, assert.fail), null);
  const fresh = sel.snapshot().draft!;
  assert.deepEqual(await sel.perform('rev-2', fresh, async () => [...fresh.paths]), ['art/one.png']);
});
