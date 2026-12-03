import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { comparePath } from '../src/api/mock/order';

const bytes = (a: string, b: string) => Buffer.from(a).compare(Buffer.from(b));

function media(url: string) {
  const file = new URL(url, new URL('../mock/media/', import.meta.url));
  file.search = '';
  return readFileSync(file);
}

test('collation follows UTF-8 even where locale and UTF-16 disagree', () => {
  const names = ['🚀', '\uE000', '𠀀', '章', 'a', 'A', '_a', '.a', 'é', 'e\u0301', '🚀a', ''];
  assert.deepEqual([...names].sort(comparePath), [...names].sort(bytes));
});

test('paging switch lists real, addressable images past 120, in backend order', async t => {
  // Mock transport reads the page query at module initialization.
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://mock/?mockScenario=paging&mockReadOnly=0') });
  const { api } = await import('../src/api/mock');
  t.mock.timers.enable({ apis: ['Date'] });
  await api.rescan();
  t.mock.timers.tick(3000);

  const first = await api.assets();
  const second = await api.assets({ offset: 120 });
  assert.equal(first.offset, 0);
  assert.equal(first.items.length, 120);
  assert.equal(first.total, 146);
  assert.equal(second.total, first.total);
  assert.equal(second.offset, 120);
  assert.equal(second.items.length, second.total - 120);
  assert.equal((await api.assets({ offset: first.total })).items.length, 0);
  assert.deepEqual(await api.assets({ offset: 120 }), second);

  const items = [...first.items, ...second.items];
  const paths = items.map(item => item.path);
  assert.equal(new Set(paths).size, items.length);
  assert.deepEqual(paths, [...paths].sort(bytes));
  assert.deepEqual((await api.assets({ sort: '-path', limit: 500 })).items.map(row => row.path), [...paths].reverse());
  const byInbound = [...items].sort((a, b) => b.inbound - a.inbound || bytes(a.path, b.path));
  assert.deepEqual((await api.assets({ sort: '-inbound', limit: 500 })).items, byInbound);

  const folders = new Set(['', ...paths.map(path => path.slice(0, path.lastIndexOf('/')))]);
  for (const folder of folders) {
    const { children } = await api.tree(folder, true);
    const sorted = [...children].sort((a, b) => Number(a.type === 'file') - Number(b.type === 'file') || bytes(a.name, b.name));
    assert.deepEqual(children, sorted, folder);
    for (const item of items.filter(row => row.path.slice(0, row.path.lastIndexOf('/')) === folder)) {
      const node = children.find(child => child.path === item.path);
      assert.ok(node, item.path);
      assert.equal(node.size, item.size);
      assert.equal(node.kind, item.kind);
      assert.equal(node.zone, item.zone);
    }
  }
  for (const row of items) {
    assert.ok(row.size > 0 && Number.isFinite(Date.parse(row.mtime)), row.path);
    const file = media(api.fileUrl(row.path));
    if (row.kind === 'model') {
      assert.equal(file.toString('ascii', 0, 4), 'glTF');
    } else {
      if (row.kind === 'video') assert.equal(file.toString('ascii', 4, 8), 'ftyp');
      else {
        assert.ok(row.width && row.height, row.path);
        assert.equal(file.toString('ascii', 8, 12), 'WEBP');
      }
      const thumbnail = api.thumbUrl(row.path, 320, row.mtime);
      assert.equal(new URL(thumbnail, 'http://mock/').searchParams.get('v'), row.mtime);
      assert.notEqual(thumbnail, api.thumbUrl(row.path, 320, row.mtime + '.next'));
      assert.equal(media(thumbnail).toString('ascii', 8, 12), 'WEBP', row.path);
    }
  }
  const path = second.items.find(row => row.path.startsWith('prototype/public/ui/'))!.path;
  const { revision } = await api.planned();
  await api.patchAsset(path, { status: 'approved' }, revision);
  assert.equal((await api.asset(path)).meta?.status, 'approved');

  // Both compared bytes must be from their own historical image, not the working tree.
  const comparison = await api.gitCommit('9f5dbb6');
  const image = comparison.files.find(file => file.binary && file.kind === 'image')!;
  const diff = await api.gitDiff(image.path, comparison.sha);
  assert.ok(diff.before && diff.after);
  const before = media(api.blobUrl(diff.before.rev, diff.before.path));
  const after = media(api.blobUrl(diff.after.rev, diff.after.path));
  assert.equal(before.toString('ascii', 8, 12), 'WEBP');
  assert.equal(after.toString('ascii', 8, 12), 'WEBP');
  assert.ok(!before.equals(after), 'each side represents its own revision');
});
