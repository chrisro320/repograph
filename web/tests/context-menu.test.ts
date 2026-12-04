import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampMenuPosition,
  isContextMenuKey,
  resolveAssetContextTarget,
  shouldUseNativeContextMenu,
} from '../src/shared/contextMenu';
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
  const client = {
    collectAssetPaths: async () => [],
    patchAssets: async () => ({ item: { updated: [], rejected: [] }, revision: 'r2' }),
  };
  const sel = new GallerySelection(client, () => '#/assets');
  sel.selectOnly('art/one.png', 'rev-1');
  assert.deepEqual([...(sel.snapshot().draft?.paths ?? [])], ['art/one.png']);

  const ordered = [{ path: 'art/one.png' }, { path: 'art/two.png' }, { path: 'art/three.png' }];
  sel.toggle(ordered, 2, true);
  assert.deepEqual([...(sel.snapshot().draft?.paths ?? [])], ['art/one.png', 'art/two.png', 'art/three.png']);

  const multi = sel.snapshot().draft;
  assert.ok(multi);
  assert.equal(sel.moveDraft(multi), sel.moveDraft());

  sel.selectOnly('art/other.png', 'rev-1');
  const single = sel.snapshot().draft;
  assert.ok(single);
  assert.deepEqual([...(single?.paths ?? [])], ['art/other.png']);
  assert.equal(single?.anchor, 'art/other.png');
  assert.equal(sel.moveDraft(multi), null);
  assert.equal(sel.moveDraft(single), sel.moveDraft());

  await sel.reconcile('rev-2', new Set(), false, {}, null, null, new AbortController().signal);
  assert.equal(sel.moveDraft(single), null);
  assert.equal(sel.moveDraft(), null);
  sel.selectOnly('art/other.png', 'rev-2');
  assert.equal(sel.moveDraft(single), null);
  assert.equal(sel.moveDraft()?.revision, 'rev-2');
});
