import assert from 'node:assert/strict';
import test from 'node:test';
import type { AssetItem, ProtectReason } from '@contract';
import { GallerySelection, memberSelection } from '../src/features/assets/gallerySelection';

type SelectedItem = Pick<AssetItem, 'path' | 'cleanup' | 'protect' | 'category'>;
const unexpected = () => assert.fail('selection must not perform implicit I/O');
const rows = (...paths: string[]) => paths.map(path => ({ path, cleanup: null, protect: [] as ProtectReason[], category: null }));
const picked = (selection: GallerySelection) => [...(selection.snapshot().draft?.paths ?? [])];

test('a group tick selects every member, fills a partial group, and toggles the group off without removing other selections', async () => {
  const selection = new GallerySelection({ collectAssetSelection: unexpected }, () => '#/assets');
  const group = rows('a.png', 'b.png', 'c.png');
  assert.equal(memberSelection(new Set(), group.map(item => item.path)), false);
  await selection.selectMembers('r1', async () => group, true);
  assert.deepEqual(picked(selection), ['a.png', 'b.png', 'c.png']);
  assert.deepEqual(selection.selectedItems(selection.snapshot().draft!), group);
  assert.equal(memberSelection(selection.snapshot().draft!.paths, group.map(item => item.path)), true);
  selection.toggle(rows('b.png'), 0, false);
  assert.equal(memberSelection(selection.snapshot().draft!.paths, group.map(item => item.path)), 'mixed');
  selection.toggle(rows('other.png'), 0, false);
  await selection.selectMembers('r1', async () => group, true);
  assert.deepEqual(new Set(picked(selection)), new Set(['a.png', 'b.png', 'c.png', 'other.png']));
  await selection.selectMembers('r1', async () => group, true);
  assert.deepEqual(picked(selection), ['other.png']);
  await selection.selectMembers('r1', async () => rows('other.png'), true);
  assert.equal(selection.snapshot().draft, null);
});

test('group cancellation and failure retain the previous selection and never apply late members', async () => {
  const selection = new GallerySelection({ collectAssetSelection: unexpected }, () => '#/assets');
  selection.enter('r1');
  selection.toggle(rows('kept.png'), 0, false);
  const answer = Promise.withResolvers<SelectedItem[]>();
  let signal!: AbortSignal;
  const pending = selection.selectMembers('r1', current => { signal = current; return answer.promise; }, true);
  selection.reset();
  assert.equal(signal.aborted, true);
  answer.resolve(rows('late.png'));
  await pending;
  assert.equal(selection.snapshot().draft, null);
  selection.enter('r1');
  selection.toggle(rows('kept.png'), 0, false);
  await selection.selectMembers('r1', async () => { throw new Error('offline'); }, true);
  assert.deepEqual(picked(selection), ['kept.png']);
  assert.ok(selection.snapshot().notice?.text);
});

test('reconciliation can inspect grouped members instead of only collapsed cover cards', async () => {
  const selection = new GallerySelection({ collectAssetSelection: unexpected }, () => '#/assets');
  await selection.selectMembers('r1', async () => rows('cover.png', 'member.png'), true);
  const cover = rows('cover.png')[0];
  await selection.reconcile('r2', new Map([[cover.path, cover]]), true, { sets: 'collapse' }, new AbortController().signal,
    async () => rows('cover.png', 'member.png'));
  assert.deepEqual(picked(selection), ['cover.png', 'member.png']);
  assert.equal(selection.snapshot().draft!.revision, 'r2');
});
