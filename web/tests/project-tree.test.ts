import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TreeNode, ZoneSummary } from '@contract';
import { firstOpenFolders, folderTrail, nodeAnnotation, readOpenFolders, saveOpenFolders, visibleTreeNode, zoneAnnotations } from '../src/features/tree/treeState';

function directory(path: string, zone: string | null = null, noise = false): TreeNode {
  return { name: path.split('/').at(-1)!, path, type: 'dir', size: 10, files: 1, kind: null, zone, role: null, git: null, noise, has_children: true };
}

test('opening a hidden task folder reveals its contents without showing other hidden folders', () => {
  const target = '.tasks/current';
  const route = { includeNoise: false, target, noiseFolder: target };
  assert.equal(visibleTreeNode(directory(`${target}/research`, null, true), route), true);
  assert.equal(visibleTreeNode(directory('.tasks/another-task', null, true), route), false);
});

function zone(id: string, label: string, paths: string[], role: ZoneSummary['role'] = 'canonical'): ZoneSummary {
  return { id, label, paths, role, files: 1, bytes: 10, inferred: false, description: '', agent_policy: 'read_first',
    kinds: { image: 0, video: 0, audio: 0, model: 0, doc: 1, code: 0, data: 0, other: 0 }, recent_files: 0, review_todo: 0, cover: null };
}

test('initial view opens one visible route to an existing key document, not sibling branches', () => {
  const root = [directory('output', null, true), directory('docs'), directory('src')];
  const key_docs = [
    { path: 'README.md', title: 'Introduction', exists: true },
    { path: 'docs/obsolete/README.md', title: 'Removed', exists: false },
    { path: 'output/generated/README.md', title: 'Generated', exists: true },
    { path: 'docs/guide/README.md', title: 'Guide', exists: true },
    { path: 'docs/examples/README.md', title: 'Examples', exists: true },
  ];
  assert.deepEqual(firstOpenFolders(root, { project: { key_docs }, zones: [] }, false), new Set(['', 'docs', 'docs/guide']));
});

test('with no deep key documents, the first main zone supplies the open folder', () => {
  const root = [directory('archive', 'archive'), directory('src', 'source')];
  const zones = [zone('archive', '封存', ['archive'], 'archive'), zone('source', '原始碼', ['src'], 'code')];
  assert.deepEqual(firstOpenFolders(root, { project: { key_docs: [] }, zones }, false), new Set(['', 'src']));
  assert.deepEqual(folderTrail('docs/design/references'), new Set(['', 'docs', 'docs/design', 'docs/design/references']));
});

test('folder labels identify zone boundaries, not every descendant, and count distinct zones', () => {
  const annotations = zoneAnnotations([
    zone('design', '設計規範', ['docs/design']),
    zone('references', '視覺參考', ['docs/design/references']),
    zone('components', '共用元件', ['docs/design/components', 'docs/design/icons']),
  ]);
  assert.equal(nodeAnnotation(directory('docs'), null, annotations)?.text, '跨 3 個分區');
  assert.equal(nodeAnnotation(directory('docs/design', 'design'), null, annotations)?.text, '設計規範');
  assert.equal(nodeAnnotation(directory('docs/design/references', 'references'), 'design', annotations)?.text, '視覺參考');
  assert.equal(nodeAnnotation(directory('docs/design/components', 'components'), 'design', annotations)?.text, '共用元件');
  const file: TreeNode = { ...directory('docs/design/spec.md', 'design'), type: 'file', kind: 'doc', files: null, has_children: false };
  assert.equal(nodeAnnotation(file, 'design', annotations), null);
});

test('folder purposes do not echo names that differ only by case or separators', () => {
  const annotations = zoneAnnotations([zone('workspace', 'User Space', ['USER_space', 'user-space/content'])]);
  assert.equal(nodeAnnotation(directory('USER_space', 'workspace'), null, annotations), null);
  assert.equal(nodeAnnotation(directory('user-space'), null, annotations), null);
  assert.equal(nodeAnnotation(directory('user-space/content', 'workspace'), null, annotations)?.text, 'User Space');
});

test('direct entry restores each project independently, including a deliberately collapsed root', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  assert.equal(readOpenFolders('/projects/one', storage), null);
  saveOpenFolders('/projects/one', new Set(['', 'docs', 'docs/guide']), storage);
  saveOpenFolders('/projects/two', new Set(), storage);
  assert.deepEqual(readOpenFolders('/projects/one', storage), new Set(['', 'docs', 'docs/guide']));
  assert.deepEqual(readOpenFolders('/projects/two', storage), new Set());
  assert.equal(readOpenFolders('/projects/three', storage), null);
});
